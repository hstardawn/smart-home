package control

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"github.com/hstardawn/smart-home/backend/internal/strategy"
)

type SceneEnvironment struct {
	Season      strategy.Season `json:"season"`
	IndoorTemp  *float64        `json:"indoorTemp,omitempty"`
	OutdoorTemp *float64        `json:"outdoorTemp,omitempty"`
	Humidity    *float64        `json:"humidity,omitempty"`
}

type SceneTriggerResult struct {
	SceneID      string `json:"sceneId"`
	ExecutionID  uint   `json:"executionId"`
	Accepted     bool   `json:"accepted"`
	Status       string `json:"status"`
	Progress     int    `json:"progress"`
	TotalActions int    `json:"totalActions,omitempty"`
	Completed    int    `json:"completed,omitempty"`
	Failed       int    `json:"failed,omitempty"`
	Reason       string `json:"reason,omitempty"`
	Explanation  string `json:"explanation"`
}

type sceneProgressEvent struct {
	Type               string `json:"type"`
	ExecutionID        uint   `json:"executionId"`
	SceneID            string `json:"sceneId"`
	Status             string `json:"status"`
	CurrentActionIndex int    `json:"currentActionIndex,omitempty"`
	ActionIndex        int    `json:"actionIndex,omitempty"`
	CurrentAction      string `json:"currentAction,omitempty"`
	DeviceID           string `json:"deviceId,omitempty"`
	Progress           int    `json:"progress"`
	TotalActions       int    `json:"totalActions"`
	Completed          int    `json:"completed"`
	Failed             int    `json:"failed"`
	Explanation        string `json:"explanation,omitempty"`
	UpdatedAt          string `json:"updatedAt"`
}

func (s *Service) ListScenes(ctx context.Context) ([]model.SceneDTO, error) {
	out, err := s.store.ListScenes(ctx)
	return out, normalize(err)
}

func (s *Service) GetScene(ctx context.Context, id string) (*model.SceneDTO, error) {
	out, err := s.store.GetScene(ctx, id)
	return out, normalize(err)
}

func (s *Service) CreateScene(ctx context.Context, dto model.SceneDTO) (*model.SceneDTO, error) {
	if dto.ID == "" {
		dto.ID = dto.SceneID
	}
	if dto.ID == "" {
		dto.ID = randomID("scene")
	}
	dto.SceneID = dto.ID
	dto.Actions = normalizeSceneActions(dto.Actions)
	if err := validateScene(dto); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	out, err := s.store.CreateScene(ctx, dto)
	return out, normalize(err)
}

func (s *Service) UpdateScene(ctx context.Context, id string, dto model.SceneDTO) (*model.SceneDTO, error) {
	dto.ID, dto.SceneID = id, id
	dto.Actions = normalizeSceneActions(dto.Actions)
	if err := validateScene(dto); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	out, err := s.store.UpdateScene(ctx, id, dto)
	return out, normalize(err)
}

func (s *Service) DeleteScene(ctx context.Context, id string) error {
	return normalize(s.store.DeleteScene(ctx, id))
}

func (s *Service) GetSceneExecution(ctx context.Context, id uint) (*model.SceneExecutionDTO, error) {
	out, err := s.store.GetSceneExecution(ctx, id)
	return out, normalize(err)
}

