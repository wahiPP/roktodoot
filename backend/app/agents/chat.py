# ruff: noqa: E501  (bilingual reply strings are long by nature)
"""Chat Agent: talk to RoktoDoot in English, Bangla or Banglish, and it acts for you.

It can start a blood search, register you as a donor, show your requests, pause or
resume donating, list blood banks, and answer common questions (who can give to whom,
when you can donate again).

How it works
------------
1. Understand: Gemini (when GEMINI_API_KEY is set) turns the message into a small,
   schema-checked JSON (intent + details). Without Gemini, or if it fails, a rule-based
   understanding step does the same job (the project's usual NLU fallback, NFR-02).
2. Act: a deterministic state machine carries out the intent with the same code the
   app's pages use (intake, orchestrator, donor profile). The LLM never acts directly.
3. Anything that changes data (contacting donors, saving a donor profile) is confirmed
   with the person first.

Multi-turn conversations keep their place in a small `state` dict that the client sends
back with each message, so the server stays stateless.
"""

import json
import logging
import re
from datetime import date, datetime, timedelta
from typing import Literal

import httpx
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..events import record
from ..geo import haversine_km
from ..models import BloodBank, BloodRequest, DonorProfile, Hospital, OutreachAttempt, RequestStatus, User
from ..rules import BLOOD_GROUPS, get_rules
from . import followup, intake, matching, orchestrator, outreach, rule_parser
from . import ui as ui_agent
from .ui import PageInfo, UIStep

log = logging.getLogger("roktodoot.chat")

Lang = Literal["en", "bn"]
Intent = Literal[
    "request_blood",
    "register_donor",
    "my_status",
    "set_available",
    "pause",
    "donor_inbox",
    "respond_accept",
    "respond_decline",
    "fulfil",
    "nearby_donors",
    "hospitals",
    "admin_summary",
    "blood_banks",
    "compatibility",
    "eligibility",
    "cancel",
    "yes",
    "no",
    "greeting",
    "help",
    "question",
    "ui_command",
]


class Understanding(BaseModel):
    """What one message means. Gemini must return exactly this; anything else is rejected."""

    intent: Intent = "help"
    blood_group: Literal["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"] | None = None
    units: int | None = Field(default=None, ge=1, le=10)
    request_id: int | None = Field(default=None, ge=1)
    hospital_text: str | None = None
    contact_phone: str | None = None
    area: str | None = None
    last_donation: str | None = None  # YYYY-MM-DD, or "never"
    answer: str | None = Field(default=None, max_length=600)  # only for general questions
    lang: Lang | None = None  # the language the person wrote in (Banglish counts as Bangla)


# --------------------------------------------------------------------------- language


# Banglish: Bangla written in English letters. Words that show it, and English words that show English.
_BANGLISH = set(
    """ami amar amake amra amader apni apnar apnake apnara tumi tomar tomake tui tor se tar take
    ki kি keno kothay kothai kivabe kibhabe kemne kobe koto kon kono kichu kisu keu
    lagbe lagbo dorkar proyojon chai chaai chacchi lagche
    hobe hoy hoye hoyeche hoise hoyni hocche hocche chilo ache ase achhe nai nei naki
    kori kore korbo korte korun koren koro korchi korcho korlam korsi kortesi
    dao den din deo diben dite nite pari parbo paren parba parben
    bolo bolen bolun boli kotha likho lekho likhun kholo khulo kholen dekhao dekhan dekho
    chapo chapun tipo tipun jao jan jaben jabo niye pathao pathan khujo khujun khuje
    rokto roktodata rokter roktodan haspatal joruri batil onurodh obostha
    ekhon ekhane okhane ekta ekjon shob sob sobai abar ar o-o porjonto shathe sathe kintu tahole tobe
    eta oita seta ota ei oi shei amio tumio
    bhai vai apu bhaiya apa dada didi
    kemon acho achen bhalo valo thik achha accha acha ji jee haan han hae hmm na naa
    aj ajke kal kalke raat raate shokal sokal bikel dupur
    dhonnobad salam assalamu alaikum walaikum""".split()
)
_ENGLISH = set(
    # Grammar words only. Banglish borrows English nouns and verbs freely ("dark mode on koro",
    # "hospital e blood lagbe"), so words like "blood", "on" or "open" don't show English.
    """i i'm im i'll i've me my mine you your you're the a an is are am was were be been being
    to for of in at and or with without please can could would should will shall
    need needs want wants what how where when who why which whose this that these those it it's its
    do does did don't doesn't have has had help tell give make get let let's us we our they them their
    there here from about into than then just also some any much many very
    hi hello hey thanks thank""".split()
)


# Everyday English words for this app. They show English only when no Banglish word is there.
_ENGLISH_WORDS = set(
    """open close show click press tap type write enter fill choose select pick go back scroll up down
    settings setting home profile inbox alerts alert notifications requests request form page menu
    blood bank banks donor donors donate donating donation hospital nearest near status pause resume
    available register become find search start stop cancel save send confirm dark light night mode theme
    language switch turn on off bigger smaller text size new my latest""".split()
)


def detect_lang(text: str, fallback: Lang) -> tuple[Lang, bool]:
    """The reply language: the language the person wrote in.

    Bangla script, or Banglish (Bangla in English letters), means Bangla; English means
    English. Messages that are neither (a phone number, "O+", "2") keep the language
    of the conversation. Returns (language, sure).
    """
    if re.search(r"[ঀ-৿]", text):
        return "bn", True
    t = text.lower()
    if re.search(
        r"\b(in|use|reply in|talk in|speak in) (bangla|bengali)\b|\bbangla(y|te|ye)? (bolo|bolen|bolun|kotha|likho|lekho)",
        t,
    ):
        return "bn", True
    if re.search(
        r"\b(in|use|reply in|talk in|speak in) english\b|\benglish(e|ey)? (bolo|bolen|bolun|kotha|likho|lekho)", t
    ):
        return "en", True
    words = re.findall(r"[a-z']+", t)
    bn = sum(w in _BANGLISH for w in words)
    en = sum(w in _ENGLISH for w in words)
    if bn > en:
        return "bn", True
    if en > bn:
        return "en", True
    if bn == 0 and any(w in _ENGLISH_WORDS for w in words):
        return "en", True  # "open settings", "nearest blood bank"
    return fallback, False


def T(lang: Lang, en: str, bn: str) -> str:
    return bn if lang == "bn" else en


# --------------------------------------------------------------------------- places

# Approximate centres of common Dhaka areas, so "Mirpur" works without any network call.
# Families only ever see donor positions rounded to about 1 km, so this is precise enough.
AREAS: dict[str, tuple[float, float, list[str]]] = {
    "Dhanmondi": (23.7461, 90.3742, ["dhanmondi", "ধানমন্ডি"]),
    "Mirpur": (23.8223, 90.3654, ["mirpur", "মিরপুর"]),
    "Gulshan": (23.7925, 90.4078, ["gulshan", "গুলশান"]),
    "Banani": (23.7937, 90.4066, ["banani", "বনানী"]),
    "Uttara": (23.8759, 90.3795, ["uttara", "উত্তরা"]),
    "Mohammadpur": (23.7662, 90.3589, ["mohammadpur", "muhammadpur", "মোহাম্মদপুর"]),
    "Motijheel": (23.7330, 90.4172, ["motijheel", "মতিঝিল"]),
    "Badda": (23.7806, 90.4265, ["badda", "বাড্ডা"]),
    "Bashundhara": (23.8193, 90.4526, ["bashundhara", "basundhara", "বসুন্ধরা"]),
    "Farmgate": (23.7561, 90.3872, ["farmgate", "ফার্মগেট"]),
    "Tejgaon": (23.7639, 90.3920, ["tejgaon", "তেজগাঁও"]),
    "Malibagh": (23.7487, 90.4126, ["malibagh", "মালিবাগ"]),
    "Rampura": (23.7612, 90.4200, ["rampura", "রামপুরা"]),
    "Khilgaon": (23.7517, 90.4260, ["khilgaon", "খিলগাঁও"]),
    "Shahbag": (23.7383, 90.3958, ["shahbag", "shahbagh", "শাহবাগ"]),
    "Lalbagh": (23.7189, 90.3882, ["lalbagh", "লালবাগ"]),
    "Old Dhaka": (23.7104, 90.4074, ["old dhaka", "puran dhaka", "পুরান ঢাকা"]),
    "Jatrabari": (23.7104, 90.4349, ["jatrabari", "যাত্রাবাড়ী"]),
    "Wari": (23.7183, 90.4189, ["wari", "ওয়ারী"]),
    "Mohakhali": (23.7783, 90.4050, ["mohakhali", "মহাখালী"]),
    "Baridhara": (23.8016, 90.4206, ["baridhara", "বারিধারা"]),
    "Shyamoli": (23.7746, 90.3657, ["shyamoli", "shamoli", "শ্যামলী"]),
    "Kalyanpur": (23.7818, 90.3609, ["kalyanpur", "kallyanpur", "কল্যাণপুর"]),
    "Azimpur": (23.7279, 90.3858, ["azimpur", "আজিমপুর"]),
    "Moghbazar": (23.7486, 90.4049, ["moghbazar", "mogbazar", "মগবাজার"]),
    "Banasree": (23.7637, 90.4359, ["banasree", "banashree", "বনশ্রী"]),
    "Savar": (23.8583, 90.2667, ["savar", "সাভার"]),
    "Keraniganj": (23.6985, 90.3445, ["keraniganj", "কেরানীগঞ্জ"]),
}


def find_area(text: str) -> tuple[str, float, float] | None:
    t = rule_parser.normalize(text)
    for name, (lat, lng, keys) in AREAS.items():
        if any(k in t for k in keys):
            return name, lat, lng
    return None


def geocode_area(text: str) -> tuple[str, float, float] | None:
    """Known Dhaka areas first, then OpenStreetMap search inside Bangladesh."""
    hit = find_area(text)
    if hit or get_settings().env == "test":
        return hit
    try:
        r = httpx.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": text, "countrycodes": "bd", "format": "jsonv2", "limit": 1},
            headers={"User-Agent": "RoktoDoot/0.4 (CSE327 student project)"},
            timeout=6,
        )
        r.raise_for_status()
        rows = r.json()
        if rows:
            return text.strip().title(), float(rows[0]["lat"]), float(rows[0]["lon"])
    except (httpx.HTTPError, ValueError, KeyError) as e:
        log.warning("Area search failed: %s", e)
    return None


