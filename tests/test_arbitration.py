from datetime import datetime

from strategy.arbitration import IntentArbiter
from strategy.manual_override import ManualOverrideManager
from strategy.models import DeviceIntent, IntentPriority, IntentSource


NOW = datetime(2026, 1, 1, 12)


def intent(priority, source, value, capability="power"):
    return DeviceIntent("light", capability, value, priority, source, "test", created_at=NOW)


def test_higher_priority_wins_same_capability():
    result = IntentArbiter().arbitrate(
        [
            intent(IntentPriority.P3_ENVIRONMENT, IntentSource.ENVIRONMENT, True),
            intent(IntentPriority.P2_SCENE, IntentSource.SCENE, False),
        ],
        now=NOW,
    )
    assert result.approved[0].value is False
    assert len(result.rejected) == 1


def test_safety_cannot_be_overridden_by_manual():
    result = IntentArbiter().arbitrate(
        [
            intent(IntentPriority.P0_SAFETY, IntentSource.SAFETY, False),
            intent(IntentPriority.P1_MANUAL, IntentSource.MANUAL, True),
        ],
        now=NOW,
    )
    assert result.approved[0].priority is IntentPriority.P0_SAFETY


def test_different_capabilities_do_not_conflict():
    result = IntentArbiter().arbitrate(
        [
            intent(IntentPriority.P3_ENVIRONMENT, IntentSource.ENVIRONMENT, 80, "brightness"),
            intent(IntentPriority.P3_ENVIRONMENT, IntentSource.ENVIRONMENT, 4000, "colorTemp"),
        ],
        now=NOW,
    )
    assert len(result.approved) == 2


def test_manual_override_blocks_automation_but_not_safety():
    overrides = ManualOverrideManager()
    overrides.acquire("light", user_id="u", capability="brightness", now=NOW)
    result = IntentArbiter(overrides).arbitrate(
        [
            intent(IntentPriority.P3_ENVIRONMENT, IntentSource.ENVIRONMENT, 80, "brightness"),
            intent(IntentPriority.P0_SAFETY, IntentSource.SAFETY, 0, "brightness"),
        ],
        now=NOW,
    )
    assert len(result.approved) == 1
    assert result.approved[0].priority is IntentPriority.P0_SAFETY
