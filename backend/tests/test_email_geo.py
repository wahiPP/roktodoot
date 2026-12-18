"""Email notifications (Gmail SMTP / Resend), the welcome email and reverse geocoding."""

import httpx
from sqlalchemy import select

from app import notify as notify_mod
from app.config import get_settings
from app.models import Notification, User
from app.routers import misc

from .conftest import login


def _settings(monkeypatch, **kw):
    s = get_settings()
    for k, v in kw.items():
        monkeypatch.setattr(s, k, v)
    return s


class FakeSMTP:
    sent: list = []

    def __init__(self, host, port, timeout=None):
        self.host, self.port = host, port

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def starttls(self):
        pass

    def login(self, user, password):
        self.user = user

    def send_message(self, msg):
        FakeSMTP.sent.append(msg)


def _run_inline(monkeypatch):
    """Run the background email thread straight away so the test can check it."""

    class Inline:
        def __init__(self, target, args, daemon):
            self.target, self.args = target, args

        def start(self):
            self.target(*self.args)

    monkeypatch.setattr(notify_mod.threading, "Thread", Inline)


def test_first_sign_in_creates_welcome_notification(client, db):
    login(client, "new.person@gmail.com")
    user = db.scalar(select(User).where(User.email == "new.person@gmail.com"))
    types = [n.type for n in db.scalars(select(Notification).where(Notification.user_id == user.id))]
    assert types == ["welcome"]
    # Signing in again does not welcome them twice.
    login(client, "new.person@gmail.com")
    assert db.query(Notification).filter_by(user_id=user.id).count() == 1


def test_email_sent_over_gmail_smtp(monkeypatch):
    _settings(
        monkeypatch, env="development", smtp_user="roktodoot.team@gmail.com", smtp_password="app-pass", email_from=""
    )
    _run_inline(monkeypatch)
    FakeSMTP.sent = []
    monkeypatch.setattr(notify_mod.smtplib, "SMTP", FakeSMTP)
    text = notify_mod.render("donor_accepted", request_id=7, donor_phone="01700000000")
    notify_mod.send_email(
        "family@gmail.com",
        "A donor accepted",
        text["en"],
        notify_mod.email_html("A donor accepted", text, "http://x/requests/7"),
    )
    assert len(FakeSMTP.sent) == 1
    msg = FakeSMTP.sent[0]
    assert msg["To"] == "family@gmail.com"
    assert msg["From"] == "RoktoDoot <roktodoot.team@gmail.com>"
    html_part = msg.get_body(preferencelist=("html",)).get_content()
    assert "01700000000" in html_part and "http://x/requests/7" in html_part


def test_demo_and_test_addresses_are_never_emailed(monkeypatch):
    _settings(monkeypatch, env="development", smtp_user="a@gmail.com", smtp_password="p")
    _run_inline(monkeypatch)
    FakeSMTP.sent = []
    monkeypatch.setattr(notify_mod.smtplib, "SMTP", FakeSMTP)
    notify_mod.send_email("donor001@demo.roktodoot.org", "x", "y")
    assert FakeSMTP.sent == []


def test_smtp_failure_does_not_raise(monkeypatch):
    _settings(monkeypatch, env="development", smtp_user="a@gmail.com", smtp_password="p")
    _run_inline(monkeypatch)

    class Broken(FakeSMTP):
        def login(self, user, password):
            raise notify_mod.smtplib.SMTPAuthenticationError(535, b"bad app password")

    monkeypatch.setattr(notify_mod.smtplib, "SMTP", Broken)
    notify_mod.send_email("someone@gmail.com", "x", "y")  # logged, not raised


def test_notify_emails_by_default_with_link(monkeypatch, db):
    sent = []
    monkeypatch.setattr(
        notify_mod, "send_email", lambda to, subject, body, html_body=None: sent.append((to, subject, html_body))
    )
    u = User(email="mother@gmail.com", name="Mother")
    db.add(u)
    db.flush()
    notify_mod.notify(db, u, "donor_accepted", request_id=12, donor_phone="01711111111")
    notify_mod.notify(db, u, "status_change", email=False, request_id=12, status="EXPIRED")
    assert len(sent) == 1
    to, subject, html_body = sent[0]
    assert (to, subject) == ("mother@gmail.com", "A donor accepted your request")
    assert "/requests/12" in html_body


