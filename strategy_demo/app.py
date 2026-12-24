"""为现有前端提供智能管家联调所需的 FastAPI 接口。"""

import asyncio
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import FastAPI, Request, Response, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from strategy import StrategyEngine
from strategy.adapters import (
    device_descriptor_from_dto,
    dialogue_result_to_response,
    manual_override_to_dto,
    suggestion_to_card,
)
from strategy.models import UserContext


class NaturalLanguageRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)


def _now():
    return datetime.now(timezone.utc)


def _demo_devices():
    power = {"key": "power", "label": "开关", "type": "boolean"}
    return [
        {
            "deviceId": "dev-light-living", "name": "客厅主灯", "deviceType": "light",
            "roomId": "room-living", "online": True, "stateVersion": 0,
            "updatedAt": _now().isoformat(), "state": {"power": False},
            "capabilities": [power], "manualOverrides": [],
        },
        {
            "deviceId": "dev-ac-living", "name": "客厅空调", "deviceType": "ac",
            "roomId": "room-living", "online": True, "stateVersion": 0,
            "updatedAt": _now().isoformat(), "state": {"power": False, "targetTemp": 26},
            "capabilities": [
                power,
                {"key": "targetTemp", "label": "目标温度", "type": "range",
                 "min": 16, "max": 30, "step": 0.5, "unit": "°C"},
            ],
            "manualOverrides": [],
        },
    ]


def create_app(engine: StrategyEngine | None = None) -> FastAPI:
    app = FastAPI(title="智能家居策略联调")
    engine = engine or StrategyEngine()
    devices = {device["deviceId"]: device for device in _demo_devices()}
    room_names = {"room-living": "客厅"}
    version = 0
    subscribers: set[asyncio.Queue] = set()
    dialogue_lock = asyncio.Lock()

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    @app.get("/api/floorplan")
    async def floorplan():
        return {
            "schemaVersion": 1, "floorplanVersion": 1, "unit": "m",
            "rooms": [{"id": "room-living", "name": "客厅",
                       "bounds": {"minX": -3, "maxX": 3, "minZ": -2, "maxZ": 2}}],
            "furniture": [
                {"id": "demo-light", "name": "客厅主灯", "category": "light",
                 "roomId": "room-living", "deviceId": "dev-light-living",
                 "position": [0, 0, 0], "rotationY": 0, "dimensions": [0.5, 0.3, 0.5]},
                {"id": "demo-ac", "name": "客厅空调", "category": "ac",
                 "roomId": "room-living", "deviceId": "dev-ac-living",
                 "position": [2, 0, 0], "rotationY": 0, "dimensions": [0.8, 0.4, 0.3]},
            ],
        }

    @app.get("/api/devices/snapshot")
    async def device_snapshot():
        now = _now()
        active = engine.overrides.snapshot(now=now)
        return {
            "snapshotVersion": version,
            "generatedAt": now.isoformat(),
            "devices": [
                {**device, "manualOverrides": [
                    manual_override_to_dto(item, now=now)
                    for item in active if item.device_id == device["deviceId"]
                ]}
                for device in devices.values()
            ],
        }

    @app.post("/api/nl/command")
    async def natural_language(body: NaturalLanguageRequest, request: Request, response: Response):
        nonlocal version
        request_id = uuid4().hex
        session_id = request.cookies.get("smart_home_demo_session")
        if not session_id or len(session_id) != 32 or not all(c in "0123456789abcdef" for c in session_id):
            session_id = uuid4().hex
            response.set_cookie("smart_home_demo_session", session_id, httponly=True, samesite="strict")
        async with dialogue_lock:
            descriptors = [
                device_descriptor_from_dto(device, room_names=room_names)
                for device in devices.values()
            ]
            now = _now()
            result = await asyncio.to_thread(
                engine.butler.understand, body.text, session_id=session_id,
                user=UserContext(session_id), devices=descriptors, now=now,
            )
            if result.confirmation_required:
                return {"requestId": request_id, "status": "rejected",
                        "summary": result.summary, "explanation": "联调服务尚未启用高风险确认。"}
            if result.status != "intent_ready":
                return dialogue_result_to_response(result, request_id=request_id)
            decision = engine.arbitrate(result.intents, now=now)
            if decision.rejected or not decision.approved:
                return dialogue_result_to_response(
                    result, request_id=request_id, execution_error="控制意图未通过仲裁。"
                )
            for intent in decision.approved:
                device = devices[intent.device_id]
                engine.begin_manual_override(
                    intent.device_id, capability=intent.capability, user_id=session_id, now=now
                )
                version += 1
                patch = {intent.capability: intent.value}
                device["state"].update(patch)
                device["stateVersion"] = version
                device["updatedAt"] = now.isoformat()
                event = {
                    "type": "device_state_delta", "deviceId": intent.device_id,
                    "patch": patch, "stateVersion": version, "updatedAt": device["updatedAt"],
                    "manualOverrides": [
                        manual_override_to_dto(item, now=now)
                        for item in engine.overrides.snapshot(now=now)
                        if item.device_id == intent.device_id
                    ],
                }
                for queue in subscribers:
                    queue.put_nowait(event)
            payload = dialogue_result_to_response(result, request_id=request_id, executed=True)
            payload["explanation"] = "已通过策略校验，并更新联调服务中的模拟设备状态。"
            return payload

    @app.get("/api/butler/suggestions")
    async def suggestions(request: Request):
        owner = request.cookies.get("smart_home_demo_session", "")
        return [suggestion_to_card(item) for item in engine.butler.suggestions.list_for_user(owner)]

    @app.websocket("/ws/state")
    async def state_updates(socket: WebSocket):
        await socket.accept()
        queue = asyncio.Queue()
        subscribers.add(queue)

        async def send_events():
            while True:
                await socket.send_json(await queue.get())

        async def watch_disconnect():
            while True:
                await socket.receive_text()

        tasks = [asyncio.create_task(send_events()), asyncio.create_task(watch_disconnect())]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except WebSocketDisconnect:
            pass
        finally:
            subscribers.discard(queue)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    return app


app = create_app()
