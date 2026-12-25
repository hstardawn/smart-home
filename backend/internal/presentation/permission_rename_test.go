package presentation_test

import (
	"context"
	"net/http"
	"testing"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

func TestGuestPermissionsSurviveDeviceRenameAndSceneValidation(t *testing.T) {
	env := newTestEnv(t, "demo")
	ctx := context.Background()
	admin := env.login(t, "admin", "admin123")
	member := env.login(t, "member", "member123")
	guest := env.login(t, "guest", "guest123")

	status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes", admin, map[string]any{
		"id": "guest-light-only", "sceneId": "guest-light-only", "name": "仅客厅灯", "description": "仅操作客厅照明",
		"actions": []map[string]any{{"deviceId": "dev-light-living", "patch": map[string]any{"brightness": 60.0}}},
	})
	if status != http.StatusCreated {
		t.Fatalf("create scene: %d %s", status, raw)
	}

	// The living light is renamed to an air-conditioner-like name. Permission
	// must still come from the registered device type category.
	light, err := env.store.GetDevice(ctx, "dev-light-living")
	if err != nil {
		t.Fatal(err)
	}
	light.Name = "客厅空调"
	if err := env.store.UpsertDevice(ctx, *light); err != nil {
		t.Fatal(err)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", guest, map[string]any{
		"requestId": "guest-renamed-light-command", "capabilityKey": "brightness", "value": 55.0,
	})
	if status != http.StatusOK {
		t.Fatalf("guest lost light permission after rename: %d %s", status, raw)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/scenes/guest-light-only/activate", guest, nil)
	if status != http.StatusForbidden {
		t.Fatalf("guest scene route must stay staff-only: %d %s", status, raw)
	}
	status, result, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes/guest-light-only/activate", member, nil)
	if status != http.StatusOK || result["accepted"] != true {
		t.Fatalf("member scene activation changed after light rename: %d %s", status, raw)
	}
	status, result, raw = env.jsonRequest(t, http.MethodPost, "/api/nl/command", guest, map[string]any{"text": "打开客厅空调"})
	if status != http.StatusOK || result["status"] != "executed" {
		t.Fatalf("guest NL permission changed after light rename: %d %s", status, raw)
	}

	// Renaming the air conditioner to a lamp-like name must not grant guest access.
	ac, err := env.store.GetDevice(ctx, "dev-ac-living")
	if err != nil {
		t.Fatal(err)
	}
	ac.Name = "客厅主灯"
	if err := env.store.UpsertDevice(ctx, *ac); err != nil {
		t.Fatal(err)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-ac-living/commands", guest, map[string]any{
		"requestId": "guest-renamed-ac-command", "capabilityKey": "targetTemp", "value": 25.0,
	})
	if status != http.StatusForbidden {
		t.Fatalf("guest AC command should stay forbidden after rename: %d %s", status, raw)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/scenes/home/activate", guest, nil)
	if status != http.StatusForbidden {
		t.Fatalf("guest home scene must still be rejected because it contains an AC: %d %s", status, raw)
	}

	// A custom type whose category is light is controllable by guest even when
	// the device name and capabilities look like another category.
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/furniture-types", admin, map[string]any{
		"code": "ambient-ac", "name": "空调造型灯", "category": "light",
		"capabilities": []map[string]any{{"key": "power", "label": "电源", "type": "boolean", "writable": true}},
	})
	if status != http.StatusCreated {
		t.Fatalf("create custom light type: %d %s", status, raw)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/devices/dev-ambient-ac", admin, model.DeviceDTO{
		DeviceID: "dev-ambient-ac", Name: "客厅空调", DeviceType: "空调造型灯", RoomID: "room-living", Online: true,
		StateVersion: 1, State: map[string]any{"power": false},
		Capabilities: []model.Capability{{Key: "power", Label: "电源", Type: "boolean", Writable: true}},
	})
	if status != http.StatusOK {
		t.Fatalf("create custom light device: %d %s", status, raw)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-ambient-ac/commands", guest, map[string]any{
		"requestId": "guest-custom-light-command", "capabilityKey": "power", "value": true,
	})
	if status != http.StatusOK {
		t.Fatalf("guest should control device whose registered category is light: %d %s", status, raw)
	}
}
