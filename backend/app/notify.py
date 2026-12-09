# ruff: noqa: E501  (message templates and the HTML email are long by nature)
"""Notifications: in-app (database), email (Gmail SMTP or Resend) when configured, SMS mocked.

Every in-app notification is also emailed straight away, so people get the alert in
their inbox without opening the app. Emails are sent on a background thread so a slow
mail server never holds up the agents.
"""

import html
import logging
import smtplib
import threading
from email.message import EmailMessage

import httpx
from sqlalchemy.orm import Session

from .config import get_settings
from .models import Notification, User

log = logging.getLogger("roktodoot.notify")

# Bangla and English templates (Follow-up agent and status updates).
TEMPLATES = {
    "donor_request": {
        "en": "Urgent: {blood_group} blood needed at {hospital} ({distance_km} km away). Can you help?",
        "bn": "জরুরি: {hospital}-এ {blood_group} রক্ত প্রয়োজন ({distance_km} কিমি দূরে)। আপনি কি সাহায্য করতে পারবেন?",
    },
    "status_change": {
        "en": "Your request #{request_id} is now {status}.",
        "bn": "আপনার অনুরোধ #{request_id} এখন {status}।",
    },
    "donor_accepted": {
        "en": "A donor accepted! Contact: {donor_phone}.",
        "bn": "একজন রক্তদাতা রাজি হয়েছেন! যোগাযোগ: {donor_phone}।",
    },
    "thanks": {
        "en": "Thank you for donating blood. You helped save a life.",
        "bn": "রক্তদানের জন্য ধন্যবাদ। আপনি একটি জীবন বাঁচাতে সাহায্য করেছেন।",
    },
    "eligible_again": {
        "en": "Your rest period is over. You can donate blood again.",
        "bn": "আপনার বিশ্রামের সময় শেষ। আপনি আবার রক্ত দিতে পারবেন।",
    },
    "request_rejected": {
        "en": "Your request #{request_id} could not be published: {reason}",
        "bn": "আপনার অনুরোধ #{request_id} প্রকাশ করা যায়নি: {reason}",
    },
    "welcome": {
        "en": "Welcome to RoktoDoot, {name}. You can now ask for blood, follow the search live, or register as a donor.",
        "bn": "রক্তদূতে স্বাগতম, {name}। এখন আপনি রক্তের অনুরোধ করতে, লাইভ খোঁজ দেখতে বা রক্তদাতা হিসেবে নিবন্ধন করতে পারবেন।",
    },
    "bank_fallback": {
        "en": "No donor has accepted request #{request_id} yet. Blood banks have been listed.",
        "bn": "অনুরোধ #{request_id}-এ এখনো কোনো রক্তদাতা রাজি হননি। ব্লাড ব্যাংকের তালিকা দেখানো হয়েছে।",
    },
}


# Friendly words for request statuses in messages ("is now FULFILLED" read like code).
STATUS_WORDS = {
    "HELD": {"en": "being checked by a volunteer", "bn": "স্বেচ্ছাসেবকের যাচাইয়ের অপেক্ষায়"},
    "FULFILLED": {"en": "complete: the blood was received", "bn": "সম্পন্ন: রক্ত পাওয়া গেছে"},
    "CANCELLED": {"en": "cancelled", "bn": "বাতিল"},
    "EXPIRED": {"en": "closed after 24 hours", "bn": "২৪ ঘণ্টা পর বন্ধ"},
}


def render(type_: str, **kw) -> dict:
    t = TEMPLATES.get(type_)
    if not t:
        return {"en": type_, "bn": type_}
    out = {}
    for lang, text in t.items():
        args = dict(kw)
        if "status" in args and args["status"] in STATUS_WORDS:
            args["status"] = STATUS_WORDS[args["status"]][lang]
        try:
            out[lang] = text.format(**args)
        except KeyError:
            out[lang] = text
    return out


# Email subject and the page the "Open RoktoDoot" button goes to, per notification type.
SUBJECTS = {
    "donor_request": "Urgent: {blood_group} blood needed near you",
    "status_change": "Update on your blood request #{request_id}",
    "donor_accepted": "A donor accepted your request",
    "thanks": "Thank you for donating blood",
    "eligible_again": "You can donate blood again",
    "request_rejected": "Your request #{request_id} was not published",
    "bank_fallback": "No donor yet: blood banks listed for request #{request_id}",
    "welcome": "Welcome to RoktoDoot",
}


