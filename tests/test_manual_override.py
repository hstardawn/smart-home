from datetime import datetime, timedelta

import pytest

from strategy.manual_override import DEVICE_WIDE_CAPABILITY, ManualOverrideManager


NOW = datetime(2026, 1, 1, 12)


def test_capability_override_does_not_block_other_capability():
    manager = ManualOverrideManager()
    manager.acquire("light", user_id="u1", capability="brightness", now=NOW)
    assert manager.active_override("light", "brightness", now=NOW) is not None
    assert manager.active_override("light", "colorTemp", now=NOW) is None


def test_device_override_matches_every_capability():
    manager = ManualOverrideManager()
    record = manager.acquire("light", user_id="u1", now=NOW)
    assert record.capability == DEVICE_WIDE_CAPABILITY
    assert manager.active_override("light", "brightness", now=NOW)


def test_override_expires_and_auto_control_recovers():
    manager = ManualOverrideManager()
    manager.acquire("light", user_id="u1", capability="brightness", now=NOW, duration_seconds=10)
    assert manager.active_override("light", "brightness", now=NOW + timedelta(seconds=11)) is None


def test_release_and_invalid_duration():
    manager = ManualOverrideManager()
    manager.acquire("light", user_id="u1", now=NOW)
    assert manager.release("light")
    assert not manager.release("light")
    with pytest.raises(ValueError):
        manager.acquire("light", user_id="u1", now=NOW, duration_seconds=0)
