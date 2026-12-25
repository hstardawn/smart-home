package control

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/device"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/gorm"
)

func (s *Service) Snapshot(ctx context.Context) (*model.DeviceSnapshot, error) {
	snap, err := s.store.Snapshot(ctx)
	return snap, normalize(err)
}

func (s *Service) GetDevice(ctx context.Context, id string) (*model.DeviceDTO, error) {
	dto, err := s.store.GetDevice(ctx, id)
	return dto, normalize(err)
}

func (s *Service) SnapshotMaps() []map[string]any {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	snap, err := s.store.Snapshot(ctx)
	if err != nil {
		return []map[string]any{}
	}
	raw, _ := json.Marshal(snap.Devices)
	var out []map[string]any
	_ = json.Unmarshal(raw, &out)
	if out == nil {
		out = []map[string]any{}
	}
	return out
}

func (s *Service) UpsertDevice(ctx context.Context, dto model.DeviceDTO) error {
	if strings.TrimSpace(dto.DeviceID) == "" || strings.TrimSpace(dto.Name) == "" || strings.TrimSpace(dto.RoomID) == "" || len(dto.Capabilities) == 0 {
		return fmt.Errorf("%w: deviceId、name、roomId、capabilities 必填", ErrInvalid)
	}
	if dto.DeviceType == "" {
		dto.DeviceType = "智能设备"
	}
	if dto.State == nil {
		dto.State = map[string]any{}
	}
	if dto.StateVersion <= 0 {
		dto.StateVersion = 1
	}
	if dto.UpdatedAt == "" {
		dto.UpdatedAt = s.now().UTC().Format(time.RFC3339Nano)
	}
	if err := validateCapabilities(dto.Capabilities); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	if err := s.store.UpsertDevice(ctx, dto); err != nil {
		return normalize(err)
	}
	return nil
}

func (s *Service) DeleteDevice(ctx context.Context, id string) error {
	if err := s.store.DeleteDevice(ctx, id); err != nil {
		return normalize(err)
	}
	return nil
}

func (s *Service) SendCommand(ctx context.Context, req model.DeviceCommandRequest) (*model.DeviceCommandResponse, error) {
	s.commandMu.Lock()
	defer s.commandMu.Unlock()
	if strings.TrimSpace(req.RequestID) == "" || strings.TrimSpace(req.DeviceID) == "" || strings.TrimSpace(req.CapabilityKey) == "" {
		return nil, fmt.Errorf("%w: requestId、deviceId、capabilityKey 必填", ErrInvalid)
	}
	req.Source = strings.ToLower(strings.TrimSpace(req.Source))
	if req.Source == "" {
		req.Source = "manual"
	}
	current, err := s.getDevice(ctx, req.DeviceID)
	if err != nil {
		return nil, err
	}
	if user, ok := auth.UserFromContext(ctx); ok && !auth.CanControlDevice(user, current.RoomID, s.deviceKind(ctx, current)) {
		return nil, fmt.Errorf("%w: 当前角色无权控制该设备", ErrForbidden)
	}

	existing, lookupErr := s.store.GetCommand(ctx, req.RequestID)
	if lookupErr == nil {
		if existing.DeviceID != req.DeviceID || existing.CapabilityKey != req.CapabilityKey || !sameJSONValue(existing.Value, req.Value) {
			return nil, fmt.Errorf("%w: requestId 已用于不同请求内容", ErrConflict)
		}
		if existing.Status == "SUCCEEDED" && len(existing.Response.JSON) > 0 {
			var cached model.DeviceCommandResponse
			if json.Unmarshal(existing.Response.JSON, &cached) == nil {
				return &cached, nil
			}
		}
	} else if !errors.Is(lookupErr, gorm.ErrRecordNotFound) {
		return nil, normalize(lookupErr)
	}
	if _, err := s.sim.ValidateCommand(current, req.CapabilityKey, req.Value); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	cfg, err := s.config(ctx)
	if err != nil {
		return nil, err
	}
	nowTime := s.now().UTC()
	result, err := s.store.ExecuteCommand(ctx, req, func(d *model.DeviceDTO) (map[string]any, error) {
		patch, applyErr := s.sim.ApplyCommand(d, req.CapabilityKey, req.Value)
		if applyErr != nil {
			return nil, applyErr
		}
		if manualSource(req.Source) {
			applyManualOverride(d, req.CapabilityKey, cfg.ManualOverrideMinutes, nowTime)
		}
		return patch, nil
	})
	if err != nil {
		return nil, normalize(err)
	}
	if result == nil || result.Response == nil {
		return nil, errors.New("command execution returned no response")
	}
	if result.FailureMode != "" {
		switch result.FailureMode {
		case device.FaultTimeout:
			return result.Response, fmt.Errorf("%w: %s", ErrTimeout, result.Response.Error)
		case device.FaultOffline:
			return result.Response, fmt.Errorf("%w: %s", ErrOffline, result.Response.Error)
		default:
			return result.Response, errors.New(result.Response.Error)
		}
	}
	if !result.Duplicate && result.Device != nil {
		online := result.Device.Online
		s.broadcastEvent(model.WsDelta{
			Type: "device_state_delta", DeviceID: result.Device.DeviceID, RoomID: result.Device.RoomID,
			StateVersion: result.Device.StateVersion, UpdatedAt: result.Device.UpdatedAt,
			Online: &online, Patch: map[string]any{req.CapabilityKey: result.Response.State[req.CapabilityKey]},
			ManualOverrides: result.Device.ManualOverrides,
		})
	}
	return result.Response, nil
}

