package strategyclient

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestParseNLSendsInternalTokenAndDecodesIntent(t *testing.T) {
	var got NLParseRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/internal/v1/nl/parse" {
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("X-Internal-Token") != "secret-token" {
			t.Fatalf("missing internal token: %q", r.Header.Get("X-Internal-Token"))
		}
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatalf("decode request: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"intent_ready","summary":"已理解","explanation":"ok","intents":[{"deviceId":"dev-ac-living","capabilityKey":"targetTemp","value":25.5}]}`))
	}))
	defer server.Close()

	client := New(server.URL+"/", "secret-token", time.Second)
	if client == nil {
		t.Fatal("client must be configured")
	}
	min, max := 16.0, 30.0
	response, err := client.ParseNL(context.Background(), NLParseRequest{
		Text: "再调低一点", SessionID: "s-1",
		User: UserContext{UserID: "1", Role: "admin"},
		Devices: []Device{{
			DeviceID: "dev-ac-living", Name: "客厅空调", DeviceType: "ac",
			RoomID: "room-living", RoomName: "客厅", Online: true,
			Capabilities: []Capability{{Key: "targetTemp", Writable: true, Type: "range", Min: &min, Max: &max}},
			State:        map[string]any{"targetTemp": 26.0},
		}},
		Rooms:   []Room{{RoomID: "room-living", Name: "客厅"}},
		Context: &ConversationContext{DeviceID: "dev-ac-living", CapabilityKey: "targetTemp", Value: 26.0},
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Status != "intent_ready" || len(response.Intents) != 1 || response.Intents[0].CapabilityKey != "targetTemp" || response.Intents[0].Value != 25.5 {
		t.Fatalf("unexpected response: %+v", response)
	}
	if got.Text != "再调低一点" || got.Context == nil || got.Context.DeviceID != "dev-ac-living" || got.Devices[0].DeviceType != "ac" {
		t.Fatalf("unexpected payload: %+v", got)
	}
}

func TestParseNLReturnsErrorOnNon2xx(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, `{"detail":"invalid internal token"}`, http.StatusUnauthorized)
	}))
	defer server.Close()
	_, err := New(server.URL, "bad", time.Second).ParseNL(context.Background(), NLParseRequest{Text: "开灯"})
	if err == nil || !strings.Contains(err.Error(), "401") {
		t.Fatalf("expected status error, got %v", err)
	}
}

func TestParseNLHonorsTimeoutAndNilClient(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(150 * time.Millisecond)
		_, _ = w.Write([]byte(`{"status":"intent_ready"}`))
	}))
	defer server.Close()
	start := time.Now()
	if _, err := New(server.URL, "", 25*time.Millisecond).ParseNL(context.Background(), NLParseRequest{Text: "开灯"}); err == nil {
		t.Fatal("expected timeout error")
	}
	if elapsed := time.Since(start); elapsed > 120*time.Millisecond {
		t.Fatalf("client did not honor timeout: %v", elapsed)
	}
	if New("  ", "", time.Second) != nil {
		t.Fatal("blank URL should disable the strategy client")
	}
	var nilClient *Client
	if _, err := nilClient.ParseNL(context.Background(), NLParseRequest{Text: "开灯"}); err == nil {
		t.Fatal("nil client must return an error")
	}
}

func TestRunAgentPostsHomeContextAndDecodesPreview(t *testing.T) {
	var got AgentRunRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/v1/agent/run" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if r.Header.Get("X-Internal-Token") != "agent-secret" {
			t.Fatalf("missing token header")
		}
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatalf("decode request: %v", err)
		}
		_, _ = w.Write([]byte(`{"status":"preview_ready","summary":"ok","preview":{"kind":"automation_rule","title":"预览","summary":"确认","lines":["每天 22:30"],"rule":{"name":"规则"},"toolCalls":[{"name":"list_devices","summary":"1 台"}]}}`))
	}))
	defer server.Close()

	client := New(server.URL, "agent-secret", time.Second)
	response, err := client.RunAgent(context.Background(), AgentRunRequest{
		Text: "每天22:30关闭客厅主灯", SessionID: "s-agent",
		User: UserContext{UserID: "1", Role: "admin"},
		Home: AgentHomeContext{
			Rooms: []Room{{RoomID: "room-living", Name: "客厅"}},
			Devices: []Device{{
				DeviceID: "dev-light-living", Name: "客厅主灯", DeviceType: "light",
				DisplayType: "智能调光", RoomID: "room-living", RoomName: "客厅", Online: true,
				Capabilities: []Capability{{Key: "power", Label: "开关", Type: "boolean", Writable: true}},
				State:        map[string]any{"power": true},
			}},
			Config:      map[string]any{"summerTargetTemp": 26.0},
			Environment: []map[string]any{{"roomId": "room-living", "temperature": 24.0}},
			Dashboard:   map[string]any{"home": map[string]any{"roomCount": 1.0}},
			History:     map[string]map[string]any{"dev-light-living": {"metricLabel": "亮度"}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if response.Status != "preview_ready" || response.Preview == nil || string(response.Preview.Rule) != `{"name":"规则"}` {
		t.Fatalf("unexpected agent response: %+v", response)
	}
	if got.Home.Devices[0].DisplayType != "智能调光" || got.Home.Config["summerTargetTemp"] != 26.0 || got.Text == "" {
		t.Fatalf("agent payload not encoded correctly: %+v", got)
	}
	if len(got.Home.Environment) != 1 || got.Home.Dashboard["home"] == nil || got.Home.History["dev-light-living"] == nil {
		t.Fatalf("expanded whole-home payload missing: %+v", got.Home)
	}
}
