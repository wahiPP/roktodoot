from datetime import date

import pytest

from app.agents.matching import in_cooldown, readiness, response_rate, score_donor
from app.geo import approx, bounding_box, haversine_km
from app.rules import BLOOD_GROUPS, compatible_donor_groups

EXPECTED = {
    "O-": {"O-"},
    "O+": {"O+", "O-"},
    "A-": {"A-", "O-"},
    "A+": {"A+", "A-", "O+", "O-"},
    "B-": {"B-", "O-"},
    "B+": {"B+", "B-", "O+", "O-"},
    "AB-": {"AB-", "A-", "B-", "O-"},
    "AB+": set(BLOOD_GROUPS),
}


@pytest.mark.parametrize("recipient", BLOOD_GROUPS)
def test_compatibility_matrix(recipient):
    assert set(compatible_donor_groups(recipient)) == EXPECTED[recipient]


def test_o_negative_is_universal_donor():
    assert all("O-" in compatible_donor_groups(g) for g in BLOOD_GROUPS)


def test_unknown_group_has_no_donors():
    assert compatible_donor_groups("X+") == []


def test_cooldown():
    today = date(2026, 11, 1)
    assert in_cooldown(date(2026, 10, 1), today, 120)
    assert not in_cooldown(date(2026, 1, 1), today, 120)
    assert not in_cooldown(None, today, 120)
    # exactly on the boundary the donor is eligible again
    assert not in_cooldown(date(2026, 7, 4), today, 120)


def test_readiness():
    today = date(2026, 11, 1)
    assert readiness(None, today, 120) == 1.0
    assert readiness(today, today, 120) == 0.0
    assert readiness(date(2026, 9, 2), today, 120) == pytest.approx(60 / 240)
    assert readiness(date(2020, 1, 1), today, 120) == 1.0


def test_response_rate_defaults_for_new_donors():
    assert response_rate(0, 0, 0.5) == 0.5
    assert response_rate(4, 1, 0.5) == 0.25


def test_score_formula_matches_srs():
    s, parts = score_donor(distance_km=2.5, max_radius_km=5, rate=0.5, ready=1.0, exact=True)
    assert parts == {"proximity": 0.5, "response_rate": 0.5, "readiness": 1.0, "exact_match": 1.0}
    assert s == pytest.approx(0.40 * 0.5 + 0.25 * 0.5 + 0.20 * 1.0 + 0.15 * 1.0)


def test_exact_match_beats_compatible_when_all_else_equal():
    exact, _ = score_donor(1, 5, 0.5, 1, True)
    other, _ = score_donor(1, 5, 0.5, 1, False)
    assert exact > other


def test_proximity_is_zero_outside_radius():
    _, parts = score_donor(30, 25, 0.5, 1, True)
    assert parts["proximity"] == 0


def test_haversine_known_distance():
    # DMCH to Uttara is roughly 16-17 km
    d = haversine_km(23.7256, 90.3976, 23.8740, 90.3850)
    assert 16 < d < 17.5


def test_bounding_box_contains_circle():
    lat, lng = 23.7256, 90.3976
    min_lat, max_lat, min_lng, max_lng = bounding_box(lat, lng, 5)
    assert haversine_km(lat, lng, max_lat, lng) == pytest.approx(5, rel=0.01)
    assert haversine_km(lat, lng, lat, max_lng) == pytest.approx(5, rel=0.01)
    assert min_lat < lat < max_lat and min_lng < lng < max_lng


def test_approx_rounds_to_about_one_km():
    assert approx(23.72561234) == 23.73
