"""Minimal tool-calling Agent orchestration for automation-rule previews."""

from __future__ import annotations

import json
import logging
import math
import os
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Iterable
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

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


def _rule_lines(
    days_label: str,
    trigger_time: str,
    device: DeviceInput,
    cap: CapabilityInput,
    value: Any,
    enabled: bool,
) -> tuple[list[str], str, str]:
    if cap.key == "power":
        if cap.value_type == "boolean":
            action_text = "开启" if value else "关闭"
        else:
            action_text = _format_value(cap, value)
    elif cap.key == "locked":
        action_text = "上锁" if value else "解锁"
    elif cap.key == "curtain" or cap.key == "openness":
        action_text = f"开合度设为 {_format_value(cap, value)}"
    else:
        action_text = f"{cap.label or cap.key}设为 {_format_value(cap, value)}"
    action_line = f"{action_text}{device.name}"
    summary = f"{days_label} {trigger_time} {action_line}"
    lines = [
        f"触发条件：{days_label} {trigger_time}",
        f"执行设备：{device.name}（{device.room_name or device.room_id}）",
        f"执行动作：{action_line}",
        f"规则状态：{'确认后启用' if enabled else '确认后创建为停用'}",
    ]
    return lines, summary, action_line


class AgentToolRegistry:
    def __init__(self, home: AgentContextInput, now: datetime) -> None:
        self.home = home
        self.now = now
        self.tool_calls: list[dict[str, Any]] = []

    def specs(self) -> list[dict[str, Any]]:
        return [
            {
                "type": "function",
                "function": {
                    "name": "get_home_summary",
                    "description": "获取当前全屋房间、设备在线数量、设备列表概览与策略配置。需要全屋概况时调用。",
                    "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "get_strategy_config",
                    "description": "读取当前策略阈值、温控与自动化配置。",
                    "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "list_devices",
                    "description": "列出或按关键字筛选家中设备及其能力。创建规则前必须先调用此工具确认 device_id。",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "query": {"type": "string", "description": "设备名称、房间或类型关键字"},
                        },
                        "additionalProperties": False,
                    },
                },
            },
            {
                "type": "function",
                "function": {
                    "name": "build_automation_preview",
                    "description": "校验设备能力并生成自动化规则预览。只有用户明确要创建规则时调用；确认后才会由 Go 控制层创建。",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string"},
                            "description": {"type": "string"},
                            "device_id": {"type": "string"},
                            "capability_key": {"type": "string"},
                            "value": {"anyOf": [{"type": "boolean"}, {"type": "number"}, {"type": "string"}]},
                            "trigger_time": {"type": "string", "pattern": "^[0-2][0-9]:[0-5][0-9]$"},
                            "days_of_week": {
                                "type": "string",
                                "description": "1,2,3,4,5,6,7 表示每天；1,2,3,4,5 表示工作日；6,7 表示周末。",
                            },
                            "enabled": {"type": "boolean", "default": True},
                        },
                        "required": ["device_id", "capability_key", "value", "trigger_time", "days_of_week"],
                        "additionalProperties": False,
                    },
                },
            },
        ]

    def call(self, name: str, arguments: dict[str, Any] | None) -> dict[str, Any]:
        args = dict(arguments or {})
        try:
            if name == "get_home_summary":
                result, summary = self._get_home_summary()
            elif name == "get_strategy_config":
                result, summary = {"config": dict(self.home.config)}, "已读取当前策略配置"
            elif name == "list_devices":
                result, summary = self._list_devices(str(args.get("query") or ""))
            elif name == "build_automation_preview":
                result, summary = self._build_automation_preview(args)
            else:
                result, summary = {"ok": False, "error": f"未知工具 {name}"}, f"未知工具 {name}"
        except Exception as error:  # noqa: BLE001 - tool errors go back to the model
            logger.warning("agent tool %s failed: %s", name, error)
            result, summary = {"ok": False, "error": str(error)}, f"工具执行失败：{error}"
        self.tool_calls.append({
            "name": name,
            "arguments": _sanitize_arguments(args),
            "summary": summary,
        })
        return result

    def _get_home_summary(self) -> tuple[dict[str, Any], str]:
        online = sum(1 for item in self.home.devices if item.online)
        rooms = [{"roomId": room.room_id, "name": room.name} for room in self.home.rooms]
        result = {
            "roomCount": len(self.home.rooms),
            "deviceCount": len(self.home.devices),
            "onlineCount": online,
            "rooms": rooms,
            "devices": [_device_public(item) for item in self.home.devices],
            "config": dict(self.home.config),
        }
        return result, f"全屋 {len(self.home.rooms)} 个房间，{len(self.home.devices)} 台设备，{online} 台在线"

    def _list_devices(self, query: str) -> tuple[dict[str, Any], str]:
        needle = query.strip().lower()
        if needle:
            devices = [
                item for item in self.home.devices
                if needle in item.name.lower()
                or needle in (item.room_name or "").lower()
                or needle in item.device_type.lower()
                or needle in (item.display_type or "").lower()
            ]
            if not devices:
                devices = list(self.home.devices)
        else:
            devices = list(self.home.devices)
        payload = [_device_public(item) for item in devices]
        return {"count": len(payload), "devices": payload}, f"已读取 {len(payload)} 台设备"

    def _build_automation_preview(self, args: dict[str, Any]) -> tuple[dict[str, Any], str]:
        device_id = str(args.get("device_id") or "").strip()
        capability_key = str(args.get("capability_key") or "").strip()
        trigger_time = str(args.get("trigger_time") or "").strip()
        enabled = bool(args.get("enabled", True))
        raw_value = args.get("value")
        if not device_id or not capability_key:
            return {"ok": False, "error": "device_id 与 capability_key 必填"}, "规则预览校验失败"
        device = next((item for item in self.home.devices if item.device_id == device_id), None)
        if device is None:
            return {"ok": False, "error": f"设备 {device_id} 不存在"}, "规则预览校验失败"
        cap = next((item for item in device.capabilities if item.key == capability_key), None)
        if cap is None:
            return {"ok": False, "error": f"{device.name} 不支持能力 {capability_key}"}, "规则预览校验失败"
        if capability_key == "locked" and raw_value is False:
            return {"ok": False, "error": "Agent 不支持创建自动解锁规则"}, "已阻止高危自动解锁规则"
        validation = _validate_value(cap, raw_value)
        if validation:
            return {"ok": False, "error": validation}, "规则预览校验失败"
        if not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", trigger_time):
            return {"ok": False, "error": "trigger_time 必须为 HH:MM"}, "规则预览校验失败"
        normalized_days = _normalize_days(str(args.get("days_of_week") or ""))
        if normalized_days is None:
            return {"ok": False, "error": "days_of_week 必须为 1-7 的逗号分隔日期"}, "规则预览校验失败"
        days_value, days_label = normalized_days
        description = _shorten(str(args.get("description") or ""), 160)
        lines, action_summary, _ = _rule_lines(days_label, trigger_time, device, cap, raw_value, enabled)
        default_name = _shorten(f"{days_label} {trigger_time} {action_summary}", 64)
        name = _shorten(str(args.get("name") or default_name), 64) or default_name
        if not description:
            description = f"由 Agent 根据请求「{name}」生成。"
        rule = {
            "name": name,
            "description": description,
            "enabled": enabled,
            "deviceId": device.device_id,
            "capabilityKey": cap.key,
            "value": raw_value,
            "actions": [{
                "deviceId": device.device_id,
                "capabilityKey": cap.key,
                "value": raw_value,
                "patch": {cap.key: raw_value},
            }],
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
            "warnings": [],
        }
        return {"ok": True, "preview": preview, "summary": f"已生成规则预览：{name}"}, f"规则预览已生成：{name}"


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

    registry = AgentToolRegistry(payload.home, payload.now or datetime.now(timezone.utc))
    registry.call("list_devices", {"query": action_text})
    device, candidates = _match_device(action_text, payload.home.devices)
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
    parsed = _parse_capability_value(device, action_text)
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
    name_base = _rule_lines(days_label, trigger_time, device, cap, value, True)[1]
    result = registry.call(
        "build_automation_preview",
        {
            "name": _shorten(name_base, 64),
            "description": _shorten(text, 160),
            "device_id": device.device_id,
            "capability_key": capability_key,
            "value": value,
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


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass(slots=True)
class ToolCallingLLM:
    base_url: str
    model: str
    api_key: str = field(repr=False)
    timeout_seconds: float = 8.0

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
            timeout = float(os.getenv("SMART_HOME_AGENT_LLM_TIMEOUT_SECONDS", "8").strip())
        except ValueError:
            timeout = 8.0
        if timeout <= 0:
            timeout = 8.0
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
    "你是灵境智居的家庭策略 Agent。只能根据工具返回的真实数据作答，禁止编造设备或状态。"
    "用户要创建自动化规则时，必须先调用 list_devices 确认设备，再调用 build_automation_preview 生成预览。"
    "规则只生成预览，不能声称已经创建。缺少时间、设备或动作时，用中文向用户追问。"
    "禁止创建自动解锁门锁的规则。回答保持简洁。"
)


def _run_tool_loop(payload: AgentRunRequest, llm: Any) -> dict[str, Any]:
    registry = AgentToolRegistry(payload.home, payload.now or datetime.now(timezone.utc))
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
    """Run deterministic rule planning first; use an LLM tool loop for open-ended requests."""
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

    return {
        "status": "clarification_required",
        "summary": "需要更明确的指令",
        "explanation": "当前未配置外部大模型，请使用可解析的规则语句，例如「每天 22:30 关闭客厅主灯」。",
        "toolCalls": [],
    }
