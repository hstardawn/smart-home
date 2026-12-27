from datetime import date, datetime, timedelta, timezone

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

from fastapi.testclient import TestClient

from strategy_service.app import create_app

NOW = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)


def test_service_health_and_openapi():
    with TestClient(create_app()) as client:
        assert client.get("/healthz").json() == {"status": "ok", "service": "strategy"}
        assert client.get("/openapi.json").status_code == 200


def test_internal_token_guard(monkeypatch):
    monkeypatch.setenv("STRATEGY_SERVICE_TOKEN", "test-token")
    with TestClient(create_app()) as client:
        assert client.get("/healthz").status_code == 200
        response = client.post("/internal/v1/temperature/evaluate", json={})
        assert response.status_code == 401
        response = client.post(
            "/internal/v1/temperature/evaluate",
            headers={"X-Internal-Token": "test-token"},
            json={
                "reading": {
                    "season": "summer",
                    "indoor_temperature": 32,
                    "outdoor_temperature": 34,
                    "indoor_humidity": 75,
                    "outdoor_humidity": 60,
                },
                "now": NOW.isoformat(),
            },
        )
        assert response.status_code == 200


def test_temperature_evaluate():
    with TestClient(create_app()) as client:
        response = client.post(
            "/internal/v1/temperature/evaluate",
            json={
                "reading": {
                    "season": "summer",
                    "indoor_temperature": 32,
                    "outdoor_temperature": 34,
                    "indoor_humidity": 75,
                    "outdoor_humidity": 60,
                },
                "state": {"is_running": False, "mode": "off"},
                "now": NOW.isoformat(),
            },
        )
    assert response.status_code == 200
    decision = response.json()["decision"]
    assert decision["action"] == "start"
    assert decision["mode"] == "cool"
    assert decision["targetTemperature"] == 26.0
    assert (decision["hysteresisLower"], decision["hysteresisUpper"]) == (25.5, 26.5)


def test_dialogue_parse_two_turns():
    devices = [
        {
            "device_id": "dev-ac-living",
            "name": "客厅空调",
            "device_type": "ac",
            "room_id": "room-living",
            "room_name": "客厅",
            "online": True,
            "state": {"power": False, "targetTemp": 26},
            "capabilities": [
                {"key": "power", "type": "boolean"},
                {
                    "key": "targetTemp",
                    "type": "range",
                    "min": 16,
                    "max": 30,
                    "step": 0.5,
                },
            ],
        }
    ]
    base = {
        "session_id": "session-1",
        "user": {"user_id": "u-1", "role": "member", "allowed_room_ids": ["room-living"]},
        "devices": devices,
        "now": NOW.isoformat(),
    }
    with TestClient(create_app()) as client:
        first = client.post("/internal/v1/nl/parse", json={"text": "打开客厅空调", **base})
        second = client.post("/internal/v1/nl/parse", json={"text": "再调低一点", **base})
    assert first.status_code == 200
    assert first.json()["status"] == "intent_ready"
    assert first.json()["intents"][0]["capabilityKey"] == "power"
    assert first.json()["intents"][0]["value"] is True
    assert second.status_code == 200
    assert second.json()["status"] == "intent_ready"
    assert second.json()["intents"][0]["capabilityKey"] == "targetTemp"
    assert second.json()["intents"][0]["value"] == 25.5


def test_environment_evaluate():
    with TestClient(create_app()) as client:
        response = client.post(
            "/internal/v1/environment/evaluate",
            json={
                "snapshot": {
                    "room_id": "room-living",
                    "captured_at": NOW.isoformat(),
                    "occupied": True,
                    "illuminance_lux": 40,
                    "humidity_percent": 80,
                    "illuminance_online": True,
                    "humidity_online": True,
                },
                "bindings": {
                    "light_id": "dev-light-living",
                    "dehumidifier_id": "dev-humidifier",
                },
            },
        )
    assert response.status_code == 200
    data = response.json()
    assert any(item["deviceId"] == "dev-light-living" and item["capabilityKey"] == "power" for item in data["intents"])
    assert any(item["deviceId"] == "dev-humidifier" and item["value"] is True for item in data["intents"])


