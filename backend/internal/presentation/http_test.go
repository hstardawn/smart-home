package presentation_test

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/control"
	"github.com/hstardawn/smart-home/backend/internal/data"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"github.com/hstardawn/smart-home/backend/internal/presentation"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

var dbCounter atomic.Uint64

type testEnv struct {
	server *httptest.Server
	store  *data.Store
	svc    *control.Service
	auth   *auth.Service
	db     *gorm.DB
}

func newTestEnv(t *testing.T, mode string) *testEnv {
	t.Helper()
	dsn := fmt.Sprintf("file:%s?_busy_timeout=5000&_journal_mode=WAL", filepath.Join(t.TempDir(), fmt.Sprintf("test-%d.db", dbCounter.Add(1))))
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := data.Migrate(db); err != nil {
		t.Fatal(err)
	}
	store := data.New(db)
	if err := store.SeedMode(context.Background(), mode); err != nil {
		t.Fatal(err)
	}
	authService, err := auth.New(store, "integration-test-secret-0123456789abcdef")
	if err != nil {
		t.Fatal(err)
	}
	hub := presentation.NewHub()
	svc := control.New(store, hub.Broadcast)
	router := presentation.NewRouter(svc, hub, authService)
	server := httptest.NewServer(router)
	t.Cleanup(func() {
		server.Close()
		sqlDB, _ := db.DB()
		if sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	return &testEnv{server: server, store: store, svc: svc, auth: authService, db: db}
}

func (e *testEnv) request(t *testing.T, method, path, token string, body any) (int, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, e.server.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return res.StatusCode, raw
}

func (e *testEnv) jsonRequest(t *testing.T, method, path, token string, body any) (int, map[string]any, []byte) {
	t.Helper()
	status, raw := e.request(t, method, path, token, body)
	out := map[string]any{}
	if len(raw) > 0 && (raw[0] == '{' || raw[0] == '[') {
		_ = json.Unmarshal(raw, &out)
	}
	return status, out, raw
}

func (e *testEnv) arrayRequest(t *testing.T, method, path, token string, body any) (int, []any, []byte) {
	t.Helper()
	status, raw := e.request(t, method, path, token, body)
	var out []any
	if len(bytes.TrimSpace(raw)) > 0 && bytes.TrimSpace(raw)[0] == '[' {
		_ = json.Unmarshal(raw, &out)
	}
	return status, out, raw
}

func (e *testEnv) login(t *testing.T, username, password string) string {
	t.Helper()
	status, body, raw := e.jsonRequest(t, http.MethodPost, "/api/auth/login", "", map[string]any{"username": username, "password": password})
	if status != http.StatusOK {
		t.Fatalf("login %s failed: %d %s", username, status, raw)
	}
	token, _ := body["token"].(string)
	if token == "" {
		t.Fatalf("login %s returned no token", username)
	}
	return token
}

func num(t *testing.T, v any) float64 {
	t.Helper()
	f, ok := v.(float64)
	if !ok {
		t.Fatalf("expected number, got %T %v", v, v)
	}
	return f
}

func devicesByID(t *testing.T, e *testEnv, token string) map[string]map[string]any {
	t.Helper()
	status, body, raw := e.jsonRequest(t, http.MethodGet, "/api/devices/snapshot", token, nil)
	if status != http.StatusOK {
		t.Fatalf("snapshot: %d %s", status, raw)
	}
	out := map[string]map[string]any{}
	for _, item := range body["devices"].([]any) {
		d := item.(map[string]any)
		out[d["deviceId"].(string)] = d
	}
	return out
}

func TestAuthRolesAndPermissions(t *testing.T) {
	env := newTestEnv(t, "demo")
	status, body, _ := env.jsonRequest(t, http.MethodGet, "/healthz", "", nil)
	if status != 200 || body["status"] != "ok" {
		t.Fatalf("health: %d %v", status, body)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodGet, "/api/devices/snapshot", "", nil); status != http.StatusUnauthorized {
		t.Fatalf("unauthorized snapshot status=%d", status)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/auth/login", "", map[string]any{"username": "admin", "password": "wrong"}); status != http.StatusUnauthorized {
		t.Fatalf("wrong password status=%d", status)
	}
	admin := env.login(t, "admin", "admin123")
	member := env.login(t, "member", "member123")
	guest := env.login(t, "guest", "guest123")

	status, me, _ := env.jsonRequest(t, http.MethodGet, "/api/auth/me", guest, nil)
	if status != 200 || me["username"] != "guest" || me["role"] != "guest" {
		t.Fatalf("guest me: %d %v", status, me)
	}

	plan := map[string]any{"schemaVersion": 1, "floorplanVersion": 1, "unit": "m", "rooms": []any{}, "walls": []any{}, "furniture": []any{}}
	status, guestSnapshot, raw := env.jsonRequest(t, http.MethodGet, "/api/devices/snapshot", guest, nil)
	if status != 200 {
		t.Fatalf("guest snapshot: %d %s", status, raw)
	}
	for _, item := range guestSnapshot["devices"].([]any) {
		if item.(map[string]any)["roomId"] != "room-living" {
			t.Fatalf("guest snapshot leaked non-living room: %s", raw)
		}
	}
	status, guestEnv, raw := env.jsonRequest(t, http.MethodGet, "/api/env/latest", guest, nil)
	if status != 200 || len(guestEnv) != 0 {
		// Environment endpoint returns an array, so a map decoder yields no map; use raw check below.
		if status != 200 || strings.Contains(string(raw), "room-bedroom") || strings.Contains(string(raw), "room-study") {
			t.Fatalf("guest environment leaked private rooms: %d %s", status, raw)
		}
	}
	if strings.Contains(string(raw), "room-bedroom") || strings.Contains(string(raw), "room-study") {
		t.Fatalf("guest environment leaked private rooms: %s", raw)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPut, "/api/floorplan", guest, plan); status != http.StatusForbidden {
		t.Fatalf("guest floorplan edit status=%d", status)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/furniture", member, map[string]any{"id": "f1", "name": "test", "category": "table", "roomId": "room-living", "position": []float64{0, 0, 0}, "rotationY": 0, "dimensions": []float64{1, 1, 1}}); status != http.StatusForbidden {
		t.Fatalf("member furniture edit status=%d", status)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPut, "/api/configs", member, map[string]any{"lowIlluminance": 100}); status != http.StatusForbidden {
		t.Fatalf("member config edit status=%d", status)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/fault", member, map[string]any{"mode": "none"}); status != http.StatusForbidden {
		t.Fatalf("member fault injection status=%d", status)
	}

	cmd := func(id, requestID string, value float64) (int, map[string]any, []byte) {
		return env.jsonRequest(t, http.MethodPost, "/api/devices/"+id+"/commands", guest, map[string]any{
			"requestId": requestID, "capabilityKey": "brightness", "value": value,
		})
	}
	if status, _, _ := cmd("dev-light-bedroom", "guest-bedroom", 40); status != http.StatusForbidden {
		t.Fatalf("guest bedroom command status=%d", status)
	}
	if status, _, raw := cmd("dev-light-living", "guest-living", 40); status != http.StatusOK {
		t.Fatalf("guest living command: %d %s", status, raw)
	}
	status, body, _ = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-curtain-living/command", guest, map[string]any{
		"requestId": "guest-curtain", "capabilityKey": "openness", "value": 50,
	})
	if status != 200 || body["accepted"] != true {
		t.Fatalf("guest curtain command: %d %v", status, body)
	}
	status, body, _ = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-bedroom/commands", member, map[string]any{
		"requestId": "member-bedroom", "capabilityKey": "brightness", "value": 60,
	})
	if status != 200 || body["accepted"] != true {
		t.Fatalf("member bedroom command: %d %v", status, body)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/scenes/away/activate", guest, nil); status != http.StatusForbidden {
		t.Fatalf("guest sensitive scene status=%d", status)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/nl/command", guest, map[string]any{"text": "打开主卧吸顶灯"}); status != http.StatusForbidden {
		t.Fatalf("guest forbidden NL status=%d", status)
	}
	// Admin path works.
	if status, _, raw := env.jsonRequest(t, http.MethodPut, "/api/configs", admin, map[string]any{"presenceTimeoutMinutes": 20}); status != 200 {
		t.Fatalf("admin config update: %d %s", status, raw)
	}
}

