"""E4 基于跨日期覆盖率的习惯分析与建议生命周期。"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from statistics import median
from typing import Iterable

from .config import HabitConfig
from .models import CapabilityValue


@dataclass(frozen=True, slots=True)
class OperationRecord:
    user_id: str
    device_id: str
    capability: str
    value: CapabilityValue
    occurred_at: datetime
    source: str = "manual"


@dataclass(frozen=True, slots=True)
class HabitSuggestion:
    suggestion_id: str
    fingerprint: str
    user_id: str
    device_id: str
    capability: str
    value: CapabilityValue
    representative_minute: int
    covered_days: int
    observation_days: int
    coverage_rate: float
    explanation: str
    status: str = "pending"
    created_at: datetime | None = None
    rejected_until: datetime | None = None


@dataclass(frozen=True, slots=True)
class AutomationRuleProposal:
    """用户接受建议后交给控制层持久化的规则草案。"""

    rule_id: str
    user_id: str
    source_suggestion_id: str
    trigger_type: str
    trigger_minute: int
    device_id: str
    capability: str
    value: CapabilityValue
    explanation: str
    enabled: bool = False

    @classmethod
    def from_suggestion(cls, suggestion: HabitSuggestion) -> "AutomationRuleProposal":
        if suggestion.status != "accepted":
            raise ValueError("只有已接受的建议才能生成自动化规则草案")
        return cls(
            rule_id=f"rule-{suggestion.fingerprint[:12]}",
            user_id=suggestion.user_id,
            source_suggestion_id=suggestion.suggestion_id,
            trigger_type="daily_time",
            trigger_minute=suggestion.representative_minute,
            device_id=suggestion.device_id,
            capability=suggestion.capability,
            value=suggestion.value,
            explanation=f"由已接受的习惯建议生成：{suggestion.explanation}",
        )


@dataclass(slots=True)
class _TimeCluster:
    values: list[int]
    days: set[date]

    @property
    def center(self) -> float:
        return float(median(self.values))


class HabitAnalyzer:
    def __init__(self, config: HabitConfig | None = None) -> None:
        self.config = config or HabitConfig()

    def analyze(
        self,
        *,
        user_id: str,
        records: Iterable[OperationRecord],
        observation_dates: Iterable[date],
        now: datetime,
    ) -> tuple[HabitSuggestion, ...]:
        valid_dates = set(observation_dates)
        if len(valid_dates) < self.config.minimum_observation_days:
            return ()
        grouped: dict[tuple[str, str, str], list[OperationRecord]] = {}
        for record in records:
            if (
                record.user_id != user_id
                or record.source != "manual"
                or record.occurred_at.date() not in valid_dates
            ):
                continue
            key = (record.device_id, record.capability, repr(record.value))
            grouped.setdefault(key, []).append(record)

        suggestions: list[HabitSuggestion] = []
        for (device_id, capability, _), group in grouped.items():
            clusters = self._cluster_by_time(group)
            for cluster in clusters:
                coverage = len(cluster.days) / len(valid_dates)
                if coverage < self.config.coverage_threshold:
                    continue
                representative = int(round(cluster.center)) % (24 * 60)
                value = group[0].value
                fingerprint = self._fingerprint(
                    user_id, device_id, capability, value, representative
                )
                hour, minute = divmod(representative, 60)
                suggestions.append(
                    HabitSuggestion(
                        suggestion_id=f"habit-{fingerprint[:12]}",
                        fingerprint=fingerprint,
                        user_id=user_id,
                        device_id=device_id,
                        capability=capability,
                        value=value,
                        representative_minute=representative,
                        covered_days=len(cluster.days),
                        observation_days=len(valid_dates),
                        coverage_rate=coverage,
                        explanation=(
                            f"过去 {len(valid_dates)} 个有效观察日中，有 {len(cluster.days)} 天"
                            f"在 {hour:02d}:{minute:02d} 前后执行相同操作，跨日期覆盖率为 "
                            f"{coverage:.0%}，达到建议阈值 {self.config.coverage_threshold:.0%}。"
                        ),
                        created_at=now,
                    )
                )
        return tuple(sorted(suggestions, key=lambda item: (-item.coverage_rate, item.fingerprint)))

    def _cluster_by_time(self, records: list[OperationRecord]) -> list[_TimeCluster]:
        clusters: list[_TimeCluster] = []
        for record in sorted(records, key=lambda item: (item.occurred_at.hour, item.occurred_at.minute)):
            minute = record.occurred_at.hour * 60 + record.occurred_at.minute
            target = next(
                (
                    cluster
                    for cluster in clusters
                    if abs(cluster.center - minute) <= self.config.time_window_minutes
                ),
                None,
            )
            if target is None:
                target = _TimeCluster([], set())
                clusters.append(target)
            # 同一天重复操作只贡献一次覆盖；时间中心也只保留第一次，防止刷次数偏移。
            record_date = record.occurred_at.date()
            if record_date not in target.days:
                target.values.append(minute)
                target.days.add(record_date)
        return clusters

    def _fingerprint(
        self,
        user_id: str,
        device_id: str,
        capability: str,
        value: CapabilityValue,
        representative_minute: int,
    ) -> str:
        bucket = representative_minute // max(1, self.config.time_window_minutes)
        raw = f"{user_id}|{device_id}|{capability}|{value!r}|{bucket}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()


class SuggestionRegistry:
    """建议去重/接受/拒绝冷却的内存实现。"""

    def __init__(self, config: HabitConfig | None = None) -> None:
        self.config = config or HabitConfig()
        self._items: dict[tuple[str, str], HabitSuggestion] = {}

    def publish(
        self, suggestions: Iterable[HabitSuggestion], *, now: datetime
    ) -> tuple[HabitSuggestion, ...]:
        published: list[HabitSuggestion] = []
        for suggestion in suggestions:
            key = (suggestion.user_id, suggestion.fingerprint)
            existing = self._items.get(key)
            if existing and existing.status in {"pending", "accepted"}:
                continue
            if (
                existing
                and existing.status == "rejected"
                and existing.rejected_until
                and now < existing.rejected_until
            ):
                continue
            item = replace(
                suggestion,
                status="pending",
                created_at=now,
                rejected_until=None,
            )
            self._items[key] = item
            published.append(item)
        return tuple(published)

    def act(
        self,
        *,
        user_id: str,
        suggestion_id: str,
        action: str,
        now: datetime,
    ) -> HabitSuggestion:
        key, item = next(
            (
                (key, value)
                for key, value in self._items.items()
                if key[0] == user_id and value.suggestion_id == suggestion_id
            ),
            (None, None),
        )
        if key is None or item is None:
            raise KeyError("建议不存在或不属于当前用户")
        normalized_action = "reject" if action == "dismiss" else action
        if normalized_action not in {"accept", "reject"}:
            raise ValueError("action 必须是 accept、reject 或 dismiss")
        updated = replace(
            item,
            status="accepted" if normalized_action == "accept" else "rejected",
            rejected_until=(
                None
                if normalized_action == "accept"
                else now + timedelta(days=self.config.rejection_cooldown_days)
            ),
        )
        self._items[key] = updated
        return updated

    def list_for_user(self, user_id: str) -> tuple[HabitSuggestion, ...]:
        return tuple(item for (owner, _), item in self._items.items() if owner == user_id)
