import io
import json
from datetime import datetime
from types import SimpleNamespace

import pytest

from strategy import StrategyEngine
from strategy.models import CapabilitySpec, DeviceDescriptor, UserContext


NOW = datetime(2026, 12, 24, 12)
DEVICE = DeviceDescriptor(
    "light-1", "客厅主灯", "light", "living", "客厅", True,
    (CapabilitySpec("power"), CapabilitySpec("brightness", value_type="range", minimum=0, maximum=100)),
)


@pytest.fixture
def model(monkeypatch):
    monkeypatch.setenv("SMART_HOME_LLM_API_KEY", "test-key")
    monkeypatch.setenv("SMART_HOME_LLM_BASE_URL", "https://example.invalid/v1")
    monkeypatch.setenv("SMART_HOME_LLM_MODEL", "test-model")
    result = SimpleNamespace(calls=[], proposal={"device": 0, "capability": "power", "value": True})

    def fake_open(request, *, timeout):
        result.calls.append(request)
        if result.proposal is None:
            raise TimeoutError()
        body = {"choices": [{"message": {"content": json.dumps(result.proposal)}}]}
        return io.BytesIO(json.dumps(body).encode())

    monkeypatch.setattr("strategy.llm.build_opener", lambda *_: SimpleNamespace(open=fake_open))
    return result


def understand(text, *, user=UserContext("u")):
    return StrategyEngine().butler.understand(
        text, session_id="s", user=user, devices=(DEVICE,), now=NOW
    )


def test_model_request_maps_back_to_validated_device(model):
    result = understand("能让客厅主灯亮起来吗")
    assert result.intents[0].device_id == "light-1"
    assert result.intents[0].value is True
    request = model.calls[0]
    assert request.full_url == "https://example.invalid/v1/chat/completions"
    assert request.get_header("Authorization") == "Bearer test-key"
    assert "light-1" not in request.data.decode()
    model_input = json.loads(json.loads(request.data)["messages"][1]["content"])
    assert model_input["candidates"][0]["capabilities"]["power"] == "boolean"


def test_model_cannot_override_range_or_room_permissions(model):
    model.proposal = {"device": 0, "capability": "brightness", "value": 101}
    assert not understand("客厅主灯再亮些").intents
    assert len(model.calls) == 1
    user = UserContext("u", allowed_room_ids=frozenset({"bedroom"}))
    assert not understand("客厅主灯再亮些", user=user).intents
    assert len(model.calls) == 1


def test_timeout_retains_local_result_and_known_command_skips_model(model):
    model.proposal = None
    assert understand("能让客厅主灯亮起来吗").status == "rejected"
    assert len(model.calls) == 1
    assert understand("打开客厅主灯").status == "intent_ready"
    assert len(model.calls) == 1
