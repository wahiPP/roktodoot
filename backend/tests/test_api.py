"""API tests: the full flow over HTTP, permissions and privacy rules."""

import re

from .conftest import login, make_donor


def _register_donor(client, email, group="O+", lat=23.7260, lng=90.3980, phone="01712345678"):
    h = login(client, email)
    r = client.post(
        "/donors",
        headers=h,
        json={
            "blood_group": group,
            "lat": lat,
            "lng": lng,
            "area": "Shahbagh",
            "phone": phone,
            "consent": True,
        },
    )
    assert r.status_code == 200, r.text
    return h


def _requester(client, verified=True):
    h = login(client, "family@test.org")
    client.patch("/me", headers=h, json={"phone": "01811111111"})
    if verified:
        assert client.post("/me/phone/verify", headers=h, json={"code": "123456"}).status_code == 200
    return h


def _create_and_confirm(client, h, text="Dhaka Medical e O+ lagbe 1 bag, aj raate"):
    r = client.post("/requests", headers=h, json={"text": text})
    assert r.status_code == 201, r.text
    rid = r.json()["id"]
    c = client.post(f"/requests/{rid}/confirm", headers=h)
    assert c.status_code == 200, c.text
    return rid, c.json()


def test_health(client):
    assert client.get("/health").json() == {"ok": True}


def test_requires_login(client):
    assert client.get("/me").status_code == 401
    assert client.get("/me", headers={"Authorization": "Bearer nonsense"}).status_code == 401


def test_full_flow(client, db):
    donor_h = _register_donor(client, "donor@test.org")
    fam = _requester(client)

    # 1-2. free text is parsed and shown for confirmation
    r = client.post("/requests", headers=fam, json={"text": "Dhaka Medical e O+ lagbe 1 bag, aj raate"})
    body = r.json()
    assert body["status"] == "PARSED"
    assert body["blood_group"] == "O+" and body["units"] == 1
    assert body["hospital_name"].startswith("Dhaka Medical")
    assert body["contact_phone"] == "01811111111"  # taken from the profile
    assert body["missing"] == []

    # 3-6. confirm -> trust -> wave 1
    c = client.post(f"/requests/{body['id']}/confirm", headers=fam).json()
    assert c["decision"] == "publish"
    assert c["request"]["status"] == "WAVE_1"
    assert c["request"]["donor_contact"] is None

    # donor sees it in the inbox without the family's phone
    inbox = client.get("/donors/inbox", headers=donor_h).json()
    assert len(inbox["open"]) == 1
    assert "01811111111" not in str(inbox)

    # 7. donor accepts
    a = client.post(f"/requests/{body['id']}/respond", headers=donor_h, json={"accept": True})
    assert a.status_code == 200, a.text
    assert a.json()["request"]["requester_contact"] == {"phone": "01811111111"}

    # 8. family now sees the donor's contact
    view = client.get(f"/requests/{body['id']}", headers=fam).json()
    assert view["status"] == "ACCEPTED"
    assert view["donor_contact"]["phone"] == "01712345678"

    # 9-10. donation confirmed, cooldown starts
    f = client.post(f"/requests/{body['id']}/fulfil", headers=fam)
    assert f.json()["status"] == "FULFILLED"
    prof = client.get("/donors/me", headers=donor_h).json()
    assert prof["last_donation_date"] is not None

    notes = client.get("/notifications", headers=fam).json()
    assert {n["type"] for n in notes} >= {"donor_accepted", "status_change"}


def test_donor_contact_hidden_before_acceptance(client):
    _register_donor(client, "donor@test.org")
    fam = _requester(client)
    rid, _ = _create_and_confirm(client, fam)
    view = client.get(f"/requests/{rid}", headers=fam).json()
    assert view["donor_contact"] is None
    assert "01712345678" not in str(view)