func TestFloorplanFurnitureTypesImportExportAndDynamicDevice(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")

	status, plan, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", admin, nil)
	if status != 200 {
		t.Fatalf("get floorplan: %d %s", status, raw)
	}
	if len(plan["rooms"].([]any)) != 3 || len(plan["furniture"].([]any)) != 15 {
		t.Fatalf("demo floorplan counts rooms=%d furniture=%d", len(plan["rooms"].([]any)), len(plan["furniture"].([]any)))
	}

	// Room CRUD writes through the floorplan JSON document.
	room := map[string]any{"id": "room-balcony", "name": "阳台", "color": "#abc", "bounds": map[string]any{"minX": 5, "maxX": 7, "minZ": 0, "maxZ": 3}}
	status, created, raw := env.jsonRequest(t, http.MethodPost, "/api/rooms", admin, room)
	if status != http.StatusCreated || created["id"] != "room-balcony" {
		t.Fatalf("create room: %d %s", status, raw)
	}
	status, rooms, raw := env.arrayRequest(t, http.MethodGet, "/api/rooms", admin, nil)
	if status != 200 || len(rooms) != 4 {
		t.Fatalf("list rooms: %d %s", status, raw)
	}
	room["name"] = "休闲阳台"
	status, updated, raw := env.jsonRequest(t, http.MethodPut, "/api/rooms/room-balcony", admin, room)
	if status != 200 || updated["name"] != "休闲阳台" {
		t.Fatalf("update room: %d %s", status, raw)
	}
	status, _, raw = env.jsonRequest(t, http.MethodDelete, "/api/rooms/room-balcony", admin, nil)
	if status != 200 {
		t.Fatalf("delete room: %d %s", status, raw)
	}

	// Furniture CRUD + filters.
	item := map[string]any{"id": "furn-test-lamp", "name": "测试落地灯", "category": "light", "roomId": "room-study", "position": []float64{1, 0, -1.0}, "rotationY": 0.2, "dimensions": []float64{0.4, 1.6, 0.4}, "notes": "可移动"}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/furniture", admin, item)
	if status != http.StatusCreated {
		t.Fatalf("create furniture: %d %s", status, raw)
	}
	item["position"] = []float64{1.5, 0, -0.7}
	status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/furniture/furn-test-lamp", admin, item)
	if status != 200 {
		t.Fatalf("update furniture: %d %s", status, raw)
	}
	status, filtered, raw := env.arrayRequest(t, http.MethodGet, "/api/furniture?roomId=room-study&category=light&keyword=测试", admin, nil)
	if status != 200 || len(filtered) != 1 {
		t.Fatalf("filter furniture: %d %s", status, raw)
	}
	if filtered[0].(map[string]any)["position"].([]any)[0].(float64) != 1.5 {
		t.Fatalf("updated position not persisted: %v", filtered[0])
	}
	if status, _, _ := env.jsonRequest(t, http.MethodDelete, "/api/furniture/furn-test-lamp", admin, nil); status != 200 {
		t.Fatalf("delete furniture status=%d", status)
	}

	// Register a new device type at runtime; no core code change needed.
	humidifierType := map[string]any{
		"code": "humidifier", "name": "智能加湿器", "category": "humidifier", "icon": "droplet",
		"defaultDimensions": []float64{0.36, 0.42, 0.36},
		"capabilities": []any{
			map[string]any{"key": "power", "label": "电源", "type": "boolean", "writable": true},
			map[string]any{"key": "targetHumidity", "label": "目标湿度", "type": "range", "writable": true, "min": 30, "max": 80, "step": 1, "unit": "%"},
		},
	}
	status, typ, raw := env.jsonRequest(t, http.MethodPost, "/api/furniture-types", admin, humidifierType)
	if status != http.StatusCreated || typ["code"] != "humidifier" || len(typ["defaultDimensions"].([]any)) != 3 {
		t.Fatalf("register humidifier: %d %s", status, raw)
	}
	status, types, raw := env.arrayRequest(t, http.MethodGet, "/api/furniture-types", admin, nil)
	if status != 200 || len(types) < 7 {
		t.Fatalf("list furniture types: %d %s", status, raw)
	}

	// JSON import with 20+ items, including a smart humidifier without device row.
	items := make([]map[string]any, 0, 22)
	items = append(items, map[string]any{
		"id": "furn-humidifier", "name": "客厅加湿器", "category": "humidifier", "roomId": "room-living",
		"deviceId": "dev-humidifier-1", "position": []float64{-3, 0, 0}, "rotationY": 0, "dimensions": []float64{0.4, 0.8, 0.4},
	})
	for i := 0; i < 21; i++ {
		col, row := i%7, i/7
		items = append(items, map[string]any{
			"id": fmt.Sprintf("furn-import-%02d", i+1), "name": fmt.Sprintf("导入家具 %02d", i+1), "category": "table",
			"roomId": "room-living", "position": []float64{-3.6 + float64(col)*0.4, 0, -2.6 + float64(row)*0.4}, "rotationY": 0, "dimensions": []float64{0.28, 0.28, 0.28},
		})
	}
	status, imported, raw := env.jsonRequest(t, http.MethodPost, "/api/furniture/import", admin, items)
	if status != 200 || int(num(t, imported["imported"])) != 22 {
		t.Fatalf("JSON import: %d %s", status, raw)
	}
	devices := devicesByID(t, env, admin)
	humidifier, ok := devices["dev-humidifier-1"]
	if !ok {
		t.Fatal("smart imported furniture did not create device")
	}
	if len(humidifier["capabilities"].([]any)) != 2 {
		t.Fatalf("dynamic device capabilities: %v", humidifier)
	}
	for _, command := range []map[string]any{
		{"requestId": "hum-power", "capabilityKey": "power", "value": true},
		{"requestId": "hum-target", "capabilityKey": "targetHumidity", "value": 55},
	} {
		status, body, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-humidifier-1/commands", admin, command)
		if status != 200 || body["accepted"] != true {
			t.Fatalf("dynamic humidifier control: %d %s", status, raw)
		}
	}
	devices = devicesByID(t, env, admin)
	if devices["dev-humidifier-1"]["state"].(map[string]any)["targetHumidity"].(float64) != 55 {
		t.Fatalf("humidifier state: %v", devices["dev-humidifier-1"]["state"])
	}

	// Frontend sends {format, content}; backend must unwrap it as well.
	wrappedContent, _ := json.Marshal([]map[string]any{{
		"id": "furn-wrapper-1", "name": "包装导入家具", "category": "table", "roomId": "room-study",
		"position": []float64{1.2, 0, -1.0}, "rotationY": 0, "dimensions": []float64{0.5, 0.5, 0.5},
	}})
	status, wrapped, raw := env.jsonRequest(t, http.MethodPost, "/api/furniture/import", admin, map[string]any{"format": "json", "content": string(wrappedContent)})
	if status != 200 || int(num(t, wrapped["imported"])) != 1 {
		t.Fatalf("frontend wrapped import: %d %s", status, raw)
	}

	// CSV import with 20 rows, then JSON/CSV export.
	var csvBuf bytes.Buffer
	w := csv.NewWriter(&csvBuf)
	_ = w.Write([]string{"id", "name", "category", "roomId", "deviceId", "position", "rotationY", "dimensions", "notes"})
	for i := 0; i < 20; i++ {
		x := -0.55 + float64(i%2)*0.4
		z := -3.0 + float64(i/2)*0.35
		position := fmt.Sprintf("[%.2f,0,%.2f]", x, z)
		_ = w.Write([]string{fmt.Sprintf("csv-furn-%02d", i+1), fmt.Sprintf("CSV 家具 %02d", i+1), "cabinet", "room-living", "", position, "0", "[0.16,0.16,0.16]", "csv"})
	}
	w.Flush()
	req, _ := http.NewRequest(http.MethodPost, env.server.URL+"/api/furniture/import", bytes.NewReader(csvBuf.Bytes()))
	req.Header.Set("Content-Type", "text/csv")
	req.Header.Set("Authorization", "Bearer "+admin)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ = io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != 200 || !strings.Contains(string(raw), `"imported":20`) {
		t.Fatalf("CSV import: %d %s", res.StatusCode, raw)
	}

	status, jsonExport := env.request(t, http.MethodGet, "/api/furniture/export?format=json", admin, nil)
	if status != 200 || !json.Valid(jsonExport) {
		t.Fatalf("JSON export: %d %s", status, jsonExport)
	}
	var exported []map[string]any
	if err := json.Unmarshal(jsonExport, &exported); err != nil || len(exported) < 20 {
		t.Fatalf("JSON export count=%d err=%v", len(exported), err)
	}
	status, csvExport := env.request(t, http.MethodGet, "/api/furniture/export?format=csv", admin, nil)
	if status != 200 || !strings.Contains(string(csvExport), "id,name,category") || strings.Count(strings.TrimSpace(string(csvExport)), "\n") < 20 {
		t.Fatalf("CSV export: %d %s", status, string(csvExport[:min(len(csvExport), 200)]))
	}

	// Device CRUD for arbitrary capabilities.
	customDevice := map[string]any{
		"deviceId": "dev-custom-sensor", "name": "临时传感器", "deviceType": "环境传感器", "roomId": "room-study",
		"online": true, "state": map[string]any{}, "capabilities": []any{
			map[string]any{"key": "power", "label": "电源", "type": "boolean", "writable": true},
		},
	}
	if status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/devices/dev-custom-sensor", admin, customDevice); status != 200 {
		t.Fatalf("upsert device: %d %s", status, raw)
	}
	if _, exists := devicesByID(t, env, admin)["dev-custom-sensor"]; !exists {
		t.Fatal("custom device not present in snapshot")
	}
	if status, _, raw = env.jsonRequest(t, http.MethodDelete, "/api/devices/dev-custom-sensor", admin, nil); status != 200 {
		t.Fatalf("delete device: %d %s", status, raw)
	}

	// Complete device type CRUD (update + delete after the dynamic device has been controlled).
	humidifierType["name"] = "智能加湿器 Pro"
	if status, updatedType, raw := env.jsonRequest(t, http.MethodPut, "/api/furniture-types/humidifier", admin, humidifierType); status != 200 || updatedType["name"] != "智能加湿器 Pro" {
		t.Fatalf("update device type: %d %s", status, raw)
	}
	if status, _, raw := env.jsonRequest(t, http.MethodGet, "/api/furniture-types/humidifier", admin, nil); status != 200 {
		t.Fatalf("get device type: %d %s", status, raw)
	}
	if status, _, raw := env.jsonRequest(t, http.MethodDelete, "/api/furniture-types/humidifier", admin, nil); status != 200 {
		t.Fatalf("delete device type: %d %s", status, raw)
	}

	// PUT floorplan remains compatible and increments version when the current version is sent.
	status, currentPlan, raw := env.jsonRequest(t, http.MethodGet, "/api/floorplan", admin, nil)
	if status != 200 {
		t.Fatalf("reload floorplan before put: %d %s", status, raw)
	}
	status, saved, raw := env.jsonRequest(t, http.MethodPut, "/api/floorplan", admin, currentPlan)
	if status != 200 || num(t, saved["floorplanVersion"]) <= num(t, currentPlan["floorplanVersion"]) {
		t.Fatalf("put floorplan: %d %s", status, raw)
	}
}

