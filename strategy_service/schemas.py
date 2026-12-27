"""Pydantic request/response models for the standalone strategy service."""

from __future__ import annotations

from dataclasses import replace
from datetime import date, datetime
from typing import Any

from pydantic import BaseModel, Field

from strategy.config import EnvironmentConfig, HabitConfig, TemperatureConfig
from strategy.models import CapabilitySpec, DeviceDescriptor, UserContext
from strategy.temperature import (
    ClimateAction,
    ClimateMode,
    ClimateReading,
    ClimateRuntimeState,
    Season,
    TemperatureDecision,
)

CapabilityValue = bool | int | float | str


class UserContextInput(BaseModel):
    user_id: str = Field(min_length=1, max_length=128)
    role: str = Field(default="member", min_length=1, max_length=32)
    allowed_room_ids: list[str] = Field(default_factory=list)

    def to_domain(self) -> UserContext:
        return UserContext(
            user_id=self.user_id,
            role=self.role.strip().lower(),
            allowed_room_ids=frozenset(self.allowed_room_ids),
        )


class CapabilityInput(BaseModel):
    key: str = Field(min_length=1)
    label: str = ""
    unit: str = ""
    writable: bool = True
    value_type: str = Field(default="boolean", alias="type")
    minimum: float | None = Field(default=None, alias="min")
    maximum: float | None = Field(default=None, alias="max")
    step: float = 1.0
    options: list[str] = Field(default_factory=list)

    model_config = {"populate_by_name": True}

    def to_domain(self) -> CapabilitySpec:
        return CapabilitySpec(
            key=self.key,
            writable=self.writable,
            value_type=self.value_type,
            minimum=self.minimum,
            maximum=self.maximum,
            step=self.step,
            options=tuple(self.options),
        )


class RoomInput(BaseModel):
    room_id: str = Field(min_length=1)
    name: str = ""


class DeviceInput(BaseModel):
    device_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    device_type: str = Field(min_length=1)
    display_type: str = ""
    room_id: str = Field(min_length=1)
    room_name: str = ""
    online: bool = True
    capabilities: list[CapabilityInput] = Field(default_factory=list)
    state: dict[str, CapabilityValue] = Field(default_factory=dict)
    manual_overrides: list[dict[str, Any]] = Field(default_factory=list)

    def to_domain(self, room_names: dict[str, str] | None = None) -> DeviceDescriptor:
        rooms = room_names or {}
        return DeviceDescriptor(
            device_id=self.device_id,
            name=self.name,
            device_type=self.device_type,
            room_id=self.room_id,
            room_name=self.room_name or rooms.get(self.room_id, self.room_id),
            online=self.online,
            capabilities=tuple(item.to_domain() for item in self.capabilities),
            state=dict(self.state),
        )


class ConversationContextInput(BaseModel):
    device_id: str | None = None
    capability_key: str | None = None
    value: CapabilityValue | None = None


class NLParseRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    session_id: str = Field(min_length=1, max_length=128)
    user: UserContextInput
    devices: list[DeviceInput] = Field(default_factory=list)
    rooms: list[RoomInput] = Field(default_factory=list)
    context: ConversationContextInput | None = None
    now: datetime | None = None


class AgentContextInput(BaseModel):
    rooms: list[RoomInput] = Field(default_factory=list)
    devices: list[DeviceInput] = Field(default_factory=list)
    config: dict[str, Any] = Field(default_factory=dict)
    furniture: list[dict[str, Any]] = Field(default_factory=list)
    environment: list[dict[str, Any]] = Field(default_factory=list)
    scenes: list[dict[str, Any]] = Field(default_factory=list)
    automations: list[dict[str, Any]] = Field(default_factory=list)
    suggestions: list[dict[str, Any]] = Field(default_factory=list)
    activity: list[dict[str, Any]] = Field(default_factory=list)
    operation_logs: list[dict[str, Any]] = Field(default_factory=list)
    history: dict[str, dict[str, Any]] = Field(default_factory=dict)
    dashboard: dict[str, Any] = Field(default_factory=dict)


class AgentRunRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    session_id: str = Field(min_length=1, max_length=128)
    user: UserContextInput
    home: AgentContextInput = Field(default_factory=AgentContextInput)
    now: datetime | None = None