def test_reverse_geocode_returns_short_area_and_caches(client, monkeypatch):
    misc._geo_cache.clear()
    calls = []

    def fake_get(url, params, headers, timeout):
        calls.append(params)
        assert "RoktoDoot" in headers["User-Agent"]
        return httpx.Response(
            200,
            json={
                "display_name": "Road 27, Dhanmondi, Dhaka",
                "address": {"road": "Road 27", "suburb": "Dhanmondi", "city": "Dhaka"},
            },
            request=httpx.Request("GET", url),
        )

    monkeypatch.setattr(misc.httpx, "get", fake_get)
    r = client.get("/geo/reverse", params={"lat": 23.7465, "lng": 90.3760})
    assert r.status_code == 200
    assert r.json()["area"] == "Dhanmondi, Dhaka"
    client.get("/geo/reverse", params={"lat": 23.74651, "lng": 90.37601})
    assert len(calls) == 1  # second click nearby came from the cache


def test_reverse_geocode_failure_is_502(client, monkeypatch):
    misc._geo_cache.clear()

    def boom(*a, **k):
        raise httpx.ConnectError("offline")

    monkeypatch.setattr(misc.httpx, "get", boom)
    assert client.get("/geo/reverse", params={"lat": 23.7, "lng": 90.4}).status_code == 502
    assert client.get("/geo/reverse", params={"lat": 123, "lng": 90.4}).status_code == 422


def test_brevo_takes_priority_over_smtp(monkeypatch):
    _settings(
        monkeypatch,
        env="development",
        brevo_api_key="xkeysib-test",
        smtp_user="blocked@gmail.com",
        smtp_password="pw",
    )
    _run_inline(monkeypatch)
    FakeSMTP.sent = []
    monkeypatch.setattr(notify_mod.smtplib, "SMTP", FakeSMTP)
    posts = []

    def fake_post(url, headers=None, json=None, timeout=None, **kw):
        posts.append((url, headers, json))
        return httpx.Response(201, json={"messageId": "m1"}, request=httpx.Request("POST", url))

    monkeypatch.setattr(notify_mod.httpx, "post", fake_post)
    notify_mod.send_email("donor@gmail.com", "Urgent", "Body", "<p>Body</p>")

    assert FakeSMTP.sent == []  # HTTPS API ran instead of blocked SMTP
    assert len(posts) == 1
    url, headers, payload = posts[0]
    assert url == "https://api.brevo.com/v3/smtp/email"
    assert headers["api-key"] == "xkeysib-test"
    assert payload["sender"] == {"name": "RoktoDoot", "email": "blocked@gmail.com"}
    assert payload["to"] == [{"email": "donor@gmail.com"}]
    assert payload["htmlContent"] == "<p>Body</p>"


def test_email_webhook_posts_with_redirect_and_secret(monkeypatch):
    _settings(
        monkeypatch,
        env="development",
        brevo_api_key="",
        resend_api_key="",
        email_webhook_url="https://script.google.com/macros/s/demo/exec",
        email_webhook_secret="sec-123",
        smtp_user="",
        smtp_password="",
    )
    _run_inline(monkeypatch)
    posts = []

    def fake_post(url, json=None, follow_redirects=False, timeout=None, **kw):
        posts.append((url, json, follow_redirects))
        return httpx.Response(200, json={"ok": True}, request=httpx.Request("POST", url))

    monkeypatch.setattr(notify_mod.httpx, "post", fake_post)
    notify_mod.send_email("family@gmail.com", "Subject", "Hello", "<b>Hello</b>")

    assert len(posts) == 1
    url, payload, redirects = posts[0]
    assert url == "https://script.google.com/macros/s/demo/exec"
    assert redirects is True
    assert payload["secret"] == "sec-123"
    assert payload["to"] == "family@gmail.com"
    assert payload["html"] == "<b>Hello</b>"