def area_name(lat: float, lng: float, lang: Lang) -> str:
    """Short area name for a point (OpenStreetMap), or "" when it cannot be found."""
    if get_settings().env == "test":
        return ""
    from ..routers.misc import reverse_geocode  # cached, shared with the map's area lookup

    try:
        return reverse_geocode(lat=lat, lng=lng, lang=lang)["area"]
    except Exception as e:  # network down, rate limited: the area name is optional
        log.info("Area name lookup failed: %s", e)
        return ""


# --------------------------------------------------------------------------- understanding

_YES = re.compile(
    r"^(yes|y|yeah|yep|ok|okay|sure|confirm|go|go ahead|start|haa?n?|ji|jee|thik ache|thik ase|hobe|koro|কর|করো|হ্যাঁ|হা|জি|ঠিক আছে|নিশ্চিত)[.! ]*$"
)
_NO = re.compile(r"^(no|n|nope|stop|na|nah|naa|lagbe na|থাক|না|নাহ)[.! ]*$")


def _has(t: str, *words: str) -> bool:
    return any(re.search(r"(?<![a-zঀ-৿])" + re.escape(w), t) for w in words)


def understand_rules(text: str) -> Understanding:
    """Keyword and pattern understanding for Bangla, English and Banglish."""
    t = rule_parser.normalize(text)
    u = Understanding(
        blood_group=rule_parser.parse_blood_group(t),
        units=rule_parser.parse_units(t),
        contact_phone=rule_parser.parse_phone(t),
    )
    area = find_area(text)
    if area:
        u.area = area[0]
    if _has(t, "never", "kokhono na", "kokhono dei ni", "কখনো না", "কখনও না", "দেইনি", "দিইনি"):
        u.last_donation = "never"
    m = re.search(r"(\d{4})-(\d{1,2})-(\d{1,2})", t) or re.search(r"(\d{1,2})[/.](\d{1,2})[/.](\d{4})", t)
    if m:
        a, b, c = m.groups()
        y, mo, d = (a, b, c) if len(a) == 4 else (c, b, a)
        try:
            u.last_donation = date(int(y), int(mo), int(d)).isoformat()
        except ValueError:
            pass
    rid_match = re.search(r"(?:#|request\s+#?|req\s*#?|অনুরোধ\s*#?)(\d{1,7})\b", t)
    if rid_match:
        u.request_id = int(rid_match.group(1))

    if _YES.match(t):
        u.intent = "yes"
    elif _NO.match(t):
        u.intent = "no"
    elif _has(t, "cancel", "batil", "বাতিল"):
        u.intent = "cancel"
    elif _has(t, "accept request", "accept #", "i accept", "rajee", "raji", "গ্রহণ কর", "রাজি আছি") or (
        _has(t, "accept") and u.request_id
    ):
        u.intent = "respond_accept"
    elif _has(t, "decline request", "decline #", "i decline", "cannot donate", "can't donate", "parbo na", "parbona", "পারব না", "প্রত্যাখ্যান") or (
        _has(t, "decline", "reject") and u.request_id
    ):
        u.intent = "respond_decline"
    elif _has(
        t,
        "mark fulfilled",
        "fulfilled",
        "donation done",
        "donated successfully",
        "got the blood",
        "received blood",
        "rokto peyechi",
        "rokto peye gechi",
        "রক্তদান সম্পন্ন",
        "রক্ত পেয়েছি",
        "সম্পন্ন হয়েছে",
    ):
        u.intent = "fulfil"
    elif _has(t, "held request", "held requests", "platform stats", "admin stats", "admin summary", "review queue", "অ্যাডমিন রিপোর্ট", "হোল্ড অনুরোধ"):
        u.intent = "admin_summary"
    elif _has(t, "which hospital", "list hospital", "supported hospital", "hospitals list", "কোন কোন হাসপাতাল", "হাসপাতালের তালিকা"):
        u.intent = "hospitals"
    elif _has(t, "who can", "ke ke", "kara dite", "compatible", "ke dite pare", "কারা দিতে", "কে দিতে", "মিলবে"):
        u.intent = "compatibility"
    elif _has(t, "when can i", "kobe dite", "kobe abar", "eligible", "কবে দিতে", "কবে আবার"):
        u.intent = "eligibility"
    elif _has(t, "how many", "donors near", "donor near", "donors around", "donors in", "eligible donor", "available donor", "koto jon", "kotogulo", "কতজন", "কত জন", "রক্তদাতা আছে"):
        u.intent = "nearby_donors"
    elif _has(t, "blood bank", "bloodbank", "ব্লাড ব্যাংক", "রক্তের ব্যাংক"):
        u.intent = "blood_banks"
    elif _has(
        t,
        "if i pause",
        "does pausing",
        "delete my profile",
        "privacy",
        "phone number",
        "hide my",
        "wave",
        "escalation",
        "trust score",
        "tips",
        "before donating",
        "after donating",
        "requirements",
        "thank",
        "thanks",
        "dhonnobad",
        "ধন্যবাদ",
        "গোপন",
        "ওয়েভ",
        "ট্রাস্ট",
    ):
        u.intent = "question"
    elif _has(t, "pause", "stop asking", "unavailable", "not available", "off kor", "bondho", "বিরতি", "বন্ধ"):
        u.intent = "pause"
    elif _has(t, "resume", "available", "on kor", "chalu", "চালু", "আবার রক্ত দিতে প্রস্তুত"):
        u.intent = "set_available"
    elif _has(t, "inbox", "who needs my", "amar kache request", "কেউ কি আমার", "ইনবক্স"):
        u.intent = "donor_inbox"
    elif _has(t, "status", "my request", "amar request", "amar onurodh", "আমার অনুরোধ", "অবস্থা", "kothay ache", "update"):
        u.intent = "my_status"
    elif _has(
        t,
        "register",
        "become a donor",
        "be a donor",
        "donor hote",
        "donor hobo",
        "donate korte chai",
        "rokto dite chai",
        "i want to donate",
        "i can donate",
        "add donor",
        "donor profile",
        "রক্তদাতা হতে",
        "রক্ত দিতে চাই",
        "নিবন্ধন",
        "ডোনার হতে",
    ):
        u.intent = "register_donor"
    elif u.blood_group or _has(
        t,
        "need blood",
        "blood needed",
        "lagbe",
        "dorkar",
        "proyojon",
        "লাগবে",
        "দরকার",
        "প্রয়োজন",
        "search blood",
        "find blood",
        "find donor",
        "rokto khuj",
        "রক্ত খুঁজ",
    ):
        u.intent = "request_blood"
    elif _has(t, "hi", "hello", "hey", "salam", "assalamu", "আসসালামু", "হ্যালো", "নমস্কার"):
        u.intent = "greeting"
    else:
        u.intent = "help"
    return u


NLU_PROMPT = """You are the understanding step of RoktoDoot, a blood donor app in Bangladesh.
Read the user's message (Bangla, English or Banglish) and return JSON with:
- intent: one of request_blood (they need blood / want to find donors), register_donor
  (they want to become a donor or create/update a donor profile), my_status (status of
  their requests), set_available (resume donating), pause (stop being contacted),
  donor_inbox (requests asking them to donate), respond_accept (donor accepting a
  pending request #id), respond_decline (donor declining a pending request #id), fulfil
  (requester marking an accepted donation as complete/fulfilled), nearby_donors
  (asking how many eligible donors are available near a hospital or area), hospitals
  (asking which hospitals are supported), admin_summary (admin checking held queue or
  platform stats), blood_banks, compatibility (who can give to which group), eligibility
  (when they can donate again), cancel, yes, no, greeting, help (what can you do),
  question (any other question about blood donation, waves, privacy, or RoktoDoot),
  ui_command (they want you to use the website for them: open a page, click or press
  something, type into or fill a field, choose an option, scroll, change the theme,
  dark/light mode or the app language).
- lang: "bn" if they wrote in Bangla or Banglish (Bangla in English letters), "en" if in English.
- blood_group, units, request_id (numeric id like 5 from "#5"), hospital_text,
  contact_phone (Bangladeshi mobile), area (place in Bangladesh where the donor lives),
  last_donation (YYYY-MM-DD or "never") when stated.
- answer: ONLY for intent "question": a short, safe, factual answer in the user's
  language (max 3 sentences). Say it is not medical advice when health is involved.
Never guess values that are not in the message.
Conversation context (may be empty): {context}
Message: """


_FAST_INTENTS = frozenset(
    {
        "yes",
        "no",
        "my_status",
        "pause",
        "set_available",
        "donor_inbox",
        "respond_accept",
        "respond_decline",
        "fulfil",
        "hospitals",
        "admin_summary",
        "blood_banks",
        "eligibility",
        "register_donor",
        "cancel",
    }
)
_genai_clients: dict[str, object] = {}


def _get_genai_client(api_key: str):
    if api_key not in _genai_clients:
        from google import genai  # imported lazily so tests never need it

        _genai_clients[api_key] = genai.Client(api_key=api_key, http_options={"timeout": 6000})
    return _genai_clients[api_key]


def understand_gemini(text: str, context: str, reply_lang: Lang | None = None) -> Understanding | None:
    s = get_settings()
    if not s.gemini_api_key or s.env == "test":
        return None
    try:
        client = _get_genai_client(s.gemini_api_key)
        resp = client.models.generate_content(
            model=s.gemini_model,
            contents=NLU_PROMPT.replace("{context}", context or "none")
            + (
                f"(Write any `answer` in {'Bangla, in Bengali script' if reply_lang == 'bn' else 'English'}.)\n"
                if reply_lang
                else ""
            )
            + text,
            config={"response_mime_type": "application/json", "response_schema": Understanding},
        )
        u = Understanding.model_validate(json.loads(resp.text))
        if u.contact_phone:
            u.contact_phone = rule_parser.parse_phone(rule_parser.normalize(u.contact_phone))
        return u
    except (ValidationError, ValueError, KeyError, TypeError) as e:
        log.warning("Chat LLM output rejected, using rules: %s", e)
    except Exception as e:  # network, quota, bad key
        log.warning("Chat LLM unavailable, using rules: %s", e)
    return None