def test_scene_plan_and_arbitration():
    with TestClient(create_app()) as client:
        scene = client.post(
            "/internal/v1/scene/plan",
            json={
                "scene_id": "home",
                "bindings": {
                    "entry_light_id": "entry-light",
                    "living_light_id": "living-light",
                    "curtain_id": "curtain",
                    "climate_id": "ac",
                },
                "climate_decision": {
                    "action": "start",
                    "mode": "cool",
                    "target_temperature": 26,
                    "hysteresis_lower": 25.5,
                    "hysteresis_upper": 26.5,
                    "explanation": "夏季动态温控",
                },
                "daylight": True,
                "now": NOW.isoformat(),
            },
        )
        arbitration = client.post(
            "/internal/v1/intents/arbitrate",
            json={
                "now": NOW.isoformat(),
                "overrides": [
                    {
                        "device_id": "light",
                        "capability": "brightness",
                        "user_id": "u-1",
                        "started_at": NOW.isoformat(),
                        "expires_at": (NOW + timedelta(minutes=30)).isoformat(),
                    }
                ],
                "intents": [
                    {
                        "device_id": "light",
                        "capability": "brightness",
                        "value": 30,
                        "priority": 3,
                        "source": "environment",
                        "reason": "low light",
                    },
                    {
                        "device_id": "light",
                        "capability": "brightness",
                        "value": 40,
                        "priority": 0,
                        "source": "safety",
                        "reason": "safety",
                    },
                ],
            },
        )
    assert scene.status_code == 200
    assert any(item["deviceId"] == "ac" and item["capabilityKey"] == "targetTemp" and item["value"] == 26 for item in scene.json()["intents"])
    assert any(item["delaySeconds"] > 0 for item in scene.json()["intents"])
    assert arbitration.status_code == 200
    assert len(arbitration.json()["approved"]) == 1
    assert arbitration.json()["approved"][0]["priority"] == 0
    assert len(arbitration.json()["rejected"]) == 1


def test_habit_analyze_and_override_lifecycle():
    dates = [date(2026, 12, 1) + timedelta(days=index) for index in range(10)]
    records = [
        {
            "user_id": "u-1",
            "device_id": "dev-light-living",
            "capability": "brightness",
            "value": 35,
            "occurred_at": datetime(2026, 12, 1 + index, 21, 0, tzinfo=timezone.utc).isoformat(),
        }
        for index in range(7)
    ]
    with TestClient(create_app()) as client:
        habit = client.post(
            "/internal/v1/habits/analyze",
            json={
                "user_id": "u-1",
                "records": records,
                "observation_dates": [item.isoformat() for item in dates],
                "now": datetime(2026, 12, 12, tzinfo=timezone.utc).isoformat(),
            },
        )
        begun = client.post(
            "/internal/v1/overrides/begin",
            json={
                "device_id": "dev-light-living",
                "user_id": "u-1",
                "capability": "brightness",
                "now": NOW.isoformat(),
            },
        )
        listing = client.get("/internal/v1/overrides", params={"at": NOW.isoformat()})
    assert habit.status_code == 200
    assert len(habit.json()["suggestions"]) == 1
    assert habit.json()["suggestions"][0]["coveredDays"] == 7
    assert habit.json()["suggestions"][0]["observationDays"] == 10
    assert begun.status_code == 200
    assert begun.json()["override"]["capability"] == "brightness"
    assert any(item["deviceId"] == "dev-light-living" for item in listing.json()["overrides"])


