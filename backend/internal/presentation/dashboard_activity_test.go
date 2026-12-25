package presentation_test

import (
	"math"
	"net/http"
	"strings"
	"testing"
	"time"
)

func mapByKey(items []any, key, value string) map[string]any {
	for _, raw := range items {
		item := raw.(map[string]any)
		if item[key] == value {
			return item
		}
	}
	return nil
}

func TestDashboardSummary(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	guest := env.login(t, "guest", "guest123")

	status, summary, raw := env.jsonRequest(t, http.MethodGet, "/api/dashboard/summary", admin, nil)
	if status != http.StatusOK {
		t.Fatalf("admin dashboard: %d %s", status, raw)
	}
	user := summary["user"].(map[string]any)
	if user["username"] != "admin" || user["role"] != "admin" || summary["generatedAt"] == "" {
		t.Fatalf("dashboard header: %v", summary)
	}
	home := summary["home"].(map[string]any)
	if num(t, home["roomCount"]) != 3 || num(t, home["deviceCount"]) != 6 ||
		num(t, home["onlineCount"]) != 6 || num(t, home["activeDeviceCount"]) != 3 ||
		num(t, home["offlineCount"]) != 0 || num(t, home["temperatureAvg"]) != 23.9 ||
		num(t, home["humidityAvg"]) != 55 || num(t, home["occupancyRooms"]) != 2 {
		t.Fatalf("admin home summary: %v", home)
	}
	rooms := summary["rooms"].([]any)
	living := mapByKey(rooms, "roomId", "room-living")
	if living == nil || living["name"] != "客厅" || num(t, living["temperature"]) != 24.2 ||
		num(t, living["humidity"]) != 58 || num(t, living["illuminance"]) != 80 ||
		living["occupied"] != true || num(t, living["deviceCount"]) != 4 ||
		num(t, living["onlineCount"]) != 4 || num(t, living["alertCount"]) != 0 {
		t.Fatalf("living room summary: %v", living)
	}
	activeDevices := living["activeDevices"].([]any)
	if len(activeDevices) != 3 {
		t.Fatalf("living activeDevices: %v", activeDevices)
	}
	mode := summary["mode"].(map[string]any)
	if mode["activeMode"] != "home" || mode["label"] != "回家" {
		t.Fatalf("mode summary: %v", mode)
	}
	devices := summary["devices"].(map[string]any)
	byCategory := devices["byCategory"].(map[string]any)
	if num(t, byCategory["light"]) != 3 || num(t, byCategory["ac"]) != 1 ||
		num(t, byCategory["curtain"]) != 1 || num(t, byCategory["lock"]) != 1 ||
		num(t, devices["lightsOn"]) != 1 || num(t, devices["acOn"]) != 1 ||
		num(t, devices["curtainsOpen"]) != 1 || num(t, devices["lockSecured"]) != 1 ||
		math.Abs(num(t, devices["estimatedPowerWatts"])-918.4) > 0.001 {
		t.Fatalf("device summary: %v", devices)
	}
	if len(summary["alerts"].([]any)) != 0 {
		t.Fatalf("baseline alerts should be empty: %v", summary["alerts"])
	}
	scenes := summary["scenes"].([]any)
	if len(scenes) != 3 || mapByKey(scenes, "id", "home")["active"] != true || mapByKey(scenes, "id", "away")["active"] != false {
		t.Fatalf("scene summary: %v", scenes)
	}

	status, guestSummary, raw := env.jsonRequest(t, http.MethodGet, "/api/dashboard/summary", guest, nil)
	if status != http.StatusOK {
		t.Fatalf("guest dashboard: %d %s", status, raw)
	}
	guestHome := guestSummary["home"].(map[string]any)
	if num(t, guestHome["roomCount"]) != 1 || num(t, guestHome["deviceCount"]) != 4 ||
		num(t, guestHome["onlineCount"]) != 4 || num(t, guestHome["activeDeviceCount"]) != 3 ||
		num(t, guestHome["temperatureAvg"]) != 24.2 || num(t, guestHome["humidityAvg"]) != 58 ||
		num(t, guestHome["occupancyRooms"]) != 1 {
		t.Fatalf("guest home summary: %v", guestHome)
	}
	if len(guestSummary["rooms"].([]any)) != 1 || len(guestSummary["scenes"].([]any)) != 1 {
		t.Fatalf("guest dashboard leaked rooms/scenes: %s", raw)
	}
	for _, secret := range []string{"主卧", "书房", "room-bedroom", "room-study"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("guest dashboard leaked %q: %s", secret, raw)
		}
	}

	status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/env/room-living", admin, map[string]any{"temperature": 45})
	if status != http.StatusOK {
		t.Fatalf("set hot env: %d %s", status, raw)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/fault", admin, map[string]any{"mode": "offline", "failCount": 1})
	if status != http.StatusOK {
		t.Fatalf("set device offline: %d %s", status, raw)
	}
	status, alertSummary, raw := env.jsonRequest(t, http.MethodGet, "/api/dashboard/summary", admin, nil)
	if status != http.StatusOK {
		t.Fatalf("alert dashboard: %d %s", status, raw)
	}
	alerts := alertSummary["alerts"].([]any)
	if mapByKey(alerts, "id", "env-temp-room-living")["severity"] != "critical" ||
		mapByKey(alerts, "id", "device-offline-dev-light-living")["severity"] != "warning" {
		t.Fatalf("derived alerts: %v", alerts)
	}
	alertLiving := mapByKey(alertSummary["rooms"].([]any), "roomId", "room-living")
	if num(t, alertLiving["alertCount"]) != 2 {
		t.Fatalf("room alert count: %v", alertLiving)
	}

	blank := newTestEnv(t, "blank")
	blankAdmin := blank.login(t, "admin", "admin123")
	status, empty, raw := blank.jsonRequest(t, http.MethodGet, "/api/dashboard/summary", blankAdmin, nil)
	if status != http.StatusOK {
		t.Fatalf("blank dashboard: %d %s", status, raw)
	}
	blankHome := empty["home"].(map[string]any)
	tempAvg, tempExists := blankHome["temperatureAvg"]
	humidityAvg, humidityExists := blankHome["humidityAvg"]
	if !tempExists || tempAvg != nil || !humidityExists || humidityAvg != nil ||
		num(t, blankHome["roomCount"]) != 0 || num(t, blankHome["deviceCount"]) != 0 ||
		len(empty["rooms"].([]any)) != 0 || len(empty["alerts"].([]any)) != 0 ||
		len(empty["scenes"].([]any)) != 0 || len(blankHome) == 0 {
		t.Fatalf("blank dashboard must use null/empty values: %s", raw)
	}
	if len(raw) == 0 || !strings.Contains(string(raw), `"temperatureAvg":null`) || !strings.Contains(string(raw), `"humidityAvg":null`) {
		t.Fatalf("blank averages should be JSON null: %s", raw)
	}
}

