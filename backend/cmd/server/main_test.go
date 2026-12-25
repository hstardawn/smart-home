package main

import "testing"

func TestEnvironmentSimulationConfig(t *testing.T) {
	t.Setenv("SIMULATE_ENV", "")
	t.Setenv("ENV_SIM_INTERVAL_SECONDS", "")
	if enabled, interval := environmentSimulationConfig(); !enabled || interval != 15 {
		t.Fatalf("defaults = %v,%d, want true,15", enabled, interval)
	}

	t.Setenv("SIMULATE_ENV", "false")
	t.Setenv("ENV_SIM_INTERVAL_SECONDS", "5")
	if enabled, interval := environmentSimulationConfig(); enabled || interval != 5 {
		t.Fatalf("configured = %v,%d, want false,5", enabled, interval)
	}

	t.Setenv("SIMULATE_ENV", "true")
	t.Setenv("ENV_SIM_INTERVAL_SECONDS", "300")
	if enabled, interval := environmentSimulationConfig(); !enabled || interval != 300 {
		t.Fatalf("configured max = %v,%d, want true,300", enabled, interval)
	}

	t.Setenv("ENV_SIM_INTERVAL_SECONDS", "301")
	if enabled, interval := environmentSimulationConfig(); !enabled || interval != 15 {
		t.Fatalf("invalid interval should fall back to default: %v,%d", enabled, interval)
	}

	t.Setenv("SIMULATE_ENV", "not-a-bool")
	t.Setenv("ENV_SIM_INTERVAL_SECONDS", "30")
	if enabled, interval := environmentSimulationConfig(); !enabled || interval != 30 {
		t.Fatalf("invalid SIMULATE_ENV should fall back to true: %v,%d", enabled, interval)
	}
}
