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

type stubRemoteNL struct {
	called bool
	req    strategyclient.NLParseRequest
	resp   *strategyclient.NLParseResponse
	err    error
}

func (s *stubRemoteNL) ParseNL(_ context.Context, req strategyclient.NLParseRequest) (*strategyclient.NLParseResponse, error) {
	s.called = true
	s.req = req
	return s.resp, s.err
}

func testActor(t *testing.T, env *simulationTestEnv, username string) model.UserDTO {
	t.Helper()
	record, err := env.store.FindUserByUsername(context.Background(), username)
	if err != nil {
		t.Fatal(err)
	}
	var allowed []string
	if len(record.AllowedRooms.JSON) > 0 {
		if err := json.Unmarshal(record.AllowedRooms.JSON, &allowed); err != nil {
			t.Fatal(err)
		}
	}
	return model.UserDTO{ID: record.ID, Username: record.Username, Role: record.Role, AllowedRooms: allowed}
}

func TestRemoteNLIntentExecutesThroughControlPipeline(t *testing.T) {
	now := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	env := newSimulationTestEnv(t, func() time.Time { return now })
	actor := testActor(t, env, "admin")
	stub := &stubRemoteNL{resp: &strategyclient.NLParseResponse{
		Status: "intent_ready", Summary: "远程策略已理解", Explanation: "已通过能力白名单",
		Intents: []strategyclient.Intent{{DeviceID: "dev-light-living", CapabilityKey: "brightness", Value: 80.0}},
	}}
	env.svc.SetRemoteNLStrategy(stub)

	ctx := auth.WithUser(context.Background(), actor)
	result, err := env.svc.NLCommand(ctx, "zephyr please adjust fixture one", "remote-session")
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "executed" || result.SessionID != "remote-session" {
		t.Fatalf("unexpected NL result: %+v", result)
	}
	if !stub.called || stub.req.Text == "" || stub.req.User.UserID == "" {
		t.Fatalf("strategy service was not called correctly: %+v", stub.req)
	}
	foundLight := false
	for _, device := range stub.req.Devices {
		if device.DeviceID == "dev-light-living" {
			foundLight = device.DeviceType == "light"
		}
	}
	if !foundLight {
		t.Fatalf("remote payload missing canonical device type: %+v", stub.req.Devices)
	}
	light, err := env.store.GetDevice(context.Background(), "dev-light-living")
	if err != nil {
		t.Fatal(err)
	}
	if light.State["brightness"] != 80.0 {
		t.Fatalf("remote intent did not update device: %v", light.State)
	}
	session, err := env.store.GetNLSession(context.Background(), actor.ID, "remote-session")
	if err != nil {
		t.Fatal(err)
	}
	if session.DeviceID != "dev-light-living" || session.LastAction != "brightness" {
		t.Fatalf("remote intent session not persisted: %+v", session)
	}
	broadcast := false
	env.eventsMu.Lock()
	for _, event := range env.events {
		if delta, ok := event.(model.WsDelta); ok && delta.Type == "device_state_delta" && delta.DeviceID == "dev-light-living" {
			broadcast = true
		}
	}
	env.eventsMu.Unlock()
	if !broadcast {
		t.Fatal("remote intent execution did not broadcast state delta")
	}
}

func TestRemoteNLFailureFallsBackToLocalRuleAndValidationSkipsRemote(t *testing.T) {
	env := newSimulationTestEnv(t, func() time.Time { return time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC) })
	actor := testActor(t, env, "admin")
	stub := &stubRemoteNL{err: errors.New("dial tcp: timeout")}
	env.svc.SetRemoteNLStrategy(stub)
	ctx := auth.WithUser(context.Background(), actor)

	result, err := env.svc.NLCommand(ctx, "qwerty unknown phrase", "fallback-session")
	if err != nil {
		t.Fatal(err)
	}
	if !stub.called || result.Status != "rejected" || result.Summary != "未能识别或未找到设备" {
		t.Fatalf("expected local fallback response after remote failure: called=%v result=%+v", stub.called, result)
	}

	stub.called = false
	outOfRange, err := env.svc.NLCommand(ctx, "把客厅空调调到45度", "")
	if err != nil {
		t.Fatal(err)
	}
	if stub.called || outOfRange.Status != "rejected" || outOfRange.Summary != "参数超出允许范围" {
		t.Fatalf("explicit range validation must stay local: called=%v result=%+v", stub.called, outOfRange)
	}
}

func TestRemoteNLConfirmationAndAmbiguityStayAuthorized(t *testing.T) {
	env := newSimulationTestEnv(t, func() time.Time { return time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC) })
	admin := testActor(t, env, "admin")
	stub := &stubRemoteNL{resp: &strategyclient.NLParseResponse{
		Status: "confirmation_required", Summary: "请求解锁",
		TargetDeviceID: "dev-lock-front", TargetCapability: "locked", TargetValue: false,
	}}
	env.svc.SetRemoteNLStrategy(stub)
	ctx := auth.WithUser(context.Background(), admin)

	confirm, err := env.svc.NLCommand(ctx, "zephyr open entry gate", "remote-lock")
	if err != nil {
		t.Fatal(err)
	}
	if confirm.Status != "confirmation_required" || confirm.Confirmation == nil {
		t.Fatalf("expected remote confirmation flow: %+v", confirm)
	}
	lock, _ := env.store.GetDevice(context.Background(), "dev-lock-front")
	if lock.State["locked"] != true {
		t.Fatal("lock changed before confirmation")
	}
	confirmed, err := env.svc.ConfirmAction(ctx, confirm.Confirmation.ConfirmationToken)
	if err != nil || confirmed.Status != "executed" {
		t.Fatalf("confirmation failed: %+v err=%v", confirmed, err)
	}
	lock, _ = env.store.GetDevice(context.Background(), "dev-lock-front")
	if lock.State["locked"] != false {
		t.Fatalf("confirmation did not unlock: %v", lock.State)
	}

	stub.resp = &strategyclient.NLParseResponse{
		Status: "ambiguous",
		AmbiguityOptions: []strategyclient.AmbiguityOption{
			{OptionID: "device-dev-ac-living", Label: "客厅空调", CommandText: "打开客厅空调"},
			{OptionID: "device-dev-light-living", Label: "客厅主灯", CommandText: "打开客厅主灯"},
			{OptionID: "device-dev-light-bedroom", Label: "主卧吸顶灯", CommandText: "打开主卧吸顶灯"},
		},
	}
	guest := testActor(t, env, "guest")
	guestCtx := auth.WithUser(context.Background(), guest)
	ambiguous, err := env.svc.NLCommand(guestCtx, "zephyr select any fixture", "remote-amb")
	if err != nil {
		t.Fatal(err)
	}
	if ambiguous.Status != "ambiguous" || len(ambiguous.AmbiguityOptions) != 1 || ambiguous.AmbiguityOptions[0].Label != "客厅主灯" {
		t.Fatalf("guest ambiguity was not filtered: %+v", ambiguous.AmbiguityOptions)
	}
}
