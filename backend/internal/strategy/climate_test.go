package strategy

import (
	"strings"
	"testing"
	"time"
)

func TestEvaluateThermalSummerAndDehumidify(t *testing.T) {
	decision := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 32, IndoorHumidity: 75,
		OutdoorTemp: 35, OutdoorHumidity: 60,
	})
	if decision.Action != ThermalActionStart || !decision.Power || decision.Mode != "cool" || decision.TargetTemp != 26 {
		t.Fatalf("unexpected summer decision: %+v", decision)
	}
	if !strings.Contains(decision.Reason, "夏季温控策略") || !strings.Contains(decision.Reason, "26.0℃") {
		t.Fatalf("reason does not explain policy: %s", decision.Reason)
	}

	humid := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 30, IndoorHumidity: 76, OutdoorTemp: 34,
	})
	if humid.Mode != "dry" || humid.TargetTemp != 26 || !humid.Power {
		t.Fatalf("expected dehumidify mode: %+v", humid)
	}
}

func TestEvaluateThermalTemperatureAdjustments(t *testing.T) {
	decision := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 30, IndoorHumidity: 75,
		OutdoorTemp: 30, Preference: -10,
	})
	if decision.TargetTemp != 24.5 {
		t.Fatalf("target should be floored via preference/humidity then clamped: %+v", decision)
	}

	dry := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 30, IndoorHumidity: 40, OutdoorTemp: 30,
	})
	if dry.TargetTemp != 26.5 {
		t.Fatalf("dry summer air should raise target by 0.5: %+v", dry)
	}

	rounded := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 30, IndoorHumidity: 75,
		OutdoorTemp: 30, Preference: 0.3,
	})
	if rounded.TargetTemp != 26 {
		t.Fatalf("target must round to 0.5 C steps: %+v", rounded)
	}
}

func TestEvaluateThermalHysteresis(t *testing.T) {
	base := ThermalInput{Season: SeasonSummer, IndoorHumidity: 50, OutdoorTemp: 30}

	offBand := base
	offBand.IndoorTemp = 26.2
	if got := EvaluateThermal(offBand); got.Power || got.Action != ThermalActionHold {
		t.Fatalf("off unit should not start inside 1 C band: %+v", got)
	}

	running := base
	running.Running = true
	running.IndoorTemp = 25.6
	if got := EvaluateThermal(running); !got.Power || got.Action != ThermalActionHold {
		t.Fatalf("running unit should stay on inside 1 C band: %+v", got)
	}
	running.IndoorTemp = 25.4
	if got := EvaluateThermal(running); got.Power || got.Action != ThermalActionStop {
		t.Fatalf("running unit should stop at target - 0.5: %+v", got)
	}
}

func TestEvaluateThermalWinter(t *testing.T) {
	winter := EvaluateThermal(ThermalInput{
		Season: SeasonWinter, IndoorTemp: 19.4, IndoorHumidity: 30, OutdoorTemp: -5,
	})
	if winter.Mode != "heat" || winter.TargetTemp != 20 || winter.Action != ThermalActionStart || !winter.Power {
		t.Fatalf("unexpected winter decision: %+v", winter)
	}
	if !strings.Contains(winter.Reason, "冬季温控策略") {
		t.Fatalf("missing winter rationale: %s", winter.Reason)
	}
}

func TestEvaluateThermalTransition(t *testing.T) {
	ventilation := EvaluateThermal(ThermalInput{
		Season: SeasonTransition, IndoorTemp: 24, IndoorHumidity: 50,
		OutdoorTemp: 22, OutdoorHumidity: 60, Running: true, Mode: "cool",
	})
	if ventilation.Action != ThermalActionVentilate || ventilation.Power || ventilation.Mode != "vent" {
		t.Fatalf("comfortable shoulder weather should prefer ventilation: %+v", ventilation)
	}

	fallback := EvaluateThermal(ThermalInput{
		Season: SeasonTransition, IndoorTemp: 28, IndoorHumidity: 60,
		OutdoorTemp: 22, OutdoorHumidity: 60,
	})
	if fallback.Mode != "cool" || !fallback.Power || fallback.Action != ThermalActionStart {
		t.Fatalf("hot indoor room should fall back to cooling: %+v", fallback)
	}
}

func TestEvaluateThermalSafetyOverrides(t *testing.T) {
	stale := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 32, OutdoorTemp: 35,
		Running: true, Mode: "cool", TargetTemp: 26, SensorStale: true,
	})
	if stale.Action != ThermalActionSensorOffline || !stale.Power || stale.TargetTemp != 26 {
		t.Fatalf("stale sensor must stop automatic decisions without changing device: %+v", stale)
	}

	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	manual := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 32, OutdoorTemp: 35,
		Running: true, Mode: "cool", TargetTemp: 24,
		ManualOverride: true, ManualOverrideUntil: now.Add(15 * time.Minute), Now: now,
	})
	if manual.Action != ThermalActionManualOverride || manual.TargetTemp != 24 {
		t.Fatalf("manual override must pause auto policy: %+v", manual)
	}

	invalid := EvaluateThermal(ThermalInput{Season: "rainy", IndoorTemp: 25})
	if invalid.Action != ThermalActionInvalid {
		t.Fatalf("unknown season must be rejected: %+v", invalid)
	}
}

func TestEvaluateThermalTimingGuards(t *testing.T) {
	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)

	targetHeld := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 25.6, IndoorHumidity: 50, OutdoorTemp: 30,
		TargetTemp: 25, Now: now, LastTargetUpdate: now.Add(-2 * time.Minute),
	})
	if targetHeld.TargetTemp != 25 || !targetHeld.Power || !strings.Contains(targetHeld.Reason, "最小更新间隔") {
		t.Fatalf("recent target update should prevent drift and drive hysteresis from old target: %+v", targetHeld)
	}

	minOn := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 25, IndoorHumidity: 50, OutdoorTemp: 30,
		Running: true, Mode: "cool", TargetTemp: 26,
		Now: now, LastPowerChange: now.Add(-2 * time.Minute),
	})
	if !minOn.Power || minOn.Action != ThermalActionHold || !strings.Contains(minOn.Reason, "最小开机时长") {
		t.Fatalf("compressor should honor minimum on time: %+v", minOn)
	}

	minOff := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 32, IndoorHumidity: 50, OutdoorTemp: 30,
		Running: false, TargetTemp: 26,
		Now: now, LastPowerChange: now.Add(-1 * time.Minute),
	})
	if minOff.Power || minOff.Action != ThermalActionHold || !strings.Contains(minOff.Reason, "最小停机时长") {
		t.Fatalf("compressor should honor minimum off time: %+v", minOff)
	}

	modeHeld := EvaluateThermal(ThermalInput{
		Season: SeasonSummer, IndoorTemp: 32, IndoorHumidity: 50, OutdoorTemp: 30,
		Running: true, Mode: "heat", TargetTemp: 20,
		Now: now, LastModeChange: now.Add(-2 * time.Minute),
	})
	if modeHeld.Mode != "heat" || !strings.Contains(modeHeld.Reason, "模式切换保护期") {
		t.Fatalf("opposite mode switch should be delayed: %+v", modeHeld)
	}
}
