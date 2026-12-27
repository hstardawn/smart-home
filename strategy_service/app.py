"""Internal FastAPI wrapper for the standalone Python strategy engine."""

from __future__ import annotations

import os
import secrets
import threading
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from strategy.arbitration import IntentArbiter
from strategy.engine import StrategyEngine
from strategy.environment import EnvironmentBindings, EnvironmentEvaluator, EnvironmentSnapshot
from strategy.habit import HabitAnalyzer, OperationRecord
from strategy.manual_override import DEVICE_WIDE_CAPABILITY, ManualOverrideManager
from strategy.models import (
    DeviceDescriptor,
    DeviceIntent,
    IntentPriority,
    IntentSource,
    UserContext,
)
from strategy.scene import SceneBindings, SceneContext, ScenePlanner
from strategy.temperature import ClimateRuntimeState, TemperatureController

from .agent import run_agent
from .schemas import (
    AgentRunRequest,
    ArbitrateRequest,
    EnvironmentEvaluateRequest,
    HabitAnalyzeRequest,
    NLParseRequest,
    OverrideBeginRequest,
    ScenePlanRequest,
    TemperatureEvaluateRequest,
    serialize_decision,
    serialize_intent,
)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _room_names(payload: Any) -> dict[str, str]:
    return {room.room_id: room.name for room in payload if room.name}


def _serialize_dialogue(result: Any) -> dict[str, Any]:
    return {
        "status": result.status,
        "summary": result.summary,
        "explanation": result.explanation,
        "intents": [serialize_intent(item) for item in result.intents],
        "ambiguityOptions": [
            {
                "optionId": item.option_id,
                "label": item.label,
                "description": item.description,
                "commandText": item.command_text,
            }
            for item in result.ambiguity_options
        ],
        "confirmationRequired": result.confirmation_required,
        "targetDeviceId": result.target_device_id,
        "targetCapability": result.target_capability,
        "targetValue": result.target_value,
    }


def _serialize_override(item: Any) -> dict[str, Any]:
    return {
        "deviceId": item.device_id,
        "capability": item.capability,
        "userId": item.user_id,
        "startedAt": item.started_at.isoformat(),
        "expiresAt": item.expires_at.isoformat(),
        "reason": item.reason,
    }


def _serialize_environment_override(item: Any, now: datetime) -> dict[str, Any]:
    return {
        "capabilityKey": item.capability,
        "active": item.is_active(now),
        "expiresAt": item.expires_at.isoformat(),
        "reason": item.reason,
    }


