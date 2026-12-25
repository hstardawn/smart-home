package presentation_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestGuestFloorplanPrivacyAndSensitiveEndpoints(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	member := env.login(t, "member", "member123")
	guest := env.login(t, "guest", "guest123")

	for name, token := range map[string]string{"admin": admin, "member": member} {
		status, plan, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", token, nil)
		if status != http.StatusOK || len(plan["rooms"].([]any)) != 3 || len(plan["furniture"].([]any)) != 15 || len(plan["walls"].([]any)) != 6 {
			t.Fatalf("%s floorplan should be complete: %d %s", name, status, raw)
		}
	}

	status, plan, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", guest, nil)
	if status != http.StatusOK {
		t.Fatalf("guest floorplan: %d %s", status, raw)
	}
	rooms := plan["rooms"].([]any)
	if len(rooms) != 1 || rooms[0].(map[string]any)["id"] != "room-living" {
		t.Fatalf("guest floorplan rooms leaked: %s", raw)
	}
	furniture := plan["furniture"].([]any)
	if len(furniture) != 8 {
		t.Fatalf("guest floorplan furniture count=%d want 8: %s", len(furniture), raw)
	}
	for _, item := range furniture {
		if item.(map[string]any)["roomId"] != "room-living" {
			t.Fatalf("guest floorplan furniture leaked room: %v", item)
		}
	}
	walls := plan["walls"].([]any)
	if len(walls) < 4 {
		t.Fatalf("guest floorplan should retain living-room walls, got %d: %s", len(walls), raw)
	}
	for _, rawWall := range walls {
		wall := rawWall.(map[string]any)
		for _, key := range []string{"start", "end"} {
			coords := wall[key].([]any)
			x, z := coords[0].(float64), coords[1].(float64)
			if x < -4.8001 || x > 0.6001 || z < -3.4001 || z > 3.4001 {
				t.Fatalf("guest wall %s coordinate leaks outside living room: %v", key, coords)
			}
		}
	}
	for _, secret := range []string{"主卧", "书房", "room-bedroom", "room-study", "furn-bed", "furn-study", "w-study"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("guest floorplan leaked %q: %s", secret, raw)
		}
	}

	status, guestRooms, raw := env.arrayRequest(t, http.MethodGet, "/api/rooms", guest, nil)
	if status != http.StatusOK || len(guestRooms) != 1 || guestRooms[0].(map[string]any)["id"] != "room-living" {
		t.Fatalf("guest rooms leaked: %d %s", status, raw)
	}
	status, guestFurniture, raw := env.arrayRequest(t, http.MethodGet, "/api/furniture", guest, nil)
	if status != http.StatusOK || len(guestFurniture) != 8 {
		t.Fatalf("guest furniture leaked: %d %s", status, raw)
	}
	for _, item := range guestFurniture {
		if item.(map[string]any)["roomId"] != "room-living" {
			t.Fatalf("guest furniture leaked room: %v", item)
		}
	}

	status, guestEnv, raw := env.arrayRequest(t, http.MethodGet, "/api/env/latest", guest, nil)
	if status != http.StatusOK || len(guestEnv) != 1 || guestEnv[0].(map[string]any)["roomId"] != "room-living" {
		t.Fatalf("guest environment leaked: %d %s", status, raw)
	}
	status, guestSnapshot, raw := env.jsonRequest(t, http.MethodGet, "/api/devices/snapshot", guest, nil)
	if status != http.StatusOK || len(guestSnapshot["devices"].([]any)) != 4 {
		t.Fatalf("guest device snapshot: %d %s", status, raw)
	}
	for _, item := range guestSnapshot["devices"].([]any) {
		if item.(map[string]any)["roomId"] != "room-living" {
			t.Fatalf("guest snapshot leaked room: %s", raw)
		}
	}

	assertDenied := func(method, path string) {
		t.Helper()
		if status, _, raw := env.jsonRequest(t, method, path, guest, map[string]any{}); status != http.StatusForbidden {
			t.Fatalf("guest %s %s status=%d body=%s", method, path, status, raw)
		}
	}
	assertDenied(http.MethodGet, "/api/scenes")
	assertDenied(http.MethodGet, "/api/automations")
	assertDenied(http.MethodPost, "/api/scenes/away/activate")
	assertDenied(http.MethodGet, "/api/furniture/export")
	if status, _, raw := env.jsonRequest(t, http.MethodGet, "/api/scenes", member, nil); status != http.StatusOK {
		t.Fatalf("member scenes read should remain compatible: %d %s", status, raw)
	}
	if status, _, raw := env.jsonRequest(t, http.MethodGet, "/api/automations", member, nil); status != http.StatusForbidden {
		t.Fatalf("member automations must stay admin-only: %d %s", status, raw)
	}
}

