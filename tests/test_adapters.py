from datetime import date, datetime, timedelta

import pytest

from strategy.adapters import (
    automation_rule_to_dto,
    device_descriptor_from_dto,
    dialogue_result_to_response,
    intent_to_command_request,
    manual_override_to_dto,
    scene_plan_to_response,
    suggestion_to_card,
)
from strategy.butler import SmartButler
from strategy.dialogue import DialogueResult
from strategy.habit import OperationRecord
from strategy.manual_override import ManualOverrideManager
from strategy.models import DeviceIntent, IntentPriority, IntentSource, UserContext
from strategy.scene import SceneBindings, SceneContext, ScenePlanner


NOW = datetime(2026, 12, 17, 12)


DEVICE_DTOS = (
    {
        "deviceId": "light-living",
        "name": "客厅主灯",
        "deviceType": "light",
        "roomId": "living",
        "online": True,
        "stateVersion": 1,
        "updatedAt": NOW.isoformat(),
        "state": {"power": False, "brightness": 80},
        "capabilities": [
            {"key": "power", "label": "开关", "type": "boolean", "writable": True},
            {
                "key": "brightness",
                "label": "亮度",
                "type": "range",
                "min": 0,
                "max": 100,
                "step": 10,
                "writable": True,
            },
        ],
        "manualOverrides": [],
    },
    {
        "deviceId": "light-bedroom",
        "name": "卧室灯",
        "deviceType": "light",
        "roomId": "bedroom",
        "online": True,
        "stateVersion": 1,
        "updatedAt": NOW.isoformat(),
        "state": {"power": False},
        "capabilities": [
            {"key": "power", "label": "开关", "type": "boolean", "writable": True}
        ],
        "manualOverrides": [],
    },
)


def descriptors():
    names = {"living": "客厅", "bedroom": "卧室"}
    return tuple(device_descriptor_from_dto(item, room_names=names) for item in DEVICE_DTOS)


def test_device_dto_converts_capability_metadata():
    device = descriptors()[0]
    brightness = device.capability("brightness")
    assert device.room_name == "客厅"
    assert brightness is not None
    assert (brightness.minimum, brightness.maximum, brightness.step) == (0, 100, 10)


def test_intent_maps_to_frontend_command_request():
    intent = DeviceIntent(
        "light-living",
        "power",
        True,
        IntentPriority.P1_MANUAL,
        IntentSource.MANUAL,
        "用户操作",
    )
    assert intent_to_command_request(intent, request_id="req-1") == {
        "requestId": "req-1",
        "deviceId": "light-living",
        "capabilityKey": "power",
        "value": True,
    }


def test_manual_override_maps_to_embedded_frontend_shape():
    record = ManualOverrideManager().acquire(
        "light-living", user_id="u", capability="brightness", now=NOW
    )
    payload = manual_override_to_dto(record, now=NOW)
    assert payload["capabilityKey"] == "brightness"
    assert payload["active"] is True
    assert payload["expiresAt"]


def test_ambiguity_maps_to_frontend_options():
    result = SmartButler().understand(
        "打开灯",
        session_id="session-1",
        user=UserContext("u"),
        devices=descriptors(),
        now=NOW,
    )
    payload = dialogue_result_to_response(result, request_id="nl-1")
    assert payload["status"] == "ambiguous"
    assert len(payload["ambiguityOptions"]) == 2
    assert payload["ambiguityOptions"][0]["commandText"].startswith("打开")


def test_intent_ready_requires_real_controller_receipt():
    result = DialogueResult("intent_ready", "已理解", "等待执行")
    with pytest.raises(ValueError):
        dialogue_result_to_response(result, request_id="nl-1")
    payload = dialogue_result_to_response(result, request_id="nl-1", executed=True)
    assert payload["status"] == "executed"


def test_confirmation_payload_must_be_issued_by_backend():
    result = DialogueResult(
        "confirmation_required", "请求解锁", "需要确认", confirmation_required=True
    )
    with pytest.raises(ValueError):
        dialogue_result_to_response(result, request_id="nl-2")
    confirmation = {
        "confirmationToken": "token",
        "riskLevel": "critical",
        "title": "确认解锁",
        "description": "请确认门外环境安全",
        "affectedDevices": ["入户门锁"],
        "expiresAt": (NOW + timedelta(minutes=1)).isoformat(),
    }
    payload = dialogue_result_to_response(
        result, request_id="nl-2", confirmation=confirmation
    )
    assert payload["confirmation"]["confirmationToken"] == "token"


def test_suggestion_card_and_acceptance_rule_match_frontend_contract():
    butler = SmartButler()
    observation_dates = [date(2026, 12, 1) + timedelta(days=i) for i in range(10)]
    records = [
        OperationRecord(
            "u",
            "light-bedroom",
            "power",
            False,
            datetime(2026, 12, 1 + i, 22, 30),
        )
        for i in range(7)
    ]
    suggestion = butler.generate_suggestions(
        user_id="u", records=records, observation_dates=observation_dates, now=NOW
    )[0]
    card = suggestion_to_card(suggestion)
    assert card["status"] == "pending"
    assert card["confidence"] == pytest.approx(0.7)

    accepted, proposal = butler.act_on_suggestion(
        user_id="u",
        suggestion_id=suggestion.suggestion_id,
        action="accept",
        now=NOW,
    )
    assert suggestion_to_card(accepted)["status"] == "accepted"
    assert proposal is not None
    rule = automation_rule_to_dto(proposal)
    assert rule["trigger"] == {"type": "daily_time", "time": "22:30"}
    assert rule["enabled"] is False


def test_frontend_dismiss_maps_to_internal_rejection():
    butler = SmartButler()
    observation_dates = [date(2026, 12, 1) + timedelta(days=i) for i in range(3)]
    records = [
        OperationRecord("u", "light", "power", False, datetime(2026, 12, 1 + i, 23))
        for i in range(3)
    ]
    suggestion = butler.generate_suggestions(
        user_id="u", records=records, observation_dates=observation_dates, now=NOW
    )[0]
    dismissed, proposal = butler.act_on_suggestion(
        user_id="u", suggestion_id=suggestion.suggestion_id, action="dismiss", now=NOW
    )
    assert suggestion_to_card(dismissed)["status"] == "dismissed"
    assert proposal is None


def test_scene_response_matches_current_frontend_minimum_contract():
    plan = ScenePlanner().plan(
        "home", SceneContext(SceneBindings(living_light_id="light"), now=NOW)
    )
    assert scene_plan_to_response(plan, accepted=True) == {
        "sceneId": "home",
        "accepted": True,
    }
