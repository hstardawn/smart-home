package presentation_test

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func TestEnvironmentSimulationAPIAndValidation(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	member := env.login(t, "member", "member123")
	guest := env.login(t, "guest", "guest123")

	status, body, raw := env.jsonRequest(t, http.MethodGet, "/api/env/simulation", guest, nil)
	if status != http.StatusOK || body["enabled"] != true || num(t, body["intervalSeconds"]) != 15 {
		t.Fatalf("default simulation state: %d %s", status, raw)
	}
	if _, exists := body["lastUpdatedAt"]; exists {
		t.Fatalf("lastUpdatedAt should be omitted before any simulated update: %s", raw)
	}

	status, _, _ = env.jsonRequest(t, http.MethodPut, "/api/env/simulation", member, map[string]any{"enabled": false})
	if status != http.StatusForbidden {
		t.Fatalf("member PUT simulation = %d, want 403", status)
	}
	for _, payload := range []map[string]any{
		{"enabled": true, "intervalSeconds": 4},
		{"enabled": true, "intervalSeconds": 301},
		{"intervalSeconds": 30},
	} {
		status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/env/simulation", admin, payload)
		if status != http.StatusBadRequest {
			t.Fatalf("invalid simulation payload %v: %d %s", payload, status, raw)
		}
	}

	status, body, raw = env.jsonRequest(t, http.MethodPut, "/api/env/simulation", admin, map[string]any{"enabled": false})
	if status != http.StatusOK || body["enabled"] != false || num(t, body["intervalSeconds"]) != 15 {
		t.Fatalf("disable simulation: %d %s", status, raw)
	}
	status, body, raw = env.jsonRequest(t, http.MethodPut, "/api/env/simulation", admin, map[string]any{"enabled": true, "intervalSeconds": 30})
	if status != http.StatusOK || body["enabled"] != true || num(t, body["intervalSeconds"]) != 30 {
		t.Fatalf("enable simulation with interval: %d %s", status, raw)
	}

	if err := env.svc.SimulateEnvironmentStep(context.Background()); err != nil {
		t.Fatal(err)
	}
	status, body, raw = env.jsonRequest(t, http.MethodGet, "/api/env/simulation", admin, nil)
	if status != http.StatusOK || body["lastUpdatedAt"] == nil || body["lastUpdatedAt"] == "" {
		t.Fatalf("simulation state after manual step: %d %s", status, raw)
	}

	// The static /env/simulation route must not shadow manual room updates.
	status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/env/room-living", admin, map[string]any{
		"temperature": 24, "humidity": 50, "illuminance": 80, "presence": true, "sensorOnline": true,
	})
	if status != http.StatusOK {
		t.Fatalf("manual env update after simulation route: %d %s", status, raw)
	}
}

func TestNLOutOfRangeSummaryAndExplanation(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")

	status, result, raw := env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "把客厅空调调到45度"})
	if status != http.StatusOK || result["status"] != "rejected" {
		t.Fatalf("out-of-range NL response: %d %s", status, raw)
	}
	if result["summary"] != "参数超出允许范围" {
		t.Fatalf("NL summary = %v, want 参数超出允许范围 (%s)", result["summary"], raw)
	}
	explanation := fmt.Sprint(result["explanation"])
	if !strings.Contains(explanation, "16") || !strings.Contains(explanation, "30") || !strings.Contains(explanation, "允许范围") {
		t.Fatalf("NL explanation should include allowed range: %q", explanation)
	}

	status, result, raw = env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "把客厅灯亮度调到 200%"})
	if status != http.StatusOK || result["status"] != "rejected" || result["summary"] != "参数超出允许范围" {
		t.Fatalf("out-of-range brightness response: %d %s", status, raw)
	}
	if explanation := fmt.Sprint(result["explanation"]); !strings.Contains(explanation, "1") || !strings.Contains(explanation, "100") {
		t.Fatalf("brightness explanation should include allowed range: %q", explanation)
	}

	status, result, raw = env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "今天天气怎么样"})
	if status != http.StatusOK || result["status"] != "rejected" || result["summary"] != "未能识别或未找到设备" {
		t.Fatalf("generic NL rejection changed: %d %s", status, raw)
	}
}