def understand(text: str, context: str = "", reply_lang: Lang | None = None) -> tuple[Understanding, str]:
    rules = understand_rules(text)
    is_slot_fill = len(text.split()) <= 2 and any(
        (rules.blood_group, rules.contact_phone, rules.units, rules.last_donation)
    )
    # Only skip Gemini for short direct commands (never full questions with '?').
    short_command = len(text.split()) <= 5 and "?" not in text and "？" not in text
    if (
        (rules.intent in _FAST_INTENTS and short_command)
        or (rules.intent == "compatibility" and rules.blood_group)
        or is_slot_fill
    ):
        return rules, "rules"
    llm = understand_gemini(text, context, reply_lang)
    if llm is None:
        return rules, "rules"
    # Rules are exact for yes/no, groups, phone numbers and numeric #ids: keep what they found.
    if rules.intent in ("yes", "no"):
        llm.intent = rules.intent
    llm.blood_group = llm.blood_group or rules.blood_group
    llm.request_id = llm.request_id or rules.request_id
    llm.contact_phone = llm.contact_phone or rules.contact_phone
    llm.units = llm.units or rules.units
    llm.area = llm.area or rules.area
    llm.last_donation = llm.last_donation or rules.last_donation
    return llm, "llm"


# --------------------------------------------------------------------------- replies


class Reply(BaseModel):
    reply: str
    lang: Lang
    actions: list[dict] = []  # buttons: {"label": str, "href": str}
    suggestions: list[str] = []  # quick replies the user can tap
    state: dict = {}
    did: str | None = None  # what the agent changed, for the page to refresh
    source: str = "rules"
    # Steps for the browser to carry out on the website, in front of the person.
    ui: list[UIStep] = []
    # A request the chat should keep an eye on, and report on until a donor says yes.
    watch: int | None = None


STATUS = {
    "PARSED": ("waiting for your confirmation", "আপনার নিশ্চিতকরণের অপেক্ষায়"),
    "HELD": ("being checked by a volunteer", "স্বেচ্ছাসেবক যাচাই করছেন"),
    "REJECTED": ("not published", "প্রকাশ করা হয়নি"),
    "WAVE_1": ("contacting the closest donors (5 km)", "সবচেয়ে কাছের রক্তদাতাদের জানানো হচ্ছে (৫ কিমি)"),
    "WAVE_2": ("searching up to 10 km", "১০ কিমি পর্যন্ত খোঁজা হচ্ছে"),
    "WAVE_3": ("contacting every donor within 25 km", "২৫ কিমির সব রক্তদাতাকে জানানো হচ্ছে"),
    "BANK_FALLBACK": ("no donor yet, blood banks listed", "এখনো রক্তদাতা মেলেনি, ব্লাড ব্যাংক দেখানো হয়েছে"),
    "ACCEPTED": ("a donor accepted", "একজন রক্তদাতা রাজি হয়েছেন"),
    "FULFILLED": ("done, blood received", "সম্পন্ন, রক্ত পাওয়া গেছে"),
    "CANCELLED": ("cancelled", "বাতিল"),
    "EXPIRED": ("closed after 24 hours", "২৪ ঘণ্টা পর বন্ধ"),
}


def status_text(status: str, lang: Lang) -> str:
    en, bn = STATUS.get(status, (status, status))
    return T(lang, en, bn)


def help_reply(lang: Lang, user: User) -> Reply:
    return Reply(
        lang=lang,
        reply=T(
            lang,
            f"Hi {user.name.split()[0] if user.name else ''}! I can do things for you. Tell me in English, Bangla or Banglish:\n"
            '• "Dhaka Medical e O+ lagbe, 2 bag" to find donors\n'
            '• "How many O+ donors near Evercare?" or "List hospitals"\n'
            '• "Accept #5", "Donation done", "Status of my request", "Pause donating"\n'
            '• "Nearest blood bank" or "Who can give to A+?"',
            "হ্যালো! আমি আপনার হয়ে কাজ করে দিতে পারি। বাংলা, ইংরেজি বা বাংলিশে বলুন:\n"
            '• "ঢাকা মেডিকেলে ও পজিটিভ ২ ব্যাগ লাগবে" রক্তদাতা খুঁজতে\n'
            '• "এভারকেয়ারের কাছে কতজন O+ রক্তদাতা আছে?" বা "হাসপাতালের তালিকা"\n'
            '• "অনুরোধ #5 গ্রহণ করছি", "রক্তদান সম্পন্ন", "আমার অনুরোধের অবস্থা", "বিরতি দিন"\n'
            '• "কাছের ব্লাড ব্যাংক" বা "A+ কে কারা দিতে পারে?"',
        ),
        suggestions=suggestions(lang),
    )


def suggestions(lang: Lang) -> list[str]:
    return (
        ["আমার রক্ত লাগবে", "আমি রক্তদাতা হতে চাই", "আমার অনুরোধের অবস্থা", "কাছের ব্লাড ব্যাংক"]
        if lang == "bn"
        else ["I need blood", "Make me a donor", "Status of my request", "Nearest blood bank"]
    )


# --------------------------------------------------------------------------- the agent


class ChatContext:
    def __init__(
        self,
        db: Session,
        user: User,
        now: datetime,
        lang: Lang,
        lat: float | None = None,
        lng: float | None = None,
        *,
        lang_sure: bool = True,
        ui_lang: Lang = "en",
        page: PageInfo | None = None,
        can_act: bool = False,
        mode: str = "ask",
    ):
        self.db, self.user, self.now, self.lang = db, user, now, lang
        self.lat, self.lng = lat, lng
        self.lang_sure = lang_sure  # False: the message didn't show a language (a number, "O+")
        self.ui_lang = ui_lang  # the app's own language switch
        self.page = page  # what is on screen right now
        self.can_act = can_act  # the browser can carry out website steps
        # auto: act without asking (except donor consent) · ask: ask before sending or saving ·
        # guide: point at what to press, the person does it · manual: only talk and give links.
        self.mode = mode if mode in ("auto", "ask", "guide", "manual") else "ask"
        if self.mode == "manual":
            self.can_act = False

    def t(self, en: str, bn: str) -> str:
        return T(self.lang, en, bn)


def handle(ctx: ChatContext, message: str, state: dict, context: str = "") -> Reply:
    """One turn of the conversation."""
    flow = state.get("flow")

    # "Open settings", "press Find donors", "type ... in phone", "dark mode": use the website.
    # Checked first so a command is never mistaken for an answer, but only when nothing
    # in a running flow is waiting for exactly this kind of reply.
    if ctx.can_act:
        plan = ui_agent.plan_rules(message, ctx.lang, ctx.page, ctx.ui_lang)
        if plan:
            return Reply(lang=ctx.lang, reply=plan.reply, ui=plan.steps, state=state, source="rules")

    u, source = understand(message, context, ctx.lang if ctx.lang_sure else None)
    if not ctx.lang_sure and u.lang:
        ctx.lang = u.lang  # Gemini can tell Banglish from English where the word lists couldn't
    out: Reply | None = None

    # A "cancel" or "no" always ends the current flow.
    if flow and u.intent in ("no", "cancel"):
        out = _stop_flow(ctx, state)
    elif flow == "request":
        out = _request_flow(ctx, u, message, state)
    elif flow == "donor":
        out = _donor_flow(ctx, u, message, state)

    if out is None and ctx.can_act and (u.intent == "ui_command" or ui_agent.looks_like_command(message)):
        plan, psrc = ui_agent.plan(message, ctx.lang, ctx.page, ctx.ui_lang, llm=source == "llm")
        if plan:
            out = Reply(lang=ctx.lang, reply=plan.reply, ui=plan.steps, state=state if flow else {}, source=psrc)
        elif u.intent == "ui_command":
            out = Reply(
                lang=ctx.lang,
                reply=ctx.t(
                    'I couldn\'t work out what to press or type for that. Try saying it like: "press Find donors", "type 01712345678 in phone" or "open settings".',
                    'কোনটা চাপব বা কী লিখব বুঝতে পারিনি। এভাবে বলুন: "রক্তদাতা খুঁজুন চাপো", "ফোনে 01712345678 লেখো" বা "সেটিংস খোলো"।',
                ),
                state=state,
            )

    if out is None:
        out = _route(ctx, u, message)
    if not out.ui:
        out.source = source
    return out


def _route(ctx: ChatContext, u: Understanding, message: str) -> Reply:
    match u.intent:
        case "request_blood":
            return _start_request(ctx, message)
        case "register_donor":
            return _donor_flow(ctx, u, message, {"flow": "donor", "slots": {}})
        case "my_status":
            return _my_status(ctx)
        case "pause" | "set_available":
            return _availability(ctx, u.intent == "set_available")
        case "donor_inbox":
            return _inbox(ctx)
        case "respond_accept":
            return _respond_pending(ctx, u, True)
        case "respond_decline":
            return _respond_pending(ctx, u, False)
        case "fulfil":
            return _fulfil_request(ctx, u)
        case "nearby_donors":
            return _nearby_donors(ctx, u, message)
        case "hospitals":
            return _list_hospitals(ctx)
        case "admin_summary":
            return _admin_summary(ctx)
        case "blood_banks":
            return _blood_banks(ctx, u)
        case "compatibility":
            return _compatibility(ctx, u)
        case "eligibility":
            return _eligibility(ctx)
        case "cancel":
            return _cancel_latest(ctx)
        case "question" if u.answer:
            return Reply(lang=ctx.lang, reply=u.answer, suggestions=suggestions(ctx.lang))
        case "question" | "help":
            faq = _faq_reply(ctx, message)
            return faq if faq else help_reply(ctx.lang, ctx.user)
        case "greeting" | "yes" | "no":
            return help_reply(ctx.lang, ctx.user)
    return help_reply(ctx.lang, ctx.user)


def _stop_flow(ctx: ChatContext, state: dict) -> Reply:
    rid = state.get("request_id")
    if state.get("flow") == "request" and rid:
        req = ctx.db.get(BloodRequest, rid)
        if req and req.status == RequestStatus.PARSED and req.requester_id == ctx.user.id:
            req.status = RequestStatus.CANCELLED
            record(ctx.db, req.id, "cancelled", "Cancelled by requester (chat)", now=ctx.now)
    return Reply(
        lang=ctx.lang,
        reply=ctx.t("Okay, I've stopped. Nothing was sent to donors.", "ঠিক আছে, থামিয়ে দিলাম। রক্তদাতাদের কিছু পাঠানো হয়নি।"),
        suggestions=suggestions(ctx.lang),
    )


