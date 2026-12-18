"""Login security: valid, expired, wrong-key and wrong-audience tokens;
Supabase key formats; dev login disabled in production."""

from datetime import timedelta
from unittest.mock import MagicMock, patch

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from app import auth
from app.auth import AuthError, create_dev_token, decode_token
from app.config import Settings
from app.db import utcnow


def settings(**kw) -> Settings:
    base = dict(
        env="test",
        app_secret="a" * 32,
        supabase_jwt_secret="s" * 32,
        supabase_url="https://proj.supabase.co",
        supabase_audience="authenticated",
    )
    return Settings(**{**base, **kw})


def supa_token(key, alg="HS256", aud="authenticated", minutes=10, **extra):
    now = utcnow()
    payload = {
        "sub": "uuid-1",
        "email": "g@gmail.com",
        "aud": aud,
        "iat": now,
        "exp": now + timedelta(minutes=minutes),
        "iss": "https://proj.supabase.co/auth/v1",
        **extra,
    }
    return jwt.encode(payload, key, algorithm=alg, headers={"kid": "k1"} if alg != "HS256" else None)


def test_dev_token_round_trip():
    s = settings()
    claims = decode_token(create_dev_token("a@b.c", "A", "user", s), s)
    assert claims["email"] == "a@b.c"


def test_expired_token():
    s = settings()
    with pytest.raises(AuthError, match="expired"):
        decode_token(create_dev_token("a@b.c", "A", "user", s, minutes=-1), s)


def test_wrong_key():
    s = settings()
    token = create_dev_token("a@b.c", "A", "user", settings(app_secret="b" * 32))
    with pytest.raises(AuthError):
        decode_token(token, s)


def test_wrong_audience_supabase_hs256():
    s = settings()
    with pytest.raises(AuthError, match="audience"):
        decode_token(supa_token("s" * 32, aud="anon"), s)


def test_supabase_hs256_ok():
    claims = decode_token(supa_token("s" * 32), settings())
    assert claims["email"] == "g@gmail.com"


def test_hs256_rejected_without_secret():
    with pytest.raises(AuthError):
        decode_token(supa_token("s" * 32), settings(supabase_jwt_secret=""))


def test_supabase_es256_via_jwks():
    private = ec.generate_private_key(ec.SECP256R1())
    token = supa_token(private, alg="ES256")
    fake_key = MagicMock(key=private.public_key())
    client = MagicMock()
    client.get_signing_key_from_jwt.return_value = fake_key
    with patch.object(auth, "_jwks_client", return_value=client):
        claims = decode_token(token, settings())
    assert claims["email"] == "g@gmail.com"


def test_supabase_es256_wrong_key():
    private = ec.generate_private_key(ec.SECP256R1())
    other = ec.generate_private_key(ec.SECP256R1())
    token = supa_token(private, alg="ES256")
    client = MagicMock()
    client.get_signing_key_from_jwt.return_value = MagicMock(key=other.public_key())
    with patch.object(auth, "_jwks_client", return_value=client), pytest.raises(AuthError):
        decode_token(token, settings())


def test_unsupported_algorithm():
    token = jwt.encode({"sub": "x", "exp": 9999999999}, "k" * 64, algorithm="HS512")
    with pytest.raises(AuthError):
        decode_token(token, settings())


def test_dev_login_forced_off_in_production():
    prod = settings(env="production", dev_login_enabled=True)
    assert prod.dev_login_enabled is False
    token = create_dev_token("a@b.c", "A", "admin", settings())
    with pytest.raises(AuthError, match="disabled"):
        decode_token(token, prod)


def test_dev_login_endpoint_hidden_when_disabled(client):
    from app.config import get_settings
    from app.main import app

    app.dependency_overrides[get_settings] = lambda: settings(dev_login_enabled=False)
    try:
        assert client.post("/auth/dev-login", json={"email": "x@y.z"}).status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_malformed_token():
    with pytest.raises(AuthError):
        decode_token("not-a-jwt", settings())