def test_dialogue_context_seed_and_confirmation_target():
    devices = [
        {
            "device_id": "dev-ac-living",
            "name": "客厅空调",
            "device_type": "ac",
            "room_id": "room-living",
            "room_name": "客厅",
            "online": True,
            "state": {"power": True, "targetTemp": 26},
            "capabilities": [
                {"key": "power", "type": "boolean"},
                {"key": "targetTemp", "type": "range", "min": 16, "max": 30, "step": 0.5},
            ],
        },
        {
            "device_id": "dev-lock-front",
            "name": "入户门锁",
            "device_type": "lock",
            "room_id": "room-entry",
            "room_name": "玄关",
            "online": True,
            "state": {"locked": True},
            "capabilities": [{"key": "locked", "type": "boolean"}],
        },
    ]
    base = {
        "session_id": "seeded-session",
        "user": {"user_id": "u-seed", "role": "member", "allowed_room_ids": []},
        "devices": devices,
        "rooms": [{"room_id": "room-living", "name": "客厅"}],
        "now": NOW.isoformat(),
        "context": {"device_id": "dev-ac-living", "capability_key": "targetTemp", "value": 26},
    }
    with TestClient(create_app()) as client:
        relative = client.post("/internal/v1/nl/parse", json={"text": "再调低一点", **base})
        unlock = client.post("/internal/v1/nl/parse", json={"text": "解锁入户门锁", **base})
    assert relative.status_code == 200
    assert relative.json()["status"] == "intent_ready"
    assert relative.json()["intents"][0]["value"] == 25.5
    assert unlock.status_code == 200
    assert unlock.json()["status"] == "confirmation_required"
    assert unlock.json()["confirmationRequired"] is True
    assert unlock.json()["targetDeviceId"] == "dev-lock-front"
    assert unlock.json()["targetCapability"] == "locked"
    assert unlock.json()["targetValue"] is False


AGENT_DEVICES = [
    {
        "device_id": "dev-light-living",
        "name": "客厅主灯",
        "device_type": "light",
        "display_type": "智能调光",
        "room_id": "room-living",
        "room_name": "客厅",
        "online": True,
        "state": {"power": True, "brightness": 60},
        "capabilities": [
            {"key": "power", "label": "开关", "type": "boolean"},
            {"key": "brightness", "label": "亮度", "unit": "%", "type": "range", "min": 1, "max": 100, "step": 1},
        ],
    },
    {
        "device_id": "dev-curtain-living",
        "name": "客厅纱帘",
        "device_type": "curtain",
        "display_type": "智能窗帘",
        "room_id": "room-living",
        "room_name": "客厅",
        "online": True,
        "state": {"openness": 0},
        "capabilities": [
            {"key": "openness", "label": "开合度", "unit": "%", "type": "range", "min": 0, "max": 100, "step": 1},
        ],
    },
    {
        "device_id": "dev-lock-front",
        "name": "入户门锁",
        "device_type": "lock",
        "display_type": "智能门锁",
        "room_id": "room-living",
        "room_name": "客厅",
        "online": True,
        "state": {"locked": True},
        "capabilities": [{"key": "locked", "label": "门锁", "type": "boolean"}],
    },
]


def _agent_payload(text):
    return {
        "text": text,
        "session_id": "agent-session",
        "user": {"user_id": "1", "role": "admin", "allowed_room_ids": []},
        "home": {
            "rooms": [{"room_id": "room-living", "name": "客厅"}],
            "devices": AGENT_DEVICES,
            "config": {"summerTargetTemp": 26, "highHumidity": 70},
        },
        "now": NOW.isoformat(),
    }


class _FakeAgentLLM:
    def __init__(self):
        self.calls = []
        self.messages_seen = []

    def chat(self, messages, tools):
        self.calls.append(tools)
        self.messages_seen.append(messages.copy())
        if len(self.calls) == 1:
            return {
                "role": "assistant",
                "content": "",
                "tool_calls": [{
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "list_devices", "arguments": '{"query":"客厅主灯"}'},
                }],
            }
        if len(self.calls) == 2:
            return {
                "role": "assistant",
                "content": "",
                "tool_calls": [{
                    "id": "call-2",
                    "type": "function",
                    "function": {
                        "name": "build_automation_preview",
                        "arguments": (
                            '{"device_id":"dev-light-living","capability_key":"power","value":false,'
                            '"trigger_time":"22:15","days_of_week":"1,2,3,4,5","enabled":true}'
                        ),
                    },
                }],
            }
        return {"role": "assistant", "content": "已准备好夜间关闭客厅主灯的规则预览。"}


def test_agent_rule_preview_without_llm(monkeypatch):
    monkeypatch.delenv("SMART_HOME_LLM_API_KEY", raising=False)
    with TestClient(create_app()) as client:
        response = client.post("/internal/v1/agent/run", json=_agent_payload("每天晚上 10 点半关闭客厅主灯"))
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "preview_ready"
    rule = data["preview"]["rule"]
    assert rule["deviceId"] == "dev-light-living"
    assert rule["capabilityKey"] == "power"
    assert rule["value"] is False
    assert rule["triggerTime"] == "22:30"
    assert rule["daysOfWeek"] == "1,2,3,4,5,6,7"
    assert [item["name"] for item in data["toolCalls"]] == ["list_devices", "build_automation_preview"]
    assert "关闭客厅主灯" in data["preview"]["lines"][2]
    assert "每天 22:30" in data["preview"]["lines"][0]