# ---- blood request -------------------------------------------------------------


def _hospitals(db: Session) -> list[dict]:
    return [
        {"id": h.id, "name": h.name, "aliases": h.aliases or [], "city": h.city} for h in db.scalars(select(Hospital))
    ]


def _apply_hospital(db: Session, req: BloodRequest, hospital_id: int) -> None:
    h = db.get(Hospital, hospital_id)
    if h:
        req.hospital_id, req.hospital_name, req.city, req.lat, req.lng = h.id, h.name, h.city, h.lat, h.lng


def _missing(req: BloodRequest) -> list[str]:
    m = intake.missing_fields(
        {
            "blood_group": req.blood_group,
            "units": req.units,
            "hospital_id": req.hospital_id,
            "hospital_name": req.hospital_name,
            "contact_phone": req.contact_phone,
        }
    )
    if req.lat is None and "hospital" not in m:
        m.append("hospital")
    return m


def _start_request(ctx: ChatContext, message: str) -> Reply:
    parsed = intake.parse_request(message, _hospitals(ctx.db), ctx.now)
    req = BloodRequest(
        requester_id=ctx.user.id,
        raw_text=message.strip(),
        status=RequestStatus.PARSED,
        created_at=ctx.now,
        blood_group=parsed["blood_group"],
        units=parsed["units"],
        hospital_name=parsed["hospital_name"],
        city=parsed["city"],
        needed_by=parsed["needed_by"],
        urgency=parsed["urgency"],
        contact_phone=parsed["contact_phone"] or ctx.user.phone,
        parsed={"source": parsed["source"], "via": "chat"},
    )
    ctx.db.add(req)
    ctx.db.flush()
    if parsed["hospital_id"]:
        _apply_hospital(ctx.db, req, parsed["hospital_id"])
    record(ctx.db, req.id, "parsed", f"Chat agent started the request ({parsed['source']})", now=ctx.now)
    # Open the real form with what was understood, so the person sees it fill in.
    pre = [_open_request_form(ctx, req)] if ctx.can_act else []
    return _next_request_step(ctx, req, {"flow": "request", "request_id": req.id}, pre)


def _open_request_form(ctx: ChatContext, req: BloodRequest) -> UIStep:
    return UIStep(
        op="navigate", href=f"/request/new?id={req.id}", say=ctx.t("Opening the request form", "অনুরোধের ফর্ম খুলছি")
    )


def _request_snapshot(req: BloodRequest) -> dict:
    return {
        "blood_group": req.blood_group,
        "units": req.units,
        "hospital_id": req.hospital_id,
        "contact_phone": req.contact_phone,
        "urgency": req.urgency,
        "needed_by": req.needed_by,
    }


def _request_fill_steps(ctx: ChatContext, req: BloodRequest, before: dict) -> list[UIStep]:
    """Type what this answer changed into the form on screen."""
    after = _request_snapshot(req)
    steps: list[UIStep] = []
    for k, v in after.items():
        if v is None or before.get(k) == v:
            continue
        if k == "blood_group":
            steps.append(
                UIStep(op="select", target="@request.group", value=v, say=ctx.t(f"Choosing {v}", f"{v} বেছে নিচ্ছি"))
            )
        elif k == "units":
            steps.append(
                UIStep(
                    op="fill", target="@request.units", value=str(v), say=ctx.t("Typing the bags", "ব্যাগের সংখ্যা লিখছি")
                )
            )
        elif k == "hospital_id":
            steps.append(
                UIStep(
                    op="select",
                    target="@request.hospital",
                    value=str(v),
                    say=ctx.t(f"Choosing {req.hospital_name}", f"{req.hospital_name} বেছে নিচ্ছি"),
                )
            )
        elif k == "contact_phone":
            steps.append(
                UIStep(
                    op="fill", target="@request.phone", value=v, say=ctx.t("Typing the phone number", "ফোন নম্বর লিখছি")
                )
            )
        elif k == "urgency":
            steps.append(
                UIStep(
                    op="select",
                    target="@request.urgency",
                    value=v,
                    say=ctx.t("Marking it urgent", "জরুরি করছি")
                    if v == "critical"
                    else ctx.t("Setting urgency", "জরুরিতা ঠিক করছি"),
                )
            )
        elif k == "needed_by":
            local = (v + timedelta(hours=6)).strftime("%Y-%m-%dT%H:%M")  # the form shows Dhaka time
            steps.append(
                UIStep(
                    op="fill",
                    target="@request.needed_by",
                    value=local,
                    say=ctx.t("Setting when it's needed", "কখন লাগবে লিখছি"),
                )
            )
    return [_open_request_form(ctx, req)] + steps if steps else []


def _request_flow(ctx: ChatContext, u: Understanding, message: str, state: dict) -> Reply | None:
    req = ctx.db.get(BloodRequest, state.get("request_id") or 0)
    if req is None or req.requester_id != ctx.user.id or req.status != RequestStatus.PARSED:
        return None
    asked = state.get("asked")
    if state.get("awaiting") == "confirm":
        if u.intent == "yes":
            return _confirm_request_ui(ctx, req) if ctx.can_act else _confirm_request(ctx, req)
        if u.intent not in ("help", "request_blood"):
            return None  # they moved on to something else
    before = _request_snapshot(req)
    # Fill whatever the answer contains (and a bare number when we asked for bags).
    t = rule_parser.normalize(message)
    if u.blood_group:
        req.blood_group = u.blood_group
    units = u.units or (int(m.group(1)) if asked == "units" and (m := re.fullmatch(r"\s*(\d{1,2})\s*", t)) else None)
    if units and 1 <= units <= 10:
        req.units = units
    if u.contact_phone:
        req.contact_phone = u.contact_phone
    hospitals = _hospitals(ctx.db)
    h = rule_parser.match_hospital(t, hospitals) or (
        rule_parser.match_hospital(rule_parser.normalize(u.hospital_text), hospitals) if u.hospital_text else None
    )
    if h:
        _apply_hospital(ctx.db, req, h["id"])
    elif asked == "hospital" and message.strip():
        req.hospital_name = message.strip()[:200]
    deadline = rule_parser.parse_deadline(t, ctx.now)
    if deadline:
        req.needed_by = deadline
    if rule_parser.parse_urgency(t, req.needed_by, ctx.now) == "critical":
        req.urgency = "critical"
    return _next_request_step(ctx, req, state, _request_fill_steps(ctx, req, before) if ctx.can_act else [])


def _next_request_step(ctx: ChatContext, req: BloodRequest, state: dict, pre: list[UIStep] | None = None) -> Reply:
    out = _next_request_reply(ctx, req, state)
    out.ui = (pre or []) + out.ui
    return out


def _next_request_reply(ctx: ChatContext, req: BloodRequest, state: dict) -> Reply:
    missing = _missing(req)
    link = {"label": ctx.t("Open the form", "ফর্মে দেখুন"), "href": f"/request/new?id={req.id}"}
    if missing:
        field = missing[0]
        q = intake.follow_up_question([field])[ctx.lang]
        if field == "hospital" and req.hospital_name and req.lat is None:
            q = ctx.t(
                f'I couldn\'t find "{req.hospital_name}" in our hospital list. Which hospital is it? (for example Dhaka Medical, Square, Labaid)',
                f'"{req.hospital_name}" আমাদের হাসপাতালের তালিকায় পাইনি। কোন হাসপাতাল? (যেমন ঢাকা মেডিকেল, স্কয়ার, ল্যাবএইড)',
            )
        sugg = {
            "blood_group": BLOOD_GROUPS,
            "units": ["1", "2", "3"],
            "hospital": ["Dhaka Medical", "Square Hospital", "Labaid", "BSMMU"],
            "contact_phone": [ctx.user.phone] if ctx.user.phone else [],
        }[field]
        return Reply(
            lang=ctx.lang,
            reply=q,
            actions=[link],
            suggestions=sugg,
            state={**state, "awaiting": "field", "asked": field},
        )
    details = ctx.t(
        f"{req.units} bag{'s' if req.units != 1 else ''} of {req.blood_group} at {req.hospital_name}"
        f"{' (urgent)' if req.urgency == 'critical' else ''}, donors will call {req.contact_phone}",
        f"{req.hospital_name}-এ {req.blood_group} রক্ত {req.units} ব্যাগ"
        f"{' (জরুরি)' if req.urgency == 'critical' else ''}, রক্তদাতারা {req.contact_phone} নম্বরে ফোন করবেন",
    )
    if ctx.mode == "auto" and ctx.can_act:
        # Auto: everything is known, so send it now and keep watching for a donor.
        out = _confirm_request_ui(ctx, req)
        out.reply = ctx.t(
            f"Got it: {details}. Sending it to nearby donors now. I'll keep watching and tell you the moment a donor says yes.",
            f"বুঝেছি: {details}। এখনই কাছের রক্তদাতাদের পাঠাচ্ছি। নজর রাখছি, কেউ রাজি হলেই সঙ্গে সঙ্গে জানাব।",
        )
        return out
    if ctx.mode == "guide" and ctx.can_act:
        out = _confirm_request_ui(ctx, req)
        out.reply = ctx.t(
            f"Everything is filled in: {details}. Check it, then press “Confirm and send”. I'll point at it.",
            f"সব পূরণ হয়েছে: {details}। দেখে নিয়ে “নিশ্চিত করে পাঠান” চাপুন। আমি দেখিয়ে দিচ্ছি।",
        )
        return out
    if ctx.mode == "manual":
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                f"Your request is ready: {details}. Open the form, check it and press “Confirm and send”. I'll tell you when a donor says yes.",
                f"আপনার অনুরোধ তৈরি: {details}। ফর্ম খুলে দেখে নিন, তারপর “নিশ্চিত করে পাঠান” চাপুন। কেউ রাজি হলে জানাব।",
            ),
            actions=[{"label": ctx.t("Open the form", "ফর্ম খুলুন"), "href": f"/request/new?id={req.id}"}],
            suggestions=suggestions(ctx.lang),
            watch=req.id,
        )
    summary = ctx.t(
        f"Got it: {req.units} bag{'s' if req.units != 1 else ''} of {req.blood_group} at {req.hospital_name}"
        f"{' (urgent)' if req.urgency == 'critical' else ''}. Donors will call {req.contact_phone}.\n"
        "Shall I start contacting nearby donors now?",
        f"বুঝেছি: {req.hospital_name}-এ {req.blood_group} রক্ত {req.units} ব্যাগ"
        f"{' (জরুরি)' if req.urgency == 'critical' else ''}। রক্তদাতারা {req.contact_phone} নম্বরে ফোন করবেন।\n"
        "এখনই কাছের রক্তদাতাদের জানানো শুরু করব?",
    )
    return Reply(
        lang=ctx.lang,
        reply=summary,
        actions=[link],
        suggestions=[ctx.t("Yes, start", "হ্যাঁ, শুরু করুন"), ctx.t("No", "না")],
        state={**state, "awaiting": "confirm", "asked": None},
    )


