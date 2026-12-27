package control

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"github.com/hstardawn/smart-home/backend/internal/strategyclient"
)

type stubRemoteAgent struct {
	called bool
	req    strategyclient.AgentRunRequest
	resp   *strategyclient.AgentRunResponse
	err    error
}

func (s *stubRemoteAgent) RunAgent(_ context.Context, req strategyclient.AgentRunRequest) (*strategyclient.AgentRunResponse, error) {
	s.called = true
	s.req = req
	return s.resp, s.err
}

func previewAgentResponse() *strategyclient.AgentRunResponse {
	rule := map[string]any{
		"name": "每天 22:30 关闭客厅主灯", "description": "每天晚上十点半关闭客厅主灯",
		"enabled": true, "deviceId": "dev-light-living", "capabilityKey": "power", "value": false,
		"actions": []map[string]any{{
			"deviceId": "dev-light-living", "capabilityKey": "power", "value": false, "patch": map[string]any{"power": false},
		}},
		"triggerTime": "22:30", "trigger": "schedule:22:30", "daysOfWeek": "1,2,3,4,5,6,7", "source": "agent",
	}
	rawRule, _ := json.Marshal(rule)
	return &strategyclient.AgentRunResponse{
		Status: "preview_ready", Summary: "已生成自动化规则预览", Explanation: "工具校验完成",
		Preview: &strategyclient.AgentRulePreview{
			Kind: "automation_rule", Title: "自动化规则预览", Summary: "确认后将创建规则「每天 22:30 关闭客厅主灯」",
			Lines: []string{"触发条件：每天 22:30", "执行动作：关闭客厅主灯"},
			Rule:  rawRule,
			ToolCalls: []strategyclient.AgentToolCall{
				{Name: "list_devices", Summary: "已读取 1 台设备"},
				{Name: "build_automation_preview", Summary: "规则预览已生成"},
			},
		},
	}
}

func TestAgentPreviewCreatesRuleOnConfirmAndRejectsReplay(t *testing.T) {
	now := time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)
	env := newSimulationTestEnv(t, func() time.Time { return now })
	admin := testActor(t, env, "admin")
	stub := &stubRemoteAgent{resp: previewAgentResponse()}
	env.svc.SetRemoteAgent(stub)
	ctx := auth.WithUser(context.Background(), admin)
	before, err := env.store.ListAutomationRules(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}

	result, err := env.svc.AgentCommand(ctx, "每天晚上10点半关闭客厅主灯", "agent-session")
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "preview_required" || result.Preview == nil || result.Preview.PreviewToken == "" {
		t.Fatalf("unexpected preview response: %+v", result)
	}
	if !stub.called || stub.req.Text == "" || len(stub.req.Home.Devices) == 0 || stub.req.Home.Config["summerTargetTemp"] == nil {
		t.Fatalf("agent context was not sent correctly: %+v", stub.req)
	}
	if len(result.Preview.ToolCalls) != 2 || result.Preview.ExpiresAt == "" {
		t.Fatalf("preview metadata incomplete: %+v", result.Preview)
	}
	afterPreview, err := env.store.ListAutomationRules(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterPreview) != len(before) {
		t.Fatal("preview must not create a rule before confirmation")
	}

	confirmed, err := env.svc.ConfirmAgentPreview(ctx, result.Preview.PreviewToken)
	if err != nil {
		t.Fatal(err)
	}
	if confirmed.Status != "executed" || confirmed.Rule == nil || confirmed.Rule.ID == 0 {
		t.Fatalf("confirm did not create rule: %+v", confirmed)
	}
	if confirmed.Rule.UserID != admin.ID || confirmed.Rule.Source != "agent" || confirmed.Rule.TriggerTime != "22:30" {
		t.Fatalf("created rule metadata wrong: %+v", confirmed.Rule)
	}
	afterConfirm, err := env.store.ListAutomationRules(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterConfirm) != len(before)+1 {
		t.Fatalf("expected one created rule, before=%d after=%d", len(before), len(afterConfirm))
	}

	replay, err := env.svc.ConfirmAgentPreview(ctx, result.Preview.PreviewToken)
	if err != nil {
		t.Fatal(err)
	}
	if replay.Status != "rejected" || replay.Summary != "规则预览已确认" {
		t.Fatalf("replay should be rejected: %+v", replay)
	}
}