def test_agent_multi_action_rule_preview(monkeypatch):
    monkeypatch.delenv("SMART_HOME_LLM_API_KEY", raising=False)
    with TestClient(create_app()) as client:
        response = client.post(
            "/internal/v1/agent/run",
            json=_agent_payload("每天晚上 10 点半关闭客厅主灯并拉开客厅纱帘"),
        )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "preview_ready"
    rule = data["preview"]["rule"]
    assert len(rule["actions"]) == 2
    assert rule["actions"][0]["deviceId"] == "dev-light-living"
    assert rule["actions"][0]["capabilityKey"] == "power"
    assert rule["actions"][0]["value"] is False
    assert rule["actions"][1]["deviceId"] == "dev-curtain-living"
    assert rule["actions"][1]["capabilityKey"] == "openness"
    assert rule["actions"][1]["value"] == 100
    assert len([line for line in data["preview"]["lines"] if line.startswith(("1.", "2."))]) == 2


def test_agent_llm_tool_loop_calls_tools_and_returns_preview():
    fake = _FakeAgentLLM()
    with TestClient(create_app(agent_llm=fake)) as client:
        response = client.post("/internal/v1/agent/run", json=_agent_payload("帮我安排一个夜间关闭主灯的动作"))
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "preview_ready"
    assert data["preview"]["rule"]["triggerTime"] == "22:15"
    assert data["preview"]["rule"]["daysOfWeek"] == "1,2,3,4,5"
    assert [item["name"] for item in data["toolCalls"]] == ["list_devices", "build_automation_preview"]
    assert len(fake.calls) == 3
    assert fake.calls[0][0]["function"]["name"] == "get_home_summary"
    tool_messages = [item for item in fake.messages_seen[-1] if item.get("role") == "tool"]
    assert len(tool_messages) == 2
    assert '"deviceId": "dev-light-living"' in tool_messages[0]["content"]


def test_agent_rejects_out_of_range_and_auto_unlock(monkeypatch):
    monkeypatch.delenv("SMART_HOME_LLM_API_KEY", raising=False)
    with TestClient(create_app()) as client:
        invalid = client.post("/internal/v1/agent/run", json=_agent_payload("每天 22:00 把客厅主灯亮度调到 200%"))
        unlock = client.post("/internal/v1/agent/run", json=_agent_payload("每天 23:00 解锁入户门锁"))
        unknown = client.post("/internal/v1/agent/run", json=_agent_payload("每天 22:00 关闭不存在的设备"))
    assert invalid.status_code == 200
    assert invalid.json()["status"] == "rejected"
    assert "上限" in invalid.json()["explanation"] or "范围" in invalid.json()["explanation"]
    assert unlock.status_code == 200
    assert unlock.json()["status"] == "rejected"
    assert "自动解锁" in unlock.json()["explanation"]
    assert unknown.status_code == 200
    assert unknown.json()["status"] == "clarification_required"


