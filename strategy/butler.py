"""E4 智能管家门面：对话、偏好和习惯建议。"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Iterable

from .config import StrategyConfig
from .dialogue import DialogueManager, DialogueResult
from .habit import (
    AutomationRuleProposal,
    HabitAnalyzer,
    HabitSuggestion,
    OperationRecord,
    SuggestionRegistry,
)
from .models import DeviceDescriptor, UserContext
from .llm import ChatCommandParser


class PreferenceStore:
    def __init__(self) -> None:
        self._values: dict[str, dict[str, Any]] = {}

    def set(self, user_id: str, key: str, value: Any) -> None:
        self._values.setdefault(user_id, {})[key] = value

    def get(self, user_id: str, key: str, default: Any = None) -> Any:
        return self._values.get(user_id, {}).get(key, default)

    def all_for_user(self, user_id: str) -> dict[str, Any]:
        return dict(self._values.get(user_id, {}))


class SmartButler:
    def __init__(self, config: StrategyConfig | None = None) -> None:
        self.config = config or StrategyConfig()
        self.dialogue = DialogueManager(ChatCommandParser.from_env())
        self.habits = HabitAnalyzer(self.config.habit)
        self.suggestions = SuggestionRegistry(self.config.habit)
        self.preferences = PreferenceStore()

    def understand(
        self,
        text: str,
        *,
        session_id: str,
        user: UserContext,
        devices: Iterable[DeviceDescriptor],
        now: datetime,
    ) -> DialogueResult:
        return self.dialogue.parse(
            text,
            session_id=session_id,
            user=user,
            devices=devices,
            now=now,
        )

    def generate_suggestions(
        self,
        *,
        user_id: str,
        records: Iterable[OperationRecord],
        observation_dates: Iterable[date],
        now: datetime,
    ) -> tuple[HabitSuggestion, ...]:
        candidates = self.habits.analyze(
            user_id=user_id,
            records=records,
            observation_dates=observation_dates,
            now=now,
        )
        return self.suggestions.publish(candidates, now=now)

    def act_on_suggestion(
        self,
        *,
        user_id: str,
        suggestion_id: str,
        action: str,
        now: datetime,
    ) -> tuple[HabitSuggestion, AutomationRuleProposal | None]:
        """接受时返回默认未启用的规则草案；控制层复核并持久化后再启用。"""

        suggestion = self.suggestions.act(
            user_id=user_id,
            suggestion_id=suggestion_id,
            action=action,
            now=now,
        )
        proposal = (
            AutomationRuleProposal.from_suggestion(suggestion)
            if suggestion.status == "accepted"
            else None
        )
        return suggestion, proposal