func applyManualOverride(d *model.DeviceDTO, key string, minutes int, nowTime time.Time) {
	if minutes <= 0 {
		minutes = 30
	}
	filtered := make([]model.ManualOverride, 0, len(d.ManualOverrides)+1)
	updated := false
	for _, override := range d.ManualOverrides {
		if _, active := manualOverrideUntil(override.ExpiresAt, nowTime); !active {
			continue
		}
		if override.CapabilityKey == key {
			reason := "用户手动控制"
			filtered = append(filtered, model.ManualOverride{
				CapabilityKey: key, Active: true,
				ExpiresAt: nowTime.Add(time.Duration(minutes) * time.Minute).Format(time.RFC3339),
				Reason:    &reason,
			})
			updated = true
		} else {
			filtered = append(filtered, override)
		}
	}
	if !updated {
		reason := "用户手动控制"
		filtered = append(filtered, model.ManualOverride{
			CapabilityKey: key, Active: true,
			ExpiresAt: nowTime.Add(time.Duration(minutes) * time.Minute).Format(time.RFC3339),
			Reason:    &reason,
		})
	}
	d.ManualOverrides = filtered
}

// ApplyPatch keeps the original public entry point used by existing callers.
func (s *Service) ApplyPatch(ctx context.Context, deviceID string, patch map[string]any) error {
	return s.applyPatch(ctx, deviceID, patch, "manual")
}

func (s *Service) applyPatch(ctx context.Context, deviceID string, patch map[string]any, source string) error {
	if len(patch) == 0 {
		return fmt.Errorf("%w: patch 不能为空", ErrInvalid)
	}
	keys := make([]string, 0, len(patch))
	for key := range patch {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		req := model.DeviceCommandRequest{
			RequestID: s.requestID("cmd"), DeviceID: deviceID,
			CapabilityKey: key, Value: patch[key], Source: source,
		}
		if _, err := s.SendCommand(ctx, req); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) applyPatchContinue(ctx context.Context, deviceID string, patch map[string]any, source string) error {
	keys := make([]string, 0, len(patch))
	for key := range patch {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var firstErr error
	for _, key := range keys {
		req := model.DeviceCommandRequest{
			RequestID: s.requestID("scene"), DeviceID: deviceID,
			CapabilityKey: key, Value: patch[key], Source: source,
		}
		if _, err := s.SendCommand(ctx, req); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (s *Service) History(ctx context.Context, deviceID, rangeKey string) (*model.DeviceHistoryResponse, error) {
	device, err := s.getDevice(ctx, deviceID)
	if err != nil {
		return nil, err
	}
	if actor, ok := auth.UserFromContext(ctx); ok && actor.Role == auth.RoleGuest {
		if !auth.CanAccessRoom(actor, device.RoomID) || s.deviceKind(ctx, device) == "lock" {
			return nil, fmt.Errorf("%w: 访客无权查看该设备历史", ErrForbidden)
		}
	}
	out, err := s.store.History(ctx, deviceID, rangeKey)
	return out, normalize(err)
}

func (s *Service) SetFault(ctx context.Context, deviceID, mode string, failCount int) (*model.DeviceDTO, error) {
	s.commandMu.Lock()
	defer s.commandMu.Unlock()
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode != "timeout" && mode != "offline" && mode != "none" {
		return nil, fmt.Errorf("%w: mode 必须为 timeout、offline 或 none", ErrInvalid)
	}
	if failCount < 0 || failCount > 100 {
		return nil, fmt.Errorf("%w: failCount 必须在 0 到 100 之间", ErrInvalid)
	}
	dto, err := s.store.SetFault(ctx, deviceID, mode, failCount)
	if err != nil {
		return nil, normalize(err)
	}
	online := dto.Online
	s.broadcastEvent(model.WsDelta{
		Type: "device_state_delta", DeviceID: dto.DeviceID, RoomID: dto.RoomID, StateVersion: dto.StateVersion,
		UpdatedAt: dto.UpdatedAt, Online: &online, Patch: map[string]any{}, ManualOverrides: dto.ManualOverrides,
	})
	return dto, nil
}

func sameJSONValue(raw model.JSON, want any) bool {
	if len(raw.JSON) == 0 {
		return false
	}
	var got any
	if json.Unmarshal(raw.JSON, &got) != nil {
		return false
	}
	a, _ := json.Marshal(got)
	b, _ := json.Marshal(want)
	return string(a) == string(b)
}

func validateCapabilities(caps []model.Capability) error {
	if len(caps) == 0 {
		return errors.New("capabilities 不能为空")
	}
	seen := map[string]bool{}
	for _, cap := range caps {
		if strings.TrimSpace(cap.Key) == "" {
			return errors.New("能力 key 不能为空")
		}
		if seen[cap.Key] {
			return fmt.Errorf("能力 %s 重复", cap.Key)
		}
		seen[cap.Key] = true
		switch cap.Type {
		case "boolean", "readonly":
		case "range":
			if cap.Min != nil && cap.Max != nil && *cap.Min >= *cap.Max {
				return fmt.Errorf("能力 %s 的 min 必须小于 max", cap.Key)
			}
			if cap.Step != nil && *cap.Step <= 0 {
				return fmt.Errorf("能力 %s 的 step 必须为正数", cap.Key)
			}
		case "enum":
			if len(cap.Options) == 0 {
				return fmt.Errorf("能力 %s 至少需要一个选项", cap.Key)
			}
		default:
			return fmt.Errorf("能力 %s 类型不受支持", cap.Key)
		}
	}
	return nil
}
