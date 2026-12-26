"""E1 环境感知与自适应规则。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from .config import EnvironmentConfig
from .models import DeviceIntent, IntentPriority, IntentSource
from .temperature import (
    ClimateAction,
    ClimateReading,
    ClimateRuntimeState,
    TemperatureController,
    TemperatureDecision,
)


@dataclass(frozen=True, slots=True)
class EnvironmentBindings:
    light_id: str | None = None
    dehumidifier_id: str | None = None
    climate_id: str | None = None
    related_device_ids: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class EnvironmentSnapshot:
    room_id: str
    captured_at: datetime
    occupied: bool | None
    unoccupied_since: datetime | None
    illuminance_lux: float | None
    humidity_percent: float | None
    climate_reading: ClimateReading | None = None
    presence_online: bool = True
    illuminance_online: bool = True
    humidity_online: bool = True
    active_scene: str | None = None


@dataclass(frozen=True, slots=True)
class EnvironmentEvaluation:
    intents: tuple[DeviceIntent, ...]
    warnings: tuple[str, ...]
    explanations: tuple[str, ...]
    climate_decision: TemperatureDecision | None = None


class EnvironmentEvaluator:
    def __init__(
        self,
        config: EnvironmentConfig | None = None,
        temperature_controller: TemperatureController | None = None,
    ) -> None:
        self.config = config or EnvironmentConfig()
        self.temperature_controller = temperature_controller or TemperatureController()

    def evaluate(
        self,
        snapshot: EnvironmentSnapshot,
        bindings: EnvironmentBindings,
        *,
        climate_state: ClimateRuntimeState | None = None,
    ) -> EnvironmentEvaluation:
        intents: list[DeviceIntent] = []
        warnings: list[str] = []
        explanations: list[str] = []
        now = snapshot.captured_at

        if not snapshot.presence_online or snapshot.occupied is None:
            warnings.append("人体存在传感器离线，已暂停有人开灯与无人关闭规则")
        elif snapshot.occupied:
            if snapshot.active_scene == "away":
                explanations.append("当前为离家模式，已抑制低照度自动开灯规则")
            elif not snapshot.illuminance_online or snapshot.illuminance_lux is None:
                warnings.append("光照传感器离线，已暂停自动补光")
            elif snapshot.illuminance_lux < self.config.valid_illuminance_min:
                warnings.append("光照传感器读数异常，已暂停自动补光")
            elif snapshot.illuminance_lux < self.config.low_light_lux and bindings.light_id:
                reason = (
                    f"房间有人且光照 {snapshot.illuminance_lux:.0f} lux 低于阈值 "
                    f"{self.config.low_light_lux:.0f} lux，建议自动开灯"
                )
                intents.extend(
                    [
                        self._intent(bindings.light_id, "power", True, reason, now),
                        self._intent(
                            bindings.light_id,
                            "brightness",
                            self.config.occupied_light_brightness,
                            reason,
                            now,
                        ),
                    ]
                )
                explanations.append(reason)
        elif snapshot.unoccupied_since is not None:
            elapsed = (now - snapshot.unoccupied_since).total_seconds()
            if elapsed >= self.config.unoccupied_timeout_seconds:
                device_ids = tuple(
                    dict.fromkeys(
                        item
                        for item in (bindings.light_id, *bindings.related_device_ids)
                        if item
                    )
                )
                reason = f"房间已无人 {int(elapsed)} 秒，超过无人关闭阈值"
                for device_id in device_ids:
                    intents.append(
                        DeviceIntent(
                            device_id=device_id,
                            capability="power",
                            value=False,
                            priority=IntentPriority.P4_HABIT_ENERGY,
                            source=IntentSource.HABIT,
                            reason=reason,
                            created_at=now,
                        )
                    )
                explanations.append(reason)

        if not snapshot.humidity_online or snapshot.humidity_percent is None:
            warnings.append("湿度传感器离线，已暂停高湿除湿规则")
        elif not (
            self.config.valid_humidity_min
            <= snapshot.humidity_percent
            <= self.config.valid_humidity_max
        ):
            warnings.append("湿度传感器读数异常，已暂停高湿除湿规则")
        elif (
            snapshot.humidity_percent > self.config.high_humidity_percent
            and bindings.dehumidifier_id
        ):
            reason = (
                f"室内湿度 {snapshot.humidity_percent:.1f}% 高于阈值 "
                f"{self.config.high_humidity_percent:.1f}%，建议开启除湿"
            )
            intents.append(self._intent(bindings.dehumidifier_id, "power", True, reason, now))
            explanations.append(reason)

        climate_decision: TemperatureDecision | None = None
        if snapshot.climate_reading is not None and bindings.climate_id:
            climate_decision = self.temperature_controller.evaluate(
                snapshot.climate_reading,
                climate_state or ClimateRuntimeState(),
                now=now,
            )
            explanations.append(climate_decision.explanation)
            if climate_decision.automation_paused:
                warnings.append(climate_decision.explanation)
            else:
                intents.extend(
                    self._climate_intents(bindings.climate_id, climate_decision, now)
                )

        return EnvironmentEvaluation(
            tuple(intents), tuple(warnings), tuple(explanations), climate_decision
        )

    @staticmethod
    def _intent(
        device_id: str,
        capability: str,
        value: bool | int | float | str,
        reason: str,
        now: datetime,
    ) -> DeviceIntent:
        return DeviceIntent(
            device_id=device_id,
            capability=capability,
            value=value,
            priority=IntentPriority.P3_ENVIRONMENT,
            source=IntentSource.ENVIRONMENT,
            reason=reason,
            created_at=now,
        )

    def _climate_intents(
        self, device_id: str, decision: TemperatureDecision, now: datetime
    ) -> list[DeviceIntent]:
        values: list[DeviceIntent] = []
        if decision.action is ClimateAction.START:
            values.append(self._intent(device_id, "power", True, decision.explanation, now))
        elif decision.action is ClimateAction.STOP:
            values.append(self._intent(device_id, "power", False, decision.explanation, now))
        if decision.target_temperature is not None:
            values.append(
                self._intent(
                    device_id,
                    "targetTemp",
                    decision.target_temperature,
                    decision.explanation,
                    now,
                )
            )
        if decision.mode.value not in ("off", "ventilate"):
            values.append(
                self._intent(device_id, "mode", decision.mode.value, decision.explanation, now)
            )
        return values
