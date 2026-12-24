"""设备级与能力级手动接管。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from .config import OverrideConfig


DEVICE_WIDE_CAPABILITY = "*"


@dataclass(frozen=True, slots=True)
class ManualOverride:
    device_id: str
    capability: str
    user_id: str
    started_at: datetime
    expires_at: datetime
    reason: str = "用户手动操作"

    def is_active(self, now: datetime) -> bool:
        return now < self.expires_at


class ManualOverrideManager:
    """内存实现；后端接入时可由持久化实现替换并保持相同方法契约。"""

    def __init__(self, config: OverrideConfig | None = None) -> None:
        self.config = config or OverrideConfig()
        self._records: dict[tuple[str, str], ManualOverride] = {}

    def acquire(
        self,
        device_id: str,
        *,
        user_id: str,
        now: datetime,
        capability: str | None = None,
        duration_seconds: int | None = None,
        reason: str = "用户手动操作",
    ) -> ManualOverride:
        duration = (
            self.config.default_duration_seconds
            if duration_seconds is None
            else duration_seconds
        )
        if duration <= 0:
            raise ValueError("手动接管时长必须大于 0")
        record = ManualOverride(
            device_id=device_id,
            capability=capability or DEVICE_WIDE_CAPABILITY,
            user_id=user_id,
            started_at=now,
            expires_at=now + timedelta(seconds=duration),
            reason=reason,
        )
        self._records[(record.device_id, record.capability)] = record
        return record

    def active_override(
        self, device_id: str, capability: str, *, now: datetime
    ) -> ManualOverride | None:
        self.prune(now=now)
        return self._records.get((device_id, capability)) or self._records.get(
            (device_id, DEVICE_WIDE_CAPABILITY)
        )

    def release(self, device_id: str, capability: str | None = None) -> bool:
        key = (device_id, capability or DEVICE_WIDE_CAPABILITY)
        return self._records.pop(key, None) is not None

    def prune(self, *, now: datetime) -> int:
        expired = [key for key, record in self._records.items() if not record.is_active(now)]
        for key in expired:
            del self._records[key]
        return len(expired)

    def snapshot(self, *, now: datetime) -> tuple[ManualOverride, ...]:
        self.prune(now=now)
        return tuple(sorted(self._records.values(), key=lambda item: item.expires_at))