func (s *Service) ActivateScene(ctx context.Context, sceneID string, env *SceneEnvironment) (*SceneTriggerResult, error) {
	scene, err := s.store.GetScene(ctx, sceneID)
	if err != nil {
		return nil, normalize(err)
	}
	actor, _ := auth.UserFromContext(ctx)
	if actor.ID != 0 && !auth.CanTriggerSensitiveScene(actor, sceneID) {
		return nil, fmt.Errorf("%w: guest 不能触发离家或睡眠等敏感场景", ErrForbidden)
	}
	if env == nil {
		env = &SceneEnvironment{}
	}
	env.Season = strategy.Season(strings.ToLower(strings.TrimSpace(string(env.Season))))
	if env.Season == "" {
		env.Season = strategy.SeasonSummer
	}
	if env.Season != strategy.SeasonSummer && env.Season != strategy.SeasonWinter && env.Season != strategy.SeasonTransition {
		return nil, fmt.Errorf("%w: season 必须为 summer、winter 或 transition", ErrInvalid)
	}
	if env.OutdoorTemp != nil && (*env.OutdoorTemp < -60 || *env.OutdoorTemp > 60) {
		return nil, fmt.Errorf("%w: outdoorTemp 超出范围", ErrInvalid)
	}
	if env.Humidity != nil && (*env.Humidity < 0 || *env.Humidity > 100) {
		return nil, fmt.Errorf("%w: humidity 必须在 0 到 100 之间", ErrInvalid)
	}
	if env.IndoorTemp != nil && (*env.IndoorTemp < -20 || *env.IndoorTemp > 55) {
		return nil, fmt.Errorf("%w: indoorTemp 超出范围", ErrInvalid)
	}
	cfg, err := s.config(ctx)
	if err != nil {
		return nil, err
	}
	dynamicThermal := sceneID == "home"
	conditionSet := false
	if scene.Condition != nil {
		if v, ok := scene.Condition["dynamicThermal"].(bool); ok {
			dynamicThermal = v
			conditionSet = true
		}
	}

	actions := normalizeSceneActions(scene.Actions)
	var thermalReason string
	for i := range actions {
		device, err := s.getDevice(ctx, actions[i].DeviceID)
		if err != nil {
			return nil, err
		}
		if actor.ID != 0 && !auth.CanControlDevice(actor, device.RoomID, s.deviceKind(ctx, device)) {
			return nil, fmt.Errorf("%w: 游客只能控制客厅灯与窗帘", ErrForbidden)
		}
		_, hasTargetInPatch := actions[i].Patch["targetTemp"]
		useThermal := hasCapability(device, "targetTemp") && hasTargetInPatch && (dynamicThermal || !conditionSet)
		if useThermal {
			var reason string
			actions[i].Patch, reason = thermalPatch(device, actions[i].Patch, env, cfg)
			if reason != "" {
				thermalReason = reason
			}
		}
		if _, err := s.sim.ValidatePatch(device, actions[i].Patch); err != nil {
			return nil, fmt.Errorf("%w: 设备 %s 动作无效：%v", ErrInvalid, device.DeviceID, err)
		}
	}

	actorID := uint(0)
	if actor.ID != 0 {
		actorID = actor.ID
	}
	exec, err := s.store.CreateSceneExecution(ctx, sceneID, actorID, actions, "场景已创建，正在按动作顺序执行。")
	if err != nil {
		return nil, normalize(err)
	}
	if err := s.setActiveMode(ctx, sceneID); err != nil {
		return nil, err
	}

	s.sceneMu.Lock()
	_ = s.processDueLocked(ctx, &exec.ID)
	s.sceneMu.Unlock()
	if updated, getErr := s.store.GetSceneExecution(ctx, exec.ID); getErr == nil {
		exec = updated
	}
	reason := thermalReason
	if reason == "" {
		reason = exec.Explanation
	}
	progress := 0
	if exec.TotalActions > 0 {
		progress = (exec.Completed + exec.Failed) * 100 / exec.TotalActions
	}
	return &SceneTriggerResult{
		SceneID: sceneID, ExecutionID: exec.ID, Accepted: exec.Status != "FAILED",
		Status: exec.Status, Progress: progress, TotalActions: exec.TotalActions,
		Completed: exec.Completed, Failed: exec.Failed, Reason: reason, Explanation: exec.Explanation,
	}, nil
}

func (s *Service) ProcessPendingScenes(ctx context.Context) error {
	s.sceneMu.Lock()
	defer s.sceneMu.Unlock()
	return s.processDueLocked(ctx, nil)
}

func (s *Service) processDueLocked(ctx context.Context, executionFilter *uint) error {
	due, err := s.store.ListDueSceneActions(ctx, s.now().UTC())
	if err != nil {
		return normalize(err)
	}
	var firstErr error
	for i := range due {
		action := due[i]
		if executionFilter != nil && action.ExecutionID != *executionFilter {
			continue
		}
		nowTime := s.now().UTC()
		claimed, err := s.store.ClaimSceneAction(ctx, action.ID, nowTime)
		if err != nil {
			if firstErr == nil {
				firstErr = normalize(err)
			}
			continue
		}
		if !claimed {
			continue
		}
		var patch map[string]any
		_ = decodeRawJSON(action.Patch, &patch)
		execErr := s.applyPatchContinue(ctx, action.DeviceID, patch, "scene")
		status := "SUCCEEDED"
		errText := ""
		if execErr != nil {
			status = "FAILED"
			errText = execErr.Error()
			if firstErr == nil {
				firstErr = execErr
			}
		}
		_ = s.store.FinishSceneAction(ctx, action.ID, status, errText, s.now().UTC())
		exec, recalcErr := s.store.RecalculateSceneExecution(ctx, action.ExecutionID)
		if recalcErr != nil {
			if firstErr == nil {
				firstErr = normalize(recalcErr)
			}
			continue
		}
		progress := 0
		if exec.TotalActions > 0 {
			progress = (exec.Completed + exec.Failed) * 100 / exec.TotalActions
		}
		s.broadcastEvent(sceneProgressEvent{
			Type: "scene_progress", ExecutionID: exec.ID, SceneID: exec.SceneID,
			Status: exec.Status, CurrentActionIndex: action.ActionIndex, ActionIndex: action.ActionIndex,
			CurrentAction: action.DeviceID, DeviceID: action.DeviceID, Progress: progress,
			TotalActions: exec.TotalActions, Completed: exec.Completed, Failed: exec.Failed,
			Explanation: exec.Explanation, UpdatedAt: s.now().UTC().Format(time.RFC3339Nano),
		})
	}
	return firstErr
}

