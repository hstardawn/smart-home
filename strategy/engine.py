"""统一策略引擎门面。"""

from __future__ import annotations

from datetime import datetime
from typing import Iterable

from .arbitration import ArbitrationResult, IntentArbiter
from .butler import SmartButler
from .config import StrategyConfig
from .environment import (
    EnvironmentBindings,
    EnvironmentEvaluation,
    EnvironmentEvaluator,
    EnvironmentSnapshot,
)
from .manual_override import ManualOverride, ManualOverrideManager
from .models import DeviceIntent
from .scene import SceneContext, ScenePlan, ScenePlanner
from .temperature import ClimateRuntimeState, TemperatureController


class StrategyEngine:
    """对成员 B 暴露的组合入口，内部仍保持模块可单独测试。"""

    def __init__(self, config: StrategyConfig | None = None) -> None:
        self.config = config or StrategyConfig()
        self.temperature = TemperatureController(self.config.temperature)
        self.overrides = ManualOverrideManager(self.config.override)
        self.arbiter = IntentArbiter(self.overrides)
        self.environment = EnvironmentEvaluator(
            self.config.environment, self.temperature
        )
        self.scenes = ScenePlanner()
        self.butler = SmartButler(self.config)

    def evaluate_environment(
        self,
        snapshot: EnvironmentSnapshot,
        bindings: EnvironmentBindings,
        *,
        climate_state: ClimateRuntimeState | None = None,
    ) -> EnvironmentEvaluation:
        return self.environment.evaluate(
            snapshot, bindings, climate_state=climate_state
        )

    def plan_scene(self, scene_id: str, context: SceneContext) -> ScenePlan:
        return self.scenes.plan(scene_id, context)

    def arbitrate(
        self, intents: Iterable[DeviceIntent], *, now: datetime
    ) -> ArbitrationResult:
        return self.arbiter.arbitrate(intents, now=now)

    def begin_manual_override(
        self,
        device_id: str,
        *,
        user_id: str,
        now: datetime,
        capability: str | None = None,
        duration_seconds: int | None = None,
        reason: str = "用户手动操作",
    ) -> ManualOverride:
        return self.overrides.acquire(
            device_id,
            user_id=user_id,
            now=now,
            capability=capability,
            duration_seconds=duration_seconds,
            reason=reason,
        )
