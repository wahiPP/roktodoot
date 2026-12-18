"""Trust, Matching, Outreach and Follow-up agents, plus end-to-end agent scenarios."""

from datetime import date, timedelta

from sqlalchemy import select

from app.agents import followup, matching, orchestrator, outreach, trust
from app.models import BloodRequest, DonorProfile, Notification, OutreachAttempt, RequestEvent, RequestStatus
from app.worker import run_due_jobs

from .conftest import NOW, make_donor, make_request, make_user


def _attempts(db, req):
    return db.scalars(
        select(OutreachAttempt).where(OutreachAttempt.request_id == req.id).order_by(OutreachAttempt.id)
    ).all()


# ---------------- Trust ----------------


def test_trust_publishes_complete_request_at_known_hospital(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    r = make_request(db, u)
    res = trust.evaluate(db, r, NOW)
    assert res["score"] == 50 + 15 + 15 + 10
    assert res["decision"] == trust.PUBLISH


def test_trust_holds_duplicate(db):
    u = make_user(db, "fam@test.org")
    make_request(db, u, status=RequestStatus.WAVE_1)
    dup = make_request(db, u)
    res = trust.evaluate(db, dup, NOW)
    assert any(r["signal"] == "duplicate" for r in res["reasons"])
    assert res["decision"] == trust.HOLD


def test_trust_rejects_spammer(db):
    u = make_user(db, "spam@test.org")
    for _ in range(3):
        make_request(db, u, status=RequestStatus.HELD)
    r = make_request(db, u)
    res = trust.evaluate(db, r, NOW)
    assert res["score"] < 30
    assert res["decision"] == trust.REJECT
    assert "Against" in res["note"]


def test_trust_rewards_history(db):
    u = make_user(db, "good@test.org")
    make_request(db, u, group="B+", status=RequestStatus.FULFILLED)
    r = make_request(db, u)
    res = trust.evaluate(db, r, NOW)
    assert any(x["signal"] == "fulfilled_history" for x in res["reasons"])


def test_trust_score_is_clamped(db):
    u = make_user(db, "x@test.org")
    for _ in range(5):
        make_request(db, u, status=RequestStatus.HELD)
    r = make_request(db, u)
    r.hospital_id = None
    r.hospital_name = "Somewhere"
    db.commit()
    assert trust.evaluate(db, r, NOW)["score"] >= 0


# ---------------- Matching ----------------


def test_matching_filters(db):
    req_user = make_user(db, "fam@test.org")
    ok = make_donor(db, "O+")
    neg = make_donor(db, "O-")
    make_donor(db, "A+")  # incompatible
    make_donor(db, "O+", available=False)  # paused
    make_donor(db, "O+", opt_out=True)  # opted out
    make_donor(db, "O+", last_donation=NOW.date() - timedelta(days=30))  # cooldown
    make_donor(db, "O+", km_north=8)  # too far for 5 km
    r = make_request(db, req_user, group="O+")
    ids = [c.user_id for c in matching.find_candidates(db, r, 5, NOW)]
    assert set(ids) == {ok.id, neg.id}
    assert ids[0] == ok.id  # exact match ranked first


def test_matching_excludes_requester_and_tired_donors(db):
    req_user = make_donor(db, "O+")
    tired = make_donor(db, "O+")
    r = make_request(db, req_user)
    for _ in range(3):
        other = make_request(db, req_user, group="B+")
        db.add(OutreachAttempt(request_id=other.id, donor_id=tired.id, wave=1, distance_km=1, score=1, sent_at=NOW))
    db.commit()
    assert matching.find_candidates(db, r, 5, NOW) == []


def test_closer_donor_ranks_higher(db):
    u = make_user(db, "fam@test.org")
    far = make_donor(db, "O+", km_north=4)
    near = make_donor(db, "O+", km_north=0.5)
    r = make_request(db, u)
    ids = [c.user_id for c in matching.find_candidates(db, r, 5, NOW)]
    assert ids == [near.id, far.id]


# ---------------- Outreach / escalation ----------------


def _confirm(db, req):
    d = orchestrator.run_confirm(db, req, NOW)
    db.commit()
    return d


def test_wave_one_contacts_top_five(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    for i in range(8):
        make_donor(db, "O+", km_north=0.3 * i)
    r = make_request(db, u)
    assert _confirm(db, r) == trust.PUBLISH
    assert r.status == RequestStatus.WAVE_1
    assert len(_attempts(db, r)) == 5
    assert r.wave_deadline == NOW + timedelta(minutes=10)


def test_critical_requests_have_shorter_timeouts(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    make_donor(db, "O+")
    r = make_request(db, u, urgency="critical")
    _confirm(db, r)
    assert r.wave_deadline == NOW + timedelta(minutes=5)


def test_timeout_escalates_to_next_wave_then_bank_fallback(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    make_donor(db, "O+", km_north=1)
    make_donor(db, "O+", km_north=7)  # only reachable in wave 2
    make_donor(db, "O+", km_north=20)  # only reachable in wave 3
    r = make_request(db, u)
    _confirm(db, r)
    assert r.status == RequestStatus.WAVE_1

    run_due_jobs(db, NOW + timedelta(minutes=11))
    db.refresh(r)
    assert r.status == RequestStatus.WAVE_2
    assert [a.response for a in _attempts(db, r)] == ["timeout", "pending"]

    run_due_jobs(db, NOW + timedelta(minutes=22))
    db.refresh(r)
    assert r.status == RequestStatus.WAVE_3

    run_due_jobs(db, NOW + timedelta(minutes=40))
    db.refresh(r)
    assert r.status == RequestStatus.BANK_FALLBACK
    assert outreach.nearest_banks(db, r)


def test_empty_wave_is_skipped(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    make_donor(db, "O+", km_north=15)  # nobody within 5 or 10 km
    r = make_request(db, u)
    _confirm(db, r)
    assert r.status == RequestStatus.WAVE_3
    types = [e.type for e in db.scalars(select(RequestEvent).where(RequestEvent.request_id == r.id))]
    assert types.count("wave_empty") == 2


def test_no_donors_at_all_goes_to_blood_banks(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    r = make_request(db, u, group="AB-")
    _confirm(db, r)
    assert r.status == RequestStatus.BANK_FALLBACK
    admin_alerts = db.scalars(select(Notification).where(Notification.type == "bank_fallback")).all()
    assert admin_alerts


def test_everyone_declining_escalates_early(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    d1 = make_donor(db, "O+", km_north=1)
    make_donor(db, "O+", km_north=7)
    r = make_request(db, u)
    _confirm(db, r)
    outreach.respond(db, r, d1, False, NOW + timedelta(minutes=1))
    db.commit()
    assert r.status == RequestStatus.WAVE_2


def test_accept_closes_other_attempts_and_reveals_contact(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    d1 = make_donor(db, "O+", km_north=1)
    d2 = make_donor(db, "O+", km_north=2)
    r = make_request(db, u)
    _confirm(db, r)
    assert outreach.respond(db, r, d2, True, NOW + timedelta(minutes=2)) == "accepted"
    db.commit()
    assert r.status == RequestStatus.ACCEPTED and r.accepted_donor_id == d2.id
    responses = {a.donor_id: a.response for a in _attempts(db, r)}
    assert responses == {d1.id: "closed", d2.id: "accepted"}
    assert db.get(DonorProfile, d2.id).accepted_count == 1


def test_second_accept_is_refused(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    d1 = make_donor(db, "O+", km_north=1)
    d2 = make_donor(db, "O+", km_north=2)
    r = make_request(db, u)
    _confirm(db, r)
    outreach.respond(db, r, d1, True, NOW)
    db.commit()
    try:
        outreach.respond(db, r, d2, True, NOW)
        raise AssertionError("second accept should fail")
    except ValueError:
        pass


def test_late_reply_from_earlier_wave_still_counts(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    d1 = make_donor(db, "O+", km_north=1)
    make_donor(db, "O+", km_north=7)
    r = make_request(db, u)
    _confirm(db, r)
    run_due_jobs(db, NOW + timedelta(minutes=11))
    db.refresh(r)
    assert r.status == RequestStatus.WAVE_2
    assert outreach.respond(db, r, d1, True, NOW + timedelta(minutes=12)) == "accepted"


def test_restart_safety_deadline_lives_in_database(db):
    """A new session (as after a server restart) still escalates the request."""
    from app import db as dbmod

    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    make_donor(db, "O+", km_north=1)
    make_donor(db, "O+", km_north=7)
    r = make_request(db, u)
    _confirm(db, r)
    rid = r.id
    db.close()

    with dbmod.SessionLocal() as fresh:
        run_due_jobs(fresh, NOW + timedelta(minutes=11))
        assert fresh.get(BloodRequest, rid).status == RequestStatus.WAVE_2


def test_uncontacted_donor_cannot_respond(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    make_donor(db, "O+")
    stranger = make_donor(db, "B+")
    r = make_request(db, u)
    _confirm(db, r)
    try:
        outreach.respond(db, r, stranger, True, NOW)
        raise AssertionError
    except PermissionError:
        pass


# ---------------- Follow-up ----------------


def test_fulfil_starts_cooldown(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    d = make_donor(db, "O+")
    r = make_request(db, u)
    _confirm(db, r)
    outreach.respond(db, r, d, True, NOW)
    followup.confirm_donation(db, r, u, NOW + timedelta(hours=2))
    db.commit()
    assert r.status == RequestStatus.FULFILLED
    prof = db.get(DonorProfile, d.id)
    assert prof.last_donation_date == (NOW + timedelta(hours=2)).date()
    # now in cooldown, so not matched for the next request
    r2 = make_request(db, make_user(db, "other@test.org"))
    assert matching.find_candidates(db, r2, 5, NOW + timedelta(days=1)) == []


def test_cannot_fulfil_before_acceptance(db):
    u = make_user(db, "fam@test.org")
    r = make_request(db, u, status=RequestStatus.WAVE_1)
    try:
        followup.confirm_donation(db, r, u, NOW)
        raise AssertionError
    except ValueError:
        pass


def test_requests_expire_after_24_hours(db):
    u = make_user(db, "fam@test.org")
    r = make_request(db, u, status=RequestStatus.BANK_FALLBACK)
    assert followup.expire_requests(db, NOW + timedelta(hours=23)) == 0
    assert followup.expire_requests(db, NOW + timedelta(hours=25)) == 1
    assert r.status == RequestStatus.EXPIRED


def test_eligibility_reminder_sent_once(db):
    d = make_donor(db, "O+", last_donation=date(2026, 1, 1))
    assert followup.send_eligibility_reminders(db, NOW) == 1
    assert followup.send_eligibility_reminders(db, NOW) == 0
    assert db.get(DonorProfile, d.id).reminder_sent


# ---------------- Scenarios ----------------


def test_scenario_duplicate_request_is_held(db):
    u = make_user(db, "fam@test.org", phone="01811111111", verified=True)
    make_donor(db, "O+")
    first = make_request(db, u)
    assert _confirm(db, first) == trust.PUBLISH
    second = make_request(db, u)
    assert _confirm(db, second) == trust.HOLD
    assert second.status == RequestStatus.HELD


def test_scenario_admin_approves_held_request(db):
    u = make_user(db, "new@test.org")  # unverified phone
    make_donor(db, "O+")
    r = make_request(db, u)
    r.needed_by = None  # incomplete
    r.hospital.verified = False  # hospital not on the verified list
    db.commit()
    assert _confirm(db, r) == trust.HOLD  # base 50 only
    assert r.status == RequestStatus.HELD
    orchestrator.approve_held(db, r, NOW)
    assert r.status == RequestStatus.WAVE_1
