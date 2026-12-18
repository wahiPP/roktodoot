"""Intake agent: rule-based parser and recorded-LLM tests (no API quota used)."""

import json
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from app.agents import intake, rule_parser
from app.seed import HOSPITALS

DATA = json.loads((Path(__file__).parent / "data" / "parser_messages.json").read_text(encoding="utf-8"))
NOW = datetime.fromisoformat(DATA["now_utc"])
HOSPS = [{"id": i + 1, "name": n, "aliases": a, "city": "Dhaka"} for i, (n, a, _, _) in enumerate(HOSPITALS)]


def _result(msg):
    r = rule_parser.parse(msg["text"], HOSPS, NOW)
    return {"blood_group": r.blood_group, "units": r.units, "hospital": r.hospital_name, "urgency": r.urgency}


def _accuracy(which):
    msgs = [m for m in DATA["messages"] if m["set"] == which]
    wrong = [(m["id"], m["text"], _result(m)) for m in msgs if _result(m) != m["expected"]]
    return 1 - len(wrong) / len(msgs), wrong


def test_sixty_messages_in_the_set():
    assert len(DATA["messages"]) == 60
    assert sum(m["set"] == "holdout" for m in DATA["messages"]) == 20


def test_dev_set_accuracy():
    acc, wrong = _accuracy("dev")
    print(f"\nDev set accuracy (all fields right): {acc:.0%}")
    assert acc >= 0.95, wrong


def test_holdout_set_accuracy():
    acc, wrong = _accuracy("holdout")
    print(f"\nHoldout set accuracy (all fields right): {acc:.0%}")
    assert acc >= 0.85, wrong


@pytest.mark.parametrize(
    "text,group",
    [
        ("O+", "O+"),
        ("o positive", "O+"),
        ("B-ve", "B-"),
        ("A+ve", "A+"),
        ("ab neg", "AB-"),
        ("AB(+)", "AB+"),
        ("এবি পজিটিভ", "AB+"),
        ("বি নেগেটিভ", "B-"),
        ("ও+", "O+"),
        ("O−", "O-"),
    ],
)
def test_blood_group_variants(text, group):
    assert rule_parser.parse_blood_group(rule_parser.normalize(text)) == group


def test_no_false_blood_group_inside_words():
    assert rule_parser.parse_blood_group(rule_parser.normalize("Dhaka-Mymensingh highway")) is None


@pytest.mark.parametrize(
    "text,units",
    [
        ("2 bag", 2),
        ("২ ব্যাগ", 2),
        ("two bags", 2),
        ("dui bag", 2),
        ("দুই ব্যাগ", 2),
        ("3 units", 3),
        ("2ta bag", 2),
        ("1 bottle", 1),
        ("nothing here", None),
        ("50 bags", None),
    ],
)
def test_units(text, units):
    assert rule_parser.parse_units(rule_parser.normalize(text)) == units


@pytest.mark.parametrize("text", ["01712345678", "+8801712345678", "01712-345678", "০১৭১২৩৪৫৬৭৮"])
def test_phone_formats(text):
    assert rule_parser.parse_phone(rule_parser.normalize(text)) == "01712345678"


def test_invalid_phone():
    assert rule_parser.parse_phone("01212345678") is None


def test_deadline_hours():
    t = rule_parser.parse_deadline("within 3 hours", NOW)
    assert t == NOW + timedelta(hours=3)


def test_deadline_tonight_is_10pm_dhaka():
    t = rule_parser.parse_deadline("aj raate", NOW)
    assert t == datetime(2026, 11, 1, 16, 0)  # 22:00 Dhaka = 16:00 UTC


def test_deadline_tomorrow_morning():
    t = rule_parser.parse_deadline("kal sokal", NOW)
    assert t == datetime(2026, 11, 2, 3, 0)  # 09:00 Dhaka


def test_ta_after_number_means_count_not_time():
    assert rule_parser.parse_deadline("2ta bag", NOW) is None


def test_urgency_from_short_deadline():
    assert rule_parser.parse_urgency("", NOW + timedelta(hours=2), NOW) == "critical"
    assert rule_parser.parse_urgency("", NOW + timedelta(hours=12), NOW) == "normal"


def test_missing_fields_and_follow_up():
    p = intake.parse_request("blood lagbe Square hospital", HOSPS, NOW, use_default_llm=False)
    missing = intake.missing_fields(p)
    assert missing == ["blood_group", "units", "contact_phone"]
    q = intake.follow_up_question(missing)
    assert "blood group" in q["en"] and q["bn"]


# ----- LLM path with recorded responses -----

RECORDED = {
    "blood_group": "O+",
    "units": 2,
    "hospital_text": "Dhaka Medical",
    "city": "Dhaka",
    "hours_until_needed": 12,
    "urgency": "normal",
    "contact_phone": "01712345678",
}


def test_llm_recorded_response_is_used():
    text = "recorded-1: Dhaka Medical e O+ lagbe"
    p = intake.parse_request(text, HOSPS, NOW, llm=lambda t: RECORDED)
    assert p["source"] == "llm"
    assert p["blood_group"] == "O+" and p["units"] == 2
    assert p["hospital_name"] == "Dhaka Medical College Hospital"
    assert p["needed_by"] == NOW + timedelta(hours=12)


def test_llm_invalid_output_falls_back_to_rules():
    bad = {**RECORDED, "blood_group": "Z+", "units": 99}
    p = intake.parse_request("recorded-2: Square e B+ 1 bag", HOSPS, NOW, llm=lambda t: bad)
    assert p["source"] == "rules"
    assert p["blood_group"] == "B+" and p["units"] == 1


def test_llm_failure_falls_back_to_rules():
    def boom(_):
        raise ConnectionError("quota exceeded")

    p = intake.parse_request("recorded-3: Square e A- 2 bag", HOSPS, NOW, llm=boom)
    assert p["source"] == "rules"
    assert p["blood_group"] == "A-" and p["units"] == 2


def test_llm_responses_are_cached():
    calls = []

    def llm(t):
        calls.append(t)
        return RECORDED

    for _ in range(3):
        intake.parse_request("recorded-4: cached text", HOSPS, NOW, llm=llm)
    assert len(calls) == 1


def test_llm_bad_phone_is_dropped():
    p = intake.parse_request("recorded-5", HOSPS, NOW, llm=lambda t: {**RECORDED, "contact_phone": "12345"})
    assert p["contact_phone"] is None
