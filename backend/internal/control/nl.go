package control

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/data"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"github.com/hstardawn/smart-home/backend/internal/strategy"
	"github.com/hstardawn/smart-home/backend/internal/strategyclient"
)

const (
	nlSessionTTL    = 30 * time.Minute
	confirmationTTL = 60 * time.Second
)

type RemoteNLStrategy interface {
	ParseNL(context.Context, strategyclient.NLParseRequest) (*strategyclient.NLParseResponse, error)
}

func (s *Service) SetRemoteNLStrategy(remote RemoteNLStrategy) {
	s.remoteNL = remote
}

func (s *Service) NLCommand(ctx context.Context, text, sessionID string) (*model.NLCommandResponse, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	requestID := s.requestID("nl")
	session := model.NLSessionDTO{ID: sessionID, UserID: actor.ID, ExpiresAt: s.now().UTC().Add(nlSessionTTL)}
	if session.ID == "" {
		session.ID = randomID("nl")
	} else if existing, err := s.store.GetNLSession(ctx, actor.ID, session.ID); err == nil && s.now().UTC().Before(existing.ExpiresAt) {
		session = *existing
	} else {
		session.UserID = actor.ID
		session.ExpiresAt = s.now().UTC().Add(nlSessionTTL)
	}

	snap, err := s.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	plan, err := s.GetFloorplan(ctx)
	if err != nil {
		return nil, err
	}
	rooms, _ := decodeRooms(plan.Rooms)

	deviceByID := make(map[string]model.DeviceDTO, len(snap.Devices))
	for _, d := range snap.Devices {
		deviceByID[d.DeviceID] = d
	}

	var sessionPtr *model.NLSessionDTO
	if session.DeviceID != "" {
		sessionPtr = &session
	}
	interp := strategy.InterpretNL(text, snap.Devices, rooms, sessionPtr)
	if interp.Error != "" {
		if remoteResp := s.tryRemoteNL(ctx, text, &session, actor, snap.Devices, rooms, interp.ErrorSummary); remoteResp != nil {
			resp, handled, err := s.handleRemoteNL(ctx, requestID, actor, session, remoteResp, deviceByID, rooms)
			if handled || err != nil {
				return resp, err
			}
		}
		return rejectedInterpretation(requestID, session.ID, interp), nil
	}

	if interp.Ambiguous {
		allowed := make([]strategy.NLCandidate, 0, len(interp.Candidates))
		for _, candidate := range interp.Candidates {
			d, exists := deviceByID[candidate.DeviceID]
			if exists && auth.CanControlDevice(actor, d.RoomID, s.deviceKind(ctx, &d)) {
				allowed = append(allowed, candidate)
			}
		}
		if len(allowed) == 0 {
			return nil, fmt.Errorf("%w: 当前角色无权控制候选设备", ErrForbidden)
		}
		if len(allowed) == 1 {
			only := deviceByID[allowed[0].DeviceID]
			interp = strategy.InterpretNL(text, []model.DeviceDTO{only}, rooms, sessionPtr)
		} else {
			options := make([]model.AmbiguityOption, 0, len(allowed))
			for _, candidate := range allowed {
				options = append(options, model.AmbiguityOption{
					OptionID: "opt-" + candidate.DeviceID, Label: candidate.Name,
					Description: candidate.Description, CommandText: candidate.CommandText,
				})
			}
			parsed := interp.Intent
			return &model.NLCommandResponse{
				RequestID: requestID, SessionID: session.ID, Status: "ambiguous",
				Summary: "找到多个可选设备，你想控制哪一处？", Explanation: "请选择具体设备或房间后继续。",
				AmbiguityOptions: options, Parsed: &parsed,
			}, nil
		}
	}
	if interp.Error != "" {
		return rejectedInterpretation(requestID, session.ID, interp), nil
	}
	if interp.Selected == nil {
		return rejectedNL(requestID, session.ID, "未找到可控设备", "当前没有匹配该房间或类型的设备。"), nil
	}
	device, exists := deviceByID[interp.Selected.DeviceID]
	if !exists {
		return rejectedNL(requestID, session.ID, "设备不存在", "目标设备已不存在，请重新选择。"), nil
	}
	if !auth.CanControlDevice(actor, device.RoomID, s.deviceKind(ctx, &device)) {
		return nil, fmt.Errorf("%w: guest 仅可控制客厅灯与窗帘", ErrForbidden)
	}

	nowTime := s.now().UTC()
	session.DeviceID = device.DeviceID
	session.RoomID = device.RoomID
	session.LastAction = interp.SessionAction
	session.LastParameter = interp.SessionParameter
	if session.LastParameter == nil {
		session.LastParameter = map[string]any{"capabilityKey": primaryKey(interp.Patch), "value": interp.Patch[primaryKey(interp.Patch)]}
	}
	session.ExpiresAt = nowTime.Add(nlSessionTTL)
	if err := s.store.SaveNLSession(ctx, session); err != nil {
		return nil, normalize(err)
	}

	parsed := interp.Intent
	if interp.RequiresConfirmation {
		token := randomID("tok")
		expires := nowTime.Add(confirmationTTL)
		title := fmt.Sprintf("确认解锁%s？", device.Name)
		description := "解锁后门锁将解除锁定状态，请确认周围环境安全。凭证单次有效，60 秒后过期。"
		record := &model.ConfirmationRecord{
			Token: token, UserID: actor.ID, DeviceID: device.DeviceID,
			Patch: model.NewJSON(interp.Patch), Summary: fmt.Sprintf("已完成安全确认，%s已解锁", device.Name),
			Explanation: fmt.Sprintf("%s已解锁", device.Name), ExpiresAt: expires, CreatedAt: nowTime,
		}
		if err := s.store.CreateConfirmation(ctx, record); err != nil {
			return nil, normalize(err)
		}
		return &model.NLCommandResponse{
			RequestID: requestID, SessionID: session.ID, Status: "confirmation_required",
			Summary: fmt.Sprintf("需要确认安防操作：解锁%s", device.Name), Explanation: interp.Explanation,
			Parsed: &parsed, Confirmation: &model.HighRiskConfirmationPayload{
				ConfirmationToken: token, RiskLevel: "critical", Title: title, Description: description,
				AffectedDevices: []string{device.Name}, ExpiresAt: expires.Format(time.RFC3339),
			},
		}, nil
	}

	if err := s.executeNLPatch(ctx, actor, &device, interp.Patch, requestID); err != nil {
		return rejectedNL(requestID, session.ID, "设备执行失败", err.Error()), nil
	}
	return &model.NLCommandResponse{
		RequestID: requestID, SessionID: session.ID, Status: "executed",
		Summary: interp.Summary, Explanation: interp.Explanation, Parsed: &parsed,
	}, nil
}

