"""Chat Agent: understanding (rules), and the actions it takes over several turns."""

from app.agents.chat import understand_rules
from app.models import BloodRequest, DonorProfile, RequestStatus, User

from .conftest import login


def say(client, h, message, state=None, lang="en", **kw):
    r = client.post("/chat", json={"message": message, "state": state or {}, "lang": lang, **kw}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def test_understands_english_bangla_and_banglish():
    assert understand_rules("Dhaka Medical e O+ lagbe, 2 bag").intent == "request_blood"
    assert understand_rules("ঢাকা মেডিকেলে ও পজিটিভ ২ ব্যাগ লাগবে").intent == "request_blood"
    assert understand_rules("I want to become a donor").intent == "register_donor"
    assert understand_rules("আমি রক্তদাতা হতে চাই").intent == "register_donor"
    assert understand_rules("amar request er status ki").intent == "my_status"
    assert understand_rules("who can give to A+?").intent == "compatibility"
    assert understand_rules("হ্যাঁ").intent == "yes"
    assert understand_rules("na").intent == "no"
    assert understand_rules("nearest blood bank").intent == "blood_banks"
    assert understand_rules("pause donating").intent == "pause"


def test_chat_finds_blood_after_asking_for_missing_details(client, db):
    h = login(client, "family@test.org")
    r = say(client, h, "Dhaka Medical e O+ lagbe, 2 bag")
    assert r["state"]["asked"] == "contact_phone"  # phone was missing
    r = say(client, h, "01712345678", r["state"])
    assert r["state"]["awaiting"] == "confirm"
    assert "O+" in r["reply"] and "Dhaka Medical" in r["reply"]
    rid = r["state"]["request_id"]
    r = say(client, h, "yes", r["state"])
    assert r["did"] == "request_confirmed"
    db.expire_all()
    req = db.get(BloodRequest, rid)
    assert req.status not in (RequestStatus.PARSED, RequestStatus.CANCELLED)
    assert any(a["href"] == f"/requests/{rid}" for a in r["actions"])


def test_chat_replies_in_bangla_for_bangla_text(client):
    h = login(client, "bn@test.org")
    r = say(client, h, "ঢাকা মেডিকেলে বি পজিটিভ ১ ব্যাগ লাগবে")
    assert r["lang"] == "bn"
    assert "নম্বর" in r["reply"]


def test_saying_no_cancels_the_draft(client, db):
    h = login(client, "fam2@test.org")
    r = say(client, h, "Square hospital e A- 1 bag lagbe 01812345678")
    assert r["state"]["awaiting"] == "confirm"
    rid = r["state"]["request_id"]
    r = say(client, h, "no", r["state"])
    db.expire_all()
    assert db.get(BloodRequest, rid).status == RequestStatus.CANCELLED
    assert "stopped" in r["reply"]
    assert r["state"] == {}


def test_chat_registers_a_donor_with_consent(client, db):
    h = login(client, "newdonor@test.org")
    r = say(client, h, "I want to become a donor")
    assert r["state"]["asked"] == "blood_group"
    r = say(client, h, "B+", r["state"])
    assert r["state"]["asked"] == "phone"
    r = say(client, h, "01911111111", r["state"])
    assert r["state"]["asked"] == "location"
    r = say(client, h, "I live in Mirpur", r["state"])
    assert r["state"]["asked"] == "last_donation"
    r = say(client, h, "never", r["state"])
    assert r["state"]["awaiting"] == "confirm"
    user = db.query(User).filter_by(email="newdonor@test.org").one()
    assert db.get(DonorProfile, user.id) is None  # nothing saved before "yes"
    r = say(client, h, "yes", r["state"])
    assert r["did"] == "donor_saved"
    db.expire_all()
    prof = db.get(DonorProfile, user.id)
    assert prof.blood_group == "B+" and prof.area == "Mirpur" and prof.available
    assert db.get(User, user.id).phone == "01911111111"


def test_chat_uses_browser_location_for_donor(client, db):
    h = login(client, "geo@test.org")
    r = say(client, h, "donor hote chai, amar group O-, 01611111111, never donated", lat=23.75, lng=90.39)
    assert r["state"]["awaiting"] == "confirm"
    r = say(client, h, "ha", r["state"])
    user = db.query(User).filter_by(email="geo@test.org").one()
    db.expire_all()
    assert db.get(DonorProfile, user.id).lat == 23.75


def test_pause_status_compatibility_and_banks(client):
    h = login(client, "misc@test.org")
    assert "not a donor" in say(client, h, "pause donating")["reply"]
    assert "haven't asked" in say(client, h, "status of my request")["reply"]
    r = say(client, h, "who can give to AB-?")
    assert "AB-, A-, B-, O-" in r["reply"]
    r = say(client, h, "nearest blood bank", lat=23.73, lng=90.39)
    assert r["actions"][0]["href"].startswith("tel:")


def test_chat_needs_sign_in(client):
    assert client.post("/chat", json={"message": "hi"}).status_code == 401


def test_status_words_are_friendly_in_alerts():
    from app.notify import render

    assert (
        render("status_change", request_id=3, status="FULFILLED")["en"]
        == "Your request #3 is now complete: the blood was received."
    )


def test_question_about_pausing_does_not_toggle_availability(client, db, monkeypatch):
    from app.agents import chat as chat_agent

    from .conftest import make_donor

    donor = make_donor(db, group="O+", available=True, email="pauseq@test.org")
    h = login(client, donor.email)

    called = {"llm": 0}

    def fake_gemini(text, context, reply_lang=None):
        called["llm"] += 1
        return None

    monkeypatch.setattr(chat_agent, "understand_gemini", fake_gemini)

    r = say(client, h, "If I pause donating, does it delete my profile?")
    assert called["llm"] == 1  # fast-path skipped because this is a question, not a short command
    assert "profile" in r["reply"].lower()
    assert r["did"] is None
    db.expire_all()
    assert db.get(DonorProfile, donor.id).available is True

    # Short command still hits fast-path without invoking Gemini
    called["llm"] = 0
    r2 = say(client, h, "pause donating")
    assert called["llm"] == 0
    assert r2["did"] == "donor_saved"
    db.expire_all()
    assert db.get(DonorProfile, donor.id).available is False


def test_donor_accepts_and_requester_fulfils_via_chat(client, db):
    from .conftest import dmch, make_donor

    hospital = dmch(db)
    donor = make_donor(db, group="O+", lat=hospital.lat, lng=hospital.lng, email="chatdonor@test.org")
    fam_h = login(client, "chatfam@test.org")
    donor_h = login(client, donor.email)

    r = say(client, fam_h, "Dhaka Medical e O+ 1 bag lagbe 01712345678")
    rid = r["state"]["request_id"]
    say(client, fam_h, "yes", r["state"])

    # Donor accepts the pending outreach from chat
    acc = say(client, donor_h, f"Accept request #{rid}")
    assert acc["did"] == "inbox_updated"
    assert str(rid) in acc["reply"]
    db.expire_all()
    assert db.get(BloodRequest, rid).status == RequestStatus.ACCEPTED

    # Requester marks donation done from chat
    done = say(client, fam_h, "Donation done")
    assert done["did"] == "request_updated"
    db.expire_all()
    assert db.get(BloodRequest, rid).status == RequestStatus.FULFILLED


def test_donor_declines_pending_via_chat(client, db):
    from app.models import OutreachAttempt

    from .conftest import dmch, make_donor

    hospital = dmch(db)
    donor = make_donor(db, group="A+", lat=hospital.lat, lng=hospital.lng, email="dec@test.org")
    fam_h = login(client, "decfam@test.org")
    donor_h = login(client, donor.email)

    r = say(client, fam_h, "Dhaka Medical e A+ 1 bag lagbe 01799998888")
    rid = r["state"]["request_id"]
    say(client, fam_h, "yes", r["state"])

    dec = say(client, donor_h, "Decline request")
    assert dec["did"] == "inbox_updated"
    db.expire_all()
    att = db.query(OutreachAttempt).filter_by(request_id=rid, donor_id=donor.id).one()
    assert att.response == "declined"


def test_nearby_donors_hospitals_faq_and_admin_summary(client, db):
    from .conftest import dmch, make_donor
    from .conftest import login as _login

    hospital = dmch(db)
    make_donor(db, group="O+", lat=hospital.lat, lng=hospital.lng, email="near1@test.org")
    user_h = _login(client, "lookup@test.org")

    r = say(client, user_h, "How many O+ donors near Dhaka Medical?")
    assert "Dhaka Medical" in r["reply"]
    assert "1 eligible" in r["reply"]

    hosp = say(client, user_h, "Which hospitals are supported?")
    assert "Dhaka Medical" in hosp["reply"]

    faq = say(client, user_h, "How does wave escalation work?")
    assert "5 km" in faq["reply"] and "25 km" in faq["reply"]

    non_admin = say(client, user_h, "Show held requests")
    assert "only available to admins" in non_admin["reply"].lower()

    admin_h = _login(client, "admin@test.org", role="admin")
    admin_reply = say(client, admin_h, "Platform stats")
    assert "Admin summary:" in admin_reply["reply"]
    assert any(a["href"] == "/admin" for a in admin_reply["actions"])