def test_map_has_no_names_phones_or_exact_positions(client, db):
    _register_donor(client, "donor@test.org", lat=23.72617, lng=90.39843)
    fam = _requester(client)
    rid, _ = _create_and_confirm(client, fam)
    snap = client.get(f"/requests/{rid}/map", headers=fam).json()
    assert snap["status"] == "WAVE_1"
    assert [r["state"] for r in snap["rings"]] == ["active", "pending", "pending"]
    d = snap["donors"][0]
    assert d["status"] == "waiting"
    assert set(d) == {"label", "lat", "lng", "status", "wave", "distance_km"}
    assert d["lat"] == 23.73 and d["lng"] == 90.40
    text = str(snap)
    assert "01712345678" not in text and "Donor@" not in text
    assert not re.search(r"01[3-9]\d{8}", text)
    assert snap["seconds_left"] > 0
    assert any(t["type"] == "wave_started" for t in snap["timeline"])


def test_other_users_cannot_see_request(client):
    fam = _requester(client)
    r = client.post("/requests", headers=fam, json={"text": "Square e B+ 1 bag"}).json()
    stranger = login(client, "stranger@test.org")
    assert client.get(f"/requests/{r['id']}", headers=stranger).status_code == 403
    assert client.get(f"/requests/{r['id']}/map", headers=stranger).status_code == 403
    assert client.post(f"/requests/{r['id']}/cancel", headers=stranger).status_code == 403


def test_admin_endpoints_need_admin(client):
    user = login(client, "user@test.org")
    assert client.get("/admin/stats", headers=user).status_code == 403
    admin = login(client, "admin@test.org")  # in ADMIN_EMAILS
    assert client.get("/admin/stats", headers=admin).status_code == 200


def test_confirm_with_missing_fields_asks_follow_up(client):
    h = login(client, "nophone@test.org")
    r = client.post("/requests", headers=h, json={"text": "blood lagbe Square hospital"}).json()
    assert r["missing"] == ["blood_group", "units", "contact_phone"]
    assert r["follow_up"]["bn"]
    c = client.post(f"/requests/{r['id']}/confirm", headers=h)
    assert c.status_code == 422
    assert c.json()["detail"]["missing"][0] == "blood_group"


def test_edit_parsed_request_then_lock(client):
    fam = _requester(client)
    r = client.post("/requests", headers=fam, json={"text": "Square e 1 bag"}).json()
    e = client.patch(f"/requests/{r['id']}", headers=fam, json={"blood_group": "AB-", "units": 2})
    assert e.json()["blood_group"] == "AB-" and e.json()["units"] == 2
    client.post(f"/requests/{r['id']}/confirm", headers=fam)
    assert client.patch(f"/requests/{r['id']}", headers=fam, json={"units": 3}).status_code == 409


def test_structured_form_request(client):
    fam = _requester(client)
    hid = client.get("/hospitals").json()[0]["id"]
    r = client.post(
        "/requests", headers=fam, json={"blood_group": "A+", "units": 2, "hospital_id": hid, "urgency": "critical"}
    )
    assert r.status_code == 201
    assert r.json()["urgency"] == "critical" and r.json()["hospital_id"] == hid


def test_rate_limit(client):
    h = login(client, "busy@test.org")
    codes = [
        client.post("/requests", headers=h, json={"text": f"Square e B+ {i} bag"}).status_code for i in range(1, 8)
    ]
    assert codes[:5] == [201] * 5
    assert codes[5] == 429


def test_donor_validation(client):
    h = login(client, "d@test.org")
    base = {"blood_group": "O+", "lat": 23.7, "lng": 90.4, "phone": "01712345678", "consent": True}
    assert client.post("/donors", headers=h, json={**base, "consent": False}).status_code == 422
    assert client.post("/donors", headers=h, json={**base, "phone": "12345"}).status_code == 422
    assert client.post("/donors", headers=h, json={**base, "blood_group": "C+"}).status_code == 422
    assert client.post("/donors", headers=h, json={**base, "lat": 51.5}).status_code == 422
    assert client.post("/donors", headers=h, json=base).status_code == 200


def test_paused_donor_is_never_contacted(client):
    donor_h = _register_donor(client, "donor@test.org")
    client.patch("/donors/me/availability", headers=donor_h, json={"available": False})
    fam = _requester(client)
    _, c = _create_and_confirm(client, fam)
    assert c["request"]["status"] == "BANK_FALLBACK"
    assert client.get("/donors/inbox", headers=donor_h).json()["open"] == []


