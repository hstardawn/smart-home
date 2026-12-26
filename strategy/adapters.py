"""策略层与现有 React/FastAPI JSON 契约之间的轻量适配器。

适配器只转换数据，不发送 HTTP、签发确认令牌或宣称设备已经执行成功。
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Mapping

from .dialogue import DialogueResult
from .habit import AutomationRuleProposal, HabitSuggestion
from .manual_override import ManualOverride
from .models import CapabilitySpec, DeviceDescriptor, DeviceIntent
from .scene import ScenePlan


def device_descriptor_from_dto(
    payload: Mapping[str, Any],
    *,
    room_names: Mapping[str, str] | None = None,
) -> DeviceDescriptor:
    """把前端 DeviceDTO/FastAPI 等价载荷转换为策略设备描述。"""

    room_id = str(payload["roomId"])
    capabilities = tuple(
        _capability_from_dto(item) for item in payload.get("capabilities", ())
    )
    return DeviceDescriptor(
        device_id=str(payload["deviceId"]),
        name=str(payload["name"]),
        device_type=str(payload["deviceType"]),
        room_id=room_id,
        room_name=(room_names or {}).get(room_id, room_id),
        online=bool(payload["online"]),
        capabilities=capabilities,
        state=dict(payload.get("state", {})),
    )


def _capability_from_dto(payload: Mapping[str, Any]) -> CapabilitySpec:
    capability_type = str(payload["type"])
    options = tuple(
        str(item["value"])
        for item in payload.get("options", ())
        if isinstance(item, Mapping) and "value" in item
    )
    return CapabilitySpec(
        key=str(payload["key"]),
        writable=bool(payload.get("writable", capability_type != "readonly")),
        value_type=capability_type,
        minimum=_optional_float(payload.get("min")),
        maximum=_optional_float(payload.get("max")),
        step=float(payload.get("step", 1.0)),
        options=options,
    )


def _optional_float(value: Any) -> float | None:
    return None if value is None else float(value)


def intent_to_command_request(intent: DeviceIntent, *, request_id: str) -> dict[str, Any]:
    """生成前端 DeviceCommandRequest/控制层 CommandRequest 的共同字段。"""

    if not request_id.strip():
        raise ValueError("request_id 不能为空")
    return {
        "requestId": request_id,
        "deviceId": intent.device_id,
        "capabilityKey": intent.capability,
        "value": intent.value,
    }


def manual_override_to_dto(
    override: ManualOverride, *, now: datetime
) -> dict[str, Any]:
    return {
        "capabilityKey": override.capability,
        "active": override.is_active(now),
        "expiresAt": override.expires_at.isoformat(),
        "reason": override.reason,
    }


def dialogue_result_to_response(
    result: DialogueResult,
    *,
    request_id: str,
    executed: bool | None = None,
    execution_error: str | None = None,
    confirmation: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """转换为前端 NlCommandResponse。

    `intent_ready` 只是策略解析成功，必须由控制层提供真实执行结果后才能映射为
    `executed`，从而避免向前端返回虚假的执行成功。
    """

    if result.status == "intent_ready":
        if execution_error:
            status = "rejected"
            explanation = execution_error
        elif executed is True:
            status = "executed"
            explanation = result.explanation
        else:
            raise ValueError("intent_ready 必须等待控制层执行结果后再返回前端")
    else:
        status = result.status
        explanation = result.explanation

    response: dict[str, Any] = {
        "requestId": request_id,
        "status": status,
        "summary": result.summary,
        "explanation": explanation,
    }
    if result.ambiguity_options:
        response["ambiguityOptions"] = [
            {
                "optionId": option.option_id,
                "label": option.label,
                "description": option.description,
                "commandText": option.command_text,
            }
            for option in result.ambiguity_options
        ]
    if result.confirmation_required:
        if confirmation is None:
            raise ValueError("高风险请求需要控制层提供确认令牌载荷")
        response["confirmation"] = dict(confirmation)
    return response


def suggestion_to_card(suggestion: HabitSuggestion) -> dict[str, Any]:
    hour, minute = divmod(suggestion.representative_minute, 60)
    action_text = f"设置 {suggestion.device_id} 的 {suggestion.capability} 为 {suggestion.value}"
    return {
        "id": suggestion.suggestion_id,
        "title": f"建议在 {hour:02d}:{minute:02d} 自动执行设备操作",
        "description": action_text,
        "rationale": suggestion.explanation,
        "confidence": suggestion.coverage_rate,
        "status": "dismissed" if suggestion.status == "rejected" else suggestion.status,
        "createdAt": (
            suggestion.created_at.isoformat()
            if suggestion.created_at is not None
            else ""
        ),
    }


def automation_rule_to_dto(proposal: AutomationRuleProposal) -> dict[str, Any]:
    hour, minute = divmod(proposal.trigger_minute, 60)
    return {
        "ruleId": proposal.rule_id,
        "userId": proposal.user_id,
        "sourceSuggestionId": proposal.source_suggestion_id,
        "trigger": {"type": proposal.trigger_type, "time": f"{hour:02d}:{minute:02d}"},
        "actions": [
            {
                "deviceId": proposal.device_id,
                "capabilityKey": proposal.capability,
                "value": proposal.value,
            }
        ],
        "explanation": proposal.explanation,
        "enabled": proposal.enabled,
    }


def scene_plan_to_response(plan: ScenePlan, *, accepted: bool) -> dict[str, Any]:
    """匹配当前前端 activateScene 的最小响应结构。"""

    return {"sceneId": plan.scene_id, "accepted": accepted}