func TestDeviceCommandsFaultRetryHistoryAndWS(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	ctx := context.Background()

	// Manual override period comes from hot config.
	status, _, raw := env.jsonRequest(t, http.MethodPut, "/api/configs", admin, map[string]any{"manualOverrideMinutes": 5})
	if status != 200 {
		t.Fatalf("update config: %d %s", status, raw)
	}
	command := map[string]any{"requestId": "req-light-1", "capabilityKey": "brightness", "value": 35}
	status, first, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, command)
	if status != 200 || first["accepted"] != true || first["status"] != "SUCCEEDED" {
		t.Fatalf("command: %d %s", status, raw)
	}
	firstVersion := num(t, first["stateVersion"])
	if firstVersion <= 15 {
		t.Fatalf("stateVersion did not increment: %v", firstVersion)
	}
	overrides := first["manualOverrides"].([]any)
	if len(overrides) != 1 || overrides[0].(map[string]any)["capabilityKey"] != "brightness" {
		t.Fatalf("manual override missing: %v", first["manualOverrides"])
	}
	expires, _ := time.Parse(time.RFC3339, overrides[0].(map[string]any)["expiresAt"].(string))
	if d := time.Until(expires); d < 4*time.Minute || d > 6*time.Minute {
		t.Fatalf("manual override duration expected ~5m, got %v", d)
	}

	status, duplicate, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/command", admin, command)
	if status != 200 || num(t, duplicate["stateVersion"]) != firstVersion {
		t.Fatalf("idempotency: %d %s", status, raw)
	}
	changed := map[string]any{"requestId": "req-light-1", "capabilityKey": "brightness", "value": 80}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/command", admin, changed); status != http.StatusConflict {
		t.Fatalf("different payload same requestId status=%d", status)
	}
	// Concurrent identical requests are still idempotent and share one version.
	var concurrentWG sync.WaitGroup
	versions := make(chan float64, 4)
	concurrentStatuses := make(chan int, 4)
	for i := 0; i < 4; i++ {
		concurrentWG.Add(1)
		go func() {
			defer concurrentWG.Done()
			body, _ := json.Marshal(map[string]any{"requestId": "concurrent-req", "capabilityKey": "brightness", "value": 47})
			req, _ := http.NewRequest(http.MethodPost, env.server.URL+"/api/devices/dev-light-living/commands", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+admin)
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				concurrentStatuses <- 0
				return
			}
			defer res.Body.Close()
			raw, _ := io.ReadAll(res.Body)
			var out map[string]any
			_ = json.Unmarshal(raw, &out)
			if version, ok := out["stateVersion"].(float64); ok {
				versions <- version
			}
			concurrentStatuses <- res.StatusCode
		}()
	}
	concurrentWG.Wait()
	close(versions)
	close(concurrentStatuses)
	for code := range concurrentStatuses {
		if code != http.StatusOK {
			t.Fatalf("concurrent idempotent status=%d", code)
		}
	}
	var sharedVersion float64
	seen := 0
	for v := range versions {
		if seen == 0 {
			sharedVersion = v
		} else if v != sharedVersion {
			t.Fatalf("concurrent duplicate returned different versions: %v vs %v", v, sharedVersion)
		}
		seen++
	}
	if seen != 4 {
		t.Fatalf("expected 4 idempotent responses, got %d", seen)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, map[string]any{"requestId": "bad-range", "capabilityKey": "brightness", "value": 101}); status != http.StatusBadRequest {
		t.Fatalf("invalid range status=%d", status)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, map[string]any{"requestId": "readonly", "capabilityKey": "powerWatts", "value": 1}); status != http.StatusBadRequest {
		t.Fatalf("readonly status=%d", status)
	}

	if status, aliasSnap, raw := env.jsonRequest(t, http.MethodGet, "/api/devices", admin, nil); status != 200 || len(aliasSnap["devices"].([]any)) != 6 {
		t.Fatalf("devices alias: %d %s", status, raw)
	}
	status, history, raw := env.jsonRequest(t, http.MethodGet, "/api/devices/dev-light-living/state-logs?range=24h", admin, nil)
	if status != 200 || history["metricKey"] != "brightness" || len(history["points"].([]any)) < 24 {
		t.Fatalf("state logs: %d %s", status, raw)
	}
	status, historyAlias, _ := env.jsonRequest(t, http.MethodGet, "/api/devices/dev-light-living/history?range=24h", admin, nil)
	if status != 200 || historyAlias["metricKey"] != "brightness" {
		t.Fatalf("history alias failed")
	}
	baseline := devicesByID(t, env, admin)["dev-light-living"]
	firstVersion = baseline["stateVersion"].(float64)
	baselineBrightness := baseline["state"].(map[string]any)["brightness"].(float64)

	// Timeout fault: initial + one automatic retry fail -> 504, no state/version change.
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/fault", admin, map[string]any{"mode": "timeout", "failCount": 2})
	if status != 200 {
		t.Fatalf("inject timeout: %d %s", status, raw)
	}
	timeoutReq := map[string]any{"requestId": "req-timeout", "capabilityKey": "brightness", "value": 60}
	status, timedOut, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, timeoutReq)
	if status != http.StatusGatewayTimeout {
		t.Fatalf("timeout status=%d body=%s", status, raw)
	}
	if timedOut["accepted"] != false || timedOut["status"] != "FAILED" || num(t, timedOut["retryCount"]) != 1 {
		t.Fatalf("timeout response: %v", timedOut)
	}
	if num(t, timedOut["stateVersion"]) != firstVersion || timedOut["state"].(map[string]any)["brightness"].(float64) != baselineBrightness {
		t.Fatalf("timeout changed state: %v", timedOut)
	}
	device, err := env.store.GetDevice(ctx, "dev-light-living")
	if err != nil || device.State["brightness"].(float64) != baselineBrightness || device.StateVersion != int64(firstVersion) {
		t.Fatalf("DB state changed on timeout: %+v err=%v", device, err)
	}
	// Frontend manual retry uses the same requestId and payload.
	status, retried, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, timeoutReq)
	if status != 200 || retried["accepted"] != true || num(t, retried["stateVersion"]) <= firstVersion {
		t.Fatalf("manual retry: %d %s", status, raw)
	}
	if num(t, retried["retryCount"]) < 2 {
		t.Fatalf("manual retry count not recorded: %v", retried["retryCount"])
	}
	cmdRecord, err := env.store.GetCommand(ctx, "req-timeout")
	if err != nil || cmdRecord.Status != "SUCCEEDED" || cmdRecord.RetryCount < 2 || cmdRecord.Source != "manual" {
		t.Fatalf("command record: %+v err=%v", cmdRecord, err)
	}

	// Offline fault with two failures also leaves state unchanged and maps to 503.
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/fault", admin, map[string]any{"mode": "offline", "failCount": 2})
	if status != 200 {
		t.Fatalf("inject offline: %d %s", status, raw)
	}
	offlineReq := map[string]any{"requestId": "req-offline", "capabilityKey": "brightness", "value": 70}
	status, offline, _ := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, offlineReq)
	if status != http.StatusServiceUnavailable || offline["accepted"] != false {
		t.Fatalf("offline status=%d body=%v", status, offline)
	}
	status, _, _ = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, offlineReq)
	if status != 200 {
		t.Fatalf("offline manual retry status=%d", status)
	}

	// WS authenticates via query token, sends snapshot first, then an ordered delta.
	wsURL := "ws" + strings.TrimPrefix(env.server.URL, "http") + "/ws/state?token=" + admin
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var firstFrame map[string]any
	if err := conn.ReadJSON(&firstFrame); err != nil {
		t.Fatal(err)
	}
	if firstFrame["type"] != "snapshot" || firstFrame["devices"] == nil {
		t.Fatalf("first WS frame not snapshot: %v", firstFrame)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-ac-living/commands", admin, map[string]any{
		"requestId": "req-ws-1", "capabilityKey": "fanSpeed", "value": "high",
	})
	if status != 200 {
		t.Fatalf("ws command: %d %s", status, raw)
	}
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var delta model.WsDelta
	if err := conn.ReadJSON(&delta); err != nil {
		t.Fatal(err)
	}
	if delta.Type != "device_state_delta" || delta.DeviceID != "dev-ac-living" || delta.Patch["fanSpeed"] != "high" {
		t.Fatalf("unexpected WS delta: %+v", delta)
	}
	// Environment update broadcasts env_updated after its transaction commits.
	status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/env/room-study", admin, map[string]any{
		"temperature": 24, "humidity": 50, "illuminance": 400, "presence": false, "sensorOnline": true,
	})
	if status != 200 {
		t.Fatalf("ws env update: %d %s", status, raw)
	}
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var envFrame map[string]any
	if err := conn.ReadJSON(&envFrame); err != nil {
		t.Fatal(err)
	}
	if envFrame["type"] != "env_updated" || envFrame["roomId"] != "room-study" {
		t.Fatalf("unexpected env WS frame: %v", envFrame)
	}
	if _, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(env.server.URL, "http")+"/ws/state", nil); err == nil {
		t.Fatal("WS without token must fail")
	}
}

