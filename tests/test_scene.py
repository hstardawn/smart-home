from datetime import datetime

import pytest

from strategy.scene import SceneBindings, SceneContext, ScenePlanner
from strategy.temperature import ClimateAction, ClimateMode, TemperatureDecision


NOW = datetime(2026, 7, 1, 18, 30)
BINDINGS = SceneBindings(
    entry_light_id="entry-light",
    living_light_id="living-light",
    bedroom_light_id="bed-light",
    curtain_id="curtain",
    climate_id="ac",
    front_lock_id="lock",
    related_device_ids=("tv",),
)


def climate_decision():
    return TemperatureDecision(
        ClimateAction.START,
        ClimateMode.COOL,
        26.0,
        25.5,
        26.5,
        "夏季动态温控",
    )


def test_home_scene_contains_delayed_dynamic_climate_intents():
    plan = ScenePlanner().plan(
        "home", SceneContext(BINDINGS, climate_decision(), daylight=True, now=NOW)
    )
    assert plan.name == "回家模式"
    assert any(i.device_id == "ac" and i.capability == "targetTemp" and i.value == 26 for i in plan.intents)
    assert any(i.delay_seconds > 0 for i in plan.intents)
    assert all(i.source.value == "scene" for i in plan.intents)


def test_away_scene_closes_devices_and_locks_door():
    plan = ScenePlanner().plan("away", SceneContext(BINDINGS, now=NOW))
    assert any(i.device_id == "lock" and i.capability == "locked" and i.value is True for i in plan.intents)
    assert any(i.device_id == "tv" and i.value is False for i in plan.intents)


def test_sleep_scene_uses_low_brightness():
    plan = ScenePlanner().plan("sleep", SceneContext(BINDINGS, climate_decision(), now=NOW))
    assert any(i.device_id == "bed-light" and i.capability == "brightness" and i.value == 20 for i in plan.intents)


def test_missing_optional_bindings_are_skipped():
    plan = ScenePlanner().plan("home", SceneContext(SceneBindings(), now=NOW))
    assert plan.intents == ()


def test_unknown_scene_rejected():
    with pytest.raises(ValueError):
        ScenePlanner().plan("party", SceneContext(BINDINGS))
