"""P0-P4 控制意图冲突仲裁。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Iterable

from .manual_override import ManualOverrideManager
from .models import DeviceIntent, IntentPriority


@dataclass(frozen=True, slots=True)
class RejectedIntent:
    intent: DeviceIntent
    reason: str


@dataclass(frozen=True, slots=True)
class ArbitrationResult:
    approved: tuple[DeviceIntent, ...]
    rejected: tuple[RejectedIntent, ...]


class IntentArbiter:
    def __init__(self, overrides: ManualOverrideManager | None = None) -> None:
        self.overrides = overrides or ManualOverrideManager()

    def arbitrate(
        self, intents: Iterable[DeviceIntent], *, now: datetime
    ) -> ArbitrationResult:
        rejected: list[RejectedIntent] = []
        candidates: dict[tuple[str, str], list[tuple[int, DeviceIntent]]] = {}

        for order, intent in enumerate(intents):
            override = self.overrides.active_override(
                intent.device_id, intent.capability, now=now
            )
            if override and intent.priority > IntentPriority.P1_MANUAL:
                rejected.append(
                    RejectedIntent(
                        intent,
                        f"能力处于手动接管期，自动意图让位至 {override.expires_at.isoformat()}",
                    )
                )
                continue
            candidates.setdefault((intent.device_id, intent.capability), []).append(
                (order, intent)
            )

        approved: list[DeviceIntent] = []
        for group in candidates.values():
            # 同级冲突采用“后产生者胜出”；不同级始终由更高优先级胜出。
            winner_order, winner = min(
                group, key=lambda item: (int(item[1].priority), -item[0])
            )
            approved.append(winner)
            for order, intent in group:
                if order == winner_order:
                    continue
                rejected.append(
                    RejectedIntent(
                        intent,
                        f"被优先级更高或同级更新的 {winner.source.value} 意图覆盖",
                    )
                )

        approved.sort(key=lambda item: (item.delay_seconds, int(item.priority), item.device_id, item.capability))
        return ArbitrationResult(tuple(approved), tuple(rejected))