def _confirm_request(ctx: ChatContext, req: BloodRequest) -> Reply:
    decision = orchestrator.run_confirm(ctx.db, req, ctx.now)
    open_btn = {"label": ctx.t("Watch it live", "লাইভ দেখুন"), "href": f"/requests/{req.id}"}
    if decision == "publish":
        text = ctx.t(
            "Done! I'm contacting the closest donors now (5 km first, then wider). I'll alert you the moment someone says yes.",
            "হয়ে গেছে! এখন কাছের রক্তদাতাদের জানাচ্ছি (প্রথমে ৫ কিমি, তারপর আরও দূরে)। কেউ রাজি হলেই আপনাকে জানাব।",
        )
    elif decision == "hold":
        text = ctx.t(
            "Thanks. A volunteer will check this request quickly before donors are contacted.",
            "ধন্যবাদ। রক্তদাতাদের জানানোর আগে একজন স্বেচ্ছাসেবক দ্রুত অনুরোধটি যাচাই করবেন।",
        )
    else:
        text = ctx.t(
            "Sorry, this request couldn't be published. Please check the details or call a blood bank.",
            "দুঃখিত, অনুরোধটি প্রকাশ করা যায়নি। তথ্যগুলো দেখুন অথবা ব্লাড ব্যাংকে ফোন করুন।",
        )
    return Reply(
        lang=ctx.lang,
        reply=text,
        actions=[open_btn],
        did="request_confirmed",
        suggestions=suggestions(ctx.lang),
        watch=req.id if decision in ("publish", "hold") else None,
    )


def _confirm_request_ui(ctx: ChatContext, req: BloodRequest) -> Reply:
    """Press the form's own "Confirm and send" button, in front of the person."""
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            "Okay! I'm pressing “Confirm and send” on the form for you. Watch the screen.",
            "ঠিক আছে! ফর্মের “নিশ্চিত করে পাঠান” বোতাম আপনার হয়ে চাপছি। স্ক্রিনে দেখুন।",
        ),
        actions=[{"label": ctx.t("Watch it live", "লাইভ দেখুন"), "href": f"/requests/{req.id}"}],
        suggestions=suggestions(ctx.lang),
        ui=[
            _open_request_form(ctx, req),
            UIStep(op="click", target="@request.submit", say=ctx.t("Pressing Confirm and send", "নিশ্চিত করে পাঠাচ্ছি")),
            UIStep(
                op="expect",
                href=f"/requests/{req.id}",
                timeout=20000,
                say=ctx.t("Contacting nearby donors", "কাছের রক্তদাতাদের জানানো হচ্ছে"),
            ),
        ],
        did="request_submitting",
        watch=req.id,
    )


def _cancel_latest(ctx: ChatContext) -> Reply:
    req = ctx.db.scalar(
        select(BloodRequest)
        .where(BloodRequest.requester_id == ctx.user.id, BloodRequest.status.not_in(list(RequestStatus.CLOSED)))
        .order_by(BloodRequest.id.desc())
    )
    if req is None:
        return Reply(
            lang=ctx.lang, reply=ctx.t("You have no open request to cancel.", "বাতিল করার মতো কোনো চলমান অনুরোধ নেই।")
        )
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            f"Your open request is #{req.id} ({req.blood_group} at {req.hospital_name}). Cancel it from its page:",
            f"আপনার চলমান অনুরোধ #{req.id} ({req.hospital_name}-এ {req.blood_group})। এর পাতা থেকে বাতিল করুন:",
        ),
        actions=[{"label": ctx.t("Open request", "অনুরোধ খুলুন"), "href": f"/requests/{req.id}"}],
    )


def _my_status(ctx: ChatContext) -> Reply:
    reqs = list(
        ctx.db.scalars(
            select(BloodRequest)
            .where(BloodRequest.requester_id == ctx.user.id)
            .order_by(BloodRequest.id.desc())
            .limit(3)
        )
    )
    if not reqs:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "You haven't asked for blood yet. Tell me what you need and I'll start.",
                "আপনি এখনো কোনো অনুরোধ করেননি। কী লাগবে বলুন, আমি শুরু করছি।",
            ),
            suggestions=suggestions(ctx.lang),
        )
    lines = [
        f"#{r.id} · {r.blood_group or '?'} · {r.hospital_name or '?'}: {status_text(r.status, ctx.lang)}" for r in reqs
    ]
    return Reply(
        lang=ctx.lang,
        reply=ctx.t("Your latest requests:\n", "আপনার সাম্প্রতিক অনুরোধ:\n") + "\n".join(lines),
        actions=[{"label": f"#{r.id}", "href": f"/requests/{r.id}"} for r in reqs],
        ui=[UIStep(op="navigate", href="/requests", say=ctx.t("Opening your requests", "আপনার অনুরোধগুলো খুলছি"))]
        if ctx.can_act
        else [],
    )


# ---- donor profile ---------------------------------------------------------------


def _donor_flow(ctx: ChatContext, u: Understanding, message: str, state: dict) -> Reply | None:
    slots: dict = dict(state.get("slots") or {})
    prof = ctx.db.get(DonorProfile, ctx.user.id)
    asked = state.get("asked")

    if state.get("awaiting") == "confirm":
        if u.intent == "yes":
            return _save_donor_ui(ctx, slots) if ctx.can_act else _save_donor(ctx, slots)
        if u.intent not in ("help", "register_donor"):
            return None
    before = dict(slots)
    first_turn = not state.get("awaiting")
    # Fill slots from this message.
    if u.blood_group:
        slots["blood_group"] = u.blood_group
    if u.contact_phone:
        slots["phone"] = u.contact_phone
    if u.last_donation:
        slots["last_donation"] = u.last_donation
    if asked == "location" and _has(
        rule_parser.normalize(message), "here", "current", "my location", "ekhane", "এখানে", "বর্তমান"
    ):
        if ctx.lat is not None and ctx.lng is not None:
            slots.update(lat=ctx.lat, lng=ctx.lng, area=slots.get("area") or ctx.t("My location", "আমার অবস্থান"))
    place = None
    if u.area or asked == "location":
        place = geocode_area(u.area or message)
    if place:
        slots.update(area=place[0], lat=place[1], lng=place[2])
    # Fill the rest from what we already know.
    if prof:
        slots.setdefault("blood_group", prof.blood_group)
        slots.setdefault("lat", prof.lat)
        slots.setdefault("lng", prof.lng)
        slots.setdefault("area", prof.area)
        if prof.last_donation_date:
            slots.setdefault("last_donation", prof.last_donation_date.isoformat())
    if ctx.user.phone:
        slots.setdefault("phone", ctx.user.phone)
    if "lat" not in slots and ctx.lat is not None and ctx.lng is not None:
        slots.update(lat=ctx.lat, lng=ctx.lng, area=slots.get("area") or area_name(ctx.lat, ctx.lng, ctx.lang))

    order = ["blood_group", "phone", "location", "last_donation"]
    have = {"location": "lat" in slots, **{k: k in slots for k in order if k != "location"}}
    missing = [k for k in order if not have[k]]
    st = {"flow": "donor", "slots": slots}
    if missing:
        k = missing[0]
        q = {
            "blood_group": (
                ctx.t(
                    "Let's make your donor profile. What is your blood group?",
                    "চলুন আপনার রক্তদাতা প্রোফাইল বানাই। আপনার রক্তের গ্রুপ কী?",
                ),
                BLOOD_GROUPS,
            ),
            "phone": (
                ctx.t(
                    "Which mobile number should families call after you say yes?",
                    "আপনি রাজি হলে পরিবার কোন মোবাইল নম্বরে ফোন করবে?",
                ),
                [],
            ),
            "location": (
                ctx.t(
                    'Where do you usually stay? Say an area (like Mirpur or Dhanmondi), or tap "Use my location".',
                    'আপনি সাধারণত কোথায় থাকেন? এলাকার নাম বলুন (যেমন মিরপুর বা ধানমন্ডি), অথবা "আমার অবস্থান" চাপুন।',
                ),
                [ctx.t("Use my location", "আমার অবস্থান"), "Mirpur", "Dhanmondi", "Uttara"],
            ),
            "last_donation": (
                ctx.t(
                    'When did you last give blood? (YYYY-MM-DD, or say "never")',
                    'শেষ কবে রক্ত দিয়েছেন? (বছর-মাস-দিন, অথবা বলুন "কখনো না")',
                ),
                [ctx.t("Never", "কখনো না")],
            ),
        }[k]
        if asked == k and k == "location":
            q = (
                ctx.t(
                    'I couldn\'t find that place. Try a well-known area name, or tap "Use my location".',
                    'জায়গাটি খুঁজে পাইনি। পরিচিত এলাকার নাম লিখুন, অথবা "আমার অবস্থান" চাপুন।',
                ),
                q[1],
            )
        return Reply(
            lang=ctx.lang,
            reply=q[0],
            suggestions=q[1],
            actions=[{"label": ctx.t("Use the form instead", "ফর্মে করুন"), "href": "/donor"}],
            state={**st, "awaiting": "field", "asked": k},
            ui=_donor_fill_steps(ctx, slots, before, first_turn) if ctx.can_act else [],
        )
    last = slots["last_donation"]
    last_txt = ctx.t("never", "কখনো না") if last == "never" else last
    if ctx.mode == "guide" and ctx.can_act:
        # Guide: the person fills in the real form themselves; the cursor shows where.
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "I have everything. Now fill in the donor form yourself. I'll point at each box and tell you what to put in it.",
                "সব তথ্য পেয়েছি। এবার রক্তদাতার ফর্মটি নিজে পূরণ করুন। প্রতিটি ঘর দেখিয়ে দেব আর কী লিখতে হবে বলে দেব।",
            ),
            ui=_save_donor_ui(ctx, slots).ui,
            did="donor_saving",
            suggestions=suggestions(ctx.lang),
        )
    if ctx.mode == "manual":
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                f"Here's what to enter on the donor form: group {slots['blood_group']}, area {slots.get('area') or 'tap your spot on the map'}, phone {slots['phone']}, last donation {last_txt}. Tick “I agree” and press Save.",
                f"রক্তদাতার ফর্মে লিখুন: গ্রুপ {slots['blood_group']}, এলাকা {slots.get('area') or 'মানচিত্রে আপনার জায়গায় চাপুন'}, ফোন {slots['phone']}, শেষ রক্তদান {last_txt}। “সম্মতি” তে টিক দিয়ে সংরক্ষণ চাপুন।",
            ),
            actions=[{"label": ctx.t("Open the donor form", "রক্তদাতার ফর্ম খুলুন"), "href": "/donor"}],
            suggestions=suggestions(ctx.lang),
        )
    verb = ctx.t("update", "হালনাগাদ") if prof else ctx.t("create", "তৈরি")
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            f"I'll {verb} your donor profile: {slots['blood_group']}, near {slots.get('area') or 'your location'}, phone {slots['phone']}, last donation {last_txt}.\n"
            "You agree to be contacted for urgent requests nearby, and your number is shared only after you say yes. Save it?",
            f"আপনার রক্তদাতা প্রোফাইল {verb} করব: {slots['blood_group']}, {(slots.get('area') + '-এর কাছে') if slots.get('area') else 'আপনার বর্তমান অবস্থানে'}, ফোন {slots['phone']}, শেষ রক্তদান {last_txt}।\n"
            "কাছে জরুরি প্রয়োজনে আপনাকে জানানো হবে, আর আপনি রাজি হলেই শুধু নম্বর দেওয়া হবে। সংরক্ষণ করব?",
        ),
        suggestions=[ctx.t("Yes, save", "হ্যাঁ, সংরক্ষণ করুন"), ctx.t("No", "না")],
        state={**st, "awaiting": "confirm", "asked": None},
        ui=_donor_fill_steps(ctx, slots, before, first_turn) if ctx.can_act else [],
    )