func TestGuestDeviceHistoryForbidden(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	member := env.login(t, "member", "member123")
	guest := env.login(t, "guest", "guest123")

	if status, _, raw := env.jsonRequest(t, http.MethodGet, "/api/devices/dev-light-living/history?range=24h", guest, nil); status != http.StatusOK {
		t.Fatalf("guest living light history should be allowed: %d %s", status, raw)
	}

	t.Run("bedroom light", func(t *testing.T) {
		for _, path := range []string{
			"/api/devices/dev-light-bedroom/history?range=24h",
			"/api/devices/dev-light-bedroom/state-logs?range=24h",
		} {
			status, body, raw := env.jsonRequest(t, http.MethodGet, path, guest, nil)
			if status != http.StatusForbidden || !strings.Contains(body["error"].(string), "无权") {
				t.Fatalf("guest bedroom history %s: %d %s", path, status, raw)
			}
		}
		status, history, raw := env.jsonRequest(t, http.MethodGet, "/api/devices/dev-light-bedroom/history?range=24h", member, nil)
		if status != http.StatusOK || history["metricKey"] != "brightness" {
			t.Fatalf("member bedroom history: %d %s", status, raw)
		}
	})

	t.Run("lock battery", func(t *testing.T) {
		for _, path := range []string{
			"/api/devices/dev-lock-front/history?range=24h",
			"/api/devices/dev-lock-front/state-logs?range=24h",
		} {
			status, body, raw := env.jsonRequest(t, http.MethodGet, path, guest, nil)
			if status != http.StatusForbidden || !strings.Contains(body["error"].(string), "无权") {
				t.Fatalf("guest lock history %s: %d %s", path, status, raw)
			}
		}
		status, history, raw := env.jsonRequest(t, http.MethodGet, "/api/devices/dev-lock-front/state-logs?range=24h", admin, nil)
		if status != http.StatusOK || history["metricKey"] != "battery" {
			t.Fatalf("admin lock state logs: %d %s", status, raw)
		}
	})
}

func TestGuestWebSocketPrivacy(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	guest := env.login(t, "guest", "guest123")

	wsURL := "ws" + strings.TrimPrefix(env.server.URL, "http") + "/ws/state?token=" + guest
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var snapshot map[string]any
	if err := conn.ReadJSON(&snapshot); err != nil {
		t.Fatal(err)
	}
	devices, _ := snapshot["devices"].([]any)
	if snapshot["type"] != "snapshot" || len(devices) != 4 {
		t.Fatalf("guest WS snapshot=%v", snapshot)
	}
	for _, raw := range devices {
		device := raw.(map[string]any)
		if device["roomId"] != "room-living" {
			t.Fatalf("guest WS snapshot leaked device: %v", device)
		}
	}

	for _, command := range []struct{ id, requestID string }{
		{"dev-light-bedroom", "ws-guest-bedroom"},
		{"dev-light-study", "ws-guest-study"},
		{"dev-light-living", "ws-guest-living"},
	} {
		status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/"+command.id+"/commands", admin, map[string]any{
			"requestId": command.requestID, "capabilityKey": "power", "value": !strings.Contains(command.id, "living"),
		})
		if status != http.StatusOK {
			t.Fatalf("seed WS command %s: %d %s", command.id, status, raw)
		}
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var delta map[string]any
	if err := conn.ReadJSON(&delta); err != nil {
		t.Fatal(err)
	}
	if delta["type"] != "device_state_delta" || delta["deviceId"] != "dev-light-living" || delta["roomId"] != "room-living" {
		t.Fatalf("guest WS received private or unexpected delta: %v", delta)
	}

	for _, roomID := range []string{"room-study", "room-living"} {
		status, _, raw := env.jsonRequest(t, http.MethodPut, "/api/env/"+roomID, admin, map[string]any{"temperature": 24.5})
		if status != http.StatusOK {
			t.Fatalf("update env %s: %d %s", roomID, status, raw)
		}
	}
	for {
		_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		var event map[string]any
		if err := conn.ReadJSON(&event); err != nil {
			t.Fatal(err)
		}
		if event["type"] != "env_updated" {
			continue // automatic evaluation may emit allowed device deltas after env_updated
		}
		if event["roomId"] != "room-living" {
			t.Fatalf("guest WS received private env update: %v", event)
		}
		break
	}
}
