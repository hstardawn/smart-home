"""E4 所需的轻量多轮自然语言理解与安全校验。"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Iterable

from .llm import ChatCommandParser, MODEL_CAPABILITIES
from .models import (
    CapabilitySpec,
    CapabilityValue,
    DeviceDescriptor,
    DeviceIntent,
    IntentPriority,
    IntentSource,
    UserContext,
)


@dataclass(slots=True)
class ConversationContext:
    user_id: str
    session_id: str
    last_device_id: str | None = None
    last_capability: str | None = None
    last_value: bool | int | float | str | None = None


@dataclass(frozen=True, slots=True)
class AmbiguityChoice:
    option_id: str
    label: str
    description: str
    command_text: str


@dataclass(frozen=True, slots=True)
class DialogueResult:
    status: str
    summary: str
    explanation: str
    intents: tuple[DeviceIntent, ...] = ()
    ambiguity_options: tuple[AmbiguityChoice, ...] = ()
    confirmation_required: bool = False
    target_device_id: str | None = None
    target_capability: str | None = None
    target_value: CapabilityValue | None = None

    @property
    def ambiguity_device_ids(self) -> tuple[str, ...]:
        """保留便于测试和控制层查询的设备 ID 视图。"""

        return tuple(
            option.option_id.removeprefix("device-")
            for option in self.ambiguity_options
        )


class DialogueManager:
    """规则式解析器；上下文按 (user_id, session_id) 严格隔离。"""

    def __init__(self, model_parser: ChatCommandParser | None = None) -> None:
        self._model_parser = model_parser
        self._contexts: dict[tuple[str, str], ConversationContext] = {}

    def seed_context(
        self,
        *,
        session_id: str,
        user_id: str,
        device_id: str | None = None,
        capability: str | None = None,
        value: CapabilityValue | None = None,
    ) -> None:
        """用权威控制层保存的会话状态覆盖进程内上下文。"""
        self._contexts[(user_id, session_id)] = ConversationContext(
            user_id,
            session_id,
            last_device_id=device_id,
            last_capability=capability,
            last_value=value,
        )

    def parse(
        self,
        text: str,
        *,
        session_id: str,
        user: UserContext,
        devices: Iterable[DeviceDescriptor],
        now: datetime,
    ) -> DialogueResult:
        command = text.strip()
        if not command:
            return DialogueResult("rejected", "指令为空", "请输入需要控制的设备和操作。")
        device_list = tuple(devices)
        context = self._contexts.setdefault(
            (user.user_id, session_id), ConversationContext(user.user_id, session_id)
        )
        matches = self._match_devices(command, device_list)
        relative = bool(re.search(r"(再|一点|调低|降低|调高|提高)", command))
        if not matches and relative and context.last_device_id:
            matches = tuple(
                item for item in device_list if item.device_id == context.last_device_id
            )
        if not matches:
            proposal = self._parse_with_model(command, device_list, context, user, now)
            if proposal is not None:
                return proposal
            return DialogueResult(
                "rejected", "未找到目标设备", "请补充房间和设备名称，例如“打开客厅空调”。"
            )
        if len(matches) > 1:
            supported = []
            for item in matches:
                parsed = self._parse_capability_value(command, item, context)
                if parsed is None:
                    continue
                spec = item.capability(parsed[0])
                if spec is not None and spec.writable and spec.value_type != "readonly":
                    supported.append(item)
            if supported:
                matches = tuple(supported)
            return DialogueResult(
                "ambiguous",
                "存在多个可能的目标设备",
                "请指定具体房间或设备名称。",
                ambiguity_options=tuple(
                    AmbiguityChoice(
                        option_id=f"device-{item.device_id}",
                        label=item.name,
                        description=f"{item.room_name} · {item.device_type}",
                        command_text=self._disambiguated_command(command, item),
                    )
                    for item in matches
                ),
            )

        device = matches[0]
        permission_error = self._permission_error(user, device, command)
        if permission_error:
            return DialogueResult("rejected", "权限校验未通过", permission_error)
        if not device.online:
            return DialogueResult("rejected", "设备离线", f"{device.name} 当前离线，不能生成控制指令。")

        parsed = self._parse_capability_value(command, device, context)
        if parsed is None:
            proposal = self._parse_with_model(command, (device,), context, user, now)
            if proposal is not None:
                return proposal
            return DialogueResult(
                "rejected", "无法理解操作", "已识别设备，但未识别可执行的能力和值。"
            )
        return self._build_result(command, device, *parsed, context, user, now)

    def _parse_with_model(
        self,
        command: str,
        devices: tuple[DeviceDescriptor, ...],
        context: ConversationContext,
        user: UserContext,
        now: datetime,
    ) -> DialogueResult | None:
        if self._model_parser is None or len(command) > 500:
            return None
        candidates = []
        allowed_devices = []
        for device in devices:
            if not device.online or self._permission_error(user, device, command):
                continue
            allowed = MODEL_CAPABILITIES.get(device.device_type, set())
            capabilities = {
                spec.key: spec.value_type
                for spec in device.capabilities
                if spec.writable and spec.key in allowed
            }
            if not capabilities:
                continue
            candidates.append({
                "device": len(allowed_devices),
                "name": device.name,
                "room": device.room_name,
                "capabilities": capabilities,
            })
            allowed_devices.append(device)
        if not candidates:
            return None
        proposal = self._model_parser.parse(command, candidates)
        if proposal is None:
            return None
        index, capability, value = proposal
        if not 0 <= index < len(candidates) or capability not in candidates[index]["capabilities"]:
            return None
        return self._build_result(command, allowed_devices[index], capability, value, context, user, now)

    def _build_result(
        self, command: str, device: DeviceDescriptor, capability: str,
        value: CapabilityValue, context: ConversationContext,
        user: UserContext, now: datetime,
    ) -> DialogueResult:
        spec = device.capability(capability)
        validation_error = self._validate_value(spec, value)
        if validation_error:
            return DialogueResult("rejected", "设备能力校验未通过", validation_error)

        if capability == "locked" and value is False:
            return DialogueResult(
                "confirmation_required",
                f"请求解锁{device.name}",
                "解锁属于高风险操作，须由后端绑定用户与指令摘要签发短时确认令牌。",
                confirmation_required=True,
                target_device_id=device.device_id,
                target_capability=capability,
                target_value=value,
            )

        intent = DeviceIntent(
            device_id=device.device_id,
            capability=capability,
            value=value,
            priority=IntentPriority.P1_MANUAL,
            source=IntentSource.MANUAL,
            reason=f"用户自然语言指令：{command}",
            created_at=now,
            metadata={"userId": user.user_id, "sessionId": context.session_id},
        )
        context.last_device_id = device.device_id
        context.last_capability = capability
        context.last_value = value
        return DialogueResult(
            "intent_ready",
            f"已理解：设置{device.name}的{capability}为{value}",
            "指令已通过房间权限、在线状态、可写能力和值域校验，等待控制层执行。",
            intents=(intent,),
        )

    @staticmethod
    def _disambiguated_command(text: str, device: DeviceDescriptor) -> str:
        """把模糊设备词替换为具体设备名称，供前端候选按钮再次提交。"""

        aliases = ("空调", "灯", "照明", "窗帘", "纱帘", "门锁", "锁", "除湿机")
        for alias in aliases:
            if alias in text:
                return text.replace(alias, device.name, 1)
        return f"{text}（{device.name}）"

    @staticmethod
    def _match_devices(
        text: str, devices: tuple[DeviceDescriptor, ...]
    ) -> tuple[DeviceDescriptor, ...]:
        exact_name = tuple(item for item in devices if item.name and item.name in text)
        if exact_name:
            return exact_name
        type_aliases = {
            "ac": ("空调",),
            "light": ("灯", "照明"),
            "curtain": ("窗帘", "纱帘"),
            "lock": ("门锁", "锁"),
            "humidifier": ("加湿器", "加湿", "除湿机", "除湿"),
            "dehumidifier": ("除湿机", "除湿", "加湿器"),
        }
        mentioned_types = {
            device_type
            for device_type, aliases in type_aliases.items()
            if any(alias in text for alias in aliases)
        }
        room_matches = tuple(item for item in devices if item.room_name and item.room_name in text)
        pool = room_matches or devices
        if mentioned_types:
            return tuple(item for item in pool if item.device_type in mentioned_types)
        return room_matches

    @staticmethod
    def _permission_error(
        user: UserContext, device: DeviceDescriptor, text: str
    ) -> str | None:
        if not user.can_access_room(device.room_id):
            return f"用户无权控制房间 {device.room_name}。"
        if user.role == "guest" and device.device_type in {"lock", "ac"}:
            return "访客无权控制门锁或空调等受限设备。"
        if user.role == "guest" and re.search(r"离家|全屋|断电", text):
            return "访客无权触发全屋或离家类敏感操作。"
        return None

    def _parse_capability_value(
        self,
        text: str,
        device: DeviceDescriptor,
        context: ConversationContext,
    ) -> tuple[str, bool | int | float | str] | None:
        if "解锁" in text:
            return "locked", False
        if "上锁" in text or "锁门" in text:
            return "locked", True

        number_match = re.search(r"(-?\d+(?:\.\d+)?)\s*(?:度|℃|%)?", text)
        if device.device_type == "ac" and (number_match or re.search(r"调低|降低|调高|提高", text)):
            return "targetTemp", self._numeric_value(
                text, number_match, device, "targetTemp", context
            )
        if device.device_type == "light" and (
            "%" in text or re.search(r"亮度|调暗|调亮|调低|调高", text)
        ):
            return "brightness", self._numeric_value(
                text, number_match, device, "brightness", context
            )
        if device.device_type == "curtain" and re.search(r"半开|一半", text):
            return "openness", 50
        if device.device_type == "curtain" and re.search(r"打开|拉开|开启", text):
            return "openness", 100
        if device.device_type == "curtain" and re.search(r"关闭|合上", text):
            return "openness", 0
        if re.search(r"关闭|关掉|关了", text):
            return "power", False
        if re.search(r"打开|开启|开了", text):
            return "power", True
        return None

    @staticmethod
    def _numeric_value(
        text: str,
        number_match: re.Match[str] | None,
        device: DeviceDescriptor,
        capability: str,
        context: ConversationContext,
    ) -> float:
        if number_match:
            return float(number_match.group(1))
        spec = device.capability(capability)
        current = device.state.get(capability)
        if context.last_device_id == device.device_id and context.last_capability == capability:
            current = context.last_value
        if not isinstance(current, (int, float)):
            current = spec.minimum if spec and spec.minimum is not None else 0.0
        step = spec.step if spec else 1.0
        direction = -1 if re.search(r"调低|降低|调暗", text) else 1
        return float(current) + direction * step

    @staticmethod
    def _validate_value(
        spec: CapabilitySpec | None, value: bool | int | float | str
    ) -> str | None:
        if spec is None:
            return "目标设备不支持该能力。"
        if not spec.writable or spec.value_type == "readonly":
            return "目标能力为只读，不能控制。"
        if spec.value_type == "boolean" and not isinstance(value, bool):
            return "能力值必须为布尔值。"
        if spec.value_type == "range":
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                return "能力值必须为数值。"
            if isinstance(value, float) and not math.isfinite(value):
                return "能力值必须为有限数值。"
            if spec.minimum is not None and value < spec.minimum:
                return f"能力值低于下限 {spec.minimum}。"
            if spec.maximum is not None and value > spec.maximum:
                return f"能力值高于上限 {spec.maximum}。"
        if spec.value_type == "enum" and value not in spec.options:
            return f"能力值必须是 {', '.join(spec.options)} 之一。"
        return None

    def clear_session(self, user_id: str, session_id: str) -> None:
        self._contexts.pop((user_id, session_id), None)