func TestActivityTimelineAndGuestPrivacy(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	member := env.login(t, "member", "member123")
	guest := env.login(t, "guest", "guest123")

	requests := []struct {
		method, path, token string
		body                any
	}{
		{http.MethodPost, "/api/devices/dev-light-living/commands", admin, map[string]any{"requestId": "activity-living", "capabilityKey": "brightness", "value": 35}},
		{http.MethodPost, "/api/devices/dev-light-bedroom/commands", admin, map[string]any{"requestId": "activity-bedroom", "capabilityKey": "brightness", "value": 45}},
		{http.MethodPost, "/api/scenes/home/activate", admin, nil},
		{http.MethodPost, "/api/scenes/away/activate", admin, nil},
	}
	for _, req := range requests {
		status, _, raw := env.jsonRequest(t, req.method, req.path, req.token, req.body)
		if status != http.StatusOK {
			t.Fatalf("seed activity %s: %d %s", req.path, status, raw)
		}
	}

	status, items, raw := env.arrayRequest(t, http.MethodGet, "/api/activity", admin, nil)
	if status != http.StatusOK || len(items) == 0 {
		t.Fatalf("admin activity: %d %s", status, raw)
	}
	var previous time.Time
	hasLivingOp, hasBedroomOp, hasHomeScene, hasAwayScene := false, false, false, false
	for _, rawItem := range items {
		item := rawItem.(map[string]any)
		createdAt, err := time.Parse(time.RFC3339Nano, item["createdAt"].(string))
		if err != nil {
			t.Fatalf("invalid activity timestamp: %v", item)
		}
		if !previous.IsZero() && createdAt.After(previous) {
			t.Fatalf("activity not sorted descending: %v after %v", createdAt, previous)
		}
		previous = createdAt
		if item["type"] == "operation" && item["deviceId"] == "dev-light-living" && item["roomId"] == "room-living" {
			hasLivingOp = true
			if detail, _ := item["detail"].(string); !strings.Contains(detail, "亮度") || !strings.Contains(detail, "35%") {
				t.Fatalf("living light activity detail should be readable: %q", detail)
			}
		}
		if item["type"] == "operation" && item["deviceId"] == "dev-light-bedroom" && item["roomId"] == "room-bedroom" {
			hasBedroomOp = true
		}
		if item["type"] == "scene" && strings.Contains(item["title"].(string), "回家") && item["roomId"] == "room-living" {
			hasHomeScene = true
		}
		if item["type"] == "scene" && strings.Contains(item["title"].(string), "离家") {
			hasAwayScene = true
		}
	}
	if !hasLivingOp || !hasBedroomOp || !hasHomeScene || !hasAwayScene {
		t.Fatalf("activity missing real records living=%v bedroom=%v home=%v away=%v raw=%s", hasLivingOp, hasBedroomOp, hasHomeScene, hasAwayScene, raw)
	}

	status, limited, raw := env.arrayRequest(t, http.MethodGet, "/api/activity?limit=2", admin, nil)
	if status != http.StatusOK || len(limited) != 2 {
		t.Fatalf("activity limit=2: %d %s", status, raw)
	}
	status, capped, raw := env.arrayRequest(t, http.MethodGet, "/api/activity?limit=500", admin, nil)
	if status != http.StatusOK || len(capped) > 100 {
		t.Fatalf("activity limit cap: %d len=%d %s", status, len(capped), raw)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodGet, "/api/activity?limit=bad", admin, nil); status != http.StatusBadRequest {
		t.Fatalf("invalid activity limit status=%d", status)
	}
	if status, _, raw := env.arrayRequest(t, http.MethodGet, "/api/activity?limit=20", member, nil); status != http.StatusOK {
		t.Fatalf("member activity: %d %s", status, raw)
	}

	status, guestItems, raw := env.arrayRequest(t, http.MethodGet, "/api/activity?limit=100", guest, nil)
	if status != http.StatusOK || len(guestItems) == 0 {
		t.Fatalf("guest activity: %d %s", status, raw)
	}
	guestHasLiving := false
	for _, rawItem := range guestItems {
		item := rawItem.(map[string]any)
		if item["roomId"] != nil && item["roomId"] != "room-living" {
			t.Fatalf("guest activity leaked room: %v", item)
		}
		if item["deviceId"] == "dev-light-bedroom" || item["deviceId"] == "dev-light-study" {
			t.Fatalf("guest activity leaked device: %v", item)
		}
		if item["deviceId"] == "dev-light-living" {
			guestHasLiving = true
		}
	}
	if !guestHasLiving {
		t.Fatalf("guest activity missing allowed device: %s", raw)
	}
	for _, secret := range []string{"主卧", "书房", "room-bedroom", "room-study", "dev-light-bedroom", "dev-light-study", "离家"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("guest activity leaked %q: %s", secret, raw)
		}
	}

	blank := newTestEnv(t, "blank")
	blankAdmin := blank.login(t, "admin", "admin123")
	status, empty, raw := blank.arrayRequest(t, http.MethodGet, "/api/activity", blankAdmin, nil)
	if status != http.StatusOK || len(empty) != 0 || strings.TrimSpace(string(raw)) != "[]" {
		t.Fatalf("blank activity should be empty array: %d %s", status, raw)
	}
}