func TestAgentPreviewExpiryNonAdminAndAutoUnlockGuard(t *testing.T) {
	now := time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)
	env := newSimulationTestEnv(t, func() time.Time { return now })
	admin := testActor(t, env, "admin")
	member := testActor(t, env, "member")
	stub := &stubRemoteAgent{resp: previewAgentResponse()}
	env.svc.SetRemoteAgent(stub)
	adminCtx := auth.WithUser(context.Background(), admin)

	preview, err := env.svc.AgentCommand(adminCtx, "每天22:30关闭客厅主灯", "expiry")
	if err != nil || preview.Status != "preview_required" {
		t.Fatalf("preview failed: %+v err=%v", preview, err)
	}
	now = now.Add(agentPreviewTTL + time.Second)
	expired, err := env.svc.ConfirmAgentPreview(adminCtx, preview.Preview.PreviewToken)
	if err != nil {
		t.Fatal(err)
	}
	if expired.Status != "rejected" || expired.Summary != "规则预览已过期" {
		t.Fatalf("expired preview should reject: %+v", expired)
	}

	memberResult, err := env.svc.AgentCommand(auth.WithUser(context.Background(), member), "每天22:30关闭客厅主灯", "member")
	if err != nil {
		t.Fatal(err)
	}
	if memberResult.Status != "rejected" || memberResult.Summary != "需要管理员权限" {
		t.Fatalf("member must not get preview: %+v", memberResult)
	}

	unlockRule := map[string]any{
		"name": "自动解锁", "enabled": true, "deviceId": "dev-lock-front",
		"capabilityKey": "locked", "value": false,
		"actions":     []map[string]any{{"deviceId": "dev-lock-front", "capabilityKey": "locked", "value": false}},
		"triggerTime": "23:00", "daysOfWeek": "1,2,3,4,5,6,7",
	}
	raw, _ := json.Marshal(unlockRule)
	stub.resp = &strategyclient.AgentRunResponse{
		Status: "preview_ready", Summary: "预览",
		Preview: &strategyclient.AgentRulePreview{Kind: "automation_rule", Title: "解锁", Lines: []string{"解锁"}, Rule: raw},
	}
	blocked, err := env.svc.AgentCommand(adminCtx, "每天23点解锁入户门锁", "unlock")
	if err != nil {
		t.Fatal(err)
	}
	if blocked.Status != "rejected" || blocked.Summary != "高危规则已阻止" {
		t.Fatalf("auto unlock must be blocked: %+v", blocked)
	}
}

func TestAgentUnavailableAndAnswerPassThrough(t *testing.T) {
	env := newSimulationTestEnv(t, func() time.Time { return time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC) })
	admin := testActor(t, env, "admin")
	ctx := auth.WithUser(context.Background(), admin)

	env.svc.SetRemoteAgent(&stubRemoteAgent{err: errors.New("dial timeout")})
	failed, err := env.svc.AgentCommand(ctx, "每天22:30关闭客厅主灯", "down")
	if err != nil {
		t.Fatal(err)
	}
	if failed.Status != "rejected" || failed.Summary != "Agent 服务暂时不可用" {
		t.Fatalf("unexpected unavailable response: %+v", failed)
	}

	env.svc.SetRemoteAgent(&stubRemoteAgent{resp: &strategyclient.AgentRunResponse{
		Status: "answered", Summary: "全屋状态", Explanation: "当前 6 台设备在线 6 台。",
		ToolCalls: []strategyclient.AgentToolCall{{Name: "get_home_summary", Summary: "已汇总全屋"}},
	}})
	answered, err := env.svc.AgentCommand(ctx, "家里现在怎么样", "answer")
	if err != nil {
		t.Fatal(err)
	}
	if answered.Status != "answered" || len(answered.ToolCalls) != 1 || answered.Explanation == "" {
		t.Fatalf("answer pass-through failed: %+v", answered)
	}
}