func TestScenesDynamicThermalDelayedRestartAndPartialFailure(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	ctx := context.Background()

	status, scenes, raw := env.arrayRequest(t, http.MethodGet, "/api/scenes", admin, nil)
	if status != 200 || len(scenes) < 3 {
		t.Fatalf("list scenes: %d %s", status, raw)
	}
	// Home scene defaults to summer and delegates AC target to thermal strategy.
	status, home, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes/home/activate", admin, nil)
	if status != 200 || home["accepted"] != true || home["status"] != "SUCCEEDED" || !strings.Contains(fmt.Sprint(home["reason"]), "夏季") {
		t.Fatalf("home activate: %d %s", status, raw)
	}
	ac, _ := env.store.GetDevice(ctx, "dev-ac-living")
	if ac.State["targetTemp"].(float64) != 26 || ac.State["power"] != true || ac.State["mode"] != "cool" {
		t.Fatalf("summer AC state=%v", ac.State)
	}
	if status, cfg, raw := env.jsonRequest(t, http.MethodGet, "/api/configs", admin, nil); status != 200 || cfg["activeMode"] != "home" {
		t.Fatalf("active mode after home: %d %s", status, raw)
	}
	status, winter, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes/home/activate", admin, map[string]any{
		"season": "winter", "indoorTemp": 15, "outdoorTemp": 3, "humidity": 55,
	})
	if status != 200 || winter["accepted"] != true || !strings.Contains(fmt.Sprint(winter["reason"]), "冬季") {
		t.Fatalf("winter activate: %d %s", status, raw)
	}
	ac, _ = env.store.GetDevice(ctx, "dev-ac-living")
	if ac.State["mode"] != "heat" || ac.State["targetTemp"].(float64) != 20 || ac.State["power"] != true {
		t.Fatalf("winter AC state=%v", ac.State)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/scenes/home/activate", admin, map[string]any{"humidity": 101}); status != http.StatusBadRequest {
		t.Fatalf("invalid env humidity status=%d", status)
	}

	// Scene CRUD + delayed action.
	scene := map[string]any{
		"id": "custom-delay", "name": "延时测试", "description": "one immediate one delayed",
		"actions": []any{
			map[string]any{"deviceId": "dev-light-living", "patch": map[string]any{"power": true, "brightness": 44.0}, "delayMs": 0},
			map[string]any{"deviceId": "dev-curtain-living", "patch": map[string]any{"openness": 10.0}, "delayMs": 450},
		},
		"condition": map[string]any{"dynamicThermal": false},
	}
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/scenes", admin, scene)
	if status != http.StatusCreated {
		t.Fatalf("create scene: %d %s", status, raw)
	}
	scene["name"] = "延时测试改名"
	if status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/scenes/custom-delay", admin, scene); status != 200 {
		t.Fatalf("update scene: %d %s", status, raw)
	}
	status, trigger, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes/custom-delay/trigger", admin, nil)
	if status != 200 || trigger["status"] != "RUNNING" {
		t.Fatalf("trigger delayed scene: %d %s", status, raw)
	}
	execID := num(t, trigger["executionId"])
	status, exec, raw := env.jsonRequest(t, http.MethodGet, fmt.Sprintf("/api/scene-executions/%d", int(execID)), admin, nil)
	if status != 200 || exec["status"] != "RUNNING" || len(exec["actions"].([]any)) != 2 {
		t.Fatalf("running execution: %d %s", status, raw)
	}

	// Simulated service restart: a brand new service resumes overdue work.
	time.Sleep(550 * time.Millisecond)
	hub := presentation.NewHub()
	restarted := control.New(env.store, hub.Broadcast)
	if err := restarted.ProcessPendingScenes(ctx); err != nil {
		t.Fatal(err)
	}
	status, exec, raw = env.jsonRequest(t, http.MethodGet, fmt.Sprintf("/api/scene-executions/%d", int(execID)), admin, nil)
	if status != 200 || exec["status"] != "SUCCEEDED" || num(t, exec["completed"]) != 2 {
		t.Fatalf("resumed execution: %d %s", status, raw)
	}
	curtain, _ := env.store.GetDevice(ctx, "dev-curtain-living")
	if curtain.State["openness"].(float64) != 10 {
		t.Fatalf("delayed curtain action did not run: %v", curtain.State)
	}
	if status, _, raw = env.jsonRequest(t, http.MethodDelete, "/api/scenes/custom-delay", admin, nil); status != 200 {
		t.Fatalf("delete scene: %d %s", status, raw)
	}

	// Partial failure: scene actions already succeeded are not rolled back.
	partial := map[string]any{
		"id": "partial-scene", "name": "部分失败", "actions": []any{
			map[string]any{"deviceId": "dev-light-living", "patch": map[string]any{"power": true, "brightness": 33.0}, "delayMs": 0},
			map[string]any{"deviceId": "dev-curtain-living", "patch": map[string]any{"openness": 25.0}, "delayMs": 0},
		},
	}
	if status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/scenes", admin, partial); status != 201 {
		t.Fatalf("create partial scene: %d %s", status, raw)
	}
	if status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-curtain-living/fault", admin, map[string]any{"mode": "timeout", "failCount": 2}); status != 200 {
		t.Fatalf("fault curtain: %d %s", status, raw)
	}
	status, trigger, raw = env.jsonRequest(t, http.MethodPost, "/api/scenes/partial-scene/trigger", admin, nil)
	if status != 200 || trigger["status"] != "PARTIAL" || trigger["accepted"] != true {
		t.Fatalf("partial trigger: %d %s", status, raw)
	}
	status, exec, raw = env.jsonRequest(t, http.MethodGet, fmt.Sprintf("/api/scene-executions/%d", int(num(t, trigger["executionId"]))), admin, nil)
	if status != 200 || !strings.Contains(fmt.Sprint(exec["explanation"]), "部分完成") || num(t, exec["completed"]) != 1 || num(t, exec["failed"]) != 1 {
		t.Fatalf("partial execution: %d %s", status, raw)
	}
	light, _ := env.store.GetDevice(ctx, "dev-light-living")
	if light.State["brightness"].(float64) != 33 {
		t.Fatalf("successful scene action rolled back: %v", light.State)
	}
}

