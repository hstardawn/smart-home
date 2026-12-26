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