func (s *Service) ConfirmAction(ctx context.Context, token string) (*model.NLCommandResponse, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	requestID := s.requestID("confirm")
	nowTime := s.now().UTC()
	record, err := s.store.ConsumeConfirmation(ctx, token, actor.ID, nowTime)
	if err != nil {
		switch {
		case errors.Is(err, data.ErrConfirmationForbidden):
			return nil, fmt.Errorf("%w: 不能确认其他用户的凭证", ErrForbidden)
		case errors.Is(err, data.ErrConfirmationExpired):
			return rejectedNL(requestID, "", "确认凭证已过期", "高危操作确认有效期为 60 秒，请重新发起指令。"), nil
		case errors.Is(err, data.ErrConfirmationUsed):
			return rejectedNL(requestID, "", "确认凭证已使用", "确认凭证仅可使用一次，请重新发起指令。"), nil
		case errors.Is(err, data.ErrConfirmationNotFound):
			return rejectedNL(requestID, "", "确认凭证无效", "确认凭证不存在或已处理，请重新发起指令。"), nil
		default:
			return nil, normalize(err)
		}
	}
	device, err := s.getDevice(ctx, record.DeviceID)
	if err != nil {
		return rejectedNL(requestID, "", "设备不存在", "目标设备已不存在。"), nil
	}
	var patch map[string]any
	if err := decodeRawJSON(record.Patch, &patch); err != nil {
		return rejectedNL(requestID, "", "确认内容损坏", "无法解析待执行动作。"), nil
	}
	if !auth.CanControlDevice(actor, device.RoomID, s.deviceKind(ctx, device)) {
		return nil, fmt.Errorf("%w: guest 仅可控制客厅灯与窗帘", ErrForbidden)
	}
	if err := s.executeNLPatch(ctx, actor, device, patch, requestID); err != nil {
		return rejectedNL(requestID, "", "设备执行失败", err.Error()), nil
	}
	return &model.NLCommandResponse{
		RequestID: requestID, Status: "executed", Summary: record.Summary,
		Explanation: "安全确认凭证校验通过，" + record.Explanation,
	}, nil
}