def _expanded_agent_payload(text, role="admin"):
    import copy
    devices = copy.deepcopy(AGENT_DEVICES)
    devices[0]["manual_overrides"] = [{
        "capabilityKey": "brightness",
        "active": True,
        "expiresAt": "2026-12-17T13:00:00+00:00",
        "reason": "用户手动控制",
    }]
    devices.append({
        "device_id": "dev-ac-living",
        "name": "客厅空调",
        "device_type": "ac",
        "display_type": "恒温空调",
        "room_id": "room-living",
        "room_name": "客厅",
        "online": True,
        "state": {"power": True, "mode": "cool", "targetTemp": 26, "ambientTemp": 32},
        "capabilities": [
            {"key": "power", "label": "开关", "type": "boolean"},
            {"key": "targetTemp", "label": "目标温度", "unit": "°C", "type": "range", "min": 16, "max": 30, "step": 0.5},
            {"key": "mode", "label": "模式", "type": "enum", "options": ["cool", "heat", "dry", "fan"]},
        ],
    })
    records = []
    for day in range(9, 15):
        records.append({
            "deviceId": "dev-light-living",
            "deviceName": "客厅主灯",
            "capabilityKey": "brightness",
            "value": 35,
            "success": True,
            "createdAt": f"2026-12-{day:02d}T21:00:00+00:00",
        })
    return {
        "text": text,
        "session_id": "agent-expanded",
        "user": {"user_id": "1", "role": role, "allowed_room_ids": []},
        "home": {
            "rooms": [{"room_id": "room-living", "name": "客厅"}],
            "devices": devices,
            "config": {
                "summerTargetTemp": 26, "winterTargetTemp": 20, "transitionTargetTemp": 24,
                "hysteresis": 1, "highHumidity": 70, "lowIlluminance": 120,
                "manualOverrideMinutes": 30, "minCompressorOnMinutes": 5,
                "minCompressorOffMinutes": 3, "targetUpdateMinutes": 10,
            },
            "furniture": [
                {"id": "f-light", "name": "客厅主灯", "category": "light", "roomId": "room-living"},
                {"id": "f-sofa", "name": "原木沙发", "category": "sofa", "roomId": "room-living"},
            ],
            "environment": [{
                "roomId": "room-living", "temperature": 32, "humidity": 75,
                "illuminance": 30, "occupancy": True, "presence": True,
                "sensorOnline": True, "updatedAt": "2026-12-17T11:55:00+00:00",
            }],
            "scenes": [{
                "id": "away", "name": "离家模式", "description": "全屋关闭",
                "actions": [{"deviceId": "dev-light-living", "capabilityKey": "power", "value": False}],
            }],
            "automations": [{
                "name": "夜间关灯", "deviceId": "dev-light-living", "capabilityKey": "power",
                "value": False, "triggerTime": "22:00", "daysOfWeek": "1,2,3,4,5,6,7", "enabled": True,
            }],
            "suggestions": [{
                "id": "habit-1", "title": "客厅主灯自动控制建议", "description": "21:00 调暗",
                "reason": "覆盖率 70%", "confidence": 0.7, "coverageRate": 0.7, "status": "pending",
            }],
            "activity": [
                {"title": "手动关闭客厅主灯", "detail": "power=false", "createdAt": "2026-12-17T11:40:00+00:00"},
            ],
            "operation_logs": records,
            "history": {
                "dev-light-living": {
                    "deviceId": "dev-light-living", "metricLabel": "亮度", "unit": "%",
                    "points": [{"t": "2026-12-17T11:00:00Z", "value": 60}, {"t": "2026-12-17T11:30:00Z", "value": 50}],
                }
            },
            "dashboard": {
                "home": {"roomCount": 1, "deviceCount": 4, "onlineCount": 4, "activeDeviceCount": 2,
                         "temperatureAvg": 32, "humidityAvg": 75},
                "alerts": [{"id": "env-temp", "severity": "critical", "title": "室内温度过高",
                            "detail": "客厅当前温度 32.0°C，高于安全阈值 38.0°C", "roomId": "room-living"}],
            },
        },
        "now": NOW.isoformat(),
    }


def test_agent_whole_home_queries_without_llm(monkeypatch):
    monkeypatch.delenv("SMART_HOME_LLM_API_KEY", raising=False)
    cases = [
        ("家里现在怎么样", "全屋", {"get_home_summary", "get_environment"}),
        ("客厅现在温度和湿度怎么样", "环境读数", {"get_environment"}),
        ("客厅主灯的历史曲线", "历史", {"get_device_history"}),
        ("有哪些场景", "场景", {"list_scenes"}),
        ("有哪些自动化规则", "自动化规则", {"list_automations"}),
        ("有什么习惯建议", "习惯建议", {"list_habit_suggestions"}),
        ("最近有什么活动", "最近活动", {"get_recent_activity"}),
        ("当前策略阈值是什么", "策略配置", {"get_strategy_config"}),
        ("房间里有什么家具", "户型与家具", {"list_rooms", "list_furniture"}),
    ]
    with TestClient(create_app(agent_llm=None)) as client:
        for text, expected_summary, expected_tools in cases:
            response = client.post("/internal/v1/agent/run", json=_expanded_agent_payload(text))
            assert response.status_code == 200, text
            data = response.json()
            assert data["status"] == "answered", (text, data)
            assert expected_summary in data["summary"], (text, data)
            names = {call["name"] for call in data["toolCalls"]}
            assert expected_tools.issubset(names), (text, names)


