from datetime import datetime, timedelta

from strategy.config import EnvironmentConfig
from strategy.environment import (
    EnvironmentBindings,
    EnvironmentEvaluator,
    EnvironmentSnapshot,
)
from strategy.temperature import ClimateReading, Season


NOW = datetime(2026, 7, 1, 12)
BINDINGS = EnvironmentBindings("light", "dehumidifier", "ac", ("tv",))


def snapshot(**changes):
    values = dict(
        room_id="living",
        captured_at=NOW,
        occupied=True,
        unoccupied_since=None,
        illuminance_lux=50.0,
        humidity_percent=60.0,
    )
    values.update(changes)
    return EnvironmentSnapshot(**values)


def test_occupied_low_light_turns_on_light():
    result = EnvironmentEvaluator().evaluate(snapshot(), BINDINGS)
    assert any(i.device_id == "light" and i.capability == "power" and i.value is True for i in result.intents)
    assert any(i.capability == "brightness" for i in result.intents)


def test_high_humidity_turns_on_dehumidifier():
    result = EnvironmentEvaluator().evaluate(snapshot(humidity_percent=80), BINDINGS)
    assert any(i.device_id == "dehumidifier" and i.value is True for i in result.intents)


def test_long_unoccupied_closes_related_devices_at_p4():
    result = EnvironmentEvaluator(EnvironmentConfig(unoccupied_timeout_seconds=600)).evaluate(
        snapshot(occupied=False, unoccupied_since=NOW - timedelta(minutes=11)), BINDINGS
    )
    assert {i.device_id for i in result.intents} == {"light", "tv"}
    assert all(int(i.priority) == 4 for i in result.intents)


def test_short_unoccupied_does_nothing():
    result = EnvironmentEvaluator().evaluate(
        snapshot(occupied=False, unoccupied_since=NOW - timedelta(minutes=2)), BINDINGS
    )
    assert not result.intents


def test_offline_sensor_only_pauses_corresponding_rule():
    result = EnvironmentEvaluator().evaluate(
        snapshot(illuminance_online=False, humidity_percent=80), BINDINGS
    )
    assert any("光照传感器离线" in w for w in result.warnings)
    assert any(i.device_id == "dehumidifier" for i in result.intents)
    assert not any(i.device_id == "light" for i in result.intents)


def test_temperature_rule_generates_ac_intents():
    climate = ClimateReading(Season.SUMMER, 32, 34, 60, 60)
    result = EnvironmentEvaluator().evaluate(snapshot(climate_reading=climate), BINDINGS)
    assert result.climate_decision is not None
    assert any(i.device_id == "ac" and i.capability == "targetTemp" for i in result.intents)


def test_away_scene_suppresses_automatic_lighting():
    result = EnvironmentEvaluator().evaluate(snapshot(active_scene="away"), BINDINGS)
    assert not any(i.device_id == "light" for i in result.intents)
    assert any("离家模式" in text for text in result.explanations)


def test_abnormal_sensor_value_pauses_only_affected_rule():
    result = EnvironmentEvaluator().evaluate(
        snapshot(illuminance_lux=-1, humidity_percent=120), BINDINGS
    )
    assert not result.intents
    assert len(result.warnings) == 2