class ClimateReadingInput(BaseModel):
    season: str
    indoor_temperature: float | None = None
    outdoor_temperature: float | None = None
    indoor_humidity: float | None = None
    outdoor_humidity: float | None = None
    preference_offset: float = 0.0
    temperature_online: bool = True
    outdoor_temperature_online: bool = True
    indoor_humidity_online: bool = True
    outdoor_humidity_online: bool = True

    def to_domain(self) -> ClimateReading:
        return ClimateReading(
            season=Season(self.season.strip().lower()),
            indoor_temperature=self.indoor_temperature,
            outdoor_temperature=self.outdoor_temperature,
            indoor_humidity=self.indoor_humidity,
            outdoor_humidity=self.outdoor_humidity,
            preference_offset=self.preference_offset,
            temperature_online=self.temperature_online,
            outdoor_temperature_online=self.outdoor_temperature_online,
            indoor_humidity_online=self.indoor_humidity_online,
            outdoor_humidity_online=self.outdoor_humidity_online,
        )


class ClimateRuntimeStateInput(BaseModel):
    is_running: bool = False
    mode: str = "off"
    target_temperature: float | None = None
    last_started_at: datetime | None = None
    last_stopped_at: datetime | None = None
    last_target_updated_at: datetime | None = None
    last_mode_changed_at: datetime | None = None

    def to_domain(self) -> ClimateRuntimeState:
        return ClimateRuntimeState(
            is_running=self.is_running,
            mode=ClimateMode(self.mode.strip().lower()),
            target_temperature=self.target_temperature,
            last_started_at=self.last_started_at,
            last_stopped_at=self.last_stopped_at,
            last_target_updated_at=self.last_target_updated_at,
            last_mode_changed_at=self.last_mode_changed_at,
        )


class TemperatureConfigPatch(BaseModel):
    summer_base: float | None = None
    summer_min: float | None = None
    summer_max: float | None = None
    winter_base: float | None = None
    winter_min: float | None = None
    winter_max: float | None = None
    target_step: float | None = None
    hysteresis_width: float | None = None
    summer_humidity_high: float | None = None
    summer_humidity_very_high: float | None = None
    dehumidify_stop_humidity: float | None = None
    summer_humidity_low: float | None = None
    winter_humidity_low: float | None = None
    outdoor_hot: float | None = None
    outdoor_cold: float | None = None
    transition_outdoor_min: float | None = None
    transition_outdoor_max: float | None = None
    transition_indoor_min: float | None = None
    transition_indoor_max: float | None = None
    transition_outdoor_humidity_max: float | None = None
    min_on_seconds: int | None = None
    min_off_seconds: int | None = None
    min_target_update_seconds: int | None = None
    min_mode_switch_seconds: int | None = None

    def to_domain(self) -> TemperatureConfig:
        base = TemperatureConfig()
        values = {key: value for key, value in self.model_dump().items() if value is not None}
        return replace(base, **values)


class TemperatureEvaluateRequest(BaseModel):
    reading: ClimateReadingInput
    state: ClimateRuntimeStateInput = Field(default_factory=ClimateRuntimeStateInput)
    now: datetime | None = None
    config: TemperatureConfigPatch | None = None


class EnvironmentConfigPatch(BaseModel):
    low_light_lux: float | None = None
    high_humidity_percent: float | None = None
    unoccupied_timeout_seconds: int | None = None
    occupied_light_brightness: int | None = None

    def to_domain(self) -> EnvironmentConfig:
        base = EnvironmentConfig()
        values = {key: value for key, value in self.model_dump().items() if value is not None}
        return replace(base, **values)


class EnvironmentBindingsInput(BaseModel):
    light_id: str | None = None
    dehumidifier_id: str | None = None
    climate_id: str | None = None
    related_device_ids: list[str] = Field(default_factory=list)


class EnvironmentSnapshotInput(BaseModel):
    room_id: str
    captured_at: datetime
    occupied: bool | None = None
    unoccupied_since: datetime | None = None
    illuminance_lux: float | None = None
    humidity_percent: float | None = None
    climate_reading: ClimateReadingInput | None = None
    presence_online: bool = True
    illuminance_online: bool = True
    humidity_online: bool = True
    active_scene: str | None = None