def create_app(engine: StrategyEngine | None = None, agent_llm: Any = None) -> FastAPI:
    app = FastAPI(title="LuminaHome Strategy Service", version="1.0.0")
    state_engine = engine or StrategyEngine()
    dialogue_lock = threading.Lock()
    override_lock = threading.Lock()
    service_token = (os.getenv("STRATEGY_SERVICE_TOKEN") or "").strip()

    @app.middleware("http")
    async def internal_token_guard(request: Request, call_next):
        if service_token and request.url.path.startswith("/internal/"):
            supplied = (request.headers.get("X-Internal-Token") or "").strip()
            if supplied.lower().startswith("bearer "):
                supplied = supplied[7:].strip()
            if not supplied or not secrets.compare_digest(supplied, service_token):
                return JSONResponse(status_code=401, content={"detail": "invalid internal token"})
        return await call_next(request)

    @app.exception_handler(ValueError)
    async def value_error_handler(_request: Request, exc: ValueError):
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @app.get("/healthz")
    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": "strategy"}

    @app.post("/internal/v1/nl/parse")
    def parse_natural_language(payload: NLParseRequest) -> dict[str, Any]:
        rooms = _room_names(payload.rooms)
        descriptors = [item.to_domain(rooms) for item in payload.devices]
        now = payload.now or _now()
        with dialogue_lock:
            if payload.context is not None:
                state_engine.butler.dialogue.seed_context(
                    session_id=payload.session_id,
                    user_id=payload.user.user_id,
                    device_id=payload.context.device_id,
                    capability=payload.context.capability_key,
                    value=payload.context.value,
                )
            result = state_engine.butler.understand(
                payload.text,
                session_id=payload.session_id,
                user=payload.user.to_domain(),
                devices=descriptors,
                now=now,
            )
        return _serialize_dialogue(result)

    @app.post("/internal/v1/agent/run")
    def run_agent_endpoint(payload: AgentRunRequest) -> dict[str, Any]:
        return run_agent(payload, llm=agent_llm)

    @app.post("/internal/v1/temperature/evaluate")
    def evaluate_temperature(payload: TemperatureEvaluateRequest) -> dict[str, Any]:
        now = payload.now or _now()
        controller = TemperatureController(
            payload.config.to_domain() if payload.config else None
        )
        decision = controller.evaluate(
            payload.reading.to_domain(),
            payload.state.to_domain(),
            now=now,
        )
        return {"decision": serialize_decision(decision)}

    @app.post("/internal/v1/environment/evaluate")
    def evaluate_environment(payload: EnvironmentEvaluateRequest) -> dict[str, Any]:
        now = payload.snapshot.captured_at
        temperature = TemperatureController(
            payload.temperature_config.to_domain() if payload.temperature_config else None
        )
        evaluator = EnvironmentEvaluator(
            payload.environment_config.to_domain() if payload.environment_config else None,
            temperature,
        )
        snapshot_input = payload.snapshot
        snapshot = EnvironmentSnapshot(
            room_id=snapshot_input.room_id,
            captured_at=now,
            occupied=snapshot_input.occupied,
            unoccupied_since=snapshot_input.unoccupied_since,
            illuminance_lux=snapshot_input.illuminance_lux,
            humidity_percent=snapshot_input.humidity_percent,
            climate_reading=(
                snapshot_input.climate_reading.to_domain()
                if snapshot_input.climate_reading
                else None
            ),
            presence_online=snapshot_input.presence_online,
            illuminance_online=snapshot_input.illuminance_online,
            humidity_online=snapshot_input.humidity_online,
            active_scene=snapshot_input.active_scene,
        )
        bindings = EnvironmentBindings(
            light_id=payload.bindings.light_id,
            dehumidifier_id=payload.bindings.dehumidifier_id,
            climate_id=payload.bindings.climate_id,
            related_device_ids=tuple(payload.bindings.related_device_ids),
        )
        result = evaluator.evaluate(
            snapshot,
            bindings,
            climate_state=payload.climate_state.to_domain() if payload.climate_state else None,
        )
        return {
            "intents": [serialize_intent(item) for item in result.intents],
            "warnings": list(result.warnings),
            "explanations": list(result.explanations),
            "climateDecision": serialize_decision(result.climate_decision),
        }

    @app.post("/internal/v1/scene/plan")
    def plan_scene(payload: ScenePlanRequest) -> dict[str, Any]:
        bindings = SceneBindings(
            entry_light_id=payload.bindings.entry_light_id,
            living_light_id=payload.bindings.living_light_id,
            bedroom_light_id=payload.bindings.bedroom_light_id,
            curtain_id=payload.bindings.curtain_id,
            climate_id=payload.bindings.climate_id,
            front_lock_id=payload.bindings.front_lock_id,
            related_device_ids=tuple(payload.bindings.related_device_ids),
        )
        decision = (
            payload.climate_decision.to_domain() if payload.climate_decision else None
        )
        plan = ScenePlanner().plan(
            payload.scene_id,
            SceneContext(
                bindings=bindings,
                climate_decision=decision,
                daylight=payload.daylight,
                now=payload.now or _now(),
            ),
        )
        return {
            "sceneId": plan.scene_id,
            "name": plan.name,
            "triggerConditions": list(plan.trigger_conditions),
            "intents": [serialize_intent(item) for item in plan.intents],
            "explanation": plan.explanation,
        }

    @app.post("/internal/v1/habits/analyze")
    def analyze_habits(payload: HabitAnalyzeRequest) -> dict[str, Any]:
        records = [
            OperationRecord(
                user_id=item.user_id,
                device_id=item.device_id,
                capability=item.capability,
                value=item.value,
                occurred_at=item.occurred_at,
                source=item.source,
            )
            for item in payload.records
        ]
        result = HabitAnalyzer(
            payload.config.to_domain() if payload.config else None
        ).analyze(
            user_id=payload.user_id,
            records=records,
            observation_dates=payload.observation_dates,
            now=payload.now or _now(),
        )
        return {
            "suggestions": [
                {
                    "suggestionId": item.suggestion_id,
                    "fingerprint": item.fingerprint,
                    "userId": item.user_id,
                    "deviceId": item.device_id,
                    "capability": item.capability,
                    "value": item.value,
                    "representativeMinute": item.representative_minute,
                    "coveredDays": item.covered_days,
                    "observationDays": item.observation_days,
                    "coverageRate": item.coverage_rate,
                    "explanation": item.explanation,
                }
                for item in result
            ]
        }

    @app.post("/internal/v1/intents/arbitrate")
    def arbitrate(payload: ArbitrateRequest) -> dict[str, Any]:
        now = payload.now or _now()
        overrides = ManualOverrideManager()
        for item in payload.overrides:
            if item.expires_at <= now:
                continue
            duration = max(1, int((item.expires_at - now).total_seconds()))
            overrides.acquire(
                item.device_id,
                user_id=item.user_id,
                capability=item.capability or DEVICE_WIDE_CAPABILITY,
                duration_seconds=duration,
                now=now,
                reason=item.reason,
            )
        intents = [
            DeviceIntent(
                device_id=item.device_id,
                capability=item.capability,
                value=item.value,
                priority=IntentPriority(item.priority),
                source=IntentSource(item.source),
                reason=item.reason,
                delay_seconds=item.delay_seconds,
                created_at=now,
            )
            for item in payload.intents
        ]
        result = IntentArbiter(overrides).arbitrate(intents, now=now)
        return {
            "approved": [serialize_intent(item) for item in result.approved],
            "rejected": [
                {
                    "intent": serialize_intent(item.intent),
                    "reason": item.reason,
                }
                for item in result.rejected
            ],
        }

    @app.post("/internal/v1/overrides/begin")
    def begin_override(payload: OverrideBeginRequest) -> dict[str, Any]:
        with override_lock:
            override = state_engine.begin_manual_override(
                payload.device_id,
                user_id=payload.user_id,
                capability=payload.capability,
                duration_seconds=payload.duration_seconds,
                reason=payload.reason,
                now=payload.now or _now(),
            )
        return {"override": _serialize_override(override)}

    @app.get("/internal/v1/overrides")
    def list_overrides(at: datetime | None = None) -> dict[str, Any]:
        now = at or _now()
        with override_lock:
            items = state_engine.overrides.snapshot(now=now)
        return {"overrides": [_serialize_override(item) for item in items]}

    return app


app = create_app()
