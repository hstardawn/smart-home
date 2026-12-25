package strategy

import (
	"testing"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

func f(v float64) *float64 { return &v }
func s(v string) *string   { return &v }

func testDevices() []model.DeviceDTO {
	return []model.DeviceDTO{
		{DeviceID: "dev-light-living", Name: "客厅主灯", DeviceType: "智能调光", RoomID: "room-living", Online: true,
			State: map[string]any{"power": false, "brightness": 82.0, "colorTemp": 4000.0},
			Capabilities: []model.Capability{
				{Key: "power", Type: "boolean", Writable: true},
				{Key: "brightness", Type: "range", Writable: true, Min: f(1), Max: f(100), Step: f(1)},
				{Key: "colorTemp", Type: "range", Writable: true, Min: f(2700), Max: f(6500), Step: f(100)},
			}},
		{DeviceID: "dev-light-bedroom", Name: "主卧吸顶灯", DeviceType: "智能调光", RoomID: "room-bedroom", Online: true,
			State: map[string]any{"power": false, "brightness": 45.0, "colorTemp": 3000.0},
			Capabilities: []model.Capability{
				{Key: "power", Type: "boolean", Writable: true},
				{Key: "brightness", Type: "range", Writable: true, Min: f(1), Max: f(100), Step: f(1)},
				{Key: "colorTemp", Type: "range", Writable: true, Min: f(2700), Max: f(6500), Step: f(100)},
			}},
		{DeviceID: "dev-ac-living", Name: "客厅空调", DeviceType: "恒温空调", RoomID: "room-living", Online: true,
			State: map[string]any{"power": false, "targetTemp": 26.0, "mode": "cool"},
			Capabilities: []model.Capability{
				{Key: "power", Type: "boolean", Writable: true},
				{Key: "targetTemp", Type: "range", Writable: true, Min: f(16), Max: f(30), Step: f(0.5)},
				{Key: "mode", Type: "enum", Writable: true, Options: []model.Option{{Value: "cool"}, {Value: "heat"}, {Value: "dry"}, {Value: "fan"}}},
			}},
		{DeviceID: "dev-curtain-living", Name: "客厅纱帘", DeviceType: "电动窗帘", RoomID: "room-living", Online: true,
			State:        map[string]any{"openness": 65.0},
			Capabilities: []model.Capability{{Key: "openness", Type: "range", Writable: true, Min: f(0), Max: f(100), Step: f(5)}}},
		{DeviceID: "dev-lock-front", Name: "入户门锁", DeviceType: "安防门锁", RoomID: "room-living", Online: true,
			State: map[string]any{"locked": true}, Capabilities: []model.Capability{{Key: "locked", Type: "boolean", Writable: true}}},
	}
}

func testRooms() []model.RoomDTO {
	return []model.RoomDTO{{ID: "room-living", Name: "客厅"}, {ID: "room-bedroom", Name: "主卧"}}
}

func TestInterpretNLRoomDeviceActionParameter(t *testing.T) {
	got := InterpretNL("把客厅空调调到 26 度", testDevices(), testRooms(), nil)
	if got.Error != "" || got.Selected == nil || got.Selected.DeviceID != "dev-ac-living" {
		t.Fatalf("interpretation failed: %+v", got)
	}
	if got.Intent.Room != "客厅" || got.Intent.Device != "客厅空调" || got.Intent.Action != "set" || got.Intent.Parameter != 26.0 {
		t.Fatalf("unexpected tuple: %+v", got.Intent)
	}
	if got.Patch["targetTemp"] != 26.0 || got.Patch["power"] != true {
		t.Fatalf("unexpected patch: %+v", got.Patch)
	}
}

func TestInterpretNLAmbiguityAndSessionReference(t *testing.T) {
	all := testDevices()
	amb := InterpretNL("打开灯", all, testRooms(), nil)
	if !amb.Ambiguous || len(amb.Candidates) != 2 {
		t.Fatalf("expected two light candidates, got %+v", amb)
	}
	session := &model.NLSessionDTO{ID: "s1", DeviceID: "dev-light-living", LastParameter: map[string]any{"capabilityKey": "brightness", "value": 82.0}}
	off := InterpretNL("关掉它", all, testRooms(), session)
	if off.Error != "" || off.Selected == nil || off.Selected.DeviceID != "dev-light-living" || off.Patch["power"] != false {
		t.Fatalf("pronoun command failed: %+v", off)
	}
	relative := InterpretNL("调低一点", all, testRooms(), session)
	if relative.Error != "" || relative.Patch["brightness"] != 72.0 {
		t.Fatalf("relative command failed: %+v", relative)
	}
}

func TestInterpretNLLockConfirmationAndWhitelist(t *testing.T) {
	unlock := InterpretNL("解锁入户门锁", testDevices(), testRooms(), nil)
	if !unlock.RequiresConfirmation || unlock.Patch["locked"] != false {
		t.Fatalf("unlock must require confirmation: %+v", unlock)
	}
	bad := InterpretNL("把客厅空调调到 99 度", testDevices(), testRooms(), nil)
	if bad.Error == "" {
		t.Fatalf("out-of-range value must be rejected: %+v", bad)
	}
}

func TestEvaluateEnvironmentArbitrationAndCapabilityOverride(t *testing.T) {
	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	devices := testDevices()
	devices[0].ManualOverrides = []model.ManualOverride{{CapabilityKey: "brightness", Active: true, ExpiresAt: now.Add(10 * time.Minute).Format(time.RFC3339)}}
	readings := []model.EnvironmentReadingDTO{{RoomID: "room-living", Temperature: 25, Humidity: 50, Illuminance: 20, Presence: true, SensorOnline: true, UpdatedAt: now.Format(time.RFC3339)}}
	plans := EvaluateEnvironment(devices, readings, model.DefaultStrategyConfig(), now)
	keys := map[string]any{}
	for _, p := range plans {
		if p.DeviceID == "dev-light-living" {
			keys[p.CapabilityKey] = p.Value
		}
	}
	if _, exists := keys["brightness"]; exists {
		t.Fatalf("manual brightness takeover must suppress brightness plan: %+v", plans)
	}
	if keys["power"] != true || keys["colorTemp"] != 3500.0 {
		t.Fatalf("brightness override must not block power/colorTemp: %+v", plans)
	}

	cfg := model.DefaultStrategyConfig()
	cfg.ActiveMode = "away"
	away := EvaluateEnvironment(devices, readings, cfg, now)
	for _, p := range away {
		if p.DeviceID == "dev-light-living" && p.CapabilityKey == "power" && p.Value == true {
			t.Fatalf("away mode must suppress low-light fill: %+v", away)
		}
	}
}

func TestEvaluateEnvironmentSafetyPriorityAndHumidity(t *testing.T) {
	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	devices := testDevices()
	devices[2].ManualOverrides = []model.ManualOverride{{CapabilityKey: "power", Active: true, ExpiresAt: now.Add(time.Hour).Format(time.RFC3339)}}
	readings := []model.EnvironmentReadingDTO{{RoomID: "room-living", Temperature: 40, Humidity: 92, Illuminance: 20, Presence: true, SensorOnline: true, UpdatedAt: now.Format(time.RFC3339)}}
	plans := EvaluateEnvironment(devices, readings, model.DefaultStrategyConfig(), now)
	foundAC := false
	foundDry := false
	for _, p := range plans {
		if p.DeviceID == "dev-ac-living" && p.Priority == PrioritySafety && p.CapabilityKey == "power" && p.Value == true {
			foundAC = true
		}
		if p.DeviceID == "dev-ac-living" && p.CapabilityKey == "mode" && p.Value == "dry" {
			foundDry = true
		}
	}
	if !foundAC || !foundDry {
		t.Fatalf("P0 safety must override manual takeover and trigger dehumidify: %+v", plans)
	}
}

func TestEvaluateEnvironmentNoRepeat(t *testing.T) {
	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	devices := testDevices()
	devices[0].State["power"] = true
	devices[0].State["brightness"] = 70.0
	devices[0].State["colorTemp"] = 3500.0
	readings := []model.EnvironmentReadingDTO{{RoomID: "room-living", Temperature: 25, Humidity: 50, Illuminance: 20, Presence: true, SensorOnline: true, UpdatedAt: now.Format(time.RFC3339)}}
	plans := EvaluateEnvironment(devices, readings, model.DefaultStrategyConfig(), now)
	for _, p := range plans {
		if p.DeviceID == "dev-light-living" {
			t.Fatalf("unchanged state must not emit duplicate command: %+v", plans)
		}
	}
}

func TestMineHabitsCoverageAndIsolation(t *testing.T) {
	now := time.Date(2026, 7, 10, 12, 0, 0, 0, time.UTC)
	var logs []model.OperationLogRecord
	for i := 1; i <= 10; i++ {
		day := now.AddDate(0, 0, -i)
		if i <= 7 {
			day = time.Date(day.Year(), day.Month(), day.Day(), 21, (i%3-1)*5, 0, 0, time.UTC)
			logs = append(logs, model.OperationLogRecord{UserID: 1, DeviceID: "dev-light-living", DeviceName: "客厅主灯", CapabilityKey: "brightness", Value: model.NewJSON(35.0), Success: true, CreatedAt: day})
		} else {
			day = time.Date(day.Year(), day.Month(), day.Day(), 8+i, 0, 0, 0, time.UTC)
			logs = append(logs, model.OperationLogRecord{UserID: 1, DeviceID: "dev-light-bedroom", CapabilityKey: "brightness", Value: model.NewJSON(float64(40 + i)), Success: true, CreatedAt: day})
		}
	}
	// Another user's mixed data must never leak into user 1's suggestions.
	logs = append(logs, model.OperationLogRecord{UserID: 2, DeviceID: "dev-ac-living", CapabilityKey: "targetTemp", Value: model.NewJSON(22.0), Success: true, CreatedAt: now})
	got := MineHabits(logs, now)
	if len(got) != 1 {
		t.Fatalf("expected one suggestion, got %+v", got)
	}
	if got[0].UserID != 1 || got[0].HitDays != 7 || got[0].ObservationDays != 10 || got[0].CoverageRate < 0.699 {
		t.Fatalf("unexpected habit candidate: %+v", got[0])
	}
}

func TestInterpretNLRoomAmbiguity(t *testing.T) {
	devices := testDevices()
	secondBedroom := devices[1]
	secondBedroom.DeviceID = "dev-light-second"
	secondBedroom.Name = "次卧吸顶灯"
	secondBedroom.RoomID = "room-second"
	devices = append(devices, secondBedroom)
	rooms := append(testRooms(), model.RoomDTO{ID: "room-second", Name: "次卧"})
	got := InterpretNL("打开卧室灯", devices, rooms, nil)
	if !got.Ambiguous || len(got.Candidates) != 2 {
		t.Fatalf("generic bedroom should be ambiguous across 主卧/次卧: %+v", got)
	}
}

func TestMineHabitsBelowCoverageThreshold(t *testing.T) {
	now := time.Date(2026, 7, 10, 12, 0, 0, 0, time.UTC)
	var logs []model.OperationLogRecord
	for i := 1; i <= 10; i++ {
		day := time.Date(now.Year(), now.Month(), now.Day()-i, 21, 0, 0, 0, time.UTC)
		value := 35.0
		if i > 6 {
			value = float64(50 + i)
		}
		logs = append(logs, model.OperationLogRecord{UserID: 1, DeviceID: "dev-light-living", CapabilityKey: "brightness", Value: model.NewJSON(value), Success: true, CreatedAt: day})
	}
	if got := MineHabits(logs, now); len(got) != 0 {
		t.Fatalf("6/10 coverage must not produce suggestion: %+v", got)
	}
}
