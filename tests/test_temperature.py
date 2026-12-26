from datetime import datetime, timedelta

import pytest

from strategy.config import TemperatureConfig
from strategy.temperature import (
    ClimateAction,
    ClimateMode,
    ClimateReading,
    ClimateRuntimeState,
    Season,
    TemperatureController,
)


NOW = datetime(2026, 7, 1, 12, 0, 0)


def reading(**changes):
    values = dict(
        season=Season.SUMMER,
        indoor_temperature=32.0,
        outdoor_temperature=34.0,
        indoor_humidity=75.0,
        outdoor_humidity=60.0,
    )
    values.update(changes)
    return ClimateReading(**values)


def test_summer_target_is_dynamic_bounded_and_explained():
    result = TemperatureController().evaluate(reading(), ClimateRuntimeState(), now=NOW)
    assert result.action is ClimateAction.START
    assert result.mode is ClimateMode.COOL
    assert result.target_temperature == 26.0
    assert (result.hysteresis_lower, result.hysteresis_upper) == (25.5, 26.5)
    assert "室外高温" in result.explanation


def test_summer_preference_is_clamped():
    result = TemperatureController().evaluate(
        reading(preference_offset=9, outdoor_temperature=30), ClimateRuntimeState(), now=NOW
    )
    assert result.target_temperature == 28.0


def test_winter_target_and_heating_start():
    result = TemperatureController().evaluate(
        reading(
            season=Season.WINTER,
            indoor_temperature=17,
            outdoor_temperature=-5,
            indoor_humidity=30,
        ),
        ClimateRuntimeState(),
        now=NOW,
    )
    assert result.mode is ClimateMode.HEAT
    assert 18 <= result.target_temperature <= 22
    assert result.action is ClimateAction.START


def test_transition_prefers_natural_ventilation():
    result = TemperatureController().evaluate(
        reading(
            season=Season.TRANSITION,
            indoor_temperature=23.5,
            outdoor_temperature=21,
            outdoor_humidity=52,
        ),
        ClimateRuntimeState(is_running=True, mode=ClimateMode.COOL, last_started_at=NOW - timedelta(hours=1)),
        now=NOW,
    )
    assert result.mode is ClimateMode.VENTILATE
    assert result.action is ClimateAction.STOP
    assert result.target_temperature is None


def test_hysteresis_keeps_running_in_dead_band():
    result = TemperatureController().evaluate(
        reading(indoor_temperature=26.2, outdoor_temperature=30, indoor_humidity=60),
        ClimateRuntimeState(is_running=True, mode=ClimateMode.COOL, last_started_at=NOW - timedelta(hours=1)),
        now=NOW,
    )
    assert result.action is ClimateAction.KEEP
    assert "避免频繁启停" in result.explanation


def test_minimum_on_time_blocks_stop():
    result = TemperatureController().evaluate(
        reading(indoor_temperature=24, outdoor_temperature=30, indoor_humidity=60),
        ClimateRuntimeState(is_running=True, mode=ClimateMode.COOL, last_started_at=NOW - timedelta(seconds=60)),
        now=NOW,
    )
    assert result.action is ClimateAction.KEEP
    assert "最小开机" in result.explanation


def test_minimum_off_time_blocks_start():
    result = TemperatureController().evaluate(
        reading(),
        ClimateRuntimeState(is_running=False, last_stopped_at=NOW - timedelta(seconds=60)),
        now=NOW,
    )
    assert result.action is ClimateAction.KEEP
    assert result.mode is ClimateMode.OFF


def test_target_update_interval_reuses_previous_target():
    controller = TemperatureController(TemperatureConfig(min_target_update_seconds=600))
    result = controller.evaluate(
        reading(indoor_humidity=40, outdoor_temperature=30),
        ClimateRuntimeState(
            target_temperature=25.0,
            last_target_updated_at=NOW - timedelta(minutes=2),
        ),
        now=NOW,
    )
    assert result.target_temperature == 25.0
    assert "沿用上次" in result.explanation


@pytest.mark.parametrize(
    "changes",
    [
        {"temperature_online": False},
        {"outdoor_temperature": None},
        {"indoor_humidity_online": False},
        {"outdoor_humidity": None},
    ],
)
def test_sensor_offline_pauses_automation(changes):
    result = TemperatureController().evaluate(reading(**changes), ClimateRuntimeState(), now=NOW)
    assert result.action is ClimateAction.PAUSE
    assert result.automation_paused


def test_invalid_negative_hysteresis_is_not_silently_created():
    config = TemperatureConfig(hysteresis_width=1.0)
    result = TemperatureController(config).evaluate(reading(), ClimateRuntimeState(), now=NOW)
    assert result.hysteresis_upper - result.hysteresis_lower == 1.0


def test_abnormal_sensor_value_pauses_automation():
    result = TemperatureController().evaluate(
        reading(indoor_humidity=120), ClimateRuntimeState(), now=NOW
    )
    assert result.automation_paused
