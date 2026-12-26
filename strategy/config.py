"""策略参数集中配置，后续可由成员 B 的配置仓储进行注入。"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class TemperatureConfig:
    summer_base: float = 26.0
    summer_min: float = 24.0
    summer_max: float = 28.0
    winter_base: float = 20.0
    winter_min: float = 18.0
    winter_max: float = 22.0
    target_step: float = 0.5
    hysteresis_width: float = 1.0
    summer_humidity_high: float = 70.0
    summer_humidity_very_high: float = 75.0
    dehumidify_stop_humidity: float = 70.0
    summer_humidity_low: float = 45.0
    winter_humidity_low: float = 35.0
    outdoor_hot: float = 34.0
    outdoor_cold: float = 0.0
    transition_outdoor_min: float = 18.0
    transition_outdoor_max: float = 26.0
    transition_indoor_min: float = 18.0
    transition_indoor_max: float = 27.0
    transition_outdoor_humidity_max: float = 75.0
    min_on_seconds: int = 300
    min_off_seconds: int = 180
    min_target_update_seconds: int = 600
    min_mode_switch_seconds: int = 300
    valid_temperature_min: float = -50.0
    valid_temperature_max: float = 60.0
    valid_humidity_min: float = 0.0
    valid_humidity_max: float = 100.0


@dataclass(frozen=True, slots=True)
class EnvironmentConfig:
    low_light_lux: float = 150.0
    high_humidity_percent: float = 70.0
    unoccupied_timeout_seconds: int = 900
    occupied_light_brightness: int = 80
    valid_illuminance_min: float = 0.0
    valid_humidity_min: float = 0.0
    valid_humidity_max: float = 100.0


@dataclass(frozen=True, slots=True)
class OverrideConfig:
    default_duration_seconds: int = 1800


@dataclass(frozen=True, slots=True)
class HabitConfig:
    coverage_threshold: float = 0.60
    time_window_minutes: int = 30
    minimum_observation_days: int = 3
    rejection_cooldown_days: int = 14


@dataclass(frozen=True, slots=True)
class DialogueConfig:
    relative_adjustment_steps: int = 1


@dataclass(frozen=True, slots=True)
class StrategyConfig:
    temperature: TemperatureConfig = field(default_factory=TemperatureConfig)
    environment: EnvironmentConfig = field(default_factory=EnvironmentConfig)
    override: OverrideConfig = field(default_factory=OverrideConfig)
    habit: HabitConfig = field(default_factory=HabitConfig)
    dialogue: DialogueConfig = field(default_factory=DialogueConfig)
