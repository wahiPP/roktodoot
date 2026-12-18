"""Chat Agent: replies in the person's language, and uses the website for them."""

from app.agents.chat import detect_lang
from app.agents.ui import PageInfo, plan_rules
from app.models import BloodRequest, DonorProfile, RequestStatus, User

from .conftest import login


def say(client, h, message, state=None, lang="en", **kw):
    r = client.post("/chat", json={"message": message, "state": state or {}, "lang": lang, **kw}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


REQUEST_FORM = {
    "path": "/request/new?id=1",
    "title": "Check the details",
    "elements": [
        {
            "id": "e1",
            "kind": "radiogroup",
            "label": "Blood group",
            "options": ["O-", "O+", "A+"],
            "agent": "request.group",
        },
        {"id": "e2", "kind": "input", "label": "Bags", "agent": "request.units"},
        {
            "id": "e3",
            "kind": "select",
            "label": "Hospital",
            "options": ["1=Dhaka Medical College Hospital"],
            "agent": "request.hospital",
        },
        {"id": "e4", "kind": "input", "label": "Contact phone", "agent": "request.phone"},
        {"id": "e5", "kind": "button", "label": "Confirm and send", "agent": "request.submit"},
        {"id": "e6", "kind": "link", "label": "Settings", "href": "/settings"},
    ],
}


# ---------------------------------------------------------------- language


def test_reply_language_follows_the_message_not_the_app():
    assert detect_lang("I need blood", "bn") == ("en", True)
    assert detect_lang("amar rokto lagbe", "en") == ("bn", True)  # Banglish is Bangla
    assert detect_lang("আমার রক্ত লাগবে", "en") == ("bn", True)
    assert detect_lang("please reply in bangla", "en") == ("bn", True)
    assert detect_lang("dark mode on koro", "en") == ("bn", True)  # English words, Bangla grammar
    assert detect_lang("nearest blood bank", "bn") == ("en", True)  # English words only
    # Numbers, groups and yes/no keep the conversation's language.
    assert detect_lang("01712345678", "bn") == ("bn", False)
    assert detect_lang("O+", "en") == ("en", False)
    assert detect_lang("yes", "bn") == ("bn", False)


def test_english_message_gets_english_reply_in_bangla_app(client):
    h = login(client, "lang1@test.org")
    r = say(client, h, "who can give to A+?", lang="bn")
    assert r["lang"] == "en" and "can receive" in r["reply"]


def test_banglish_message_gets_bangla_reply_in_english_app(client):
    h = login(client, "lang2@test.org")
    r = say(client, h, "Dhaka Medical e O+ lagbe, 2 bag", lang="en")
    assert r["lang"] == "bn" and "নম্বর" in r["reply"]
    # A bare phone number keeps the conversation in Bangla.
    r = say(client, h, "01712345678", r["state"], lang="en", reply_lang="bn")
    assert r["lang"] == "bn"


# ---------------------------------------------------------------- website commands


def test_commands_in_english_bangla_and_banglish():
    page = PageInfo.model_validate(REQUEST_FORM)
    cases = {
        "open settings": ("navigate", None, None),
        "সেটিংস খোলো": ("navigate", None, None),
        "press confirm and send": ("click", "#e5", None),
        "confirm and send e click koro": ("click", "#e5", None),
        "type 01712345678 in contact phone": ("fill", "#e4", "01712345678"),
        "ফোনে 01712345678 লেখো": ("fill", "#e4", "01712345678"),
        "phone e 01712345678 likho": ("fill", "#e4", "01712345678"),
        "choose O+": ("select", "#e1", "O+"),
        "turn on dark mode": ("click", "@settings.mode.dark", None),
        "ডার্ক মোড চালু করো": ("click", "@settings.mode.dark", None),
        "scroll down": ("scroll", None, "down"),
    }
    for message, (op, target, value) in cases.items():
        p = plan_rules(message, "en", page, "en")
        assert p is not None, message
        last = p.steps[-1]
        assert last.op == op, message
        if target:
            assert last.target == target, message
        if value:
            assert last.value == value, message
    # Ordinary sentences are not commands.
    for message in ["amake rokto dao", "I need blood", "use my location", "yes, start"]:
        assert plan_rules(message, "en", page, "en") is None, message


def test_chat_plans_steps_only_when_the_browser_can_act(client):
    h = login(client, "ui1@test.org")
    r = say(client, h, "open settings", page=REQUEST_FORM, can_act=True)
    assert r["ui"][0]["op"] == "navigate" and r["ui"][0]["href"] == "/settings"
    r = say(client, h, "সেটিংস খোলো", page=REQUEST_FORM, can_act=True)
    assert r["lang"] == "bn" and "খুলছি" in r["reply"] and r["ui"]
    r = say(client, h, "press banana", page=REQUEST_FORM, can_act=True)
    assert not r["ui"] and "couldn't find" in r["reply"] and "Confirm and send" in r["reply"]


# ---------------------------------------------------------------- forms filled on screen


def test_request_form_is_filled_and_sent_on_screen(client, db):
    h = login(client, "ui2@test.org")
    r = say(client, h, "Dhaka Medical e O+ lagbe, 2 bag", can_act=True)
    rid = r["state"]["request_id"]
    assert r["ui"] == [r["ui"][0]] and r["ui"][0]["href"] == f"/request/new?id={rid}"
    r = say(client, h, "01712345678", r["state"], can_act=True, reply_lang="bn")
    fills = {s["target"]: s["value"] for s in r["ui"] if s["op"] == "fill"}
    assert fills["@request.phone"] == "01712345678"
    r = say(client, h, "yes", r["state"], can_act=True, reply_lang="bn")
    ops = [(s["op"], s.get("target") or s.get("href")) for s in r["ui"]]
    assert ("click", "@request.submit") in ops and ("expect", f"/requests/{rid}") in ops
    assert r["lang"] == "bn" and r["state"] == {}
    db.expire_all()
    # The page's own button sends it, so nothing was published from the chat itself.
    assert db.get(BloodRequest, rid).status == RequestStatus.PARSED


def test_donor_form_is_filled_and_saved_on_screen(client, db):
    h = login(client, "ui3@test.org")
    r = say(client, h, "donor hote chai, amar group O-, 01611111111, never donated", lat=23.75, lng=90.39, can_act=True)
    assert r["state"]["awaiting"] == "confirm"
    first = [s.get("target") or s.get("href") for s in r["ui"]]
    assert first[0] == "/donor" and "@donor.group" in first and "@donor.map" in first
    r = say(client, h, "ha", r["state"], can_act=True)
    targets = [s.get("target") for s in r["ui"]]
    assert targets[-3:] == ["@donor.consent", "@donor.save", "@donor.view"]
    pick = next(s for s in r["ui"] if s["op"] == "pick")
    assert pick["lat"] == 23.75 and pick["lng"] == 90.39
    user = db.query(User).filter_by(email="ui3@test.org").one()
    db.expire_all()
    assert db.get(DonorProfile, user.id) is None  # the form's Save button saves it


def test_pause_uses_the_switch_on_the_profile(client, db):
    h = login(client, "ui4@test.org")
    say(client, h, "donor hote chai, amar group O-, 01611111111, never donated", lat=23.75, lng=90.39)
    user = db.query(User).filter_by(email="ui4@test.org").one()
    r = say(
        client,
        h,
        "yes",
        {
            "flow": "donor",
            "awaiting": "confirm",
            "slots": {
                "blood_group": "O-",
                "phone": "01611111111",
                "lat": 23.75,
                "lng": 90.39,
                "last_donation": "never",
            },
        },
    )
    assert r["did"] == "donor_saved"
    r = say(client, h, "pause donating", can_act=True)
    assert r["ui"][-1] == {**r["ui"][-1], "op": "check", "target": "@donor.available", "value": "false"}
    db.expire_all()
    assert db.get(DonorProfile, user.id).available  # the switch on the page does it


# ---------------------------------------------------------------- modes


def test_auto_mode_sends_without_asking_and_follows_the_request(client, db):
    h = login(client, "auto@test.org")
    r = say(client, h, "Dhaka Medical e O+ lagbe, 2 bag, 01712345678", can_act=True, mode="auto")
    rid = r["state"].get("request_id") or r["watch"]
    ops = [(s["op"], s.get("target") or s.get("href")) for s in r["ui"]]
    assert ops[0] == ("navigate", f"/request/new?id={rid}")
    assert ("click", "@request.submit") in ops  # no "shall I?" question
    assert r["watch"] == rid and r["state"] == {}


def test_ask_mode_still_asks_and_server_path_follows_too(client, db):
    h = login(client, "ask@test.org")
    r = say(client, h, "Dhaka Medical e O+ lagbe, 2 bag, 01712345678", can_act=True, mode="ask")
    assert r["state"]["awaiting"] == "confirm" and not any(s.get("target") == "@request.submit" for s in r["ui"])
    r = say(client, h, "yes", r["state"])  # no browser: the server sends it
    assert r["did"] == "request_confirmed" and r["watch"] == r["actions"][0]["href"].split("/")[-1].isdigit() * int(
        r["actions"][0]["href"].split("/")[-1]
    )


def test_guide_mode_points_at_send_and_manual_mode_only_links(client, db):
    h = login(client, "guide@test.org")
    r = say(client, h, "Dhaka Medical e O+ lagbe, 2 bag, 01712345678", can_act=True, mode="guide")
    assert any(s.get("target") == "@request.submit" for s in r["ui"]) and "দেখিয়ে দিচ্ছি" in r["reply"]
    h = login(client, "manual@test.org")
    r = say(client, h, "Dhaka Medical e O+ lagbe, 2 bag, 01712345678", can_act=True, mode="manual")
    rid = r["watch"]
    assert r["ui"] == [] and r["actions"][0]["href"] == f"/request/new?id={rid}"
    db.expire_all()
    assert db.get(BloodRequest, rid).status == RequestStatus.PARSED  # the person sends it themselves


def test_mode_font_and_quiet_commands():
    from app.agents.ui import plan_rules

    p = plan_rules("auto mode on koro", "bn", None, "en")
    assert p.steps[0].op == "setting" and p.steps[0].target == "botMode" and p.steps[0].value == "auto"
    p = plan_rules("don't show what you're doing", "en", None, "en")
    assert p.steps[0].target == "botShow" and p.steps[0].value == "false"
    p = plan_rules("use sora font", "en", None, "en")
    assert p.steps[-1].target == "@settings.font.sora"


def test_reply_language_setting_and_read_aloud_without_a_key(client):
    h = login(client, "replyin@test.org")
    r = say(client, h, "who can give to A+?", reply_in="bn")
    assert r["lang"] == "bn" and "থেকে" in r["reply"]
    r = say(client, h, "amar rokto lagbe", reply_in="en")
    assert r["lang"] == "en"
    # No Gemini key in tests: the server says read-aloud isn't available, and the app explains.
    res = client.post("/chat/speak", json={"text": "হ্যালো", "lang": "bn"}, headers=h)
    assert res.status_code == 503
