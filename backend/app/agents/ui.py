# ruff: noqa: E501  (bilingual phrase lists are long by nature)
"""UI Agent: lets the chat assistant use the website the way a person would.

The browser sends a small snapshot of what is on screen (buttons, links, fields, with
their labels and values). For a request like "open settings", "type 0171... in phone",
"press Find donors" or "turn on dark mode", this module plans a few steps:

    navigate · click · fill · select · check · pick (a map spot) · scroll · back · expect

The browser then carries them out in front of the person: a cursor moves to each
control, highlights it, types letter by letter and clicks, with a caption saying what
it is doing. Nothing here changes data by itself; the page's own buttons do that, with
the page's own checks.

Planning: Gemini (when configured) reads the snapshot and the message; without it, or if
its answer is not valid, phrase rules in English, Bangla and Banglish do the job.
"""

import json
import logging
import re
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

from ..config import get_settings
from . import rule_parser

log = logging.getLogger("roktodoot.ui")

Lang = Literal["en", "bn"]


# --------------------------------------------------------------------------- what the page sends


class PageEl(BaseModel):
    """One control on screen. `id` is "e3"-style, valid for this snapshot only."""

    id: str = Field(max_length=12)
    kind: str = Field(max_length=16)  # button, link, input, textarea, select, checkbox, switch, radiogroup
    label: str = Field(default="", max_length=160)
    alt: str | None = Field(default=None, max_length=160)  # the same label in the other language
    value: str | None = Field(default=None, max_length=200)
    checked: bool | None = None
    options: list[str] | None = None  # select and radio groups
    href: str | None = Field(default=None, max_length=300)
    agent: str | None = Field(default=None, max_length=60)  # stable key, e.g. "request.phone"


class PageInfo(BaseModel):
    path: str = Field(default="/", max_length=300)
    title: str = Field(default="", max_length=200)
    elements: list[PageEl] = Field(default_factory=list, max_length=160)


# --------------------------------------------------------------------------- what the browser does


Op = Literal["navigate", "click", "fill", "select", "check", "pick", "scroll", "back", "expect", "wait", "setting"]


class UIStep(BaseModel):
    op: Op
    # "#e3" (snapshot id), "@request.phone" (stable key) or plain label text.
    target: str | None = None
    value: str | None = None
    href: str | None = None  # navigate; expect: the path the page should reach
    lat: float | None = None
    lng: float | None = None
    say: str = ""  # caption shown beside the cursor and in the chat's step list
    optional: bool = False  # skip quietly when the control isn't there
    if_missing: str | None = None  # only do this step when that target is NOT on screen
    timeout: int | None = Field(default=None, ge=200, le=30000)  # ms to wait for the target


class Plan(BaseModel):
    reply: str
    steps: list[UIStep] = Field(default_factory=list, max_length=20)


def T(lang: Lang, en: str, bn: str) -> str:
    return bn if lang == "bn" else en


# --------------------------------------------------------------------------- places

# href, English names, Bangla and Banglish names
DESTINATIONS: list[tuple[str, tuple[str, str], list[str]]] = [
    (
        "/",
        ("Home", "হোম"),
        ["home", "homepage", "home page", "main page", "start page", "হোম", "মূল পাতা", "প্রথম পাতা", "shuru"],
    ),
    (
        "/request/new?form=1",
        ("the request form", "অনুরোধের ফর্ম"),
        [
            "request form",
            "blood request form",
            "new request",
            "blood form",
            "নতুন অনুরোধ",
            "অনুরোধের ফর্ম",
            "অনুরোধ ফর্ম",
            "notun onurodh",
            "request er form",
        ],
    ),
    (
        "/requests",
        ("Requests", "অনুরোধ"),
        [
            "requests",
            "my requests",
            "request list",
            "request page",
            "অনুরোধগুলো",
            "অনুরোধের তালিকা",
            "আমার অনুরোধ",
            "অনুরোধ",
            "amar request",
            "request gulo",
        ],
    ),
    ("/donor/inbox", ("Donor inbox", "রক্তদাতার ইনবক্স"), ["inbox", "donor inbox", "ইনবক্স"]),
    (
        "/donor",
        ("Donor profile", "রক্তদাতার প্রোফাইল"),
        [
            "donor profile",
            "my profile",
            "profile",
            "donor page",
            "প্রোফাইল",
            "রক্তদাতা প্রোফাইল",
            "ডোনার প্রোফাইল",
            "রক্তদাতার প্রোফাইল",
            "amar profile",
        ],
    ),
    (
        "/notifications",
        ("Alerts", "বার্তা"),
        ["alerts", "alert", "notifications", "notification", "বার্তা", "নোটিফিকেশন", "এলার্ট", "অ্যালার্ট", "বিজ্ঞপ্তি"],
    ),
    ("/settings", ("Settings", "সেটিংস"), ["settings", "setting", "preferences", "সেটিংস", "সেটিং"]),
    ("/admin", ("Admin", "অ্যাডমিন"), ["admin", "admin page", "অ্যাডমিন", "এডমিন"]),
]

