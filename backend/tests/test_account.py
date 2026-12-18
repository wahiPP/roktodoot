"""Account settings: name, phone, email alerts, and upgrading an older database."""

from sqlalchemy import create_engine, inspect, text

from app import db as dbmod
from app import notify as notify_mod
from app.models import User

from .conftest import login


def test_update_name_phone_and_email_alerts(client, db):
    h = login(client, "acc@test.org")
    r = client.patch("/me", json={"name": "  Karim Hossain ", "phone": "01712345678", "email_alerts": False}, headers=h)
    assert r.status_code == 200, r.text
    me = r.json()
    assert me["name"] == "Karim Hossain" and me["phone"] == "01712345678"
    assert me["email_alerts"] is False and me["phone_verified"] is False
    assert client.patch("/me", json={"name": ""}, headers=h).status_code == 422
    assert client.patch("/me", json={"phone": "12345"}, headers=h).status_code == 422


def test_email_alerts_off_skips_email_but_keeps_alert(db, monkeypatch):
    sent = []
    monkeypatch.setattr(notify_mod, "send_email", lambda *a, **k: sent.append(a))
    u = User(email="quiet@gmail.com", name="Quiet", email_alerts=False)
    db.add(u)
    db.flush()
    n = notify_mod.notify(db, u, "thanks", email=True, request_id=1)
    assert n.payload["text"]["en"] and sent == []
    notify_mod.notify(db, u, "welcome", name="Quiet")
    assert len(sent) == 1  # the welcome email still goes


def test_old_database_gets_new_column(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'old.db'}"
    eng = create_engine(url)
    with eng.begin() as c:
        c.execute(
            text(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR(255), name VARCHAR(120), "
                "role VARCHAR(20), phone VARCHAR(20), phone_verified BOOLEAN, created_at DATETIME)"
            )
        )
        c.execute(text("INSERT INTO users (email, name, role, phone_verified) VALUES ('old@x.org', 'Old', 'user', 0)"))
    monkeypatch.setattr(dbmod, "engine", eng)
    dbmod.init_db()
    assert "email_alerts" in {c["name"] for c in inspect(eng).get_columns("users")}
    with eng.connect() as c:
        assert c.execute(text("SELECT email_alerts FROM users")).scalar() in (1, True)
