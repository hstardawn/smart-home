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
	"github.com/hstardawn/smart-home/backend/internal/strategyclient"
)

const agentPreviewTTL = 5 * time.Minute

type RemoteAgentStrategy interface {
	RunAgent(context.Context, strategyclient.AgentRunRequest) (*strategyclient.AgentRunResponse, error)
}

func (s *Service) SetRemoteAgent(agent RemoteAgentStrategy) {
	s.remoteAgent = agent
}

func (s *Service) AgentCommand(ctx context.Context, text, sessionID string) (*model.AgentCommandResponse, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	requestID := s.requestID("agent")
	if strings.TrimSpace(sessionID) == "" {
		sessionID = randomID("agent")
	}
	if strings.TrimSpace(text) == "" {
		return rejectedAgent(requestID, sessionID, "指令为空", "请输入要创建规则的内容或要查询的家居问题。"), nil
	}
	if s.remoteAgent == nil {
		return rejectedAgent(requestID, sessionID, "Agent 服务未配置", "请确认策略服务已启动并设置了 STRATEGY_SERVICE_URL。"), nil
	}
	home, err := s.buildAgentHomeContext(ctx, actor)
	if err != nil {
		return nil, err
	}
	allowedRooms := make([]string, len(actor.AllowedRooms))
	copy(allowedRooms, actor.AllowedRooms)
	remote, err := s.remoteAgent.RunAgent(ctx, strategyclient.AgentRunRequest{
		Text: text, SessionID: sessionID,
		User: strategyclient.UserContext{UserID: fmt.Sprint(actor.ID), Role: actor.Role, AllowedRoomIDs: allowedRooms},
		Home: home, Now: s.now().UTC().Format(time.RFC3339Nano),
	})
	if err != nil {
		log.Printf("agent service unavailable: %v", err)
		return rejectedAgent(requestID, sessionID, "Agent 服务暂时不可用", "请稍后重试；普通设备控制仍可使用自然语言指令。"), nil
	}
	return s.handleAgentResult(ctx, requestID, sessionID, actor, remote)
}

func (s *Service) handleAgentResult(ctx context.Context, requestID, sessionID string, actor model.UserDTO, remote *strategyclient.AgentRunResponse) (*model.AgentCommandResponse, error) {
	switch remote.Status {
	case "preview_ready":
		if remote.Preview == nil {
			return rejectedAgent(requestID, sessionID, "规则预览为空", "Agent 没有返回可确认的规则内容，请重新描述。"), nil
		}
		if !auth.IsAdmin(actor) {
			return rejectedAgent(requestID, sessionID, "需要管理员权限", "仅管理员可以确认并创建自动化规则。"), nil
		}
		var rule model.AutomationRuleDTO
		if err := json.Unmarshal(remote.Preview.Rule, &rule); err != nil {
			return rejectedAgent(requestID, sessionID, "规则预览格式无效", "无法解析 Agent 返回的规则内容。"), nil
		}
		rule.UserID = actor.ID
		rule.Source = "agent"
		normalizeAutomationDTO(&rule)
		if agentRuleHasUnlock(rule) {
			return rejectedAgent(requestID, sessionID, "高危规则已阻止", "Agent 不支持创建自动解锁门锁的规则。"), nil
		}
		if err := s.validateAutomation(ctx, rule); err != nil {
			return rejectedAgent(requestID, sessionID, "规则预览校验失败", cleanValidationError(err)), nil
		}
		nowTime := s.now().UTC()
		expires := nowTime.Add(agentPreviewTTL)
		token := randomID("apv")
		kind := remote.Preview.Kind
		if kind == "" {
			kind = "automation_rule"
		}
		title := remote.Preview.Title
		if title == "" {
			title = "自动化规则预览"
		}
		summary := remote.Preview.Summary
		if summary == "" {
			summary = fmt.Sprintf("确认后将创建规则「%s」", rule.Name)
		}
		toolCalls := convertAgentToolCalls(remote.Preview.ToolCalls)
		if len(toolCalls) == 0 {
			toolCalls = convertAgentToolCalls(remote.ToolCalls)
		}
		payload := model.AgentPreviewPayload{
			Title: title, Summary: summary, Lines: remote.Preview.Lines,
			Rule: rule, ToolCalls: toolCalls, Warnings: remote.Preview.Warnings,
		}
		record := &model.AgentPreviewRecord{
			Token: token, UserID: actor.ID, Kind: kind, Payload: model.NewJSON(payload),
			ExpiresAt: expires, CreatedAt: nowTime,
		}
		if err := s.store.CreateAgentPreview(ctx, record); err != nil {
			return nil, normalize(err)
		}
		preview := &model.AgentRulePreview{
			PreviewToken: token, Kind: kind, Title: title, Summary: summary,
			Lines: payload.Lines, Rule: rule, ToolCalls: toolCalls, Warnings: payload.Warnings,
			ExpiresAt: expires.Format(time.RFC3339),
		}
		responseSummary := remote.Summary
		if responseSummary == "" {
			responseSummary = "已生成自动化规则预览"
		}
		responseExplanation := remote.Explanation
		if responseExplanation == "" {
			responseExplanation = "请检查规则内容并确认，确认后才会由控制层创建并启用。"
		}
		return &model.AgentCommandResponse{
			RequestID: requestID, SessionID: sessionID, Status: "preview_required",
			Summary: responseSummary, Explanation: responseExplanation,
			ToolCalls: toolCalls, Preview: preview,
		}, nil

	case "answered", "clarification_required", "rejected":
		summary := remote.Summary
		explanation := remote.Explanation
		if summary == "" {
			if remote.Status == "answered" {
				summary = "Agent 已完成分析"
			} else if remote.Status == "clarification_required" {
				summary = "需要更多信息"
			} else {
				summary = "Agent 未能完成请求"
			}
		}
		return &model.AgentCommandResponse{
			RequestID: requestID, SessionID: sessionID, Status: remote.Status,
			Summary: summary, Explanation: explanation, ToolCalls: convertAgentToolCalls(remote.ToolCalls),
		}, nil

	default:
		return rejectedAgent(requestID, sessionID, "Agent 返回了未知状态", "请重新描述要创建的规则。"), nil
	}
}

