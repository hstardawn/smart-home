"""F5 动态温控算法。

算法采用可配置的季节启发式目标温度、1℃ 滞回带以及最小启停/目标更新保护。
它只返回决策，不直接控制空调。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from enum import Enum

from .config import TemperatureConfig


class Season(str, Enum):
    SUMMER = "summer"
    WINTER = "winter"
    TRANSITION = "transition"


class ClimateMode(str, Enum):
    COOL = "cool"
    HEAT = "heat"
    DEHUMIDIFY = "dehumidify"
    VENTILATE = "ventilate"
    OFF = "off"


class ClimateAction(str, Enum):
    START = "start"
    STOP = "stop"
    KEEP = "keep"
    PAUSE = "pause"


@dataclass(frozen=True, slots=True)
class ClimateReading:
    season: Season
    indoor_temperature: float | None
    outdoor_temperature: float | None
    indoor_humidity: float | None
    outdoor_humidity: float | None
    preference_offset: float = 0.0
    temperature_online: bool = True
    outdoor_temperature_online: bool = True
    indoor_humidity_online: bool = True
    outdoor_humidity_online: bool = True


@dataclass(frozen=True, slots=True)
class ClimateRuntimeState:
    is_running: bool = False
    mode: ClimateMode = ClimateMode.OFF
    target_temperature: float | None = None
    last_started_at: datetime | None = None
    last_stopped_at: datetime | None = None
    last_target_updated_at: datetime | None = None
    last_mode_changed_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class TemperatureDecision:
    action: ClimateAction
    mode: ClimateMode
    target_temperature: float | None
    hysteresis_lower: float | None
    hysteresis_upper: float | None
    explanation: str
    automation_paused: bool = False

    @property
    def desired_power(self) -> bool | None:
        if self.action is ClimateAction.START:
            return True
        if self.action is ClimateAction.STOP:
            return False
        return None


def _round_to_step(value: float, step: float) -> float:
    return round(value / step) * step


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


class TemperatureController:
    def __init__(self, config: TemperatureConfig | None = None) -> None:
        self.config = config or TemperatureConfig()

    def evaluate(
        self,
        reading: ClimateReading,
        state: ClimateRuntimeState,
        *,
        now: datetime,
    ) -> TemperatureDecision:
        missing = self._missing_required_sensors(reading)
        if missing:
            names = "、".join(missing)
            return TemperatureDecision(
                action=ClimateAction.PAUSE,
                mode=state.mode,
                target_temperature=state.target_temperature,
                hysteresis_lower=None,
                hysteresis_upper=None,
                explanation=f"检测到{names}离线或无有效读数，已暂停自动温控并保持当前设备状态。",
                automation_paused=True,
            )

        assert reading.indoor_temperature is not None
        assert reading.outdoor_temperature is not None
        assert reading.indoor_humidity is not None
        assert reading.outdoor_humidity is not None

        if self._should_ventilate(reading):
            if state.is_running and not self._minimum_on_elapsed(state, now):
                return self._protected_keep(state, "处于最小开机保护时间，暂缓停机后再切换自然通风")
            return TemperatureDecision(
                action=ClimateAction.STOP if state.is_running else ClimateAction.KEEP,
                mode=ClimateMode.VENTILATE,
                target_temperature=None,
                hysteresis_lower=None,
                hysteresis_upper=None,
                explanation=(
                    f"室内 {reading.indoor_temperature:.1f}℃、室外 {reading.outdoor_temperature:.1f}℃"
                    f"（室外湿度 {reading.outdoor_humidity:.1f}%），处于春秋舒适窗，"
                    "优先建议自然通风并关闭压缩机。"
                ),
            )

        target, desired_mode, target_reason = self._calculate_target_and_mode(reading)
        if (
            state.target_temperature is not None
            and state.last_target_updated_at is not None
            and (now - state.last_target_updated_at).total_seconds()
            < self.config.min_target_update_seconds
        ):
            target = state.target_temperature
            target_reason += "；目标温度仍在最小更新间隔内，沿用上次设定"

        half_band = self.config.hysteresis_width / 2.0
        lower, upper = target - half_band, target + half_band

        mode_switch_blocked = (
            state.is_running
            and state.mode not in (ClimateMode.OFF, desired_mode)
            and state.last_mode_changed_at is not None
            and (now - state.last_mode_changed_at).total_seconds()
            < self.config.min_mode_switch_seconds
        )
        if mode_switch_blocked:
            return self._decision(
                ClimateAction.KEEP,
                state.mode,
                target,
                lower,
                upper,
                reading,
                target_reason + "；冷暖/运行模式仍在切换保护间隔内，维持原模式",
            )

        should_start, should_stop = self._hysteresis_flags(
            desired_mode, reading.indoor_temperature, reading.indoor_humidity, lower, upper
        )

        if state.is_running:
            if should_stop:
                if not self._minimum_on_elapsed(state, now):
                    return self._decision(
                        ClimateAction.KEEP,
                        state.mode,
                        target,
                        lower,
                        upper,
                        reading,
                        target_reason + "；达到停止条件，但最小开机时间尚未满足",
                    )
                return self._decision(
                    ClimateAction.STOP,
                    ClimateMode.OFF,
                    target,
                    lower,
                    upper,
                    reading,
                    target_reason + "；已越过滞回停止边界，建议关闭空调",
                )
            return self._decision(
                ClimateAction.KEEP,
                desired_mode,
                target,
                lower,
                upper,
                reading,
                target_reason + "；当前位于滞回保持区，维持运行以避免频繁启停",
            )

        if should_start:
            if not self._minimum_off_elapsed(state, now):
                return self._decision(
                    ClimateAction.KEEP,
                    ClimateMode.OFF,
                    target,
                    lower,
                    upper,
                    reading,
                    target_reason + "；达到启动条件，但最小停机时间尚未满足",
                )
            return self._decision(
                ClimateAction.START,
                desired_mode,
                target,
                lower,
                upper,
                reading,
                target_reason + f"；已越过滞回启动边界，建议启动{self._mode_cn(desired_mode)}",
            )
        return self._decision(
            ClimateAction.KEEP,
            ClimateMode.OFF,
            target,
            lower,
            upper,
            reading,
            target_reason + "；尚未越过滞回启动边界，保持停机",
        )

    def _missing_required_sensors(self, reading: ClimateReading) -> list[str]:
        c = self.config
        sensors = (
            (
                "室内温度传感器",
                reading.temperature_online,
                reading.indoor_temperature,
                c.valid_temperature_min,
                c.valid_temperature_max,
            ),
            (
                "室外温度传感器",
                reading.outdoor_temperature_online,
                reading.outdoor_temperature,
                c.valid_temperature_min,
                c.valid_temperature_max,
            ),
            (
                "室内湿度传感器",
                reading.indoor_humidity_online,
                reading.indoor_humidity,
                c.valid_humidity_min,
                c.valid_humidity_max,
            ),
            (
                "室外湿度传感器",
                reading.outdoor_humidity_online,
                reading.outdoor_humidity,
                c.valid_humidity_min,
                c.valid_humidity_max,
            ),
        )
        return [
            name
            for name, online, value, minimum, maximum in sensors
            if not online or value is None or not minimum <= value <= maximum
        ]

    def _should_ventilate(self, reading: ClimateReading) -> bool:
        c = self.config
        return (
            reading.season is Season.TRANSITION
            and c.transition_outdoor_min <= float(reading.outdoor_temperature) <= c.transition_outdoor_max
            and float(reading.outdoor_humidity) <= c.transition_outdoor_humidity_max
            and c.transition_indoor_min <= float(reading.indoor_temperature) <= c.transition_indoor_max
        )

    def _calculate_target_and_mode(
        self, reading: ClimateReading
    ) -> tuple[float, ClimateMode, str]:
        c = self.config
        if reading.season is Season.SUMMER:
            target = c.summer_base + reading.preference_offset
            reasons = ["夏季基准温度"]
            if float(reading.indoor_humidity) >= c.summer_humidity_high:
                target -= 0.5
                reasons.append("室内湿度偏高下调 0.5℃")
            elif float(reading.indoor_humidity) <= c.summer_humidity_low:
                target += 0.5
                reasons.append("室内较干上调 0.5℃")
            if float(reading.outdoor_temperature) >= c.outdoor_hot:
                target = max(target, c.summer_base)
                reasons.append("室外高温限制室内外温差")
            target = _clamp(_round_to_step(target, c.target_step), c.summer_min, c.summer_max)
            mode = (
                ClimateMode.DEHUMIDIFY
                if float(reading.indoor_humidity) > c.summer_humidity_very_high
                else ClimateMode.COOL
            )
            return target, mode, "、".join(reasons)

        if reading.season is Season.WINTER:
            target = c.winter_base + reading.preference_offset
            reasons = ["冬季基准温度"]
            if float(reading.indoor_humidity) < c.winter_humidity_low:
                target -= 0.5
                reasons.append("室内过干下调 0.5℃")
            if float(reading.outdoor_temperature) < c.outdoor_cold:
                target += 0.5
                reasons.append("室外严寒上调 0.5℃")
            target = _clamp(_round_to_step(target, c.target_step), c.winter_min, c.winter_max)
            return target, ClimateMode.HEAT, "、".join(reasons)

        # 过渡季越出舒适窗后使用冷/热兜底。
        if float(reading.indoor_temperature) > c.transition_indoor_max:
            target = _clamp(26.0 + reading.preference_offset, c.summer_min, c.summer_max)
            return target, ClimateMode.COOL, "过渡季室温高于舒适窗，启用制冷兜底"
        target = _clamp(20.0 + reading.preference_offset, c.winter_min, c.winter_max)
        return target, ClimateMode.HEAT, "过渡季室温低于舒适窗，启用制热兜底"

    def _hysteresis_flags(
        self,
        mode: ClimateMode,
        indoor_temperature: float,
        indoor_humidity: float,
        lower: float,
        upper: float,
    ) -> tuple[bool, bool]:
        if mode is ClimateMode.COOL:
            return indoor_temperature >= upper, indoor_temperature <= lower
        if mode is ClimateMode.HEAT:
            return indoor_temperature <= lower, indoor_temperature >= upper
        # 除湿以湿度为主，同时保留低温保护，避免越除湿越冷。
        if mode is ClimateMode.DEHUMIDIFY:
            return (
                indoor_humidity > self.config.summer_humidity_very_high
                and indoor_temperature > lower,
                indoor_humidity <= self.config.dehumidify_stop_humidity
                or indoor_temperature <= lower,
            )
        return False, False

    def _minimum_on_elapsed(self, state: ClimateRuntimeState, now: datetime) -> bool:
        return state.last_started_at is None or (
            now - state.last_started_at
        ).total_seconds() >= self.config.min_on_seconds

    def _minimum_off_elapsed(self, state: ClimateRuntimeState, now: datetime) -> bool:
        return state.last_stopped_at is None or (
            now - state.last_stopped_at
        ).total_seconds() >= self.config.min_off_seconds

    @staticmethod
    def _mode_cn(mode: ClimateMode) -> str:
        return {
            ClimateMode.COOL: "制冷",
            ClimateMode.HEAT: "制热",
            ClimateMode.DEHUMIDIFY: "除湿",
            ClimateMode.VENTILATE: "自然通风",
            ClimateMode.OFF: "停机",
        }[mode]

    def _decision(
        self,
        action: ClimateAction,
        mode: ClimateMode,
        target: float,
        lower: float,
        upper: float,
        reading: ClimateReading,
        reason: str,
    ) -> TemperatureDecision:
        return TemperatureDecision(
            action=action,
            mode=mode,
            target_temperature=target,
            hysteresis_lower=lower,
            hysteresis_upper=upper,
            explanation=(
                f"当前室温 {float(reading.indoor_temperature):.1f}℃、湿度 "
                f"{float(reading.indoor_humidity):.1f}%（室外 "
                f"{float(reading.outdoor_temperature):.1f}℃），目标 {target:.1f}℃，"
                f"滞回区间 [{lower:.1f}, {upper:.1f}]℃。{reason}。"
            ),
        )

    @staticmethod
    def _protected_keep(state: ClimateRuntimeState, reason: str) -> TemperatureDecision:
        return TemperatureDecision(
            action=ClimateAction.KEEP,
            mode=state.mode,
            target_temperature=state.target_temperature,
            hysteresis_lower=None,
            hysteresis_upper=None,
            explanation=reason + "。",
        )