def _subject(type_: str, data: dict) -> str:
    try:
        return SUBJECTS[type_].format(**data)
    except (KeyError, IndexError):
        return f"RoktoDoot: {type_.replace('_', ' ')}"


def _link(type_: str, data: dict) -> str:
    base = get_settings().app_url.rstrip("/")
    if type_ == "donor_request":
        return f"{base}/donor/inbox"
    if type_ == "welcome" or "request_id" not in data:
        return f"{base}/"
    return f"{base}/requests/{data['request_id']}"


def notify(db: Session, user: User, type_: str, email: bool | None = None, sms: bool = False, **data) -> Notification:
    """Save an in-app notification and, unless switched off, email it too.

    `email=None` follows the EMAIL_NOTIFICATIONS setting; True or False overrides it.
    """
    text = render(type_, **data)
    n = Notification(user_id=user.id, type=type_, payload={**data, "text": text})
    db.add(n)
    if email is None:
        email = get_settings().email_notifications
    # The person can turn email copies off in Settings; the welcome email always goes.
    if email and user.email and (user.email_alerts is not False or type_ == "welcome"):
        subject = _subject(type_, data)
        send_email(user.email, subject, text["en"] + "\n\n" + text["bn"], email_html(subject, text, _link(type_, data)))
    if sms and user.phone:
        log.info("[SMS mock] to %s: %s", user.phone, text["en"])
    return n


def email_html(title: str, text: dict, link: str) -> str:
    """A small branded HTML email with the message in English and Bangla.

    The subject line already says what the email is about, so the body does not repeat
    it as a heading (that read as the same sentence twice). `title` is only used as the
    HTML document title.
    """
    e = html.escape
    return f"""<!doctype html>
<html><head><title>{e(title)}</title></head><body style="margin:0;background:#FFF8F7;font-family:Roboto,Arial,sans-serif;color:#231918">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #F1DEDC">
<tr><td style="background:#B3261E;padding:20px 24px;color:#ffffff;font-size:20px;font-weight:bold">RoktoDoot &middot; রক্তদূত</td></tr>
<tr><td style="padding:24px">
<p style="margin:0 0 12px;font-size:17px;line-height:1.5">{e(text["en"])}</p>
<p style="margin:0 0 20px;font-size:16px;line-height:1.6;color:#534341">{e(text["bn"])}</p>
<a href="{e(link)}" style="display:inline-block;background:#B3261E;color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:bold">Open RoktoDoot</a>
</td></tr>
<tr><td style="padding:16px 24px;background:#FFF0EE;font-size:12px;color:#857371">
RoktoDoot coordinates volunteer blood donors. It is not medical advice.</td></tr>
</table></td></tr></table></body></html>"""


def _should_send(to: str) -> bool:
    s = get_settings()
    if s.env == "test" or not to or "@" not in to:
        return False
    return to.rsplit("@", 1)[1].lower() not in s.email_skip_domain_list


def send_email(to: str, subject: str, body: str, html_body: str | None = None) -> None:
    """Send now on a background thread. Logs instead when email is not set up."""
    s = get_settings()
    if not _should_send(to) or not (s.smtp_user and s.smtp_password) and not s.resend_api_key:
        log.info("[email mock] to %s: %s", to, subject)
        return
    threading.Thread(target=_deliver, args=(to, subject, body, html_body), daemon=True).start()


def _deliver(to: str, subject: str, body: str, html_body: str | None) -> None:
    s = get_settings()
    try:
        if s.smtp_user and s.smtp_password:
            msg = EmailMessage()
            msg["From"] = s.sender
            msg["To"] = to
            msg["Subject"] = subject
            msg.set_content(body)
            if html_body:
                msg.add_alternative(html_body, subtype="html")
            with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=15) as smtp:
                smtp.starttls()
                smtp.login(s.smtp_user, s.smtp_password)
                smtp.send_message(msg)
        else:
            payload = {"from": s.sender, "to": [to], "subject": subject, "text": body}
            if html_body:
                payload["html"] = html_body
            httpx.post(
                "https://api.resend.com/emails",
                headers={"Authorization": f"Bearer {s.resend_api_key}"},
                json=payload,
                timeout=10,
            ).raise_for_status()
        log.info("Email sent to %s: %s", to, subject)
    except (smtplib.SMTPException, OSError, httpx.HTTPError) as e:  # never let email failure break the flow
        log.warning("Email to %s failed: %s", to, e)
