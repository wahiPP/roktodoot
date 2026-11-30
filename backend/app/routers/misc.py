import logging
from collections import OrderedDict

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import get_current_user
from ..db import get_db
from ..models import BloodBank, Hospital, Notification, User
from ..views import iso

router = APIRouter(tags=["misc"])
log = logging.getLogger("roktodoot.geo")

NOMINATIM = "https://nominatim.openstreetmap.org/reverse"
_geo_cache: "OrderedDict[tuple, dict]" = OrderedDict()
_GEO_CACHE_SIZE = 500


@router.get("/health")
def health():
    return {"ok": True}


@router.get("/hospitals")
def hospitals(db: Session = Depends(get_db)):
    return [
        {"id": h.id, "name": h.name, "city": h.city, "lat": h.lat, "lng": h.lng, "verified": h.verified}
        for h in db.scalars(select(Hospital).order_by(Hospital.name))
    ]


@router.get("/blood-banks")
def blood_banks(db: Session = Depends(get_db)):
    return [
        {"id": b.id, "name": b.name, "city": b.city, "phone": b.phone, "lat": b.lat, "lng": b.lng}
        for b in db.scalars(select(BloodBank))
    ]


@router.get("/notifications")
def notifications(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(
        select(Notification).where(Notification.user_id == user.id).order_by(Notification.id.desc()).limit(50)
    )
    return [
        {"id": n.id, "type": n.type, "payload": n.payload, "read": n.read, "created_at": iso(n.created_at)}
        for n in rows
    ]


@router.post("/notifications/{nid}/read")
def mark_read(nid: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    n = db.get(Notification, nid)
    if n is None or n.user_id != user.id:
        raise HTTPException(404, "Not found")
    n.read = True
    db.commit()
    return {"ok": True}


def _area_label(addr: dict) -> str:
    """Turn a Nominatim address into a short area name such as "Dhanmondi, Dhaka"."""
    local = next(
        (addr[k] for k in ("neighbourhood", "suburb", "quarter", "residential", "village", "road") if addr.get(k)),
        None,
    )
    city = next((addr[k] for k in ("city_district", "city", "town", "county", "state_district") if addr.get(k)), None)
    parts = [p for p in (local, city) if p]
    if len(parts) == 2 and parts[0] == parts[1]:
        parts = parts[:1]
    return ", ".join(parts)


@router.get("/geo/reverse")
def reverse_geocode(
    lat: float = Query(ge=-90, le=90),
    lng: float = Query(ge=-180, le=180),
    lang: str = Query("en", pattern="^(en|bn)$"),
):
    """Area name for a point on the map (OpenStreetMap Nominatim, cached).

    Proxied through the backend so the browser does not call Nominatim directly,
    repeated clicks are served from the cache, and we send an identifying User-Agent
    as Nominatim's usage policy asks.
    """
    key = (round(lat, 4), round(lng, 4), lang)
    if key in _geo_cache:
        _geo_cache.move_to_end(key)
        return _geo_cache[key]
    try:
        r = httpx.get(
            NOMINATIM,
            params={
                "lat": lat,
                "lon": lng,
                "format": "jsonv2",
                "zoom": 16,
                "addressdetails": 1,
                "accept-language": lang,
            },
            headers={"User-Agent": "RoktoDoot/0.4 (CSE327 student project)"},
            timeout=6,
        )
        r.raise_for_status()
        data = r.json()
    except (httpx.HTTPError, ValueError) as e:
        log.warning("Reverse geocoding failed: %s", e)
        raise HTTPException(502, "Could not look up this place") from e
    addr = data.get("address") or {}
    out = {"area": _area_label(addr) or data.get("name") or "", "display_name": data.get("display_name", "")}
    _geo_cache[key] = out
    if len(_geo_cache) > _GEO_CACHE_SIZE:
        _geo_cache.popitem(last=False)
    return out
