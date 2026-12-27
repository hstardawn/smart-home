"""Minimal tool-calling Agent orchestration for automation-rule previews."""

from __future__ import annotations

import json
import logging
import math
import os
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from strategy.arbitration import IntentArbiter
from strategy.config import EnvironmentConfig, TemperatureConfig
from strategy.environment import EnvironmentBindings, EnvironmentEvaluator, EnvironmentSnapshot
from strategy.habit import HabitAnalyzer, OperationRecord
from strategy.manual_override import DEVICE_WIDE_CAPABILITY, ManualOverrideManager
from strategy.models import DeviceIntent, IntentPriority, IntentSource
from strategy.scene import SceneBindings, SceneContext, ScenePlanner
from strategy.temperature import (
    ClimateMode,
    ClimateReading,
    ClimateRuntimeState,
    Season,
    TemperatureController,
)

from .schemas import AgentContextInput, AgentRunRequest, CapabilityInput, DeviceInput

logger = logging.getLogger(__name__)

MAX_TOOL_STEPS = 4
_DAYS_DAILY = "1,2,3,4,5,6,7"
_DAYS_WORKDAYS = "1,2,3,4,5"
_DAYS_WEEKEND = "6,7"
_TIME_COLON = re.compile(r"(?P<hour>\d{1,2})\s*[:：]\s*(?P<minute>\d{2})")
_TIME_CN = re.compile(
    r"(?P<hour>[零一二两三四五六七八九十\d]{1,3})\s*点(?P<minute>半|[零一二两三四五六七八九十\d]{1,3}分?)?"
)
_CN_DIGITS = {
    "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
    "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
}
_SCHEDULE_PREFIXES = ("每天", "每日", "每晚", "每早", "工作日", "周末", "周一到周五", "周一至周五")
_PERIOD_PM = ("晚上", "晚间", "下午", "傍晚", "每晚")
_PERIOD_AM = ("凌晨", "早上", "上午", "每早")


def _parse_cn_int(raw: str) -> int | None:
    value = raw.strip()
    if not value:
        return None
    if value.isdigit():
        return int(value)
    if "十" in value:
        left, right = value.split("十", 1)
        tens = _CN_DIGITS.get(left, 1) if left else 1
        ones = _CN_DIGITS.get(right, 0) if right else 0
        if not left and tens != 1:
            return None
        return tens * 10 + ones
    if len(value) == 1:
        return _CN_DIGITS.get(value)
    return None


def _period_for_prefix(prefix: str, hour: int) -> int:
    if any(word in prefix for word in _PERIOD_PM):
        return hour + 12 if hour < 12 else hour
    if any(word in prefix for word in _PERIOD_AM):
        return 0 if hour == 12 else hour
    if "中午" in prefix and hour < 11:
        return hour + 12
    return hour


def _extract_time(text: str) -> tuple[int, int, int, int] | None:
    match = _TIME_COLON.search(text)
    if match:
        hour, minute = int(match.group("hour")), int(match.group("minute"))
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            prefix = text[max(0, match.start() - 6):match.start()]
            hour = _period_for_prefix(prefix, hour)
            if 0 <= hour <= 23:
                return hour, minute, match.start(), match.end()
        return None

    for match in _TIME_CN.finditer(text):
        raw_hour = match.group("hour")
        hour = _parse_cn_int(raw_hour)
        if hour is None or not 0 <= hour <= 23:
            continue
        minute_raw = (match.group("minute") or "").strip()
        if minute_raw == "半":
            minute = 30
        elif minute_raw:
            minute = _parse_cn_int(minute_raw.rstrip("分"))
        else:
            minute = 0
        if minute is None or not 0 <= minute <= 59:
            continue
        prefix = text[max(0, match.start() - 8):match.start()]
        has_period = any(word in prefix for word in _PERIOD_PM + _PERIOD_AM) or "中午" in prefix
        has_minute = bool(minute_raw)
        scheduled = any(prefix.rstrip().endswith(word) for word in _SCHEDULE_PREFIXES)
        # "调低一点" 中的“一点”不是时间。
        if raw_hour == "一" and not has_period and not has_minute and not scheduled and match.start() > 0:
            continue
        hour = _period_for_prefix(prefix, hour)
        if 0 <= hour <= 23:
            return hour, minute, match.start(), match.end()
    return None


def _detect_days(text: str) -> tuple[str, str]:
    if any(word in text for word in ("工作日", "周一到周五", "周一至周五")):
        return _DAYS_WORKDAYS, "工作日"
    if any(word in text for word in ("周末", "周六日", "周六周日")):
        return _DAYS_WEEKEND, "周末"
    return _DAYS_DAILY, "每天"


def _normalize_days(raw: str) -> tuple[str, str] | None:
    value = raw.strip().lower()
    if value in ("", "daily", _DAYS_DAILY):
        return _DAYS_DAILY, "每天"
    if value == _DAYS_WORKDAYS:
        return _DAYS_WORKDAYS, "工作日"
    if value == _DAYS_WEEKEND:
        return _DAYS_WEEKEND, "周末"
    parts = [part.strip() for part in value.split(",")]
    if not parts:
        return None
    seen: list[int] = []
    for part in parts:
        if not part.isdigit():
            return None
        day = int(part)
        if day < 1 or day > 7:
            return None
        if day not in seen:
            seen.append(day)
    if not seen:
        return None
    ordered = ",".join(str(day) for day in sorted(seen))
    if ordered == _DAYS_DAILY:
        label = "每天"
    elif ordered == _DAYS_WORKDAYS:
        label = "工作日"
    elif ordered == _DAYS_WEEKEND:
        label = "周末"
    else:
        label = "、".join(f"周{('一','二','三','四','五','六','日')[day - 1]}" for day in sorted(seen))
    return ordered, label


def _format_number(value: float | int) -> str:
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return f"{value:g}"


def _sanitize_state(state: dict[str, Any]) -> dict[str, Any]:
    return {
        key: value for key, value in state.items()
        if isinstance(value, (bool, int, float, str))
    }


def _device_public(device: DeviceInput) -> dict[str, Any]:
    return {
        "deviceId": device.device_id,
        "name": device.name,
        "type": device.device_type,
        "displayType": device.display_type or device.device_type,
        "roomId": device.room_id,
        "roomName": device.room_name or device.room_id,
        "online": device.online,
        "state": _sanitize_state(device.state),
        "manualOverrides": list(device.manual_overrides),
        "capabilities": [
            {
                "key": cap.key,
                "label": cap.label or cap.key,
                "type": cap.value_type,
                "writable": cap.writable,
                "min": cap.minimum,
                "max": cap.maximum,
                "step": cap.step,
                "options": list(cap.options),
            }
            for cap in device.capabilities
        ],
    }


def _validate_value(cap: CapabilityInput, value: Any) -> str | None:
    if not cap.writable or cap.value_type == "readonly":
        return "目标能力为只读，不能用于自动化。"
    if cap.value_type == "boolean":
        if not isinstance(value, bool):
            return "能力值必须为布尔值。"
        return None
    if cap.value_type == "range":
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            return "能力值必须为数值。"
        if cap.minimum is not None and value < cap.minimum:
            return f"能力值低于下限 {_format_number(cap.minimum)}。"
        if cap.maximum is not None and value > cap.maximum:
            return f"能力值高于上限 {_format_number(cap.maximum)}。"
        if cap.step > 0 and cap.minimum is not None:
            steps = (value - cap.minimum) / cap.step
            if abs(steps - round(steps)) > 1e-6:
                return f"能力值必须按 {_format_number(cap.step)} 步进设置。"
        return None
    if cap.value_type == "enum":
        if value not in cap.options:
            return f"能力值必须是 {', '.join(cap.options)} 之一。"
        return None
    return "不支持的能力类型。"


def _format_value(cap: CapabilityInput, value: Any) -> str:
    if cap.value_type == "boolean":
        if cap.key == "locked":
            return "上锁" if value else "解锁"
        return "开启" if value else "关闭"
    unit = (cap.unit or "").strip()
    return f"{_format_number(value)}{unit}"


def _shorten(text: str, limit: int = 80) -> str:
    compact = re.sub(r"\s+", " ", text).strip()
    return compact if len(compact) <= limit else compact[: limit - 1] + "…"


def _match_device(text: str, devices: list[DeviceInput]) -> tuple[DeviceInput | None, list[DeviceInput]]:
    exact = [item for item in devices if item.name and item.name in text]
    if exact:
        max_len = max(len(item.name) for item in exact)
        exact = [item for item in exact if len(item.name) == max_len]
        if len(exact) == 1:
            return exact[0], []
        return None, exact

    mentioned_types: set[str] = set()
    type_aliases = {
        "ac": ("空调",),
        "light": ("灯", "照明"),
        "curtain": ("窗帘", "纱帘"),
        "lock": ("门锁", "门锁", "锁"),
        "humidifier": ("加湿器", "加湿", "除湿机", "除湿"),
        "dehumidifier": ("除湿机", "除湿", "加湿器"),
    }
    for kind, aliases in type_aliases.items():
        if any(alias in text for alias in aliases):
            mentioned_types.add(kind)
    room_names = {item.room_name for item in devices if item.room_name and item.room_name in text}
    candidates = [
        item for item in devices
        if (not room_names or item.room_name in room_names)
        and (not mentioned_types or item.device_type in mentioned_types)
    ]
    if len(candidates) == 1:
        return candidates[0], []
    return None, candidates