func thermalPatch(d *model.DeviceDTO, base map[string]any, env *SceneEnvironment, cfg model.StrategyConfigDTO) (map[string]any, string) {
	indoor := floatValue(d.State["ambientTemp"], 26)
	if env.IndoorTemp != nil {
		indoor = *env.IndoorTemp
	}
	outdoor := 32.0
	if env.OutdoorTemp != nil {
		outdoor = *env.OutdoorTemp
	}
	humidity := 55.0
	if env.Humidity != nil {
		humidity = *env.Humidity
	}
	manualOverride := false
	for _, override := range d.ManualOverrides {
		if override.CapabilityKey == "targetTemp" || override.CapabilityKey == "power" {
			if _, active := manualOverrideUntil(override.ExpiresAt, time.Now()); active {
				manualOverride = true
				break
			}
		}
	}
	in := strategy.ThermalInput{
		Season: env.Season, IndoorTemp: indoor, IndoorHumidity: humidity,
		OutdoorTemp: outdoor, OutdoorHumidity: 60,
		Running: boolValue(d.State["power"]), Mode: stringValue(d.State["mode"], "cool"),
		TargetTemp: floatValue(d.State["targetTemp"], 26), ManualOverride: manualOverride,
		SummerTargetTemp: cfg.SummerTargetTemp, WinterTargetTemp: cfg.WinterTargetTemp,
		TransitionTargetTemp: cfg.TransitionTargetTemp, Hysteresis: cfg.Hysteresis,
		Now: time.Now().UTC(),
	}
	decision := strategy.EvaluateThermal(in)
	out := make(map[string]any, len(base)+3)
	for k, v := range base {
		out[k] = v
	}
	out["power"] = decision.Power
	if decision.Mode != "" && decision.Mode != "vent" {
		out["mode"] = decision.Mode
	}
	if decision.TargetTemp > 0 {
		out["targetTemp"] = decision.TargetTemp
	}
	return out, decision.Reason
}

func normalizeSceneActions(actions []model.SceneAction) []model.SceneAction {
	out := make([]model.SceneAction, len(actions))
	copy(out, actions)
	for i := range out {
		if len(out[i].Patch) > 0 {
			continue
		}
		if out[i].CapabilityKey != "" && out[i].Value != nil {
			out[i].Patch = map[string]any{out[i].CapabilityKey: out[i].Value}
		}
	}
	return out
}

func validateScene(dto model.SceneDTO) error {
	if strings.TrimSpace(dto.ID) == "" || strings.TrimSpace(dto.Name) == "" {
		return fmt.Errorf("id 和 name 必填")
	}
	if len(dto.Actions) == 0 {
		return fmt.Errorf("actions 不能为空")
	}
	for i, action := range dto.Actions {
		if strings.TrimSpace(action.DeviceID) == "" || len(action.Patch) == 0 {
			return fmt.Errorf("actions[%d] 需要 deviceId 和非空 patch", i)
		}
		if action.DelayMs < 0 {
			return fmt.Errorf("actions[%d].delayMs 不能为负", i)
		}
	}
	return nil
}

func hasCapability(d *model.DeviceDTO, key string) bool {
	for _, cap := range d.Capabilities {
		if cap.Key == key {
			return true
		}
	}
	return false
}

func floatValue(v any, fallback float64) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case float32:
		return float64(n)
	case int:
		return float64(n)
	case int64:
		return float64(n)
	default:
		return fallback
	}
}

func boolValue(v any) bool { b, _ := v.(bool); return b }

func stringValue(v any, fallback string) string {
	if s, ok := v.(string); ok {
		return s
	}
	return fallback
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