func (s *Service) ConfirmAgentPreview(ctx context.Context, token string) (*model.AgentCommandResponse, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	requestID := s.requestID("agent-confirm")
	if !auth.IsAdmin(actor) {
		return rejectedAgent(requestID, "", "需要管理员权限", "仅管理员可以确认并创建自动化规则。"), nil
	}
	record, err := s.store.ConsumeAgentPreview(ctx, token, actor.ID, s.now().UTC())
	if err != nil {
		switch {
		case errors.Is(err, data.ErrAgentPreviewForbidden):
			return nil, fmt.Errorf("%w: 不能确认其他用户的规则预览", ErrForbidden)
		case errors.Is(err, data.ErrAgentPreviewExpired):
			return rejectedAgent(requestID, "", "规则预览已过期", "规则确认有效期为 5 分钟，请重新生成预览。"), nil
		case errors.Is(err, data.ErrAgentPreviewUsed):
			return rejectedAgent(requestID, "", "规则预览已确认", "该规则预览只能确认一次，请重新生成。"), nil
		case errors.Is(err, data.ErrAgentPreviewNotFound):
			return rejectedAgent(requestID, "", "规则预览不存在", "请重新生成规则预览后再确认。"), nil
		default:
			return nil, normalize(err)
		}
	}
	if record.Kind != "automation_rule" {
		return rejectedAgent(requestID, "", "不支持的预览类型", "当前只支持确认自动化规则预览。"), nil
	}
	var payload model.AgentPreviewPayload
	if err := decodeRawJSON(record.Payload, &payload); err != nil {
		return rejectedAgent(requestID, "", "规则预览内容损坏", "无法解析待创建的规则。"), nil
	}
	rule := payload.Rule
	rule.ID = 0
	rule.UserID = actor.ID
	rule.Source = "agent"
	normalizeAutomationDTO(&rule)
	if agentRuleHasUnlock(rule) {
		return rejectedAgent(requestID, "", "高危规则已阻止", "Agent 不支持创建自动解锁门锁的规则。"), nil
	}
	created, err := s.CreateAutomation(ctx, rule)
	if err != nil {
		return rejectedAgent(requestID, "", "自动化规则创建失败", cleanValidationError(err)), nil
	}
	return &model.AgentCommandResponse{
		RequestID: requestID, Status: "executed",
		Summary:     "自动化规则已创建",
		Explanation: fmt.Sprintf("已创建规则「%s」，触发时间 %s。", created.Name, created.TriggerTime),
		ToolCalls:   payload.ToolCalls, Rule: created,
	}, nil
}