def _parse_capability_value(
    device: DeviceInput, action_text: str
) -> tuple[str, Any, CapabilityInput, str] | str:
    caps = {cap.key: cap for cap in device.capabilities}
    for word in sorted({device.name, device.room_name}, key=len, reverse=True):
        if word:
            action_text = action_text.replace(word, " ")
    text = action_text.strip()

    if device.device_type == "lock":
        if "解锁" in text:
            if "locked" not in caps:
                return "门锁不支持锁定能力。"
            return "locked", False, caps["locked"], "解锁"
        if any(word in text for word in ("上锁", "锁门", "锁上")):
            if "locked" not in caps:
                return "门锁不支持锁定能力。"
            return "locked", True, caps["locked"], "上锁"

    if "openness" in caps:
        if any(word in text for word in ("半开", "一半")):
            return "openness", 50.0, caps["openness"], "开合度"
        if any(word in text for word in ("关闭", "合上", "拉上")):
            return "openness", 0.0, caps["openness"], "开合度"
        if any(word in text for word in ("打开", "拉开", "开启")):
            return "openness", 100.0, caps["openness"], "开合度"

    number_match = re.search(r"(-?\d+(?:\.\d+)?)\s*(?:%|％)?", text)
    if number_match:
        value = float(number_match.group(1))
        if value.is_integer():
            value = int(value)
        if "targetTemp" in caps and any(word in text for word in ("温度", "度", "℃", "°c", "制冷", "制热")):
            return "targetTemp", value, caps["targetTemp"], "目标温度"
        if "brightness" in caps and any(word in text for word in ("亮度", "%", "％")):
            return "brightness", value, caps["brightness"], "亮度"
        if "colorTemp" in caps and "色温" in text:
            return "colorTemp", value, caps["colorTemp"], "色温"
        if "targetHumidity" in caps and any(word in text for word in ("湿度", "%", "％")):
            return "targetHumidity", value, caps["targetHumidity"], "目标湿度"
        if "openness" in caps and any(word in text for word in ("开合", "开度", "到")):
            return "openness", value, caps["openness"], "开合度"
        numeric_keys = [key for key, cap in caps.items() if cap.value_type == "range" and cap.writable]
        if len(numeric_keys) == 1:
            cap = caps[numeric_keys[0]]
            return cap.key, value, cap, cap.label or cap.key

    if "colorTemp" in caps:
        if "暖光" in text:
            return "colorTemp", 3000, caps["colorTemp"], "色温"
        if "自然光" in text:
            return "colorTemp", 4000, caps["colorTemp"], "色温"
        if any(word in text for word in ("冷光", "白光")):
            return "colorTemp", 5000, caps["colorTemp"], "色温"

    if "mode" in caps:
        mode_map = (("制冷", "cool"), ("制热", "heat"), ("加热", "heat"), ("除湿", "dry"), ("送风", "fan"), ("自动", "auto"))
        for word, value in mode_map:
            if word in text and value in caps["mode"].options:
                return "mode", value, caps["mode"], "运行模式"

    if "fanSpeed" in caps:
        fan_map = (("静音", "low"), ("低风", "low"), ("高风", "high"), ("强劲", "high"), ("中风", "mid"), ("自动风", "auto"))
        for word, value in fan_map:
            if word in text and value in caps["fanSpeed"].options:
                return "fanSpeed", value, caps["fanSpeed"], "风速"

    if "power" in caps:
        if any(word in text for word in ("关闭", "关掉", "关了", "关上", "停止")):
            return "power", False, caps["power"], "电源"
        if any(word in text for word in ("打开", "开启", "启动", "开了")):
            return "power", True, caps["power"], "电源"
    return "无法从指令中识别可执行的设备能力与目标值。"


def _action_line(device: DeviceInput, cap: CapabilityInput, value: Any) -> str:
    if cap.key == "locked" and cap.value_type == "boolean":
        return f"{'上锁' if value else '解锁'}{device.name}"
    if cap.key == "openness":
        numeric = _number(value, -1)
        if numeric <= 0:
            return f"关闭{device.name}"
        if numeric >= 100:
            return f"拉开{device.name}"
        return f"将{device.name}的{cap.label or '开合度'}设为 {_format_value(cap, value)}"
    if cap.key == "power" and cap.value_type == "boolean":
        return f"{'开启' if value else '关闭'}{device.name}"
    return f"将{device.name}的{cap.label or cap.key}设为 {_format_value(cap, value)}"


def _rule_lines(
    days_label: str,
    trigger_time: str,
    entries: list[tuple[DeviceInput, CapabilityInput, Any]],
    enabled: bool,
) -> tuple[list[str], str, str]:
    action_lines = [_action_line(device, cap, value) for device, cap, value in entries]
    lines = [f"触发条件：{days_label} {trigger_time}"]
    if len(entries) == 1:
        device, _, _ = entries[0]
        lines.append(f"执行设备：{device.name}（{device.room_name or device.room_id}）")
        lines.append(f"执行动作：{action_lines[0]}")
        summary = f"{days_label} {trigger_time} {action_lines[0]}"
    else:
        device_names = list(dict.fromkeys(device.name for device, _, _ in entries))
        lines.append(f"执行设备：{'、'.join(device_names)}")
        lines.append(f"执行动作（共 {len(action_lines)} 项）：")
        for index, line in enumerate(action_lines, 1):
            lines.append(f"{index}. {line}")
        summary = f"{days_label} {trigger_time} " + "，".join(action_lines)
    lines.append(f"规则状态：{'确认后启用' if enabled else '确认后创建为停用'}")
    return lines, summary, action_lines[0]


def _pick(mapping: dict[str, Any] | None, *keys: str, default: Any = None) -> Any:
    if not mapping:
        return default
    for key in keys:
        if key in mapping and mapping[key] is not None:
            return mapping[key]
    return default


