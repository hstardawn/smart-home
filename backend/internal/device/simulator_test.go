package device

import (
	"testing"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

func f(v float64) *float64 { return &v }
func s(v string) *string   { return &v }

func testDevice() *model.DeviceDTO {
	return &model.DeviceDTO{
		DeviceID: "dev-1", Online: true, FaultMode: FaultNone,
		State: map[string]any{"brightness": 20.0, "mode": "cool", "power": false},
		Capabilities: []model.Capability{
			{Key: "power", Type: "boolean", Writable: true},
			{Key: "brightness", Type: "range", Writable: true, Min: f(1), Max: f(100), Step: f(1), Unit: s("%")},
			{Key: "mode", Type: "enum", Writable: true, Options: []model.Option{{Value: "cool"}, {Value: "dry"}}},
			{Key: "battery", Type: "readonly", Writable: false},
		},
	}
}

func TestSimulatorValidatesCapabilityDomains(t *testing.T) {
	sim := NewSimulator()
	d := testDevice()
	for _, tc := range []struct {
		key string
		val any
		ok  bool
	}{
		{"brightness", 50.0, true},
		{"brightness", 10.5, false}, // violates step 1
		{"brightness", 101.0, false},
		{"mode", "dry", true},
		{"mode", "heat", false},
		{"power", "true", false},
		{"battery", 10.0, false},
		{"missing", true, false},
	} {
		_, err := sim.ValidateCommand(d, tc.key, tc.val)
		if (err == nil) != tc.ok {
			t.Fatalf("ValidateCommand(%s,%v) err=%v wantOk=%v", tc.key, tc.val, err, tc.ok)
		}
	}
}

func TestSimulatorTimeoutAutoRetryAndOfflineRecovery(t *testing.T) {
	sim := NewSimulator()
	d := testDevice()
	d.FaultMode, d.FaultRemaining = FaultTimeout, 2
	if _, err := sim.ApplyCommand(d, "brightness", 50.0); err == nil || d.State["brightness"].(float64) != 20 {
		t.Fatalf("first timeout must not mutate state: %v err=%v", d.State, err)
	}
	if _, err := sim.ApplyCommand(d, "brightness", 50.0); err == nil || d.State["brightness"].(float64) != 20 {
		t.Fatalf("second timeout must not mutate state: %v err=%v", d.State, err)
	}
	if d.FaultRemaining != 0 || d.FaultMode != FaultNone {
		t.Fatalf("fault counter not exhausted: mode=%s remaining=%d", d.FaultMode, d.FaultRemaining)
	}
	if _, err := sim.ApplyCommand(d, "brightness", 50.0); err != nil || d.State["brightness"].(float64) != 50 {
		t.Fatalf("manual retry after fault did not apply: %v err=%v", d.State, err)
	}

	offline := testDevice()
	offline.Online = false
	offline.FaultMode, offline.FaultRemaining = FaultOffline, 1
	if _, err := sim.ApplyCommand(offline, "power", true); err == nil {
		t.Fatal("offline attempt should fail")
	}
	if !offline.Online {
		t.Fatal("offline fault should recover online after last injected failure")
	}
	if _, err := sim.ApplyCommand(offline, "power", true); err != nil || offline.State["power"] != true {
		t.Fatalf("recovered device did not accept command: %v err=%v", offline.State, err)
	}
}
