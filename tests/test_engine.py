from datetime import datetime

from strategy import StrategyConfig, StrategyEngine
from strategy.environment import EnvironmentBindings, EnvironmentSnapshot
from strategy.scene import SceneBindings, SceneContext


def test_engine_exposes_environment_scene_override_and_arbitration():
    engine = StrategyEngine(StrategyConfig())
    now = datetime(2026, 12, 17, 12)
    environment = engine.evaluate_environment(
        EnvironmentSnapshot("living", now, True, None, 20, 50),
        EnvironmentBindings(light_id="light"),
    )
    scene = engine.plan_scene(
        "away", SceneContext(SceneBindings(living_light_id="light"), now=now)
    )
    result = engine.arbitrate((*environment.intents, *scene.intents), now=now)
    assert len(result.approved) == 2  # scene power + environment brightness
    assert any(item.capability == "power" and item.value is False for item in result.approved)

    engine.begin_manual_override(
        "light", capability="brightness", user_id="u", now=now
    )
    blocked = engine.arbitrate(environment.intents, now=now)
    assert all(item.capability != "brightness" for item in blocked.approved)