func TestEnvironmentFiveLevelArbitrationConfigHotUpdateAndWorkerRace(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	ctx := context.Background()

	// Frontend management center uses these canonical aliases.
	status, aliasCfg, raw := env.jsonRequest(t, http.MethodPut, "/api/configs", admin, map[string]any{
		"summerTargetTemp": 25, "winterTargetTemp": 21, "transitionTargetTemp": 24,
		"hysteresis": 2, "humidityHigh": 75, "illuminanceLow": 130,
		"unoccupiedOffMinutes": 12, "manualOverrideMinutes": 5, "awaySuppressLighting": true,
	})
	if status != 200 || aliasCfg["summerTargetTemp"].(float64) != 25 || aliasCfg["hysteresis"].(float64) != 2 ||
		aliasCfg["humidityHigh"].(float64) != 75 || aliasCfg["illuminanceLow"].(float64) != 130 ||
		aliasCfg["unoccupiedOffMinutes"].(float64) != 12 || aliasCfg["awaySuppressLighting"] != true {
		t.Fatalf("frontend config aliases: %d %s", status, raw)
	}
	// Hot update includes manual override duration and thresholds.
	status, cfg, raw := env.jsonRequest(t, http.MethodPut, "/api/configs", admin, map[string]any{
		"lowIlluminance": 120, "illuminanceHysteresis": 40, "lightBrightness": 70, "lightColorTemp": 4200,
		"highHumidity": 70, "humidityHysteresis": 8, "dehumidifyHumidity": 50,
		"manualOverrideMinutes": 5, "presenceTimeoutMinutes": 1,
		"safetyMaxTemp": 38, "safetyMaxHumidity": 90,
	})
	if status != 200 || cfg["lightColorTemp"].(float64) != 4200 || cfg["manualOverrideMinutes"].(float64) != 5 {
		t.Fatalf("config update: %d %s", status, raw)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPut, "/api/configs", admin, map[string]any{"lightBrightness": 200}); status != http.StatusBadRequest {
		t.Fatalf("invalid config must be rejected, status=%d", status)
	}

	// Manual brightness takeover blocks brightness only, not color temperature.
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, map[string]any{
		"requestId": "override-brightness", "capabilityKey": "brightness", "value": 88,
	})
	if status != 200 {
		t.Fatalf("manual override command: %d %s", status, raw)
	}
	status, reading, raw := env.jsonRequest(t, http.MethodPut, "/api/env/room-living", admin, map[string]any{
		"temperature": 24, "humidity": 50, "illuminance": 10, "presence": true, "sensorOnline": true,
	})
	if status != 200 {
		t.Fatalf("low light update: %d %s", status, raw)
	}
	if reading["roomId"] != "room-living" || reading["illuminance"].(float64) != 10 ||
		reading["occupancy"] != true || reading["presence"] != true {
		t.Fatalf("reading response: %v", reading)
	}
	status, latest, raw := env.arrayRequest(t, http.MethodGet, "/api/env/latest", admin, nil)
	if status != 200 || len(latest) < 3 {
		t.Fatalf("env latest: %d %s", status, raw)
	}
	status, currentCfg, raw := env.jsonRequest(t, http.MethodGet, "/api/configs", admin, nil)
	if status != 200 || currentCfg["lowIlluminance"].(float64) != 120 {
		t.Fatalf("get config: %d %s", status, raw)
	}
	devices := devicesByID(t, env, admin)
	light := devices["dev-light-living"]
	lightState := light["state"].(map[string]any)
	if lightState["brightness"].(float64) != 88 {
		t.Fatalf("manual brightness override was overwritten: %v", lightState)
	}
	if lightState["colorTemp"].(float64) != 4200 {
		t.Fatalf("brightness override incorrectly blocked colorTemp: %v", lightState)
	}
	if lightState["power"] != true {
		t.Fatalf("low light should turn lamp on: %v", lightState)
	}

	// High humidity starts dehumidification through AC dry mode.
	status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/env/room-living", admin, map[string]any{
		"temperature": 24, "humidity": 85, "illuminance": 500, "presence": true, "sensorOnline": true,
	})
	if status != 200 {
		t.Fatalf("high humidity update: %d %s", status, raw)
	}
	devices = devicesByID(t, env, admin)
	acState := devices["dev-ac-living"]["state"].(map[string]any)
	if acState["power"] != true || acState["mode"] != "dry" {
		t.Fatalf("high humidity did not trigger dehumidify: %v", acState)
	}

	// No-presence timeout turns off a lamp with no override.
	study, err := env.store.GetDevice(ctx, "dev-light-study")
	if err != nil {
		t.Fatal(err)
	}
	study.State["power"] = true
	study.ManualOverrides = []model.ManualOverride{}
	study.StateVersion++
	if err := env.store.UpsertDevice(ctx, *study); err != nil {
		t.Fatal(err)
	}
	status, evaluation, raw := env.jsonRequest(t, http.MethodPost, "/api/env/evaluate", admin, nil)
	if status != 200 {
		t.Fatalf("manual evaluate: %d %s", status, raw)
	}
	if len(evaluation["explanations"].([]any)) == 0 || len(evaluation["triggered"].([]any)) == 0 || evaluation["summary"] == "" {
		t.Fatalf("evaluation compatibility response: %v", evaluation)
	}
	study, _ = env.store.GetDevice(ctx, "dev-light-study")
	if study.State["power"] != false {
		t.Fatalf("no-presence timeout did not turn lamp off: %v", study.State)
	}

	// Away mode suppresses low-light fill even if a lamp was left on.
	if status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes/away/activate", admin, nil); status != 200 {
		t.Fatalf("away activate: %d %s", status, raw)
	}
	live, _ := env.store.GetDevice(ctx, "dev-light-living")
	live.State["power"] = true
	live.ManualOverrides = []model.ManualOverride{}
	if err := env.store.UpsertDevice(ctx, *live); err != nil {
		t.Fatal(err)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/env/room-living", admin, map[string]any{
		"temperature": 24, "humidity": 50, "illuminance": 5, "presence": true, "sensorOnline": true,
	})
	if status != 200 {
		t.Fatalf("away env update: %d %s", status, raw)
	}
	live, _ = env.store.GetDevice(ctx, "dev-light-living")
	if live.State["power"] != false {
		t.Fatalf("away mode failed to suppress low-light fill: %v", live.State)
	}

	// P0 safety overrides P1 manual power takeover.
	status, _, raw = env.jsonRequest(t, http.MethodPost, "/api/devices/dev-ac-living/commands", admin, map[string]any{
		"requestId": "ac-manual-off", "capabilityKey": "power", "value": false,
	})
	if status != 200 {
		t.Fatalf("manual AC off: %d %s", status, raw)
	}
	status, _, raw = env.jsonRequest(t, http.MethodPut, "/api/env/room-living", admin, map[string]any{
		"temperature": 40, "humidity": 50, "illuminance": 500, "presence": true, "sensorOnline": true,
	})
	if status != 200 {
		t.Fatalf("safety env update: %d %s", status, raw)
	}
	ac, _ := env.store.GetDevice(ctx, "dev-ac-living")
	if ac.State["power"] != true || ac.State["targetTemp"].(float64) != 24 || ac.State["mode"] != "cool" {
		t.Fatalf("P0 safety did not override manual takeover: %v", ac.State)
	}

	// Background periodic scan applies strategy without an HTTP evaluate call.
	study, _ = env.store.GetDevice(ctx, "dev-light-study")
	study.State["power"] = true
	study.ManualOverrides = []model.ManualOverride{}
	if err := env.store.UpsertDevice(ctx, *study); err != nil {
		t.Fatal(err)
	}
	workerCtx, cancel := context.WithCancel(context.Background())
	env.svc.StartWorkers(workerCtx, 50*time.Millisecond, 50*time.Millisecond)
	defer cancel()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		study, _ = env.store.GetDevice(ctx, "dev-light-study")
		if study.State["power"] == false {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if study.State["power"] != false {
		t.Fatalf("periodic environment worker did not scan and apply plan: %v", study.State)
	}

	// Concurrent env update/evaluate paths must be race-free.
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 4; i++ {
		wg.Add(2)
		go func(i int) {
			defer wg.Done()
			body, _ := json.Marshal(map[string]any{"temperature": 24 + float64(i)*0.2, "humidity": 50, "illuminance": 20, "presence": true, "sensorOnline": true})
			req, _ := http.NewRequest(http.MethodPut, env.server.URL+"/api/env/room-study", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+admin)
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				errs <- err
				return
			}
			_ = res.Body.Close()
			if res.StatusCode != 200 {
				errs <- fmt.Errorf("env update status %d", res.StatusCode)
			}
		}(i)
		go func() {
			defer wg.Done()
			req, _ := http.NewRequest(http.MethodPost, env.server.URL+"/api/env/evaluate", nil)
			req.Header.Set("Authorization", "Bearer "+admin)
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				errs <- err
				return
			}
			_ = res.Body.Close()
			if res.StatusCode != 200 {
				errs <- fmt.Errorf("evaluate status %d", res.StatusCode)
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
}

func TestNaturalLanguageSessionAmbiguityAndSingleUseConfirmation(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	ctx := context.Background()
	sessionID := "e3-session-1"

	status, result, raw := env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{
		"text": "把客厅空调调到 26 度", "sessionId": sessionID,
	})
	if status != 200 || result["status"] != "executed" || result["sessionId"] != sessionID {
		t.Fatalf("NL set temperature: %d %s", status, raw)
	}
	parsed := result["parsed"].(map[string]any)
	if parsed["room"] != "客厅" || parsed["device"] != "客厅空调" || parsed["action"] == "" || parsed["parameter"] == nil {
		t.Fatalf("parsed four-tuple: %v", parsed)
	}
	ac, _ := env.store.GetDevice(ctx, "dev-ac-living")
	if ac.State["targetTemp"].(float64) != 26 || ac.State["power"] != true {
		t.Fatalf("NL AC state: %v", ac.State)
	}

	status, result, raw = env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "调高一点", "sessionId": sessionID})
	if status != 200 || result["status"] != "executed" {
		t.Fatalf("NL relative increase: %d %s", status, raw)
	}
	ac, _ = env.store.GetDevice(ctx, "dev-ac-living")
	if ac.State["targetTemp"].(float64) != 26.5 {
		t.Fatalf("relative target expected 26.5, got %v", ac.State["targetTemp"])
	}
	status, result, raw = env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "关掉它", "sessionId": sessionID})
	if status != 200 || result["status"] != "executed" {
		t.Fatalf("NL pronoun off: %d %s", status, raw)
	}
	ac, _ = env.store.GetDevice(ctx, "dev-ac-living")
	if ac.State["power"] != false {
		t.Fatalf("pronoun command did not turn off referenced AC: %v", ac.State)
	}

	// Session IDs are scoped per user; another user reusing the same id cannot
	// overwrite or read the admin's conversation context.
	guest := env.login(t, "guest", "guest123")
	status, guestResult, raw := env.jsonRequest(t, http.MethodPost, "/api/nl/command", guest, map[string]any{"text": "打开客厅主灯", "sessionId": sessionID})
	if status != 200 || guestResult["status"] != "executed" {
		t.Fatalf("guest same-session command: %d %s", status, raw)
	}
	status, adminAgainNL, raw := env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "调高一点", "sessionId": sessionID})
	if status != 200 || adminAgainNL["status"] != "executed" {
		t.Fatalf("admin session after guest: %d %s", status, raw)
	}
	ac, _ = env.store.GetDevice(ctx, "dev-ac-living")
	if ac.State["targetTemp"].(float64) != 27 {
		t.Fatalf("session isolation lost admin context: %v", ac.State)
	}

	// Room/device ambiguity returns executable options.
	status, ambiguous, raw := env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "打开灯", "sessionId": "amb-session"})
	if status != 200 || ambiguous["status"] != "ambiguous" || len(ambiguous["ambiguityOptions"].([]any)) < 2 {
		t.Fatalf("NL ambiguity: %d %s", status, raw)
	}
	option := ambiguous["ambiguityOptions"].([]any)[0].(map[string]any)
	status, executed, raw := env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": option["commandText"], "sessionId": "amb-session"})
	if status != 200 || executed["status"] != "executed" {
		t.Fatalf("NL selected ambiguity option: %d %s", status, raw)
	}

	// Capability/value whitelist rejects out-of-range values.
	status, rejected, raw := env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "把客厅灯亮度调到 200%"})
	if status != 200 || rejected["status"] != "rejected" {
		t.Fatalf("NL invalid value: %d %s", status, raw)
	}

	// Door lock unlock requires one-time 60s confirmation.
	status, confirm, raw := env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "解锁入户门锁", "sessionId": "lock-session"})
	if status != 200 || confirm["status"] != "confirmation_required" {
		t.Fatalf("unlock confirmation request: %d %s", status, raw)
	}
	confirmation := confirm["confirmation"].(map[string]any)
	token := confirmation["confirmationToken"].(string)
	expires, _ := time.Parse(time.RFC3339, confirmation["expiresAt"].(string))
	if d := time.Until(expires); d < 50*time.Second || d > 65*time.Second {
		t.Fatalf("confirmation expiry should be 60s, got %v", d)
	}
	lock, _ := env.store.GetDevice(ctx, "dev-lock-front")
	if lock.State["locked"] != true {
		t.Fatal("lock unlocked before confirmation")
	}
	status, confirmed, raw := env.jsonRequest(t, http.MethodPost, "/api/confirmations/"+token, admin, nil)
	if status != 200 || confirmed["status"] != "executed" {
		t.Fatalf("confirm unlock: %d %s", status, raw)
	}
	lock, _ = env.store.GetDevice(ctx, "dev-lock-front")
	if lock.State["locked"] != false {
		t.Fatal("confirmation did not unlock door")
	}
	status, replay, raw := env.jsonRequest(t, http.MethodPost, "/api/confirmations/"+token, admin, nil)
	if status != 200 || replay["status"] != "rejected" || !strings.Contains(fmt.Sprint(replay["explanation"]), "仅可使用一次") {
		t.Fatalf("confirmation replay: %d %s", status, raw)
	}

	// Expired token is rejected even if never consumed.
	status, confirm, raw = env.jsonRequest(t, http.MethodPost, "/api/nl/command", admin, map[string]any{"text": "解锁入户门锁"})
	if status != 200 {
		t.Fatalf("second unlock request: %d %s", status, raw)
	}
	expiredToken := confirm["confirmation"].(map[string]any)["confirmationToken"].(string)
	if err := env.db.Model(&model.ConfirmationRecord{}).Where("token = ?", expiredToken).Update("expires_at", time.Now().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	status, expired, raw := env.jsonRequest(t, http.MethodPost, "/api/confirmations/"+expiredToken, admin, nil)
	if status != 200 || expired["status"] != "rejected" || !strings.Contains(fmt.Sprint(expired["explanation"]), "60 秒") {
		t.Fatalf("expired confirmation: %d %s", status, raw)
	}
}