func TestActivityUsesReadableResourceLabels(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")

	status, _, raw := env.jsonRequest(t, http.MethodPut, "/api/floorplan", admin, map[string]any{})
	if status != http.StatusBadRequest {
		t.Fatalf("invalid floorplan save status = %d, want 400: %s", status, raw)
	}
	status, items, raw := env.arrayRequest(t, http.MethodGet, "/api/activity?limit=20", admin, nil)
	if status != http.StatusOK {
		t.Fatalf("activity after invalid save: %d %s", status, raw)
	}
	found := false
	for _, rawItem := range items {
		item := rawItem.(map[string]any)
		title, _ := item["title"].(string)
		detail, _ := item["detail"].(string)
		if strings.Contains(title, "户型") {
			found = true
			if !strings.Contains(title, "失败") {
				t.Fatalf("failed floorplan activity title should say failure: %q", title)
			}
			if strings.Contains(detail, "HTTP 400") || strings.Contains(strings.ToLower(detail), "http_put") {
				t.Fatalf("activity detail leaked raw HTTP status/action: %q", detail)
			}
		}
	}
	if !found {
		t.Fatalf("activity missing readable floorplan failure entry: %s", raw)
	}
	if strings.Contains(strings.ToLower(string(raw)), "http_put") || strings.Contains(string(raw), "HTTP 400") {
		t.Fatalf("activity leaked raw HTTP action/status: %s", raw)
	}
}