def _donor_form_open(ctx: ChatContext) -> list[UIStep]:
    return [
        UIStep(op="navigate", href="/donor", say=ctx.t("Opening the donor form", "রক্তদাতার ফর্ম খুলছি")),
        # Already a donor? The page shows the profile; press Edit to open the form.
        UIStep(
            op="click",
            target="@donor.edit",
            if_missing="@donor.save",
            optional=True,
            say=ctx.t("Pressing Edit profile", "সম্পাদনা চাপছি"),
        ),
    ]


def _donor_fill_steps(ctx: ChatContext, slots: dict, before: dict, everything: bool = False) -> list[UIStep]:
    """Type what changed (or everything) into the donor form on screen."""

    def changed(*keys: str) -> bool:
        return everything or any(slots.get(k) != before.get(k) for k in keys)

    steps: list[UIStep] = []
    if slots.get("blood_group") and changed("blood_group"):
        g = slots["blood_group"]
        steps.append(UIStep(op="select", target="@donor.group", value=g, say=ctx.t(f"Choosing {g}", f"{g} বেছে নিচ্ছি")))
    if slots.get("lat") is not None and changed("lat", "lng"):
        where = slots.get("area") or ctx.t("your location", "আপনার অবস্থান")
        steps.append(
            UIStep(
                op="pick",
                target="@donor.map",
                lat=float(slots["lat"]),
                lng=float(slots["lng"]),
                say=ctx.t(f"Marking {where} on the map", f"মানচিত্রে {where} চিহ্নিত করছি"),
            )
        )
        if slots.get("area"):
            steps.append(
                UIStep(
                    op="fill", target="@donor.area", value=slots["area"], say=ctx.t("Typing the area", "এলাকার নাম লিখছি")
                )
            )
    if slots.get("phone") and changed("phone"):
        steps.append(
            UIStep(
                op="fill",
                target="@donor.phone",
                value=slots["phone"],
                say=ctx.t("Typing your phone number", "ফোন নম্বর লিখছি"),
            )
        )
    if slots.get("last_donation") and changed("last_donation"):
        last = slots["last_donation"]
        steps.append(
            UIStep(
                op="fill",
                target="@donor.last",
                value="" if last == "never" else last,
                say=ctx.t("Setting your last donation", "শেষ রক্তদানের তারিখ দিচ্ছি"),
            )
        )
    return _donor_form_open(ctx) + steps if steps or everything else []


def _save_donor_ui(ctx: ChatContext, slots: dict) -> Reply:
    """Fill the real donor form and press its Save button, in front of the person."""
    lat, lng = float(slots["lat"]), float(slots["lng"])
    if not (20.0 <= lat <= 27.0 and 88.0 <= lng <= 93.0):
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "That location is outside Bangladesh. Please pick it on the map.",
                "অবস্থানটি বাংলাদেশের বাইরে। মানচিত্রে বেছে নিন।",
            ),
            actions=[{"label": ctx.t("Open the form", "ফর্ম খুলুন"), "href": "/donor"}],
        )
    steps = _donor_fill_steps(ctx, slots, {}, everything=True) + [
        UIStep(op="check", target="@donor.consent", value="true", say=ctx.t("Ticking “I agree”", "সম্মতিতে টিক দিচ্ছি")),
        UIStep(op="click", target="@donor.save", say=ctx.t("Pressing Save", "সংরক্ষণ চাপছি")),
        UIStep(
            op="expect", target="@donor.view", timeout=12000, say=ctx.t("Saving your profile", "প্রোফাইল সংরক্ষণ হচ্ছে")
        ),
    ]
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            "Okay! I'm filling in your donor form and pressing Save. Watch the screen.",
            "ঠিক আছে! আপনার রক্তদাতা ফর্ম পূরণ করে সংরক্ষণ চাপছি। স্ক্রিনে দেখুন।",
        ),
        actions=[{"label": ctx.t("See my profile", "আমার প্রোফাইল"), "href": "/donor"}],
        suggestions=suggestions(ctx.lang),
        ui=steps,
        did="donor_saving",
    )


def _save_donor(ctx: ChatContext, slots: dict) -> Reply:
    # Same checks as the donor form (DonorIn): Bangladesh bounds and a valid number.
    lat, lng = float(slots["lat"]), float(slots["lng"])
    if not (20.0 <= lat <= 27.0 and 88.0 <= lng <= 93.0):
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "That location is outside Bangladesh. Please pick it on the map.",
                "অবস্থানটি বাংলাদেশের বাইরে। মানচিত্রে বেছে নিন।",
            ),
            actions=[{"label": ctx.t("Open the form", "ফর্ম খুলুন"), "href": "/donor"}],
        )
    last = None if slots.get("last_donation") in (None, "never") else date.fromisoformat(slots["last_donation"])
    prof = ctx.db.get(DonorProfile, ctx.user.id)
    if prof is None:
        import secrets

        prof = DonorProfile(
            user_id=ctx.user.id,
            label="D-" + secrets.token_hex(2).upper(),
            consent_at=ctx.now,
            blood_group=slots["blood_group"],
            lat=lat,
            lng=lng,
        )
        ctx.db.add(prof)
    prof.blood_group = slots["blood_group"]
    prof.lat, prof.lng = lat, lng
    prof.area = (slots.get("area") or "")[:120]
    prof.last_donation_date = last
    prof.available, prof.opt_out = True, False
    prof.consent_at = prof.consent_at or ctx.now
    if ctx.user.phone != slots["phone"]:
        ctx.user.phone, ctx.user.phone_verified = slots["phone"], False
    nxt = last + timedelta(days=get_rules()["cooldown_days"]) if last else None
    extra = ""
    if nxt and nxt > ctx.now.date():
        extra = ctx.t(
            f" You can be asked again from {nxt.isoformat()}.", f" {nxt.isoformat()} থেকে আবার আপনাকে জানানো হবে।"
        )
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            "Saved! You're now a RoktoDoot donor. Thank you. ❤️", "সংরক্ষণ হয়েছে! আপনি এখন রক্তদূতের একজন রক্তদাতা। ধন্যবাদ। ❤️"
        )
        + extra,
        actions=[{"label": ctx.t("See my profile", "আমার প্রোফাইল"), "href": "/donor"}],
        did="donor_saved",
        suggestions=suggestions(ctx.lang),
    )


def _availability(ctx: ChatContext, on: bool) -> Reply:
    prof = ctx.db.get(DonorProfile, ctx.user.id)
    if prof is not None and ctx.mode == "manual":
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                f"Open your donor profile and turn the “Available” switch {'on' if on else 'off'}.",
                f"রক্তদাতার প্রোফাইল খুলে “প্রস্তুত” সুইচটি {'চালু' if on else 'বন্ধ'} করুন।",
            ),
            actions=[{"label": ctx.t("My profile", "আমার প্রোফাইল"), "href": "/donor"}],
        )
    if prof is None:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "You're not a donor yet. Want me to make your donor profile?", "আপনি এখনো রক্তদাতা নন। প্রোফাইল বানিয়ে দেব?"
            ),
            suggestions=[ctx.t("Make me a donor", "আমি রক্তদাতা হতে চাই")],
        )
    if ctx.can_act:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t("Turning donating back on for you.", "আপনার রক্তদান আবার চালু করে দিচ্ছি।")
            if on
            else ctx.t("Pausing donating for you.", "আপনার রক্তদানে বিরতি দিচ্ছি।"),
            ui=[
                UIStep(op="navigate", href="/donor", say=ctx.t("Opening your donor profile", "রক্তদাতার প্রোফাইল খুলছি")),
                UIStep(
                    op="check",
                    target="@donor.available",
                    value="true" if on else "false",
                    say=ctx.t("Turning on Available", "প্রস্তুত চালু করছি")
                    if on
                    else ctx.t("Turning off Available", "প্রস্তুত বন্ধ করছি"),
                ),
            ],
            did="donor_saving",
        )
    prof.available = on
    return Reply(
        lang=ctx.lang,
        reply=ctx.t("You're available again. Thank you!", "আপনি আবার রক্ত দিতে প্রস্তুত। ধন্যবাদ!")
        if on
        else ctx.t(
            "Paused. You won't be contacted until you turn it back on.",
            "বিরতি দেওয়া হলো। আবার চালু না করা পর্যন্ত আপনাকে জানানো হবে না।",
        ),
        did="donor_saved",
        actions=[{"label": ctx.t("My profile", "আমার প্রোফাইল"), "href": "/donor"}],
    )