func TestHabitMiningIsolationDedupDismissAcceptAndAutomationCRUD(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	member := env.login(t, "member", "member123")
	ctx := context.Background()

	// Demo seed has 10 observation days and 7 matching days -> 70% suggestion.
	status, suggestions, raw := env.arrayRequest(t, http.MethodGet, "/api/butler/suggestions", admin, nil)
	if status != 200 || len(suggestions) != 1 {
		t.Fatalf("admin suggestions: %d %s", status, raw)
	}
	card := suggestions[0].(map[string]any)
	if card["status"] != "pending" || card["coverageRate"].(float64) < 0.699 || card["hitDays"].(float64) != 7 || card["observationDays"].(float64) != 10 {
		t.Fatalf("habit card metrics: %v", card)
	}
	if !strings.Contains(fmt.Sprint(card["rationale"]), "70%") {
		t.Fatalf("habit rationale missing coverage: %v", card)
	}
	suggestionID := card["id"].(string)

	// Member starts isolated and sees no admin suggestion.
	status, memberSuggestions, raw := env.arrayRequest(t, http.MethodGet, "/api/butler/suggestions", member, nil)
	if status != 200 || len(memberSuggestions) != 0 {
		t.Fatalf("member suggestions should be isolated: %d %s", status, raw)
	}
	memberRow, err := env.store.FindUserByUsername(ctx, "member")
	if err != nil {
		t.Fatal(err)
	}
	base := time.Now().UTC().Truncate(time.Hour)
	for i := 1; i <= 10; i++ {
		day := base.AddDate(0, 0, -i)
		capability := "openness"
		deviceID := "dev-curtain-living"
		value := 80.0
		if i <= 7 {
			day = time.Date(day.Year(), day.Month(), day.Day(), 7, 15+(i%3-1)*5, 0, 0, time.UTC)
		} else {
			day = time.Date(day.Year(), day.Month(), day.Day(), 12+i, 0, 0, 0, time.UTC)
			deviceID = "dev-light-bedroom"
			capability = "brightness"
			value = float64(40 + i)
		}
		if err := env.store.CreateOperationLog(ctx, &model.OperationLogRecord{
			UserID: memberRow.ID, Username: "member", Method: "POST", Path: "/api/devices/" + deviceID + "/commands",
			Action: "device_command", DeviceID: deviceID, CapabilityKey: capability, Value: model.NewJSON(value),
			HTTPStatus: 200, Success: true, RequestID: fmt.Sprintf("member-habit-%d", i), CreatedAt: day,
		}); err != nil {
			t.Fatal(err)
		}
	}
	status, mineMember, raw := env.jsonRequest(t, http.MethodPost, "/api/butler/mine", member, nil)
	if status != 200 {
		t.Fatalf("member mine: %d %s", status, raw)
	}
	memberCards := mineMember["suggestions"].([]any)
	if len(memberCards) != 1 || memberCards[0].(map[string]any)["coverageRate"].(float64) < 0.699 {
		t.Fatalf("member mined suggestions: %v", memberCards)
	}
	status, adminAgain, raw := env.arrayRequest(t, http.MethodGet, "/api/butler/suggestions", admin, nil)
	if status != 200 || len(adminAgain) != 1 || adminAgain[0].(map[string]any)["id"] != suggestionID {
		t.Fatalf("admin list changed after member mining: %d %s", status, raw)
	}

	// Repeated mining deduplicates the same pattern.
	status, mineAgain, raw := env.jsonRequest(t, http.MethodPost, "/api/butler/mine", admin, nil)
	if status != 200 || len(mineAgain["suggestions"].([]any)) != 1 {
		t.Fatalf("habit dedup: %d %s", status, raw)
	}

	// Accept creates an automation rule.
	status, accepted, raw := env.jsonRequest(t, http.MethodPost, "/api/butler/suggestions/"+suggestionID+"/action", admin, map[string]any{"action": "accept"})
	if status != 200 || accepted["status"] != "accepted" {
		t.Fatalf("accept suggestion: %d %s", status, raw)
	}
	status, automations, raw := env.arrayRequest(t, http.MethodGet, "/api/automations", admin, nil)
	if status != 200 || len(automations) != 1 {
		t.Fatalf("automations after accept: %d %s", status, raw)
	}
	rule := automations[0].(map[string]any)
	if rule["suggestionId"] != suggestionID || rule["deviceId"] != "dev-light-living" || rule["capabilityKey"] != "brightness" || rule["triggerTime"] != "21:00" {
		t.Fatalf("automation created from habit: %v", rule)
	}
	// Re-mining does not duplicate or reopen accepted/dismissed suggestions.
	status, _, _ = env.jsonRequest(t, http.MethodPost, "/api/butler/mine", admin, nil)
	if status != 200 {
		t.Fatalf("re-mine admin status=%d", status)
	}

	// Dismiss suppresses member pattern persistently.
	memberID := memberCards[0].(map[string]any)["id"].(string)
	status, dismissed, raw := env.jsonRequest(t, http.MethodPost, "/api/butler/suggestions/"+memberID+"/action", member, map[string]any{"action": "dismiss"})
	if status != 200 || dismissed["status"] != "dismissed" {
		t.Fatalf("dismiss suggestion: %d %s", status, raw)
	}
	status, afterDismiss, raw := env.jsonRequest(t, http.MethodPost, "/api/butler/mine", member, nil)
	if status != 200 {
		t.Fatalf("member mine after dismiss: %d %s", status, raw)
	}
	memberAfter := afterDismiss["suggestions"].([]any)
	if len(memberAfter) != 1 || memberAfter[0].(map[string]any)["status"] != "dismissed" {
		t.Fatalf("dismissed pattern was recreated: %v", memberAfter)
	}

	// Manual automation CRUD and role restriction.
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/automations", member, map[string]any{"name": "x", "deviceId": "dev-light-living", "capabilityKey": "brightness", "value": 20, "triggerTime": "22:00"}); status != http.StatusForbidden {
		t.Fatalf("member automation create status=%d", status)
	}
	createRule := map[string]any{
		"name": "手动规则", "description": "前端管理页结构", "enabled": true, "trigger": "manual",
		"actions": []any{map[string]any{"deviceId": "dev-light-living", "capabilityKey": "brightness", "value": 20, "delayMs": 0}},
	}
	status, created, raw := env.jsonRequest(t, http.MethodPost, "/api/automations", admin, createRule)
	if status != http.StatusCreated || len(created["actions"].([]any)) != 1 {
		t.Fatalf("create automation: %d %s", status, raw)
	}
	ruleID := int(num(t, created["id"]))
	// Partial toggle request from the frontend switch must preserve actions.
	status, updated, raw := env.jsonRequest(t, http.MethodPut, fmt.Sprintf("/api/automations/%d", ruleID), admin, map[string]any{"enabled": false})
	if status != 200 || updated["enabled"] != false || len(updated["actions"].([]any)) != 1 {
		t.Fatalf("partial update automation: %d %s", status, raw)
	}
	status, updated, raw = env.jsonRequest(t, http.MethodPut, fmt.Sprintf("/api/automations/%d", ruleID), admin, map[string]any{"name": "手动规则改", "triggerTime": "22:30"})
	if status != 200 || updated["triggerTime"] != "22:30" || updated["name"] != "手动规则改" {
		t.Fatalf("update automation: %d %s", status, raw)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodDelete, fmt.Sprintf("/api/automations/%d", ruleID), admin, nil); status != 200 {
		t.Fatalf("delete automation status=%d", status)
	}
}