func (s *Service) executeNLPatch(ctx context.Context, actor model.UserDTO, device *model.DeviceDTO, patch map[string]any, requestID string) error {
	keys := sortedKeys(patch)
	var firstErr error
	for _, key := range keys {
		req := model.DeviceCommandRequest{
			RequestID: requestID + "-" + key, DeviceID: device.DeviceID,
			CapabilityKey: key, Value: patch[key], Source: "nl",
		}
		if _, err := s.SendCommand(ctx, req); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if firstErr == nil {
		key := primaryKey(patch)
		_ = s.RecordOperation(ctx, model.OperationLogRecord{
			UserID: actor.ID, Username: actor.Username, Method: "POST", Path: "/api/nl/command",
			Action: "nl_command", DeviceID: device.DeviceID, DeviceName: device.Name,
			CapabilityKey: key, Value: model.NewJSON(patch[key]), HTTPStatus: 200, Success: true,
			RequestID: requestID, CreatedAt: s.now().UTC(),
		})
	}
	return firstErr
}

func (s *Service) tryRemoteNL(ctx context.Context, text string, session *model.NLSessionDTO, actor model.UserDTO, devices []model.DeviceDTO, rooms []model.RoomDTO, errorSummary string) *strategyclient.NLParseResponse {
	if s.remoteNL == nil || strings.TrimSpace(text) == "" {
		return nil
	}
	if errorSummary == strategy.NLSummaryParameterOutOfRange || errorSummary == strategy.NLSummaryParameterStep {
		return nil
	}
	types, err := s.store.ListDeviceTypes(ctx)
	if err != nil {
		types = nil
	}
	roomNames := make(map[string]string, len(rooms))
	roomPayload := make([]strategyclient.Room, 0, len(rooms))
	for _, room := range rooms {
		roomNames[room.ID] = room.Name
		roomPayload = append(roomPayload, strategyclient.Room{RoomID: room.ID, Name: room.Name})
	}
	devicePayload := make([]strategyclient.Device, 0, len(devices))
	for i := range devices {
		d := &devices[i]
		capabilities := make([]strategyclient.Capability, 0, len(d.Capabilities))
		for _, capability := range d.Capabilities {
			options := make([]string, 0, len(capability.Options))
			for _, option := range capability.Options {
				options = append(options, option.Value)
			}
			capabilities = append(capabilities, strategyclient.Capability{
				Key: capability.Key, Writable: capability.Writable, Type: capability.Type,
				Min: capability.Min, Max: capability.Max, Step: capability.Step, Options: options,
			})
		}
		devicePayload = append(devicePayload, strategyclient.Device{
			DeviceID: d.DeviceID, Name: d.Name, DeviceType: resolveDeviceKind(d, types),
			RoomID: d.RoomID, RoomName: roomNames[d.RoomID], Online: d.Online,
			Capabilities: capabilities, State: strategyState(d.State),
		})
	}
	contextSeed := &strategyclient.ConversationContext{DeviceID: session.DeviceID}
	switch raw := session.LastParameter.(type) {
	case map[string]any:
		if key, ok := raw["capabilityKey"].(string); ok {
			contextSeed.CapabilityKey = key
		}
		contextSeed.Value = raw["value"]
	default:
		contextSeed.Value = raw
	}
	allowedRooms := make([]string, len(actor.AllowedRooms))
	copy(allowedRooms, actor.AllowedRooms)
	response, err := s.remoteNL.ParseNL(ctx, strategyclient.NLParseRequest{
		Text: text, SessionID: session.ID,
		User:    strategyclient.UserContext{UserID: fmt.Sprint(actor.ID), Role: actor.Role, AllowedRoomIDs: allowedRooms},
		Devices: devicePayload, Rooms: roomPayload, Context: contextSeed,
		Now: s.now().UTC().Format(time.RFC3339Nano),
	})
	if err != nil {
		log.Printf("strategy service unavailable, using local NL rules: %v", err)
		return nil
	}
	if response.Status == "rejected" || response.Status == "" {
		return nil
	}
	switch response.Status {
	case "intent_ready", "ambiguous", "confirmation_required":
		return response
	default:
		log.Printf("strategy service returned unsupported status %q, using local NL rules", response.Status)
		return nil
	}
}

func (s *Service) handleRemoteNL(ctx context.Context, requestID string, actor model.UserDTO, session model.NLSessionDTO, remote *strategyclient.NLParseResponse, deviceByID map[string]model.DeviceDTO, rooms []model.RoomDTO) (*model.NLCommandResponse, bool, error) {
	nowTime := s.now().UTC()
	switch remote.Status {
	case "ambiguous":
		options := make([]model.AmbiguityOption, 0, len(remote.AmbiguityOptions))
		for _, option := range remote.AmbiguityOptions {
			deviceID := strings.TrimPrefix(option.OptionID, "device-")
			device, exists := deviceByID[deviceID]
			if !exists || !auth.CanControlDevice(actor, device.RoomID, s.deviceKind(ctx, &device)) || strings.TrimSpace(option.CommandText) == "" {
				continue
			}
			label := option.Label
			if label == "" {
				label = device.Name
			}
			description := option.Description
			if roomName := roomNameByID(rooms, device.RoomID); roomName != "" || device.DeviceType != "" {
				description = strings.Trim(strings.TrimSpace(roomName)+" · "+strings.TrimSpace(device.DeviceType), " ·")
			}
			options = append(options, model.AmbiguityOption{
				OptionID: "opt-" + device.DeviceID, Label: label,
				Description: description, CommandText: option.CommandText,
			})
		}
		if len(options) == 0 {
			return nil, false, nil
		}
		summary := remote.Summary
		if summary == "" {
			summary = "找到多个可选设备，你想控制哪一处？"
		}
		explanation := remote.Explanation
		if explanation == "" {
			explanation = "请选择具体设备或房间后继续。"
		}
		return &model.NLCommandResponse{
			RequestID: requestID, SessionID: session.ID, Status: "ambiguous",
			Summary: summary, Explanation: explanation, AmbiguityOptions: options,
			Parsed: &model.ParsedIntent{Action: "select_device", Device: options[0].Label},
		}, true, nil

	case "confirmation_required":
		device, exists := deviceByID[remote.TargetDeviceID]
		if !exists || strings.TrimSpace(remote.TargetCapability) == "" || remote.TargetValue == nil {
			return nil, false, nil
		}
		if !auth.CanControlDevice(actor, device.RoomID, s.deviceKind(ctx, &device)) {
			return nil, false, fmt.Errorf("%w: guest 仅可控制客厅灯与窗帘", ErrForbidden)
		}
		patch := map[string]any{remote.TargetCapability: remote.TargetValue}
		if err := s.saveRemoteNLSession(ctx, &session, device.DeviceID, device.RoomID, remote.TargetCapability, remote.TargetValue, nowTime); err != nil {
			return nil, true, normalize(err)
		}
		token := randomID("tok")
		expires := nowTime.Add(confirmationTTL)
		title := fmt.Sprintf("确认解锁%s？", device.Name)
		description := "解锁后门锁将解除锁定状态，请确认周围环境安全。凭证单次有效，60 秒后过期。"
		explanation := remote.Explanation
		if explanation == "" {
			explanation = "解锁属于高风险操作，需要二次确认。"
		}
		record := &model.ConfirmationRecord{
			Token: token, UserID: actor.ID, DeviceID: device.DeviceID,
			Patch: model.NewJSON(patch), Summary: fmt.Sprintf("已完成安全确认，%s已解锁", device.Name),
			Explanation: fmt.Sprintf("%s已解锁", device.Name), ExpiresAt: expires, CreatedAt: nowTime,
		}
		if err := s.store.CreateConfirmation(ctx, record); err != nil {
			return nil, true, normalize(err)
		}
		return &model.NLCommandResponse{
			RequestID: requestID, SessionID: session.ID, Status: "confirmation_required",
			Summary: fmt.Sprintf("需要确认安防操作：解锁%s", device.Name), Explanation: explanation,
			Parsed: remoteParsed(device, roomNameByID(rooms, device.RoomID), remote.TargetCapability, remote.TargetValue),
			Confirmation: &model.HighRiskConfirmationPayload{
				ConfirmationToken: token, RiskLevel: "critical", Title: title, Description: description,
				AffectedDevices: []string{device.Name}, ExpiresAt: expires.Format(time.RFC3339),
			},
		}, true, nil

	case "intent_ready":
		// shortcut: nl/parse returns one intent today; multi-device plans belong to scene/arbitration endpoints.
		if len(remote.Intents) == 0 {
			return nil, false, nil
		}
		intent := remote.Intents[0]
		device, exists := deviceByID[intent.DeviceID]
		if !exists || strings.TrimSpace(intent.CapabilityKey) == "" {
			return nil, false, nil
		}
		if !auth.CanControlDevice(actor, device.RoomID, s.deviceKind(ctx, &device)) {
			return nil, false, fmt.Errorf("%w: guest 仅可控制客厅灯与窗帘", ErrForbidden)
		}
		if !device.Online {
			return rejectedNL(requestID, session.ID, "设备离线", fmt.Sprintf("%s当前离线，无法执行指令。", device.Name)), true, nil
		}
		if err := s.saveRemoteNLSession(ctx, &session, device.DeviceID, device.RoomID, intent.CapabilityKey, intent.Value, nowTime); err != nil {
			return nil, true, normalize(err)
		}
		patch := map[string]any{intent.CapabilityKey: intent.Value}
		if err := s.executeNLPatch(ctx, actor, &device, patch, requestID); err != nil {
			return rejectedNL(requestID, session.ID, "设备执行失败", err.Error()), true, nil
		}
		summary := remote.Summary
		if summary == "" {
			summary = fmt.Sprintf("已执行：%s %s=%v", device.Name, intent.CapabilityKey, intent.Value)
		}
		explanation := remote.Explanation
		if explanation == "" {
			explanation = "策略服务已完成意图解析，控制层已校验并执行。"
		}
		return &model.NLCommandResponse{
			RequestID: requestID, SessionID: session.ID, Status: "executed",
			Summary: summary, Explanation: explanation,
			Parsed: remoteParsed(device, roomNameByID(rooms, device.RoomID), intent.CapabilityKey, intent.Value),
		}, true, nil
	}
	return nil, false, nil
}

func (s *Service) saveRemoteNLSession(ctx context.Context, session *model.NLSessionDTO, deviceID, roomID, capability string, value any, nowTime time.Time) error {
	session.DeviceID = deviceID
	session.RoomID = roomID
	session.LastAction = capability
	session.LastParameter = map[string]any{"capabilityKey": capability, "value": value}
	session.ExpiresAt = nowTime.Add(nlSessionTTL)
	return s.store.SaveNLSession(ctx, *session)
}

func remoteParsed(device model.DeviceDTO, roomName, capability string, value any) *model.ParsedIntent {
	action := capability
	if capability == "power" {
		if powered, ok := value.(bool); ok {
			if powered {
				action = "turn_on"
			} else {
				action = "turn_off"
			}
		}
	}
	if capability == "locked" {
		if locked, ok := value.(bool); ok {
			if locked {
				action = "lock"
			} else {
				action = "unlock"
			}
		}
	}
	return &model.ParsedIntent{Room: roomName, Device: device.Name, Action: action, Parameter: value}
}

func roomNameByID(rooms []model.RoomDTO, roomID string) string {
	for _, room := range rooms {
		if room.ID == roomID {
			return room.Name
		}
	}
	return ""
}

func strategyState(state map[string]any) map[string]any {
	out := make(map[string]any, len(state))
	for key, value := range state {
		switch typed := value.(type) {
		case bool, string, float64:
			out[key] = typed
		case float32:
			out[key] = float64(typed)
		case int:
			out[key] = float64(typed)
		case int64:
			out[key] = float64(typed)
		case json.Number:
			out[key] = typed
		}
	}
	return out
}

func rejectedNL(requestID, sessionID, summary, explanation string) *model.NLCommandResponse {
	return &model.NLCommandResponse{
		RequestID: requestID, SessionID: sessionID, Status: "rejected",
		Summary: summary, Explanation: explanation,
	}
}

func rejectedInterpretation(requestID, sessionID string, interp strategy.NLInterpretation) *model.NLCommandResponse {
	summary := interp.ErrorSummary
	if summary == "" {
		summary = "未能识别或未找到设备"
	}
	return rejectedNL(requestID, sessionID, summary, interp.Error)
}

func primaryKey(patch map[string]any) string {
	for _, key := range []string{"targetTemp", "brightness", "colorTemp", "openness", "targetHumidity", "mode", "fanSpeed", "locked", "power"} {
		if _, ok := patch[key]; ok {
			return key
		}
	}
	keys := sortedKeys(patch)
	if len(keys) > 0 {
		return keys[0]
	}
	return ""
}

func decodeRawJSON(raw model.JSON, out any) error {
	if len(raw.JSON) == 0 {
		return json.Unmarshal([]byte("null"), out)
	}
	return json.Unmarshal(raw.JSON, out)
}