def _inbox(ctx: ChatContext) -> Reply:
    rows = list(
        ctx.db.scalars(
            select(OutreachAttempt).where(
                OutreachAttempt.donor_id == ctx.user.id, OutreachAttempt.response == "pending"
            )
        )
    )
    if not rows:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "Nobody is waiting for your answer right now. Thank you for being ready!",
                "এই মুহূর্তে কেউ আপনার উত্তরের অপেক্ষায় নেই। প্রস্তুত থাকার জন্য ধন্যবাদ!",
            ),
        )
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(f"{len(rows)} request(s) are waiting for your answer.", f"{len(rows)}টি অনুরোধ আপনার উত্তরের অপেক্ষায়।"),
        actions=[{"label": ctx.t("Open donor inbox", "ইনবক্স খুলুন"), "href": "/donor/inbox"}],
        ui=[UIStep(op="navigate", href="/donor/inbox", say=ctx.t("Opening your inbox", "ইনবক্স খুলছি"))]
        if ctx.can_act
        else [],
    )


def _blood_banks(ctx: ChatContext, u: Understanding) -> Reply:
    lat, lng = ctx.lat, ctx.lng
    if u.area:
        place = geocode_area(u.area)
        if place:
            lat, lng = place[1], place[2]
    if lat is None:
        prof = ctx.db.get(DonorProfile, ctx.user.id)
        if prof:
            lat, lng = prof.lat, prof.lng
    banks = list(ctx.db.scalars(select(BloodBank)))
    if lat is not None:
        banks.sort(key=lambda b: haversine_km(lat, lng, b.lat, b.lng))
    lines = []
    for b in banks[:3]:
        d = f" · {haversine_km(lat, lng, b.lat, b.lng):.1f} km" if lat is not None else ""
        lines.append(f"{b.name}{d} · {b.phone}")
    return Reply(
        lang=ctx.lang,
        reply=ctx.t("Nearest blood banks:\n", "কাছের ব্লাড ব্যাংক:\n") + "\n".join(lines),
        actions=[{"label": ctx.t(f"Call {b.name}", f"{b.name}-এ ফোন"), "href": f"tel:{b.phone}"} for b in banks[:2]],
    )


def _compatibility(ctx: ChatContext, u: Understanding) -> Reply:
    g = u.blood_group
    if not g:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t("Which blood group? For example: who can give to A+?", "কোন গ্রুপ? যেমন: A+ কে কারা দিতে পারে?"),
            suggestions=BLOOD_GROUPS,
        )
    donors = get_rules()["compatibility"][g]
    receivers = [r for r, ds in get_rules()["compatibility"].items() if g in ds]
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            f"A patient with {g} can receive from: {', '.join(donors)}.\nA {g} donor can give to: {', '.join(receivers)}.\n(Red cells. Doctors always cross-match first. Not medical advice.)",
            f"{g} রোগী নিতে পারেন: {', '.join(donors)} থেকে।\n{g} রক্তদাতা দিতে পারেন: {', '.join(receivers)}।\n(লোহিত কণিকা। ডাক্তার আগে ক্রসম্যাচ করেন। এটি চিকিৎসা পরামর্শ নয়।)",
        ),
    )


def _eligibility(ctx: ChatContext) -> Reply:
    days = get_rules()["cooldown_days"]
    prof = ctx.db.get(DonorProfile, ctx.user.id)
    if prof is None or not prof.last_donation_date:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                f"RoktoDoot asks donors to rest {days} days between donations. If you haven't donated recently, you can give now.",
                f"রক্তদূতে দুইবার রক্তদানের মাঝে {days} দিন বিশ্রাম নিতে বলা হয়। সম্প্রতি না দিয়ে থাকলে এখনই দিতে পারেন।",
            ),
        )
    nxt = prof.last_donation_date + timedelta(days=days)
    left = (nxt - ctx.now.date()).days
    if left <= 0:
        return Reply(lang=ctx.lang, reply=ctx.t("You can donate now. Thank you!", "আপনি এখনই রক্ত দিতে পারবেন। ধন্যবাদ!"))
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            f"You can donate again from {nxt.isoformat()} ({left} days left).",
            f"{nxt.isoformat()} থেকে আবার রক্ত দিতে পারবেন ({left} দিন বাকি)।",
        ),
    )


def _respond_pending(ctx: ChatContext, u: Understanding, accept: bool) -> Reply:
    """Accept or decline a pending donor outreach attempt via chat."""
    if ctx.mode == "manual":
        return Reply(
            lang=ctx.lang,
            reply=ctx.t("Open your donor inbox to reply to requests.", "অনুরোধের উত্তর দিতে আপনার ইনবক্স খুলুন।"),
            actions=[{"label": ctx.t("Open donor inbox", "ইনবক্স খুলুন"), "href": "/donor/inbox"}],
        )
    req_id = u.request_id
    if req_id is None:
        pending = list(
            ctx.db.scalars(
                select(OutreachAttempt)
                .where(OutreachAttempt.donor_id == ctx.user.id, OutreachAttempt.response == "pending")
                .order_by(OutreachAttempt.id.desc())
            )
        )
        if not pending:
            return Reply(
                lang=ctx.lang,
                reply=ctx.t(
                    "No pending request is waiting for your answer right now.",
                    "এই মুহূর্তে আপনার উত্তরের অপেক্ষায় কোনো অনুরোধ নেই।",
                ),
            )
        if len(pending) > 1:
            lines = []
            for a in pending[:5]:
                r = ctx.db.get(BloodRequest, a.request_id)
                if r:
                    lines.append(f"#{r.id} · {r.blood_group} · {r.hospital_name or '?'}")
            word = "Accept" if accept else "Decline"
            return Reply(
                lang=ctx.lang,
                reply=ctx.t(
                    f"You have multiple pending requests:\n"
                    + "\n".join(lines)
                    + f'\nSay "{word} #ID" or open your inbox.',
                    "আপনার একাধিক অনুরোধ অপেক্ষায় আছে:\n"
                    + "\n".join(lines)
                    + "\nকোনটিতে উত্তর দেবেন নম্বরসহ লিখুন (যেমন #5) অথবা ইনবক্স খুলুন।",
                ),
                actions=[{"label": ctx.t("Open donor inbox", "ইনবক্স খুলুন"), "href": "/donor/inbox"}],
            )
        req_id = pending[0].request_id

    req = ctx.db.get(BloodRequest, req_id)
    if req is None:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(f"I couldn't find request #{req_id}.", f"অনুরোধ #{req_id} খুঁজে পাওয়া যায়নি।"),
        )
    try:
        result = outreach.respond(ctx.db, req, ctx.user, accept, ctx.now)
    except (PermissionError, ValueError) as e:
        return Reply(
            lang=ctx.lang,
            reply=str(e),
            actions=[{"label": ctx.t("Open donor inbox", "ইনবক্স খুলুন"), "href": "/donor/inbox"}],
        )

    if result == "accepted":
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                f"Thank you! You accepted request #{req.id} ({req.blood_group} at {req.hospital_name or 'the hospital'}). "
                f"Contact the family at {req.contact_phone}.",
                f"ধন্যবাদ! আপনি অনুরোধ #{req.id} ({req.hospital_name or 'হাসপাতাল'}-এ {req.blood_group}) গ্রহণ করেছেন। "
                f"পরিবারের নম্বর: {req.contact_phone}।",
            ),
            actions=[{"label": ctx.t("Open donor inbox", "ইনবক্স খুলুন"), "href": "/donor/inbox"}],
            did="inbox_updated",
        )
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            f"Recorded your decline for request #{req.id}. Thank you for letting us know.",
            f"অনুরোধ #{req.id}-এর জন্য অপারগতা জানানো হয়েছে। জানানোর জন্য ধন্যবাদ।",
        ),
        actions=[{"label": ctx.t("Open donor inbox", "ইনবক্স খুলুন"), "href": "/donor/inbox"}],
        did="inbox_updated",
    )


def _fulfil_request(ctx: ChatContext, u: Understanding) -> Reply:
    """Mark an accepted blood request as fulfilled from chat."""
    if ctx.mode == "manual":
        return Reply(
            lang=ctx.lang,
            reply=ctx.t("Open your request page to mark it fulfilled.", "সম্পন্ন হিসেবে চিহ্নিত করতে আপনার অনুরোধের পাতা খুলুন।"),
            actions=[{"label": ctx.t("My requests", "আমার অনুরোধ"), "href": "/requests"}],
        )
    req: BloodRequest | None = None
    if u.request_id:
        req = ctx.db.get(BloodRequest, u.request_id)
        if req is None or (ctx.user.role != "admin" and req.requester_id != ctx.user.id):
            return Reply(
                lang=ctx.lang,
                reply=ctx.t("I couldn't find that request in your account.", "আপনার অ্যাকাউন্টে সেই অনুরোধটি পাওয়া যায়নি।"),
                actions=[{"label": ctx.t("My requests", "আমার অনুরোধ"), "href": "/requests"}],
            )
    else:
        req = ctx.db.scalar(
            select(BloodRequest)
            .where(BloodRequest.requester_id == ctx.user.id, BloodRequest.status == RequestStatus.ACCEPTED)
            .order_by(BloodRequest.id.desc())
        )
        if req is None:
            return Reply(
                lang=ctx.lang,
                reply=ctx.t(
                    "You don't have an accepted request waiting to be marked fulfilled.",
                    "সম্পন্ন হিসেবে চিহ্নিত করার মতো কোনো গৃহীত অনুরোধ নেই।",
                ),
                actions=[{"label": ctx.t("My requests", "আমার অনুরোধ"), "href": "/requests"}],
            )
    try:
        followup.confirm_donation(ctx.db, req, ctx.user, ctx.now)
    except ValueError as e:
        return Reply(
            lang=ctx.lang,
            reply=str(e),
            actions=[{"label": ctx.t("Open request", "অনুরোধ খুলুন"), "href": f"/requests/{req.id}"}],
        )
    cooldown = get_rules()["cooldown_days"]
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            f"Donation confirmed for request #{req.id}! We thanked the donor and started their {cooldown}-day rest period.",
            f"অনুরোধ #{req.id}-এর রক্তদান সম্পন্ন হয়েছে! রক্তদাতাকে ধন্যবাদ জানানো হয়েছে এবং {cooldown} দিনের বিশ্রাম শুরু হয়েছে।",
        ),
        actions=[{"label": ctx.t("Open request", "অনুরোধ খুলুন"), "href": f"/requests/{req.id}"}],
        did="request_updated",
    )