func (s *Service) buildAgentHomeContext(ctx context.Context, actor model.UserDTO) (strategyclient.AgentHomeContext, error) {
	plan, err := s.GetFloorplan(ctx)
	if err != nil {
		return strategyclient.AgentHomeContext{}, err
	}
	rooms, err := decodeRooms(plan.Rooms)
	if err != nil {
		return strategyclient.AgentHomeContext{}, normalize(err)
	}
	roomNames := make(map[string]string, len(rooms))
	roomPayload := make([]strategyclient.Room, 0, len(rooms))
	for _, room := range rooms {
		roomNames[room.ID] = room.Name
		if auth.CanAccessRoom(actor, room.ID) {
			roomPayload = append(roomPayload, strategyclient.Room{RoomID: room.ID, Name: room.Name})
		}
	}
	snap, err := s.Snapshot(ctx)
	if err != nil {
		return strategyclient.AgentHomeContext{}, err
	}
	types, err := s.store.ListDeviceTypes(ctx)
	if err != nil {
		types = nil
	}
	devices := make([]strategyclient.Device, 0, len(snap.Devices))
	for i := range snap.Devices {
		d := &snap.Devices[i]
		if !auth.CanAccessRoom(actor, d.RoomID) {
			continue
		}
		capabilities := make([]strategyclient.Capability, 0, len(d.Capabilities))
		for _, capability := range d.Capabilities {
			options := make([]string, 0, len(capability.Options))
			for _, option := range capability.Options {
				options = append(options, option.Value)
			}
			unit := ""
			if capability.Unit != nil {
				unit = *capability.Unit
			}
			capabilities = append(capabilities, strategyclient.Capability{
				Key: capability.Key, Label: capability.Label, Unit: unit,
				Writable: capability.Writable, Type: capability.Type,
				Min: capability.Min, Max: capability.Max, Step: capability.Step, Options: options,
			})
		}
		devices = append(devices, strategyclient.Device{
			DeviceID: d.DeviceID, Name: d.Name, DeviceType: resolveDeviceKind(d, types),
			DisplayType: d.DeviceType, RoomID: d.RoomID, RoomName: roomNames[d.RoomID],
			Online: d.Online, Capabilities: capabilities, State: strategyState(d.State),
		})
	}
	configMap := map[string]any{}
	if cfg, cfgErr := s.config(ctx); cfgErr == nil {
		raw, _ := json.Marshal(cfg)
		_ = json.Unmarshal(raw, &configMap)
	}
	return strategyclient.AgentHomeContext{Rooms: roomPayload, Devices: devices, Config: configMap}, nil
}

func rejectedAgent(requestID, sessionID, summary, explanation string) *model.AgentCommandResponse {
	return &model.AgentCommandResponse{
		RequestID: requestID, SessionID: sessionID, Status: "rejected",
		Summary: summary, Explanation: explanation,
	}
}

func convertAgentToolCalls(calls []strategyclient.AgentToolCall) []model.AgentToolCall {
	if len(calls) == 0 {
		return nil
	}
	out := make([]model.AgentToolCall, 0, len(calls))
	for _, call := range calls {
		out = append(out, model.AgentToolCall{Name: call.Name, Arguments: call.Arguments, Summary: call.Summary})
	}
	return out
}

func agentRuleHasUnlock(rule model.AutomationRuleDTO) bool {
	isUnlock := func(capability string, value any) bool {
		locked, ok := value.(bool)
		return capability == "locked" && ok && !locked
	}
	if isUnlock(rule.CapabilityKey, rule.Value) {
		return true
	}
	for _, action := range rule.Actions {
		if isUnlock(action.CapabilityKey, action.Value) {
			return true
		}
		for key, value := range action.Patch {
			if isUnlock(key, value) {
				return true
			}
		}
	}
	return false
}

func cleanValidationError(err error) string {
	if err == nil {
		return ""
	}
	message := err.Error()
	for _, prefix := range []string{ErrInvalid.Error() + ": ", ErrNotFound.Error() + ": ", ErrConflict.Error() + ": "} {
		message = strings.TrimPrefix(message, prefix)
	}
	return message
}
