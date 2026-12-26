"""策略层跨模块共享的数据结构。"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum, IntEnum
from typing import Any, TypeAlias


CapabilityValue: TypeAlias = bool | int | float | str


class IntentPriority(IntEnum):
    """数值越小，优先级越高。"""

    P0_SAFETY = 0
    P1_MANUAL = 1
    P2_SCENE = 2
    P3_ENVIRONMENT = 3
    P4_HABIT_ENERGY = 4


class IntentSource(str, Enum):
    SAFETY = "safety"
    MANUAL = "manual"
    SCENE = "scene"
    ENVIRONMENT = "environment"
    HABIT = "habit"


@dataclass(frozen=True, slots=True)
class DeviceIntent:
    """策略层交给控制层的标准设备控制意图。"""

    device_id: str
    capability: str
    value: CapabilityValue
    priority: IntentPriority
    source: IntentSource
    reason: str
    delay_seconds: float = 0.0
    created_at: datetime | None = None
    metadata: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not self.device_id.strip():
            raise ValueError("device_id 不能为空")
        if not self.capability.strip():
            raise ValueError("capability 不能为空")
        if self.delay_seconds < 0:
            raise ValueError("delay_seconds 不能为负数")

    def to_dict(self) -> dict[str, Any]:
        """输出方便 FastAPI/Pydantic 接入的 camelCase 字典。"""

        return {
            "deviceId": self.device_id,
            "capabilityKey": self.capability,
            "value": self.value,
            "priority": int(self.priority),
            "source": self.source.value,
            "reason": self.reason,
            "delaySeconds": self.delay_seconds,
            "createdAt": self.created_at.isoformat() if self.created_at else None,
            "metadata": dict(self.metadata),
        }


@dataclass(frozen=True, slots=True)
class CapabilitySpec:
    key: str
    writable: bool = True
    value_type: str = "boolean"
    minimum: float | None = None
    maximum: float | None = None
    step: float = 1.0
    options: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class DeviceDescriptor:
    device_id: str
    name: str
    device_type: str
    room_id: str
    room_name: str
    online: bool
    capabilities: tuple[CapabilitySpec, ...]
    state: dict[str, CapabilityValue] = field(default_factory=dict)

    def capability(self, key: str) -> CapabilitySpec | None:
        return next((item for item in self.capabilities if item.key == key), None)


@dataclass(frozen=True, slots=True)
class UserContext:
    user_id: str
    role: str = "member"
    allowed_room_ids: frozenset[str] = frozenset()

    def can_access_room(self, room_id: str) -> bool:
        return self.role == "admin" or not self.allowed_room_ids or room_id in self.allowed_room_ids