func TestOperationLogsCriticalPathsBlankSeedAndIdempotency(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	guest := env.login(t, "guest", "guest123")
	ctx := context.Background()
	adminRow, _ := env.store.FindUserByUsername(ctx, "admin")
	guestRow, _ := env.store.FindUserByUsername(ctx, "guest")

	if status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", admin, map[string]any{
		"requestId": "audit-command", "capabilityKey": "brightness", "value": 42,
	}); status != 200 {
		t.Fatalf("audit command: %d %s", status, raw)
	}
	if status, _, _ := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-bedroom/commands", guest, map[string]any{
		"requestId": "audit-forbidden", "capabilityKey": "brightness", "value": 42,
	}); status != http.StatusForbidden {
		t.Fatalf("guest forbidden command status=%d", status)
	}
	if status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/fault", admin, map[string]any{"mode": "none"}); status != 200 {
		t.Fatalf("audit fault: %d %s", status, raw)
	}
	if status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes/home/activate", admin, nil); status != 200 {
		t.Fatalf("audit scene: %d %s", status, raw)
	}

	adminLogs, err := env.store.ListOperationLogs(ctx, adminRow.ID, time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	foundCommand, foundFault, foundScene := false, false, false
	for _, log := range adminLogs {
		switch log.Action {
		case "device_command":
			if log.DeviceID == "dev-light-living" && log.CapabilityKey == "brightness" && log.RequestID == "audit-command" && log.Success && log.HTTPStatus == 200 {
				foundCommand = true
			}
		case "fault_injection":
			if log.DeviceID == "dev-light-living" && log.Success {
				foundFault = true
			}
		case "scene_activate":
			if strings.Contains(log.Path, "/scenes/home/activate") && log.Success {
				foundScene = true
			}
		}
	}
	if !foundCommand || !foundFault || !foundScene {
		t.Fatalf("critical operation logs missing command=%v fault=%v scene=%v logs=%+v", foundCommand, foundFault, foundScene, adminLogs)
	}
	guestLogs, err := env.store.ListOperationLogs(ctx, guestRow.ID, time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	foundForbidden := false
	for _, log := range guestLogs {
		if log.DeviceID == "dev-light-bedroom" && log.HTTPStatus == http.StatusForbidden && !log.Success {
			foundForbidden = true
		}
	}
	if !foundForbidden {
		t.Fatalf("guest overreach not logged: %+v", guestLogs)
	}

	// Demo seed is idempotent.
	if err := env.store.SeedMode(ctx, "demo"); err != nil {
		t.Fatal(err)
	}
	assertCount(t, env.db, &model.UserRecord{}, 3)
	assertCount(t, env.db, &model.FloorplanRecord{}, 1)
	assertCount(t, env.db, &model.DeviceRecord{}, 6)
	assertCount(t, env.db, &model.OperationLogRecord{}, 14) // 10 seed logs + 4 HTTP writes

	blank := newTestEnv(t, "blank")
	blankAdmin := blank.login(t, "admin", "admin123")
	assertCount(t, blank.db, &model.UserRecord{}, 1)
	assertCount(t, blank.db, &model.DeviceTypeRecord{}, 6)
	assertCount(t, blank.db, &model.FloorplanRecord{}, 0)
	assertCount(t, blank.db, &model.DeviceRecord{}, 0)
	assertCount(t, blank.db, &model.SceneRecord{}, 0)
	assertCount(t, blank.db, &model.EnvironmentReadingRecord{}, 0)
	assertCount(t, blank.db, &model.OperationLogRecord{}, 0)
	assertCount(t, blank.db, &model.HabitSuggestionRecord{}, 0)
	status, plan, raw := blank.jsonRequest(t, http.MethodGet, "/api/floorplan", blankAdmin, nil)
	if status != 200 || len(plan["rooms"].([]any)) != 0 || len(plan["furniture"].([]any)) != 0 {
		t.Fatalf("blank floorplan: %d %s", status, raw)
	}
	status, snap, raw := blank.jsonRequest(t, http.MethodGet, "/api/devices/snapshot", blankAdmin, nil)
	if status != 200 || len(snap["devices"].([]any)) != 0 {
		t.Fatalf("blank devices: %d %s", status, raw)
	}
	if status, _, _ := blank.jsonRequest(t, http.MethodPost, "/api/auth/login", "", map[string]any{"username": "member", "password": "member123"}); status != http.StatusUnauthorized {
		t.Fatalf("blank must not seed member account, status=%d", status)
	}
}

func assertCount(t *testing.T, db *gorm.DB, modelValue any, want int64) {
	t.Helper()
	var got int64
	if err := db.Model(modelValue).Count(&got).Error; err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("%T count=%d want=%d", modelValue, got, want)
	}
}