func TestAgentHomeContextIncludesAllWholeHomeData(t *testing.T) {
	now := time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC)
	env := newSimulationTestEnv(t, func() time.Time { return now })
	admin := testActor(t, env, "admin")
	guest := testActor(t, env, "guest")
	env.addReading(t, model.EnvironmentReadingDTO{
		RoomID: "room-living", Temperature: 24, Humidity: 55, Illuminance: 120,
		Presence: true, Occupancy: true, SensorOnline: true, SensorStatus: "online",
	})
	adminCtx := auth.WithUser(context.Background(), admin)
	if _, err := env.svc.CreateAutomation(adminCtx, model.AutomationRuleDTO{
		UserID: admin.ID, Name: "上下文测试规则", Enabled: true,
		DeviceID: "dev-light-living", CapabilityKey: "power", Value: false,
		TriggerTime: "23:58", DaysOfWeek: "1,2,3,4,5,6,7",
	}); err != nil {
		t.Fatal(err)
	}
	if err := env.store.CreateOperationLog(context.Background(), &model.OperationLogRecord{
		UserID: admin.ID, DeviceID: "dev-light-living", CapabilityKey: "brightness",
		Value: model.NewJSON(40), Success: true, CreatedAt: now.Add(-time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	stub := &stubRemoteAgent{resp: &strategyclient.AgentRunResponse{
		Status: "answered", Summary: "全屋状态", Explanation: "ok",
	}}
	env.svc.SetRemoteAgent(stub)
	result, err := env.svc.AgentCommand(auth.WithUser(context.Background(), admin), "家里现在怎么样", "home-context")
	if err != nil || result.Status != "answered" {
		t.Fatalf("agent command failed: %+v err=%v", result, err)
	}
	home := stub.req.Home
	if len(home.Rooms) != 3 || len(home.Devices) == 0 || len(home.Furniture) == 0 || len(home.Environment) == 0 {
		t.Fatalf("basic whole-home context missing: rooms=%d devices=%d furniture=%d env=%d", len(home.Rooms), len(home.Devices), len(home.Furniture), len(home.Environment))
	}
	if len(home.Scenes) == 0 || len(home.Automations) == 0 || len(home.Activity) == 0 || len(home.OperationLogs) == 0 {
		t.Fatalf("extended context missing: scenes=%d automations=%d activity=%d logs=%d", len(home.Scenes), len(home.Automations), len(home.Activity), len(home.OperationLogs))
	}
	if home.Dashboard["home"] == nil || home.History["dev-light-living"] == nil || home.Config["summerTargetTemp"] == nil {
		t.Fatalf("dashboard/history/config missing: dashboard=%v history=%v config=%v", home.Dashboard, home.History, home.Config)
	}

	stub.resp = &strategyclient.AgentRunResponse{Status: "answered", Summary: "访客状态", Explanation: "ok"}
	if _, err := env.svc.AgentCommand(auth.WithUser(context.Background(), guest), "家里现在怎么样", "guest-context"); err != nil {
		t.Fatal(err)
	}
	guestHome := stub.req.Home
	if len(guestHome.Rooms) != 1 || guestHome.Rooms[0].RoomID != "room-living" {
		t.Fatalf("guest rooms not filtered: %+v", guestHome.Rooms)
	}
	if len(guestHome.Scenes) != 0 || len(guestHome.Automations) != 0 {
		t.Fatalf("guest should not receive scene/automation lists: scenes=%d automations=%d", len(guestHome.Scenes), len(guestHome.Automations))
	}
	for _, room := range guestHome.Rooms {
		if room.RoomID != "room-living" {
			t.Fatalf("guest leaked room %s", room.RoomID)
		}
	}
}

func TestAgentMultiActionRuleConfirmAndExecution(t *testing.T) {
	now := time.Date(2026, 12, 21, 9, 0, 0, 0, time.UTC) // Monday
	env := newSimulationTestEnv(t, func() time.Time { return now })
	admin := testActor(t, env, "admin")
	env.setDeviceState(t, "dev-light-living", map[string]any{"power": true, "brightness": 70.0})
	env.setDeviceState(t, "dev-curtain-living", map[string]any{"openness": 0.0})
	rule := map[string]any{
		"name": "每天 22:30 关闭客厅主灯并拉开客厅纱帘", "enabled": true,
		"deviceId": "dev-light-living", "capabilityKey": "power", "value": false,
		"actions": []map[string]any{
			{"deviceId": "dev-light-living", "capabilityKey": "power", "value": false},
			{"deviceId": "dev-curtain-living", "capabilityKey": "openness", "value": 100.0},
		},
		"triggerTime": "22:30", "daysOfWeek": "1,2,3,4,5,6,7", "source": "agent",
	}
	rawRule, _ := json.Marshal(rule)
	stub := &stubRemoteAgent{resp: &strategyclient.AgentRunResponse{
		Status: "preview_ready", Summary: "多动作规则预览",
		Preview: &strategyclient.AgentRulePreview{
			Kind: "automation_rule", Title: "自动化规则预览", Summary: "确认创建",
			Lines: []string{"触发条件：每天 22:30", "1. 关闭客厅主灯", "2. 拉开客厅纱帘"},
			Rule:  rawRule, ToolCalls: []strategyclient.AgentToolCall{{Name: "build_automation_preview", Summary: "2 个动作"}},
		},
	}}
	env.svc.SetRemoteAgent(stub)
	ctx := auth.WithUser(context.Background(), admin)

	preview, err := env.svc.AgentCommand(ctx, "每天22:30关闭客厅主灯并拉开客厅纱帘", "multi")
	if err != nil || preview.Status != "preview_required" || preview.Preview == nil {
		t.Fatalf("preview failed: %+v err=%v", preview, err)
	}
	confirmed, err := env.svc.ConfirmAgentPreview(ctx, preview.Preview.PreviewToken)
	if err != nil || confirmed.Status != "executed" || confirmed.Rule == nil || len(confirmed.Rule.Actions) != 2 {
		t.Fatalf("multi-action confirm failed: %+v err=%v", confirmed, err)
	}

	now = time.Date(2026, 12, 21, 22, 30, 0, 0, time.UTC)
	if err := env.svc.ProcessAutomations(context.Background()); err != nil {
		t.Fatal(err)
	}
	light, _ := env.store.GetDevice(context.Background(), "dev-light-living")
	curtain, _ := env.store.GetDevice(context.Background(), "dev-curtain-living")
	if light.State["power"] != false || curtain.State["openness"] != 100.0 {
		t.Fatalf("multi-action automation did not execute: light=%v curtain=%v", light.State, curtain.State)
	}
	secondVersion := light.StateVersion
	if err := env.svc.ProcessAutomations(context.Background()); err != nil {
		t.Fatal(err)
	}
	lightAgain, _ := env.store.GetDevice(context.Background(), "dev-light-living")
	if lightAgain.StateVersion != secondVersion {
		t.Fatal("automation fired twice on the same day")
	}
}
