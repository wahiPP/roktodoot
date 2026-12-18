import os
import tempfile
from datetime import date, datetime

# Settings must be in place before the app is imported.
_tmp = tempfile.mkdtemp()
os.environ.update(
    {
        "ENV": "test",
        "DATABASE_URL": os.environ.get("TEST_DATABASE_URL", f"sqlite:///{_tmp}/test.db"),
        "RUN_WORKER": "false",
        "GEMINI_API_KEY": "",
        "RESEND_API_KEY": "",
        "DEV_LOGIN_ENABLED": "true",
        "ADMIN_EMAILS": "admin@test.org",
        "SECONDS_PER_MINUTE": "60",
    }
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import db as dbmod  # noqa: E402
from app.db import Base  # noqa: E402
from app.main import app  # noqa: E402
from app.models import BloodRequest, DonorProfile, Hospital, RequestStatus, User  # noqa: E402
from app.routers import requests as requests_router  # noqa: E402
from app.seed import seed  # noqa: E402

NOW = datetime(2026, 11, 1, 4, 0, 0)  # 10:00 in Dhaka


@pytest.fixture
def db():
    from app import models  # noqa: F401

    Base.metadata.drop_all(bind=dbmod.engine)
    Base.metadata.create_all(bind=dbmod.engine)
    requests_router._rate.clear()
    session = dbmod.SessionLocal()
    seed(session, donors=0)
    try:
        yield session
    finally:
        session.close()


@pytest.fixture
def client(db):
    with TestClient(app) as c:
        yield c


def login(client, email: str, role: str = "user", name: str = "") -> dict:
    r = client.post("/auth/dev-login", json={"email": email, "role": role, "name": name or email.split("@")[0]})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def dmch(db) -> Hospital:
    return db.query(Hospital).filter(Hospital.name.like("Dhaka Medical%")).one()


def make_user(db, email: str, phone: str | None = None, verified: bool = False, role: str = "user") -> User:
    u = User(email=email, name=email.split("@")[0].title(), phone=phone, phone_verified=verified, role=role)
    db.add(u)
    db.commit()
    return u


_counter = {"n": 0}


def make_donor(
    db,
    group: str = "O+",
    lat: float | None = None,
    lng: float | None = None,
    *,
    km_north: float = 0.0,
    last_donation: date | None = None,
    available: bool = True,
    opt_out: bool = False,
    contacted: int = 0,
    accepted: int = 0,
    email: str | None = None,
) -> User:
    _counter["n"] += 1
    h = dmch(db)
    lat = (lat if lat is not None else h.lat) + km_north / 111.0
    lng = lng if lng is not None else h.lng
    u = make_user(db, email or f"donor{_counter['n']}@test.org", phone=f"0171{_counter['n']:07d}", verified=True)
    db.add(
        DonorProfile(
            user_id=u.id,
            blood_group=group,
            lat=lat,
            lng=lng,
            area="Test",
            available=available,
            opt_out=opt_out,
            last_donation_date=last_donation,
            contacted_count=contacted,
            accepted_count=accepted,
            label=f"D-{_counter['n']:04d}",
        )
    )
    db.commit()
    return u


def make_request(
    db,
    requester: User,
    group: str = "O+",
    units: int = 1,
    urgency: str = "normal",
    status: str = RequestStatus.PARSED,
    phone: str = "01800000009",
    created_at=None,
) -> BloodRequest:
    h = dmch(db)
    r = BloodRequest(
        requester_id=requester.id,
        blood_group=group,
        units=units,
        hospital_id=h.id,
        hospital_name=h.name,
        city="Dhaka",
        lat=h.lat,
        lng=h.lng,
        urgency=urgency,
        needed_by=NOW,
        contact_phone=phone,
        status=status,
        created_at=created_at or NOW,
    )
    db.add(r)
    db.commit()
    return r