func TestWebSocketSceneProgressBroadcast(t *testing.T) {
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	wsURL := "ws" + strings.TrimPrefix(env.server.URL, "http") + "/ws/state?token=" + admin
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	var snapshot map[string]any
	if err := conn.ReadJSON(&snapshot); err != nil || snapshot["type"] != "snapshot" {
		t.Fatalf("ws snapshot: %v err=%v", snapshot, err)
	}
	scene := map[string]any{
		"id": "ws-progress-scene", "name": "WS 场景进度",
		"actions": []any{map[string]any{"deviceId": "dev-light-study", "capabilityKey": "power", "value": true, "delayMs": 0}},
	}
	if status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes", admin, scene); status != http.StatusCreated {
		t.Fatalf("create ws scene: %d %s", status, raw)
	}
	if status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/scenes/ws-progress-scene/trigger", admin, nil); status != 200 {
		t.Fatalf("trigger ws scene: %d %s", status, raw)
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	found := false
	for i := 0; i < 5; i++ {
		var frame map[string]any
		if err := conn.ReadJSON(&frame); err != nil {
			t.Fatalf("read ws frame %d: %v", i, err)
		}
		if frame["type"] == "scene_progress" {
			if frame["sceneId"] != "ws-progress-scene" || frame["status"] != "SUCCEEDED" || num(t, frame["completed"]) != 1 || num(t, frame["totalActions"]) != 1 {
				t.Fatalf("bad scene progress frame: %v", frame)
			}
			found = true
			break
		}
	}
	if !found {
		t.Fatal("scene_progress frame was not broadcast")
	}
}

func TestScheduledAutomationFiresOnceAndPersists(t *testing.T) {
	// Avoid a minute rollover between computing triggerTime and running the worker.
	if time.Now().Second() >= 56 {
		time.Sleep(time.Duration(61-time.Now().Second()) * time.Second)
	}
	env := newTestEnv(t, "demo")
	admin := env.login(t, "admin", "admin123")
	now := time.Now()
	payload := map[string]any{
		"name": "定时关灯验收", "enabled": true,
		"deviceId": "dev-light-living", "capabilityKey": "power", "value": false,
		"triggerTime": now.Format("15:04"), "daysOfWeek": "1,2,3,4,5,6,7",
	}
	status, created, raw := env.jsonRequest(t, http.MethodPost, "/api/automations", admin, payload)
	if status != http.StatusCreated {
		t.Fatalf("create automation: %d %s", status, raw)
	}
	if err := env.svc.ProcessAutomations(context.Background()); err != nil {
		t.Fatal(err)
	}
	_, snap, raw := env.jsonRequest(t, http.MethodGet, "/api/devices/snapshot", admin, nil)
	if len(snap["devices"].([]any)) == 0 {
		t.Fatalf("snapshot empty after automation: %s", raw)
	}
	device := snap["devices"].([]any)[0].(map[string]any)
	var light map[string]any
	for _, item := range snap["devices"].([]any) {
		d := item.(map[string]any)
		if d["deviceId"] == "dev-light-living" {
			light = d
			break
		}
	}
	if light == nil || light["state"].(map[string]any)["power"] != false {
		t.Fatalf("automation did not update light: %+v device=%+v", raw, device)
	}
	version := light["stateVersion"]
	if err := env.svc.ProcessAutomations(context.Background()); err != nil {
		t.Fatal(err)
	}
	_, snapAgain, _ := env.jsonRequest(t, http.MethodGet, "/api/devices/snapshot", admin, nil)
	for _, item := range snapAgain["devices"].([]any) {
		d := item.(map[string]any)
		if d["deviceId"] == "dev-light-living" && d["stateVersion"] != version {
			t.Fatalf("automation fired twice in one day: %v -> %v", version, d["stateVersion"])
		}
	}
	status, rawRules := env.request(t, http.MethodGet, "/api/automations", admin, nil)
	if status != http.StatusOK {
		t.Fatalf("list automations: %d %s", status, rawRules)
	}
	var rules []map[string]any
	if err := json.Unmarshal(rawRules, &rules); err != nil {
		t.Fatalf("decode automations: %v raw=%s", err, rawRules)
	}
	found := false
	for _, rule := range rules {
		if rule["name"] == "定时关灯验收" && rule["lastFiredOn"] == now.Format("2006-01-02") {
			found = true
		}
	}
	if !found {
		t.Fatalf("lastFiredOn not persisted in rule list: %+v created=%+v", rules, created)
	}
}

func TestDemoSeedUpgradeBackfillsMissingExtras(t *testing.T) {
	env := newTestEnv(t, "demo")
	ctx := context.Background()
	if err := env.db.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(&model.EnvironmentReadingRecord{}).Error; err != nil {
		t.Fatal(err)
	}
	if err := env.db.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(&model.StrategyConfigRecord{}).Error; err != nil {
		t.Fatal(err)
	}
	if err := env.db.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(&model.OperationLogRecord{}).Error; err != nil {
		t.Fatal(err)
	}
	if err := env.store.SeedMode(ctx, "demo"); err != nil {
		t.Fatal(err)
	}
	assertCount(t, env.db, &model.EnvironmentReadingRecord{}, 3)
	assertCount(t, env.db, &model.StrategyConfigRecord{}, 1)
	assertCount(t, env.db, &model.OperationLogRecord{}, 10)
}
