import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

from fastapi.testclient import TestClient

from strategy_demo.app import create_app


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("SMART_HOME_LLM_API_KEY", raising=False)
    with TestClient(create_app()) as test_client:
        yield test_client


def test_frontend_startup_contract(client):
    assert client.get("/health").json() == {"status": "ok"}
    floorplan = client.get("/api/floorplan").json()
    snapshot = client.get("/api/devices/snapshot").json()
    assert {item["deviceId"] for item in floorplan["furniture"]} == {
        item["deviceId"] for item in snapshot["devices"]
    }
    assert client.get("/api/butler/suggestions").json() == []


def test_two_turn_request_updates_snapshot_and_websocket(client):
    with client.websocket_connect("/ws/state") as socket:
        first = client.post("/api/nl/command", json={"text": "打开客厅空调"})
        assert first.json()["status"] == "executed"
        assert socket.receive_json()["patch"] == {"power": True}
        follow_up = client.post("/api/nl/command", json={"text": "再调低一点"})
        assert follow_up.json()["status"] == "executed"
        delta = socket.receive_json()
        assert delta["patch"] == {"targetTemp": 25.5}
        assert any(item["capabilityKey"] == "targetTemp" for item in delta["manualOverrides"])
        snapshot = client.get("/api/devices/snapshot").json()
        assert snapshot["snapshotVersion"] == delta["stateVersion"]
        ac = next(item for item in snapshot["devices"] if item["deviceType"] == "ac")
        assert ac["state"] == {"power": True, "targetTemp": 25.5}


def test_invalid_command_leaves_state_untouched(client):
    result = client.post("/api/nl/command", json={"text": "客厅空调调到100度"})
    assert result.json()["status"] == "rejected"
    assert client.get("/api/devices/snapshot").json()["snapshotVersion"] == 0


def test_model_candidate_reaches_the_simulator(monkeypatch):
    calls = []

    def parse(self, command, candidates):
        calls.append(command)
        index = next(item["device"] for item in candidates if item["name"] == "客厅主灯")
        return index, "power", True

    monkeypatch.setenv("SMART_HOME_LLM_API_KEY", "test-key")
    monkeypatch.setenv("SMART_HOME_LLM_BASE_URL", "https://example.invalid")
    monkeypatch.setattr("strategy.llm.ChatCommandParser.parse", parse)
    with TestClient(create_app()) as client:
        command = "能让客厅主灯亮起来吗"
        result = client.post("/api/nl/command", json={"text": command})
        assert calls == [command]
        assert result.json()["status"] == "executed"
        light, *_ = client.get("/api/devices/snapshot").json()["devices"]
        assert light["state"]["power"] is True