class EnvironmentEvaluateRequest(BaseModel):
    snapshot: EnvironmentSnapshotInput
    bindings: EnvironmentBindingsInput = Field(default_factory=EnvironmentBindingsInput)
    climate_state: ClimateRuntimeStateInput | None = None
    temperature_config: TemperatureConfigPatch | None = None
    environment_config: EnvironmentConfigPatch | None = None


class SceneBindingsInput(BaseModel):
    entry_light_id: str | None = None
    living_light_id: str | None = None
    bedroom_light_id: str | None = None
    curtain_id: str | None = None
    climate_id: str | None = None
    front_lock_id: str | None = None
    related_device_ids: list[str] = Field(default_factory=list)


class ClimateDecisionInput(BaseModel):
    action: str = "keep"
    mode: str = "off"
    target_temperature: float | None = None
    hysteresis_lower: float | None = None
    hysteresis_upper: float | None = None
    explanation: str = ""
    automation_paused: bool = False

    def to_domain(self) -> TemperatureDecision:
        return TemperatureDecision(
            action=ClimateAction(self.action),
            mode=ClimateMode(self.mode),
            target_temperature=self.target_temperature,
            hysteresis_lower=self.hysteresis_lower,
            hysteresis_upper=self.hysteresis_upper,
            explanation=self.explanation,
            automation_paused=self.automation_paused,
        )


class ScenePlanRequest(BaseModel):
    scene_id: str
    bindings: SceneBindingsInput = Field(default_factory=SceneBindingsInput)
    climate_decision: ClimateDecisionInput | None = None
    daylight: bool = False
    now: datetime | None = None


class IntentInput(BaseModel):
    device_id: str
    capability: str
    value: CapabilityValue
    priority: int = Field(ge=0, le=4)
    source: str = "manual"
    reason: str = ""
    delay_seconds: float = Field(default=0.0, ge=0)


class ManualOverrideInput(BaseModel):
    device_id: str
    capability: str = "*"
    user_id: str = "system"
    started_at: datetime
    expires_at: datetime
    reason: str = "用户手动操作"


class ArbitrateRequest(BaseModel):
    intents: list[IntentInput] = Field(default_factory=list)
    overrides: list[ManualOverrideInput] = Field(default_factory=list)
    now: datetime | None = None


class OverrideBeginRequest(BaseModel):
    device_id: str
    user_id: str
    capability: str | None = None
    duration_seconds: int | None = Field(default=None, gt=0)
    reason: str = "用户手动操作"
    now: datetime | None = None


class OperationRecordInput(BaseModel):
    user_id: str
    device_id: str
    capability: str
    value: CapabilityValue
    occurred_at: datetime
    source: str = "manual"


class HabitConfigPatch(BaseModel):
    coverage_threshold: float | None = Field(default=None, gt=0, le=1)
    time_window_minutes: int | None = Field(default=None, ge=1)
    minimum_observation_days: int | None = Field(default=None, ge=1)
    rejection_cooldown_days: int | None = Field(default=None, ge=0)

    def to_domain(self) -> HabitConfig:
        base = HabitConfig()
        values = {key: value for key, value in self.model_dump().items() if value is not None}
        return replace(base, **values)


class HabitAnalyzeRequest(BaseModel):
    user_id: str
    records: list[OperationRecordInput] = Field(default_factory=list)
    observation_dates: list[date] = Field(default_factory=list)
    now: datetime | None = None
    config: HabitConfigPatch | None = None


def serialize_intent(intent: Any) -> dict[str, Any]:
    return intent.to_dict()


def serialize_decision(decision: TemperatureDecision | None) -> dict[str, Any] | None:
    if decision is None:
        return None
    return {
        "action": decision.action.value,
        "desiredPower": decision.desired_power,
        "mode": decision.mode.value,
        "targetTemperature": decision.target_temperature,
        "hysteresisLower": decision.hysteresis_lower,
        "hysteresisUpper": decision.hysteresis_upper,
        "explanation": decision.explanation,
        "automationPaused": decision.automation_paused,
    }