def test_agent_diagnosis_uses_alerts_environment_and_manual_overrides(monkeypatch):
    monkeypatch.delenv("SMART_HOME_LLM_API_KEY", raising=False)
    with TestClient(create_app(agent_llm=None)) as client:
        response = client.post("/internal/v1/agent/run", json=_expanded_agent_payload("客厅为什么这么热"))
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "answered"
    assert "全屋诊断" in data["summary"]
    assert "室温偏高" in data["explanation"]
    assert "手动接管" in data["explanation"]
    names = {call["name"] for call in data["toolCalls"]}
    assert {"get_home_summary", "get_environment", "get_manual_overrides", "get_strategy_config"}.issubset(names)


def test_agent_guest_scene_and_automation_queries_denied(monkeypatch):
    monkeypatch.delenv("SMART_HOME_LLM_API_KEY", raising=False)
    with TestClient(create_app(agent_llm=None)) as client:
        scenes = client.post("/internal/v1/agent/run", json=_expanded_agent_payload("有哪些场景", role="guest"))
        rules = client.post("/internal/v1/agent/run", json=_expanded_agent_payload("有哪些自动化规则", role="guest"))
    assert scenes.json()["status"] == "rejected"
    assert "访客" in scenes.json()["explanation"]
    assert rules.json()["status"] == "rejected"
    assert "管理员" in rules.json()["explanation"]


def test_expanded_registry_covers_all_home_strategy_tools():
    from strategy_service.agent import AgentToolRegistry
    from strategy_service.schemas import AgentContextInput, UserContextInput

    payload = _expanded_agent_payload("测试")
    home = AgentContextInput.model_validate(payload["home"])
    user = UserContextInput.model_validate(payload["user"])
    registry = AgentToolRegistry(home, NOW, user=user)
    tool_names = {item["function"]["name"] for item in registry.specs()}
    required = {
        "get_home_summary", "list_rooms", "list_furniture", "list_devices", "get_device_state",
        "get_device_history", "get_environment", "get_strategy_config", "list_scenes",
        "list_automations", "list_habit_suggestions", "get_recent_activity", "analyze_habits",
        "get_manual_overrides", "evaluate_temperature", "evaluate_environment", "plan_scene",
        "arbitrate_intents", "build_automation_preview",
    }
    assert required.issubset(tool_names)

    temp = registry.call("evaluate_temperature", {"room_id": "room-living", "season": "summer"})
    assert temp["decision"]["mode"] == "cool"
    assert temp["decision"]["targetTemperature"] == 26.0
    env = registry.call("evaluate_environment", {"room_id": "room-living"})
    assert any(item["deviceId"] == "dev-light-living" for item in env["intents"])
    scene = registry.call("plan_scene", {"scene_id": "away"})
    assert any(item["capabilityKey"] == "locked" and item["value"] is True for item in scene["intents"])
    arb = registry.call("arbitrate_intents", {"intents": [
        {"device_id": "dev-light-living", "capability": "brightness", "value": 20, "priority": 3, "source": "environment"},
        {"device_id": "dev-light-living", "capability": "brightness", "value": 40, "priority": 1, "source": "manual"},
    ]})
    assert len(arb["approved"]) == 1 and arb["approved"][0]["priority"] == 1
    assert len(arb["rejected"]) == 1
    habits = registry.call("analyze_habits", {})
    assert len(habits["suggestions"]) >= 1
    overrides = registry.call("get_manual_overrides", {})
    assert len(overrides["overrides"]) == 1
    multi = registry.call("build_automation_preview", {
        "trigger_time": "22:00",
        "days_of_week": "daily",
        "actions": [
            {"device_id": "dev-light-living", "capability_key": "power", "value": False},
            {"device_id": "dev-curtain-living", "capability_key": "openness", "value": 100},
        ],
    })
    assert multi["ok"] is True and len(multi["preview"]["rule"]["actions"]) == 2