def _parse_dt(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _number(value: Any, fallback: float) -> float:
    if isinstance(value, bool):
        return fallback
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(str(value))
    except (TypeError, ValueError):
        return fallback


def _bool_value(value: Any, fallback: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        if value.lower() in ("true", "1", "yes", "online"):
            return True
        if value.lower() in ("false", "0", "no", "offline"):
            return False
    return fallback


def _tool_schema(
    name: str,
    description: str,
    properties: dict[str, Any] | None = None,
    required: tuple[str, ...] = (),
) -> dict[str, Any]:
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": properties or {},
        "additionalProperties": False,
    }
    if required:
        parameters["required"] = list(required)
    return {
        "type": "function",
        "function": {"name": name, "description": description, "parameters": parameters},
    }


class AgentToolRegistry:
    """Read-mostly whole-home tool surface. Write plans are returned as previews."""

    def __init__(self, home: AgentContextInput, now: datetime, user: Any = None) -> None:
        self.home = home
        self.now = now
        self.user = user
        self.role = getattr(user, "role", "admin") if user is not None else "admin"
        self.user_id = getattr(user, "user_id", "system") if user is not None else "system"
        self.tool_calls: list[dict[str, Any]] = []

    def specs(self) -> list[dict[str, Any]]:
        number_or_string = {"anyOf": [{"type": "boolean"}, {"type": "number"}, {"type": "string"}]}
        return [
            _tool_schema("get_home_summary", "获取全屋总览，包括房间、设备在线/活跃统计、环境汇总、告警与当前策略配置。"),
            _tool_schema("list_rooms", "列出当前账号可见的房间名称、ID 和数量。"),
            _tool_schema(
                "list_furniture",
                "查询户型中的家具清单，可按房间筛选或按名称/类别关键字筛选。",
                {"room_id": {"type": "string"}, "query": {"type": "string"}},
            ),
            _tool_schema(
                "list_devices",
                "列出或筛选家中设备及其能力、在线状态和当前状态。创建规则前必须先调用此工具确认 device_id。",
                {
                    "query": {"type": "string", "description": "设备名称、房间或类型关键字"},
                    "room_id": {"type": "string"},
                    "kind": {"type": "string", "description": "light/ac/curtain/lock/humidifier 等规范类型"},
                    "online": {"type": "boolean"},
                },
            ),
            _tool_schema(
                "get_device_state",
                "读取单台设备的能力、实时状态、在线状态和手动接管信息。",
                {"device_id": {"type": "string"}},
                ("device_id",),
            ),
            _tool_schema(
                "get_device_history",
                "读取单台设备最近 24 小时的历史曲线点。",
                {"device_id": {"type": "string"}},
                ("device_id",),
            ),
            _tool_schema(
                "get_environment",
                "读取房间温湿度、光照、人体存在和传感器在线状态。",
                {"room_id": {"type": "string"}},
            ),
            _tool_schema("get_strategy_config", "读取当前温控、环境、手动接管和自动化阈值配置。"),
            _tool_schema("list_scenes", "列出当前账号可用的场景及其动作摘要。"),
            _tool_schema("list_automations", "列出当前已配置的自动化定时规则。仅管理员可读取。"),
            _tool_schema("list_habit_suggestions", "列出当前用户的习惯挖掘建议及覆盖率、状态。"),
            _tool_schema(
                "get_recent_activity",
                "读取最近的操作与场景执行活动记录。",
                {"limit": {"type": "integer", "minimum": 1, "maximum": 20}},
            ),
            _tool_schema("analyze_habits", "使用最近 30 天操作日志重新分析跨日期习惯和建议。"),
            _tool_schema("get_manual_overrides", "列出当前仍在有效期内的设备手动接管。"),
            _tool_schema(
                "evaluate_temperature",
                "按房间环境、季节和空调状态执行 c-strategy 温控评估，返回动作、模式、目标温度和解释。",
                {
                    "room_id": {"type": "string"},
                    "season": {"type": "string", "enum": ["summer", "winter", "transition"]},
                    "outdoor_temperature": {"type": "number"},
                    "outdoor_humidity": {"type": "number"},
                },
                ("room_id",),
            ),
            _tool_schema(
                "evaluate_environment",
                "按房间环境与设备绑定执行 c-strategy 环境自适应评估，返回建议意图与告警。",
                {"room_id": {"type": "string"}},
                ("room_id",),
            ),
            _tool_schema(
                "plan_scene",
                "使用 c-strategy 场景规划器生成回家、离家或睡眠的多设备意图计划。",
                {
                    "scene_id": {"type": "string", "enum": ["home", "away", "sleep"]},
                    "daylight": {"type": "boolean"},
                },
                ("scene_id",),
            ),
            _tool_schema(
                "arbitrate_intents",
                "使用 P0-P4 仲裁器解决设备能力冲突，并应用当前手动接管规则。",
                {
                    "intents": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "device_id": {"type": "string"},
                                "capability": {"type": "string"},
                                "value": number_or_string,
                                "priority": {"type": "integer", "minimum": 0, "maximum": 4},
                                "source": {"type": "string"},
                                "reason": {"type": "string"},
                                "delay_seconds": {"type": "number", "minimum": 0},
                            },
                            "required": ["device_id", "capability", "value"],
                            "additionalProperties": False,
                        },
                    }
                },
                ("intents",),
            ),
            _tool_schema(
                "build_automation_preview",
                "校验设备能力并生成单动作或多动作自动化规则预览。只有用户明确要创建规则时调用；确认后才会由 Go 控制层创建。多动作请传 actions，单动作可传顶层 device_id/capability_key/value。",
                {
                    "name": {"type": "string"},
                    "description": {"type": "string"},
                    "device_id": {"type": "string"},
                    "capability_key": {"type": "string"},
                    "value": number_or_string,
                    "actions": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 6,
                        "items": {
                            "type": "object",
                            "properties": {
                                "device_id": {"type": "string"},
                                "capability_key": {"type": "string"},
                                "value": number_or_string,
                            },
                            "required": ["device_id", "capability_key", "value"],
                            "additionalProperties": False,
                        },
                    },
                    "trigger_time": {"type": "string", "pattern": "^[0-2][0-9]:[0-5][0-9]$"},
                    "days_of_week": {
                        "type": "string",
                        "description": "1,2,3,4,5,6,7 表示每天；1,2,3,4,5 表示工作日；6,7 表示周末。",
                    },
                    "enabled": {"type": "boolean", "default": True},
                },
                ("trigger_time", "days_of_week"),
            ),
        ]

    def call(self, name: str, arguments: dict[str, Any] | None) -> dict[str, Any]:
        args = dict(arguments or {})
        handlers = {
            "get_home_summary": self._get_home_summary,
            "get_strategy_config": self._get_strategy_config,
            "list_rooms": self._list_rooms,
            "list_furniture": self._list_furniture,
            "list_devices": self._list_devices,
            "get_device_state": self._get_device_state,
            "get_device_history": self._get_device_history,
            "get_environment": self._get_environment,
            "list_scenes": self._list_scenes,
            "list_automations": self._list_automations,
            "list_habit_suggestions": self._list_habit_suggestions,
            "get_recent_activity": self._get_recent_activity,
            "analyze_habits": self._analyze_habits,
            "get_manual_overrides": self._get_manual_overrides,
            "evaluate_temperature": self._evaluate_temperature,
            "evaluate_environment": self._evaluate_environment,
            "plan_scene": self._plan_scene,
            "arbitrate_intents": self._arbitrate_intents,
            "build_automation_preview": self._build_automation_preview,
        }
        handler = handlers.get(name)
        if handler is None:
            result, summary = {"ok": False, "error": f"未知工具 {name}"}, f"未知工具 {name}"
        else:
            try:
                result, summary = handler(args)
            except Exception as error:  # noqa: BLE001 - tool failures are returned to the model
                logger.warning("agent tool %s failed: %s", name, error)
                result, summary = {"ok": False, "error": str(error)}, f"工具执行失败：{error}"
        self.tool_calls.append({
            "name": name,
            "arguments": _sanitize_arguments(args),
            "summary": summary,
        })
        return result

    def _error(self, message: str) -> tuple[dict[str, Any], str]:
        return {"ok": False, "error": message}, f"工具执行失败：{message}"

    def _get_home_summary(self, _args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        dashboard = dict(self.home.dashboard or {})
        online = sum(1 for item in self.home.devices if item.online)
        rooms = [{"roomId": room.room_id, "name": room.name} for room in self.home.rooms]
        devices = [_device_public(item) for item in self.home.devices]
        result = {
            "roomCount": len(self.home.rooms),
            "deviceCount": len(self.home.devices),
            "onlineCount": online,
            "rooms": rooms,
            "devices": devices,
            "dashboard": dashboard,
            "config": dict(self.home.config),
        }
        if not dashboard:
            result["dashboard"] = {
                "home": {
                    "roomCount": len(self.home.rooms), "deviceCount": len(self.home.devices),
                    "onlineCount": online, "activeDeviceCount": sum(
                        1 for item in self.home.devices if _bool_value(item.state.get("power"), False)
                    ),
                },
                "alerts": [],
            }
        return result, f"全屋 {len(self.home.rooms)} 个房间，{len(self.home.devices)} 台设备，{online} 台在线"

    def _get_strategy_config(self, _args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        return {"config": dict(self.home.config)}, "已读取当前策略配置"

    def _list_rooms(self, _args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        rooms = [{"roomId": room.room_id, "name": room.name} for room in self.home.rooms]
        return {"count": len(rooms), "rooms": rooms}, f"共 {len(rooms)} 个房间"

    def _list_furniture(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        room_id = str(args.get("room_id") or "").strip()
        query = str(args.get("query") or "").strip().lower()
        items = list(self.home.furniture)
        if room_id:
            items = [item for item in items if str(_pick(item, "roomId", "room_id") or "") == room_id]
        if query:
            items = [
                item for item in items
                if query in str(_pick(item, "name") or "").lower()
                or query in str(_pick(item, "category") or "").lower()
            ]
        return {"count": len(items), "furniture": items}, f"已读取 {len(items)} 件家具"

    def _list_devices(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        query = str(args.get("query") or "").strip().lower()
        room_id = str(args.get("room_id") or "").strip()
        kind = str(args.get("kind") or "").strip().lower()
        online_filter = args.get("online")
        devices = list(self.home.devices)
        if room_id:
            devices = [item for item in devices if item.room_id == room_id or item.room_name == room_id]
        if kind:
            devices = [item for item in devices if item.device_type.lower() == kind]
        if isinstance(online_filter, bool):
            devices = [item for item in devices if item.online is online_filter]
        if query:
            devices = [
                item for item in devices
                if query in item.name.lower()
                or query in (item.room_name or "").lower()
                or query in item.device_type.lower()
                or query in (item.display_type or "").lower()
            ]
        payload = [_device_public(item) for item in devices]
        return {"count": len(payload), "devices": payload}, f"已读取 {len(payload)} 台设备"

    def _get_device_state(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        device_id = str(args.get("device_id") or "").strip()
        device = next((item for item in self.home.devices if item.device_id == device_id), None)
        if device is None:
            return self._error(f"设备 {device_id} 不存在")
        return {"device": _device_public(device)}, f"已读取 {device.name} 的状态"

    def _get_device_history(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        device_id = str(args.get("device_id") or "").strip()
        history = (self.home.history or {}).get(device_id)
        if not history:
            return self._error(f"没有 {device_id} 的历史曲线数据")
        return {"deviceId": device_id, "history": history}, f"已读取 {device_id} 的 24 小时历史"

    def _get_environment(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        room_id = str(args.get("room_id") or "").strip()
        readings = list(self.home.environment)
        if room_id:
            readings = [
                item for item in readings
                if str(_pick(item, "roomId", "room_id") or "") == room_id
                or str(_pick(item, "roomName", "room_name") or "") == room_id
            ]
        for item in readings:
            if not _pick(item, "roomName", "room_name"):
                rid = str(_pick(item, "roomId", "room_id") or "")
                room = next((room for room in self.home.rooms if room.room_id == rid), None)
                if room is not None:
                    item["roomName"] = room.name
        return {"count": len(readings), "readings": readings}, f"已读取 {len(readings)} 个房间的环境数据"

    def _list_scenes(self, _args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        if self.role == "guest":
            return self._error("访客无权查看场景列表")
        return {"count": len(self.home.scenes), "scenes": list(self.home.scenes)}, f"共 {len(self.home.scenes)} 个场景"

    def _list_automations(self, _args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        if self.role != "admin":
            return self._error("仅管理员可查看自动化规则")
        return {"count": len(self.home.automations), "automations": list(self.home.automations)}, f"共 {len(self.home.automations)} 条自动化规则"

    def _list_habit_suggestions(self, _args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        return {"count": len(self.home.suggestions), "suggestions": list(self.home.suggestions)}, f"共 {len(self.home.suggestions)} 条习惯建议"

    def _get_recent_activity(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        limit = max(1, min(20, int(_number(args.get("limit"), 10))))
        items = list(self.home.activity)[:limit]
        return {"count": len(items), "activity": items}, f"已读取最近 {len(items)} 条活动"

    def _analyze_habits(self, _args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        records: list[OperationRecord] = []
        for item in self.home.operation_logs:
            if _bool_value(_pick(item, "success"), True) is False:
                continue
            device_id = str(_pick(item, "deviceId", "device_id") or "")
            capability = str(_pick(item, "capabilityKey", "capability_key") or "")
            occurred = _parse_dt(_pick(item, "createdAt", "created_at", "occurredAt", "occurred_at"))
            value = _pick(item, "value")
            if not device_id or not capability or occurred is None or value is None:
                continue
            if isinstance(value, (dict, list)):
                continue
            records.append(OperationRecord(
                user_id=self.user_id, device_id=device_id, capability=capability,
                value=value, occurred_at=occurred, source="manual",
            ))
        observation_dates = [(self.now.date() - timedelta(days=offset)) for offset in range(9, -1, -1)]
        suggestions = HabitAnalyzer().analyze(
            user_id=self.user_id, records=records, observation_dates=observation_dates, now=self.now
        )
        payload = [
            {
                "suggestionId": item.suggestion_id,
                "fingerprint": item.fingerprint,
                "deviceId": item.device_id,
                "capability": item.capability,
                "value": item.value,
                "representativeMinute": item.representative_minute,
                "coveredDays": item.covered_days,
                "observationDays": item.observation_days,
                "coverageRate": item.coverage_rate,
                "explanation": item.explanation,
            }
            for item in suggestions
        ]
        return {"count": len(payload), "suggestions": payload}, f"按 10 个观察日分析出 {len(payload)} 条习惯建议"

    def _active_manual_overrides(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for device in self.home.devices:
            for override in device.manual_overrides:
                expires = _parse_dt(_pick(override, "expiresAt", "expires_at"))
                active = _bool_value(_pick(override, "active"), True)
                if active and (expires is None or expires > self.now):
                    out.append({
                        "deviceId": device.device_id, "deviceName": device.name,
                        "capabilityKey": _pick(override, "capabilityKey", "capability"),
                        "expiresAt": expires.isoformat() if expires else None,
                        "reason": _pick(override, "reason") or "用户手动控制",
                    })
        return out

    def _get_manual_overrides(self, _args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        overrides = self._active_manual_overrides()
        return {"count": len(overrides), "overrides": overrides}, f"当前有 {len(overrides)} 条有效手动接管"

    def _temperature_config(self) -> TemperatureConfig:
        cfg = self.home.config or {}
        return TemperatureConfig(
            summer_base=_number(_pick(cfg, "summerTargetTemp", "summer_target_temp"), 26),
            winter_base=_number(_pick(cfg, "winterTargetTemp", "winter_target_temp"), 20),
            hysteresis_width=_number(_pick(cfg, "hysteresis"), 1),
            min_on_seconds=int(_number(_pick(cfg, "minCompressorOnMinutes", "min_compressor_on_minutes"), 5) * 60),
            min_off_seconds=int(_number(_pick(cfg, "minCompressorOffMinutes", "min_compressor_off_minutes"), 3) * 60),
            min_target_update_seconds=int(_number(_pick(cfg, "targetUpdateMinutes", "target_update_minutes"), 10) * 60),
        )

    def _find_reading(self, room_id: str) -> dict[str, Any] | None:
        return next(
            (item for item in self.home.environment
             if str(_pick(item, "roomId", "room_id") or "") == room_id),
            None,
        )

    def _season_for(self, raw_season: Any, reading: dict[str, Any] | None = None) -> Season:
        value = str(raw_season or "").strip().lower()
        if value in ("summer", "winter", "transition"):
            return Season(value)
        month = self.now.month
        if month in (6, 7, 8):
            return Season.SUMMER
        if month in (12, 1, 2):
            return Season.WINTER
        return Season.TRANSITION

    def _climate_reading(
        self,
        reading: dict[str, Any] | None,
        season: Season,
        outdoor_temperature: Any = None,
        outdoor_humidity: Any = None,
        room_id: str = "",
    ) -> ClimateReading:
        indoor_temp = _number(_pick(reading, "temperature"), 26)
        indoor_humidity = _number(_pick(reading, "humidity"), 55)
        if not reading:
            ac = next(
                (item for item in self.home.devices
                 if item.device_type == "ac" and (not room_id or item.room_id == room_id)),
                None,
            )
            if ac is not None:
                indoor_temp = _number(ac.state.get("ambientTemp"), indoor_temp)
        default_outdoor = {Season.SUMMER: 34.0, Season.WINTER: 5.0, Season.TRANSITION: 22.0}[season]
        outdoor_temp = _number(outdoor_temperature, default_outdoor)
        outdoor_hum = _number(outdoor_humidity, 60.0)
        sensor_online = _bool_value(_pick(reading, "sensorOnline", "sensor_online"), True)
        return ClimateReading(
            season=season,
            indoor_temperature=indoor_temp,
            outdoor_temperature=outdoor_temp,
            indoor_humidity=indoor_humidity,
            outdoor_humidity=outdoor_hum,
            temperature_online=sensor_online,
            outdoor_temperature_online=True,
            indoor_humidity_online=sensor_online,
            outdoor_humidity_online=True,
        )

    def _climate_state(self, room_id: str) -> ClimateRuntimeState:
        ac = next((item for item in self.home.devices if item.device_type == "ac" and item.room_id == room_id), None)
        if ac is None:
            return ClimateRuntimeState()
        raw_mode = str(ac.state.get("mode", "off")).lower()
        mode = {
            "cool": ClimateMode.COOL,
            "heat": ClimateMode.HEAT,
            "dry": ClimateMode.DEHUMIDIFY,
            "dehumidify": ClimateMode.DEHUMIDIFY,
            "fan": ClimateMode.VENTILATE,
            "vent": ClimateMode.VENTILATE,
            "off": ClimateMode.OFF,
        }.get(raw_mode, ClimateMode.OFF)
        target_raw = ac.state.get("targetTemp")
        return ClimateRuntimeState(
            is_running=_bool_value(ac.state.get("power"), False),
            mode=mode,
            target_temperature=_number(target_raw, 0) if target_raw is not None else None,
        )

    def _evaluate_temperature(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        room_id = str(args.get("room_id") or "").strip()
        if not room_id:
            return self._error("room_id 必填")
        reading = self._find_reading(room_id)
        season = self._season_for(args.get("season"), reading)
        climate_reading = self._climate_reading(
            reading, season, args.get("outdoor_temperature"), args.get("outdoor_humidity"), room_id
        )
        decision = TemperatureController(self._temperature_config()).evaluate(
            climate_reading, self._climate_state(room_id), now=self.now
        )
        result = {
            "roomId": room_id,
            "season": season.value,
            "decision": {
                "action": decision.action.value,
                "desiredPower": decision.desired_power,
                "mode": decision.mode.value,
                "targetTemperature": decision.target_temperature,
                "hysteresisLower": decision.hysteresis_lower,
                "hysteresisUpper": decision.hysteresis_upper,
                "explanation": decision.explanation,
                "automationPaused": decision.automation_paused,
            },
            "assumptions": {
                "outdoorTemperature": climate_reading.outdoor_temperature,
                "outdoorHumidity": climate_reading.outdoor_humidity,
            },
        }
        return result, f"温控评估完成：{decision.action.value}/{decision.mode.value}"

    def _evaluate_environment(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        room_id = str(args.get("room_id") or "").strip()
        if not room_id:
            return self._error("room_id 必填")
        reading = self._find_reading(room_id)
        if reading is None:
            return self._error(f"房间 {room_id} 没有环境读数")
        season = self._season_for(None, reading)
        climate_reading = self._climate_reading(reading, season, room_id=room_id)
        devices = [item for item in self.home.devices if item.room_id == room_id and item.online]
        light = next((item for item in devices if item.device_type == "light"), None)
        humidifier = next((item for item in devices if item.device_type in ("humidifier", "dehumidifier")), None)
        climate = next((item for item in devices if item.device_type == "ac"), None)
        sensor_online = _bool_value(_pick(reading, "sensorOnline", "sensor_online"), True)
        occupied = _bool_value(_pick(reading, "occupancy", "presence"), False)
        snapshot = EnvironmentSnapshot(
            room_id=room_id,
            captured_at=self.now,
            occupied=occupied,
            unoccupied_since=None if occupied else self.now,
            illuminance_lux=_number(_pick(reading, "illuminance", "light", "lux"), 0),
            humidity_percent=_number(_pick(reading, "humidity"), 50),
            climate_reading=climate_reading,
            presence_online=sensor_online,
            illuminance_online=sensor_online,
            humidity_online=sensor_online,
        )
        bindings = EnvironmentBindings(
            light_id=light.device_id if light else None,
            dehumidifier_id=humidifier.device_id if humidifier else None,
            climate_id=climate.device_id if climate else None,
            related_device_ids=tuple(item.device_id for item in devices),
        )
        cfg = self.home.config or {}
        environment_config = EnvironmentConfig(
            low_light_lux=_number(_pick(cfg, "lowIlluminance", "illuminanceLow"), 150),
            high_humidity_percent=_number(_pick(cfg, "highHumidity", "humidityHigh"), 70),
            unoccupied_timeout_seconds=int(_number(_pick(cfg, "unoccupiedOffMinutes", "presenceTimeoutMinutes"), 15) * 60),
            occupied_light_brightness=int(_number(_pick(cfg, "lightBrightness"), 80)),
        )
        result = EnvironmentEvaluator(
            environment_config, TemperatureController(self._temperature_config())
        ).evaluate(snapshot, bindings, climate_state=self._climate_state(room_id))
        payload = {
            "intents": [item.to_dict() for item in result.intents],
            "warnings": list(result.warnings),
            "explanations": list(result.explanations),
            "climateDecision": _serialize_decision(result.climate_decision),
        }
        return payload, f"环境评估完成，生成 {len(payload['intents'])} 条建议意图"

    def _plan_scene(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        scene_id = str(args.get("scene_id") or "").strip().lower()
        if scene_id not in ("home", "away", "sleep"):
            return self._error("scene_id 必须是 home、away 或 sleep")
        devices = list(self.home.devices)
        lights = [item for item in devices if item.device_type == "light"]
        living_light = next((item for item in lights if "客厅" in (item.room_name or "")), lights[0] if lights else None)
        bedroom_light = next(
            (item for item in lights if "卧" in (item.room_name or "") and (living_light is None or item.device_id != living_light.device_id)),
            lights[-1] if len(lights) > 1 else None,
        )
        entry_light = next((item for item in lights if "玄关" in (item.room_name or "")), living_light)
        curtain = next((item for item in devices if item.device_type == "curtain"), None)
        climate = next((item for item in devices if item.device_type == "ac"), None)
        lock = next((item for item in devices if item.device_type == "lock"), None)
        selected_ids = {item.device_id for item in (entry_light, living_light, bedroom_light, curtain, climate, lock) if item}
        related = tuple(
            item.device_id for item in devices
            if item.device_id not in selected_ids and item.device_type in ("humidifier", "dehumidifier", "appliance")
        )
        plan = ScenePlanner().plan(
            scene_id,
            SceneContext(
                bindings=SceneBindings(
                    entry_light_id=entry_light.device_id if entry_light else None,
                    living_light_id=living_light.device_id if living_light else None,
                    bedroom_light_id=bedroom_light.device_id if bedroom_light else None,
                    curtain_id=curtain.device_id if curtain else None,
                    climate_id=climate.device_id if climate else None,
                    front_lock_id=lock.device_id if lock else None,
                    related_device_ids=related,
                ),
                daylight=_bool_value(args.get("daylight"), False),
                now=self.now,
            ),
        )
        payload = {
            "sceneId": plan.scene_id,
            "name": plan.name,
            "triggerConditions": list(plan.trigger_conditions),
            "intents": [item.to_dict() for item in plan.intents],
            "explanation": plan.explanation,
        }
        return payload, f"已规划 {plan.name}，共 {len(plan.intents)} 条意图"

    def _arbitrate_intents(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        raw_intents = args.get("intents")
        if not isinstance(raw_intents, list) or not raw_intents:
            return self._error("intents 至少需要一条意图")
        overrides = ManualOverrideManager()
        for item in self._active_manual_overrides():
            expires = _parse_dt(item.get("expiresAt"))
            if expires is None:
                continue
            duration = max(1, int((expires - self.now).total_seconds()))
            overrides.acquire(
                str(item["deviceId"]),
                user_id=str(self.user_id),
                capability=str(item.get("capabilityKey") or DEVICE_WIDE_CAPABILITY),
                duration_seconds=duration,
                now=self.now,
                reason=str(item.get("reason") or "用户手动控制"),
            )
        intents: list[DeviceIntent] = []
        for item in raw_intents:
            if not isinstance(item, dict):
                return self._error("intents 项格式必须为对象")
            priority_value = int(_number(item.get("priority"), 1))
            if priority_value < 0 or priority_value > 4:
                priority_value = 1
            source_value = str(item.get("source") or "scene").lower()
            if source_value not in {member.value for member in IntentSource}:
                source_value = "scene"
            intents.append(DeviceIntent(
                device_id=str(item.get("device_id") or item.get("deviceId") or ""),
                capability=str(item.get("capability") or item.get("capabilityKey") or ""),
                value=item.get("value"),
                priority=IntentPriority(priority_value),
                source=IntentSource(source_value),
                reason=str(item.get("reason") or "仲裁测试"),
                delay_seconds=max(0.0, _number(item.get("delay_seconds"), 0.0)),
                created_at=self.now,
            ))
        result = IntentArbiter(overrides).arbitrate(intents, now=self.now)
        payload = {
            "approved": [item.to_dict() for item in result.approved],
            "rejected": [{"intent": item.intent.to_dict(), "reason": item.reason} for item in result.rejected],
        }
        return payload, f"仲裁完成，通过 {len(payload['approved'])} 条，拒绝 {len(payload['rejected'])} 条"

    def _build_automation_preview(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        if self.role != "admin":
            return self._error("仅管理员可生成自动化规则预览")
        trigger_time = str(args.get("trigger_time") or "").strip()
        enabled = _bool_value(args.get("enabled"), True)
        if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", trigger_time):
            return {"ok": False, "error": "trigger_time 必须为 HH:MM"}, "规则预览校验失败"
        normalized_days = _normalize_days(str(args.get("days_of_week") or ""))
        if normalized_days is None:
            return {"ok": False, "error": "days_of_week 必须为 1-7 的逗号分隔日期"}, "规则预览校验失败"
        days_value, days_label = normalized_days

        raw_actions = args.get("actions")
        if isinstance(raw_actions, list) and raw_actions:
            raw_items = raw_actions
        else:
            raw_items = [{
                "device_id": args.get("device_id"),
                "capability_key": args.get("capability_key"),
                "value": args.get("value"),
            }]
        if len(raw_items) > 6:
            return {"ok": False, "error": "单条规则最多支持 6 个动作"}, "规则预览校验失败"

        entries: list[tuple[DeviceInput, CapabilityInput, Any]] = []
        action_payloads: list[dict[str, Any]] = []
        for item in raw_items:
            if not isinstance(item, dict):
                return {"ok": False, "error": "actions 项格式必须为对象"}, "规则预览校验失败"
            device_id = str(item.get("device_id") or item.get("deviceId") or "").strip()
            capability_key = str(item.get("capability_key") or item.get("capabilityKey") or "").strip()
            raw_value = item.get("value")
            if not device_id or not capability_key:
                return {"ok": False, "error": "device_id 与 capability_key 必填"}, "规则预览校验失败"
            device = next((candidate for candidate in self.home.devices if candidate.device_id == device_id), None)
            if device is None:
                return {"ok": False, "error": f"设备 {device_id} 不存在"}, "规则预览校验失败"
            cap = next((candidate for candidate in device.capabilities if candidate.key == capability_key), None)
            if cap is None:
                return {"ok": False, "error": f"{device.name} 不支持能力 {capability_key}"}, "规则预览校验失败"
            if capability_key == "locked" and raw_value is False:
                return {"ok": False, "error": "Agent 不支持创建自动解锁规则"}, "已阻止高危自动解锁规则"
            validation = _validate_value(cap, raw_value)
            if validation:
                return {"ok": False, "error": validation}, "规则预览校验失败"
            entries.append((device, cap, raw_value))
            action_payloads.append({
                "deviceId": device.device_id,
                "capabilityKey": cap.key,
                "value": raw_value,
                "patch": {cap.key: raw_value},
            })

        description = _shorten(str(args.get("description") or ""), 160)
        lines, action_summary, _ = _rule_lines(days_label, trigger_time, entries, enabled)
        default_name = _shorten(f"{days_label} {trigger_time} {action_summary}", 64)
        name = _shorten(str(args.get("name") or default_name), 64) or default_name
        if not description:
            description = f"由 Agent 根据请求「{name}」生成。"
        warnings: list[str] = []
        for existing in self.home.automations:
            existing_device = str(_pick(existing, "deviceId", "device_id") or "")
            existing_cap = str(_pick(existing, "capabilityKey", "capability_key") or "")
            for device, cap, _ in entries:
                if existing_device != device.device_id or existing_cap != cap.key:
                    continue
                same_time = str(_pick(existing, "triggerTime", "trigger_time") or "") == trigger_time
                same_days = str(_pick(existing, "daysOfWeek", "days_of_week") or "") == days_value
                existing_name = str(_pick(existing, "name") or "已有规则")
                warning = (
                    f"已存在相同触发条件的规则「{existing_name}」"
                    if same_time and same_days
                    else f"已有规则「{existing_name}」控制同一设备能力，请检查是否冲突"
                )
                if warning not in warnings:
                    warnings.append(warning)
        first_device, first_cap, first_value = entries[0]
        rule = {
            "name": name,
            "description": description,
            "enabled": enabled,
            "deviceId": first_device.device_id,
            "capabilityKey": first_cap.key,
            "value": first_value,
            "actions": action_payloads,
            "triggerTime": trigger_time,
            "trigger": f"schedule:{trigger_time}",
            "daysOfWeek": days_value,
            "source": "agent",
        }
        preview = {
            "kind": "automation_rule",
            "title": "自动化规则预览",
            "summary": f"确认后将创建规则「{name}」",
            "lines": lines,
            "rule": rule,
            "warnings": warnings,
        }
        return {"ok": True, "preview": preview, "summary": f"已生成规则预览：{name}"}, f"规则预览已生成：{name}"


def _serialize_decision(decision: Any) -> dict[str, Any] | None:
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


def _sanitize_arguments(args: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in args.items():
        if isinstance(value, (bool, int, float, str)) or value is None:
            out[key] = value
        else:
            out[key] = _shorten(str(value), 120)
    return out


def _deterministic_rule_preview(payload: AgentRunRequest) -> dict[str, Any] | None:
    text = payload.text.strip()
    if not any(word in text for word in ("规则", "自动化", "定时", "每天", "每日", "每晚", "每早", "工作日", "周末", "提醒")):
        return None
    time_info = _extract_time(text)
    if time_info is None:
        return None
    hour, minute, start, end = time_info
    trigger_time = f"{hour:02d}:{minute:02d}"
    days_value, days_label = _detect_days(text)
    action_text = (text[:start] + " " + text[end:]).strip()
    for word in ("每天", "每日", "每晚", "每早", "工作日", "周末", "周一到周五", "周一至周五", "周六日", "周六周日", "帮我", "请", "创建", "生成", "设置", "一个", "规则", "自动化"):
        action_text = action_text.replace(word, " ")
    action_text = action_text.strip(" ，,。;；")
    if not action_text:
        return {
            "status": "clarification_required",
            "summary": "缺少要执行的设备动作",
            "explanation": "请补充设备与动作，例如「每天 22:30 关闭客厅主灯」。",
            "toolCalls": [],
        }

    registry = AgentToolRegistry(payload.home, payload.now or datetime.now(timezone.utc), user=payload.user)
    registry.call("list_devices", {"query": action_text})
    segments = [
        segment.strip(" ，,。;；")
        for segment in re.split(r"(?:并且|并|同时|然后|以及|[，,；;])", action_text)
        if segment.strip(" ，,。;；")
    ]
    if not segments:
        return {
            "status": "clarification_required",
            "summary": "缺少要执行的设备动作",
            "explanation": "请补充设备与动作，例如「每天 22:30 关闭客厅主灯」。",
            "toolCalls": registry.tool_calls,
        }
    actions: list[dict[str, Any]] = []
    entries: list[tuple[DeviceInput, CapabilityInput, Any]] = []
    previous_device: DeviceInput | None = None
    for segment in segments:
        device, candidates = _match_device(segment, payload.home.devices)
        if device is None and not candidates and previous_device is not None:
            device = previous_device
        if device is None:
            if candidates:
                names = "、".join(item.name for item in candidates[:6])
                return {
                    "status": "clarification_required",
                    "summary": "找到多个匹配设备",
                    "explanation": f"请指定具体设备名称：{names}。",
                    "toolCalls": registry.tool_calls,
                }
            return {
                "status": "clarification_required",
                "summary": "未找到目标设备",
                "explanation": "请说明具体设备名称，例如「客厅主灯」或「客厅空调」。",
                "toolCalls": registry.tool_calls,
            }
        previous_device = device
        parsed = _parse_capability_value(device, segment)
        if isinstance(parsed, str):
            return {
                "status": "rejected",
                "summary": "无法生成规则预览",
                "explanation": parsed,
                "toolCalls": registry.tool_calls,
            }
        capability_key, value, cap, _ = parsed
        validation = _validate_value(cap, value)
        if validation:
            return {
                "status": "rejected",
                "summary": "设备能力校验未通过",
                "explanation": validation,
                "toolCalls": registry.tool_calls,
            }
        entries.append((device, cap, value))
        actions.append({"device_id": device.device_id, "capability_key": capability_key, "value": value})
    if len(actions) > 6:
        return {
            "status": "rejected",
            "summary": "动作数量过多",
            "explanation": "单条自动化规则最多支持 6 个动作。",
            "toolCalls": registry.tool_calls,
        }

    name_base = _rule_lines(days_label, trigger_time, entries, True)[1]
    result = registry.call(
        "build_automation_preview",
        {
            "name": _shorten(name_base, 64),
            "description": _shorten(text, 160),
            "actions": actions,
            "trigger_time": trigger_time,
            "days_of_week": days_value,
            "enabled": True,
        },
    )
    if not result.get("ok"):
        return {
            "status": "rejected",
            "summary": "规则预览校验失败",
            "explanation": result.get("error") or "无法生成规则预览。",
            "toolCalls": registry.tool_calls,
        }
    preview = dict(result["preview"])
    preview["toolCalls"] = list(registry.tool_calls)
    return {
        "status": "preview_ready",
        "summary": "已生成自动化规则预览",
        "explanation": "Agent 已调用设备查询与规则校验工具，请确认后由控制层创建规则。",
        "toolCalls": list(registry.tool_calls),
        "preview": preview,
    }


def _find_room(payload: AgentRunRequest, text: str):
    return next(
        (room for room in payload.home.rooms if room.name and room.name in text),
        None,
    )


def _device_brief(device: dict[str, Any]) -> str:
    state = device.get("state") or {}
    bits: list[str] = []
    if "power" in state:
        bits.append("已开启" if state.get("power") else "已关闭")
    if isinstance(state.get("brightness"), (int, float)):
        bits.append(f"亮度 {_format_number(state['brightness'])}%")
    if isinstance(state.get("targetTemp"), (int, float)):
        bits.append(f"目标温度 {_format_number(state['targetTemp'])}°C")
    if isinstance(state.get("openness"), (int, float)):
        bits.append(f"开合度 {_format_number(state['openness'])}%")
    if "locked" in state:
        bits.append("已上锁" if state.get("locked") else "已解锁")
    if isinstance(state.get("targetHumidity"), (int, float)):
        bits.append(f"目标湿度 {_format_number(state['targetHumidity'])}%")
    status = "在线" if device.get("online") else "离线"
    suffix = f" · {' / '.join(bits)}" if bits else ""
    return f"{device.get('name', '设备')}（{device.get('roomName') or device.get('roomId', '')}，{status}）{suffix}"


def _reading_brief(reading: dict[str, Any], room_name: str = "") -> str:
    room = room_name or str(_pick(reading, "roomName", "room_name") or _pick(reading, "roomId", "room_id") or "房间")
    temp = _number(_pick(reading, "temperature"), 0)
    humidity = _number(_pick(reading, "humidity"), 0)
    illuminance = _number(_pick(reading, "illuminance", "light", "lux"), 0)
    occupied = _bool_value(_pick(reading, "occupancy", "presence"), False)
    online = _bool_value(_pick(reading, "sensorOnline", "sensor_online"), True)
    return (
        f"{room} {temp:.1f}°C / 湿度 {humidity:.0f}% / 光照 {illuminance:.0f}lx / "
        f"{'有人' if occupied else '无人'} / 传感器{'在线' if online else '离线'}"
    )


def _deterministic_query(payload: AgentRunRequest) -> dict[str, Any] | None:
    text = payload.text.strip()
    home = payload.home
    registry = AgentToolRegistry(home, payload.now or datetime.now(timezone.utc), user=payload.user)
    room = _find_room(payload, text)
    room_id = room.room_id if room else ""

    def respond(status: str, summary: str, explanation: str) -> dict[str, Any]:
        return {
            "status": status,
            "summary": summary,
            "explanation": explanation,
            "toolCalls": list(registry.tool_calls),
        }

    # 诊断问题优先聚合仪表盘告警、环境读数、设备状态、策略和手动接管。
    if any(word in text for word in ("为什么", "诊断", "分析", "不舒服", "不凉", "不热", "太热", "太冷", "闷", "异常", "怎么回事")):
        summary_tool = registry.call("get_home_summary", {})
        env_tool = registry.call("get_environment", {"room_id": room_id} if room_id else {})
        registry.call("get_strategy_config", {})
        overrides_tool = registry.call("get_manual_overrides", {})
        registry.call("get_recent_activity", {"limit": 5})
        lines: list[str] = []
        dashboard = summary_tool.get("dashboard") or {}
        alerts = dashboard.get("alerts") if isinstance(dashboard, dict) else []
        if isinstance(alerts, list):
            for alert in alerts:
                if not isinstance(alert, dict):
                    continue
                if room_id and _pick(alert, "roomId", "room_id") not in (None, "", room_id):
                    continue
                title = _pick(alert, "title") or "告警"
                detail = _pick(alert, "detail") or ""
                lines.append(f"告警：{title}，{detail}")
        for reading in env_tool.get("readings", []):
            temp = _number(_pick(reading, "temperature"), 0)
            humidity = _number(_pick(reading, "humidity"), 0)
            online = _bool_value(_pick(reading, "sensorOnline", "sensor_online"), True)
            if temp >= 28:
                lines.append(f"{_reading_brief(reading)}，室温偏高")
            if humidity >= 70:
                lines.append(f"{_reading_brief(reading)}，湿度偏高")
            if not online:
                lines.append(f"{_reading_brief(reading)}，传感器离线，自动温控可能暂停")
        devices = summary_tool.get("devices") or []
        if isinstance(devices, list):
            for device in devices:
                if room_id and _pick(device, "roomId", "room_id") != room_id:
                    continue
                if device.get("online") is False:
                    lines.append(f"设备离线：{device.get('name', '未知设备')}")
                if str(device.get("type") or "") == "ac":
                    lines.append(_device_brief(device))
        for override in overrides_tool.get("overrides", []):
            if room_id and override.get("deviceId", "") not in {d.device_id for d in home.devices if d.room_id == room_id}:
                continue
            lines.append(
                f"{override.get('deviceName')} 的 {override.get('capabilityKey')} 正由手动接管覆盖"
                f"（到期 {override.get('expiresAt') or '未知'}）"
            )
        cfg = summary_tool.get("config") or home.config or {}
        lines.append(
            f"当前策略：夏季目标 {_format_number(_number(_pick(cfg, 'summerTargetTemp'), 26))}°C，"
            f"冬季目标 {_format_number(_number(_pick(cfg, 'winterTargetTemp'), 20))}°C，"
            f"高湿阈值 {_format_number(_number(_pick(cfg, 'highHumidity'), 70))}%，"
            f"手动接管 {int(_number(_pick(cfg, 'manualOverrideMinutes'), 30))} 分钟。"
        )
        if len(lines) == 1:
            lines.insert(0, "当前未发现离线、温湿度超界或手动接管异常。")
        return respond("answered", "全屋诊断完成", "\n".join(lines[:10]))

    # 单设备历史曲线。
    if "历史" in text:
        device, _ = _match_device(text, home.devices)
        if device is not None:
            registry.call("list_devices", {"query": device.name})
            history = registry.call("get_device_history", {"device_id": device.device_id})
            if history.get("ok") is False:
                return respond("rejected", "历史数据不可用", str(history.get("error")))
            raw_history = history.get("history") or {}
            points = raw_history.get("points") if isinstance(raw_history, dict) else []
            if not isinstance(points, list) or not points:
                return respond("answered", f"{device.name} 暂无历史数据", "最近 24 小时没有可用历史曲线点。")
            last = points[-1] if isinstance(points[-1], dict) else {}
            value = _pick(last, "value", "y")
            label = _pick(raw_history, "metricLabel", "metric_label") or "指标"
            return respond(
                "answered", f"{device.name} 最近 24 小时历史",
                f"共 {len(points)} 个数据点，{label}最新值约为 {_format_number(_number(value, 0))}。",
            )

    # 温控策略评估。
    if any(word in text for word in ("温控", "季节", "制冷", "制热", "目标温度")):
        target_room = room_id or (home.rooms[0].room_id if home.rooms else "")
        if not target_room:
            return respond("clarification_required", "缺少房间信息", "请指定要评估温控的房间。")
        season = None
        if "夏" in text:
            season = "summer"
        elif "冬" in text:
            season = "winter"
        elif "春" in text or "秋" in text or "过渡" in text:
            season = "transition"
        result = registry.call(
            "evaluate_temperature",
            {"room_id": target_room, **({"season": season} if season else {})},
        )
        if result.get("ok") is False:
            return respond("rejected", "温控评估失败", str(result.get("error")))
        decision = result.get("decision") or {}
        room_name = next((item.name for item in home.rooms if item.room_id == target_room), target_room)
        return respond(
            "answered", f"{room_name} 温控评估",
            f"{decision.get('explanation', '')}（动作 {decision.get('action')}，模式 {decision.get('mode')}，"
            f"目标温度 {decision.get('targetTemperature')}°C）",
        )

    # 全屋总览。
    if any(word in text for word in ("全屋", "总览", "概况", "整体", "汇总", "家里", "家中", "状态怎么样")):
        summary_tool = registry.call("get_home_summary", {})
        env_tool = registry.call("get_environment", {})
        dashboard = summary_tool.get("dashboard") or {}
        home_stats = dashboard.get("home") if isinstance(dashboard, dict) else {}
        if not isinstance(home_stats, dict):
            home_stats = {}
        room_count = int(_number(home_stats.get("roomCount"), len(home.rooms)))
        device_count = int(_number(home_stats.get("deviceCount"), len(home.devices)))
        online_count = int(_number(home_stats.get("onlineCount"), sum(1 for d in home.devices if d.online)))
        active_count = int(_number(home_stats.get("activeDeviceCount"), 0))
        avg_temp = home_stats.get("temperatureAvg")
        avg_hum = home_stats.get("humidityAvg")
        lines = [
            f"房间 {room_count} 个，设备 {device_count} 台，在线 {online_count} 台，活跃 {active_count} 台。"
        ]
        if avg_temp is not None or avg_hum is not None:
            lines.append(
                f"全屋平均温度 {_format_number(_number(avg_temp, 0))}°C，平均湿度 {_format_number(_number(avg_hum, 0))}%。"
            )
        for reading in env_tool.get("readings", []):
            lines.append(_reading_brief(reading))
        alerts = dashboard.get("alerts") if isinstance(dashboard, dict) else []
        if isinstance(alerts, list) and alerts:
            lines.append(f"当前有 {len(alerts)} 条提醒，例如「{_pick(alerts[0], 'title') or '家庭告警'}」。")
        return respond("answered", "全屋当前状态", "\n".join(lines[:8]))

    # 环境读数。
    if any(word in text for word in ("温度", "湿度", "光照", "环境", "热", "冷", "闷")):
        env_tool = registry.call("get_environment", {"room_id": room_id} if room_id else {})
        readings = env_tool.get("readings") or []
        if not readings:
            return respond("answered", "暂无环境读数", "没有找到对应房间的环境传感器数据。")
        lines = [_reading_brief(item) for item in readings if isinstance(item, dict)]
        return respond("answered", "环境读数", "\n".join(lines[:8]))

    # 设备列表。
    if any(word in text for word in ("设备", "灯", "空调", "窗帘", "门锁", "加湿器", "除湿机", "净化器")):
        args: dict[str, Any] = {}
        if room_id:
            args["room_id"] = room_id
        result = registry.call("list_devices", args)
        devices = result.get("devices") or []
        if not devices:
            return respond("answered", "未找到设备", "当前房间没有可见设备。")
        return respond("answered", "设备状态", "\n".join(_device_brief(item) for item in devices[:10]))

    # 场景列表。
    if "场景" in text:
        result = registry.call("list_scenes", {})
        if result.get("ok") is False:
            return respond("rejected", "无法查看场景", str(result.get("error")))
        scenes = result.get("scenes") or []
        if not scenes:
            return respond("answered", "暂无场景", "当前没有可查看的场景。")
        lines = [
            f"{_pick(item, 'name') or _pick(item, 'id') or '场景'}：{len(_pick(item, 'actions') or [])} 个动作"
            for item in scenes if isinstance(item, dict)
        ]
        return respond("answered", f"共 {len(scenes)} 个场景", "\n".join(lines))

    # 自动化规则列表。
    if "自动化" in text or "规则" in text:
        result = registry.call("list_automations", {})
        if result.get("ok") is False:
            return respond("rejected", "无法查看自动化规则", str(result.get("error")))
        rules = result.get("automations") or []
        if not rules:
            return respond("answered", "暂无自动化规则", "当前没有已创建的定时规则。")
        lines = []
        for item in rules[:10]:
            if not isinstance(item, dict):
                continue
            days = _pick(item, "daysOfWeek", "days_of_week") or "每天"
            trigger = _pick(item, "triggerTime", "trigger_time") or "--:--"
            enabled = "启用" if _bool_value(_pick(item, "enabled"), False) else "停用"
            lines.append(f"{_pick(item, 'name') or '规则'}：{days} {trigger}，{enabled}")
        return respond("answered", f"共 {len(rules)} 条自动化规则", "\n".join(lines))

    # 习惯建议。
    if "习惯" in text or "建议" in text:
        result = registry.call("list_habit_suggestions", {})
        suggestions = result.get("suggestions") or []
        if not suggestions:
            analyzed = registry.call("analyze_habits", {})
            suggestions = analyzed.get("suggestions") or []
        if not suggestions:
            return respond("answered", "暂无习惯建议", "最近操作还不足以形成稳定的跨日期习惯。")
        lines = []
        for item in suggestions[:6]:
            if not isinstance(item, dict):
                continue
            title = _pick(item, "title", "explanation") or "习惯建议"
            rate = _number(_pick(item, "coverageRate", "coverage", "confidence"), 0)
            status = _pick(item, "status") or "pending"
            lines.append(f"{title}（{status}，覆盖率 {_format_number(rate * 100)}%）")
        return respond("answered", f"共 {len(suggestions)} 条习惯建议", "\n".join(lines))

    # 最近活动。
    if any(word in text for word in ("最近", "活动", "日志")):
        result = registry.call("get_recent_activity", {"limit": 5})
        items = result.get("activity") or []
        if not items:
            return respond("answered", "暂无活动记录", "最近没有可显示的操作或场景执行记录。")
        lines = [
            f"{_pick(item, 'title') or '活动'}：{_pick(item, 'detail') or ''}".rstrip("：")
            for item in items[:5] if isinstance(item, dict)
        ]
        return respond("answered", "最近活动", "\n".join(lines))

    # 策略配置。
    if any(word in text for word in ("策略", "阈值", "配置", "参数")):
        result = registry.call("get_strategy_config", {})
        cfg = result.get("config") or {}
        lines = [
            f"夏季目标温度：{_pick(cfg, 'summerTargetTemp')}°C",
            f"冬季目标温度：{_pick(cfg, 'winterTargetTemp')}°C",
            f"高湿阈值：{_pick(cfg, 'highHumidity')}%",
            f"低光照阈值：{_pick(cfg, 'lowIlluminance')}lx",
            f"手动接管时长：{_pick(cfg, 'manualOverrideMinutes')} 分钟",
        ]
        return respond("answered", "当前策略配置", "\n".join(lines))

    # 房间与家具。
    if any(word in text for word in ("房间", "家具", "户型", "布置")):
        rooms = registry.call("list_rooms", {})
        furniture = registry.call("list_furniture", {"room_id": room_id} if room_id else {})
        room_lines = [
            f"{item.get('name') or item.get('roomId')}"
            for item in rooms.get("rooms", []) if isinstance(item, dict)
        ]
        furn_lines = [
            f"{_pick(item, 'name') or '家具'}（{_pick(item, 'category') or '未分类'}）"
            for item in furniture.get("furniture", []) if isinstance(item, dict)
        ]
        lines = [f"房间：{'、'.join(room_lines) or '无'}"]
        if furn_lines:
            lines.append(f"家具：{'、'.join(furn_lines[:8])}{' 等' if len(furn_lines) > 8 else ''}")
        return respond("answered", "户型与家具", "\n".join(lines))

    return None


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass(slots=True)
class ToolCallingLLM:
    base_url: str
    model: str
    api_key: str = field(repr=False)
    timeout_seconds: float = 6.0

    def __post_init__(self) -> None:
        url = urlsplit(self.base_url)
        if (
            url.scheme != "https"
            or not url.hostname
            or url.username is not None
            or url.query
            or url.fragment
        ):
            raise ValueError("SMART_HOME_LLM_BASE_URL 必须为 HTTPS API 基础地址")

    @classmethod
    def from_env(cls) -> ToolCallingLLM | None:
        key = os.getenv("SMART_HOME_LLM_API_KEY", "").strip()
        if not key:
            return None
        try:
            timeout = float(os.getenv("SMART_HOME_AGENT_LLM_TIMEOUT_SECONDS", "6").strip())
        except ValueError:
            timeout = 6.0
        if timeout <= 0:
            timeout = 6.0
        try:
            return cls(
                base_url=os.getenv("SMART_HOME_LLM_BASE_URL", "https://api.deepseek.com").strip(),
                model=os.getenv("SMART_HOME_LLM_MODEL", "deepseek-flash").strip(),
                api_key=key,
                timeout_seconds=timeout,
            )
        except ValueError as error:
            logger.warning("agent LLM disabled: %s", error)
            return None

    def chat(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]]) -> dict[str, Any]:
        body: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "tools": tools,
            "tool_choice": "auto",
            "max_tokens": 800,
        }
        if self.model == "deepseek-flash":
            body["thinking"] = {"type": "disabled"}
        request = Request(
            f"{self.base_url.rstrip('/')}/chat/completions",
            data=json.dumps(body).encode("utf-8"),
            headers={"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"},
            method="POST",
        )
        with build_opener(_NoRedirect()).open(request, timeout=self.timeout_seconds) as response:
            envelope = json.loads(response.read(256000))
        message = envelope["choices"][0]["message"]
        if not isinstance(message, dict):
            raise ValueError("invalid chat completion message")
        return message


_SYSTEM_PROMPT = (
    "你是灵境智居的全屋策略 Agent，可以调用工具读取房间、家具、设备状态与历史、环境读数、策略配置、"
    "场景、自动化规则、习惯建议、活动日志和手动接管，也可以运行温控、环境、场景、仲裁与习惯分析。"
    "只能根据工具返回的真实数据作答，禁止编造设备或状态。"
    "用户要创建自动化规则时，必须先调用 list_devices 确认设备，再调用 build_automation_preview 生成预览。"
    "规则只生成预览，不能声称已经创建。缺少时间、设备或动作时，用中文向用户追问。"
    "禁止创建自动解锁门锁的规则。涉及权限失败时直接说明当前角色无权执行。回答保持简洁。"
)


def _run_tool_loop(payload: AgentRunRequest, llm: Any) -> dict[str, Any]:
    registry = AgentToolRegistry(payload.home, payload.now or datetime.now(timezone.utc), user=payload.user)
    messages: list[dict[str, Any]] = [
        {"role": "system", "content": _SYSTEM_PROMPT},
        {
            "role": "user",
            "content": json.dumps(
                {
                    "request": payload.text,
                    "userId": payload.user.user_id,
                    "role": payload.user.role,
                    "now": (payload.now or datetime.now(timezone.utc)).isoformat(),
                },
                ensure_ascii=False,
            ),
        },
    ]
    preview: dict[str, Any] | None = None
    last_content = ""
    for _ in range(MAX_TOOL_STEPS):
        message = llm.chat(messages, registry.specs())
        tool_calls = message.get("tool_calls") or []
        if tool_calls:
            messages.append({
                "role": "assistant",
                "content": message.get("content") or "",
                "tool_calls": tool_calls,
            })
            for call in tool_calls:
                function = call.get("function") or {}
                name = str(function.get("name") or "")
                raw_args = function.get("arguments")
                try:
                    args = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args or {})
                except (TypeError, ValueError):
                    args = {}
                result = registry.call(name, args)
                if isinstance(result.get("preview"), dict):
                    preview = dict(result["preview"])
                messages.append({
                    "role": "tool",
                    "tool_call_id": str(call.get("id") or ""),
                    "content": json.dumps(result, ensure_ascii=False),
                })
            continue
        last_content = str(message.get("content") or "").strip()
        break
    if preview is not None:
        preview["toolCalls"] = list(registry.tool_calls)
        return {
            "status": "preview_ready",
            "summary": "已生成自动化规则预览",
            "explanation": last_content or "Agent 已通过工具校验并生成规则预览，请确认后创建。",
            "toolCalls": list(registry.tool_calls),
            "preview": preview,
        }
    if last_content:
        return {
            "status": "answered",
            "summary": "Agent 回复",
            "explanation": last_content,
            "toolCalls": list(registry.tool_calls),
        }
    return {
        "status": "clarification_required",
        "summary": "需要更多信息",
        "explanation": "请补充设备、时间和要执行的动作，例如「每天 22:30 关闭客厅主灯」。",
        "toolCalls": list(registry.tool_calls),
    }


def run_agent(payload: AgentRunRequest, llm: Any = None) -> dict[str, Any]:
    """Run deterministic rule planning, then LLM tool loop, then deterministic whole-home queries."""
    try:
        deterministic = _deterministic_rule_preview(payload)
    except Exception as error:  # noqa: BLE001 - malformed natural language should not 500
        logger.warning("deterministic agent planner failed: %s", error)
        deterministic = None
    if deterministic is not None:
        return deterministic

    client = llm if llm is not None else ToolCallingLLM.from_env()
    if client is not None:
        try:
            return _run_tool_loop(payload, client)
        except HTTPError as error:
            error.close()
            logger.warning("agent model returned HTTP %s", error.code)
        except URLError as error:
            logger.warning("agent model connection failed (%s)", type(error.reason).__name__)
        except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
            logger.warning("agent model failed (%s)", type(error).__name__)

    try:
        query_result = _deterministic_query(payload)
    except Exception as error:  # noqa: BLE001 - malformed home context or query should not 500
        logger.warning("deterministic whole-home query failed: %s", error)
        query_result = None
    if query_result is not None:
        return query_result

    return {
        "status": "clarification_required",
        "summary": "需要更明确的指令",
        "explanation": (
            "我可以查询全屋状态、设备、环境、场景、自动化规则、习惯和活动日志，也可以生成自动化规则预览。"
            "例如「家里现在怎么样」或「每天 22:30 关闭客厅主灯」。"
        ),
        "toolCalls": [],
    }
