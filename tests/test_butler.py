from datetime import date, datetime, timedelta

import pytest

from strategy.butler import PreferenceStore, SmartButler
from strategy.config import HabitConfig, StrategyConfig
from strategy.habit import HabitAnalyzer, OperationRecord, SuggestionRegistry
from strategy.models import CapabilitySpec, DeviceDescriptor, UserContext


NOW = datetime(2026, 12, 17, 12)


def devices():
    return (
        DeviceDescriptor(
            "ac-living", "客厅空调", "ac", "living", "客厅", True,
            (
                CapabilitySpec("power", value_type="boolean"),
                CapabilitySpec("targetTemp", value_type="range", minimum=16, maximum=30, step=1),
            ),
            {"power": False, "targetTemp": 26},
        ),
        DeviceDescriptor(
            "light-living", "客厅主灯", "light", "living", "客厅", True,
            (
                CapabilitySpec("power", value_type="boolean"),
                CapabilitySpec("brightness", value_type="range", minimum=0, maximum=100, step=10),
            ),
            {"power": False, "brightness": 80},
        ),
        DeviceDescriptor(
            "light-bedroom", "卧室灯", "light", "bedroom", "卧室", True,
            (CapabilitySpec("power", value_type="boolean"),),
            {"power": False},
        ),
        DeviceDescriptor(
            "lock-front", "入户门锁", "lock", "entry", "玄关", True,
            (CapabilitySpec("locked", value_type="boolean"),),
            {"locked": True},
        ),
    )


def test_multiturn_reference_adjusts_previous_ac():
    butler = SmartButler()
    user = UserContext("u1", "member")
    first = butler.understand("打开客厅空调", session_id="s", user=user, devices=devices(), now=NOW)
    second = butler.understand("再调低一点", session_id="s", user=user, devices=devices(), now=NOW)
    assert first.status == "intent_ready"
    assert second.intents[0].device_id == "ac-living"
    assert second.intents[0].capability == "targetTemp"
    assert second.intents[0].value == 25


def test_ambiguous_light_request_returns_candidates():
    result = SmartButler().understand(
        "打开灯", session_id="s", user=UserContext("u"), devices=devices(), now=NOW
    )
    assert result.status == "ambiguous"
    assert len(result.ambiguity_device_ids) == 2


def test_ambiguous_relative_filters_unsupported_devices():
    room_lock = DeviceDescriptor(
        "lock-living", "客厅门锁", "lock", "living", "客厅", True,
        (CapabilitySpec("locked", value_type="boolean"),),
        {"locked": True},
    )
    result = SmartButler().understand(
        "把客厅调低一点",
        session_id="s",
        user=UserContext("u"),
        devices=devices() + (room_lock,),
        now=NOW,
    )
    assert result.status == "ambiguous"
    assert set(result.ambiguity_device_ids) == {"ac-living", "light-living"}


def test_range_and_permission_validation():
    butler = SmartButler()
    invalid = butler.understand(
        "客厅空调调到100度", session_id="s", user=UserContext("u"), devices=devices(), now=NOW
    )
    guest = butler.understand(
        "打开客厅空调", session_id="g", user=UserContext("g", "guest"), devices=devices(), now=NOW
    )
    assert invalid.status == "rejected"
    assert "上限" in invalid.explanation
    assert guest.status == "rejected"


def test_unlock_requires_confirmation_and_does_not_emit_intent():
    result = SmartButler().understand(
        "解锁入户门锁", session_id="s", user=UserContext("admin", "admin"), devices=devices(), now=NOW
    )
    assert result.confirmation_required
    assert not result.intents


def make_records(user_id="u1"):
    start = date(2026, 12, 1)
    records = []
    for day_offset in range(7):
        records.append(
            OperationRecord(
                user_id,
                "light-bedroom",
                "power",
                False,
                datetime(2026, 12, 1 + day_offset, 22, 30 + day_offset % 3),
            )
        )
    # 同一天重复操作不应提高跨日期覆盖率。
    records.extend([records[0], records[0]])
    return start, records


def test_habit_uses_cross_date_coverage_not_raw_count():
    start, records = make_records()
    observation = [start + timedelta(days=i) for i in range(10)]
    suggestions = HabitAnalyzer().analyze(
        user_id="u1", records=records, observation_dates=observation, now=NOW
    )
    assert len(suggestions) == 1
    assert suggestions[0].covered_days == 7
    assert suggestions[0].coverage_rate == pytest.approx(0.7)
    assert "70%" in suggestions[0].explanation


def test_habit_isolated_by_user_and_below_threshold_ignored():
    start, records = make_records("u2")
    observation = [start + timedelta(days=i) for i in range(10)]
    assert not HabitAnalyzer().analyze(
        user_id="u1", records=records, observation_dates=observation, now=NOW
    )


def test_suggestion_dedup_and_rejection_cooldown():
    start, records = make_records()
    observation = [start + timedelta(days=i) for i in range(10)]
    config = HabitConfig(rejection_cooldown_days=2)
    analyzer = HabitAnalyzer(config)
    candidate = analyzer.analyze(user_id="u1", records=records, observation_dates=observation, now=NOW)[0]
    registry = SuggestionRegistry(config)
    assert len(registry.publish([candidate], now=NOW)) == 1
    assert not registry.publish([candidate], now=NOW)
    rejected = registry.act(user_id="u1", suggestion_id=candidate.suggestion_id, action="reject", now=NOW)
    assert rejected.status == "rejected"
    assert not registry.publish([candidate], now=NOW + timedelta(days=1))
    assert len(registry.publish([candidate], now=NOW + timedelta(days=3))) == 1


def test_preferences_are_user_isolated():
    store = PreferenceStore()
    store.set("u1", "temperature_offset", -0.5)
    assert store.get("u1", "temperature_offset") == -0.5
    assert store.get("u2", "temperature_offset") is None