def _nearby_donors(ctx: ChatContext, u: Understanding, message: str) -> Reply:
    """Count compatible, eligible, non-fatigued donors near a hospital or area without leaking PII."""
    if not u.blood_group:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "Which blood group should I check? For example: \"How many O+ donors near Evercare?\"",
                "কোন রক্তের গ্রুপ খুঁজব? যেমন: \"এভারকেয়ারের কাছে কতজন O+ রক্তদাতা আছে?\"",
            ),
            suggestions=BLOOD_GROUPS,
        )

    place_label: str | None = None
    lat: float | None = None
    lng: float | None = None

    h_match = rule_parser.match_hospital(rule_parser.normalize(message), _hospitals(ctx.db))
    if h_match:
        h = ctx.db.get(Hospital, h_match["id"])
        if h:
            place_label, lat, lng = h.name, h.lat, h.lng
    if lat is None and u.area:
        place = geocode_area(u.area)
        if place:
            place_label, lat, lng = place
    if lat is None and ctx.lat is not None and ctx.lng is not None:
        place_label, lat, lng = ctx.t("your area", "আপনার এলাকা"), ctx.lat, ctx.lng
    if lat is None:
        prof = ctx.db.get(DonorProfile, ctx.user.id)
        if prof:
            place_label, lat, lng = (prof.area or ctx.t("your area", "আপনার এলাকা")), prof.lat, prof.lng

    if lat is None or lng is None:
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "Which hospital or Dhaka area should I check around? (e.g. Dhaka Medical, Evercare, Mirpur)",
                "কোন হাসপাতাল বা এলাকার আশেপাশে খুঁজব? (যেমন ঢাকা মেডিকেল, এভারকেয়ার, মিরপুর)",
            ),
            actions=[{"label": ctx.t("Find donors", "রক্তদাতা খুঁজুন"), "href": "/"}],
        )

    probe = BloodRequest(requester_id=ctx.user.id, blood_group=u.blood_group, lat=lat, lng=lng)
    within_10 = matching.find_candidates(ctx.db, probe, 10.0, ctx.now)
    within_25 = matching.find_candidates(ctx.db, probe, 25.0, ctx.now)
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            f"Near {place_label}, there are {len(within_10)} eligible compatible donor(s) for {u.blood_group} within 10 km "
            f"({len(within_25)} within 25 km), ready and rested.",
            f"{place_label}-এর ১০ কিমির মধ্যে {u.blood_group}-এর জন্য {len(within_10)} জন যোগ্য রক্তদাতা প্রস্তুত আছেন "
            f"(২৫ কিমির মধ্যে {len(within_25)} জন)।",
        ),
        actions=[{"label": ctx.t("Start a search", "খোঁজ শুরু করুন"), "href": "/"}],
        suggestions=suggestions(ctx.lang),
    )


def _list_hospitals(ctx: ChatContext) -> Reply:
    """List supported hospitals (nearest first when user coordinates are available)."""
    hospitals = list(ctx.db.scalars(select(Hospital).order_by(Hospital.name)))
    if not hospitals:
        return Reply(lang=ctx.lang, reply=ctx.t("No hospitals loaded yet.", "এখনো কোনো হাসপাতালের তথ্য নেই।"))
    if ctx.lat is not None and ctx.lng is not None:
        hospitals.sort(key=lambda h: haversine_km(ctx.lat, ctx.lng, h.lat, h.lng))
    lines = []
    for h in hospitals[:8]:
        d = f" · {haversine_km(ctx.lat, ctx.lng, h.lat, h.lng):.1f} km" if ctx.lat is not None and ctx.lng is not None else ""
        lines.append(f"• {h.name} ({h.city}){d}")
    return Reply(
        lang=ctx.lang,
        reply=ctx.t("Supported hospitals on RoktoDoot:\n", "রক্তদূতে যুক্ত হাসপাতালসমূহ:\n") + "\n".join(lines),
        actions=[{"label": ctx.t("Request blood", "রক্ত চান"), "href": "/"}],
    )


def _admin_summary(ctx: ChatContext) -> Reply:
    """Summarize held review queue and live platform counters for admins."""
    if ctx.user.role != "admin":
        return Reply(
            lang=ctx.lang,
            reply=ctx.t(
                "Platform stats and held-request reviews are only available to admins.",
                "প্ল্যাটফর্মের পরিসংখ্যান ও হোল্ড অনুরোধ দেখার সুবিধা শুধু অ্যাডমিনদের জন্য।",
            ),
        )
    held_rows = list(
        ctx.db.scalars(
            select(BloodRequest).where(BloodRequest.status == RequestStatus.HELD).order_by(BloodRequest.id.desc())
        )
    )
    searching = ctx.db.scalar(
        select(func.count()).select_from(BloodRequest).where(BloodRequest.status.in_(RequestStatus.SEARCHING))
    ) or 0
    fulfilled = ctx.db.scalar(
        select(func.count()).select_from(BloodRequest).where(BloodRequest.status == RequestStatus.FULFILLED)
    ) or 0
    donors_available = ctx.db.scalar(
        select(func.count())
        .select_from(DonorProfile)
        .where(DonorProfile.available.is_(True), DonorProfile.opt_out.is_(False))
    ) or 0
    held_preview = ", ".join(f"#{r.id} ({r.blood_group or '?'})" for r in held_rows[:5]) or ctx.t("none", "নেই")
    return Reply(
        lang=ctx.lang,
        reply=ctx.t(
            f"Admin summary: {len(held_rows)} held ({held_preview}) · {searching} searching · "
            f"{fulfilled} fulfilled · {donors_available} donors available.",
            f"অ্যাডমিন রিপোর্ট: {len(held_rows)}টি হোল্ড ({held_preview}) · {searching}টি খোঁজ চলছে · "
            f"{fulfilled}টি সম্পন্ন · {donors_available} জন রক্তদাতা প্রস্তুত।",
        ),
        actions=[{"label": ctx.t("Open Admin", "অ্যাডমিন খুলুন"), "href": "/admin"}],
    )


_FAQ_TOPICS: list[tuple[tuple[str, ...], str, str]] = [
    (
        ("thank", "thanks", "dhonnobad", "ধন্যবাদ"),
        "You're welcome! Let me know whenever you need blood or want to update your donor status.",
        "আপনাকেও ধন্যবাদ! রক্তের প্রয়োজন হলে বা প্রোফাইল আপডেট করতে চাইলে বলুন।",
    ),
    (
        ("privacy", "phone number", "hide my", "গোপন", "নম্বর"),
        "Donor names and phone numbers stay hidden behind anonymous codes (like D-4A2F) until a donor explicitly accepts your request.",
        "রক্তদাতা অনুরোধ গ্রহণ না করা পর্যন্ত তাঁদের নাম ও ফোন নম্বর গোপন কোডের (যেমন D-4A2F) আড়ালে সুরক্ষিত থাকে।",
    ),
    (
        ("wave", "escalation", "how does it work", "ওয়েভ", "কীভাবে কাজ"),
        "RoktoDoot searches in expanding waves: Wave 1 contacts the closest compatible donors (5 km), Wave 2 expands to 10 km, Wave 3 reaches 25 km, and if needed it shows nearby blood banks and alerts volunteers.",
        "রক্তদূত ধাপে ধাপে খোঁজে: প্রথম ওয়েভে ৫ কিমি, দ্বিতীয় ওয়েভে ১০ কিমি এবং তৃতীয় ওয়েভে ২৫ কিমির যোগ্য রক্তদাতাদের জানানো হয়; না পেলে কাছের ব্লাড ব্যাংক দেখানো হয়।",
    ),
    (
        ("trust", "score", "held", "ট্রাস্ট", "হোল্ড"),
        "Every request is checked by our Trust Agent (rate limits, valid hospital & contact details). Unusually flagged requests are held briefly for a volunteer admin to approve.",
        "প্রতিটি অনুরোধ আমাদের ট্রাস্ট এজেন্ট যাচাই করে। সন্দেহজনক কিছু থাকলে স্বেচ্ছাসেবক অ্যাডমিন যাচাই করার জন্য অনুরোধটি সাময়িক হোল্ড করা হয়।",
    ),
    (
        ("pause", "delete my profile", "বিরতি"),
        "Pausing only pauses donor outreach alerts—it keeps your donor profile and history intact, and you can resume anytime.",
        "বিরতি দিলে শুধু রক্তদানের অনুরোধ আসা সাময়িক বন্ধ থাকে—আপনার প্রোফাইল ও তথ্য মুছে যায় না, যেকোনো সময় আবার চালু করতে পারবেন।",
    ),
    (
        ("tips", "before donating", "after donating", "requirements", "খাওয়া", "বয়স", "ওজন", "নিয়ম"),
        "Before donating, drink plenty of water, eat a light meal, and rest well. The hospital team will check haemoglobin, blood pressure, and eligibility before collection (this is general info, not medical advice).",
        "রক্তদানের আগে পর্যাপ্ত পানি পান করুন, হালকা খাবার খান এবং বিশ্রাম নিন। রক্ত নেওয়ার আগে হাসপাতালের দল হিমোগ্লোবিন ও রক্তচাপ পরীক্ষা করবেন (এটি সাধারণ তথ্য, চিকিৎসা পরামর্শ নয়)।",
    ),
]


def _faq_reply(ctx: ChatContext, message: str) -> Reply | None:
    """Offline bilingual answers for common platform & blood-donation questions."""
    t = rule_parser.normalize(message)
    for keywords, en, bn in _FAQ_TOPICS:
        if _has(t, *keywords):
            return Reply(lang=ctx.lang, reply=ctx.t(en, bn), suggestions=suggestions(ctx.lang))
    return None