_OPEN = r"(?:open|go to|go|goto|take me to|bring me to|show me|show|navigate to|visit|switch to the|kholo|khulo|kholen|khulun|jao|jan|niye jao|dekhao|dekhan|খোলো|খোল|খুলুন|খুলে দাও|যাও|যান|নিয়ে যাও|নিয়ে চলো|দেখাও|দেখান)"
_CLICK = r"(?:click|press|tap|hit|push|chapo|chapun|chap dao|tipo|tipun|tip dao|click koro|click korun|ক্লিক করো|ক্লিক করুন|ক্লিক|চাপো|চাপুন|চেপে দাও|টিপো|টিপুন|টিপে দাও)"
_FILLERS = r"\b(?:the|a|an|button|link|please|for me|on|page|পাতা|বাটন|বোতাম|টা|টি|তে|এ|e|te|ta|ti|plz|pls)\b"


def _norm(s: str) -> str:
    s = rule_parser.normalize(s or "")
    s = re.sub(r"[“”\"'‘’()\[\]{}.,!?;:।]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def find_destination(text: str) -> tuple[str, tuple[str, str]] | None:
    t = _norm(text)
    best = None
    for href, names, aliases in DESTINATIONS:
        for a in aliases:
            if re.search(r"(?<![a-zঀ-৿])" + re.escape(a) + r"(?![a-z])", t):
                if best is None or len(a) > best[0]:
                    best = (len(a), href, names)
    return (best[1], best[2]) if best else None


# --------------------------------------------------------------------------- matching labels

# Bangla and Banglish words people use for things whose label is in English (and back).
SYNONYMS = {
    "ফোন": "phone",
    "মোবাইল": "phone",
    "নম্বর": "phone",
    "নাম্বার": "phone",
    "mobile": "phone",
    "number": "phone",
    "nombor": "phone",
    "হাসপাতাল": "hospital",
    "haspatal": "hospital",
    "হসপিটাল": "hospital",
    "গ্রুপ": "group",
    "রক্তের গ্রুপ": "blood group",
    "grup": "group",
    "ব্যাগ": "bags",
    "bag": "bags",
    "units": "bags",
    "unit": "bags",
    "এলাকা": "area",
    "elaka": "area",
    "জায়গা": "area",
    "তারিখ": "date",
    "শেষ": "last",
    "শেষবার": "last time",
    "জরুরি": "urgency",
    "জরুরী": "urgency",
    "joruri": "urgency",
    "urgent": "urgency",
    "নাম": "name",
    "nam": "name",
    "খুঁজুন": "find",
    "খোঁজো": "find",
    "খুঁজো": "find",
    "khujo": "find",
    "khujun": "find",
    "রক্তদাতা": "donors",
    "সংরক্ষণ": "save",
    "সেভ": "save",
    "save koro": "save",
    "পাঠান": "send",
    "পাঠাও": "send",
    "pathao": "send",
    "pathan": "send",
    "নিশ্চিত": "confirm",
    "বাতিল": "cancel",
    "batil": "cancel",
    "সম্পাদনা": "edit",
    "এডিট": "edit",
    "সাইন আউট": "sign out",
    "লগ আউট": "sign out",
    "logout": "sign out",
    "log out": "sign out",
    "ডার্ক": "dark",
    "লাইট": "light",
    "অন্ধকার": "dark",
    "সম্মতি": "agree",
    "রাজি": "agree",
    "মেনু": "menu",
    "ভাষা": "language",
    "ফর্ম": "form",
    "সাহায্য": "help",
}


def _variants(s: str) -> list[str]:
    n = _norm(s)
    out = [n]
    for bn, en in SYNONYMS.items():
        if bn in n:
            out.append(n.replace(bn, en))
    # Bangla case endings on the last word ("ফোনে", "হাসপাতালের", "নম্বরে")
    out.append(re.sub(r"(?:ের|কে|তে|য়ে|য়|ে|র)(?=\s|$)", "", n))
    return [o for o in dict.fromkeys(out) if o]


def _score(label: str, target: str) -> float:
    if not label or not target:
        return 0.0
    if label == target:
        return 1.0
    if target in label:
        return 0.9 if len(target) >= 3 else 0.5
    if len(label) >= 3 and label in target:
        return 0.75
    lt, tt = set(label.split()), set(target.split())
    if not lt or not tt:
        return 0.0
    common = lt & tt
    return 0.7 * len(common) / max(len(tt), 1) if common else 0.0


def match_element(page: PageInfo | None, target: str, kinds: set[str] | None = None) -> PageEl | None:
    if not page:
        return None
    best, best_s = None, 0.0
    tvars = _variants(target)
    for el in page.elements:
        if kinds and el.kind not in kinds:
            continue
        labels = (
            [_norm(el.label)]
            + ([_norm(el.alt)] if el.alt else [])
            + ([_norm(el.agent.split(".")[-1])] if el.agent else [])
        )
        s = max((_score(lv, tv) for lv in labels for tv in tvars), default=0.0)
        if s > best_s:
            best, best_s = el, s
    return best if best_s >= 0.5 else None


def _quote(s: str) -> str:
    return "“" + s.strip()[:60] + "”"


def _name(el: PageEl) -> str:
    """A control's label, as it reads mid-sentence."""
    return re.sub(r"[\s?.:!।]+$", "", el.label.strip())[:60] or (el.agent or "").split(".")[-1]


# --------------------------------------------------------------------------- rule-based planner

_DARK = re.compile(
    r"(?<![a-z])(dark|night|ডার্ক|অন্ধকার|নাইট|রাতের|light|লাইট|system|সিস্টেম)(?![a-z])\s*(mode|theme|মোড|থিম)?"
)


def _settings_shortcut(t: str, lang: Lang, page: PageInfo | None, ui_lang: Lang) -> Plan | None:
    on_settings = bool(page and page.path.startswith("/settings"))
    go = (
        [] if on_settings else [UIStep(op="navigate", href="/settings", say=T(lang, "Opening Settings", "সেটিংস খুলছি"))]
    )

    # App language
    if re.search(
        r"(switch|change|make|set|turn|koro|করো|করুন|কর|চাই|dekhao|দেখাও).*?(bangla|bengali|বাংলা)|(bangla|bengali|বাংলা)(y|য়|তে|te)?\s*(switch|change|kor|করো|করুন|দেখাও|dekhao|chai|চাই)",
        t,
    ) and re.search(
        r"(app|site|website|page|screen|ui|menu|language|সাইট|ওয়েবসাইট|পাতা|অ্যাপ|ভাষা|switch|change|দেখাও|dekhao)", t
    ):
        if ui_lang == "bn":
            return Plan(reply=T(lang, "The app is already in Bangla.", "অ্যাপ এখন বাংলাতেই আছে।"))
        return Plan(
            reply=T(lang, "Switching the app to Bangla.", "অ্যাপটি বাংলায় করে দিচ্ছি।"),
            steps=[
                UIStep(op="click", target="@nav.lang", say=T(lang, "Pressing the language button", "ভাষার বোতাম চাপছি"))
            ],
        )
    if re.search(
        r"(switch|change|make|set|turn|koro|করো|করুন|কর|দেখাও|dekhao).*?(english|ইংরেজি|ইংলিশ)|(english|ইংরেজি|ইংলিশ)(e|তে|এ)?\s*(switch|change|kor|করো|করুন|দেখাও|dekhao)",
        t,
    ):
        if ui_lang == "en":
            return Plan(reply=T(lang, "The app is already in English.", "অ্যাপ এখন ইংরেজিতেই আছে।"))
        return Plan(
            reply=T(lang, "Switching the app to English.", "অ্যাপটি ইংরেজিতে করে দিচ্ছি।"),
            steps=[
                UIStep(op="click", target="@nav.lang", say=T(lang, "Pressing the language button", "ভাষার বোতাম চাপছি"))
            ],
        )

    # Light / dark / night
    m = _DARK.search(t)
    if m and (m.group(2) or re.search(r"\b(turn|switch|make|set|on|off)\b|চালু|করো|করুন|\bkor|\bchalu", t)):
        word = m.group(1)
        mode = (
            "night"
            if word in ("night", "নাইট", "রাতের")
            else "dark"
            if word in ("dark", "ডার্ক", "অন্ধকার")
            else "system"
            if word in ("system", "সিস্টেম")
            else "light"
        )
        names = {
            "light": ("Light", "লাইট"),
            "dark": ("Dark", "ডার্ক"),
            "night": ("Night", "নাইট"),
            "system": ("System", "সিস্টেম"),
        }[mode]
        return Plan(
            reply=T(lang, f"Turning on {names[0].lower()} mode.", f"{names[1]} মোড চালু করছি।"),
            steps=go
            + [
                UIStep(
                    op="click",
                    target=f"@settings.mode.{mode}",
                    say=T(lang, f"Choosing {names[0]}", f"{names[1]} বেছে নিচ্ছি"),
                )
            ],
        )

    # Theme
    theme = (
        "crimson"
        if re.search(r"crimson|ক্রিমসন", t)
        else "material"
        if re.search(r"material|ম্যাটেরিয়াল|মেটেরিয়াল", t)
        else None
    )
    if theme and re.search(r"theme|থিম|use|switch|change|কর|kor|চাই|chai|set", t):
        name = ("Crimson Night", "ক্রিমসন নাইট") if theme == "crimson" else ("Material 3", "ম্যাটেরিয়াল ৩")
        return Plan(
            reply=T(lang, f"Switching to the {name[0]} theme.", f"{name[1]} থিমে বদলে দিচ্ছি।"),
            steps=go
            + [
                UIStep(
                    op="click",
                    target=f"@settings.theme.{theme}",
                    say=T(lang, f"Choosing {name[0]}", f"{name[1]} বেছে নিচ্ছি"),
                )
            ],
        )

    # Menu style
    menu = (
        "glass"
        if re.search(r"glass|গ্লাস|কাচ", t)
        else "sidebar"
        if re.search(r"sidebar|side bar|সাইডবার", t)
        else "rail"
        if re.search(r"\brail\b|রেল", t)
        else None
    )
    if menu and re.search(r"menu|মেনু|style|use|switch|change|কর|kor|চাই|set", t):
        name = {
            "glass": ("Frosted glass", "ফ্রস্টেড গ্লাস"),
            "sidebar": ("Sidebar", "সাইডবার"),
            "rail": ("Floating rail", "ভাসমান রেল"),
        }[menu]
        return Plan(
            reply=T(lang, f"Changing the menu to {name[0]}.", f"মেনু {name[1]} করে দিচ্ছি।"),
            steps=go
            + [
                UIStep(
                    op="click",
                    target=f"@settings.menu.{menu}",
                    say=T(lang, f"Choosing {name[0]}", f"{name[1]} বেছে নিচ্ছি"),
                )
            ],
        )

    # Assistant mode: change it right away, no page needed.
    bot = (
        "auto"
        if re.search(r"\bauto(matic)?\b|অটো|স্বয়ংক্রিয়", t)
        else "guide"
        if re.search(r"\bguide\b|গাইড|দেখিয়ে দাও|shikhao|শেখাও", t)
        else "manual"
        if re.search(r"\bmanual\b|ম্যানুয়াল", t)
        else "ask"
        if re.search(r"\bask( me)? first\b|আগে জিজ্ঞেস", t)
        else None
    )
    if bot and re.search(r"mode|মোড|switch|turn|use|set|kor|করো|করুন|চালু|chalu", t):
        name = {
            "auto": ("Auto", "অটো"),
            "guide": ("Guide me", "দেখিয়ে দাও"),
            "manual": ("Manual", "ম্যানুয়াল"),
            "ask": ("Ask first", "আগে জিজ্ঞেস"),
        }[bot]
        about = {
            "auto": (
                "I'll do everything myself and won't stop to ask before sending.",
                "আমি নিজেই সব করব, পাঠানোর আগে আর জিজ্ঞেস করব না।",
            ),
            "guide": (
                "I'll point at what to press and what to type, and you do it.",
                "কোথায় চাপতে আর কী লিখতে হবে দেখিয়ে দেব, আপনি করবেন।",
            ),
            "manual": (
                "I'll only answer and give you links. I won't touch the website.",
                "শুধু উত্তর আর লিংক দেব, ওয়েবসাইটে কিছু করব না।",
            ),
            "ask": (
                "I'll do the work, but ask you before sending or saving anything.",
                "কাজ আমি করব, কিন্তু কিছু পাঠানো বা সংরক্ষণের আগে জিজ্ঞেস করব।",
            ),
        }[bot]
        return Plan(
            reply=T(lang, f"Assistant mode: {name[0]}. {about[0]}", f"সহকারীর মোড: {name[1]}। {about[1]}"),
            steps=[
                UIStep(
                    op="setting",
                    target="botMode",
                    value=bot,
                    say=T(lang, f"Switching to {name[0]}", f"{name[1]} মোড চালু করছি"),
                )
            ],
        )

    # Show or hide what the assistant does on the page
    if re.search(r"(show|hide|don'?t show|dekhabe na|dekhio na|দেখাবে না|দেখিও না|লুকাও|দেখাও|lukao)", t) and re.search(
        r"(what you do|what you( re| are)? doing|actions?|cursor|steps|kaj|কাজ|কী করছ|ki korcho|কার্সর)", t
    ):
        show = not re.search(r"hide|\bdon ?t\b|\bdo not\b|dekhabe na|dekhio na|দেখাবে না|দেখিও না|লুকাও|lukao", t)
        return Plan(
            reply=T(
                lang,
                "Okay, I'll show each step on the screen."
                if show
                else "Okay, I'll work quietly without showing each step.",
                "ঠিক আছে, প্রতিটি ধাপ স্ক্রিনে দেখাব।" if show else "ঠিক আছে, ধাপগুলো না দেখিয়ে চুপচাপ কাজ করব।",
            ),
            steps=[
                UIStep(
                    op="setting",
                    target="botShow",
                    value="true" if show else "false",
                    say=T(lang, "Changing how I work", "কাজের ধরন বদলাচ্ছি"),
                )
            ],
        )

    # Font
    font = (
        "outfit"
        if re.search(r"outfit|আউটফিট", t)
        else "sora"
        if re.search(r"\bsora\b|সোরা", t)
        else "grotesk"
        if re.search(r"grotesk|space|গ্রোটেস্ক", t)
        else "jakarta"
        if re.search(r"jakarta|জাকার্তা", t)
        else "roboto"
        if re.search(r"roboto|রোবোটো", t)
        else None
    )
    if font and re.search(r"font|ফন্ট|letter|lekha|লেখা|use|switch|change|kor|করো|set", t):
        name = {
            "outfit": "Outfit + Anek Bangla",
            "sora": "Sora + Noto Sans Bengali",
            "grotesk": "Space Grotesk + Anek Bangla",
            "jakarta": "Plus Jakarta Sans + Noto Sans Bengali",
            "roboto": "Roboto + Noto Sans Bengali",
        }[font]
        return Plan(
            reply=T(lang, f"Changing the font to {name}.", f"ফন্ট বদলে {name} করছি।"),
            steps=go
            + [
                UIStep(
                    op="click", target=f"@settings.font.{font}", say=T(lang, f"Choosing {name}", f"{name} বেছে নিচ্ছি")
                )
            ],
        )

    # Text size
    if re.search(r"(text|font|letter|lekha|লেখা|অক্ষর|ফন্ট)", t) and re.search(
        r"(big|bigger|large|larger|small|smaller|normal|default|boro|choto|বড়|ছোট|স্বাভাবিক)", t
    ):
        size = (
            "xl"
            if re.search(r"extra|very|aro|আরও|অনেক|xl", t)
            else "l"
            if re.search(r"big|large|boro|বড়", t)
            else "s"
            if re.search(r"small|choto|ছোট", t)
            else "m"
        )
        name = {
            "s": ("Small", "ছোট"),
            "m": ("Default", "স্বাভাবিক"),
            "l": ("Large", "বড়"),
            "xl": ("Extra large", "অনেক বড়"),
        }[size]
        return Plan(
            reply=T(lang, f"Setting the text size to {name[0].lower()}.", f"লেখার আকার {name[1]} করছি।"),
            steps=go
            + [
                UIStep(
                    op="click",
                    target=f"@settings.size.{size}",
                    say=T(lang, f"Choosing {name[0]}", f"{name[1]} বেছে নিচ্ছি"),
                )
            ],
        )
    return None


def plan_rules(text: str, lang: Lang, page: PageInfo | None, ui_lang: Lang) -> Plan | None:
    """Website commands by phrase rules. None when the message isn't one."""
    t = _norm(text)
    if not t:
        return None

    s = _settings_shortcut(t, lang, page, ui_lang)
    if s:
        return s

    # Scroll and back
    if re.fullmatch(
        r"(?:please |plz )?(?:scroll|go|move)?\s*(down|niche|নিচে)(?: jao| যাও| নামো| namo| scroll koro| স্ক্রল করো)?(?: please)?",
        t,
    ) or re.search(r"\bscroll down\b|নিচে (যাও|নামো|স্ক্রল)|niche (jao|namo)", t):
        return Plan(
            reply=T(lang, "Scrolling down.", "নিচে নামছি।"),
            steps=[UIStep(op="scroll", value="down", say=T(lang, "Scrolling down", "নিচে যাচ্ছি"))],
        )
    if re.search(r"\bscroll up\b|\bgo up\b|\bto the top\b|উপরে (যাও|ওঠো|স্ক্রল)|upore (jao|utho)", t):
        return Plan(
            reply=T(lang, "Going back up.", "উপরে যাচ্ছি।"),
            steps=[UIStep(op="scroll", value="up", say=T(lang, "Scrolling up", "উপরে যাচ্ছি"))],
        )
    if re.fullmatch(
        r"(?:please )?(?:go )?back|previous page|আগের পাতা(?:য় যাও)?|ফিরে যাও|pichone jao|pichhe jao|ager page e jao", t
    ):
        return Plan(
            reply=T(lang, "Going back.", "আগের পাতায় ফিরছি।"),
            steps=[UIStep(op="back", say=T(lang, "Going back", "ফিরে যাচ্ছি"))],
        )

    # Type / fill: "type 0171... in phone", "fill phone with 0171...", "phone e 0171... likho", "ফোনে 0171... লেখো"
    m = (
        re.match(
            r"^(?:please )?(?:type|write|enter|put|input)\s+(.+?)\s+(?:in|into|on|as|for)\s+(?:the\s+)?(.+?)(?:\s+(?:field|box))?$",
            t,
        )
        or None
    )
    value = field = None
    loose = False
    if m:
        value, field = m.group(1), m.group(2)
    else:
        m = re.match(r"^(?:please )?(?:fill|set|change)\s+(?:the\s+|in\s+)?(.+?)\s+(?:with|to|as)\s+(.+)$", t)
        if m:
            field, value = m.group(1), m.group(2)
        else:
            m = re.match(
                r"^(.+?)\s+(?:e|te|এ|তে)?\s*(.+?)\s+(?:likho|lekho|likhe dao|likhun|dao|din|boshao|লেখো|লিখো|লিখুন|লিখে দাও|দাও|দিন|বসাও)$",
                t,
            )
            if m and len(m.group(1)) <= 30:
                field, value, loose = m.group(1), m.group(2), True
    if field and value:
        el = match_element(page, field, {"input", "textarea", "select", "radiogroup"})
        if el is None:
            # "amake rokto dao" is a sentence, not a form command: let the chat handle it.
            return None if loose else _not_found(lang, field, page)
        raw = text.strip()
        # Keep the value as the person wrote it (case, digits), when we can find it.
        idx = raw.lower().find(value[:12])
        val = raw[idx : idx + len(value)] if idx >= 0 else value
        if el.kind in ("select", "radiogroup"):
            g = rule_parser.parse_blood_group(rule_parser.normalize(val))
            val = g or val
            return Plan(
                reply=T(lang, f"Choosing {_quote(val)} for {_name(el)}.", f"{_name(el)}-এ {_quote(val)} বেছে নিচ্ছি।"),
                steps=[
                    UIStep(
                        op="select", target=f"#{el.id}", value=val, say=T(lang, f"Choosing {val}", f"{val} বেছে নিচ্ছি")
                    )
                ],
            )
        if (
            "phone" in _norm(el.label + " " + (el.agent or ""))
            or el.kind == "input"
            and re.fullmatch(r"[\d০-৯+\- ]{6,}", val)
        ):
            val = rule_parser.parse_phone(rule_parser.normalize(val)) or val
        return Plan(
            reply=T(lang, f"Typing {_quote(val)} in {_name(el)}.", f"{_name(el)}-এ {_quote(val)} লিখছি।"),
            steps=[
                UIStep(
                    op="fill",
                    target=f"#{el.id}",
                    value=val,
                    say=T(lang, f"Typing in {_name(el)}", f"{_name(el)}-এ লিখছি"),
                )
            ],
        )

    # Choose an option: "choose O+", "select Square Hospital for hospital", "O+ বেছে নাও"
    m = re.match(
        r"^(?:please )?(?:choose|select|pick)\s+(.+?)(?:\s+(?:in|for|as|from)\s+(?:the\s+)?(.+))?$", t
    ) or re.match(
        r"^(?:(.+?)\s+(?:e|te|এ|তে)\s+)?(.+?)\s+(?:বেছে নাও|বেছে নিন|বাছাই করো|select koro|choose koro|beche nao)$", t
    )
    if m:
        el = None
        if t.startswith(("choose", "select", "pick", "please")):
            val, field = m.group(1), m.group(2)
        else:
            field, val = m.group(1), m.group(2)
            if not field:
                # "হাসপাতালে Square Hospital বেছে নিন": the field is the first word(s), ending and all.
                words = val.split()
                for i in range(1, min(len(words), 4)):
                    hit = match_element(page, " ".join(words[:i]), {"select", "radiogroup"})
                    if hit:
                        el, val = hit, " ".join(words[i:])
                        break
        if el is None:
            el = match_element(page, field, {"select", "radiogroup"}) if field else None
        if el is None and page:
            g = rule_parser.parse_blood_group(rule_parser.normalize(val))
            want = _variants(g or val)
            for e in page.elements:
                if (
                    e.kind in ("select", "radiogroup")
                    and e.options
                    and any(
                        _score(_norm(o.split("=", 1)[-1]), w) >= 0.9 or _norm(o.split("=", 1)[0]) == w
                        for o in e.options
                        for w in want
                    )
                ):
                    el = e
                    break
        if el is not None:
            g = rule_parser.parse_blood_group(rule_parser.normalize(val))
            raw = text.strip()
            idx = raw.lower().find(val[:12])
            shown = g or (raw[idx : idx + len(val)] if idx >= 0 else val)
            return Plan(
                reply=T(
                    lang, f"Choosing {_quote(shown)} for {_name(el)}.", f"{_name(el)}-এ {_quote(shown)} বেছে নিচ্ছি।"
                ),
                steps=[
                    UIStep(
                        op="select",
                        target=f"#{el.id}",
                        value=shown,
                        say=T(lang, f"Choosing {shown}", f"{shown} বেছে নিচ্ছি"),
                    )
                ],
            )

    # Turn a switch or tick box on/off: "turn off available", "consent tick koro"
    m = re.match(
        r"^(?:please )?(?:turn|switch|tick|untick|check|uncheck)\s+(on|off)?\s*(?:the\s+)?(.+?)\s*(on|off)?$", t
    )
    if m and (m.group(1) or m.group(3) or t.startswith(("tick", "untick", "check", "uncheck"))):
        el = match_element(page, m.group(2), {"checkbox", "switch"})
        if el:
            on = not (t.startswith(("untick", "uncheck")) or "off" in (m.group(1), m.group(3)))
            return Plan(
                reply=T(
                    lang, f"Turning {_name(el)} {'on' if on else 'off'}.", f"{_name(el)} {'চালু' if on else 'বন্ধ'} করছি।"
                ),
                steps=[
                    UIStep(
                        op="check",
                        target=f"#{el.id}",
                        value="true" if on else "false",
                        say=T(
                            lang,
                            f"{'Turning on' if on else 'Turning off'} {_name(el)}",
                            f"{_name(el)} {'চালু' if on else 'বন্ধ'} করছি",
                        ),
                    )
                ],
            )

    # Click: "click find donors", "Find donors e click koro", "সংরক্ষণ চাপুন"
    m = re.match(rf"^(?:please )?{_CLICK}\s+(?:on\s+)?(.+)$", t) or re.match(
        rf"^(.+?)\s+(?:e |এ |তে |te )?{_CLICK}$", t
    )
    if m:
        what = re.sub(_FILLERS, " ", m.group(1)).strip() or m.group(1)
        el = match_element(page, what, {"button", "link", "switch", "checkbox", "radio", "tab"}) or match_element(
            page, what
        )
        if el is None:
            dest = find_destination(what)
            if dest:
                return _navigate_plan(lang, dest)
            return _not_found(lang, what, page)
        return Plan(
            reply=T(lang, f"Pressing {_quote(el.label)}.", f"{_quote(el.label)} চাপছি।"),
            steps=[
                UIStep(
                    op="click",
                    target=f"#{el.id}",
                    say=T(lang, f"Pressing {_quote(el.label)}", f"{_quote(el.label)} চাপছি"),
                )
            ],
        )

    # Open a page: "open settings", "settings e jao", "প্রোফাইল দেখাও"
    if re.search(rf"(?:^|\s){_OPEN}(?:\s|$)", t) or re.search(rf"{_OPEN}$", t):
        dest = find_destination(t)
        if dest:
            return _navigate_plan(lang, dest)
    return None


def _navigate_plan(lang: Lang, dest: tuple[str, tuple[str, str]]) -> Plan:
    href, names = dest
    return Plan(
        reply=T(lang, f"Opening {names[0]}.", f"{names[1]} খুলছি।"),
        steps=[UIStep(op="navigate", href=href, say=T(lang, f"Opening {names[0]}", f"{names[1]} খুলছি"))],
    )


def _not_found(lang: Lang, what: str, page: PageInfo | None) -> Plan:
    names = [
        e.label
        for e in (page.elements if page else [])
        if e.kind in ("button", "link") and e.label and not (e.href or "").startswith("http")
    ][:8]
    hint = (
        (T(lang, "\nOn this page I can press: ", "\nএই পাতায় চাপতে পারি: ") + ", ".join(_quote(n) for n in names))
        if names
        else ""
    )
    return Plan(
        reply=T(lang, f"I couldn't find {_quote(what)} on this page.", f"এই পাতায় {_quote(what)} খুঁজে পাইনি।") + hint
    )


# --------------------------------------------------------------------------- Gemini planner

PLAN_PROMPT = """You operate the RoktoDoot website for the user, like a careful assistant using the mouse and keyboard.
The page the user is on: {path} ("{title}").
Controls on screen (id, kind, label, [alt label], value, options):
{elements}
Pages you can open: {pages}

The user said: {message}

Return JSON: {{"reply": short message in {lang_name} saying what you will do, "steps": [...]}}.
Each step: op = navigate (href) | click (target) | fill (target, value) | select (target, value: an option's text or value) |
check (target, value "true"/"false") | scroll (value "up"/"down") | back; target = "#id" from the list above;
say = a 2-6 word caption in {lang_name} (e.g. "Typing the phone number").
Rules: use only ids from the list (or navigate first, then target by visible label text). Never invent data the user did
not give. Don't press buttons that send, save, delete or sign out unless the user clearly asked for that.
If the request is not about using the website, return {{"reply": "", "steps": []}}."""


def plan_gemini(text: str, lang: Lang, page: PageInfo | None) -> Plan | None:
    s = get_settings()
    if not s.gemini_api_key or s.env == "test":
        return None
    els = "\n".join(
        f"#{e.id} {e.kind} {json.dumps(e.label, ensure_ascii=False)}"
        + (f" [{e.alt}]" if e.alt else "")
        + (f" value={json.dumps(e.value, ensure_ascii=False)}" if e.value else "")
        + (f" checked={e.checked}" if e.checked is not None else "")
        + (f" options={e.options[:25]}" if e.options else "")
        + (f" href={e.href}" if e.href else "")
        for e in (page.elements if page else [])
    )
    prompt = PLAN_PROMPT.format(
        path=page.path if page else "/",
        title=page.title if page else "",
        elements=els or "(none)",
        pages=", ".join(f"{h} ({n[0]})" for h, n, _ in DESTINATIONS),
        message=text,
        lang_name="Bangla (Bengali script)" if lang == "bn" else "English",
    )
    try:
        from google import genai

        client = genai.Client(api_key=s.gemini_api_key)
        resp = client.models.generate_content(
            model=s.gemini_model,
            contents=prompt,
            config={"response_mime_type": "application/json", "response_schema": Plan},
        )
        plan = Plan.model_validate(json.loads(resp.text))
    except (ValidationError, ValueError, KeyError, TypeError) as e:
        log.warning("UI plan rejected: %s", e)
        return None
    except Exception as e:  # network, quota, bad key
        log.warning("UI planner unavailable: %s", e)
        return None
    if not plan.steps:
        return None
    ids = {e.id for e in (page.elements if page else [])}
    hrefs = {h for h, _, _ in DESTINATIONS}
    for st in plan.steps:
        if st.op == "navigate" and (
            not st.href
            or (st.href.split("?")[0] not in {h.split("?")[0] for h in hrefs} and not st.href.startswith("/requests/"))
        ):
            return None
        if st.target and st.target.startswith("#") and st.target[1:] not in ids:
            return None
    return plan


def plan(text: str, lang: Lang, page: PageInfo | None, ui_lang: Lang, llm: bool = True) -> tuple[Plan | None, str]:
    p = plan_rules(text, lang, page, ui_lang)
    if p:
        return p, "rules"
    if llm:
        g = plan_gemini(text, lang, page)
        if g:
            return g, "llm"
    return None, "rules"


def looks_like_command(text: str) -> bool:
    """A quick test for "this is about using the website", to decide whether to ask the planner."""
    t = _norm(text)
    return bool(
        re.search(rf"(?:^|\s){_CLICK}(?:\s|$)|{_CLICK}$", t)
        or re.search(r"^(?:type|write|enter|fill|set|scroll|select|choose|tick|untick|turn)\b", t)
        or re.search(r"(likho|lekho|লেখো|লিখুন|লিখে দাও|বেছে নাও|বেছে নিন|select koro|beche nao|scroll|চাপো|চাপুন|টিপুন)", t)
        or (re.search(rf"(?:^|\s){_OPEN}(?:\s|$)|{_OPEN}$", t) and find_destination(t))
    )
