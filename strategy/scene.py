"""F5 回家、离家、睡眠场景规划。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .models import DeviceIntent, IntentPriority, IntentSource
from .temperature import ClimateAction, ClimateMode, TemperatureDecision


@dataclass(frozen=True, slots=True)
class SceneBindings:
    entry_light_id: str | None = None
    living_light_id: str | None = None
    bedroom_light_id: str | None = None
    curtain_id: str | None = None
    climate_id: str | None = None
    front_lock_id: str | None = None
    related_device_ids: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class SceneContext:
    bindings: SceneBindings
    climate_decision: TemperatureDecision | None = None
    daylight: bool = False
    now: datetime | None = None


@dataclass(frozen=True, slots=True)
class ScenePlan:
    scene_id: str
    name: str
    trigger_conditions: tuple[str, ...]
    intents: tuple[DeviceIntent, ...]
    explanation: str


class ScenePlanner:
    VALID_SCENES = frozenset({"home", "away", "sleep"})

    def plan(self, scene_id: str, context: SceneContext) -> ScenePlan:
        normalized = scene_id.strip().lower()
        if normalized not in self.VALID_SCENES:
            raise ValueError(f"未知场景：{scene_id}")
        if normalized == "home":
            return self._home(context)
        if normalized == "away":
            return self._away(context)
        return self._sleep(context)

    @staticmethod
    def _intent(
        device_id: str | None,
        capability: str,
        value: bool | int | float | str,
        reason: str,
        *,
        delay: float = 0.0,
        now: datetime | None = None,
    ) -> DeviceIntent | None:
        if not device_id:
            return None
        return DeviceIntent(
            device_id=device_id,
            capability=capability,
            value=value,
            priority=IntentPriority.P2_SCENE,
            source=IntentSource.SCENE,
            reason=reason,
            delay_seconds=delay,
            created_at=now,
        )

    def _home(self, ctx: SceneContext) -> ScenePlan:
        b = ctx.bindings
        values = [
            self._intent(b.entry_light_id, "power", True, "回家模式点亮玄关", now=ctx.now),
            self._intent(b.living_light_id, "power", True, "回家模式点亮客厅", delay=1, now=ctx.now),
            self._intent(b.curtain_id, "openness", 100 if ctx.daylight else 0, "按日照状态调整窗帘", delay=2, now=ctx.now),
        ]
        values.extend(self._climate_intents(b.climate_id, ctx.climate_decision, delay=3, now=ctx.now))
        return ScenePlan(
            "home",
            "回家模式",
            ("用户显式触发", "家庭当前处于非回家模式"),
            tuple(item for item in values if item is not None),
            "已生成玄关、客厅、窗帘及动态温控意图；延时由控制层持久化调度。",
        )

    def _away(self, ctx: SceneContext) -> ScenePlan:
        b = ctx.bindings
        values: list[DeviceIntent | None] = [
            self._intent(b.entry_light_id, "power", False, "离家模式关闭照明", now=ctx.now),
            self._intent(b.living_light_id, "power", False, "离家模式关闭照明", now=ctx.now),
            self._intent(b.bedroom_light_id, "power", False, "离家模式关闭照明", now=ctx.now),
            self._intent(b.climate_id, "power", False, "离家模式关闭空调", delay=1, now=ctx.now),
            self._intent(b.curtain_id, "openness", 0, "离家模式关闭窗帘", delay=2, now=ctx.now),
            self._intent(b.front_lock_id, "locked", True, "离家模式锁闭入户门", delay=3, now=ctx.now),
        ]
        for device_id in b.related_device_ids:
            values.append(self._intent(device_id, "power", False, "离家模式关闭非必要设备", delay=1, now=ctx.now))
        return ScenePlan(
            "away",
            "离家模式",
            ("用户显式触发", "离家前权限校验通过"),
            tuple(item for item in values if item is not None),
            "已生成照明、空调、窗帘、门锁和非必要设备关闭意图。",
        )

    def _sleep(self, ctx: SceneContext) -> ScenePlan:
        b = ctx.bindings
        values = [
            self._intent(b.living_light_id, "power", False, "睡眠模式关闭公共区照明", now=ctx.now),
            self._intent(b.bedroom_light_id, "power", True, "睡眠模式保留卧室低亮夜灯", now=ctx.now),
            self._intent(b.bedroom_light_id, "brightness", 20, "睡眠模式降低卧室亮度", delay=0.2, now=ctx.now),
            self._intent(b.curtain_id, "openness", 0, "睡眠模式关闭窗帘", delay=1, now=ctx.now),
            self._intent(b.front_lock_id, "locked", True, "睡眠模式确认门锁", delay=1, now=ctx.now),
        ]
        values.extend(self._climate_intents(b.climate_id, ctx.climate_decision, delay=2, now=ctx.now))
        return ScenePlan(
            "sleep",
            "睡眠模式",
            ("用户显式触发或获授权的定时触发",),
            tuple(item for item in values if item is not None),
            "已生成公共区熄灯、卧室夜灯、窗帘、门锁与动态温控意图。",
        )

    def _climate_intents(
        self,
        device_id: str | None,
        decision: TemperatureDecision | None,
        *,
        delay: float,
        now: datetime | None,
    ) -> list[DeviceIntent]:
        if not device_id or not decision or decision.automation_paused:
            return []
        values: list[DeviceIntent | None] = []
        if decision.action is ClimateAction.STOP:
            values.append(self._intent(device_id, "power", False, decision.explanation, delay=delay, now=now))
        elif decision.action is ClimateAction.START:
            values.append(self._intent(device_id, "power", True, decision.explanation, delay=delay, now=now))
        if decision.mode not in (ClimateMode.OFF, ClimateMode.VENTILATE):
            values.append(self._intent(device_id, "mode", decision.mode.value, decision.explanation, delay=delay, now=now))
        if decision.target_temperature is not None:
            values.append(self._intent(device_id, "targetTemp", decision.target_temperature, decision.explanation, delay=delay, now=now))
        return [item for item in values if item is not None]