def test_opt_out_deletes_donor_data(client, db):
    donor_h = _register_donor(client, "donor@test.org")
    assert client.delete("/donors/me", headers=donor_h).json() == {"deleted": True}
    assert client.get("/donors/me", headers=donor_h).status_code == 404
    me = client.get("/me", headers=donor_h).json()
    assert me["phone"] is None and me["is_donor"] is False


def test_admin_reviews_held_request(client, db):
    _register_donor(client, "donor@test.org")
    fam = _requester(client, verified=False)
    # first request publishes, the duplicate is held
    _create_and_confirm(client, fam)
    rid, c = _create_and_confirm(client, fam)
    assert c["decision"] == "hold"

    admin = login(client, "admin@test.org")
    held = client.get("/admin/requests?status=HELD", headers=admin).json()
    assert [r["id"] for r in held] == [rid]
    assert held[0]["trust_reasons"] and held[0]["trust_note"]

    rej = client.post(f"/admin/requests/{rid}/decision", headers=admin, json={"approve": False, "reason": "duplicate"})
    assert rej.json()["status"] == "REJECTED"
    events = client.get(f"/admin/requests/{rid}/events", headers=admin).json()
    assert [e["type"] for e in events][-1] == "rejected"


def test_cancel(client):
    fam = _requester(client)
    r = client.post("/requests", headers=fam, json={"text": "Square e B+ 1 bag"}).json()
    assert client.post(f"/requests/{r['id']}/cancel", headers=fam).json()["status"] == "CANCELLED"
    assert client.post(f"/requests/{r['id']}/cancel", headers=fam).status_code == 409


def test_phone_verification(client):
    h = login(client, "p@test.org")
    assert client.post("/me/phone/verify", headers=h, json={"code": "123456"}).status_code == 400  # no phone
    client.patch("/me", headers=h, json={"phone": "01912345678"})
    assert client.post("/me/phone/verify", headers=h, json={"code": "000000"}).status_code == 400
    assert client.post("/me/phone/verify", headers=h, json={"code": "123456"}).json()["phone_verified"] is True


def test_stats(client, db):
    donor_h = _register_donor(client, "donor@test.org")
    fam = _requester(client)
    rid, _ = _create_and_confirm(client, fam)
    client.post(f"/requests/{rid}/respond", headers=donor_h, json={"accept": True})
    client.post(f"/requests/{rid}/fulfil", headers=fam)
    s = client.get("/admin/stats", headers=login(client, "admin@test.org")).json()
    assert s["requests_by_blood_group"] == {"O+": 1}
    assert s["fulfilment_rate"] == 1.0
    assert s["avg_minutes_to_accept"] is not None
    assert s["donors_total"] == 1


def test_dev_simulation_endpoints(client, db):
    for i in range(3):
        make_donor(db, "O+", km_north=0.5 * i)
    make_donor(db, "O+", km_north=7)
    fam = _requester(client)
    rid, _ = _create_and_confirm(client, fam)
    admin = login(client, "admin@test.org", role="admin")
    s = client.post(f"/dev/requests/{rid}/skip-wave", headers=admin).json()
    assert s["status"] == "WAVE_2"
    s = client.post(f"/dev/requests/{rid}/simulate?action=accept", headers=admin).json()
    assert s["status"] == "ACCEPTED"
    assert client.post(f"/dev/requests/{rid}/skip-wave", headers=login(client, "u@test.org")).status_code == 403


def test_websocket_map(client):
    _register_donor(client, "donor@test.org")
    fam = _requester(client)
    rid, _ = _create_and_confirm(client, fam)
    token = fam["Authorization"].split()[1]
    with client.websocket_connect(f"/ws/requests/{rid}?token={token}") as ws:
        snap = ws.receive_json()
        assert snap["request_id"] == rid and snap["status"] == "WAVE_1"


def test_websocket_rejects_bad_token(client):
    fam = _requester(client)
    r = client.post("/requests", headers=fam, json={"text": "Square e B+ 1 bag"}).json()
    with client.websocket_connect(f"/ws/requests/{r['id']}?token=bad") as ws:
        assert "error" in ws.receive_json()
