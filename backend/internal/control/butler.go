package control

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"github.com/hstardawn/smart-home/backend/internal/strategy"
	"gorm.io/gorm"
)

type HabitMineResult struct {
	Suggestions []model.HabitSuggestionCard `json:"suggestions"`
	MinedCount  int                         `json:"minedCount"`
	Message     string                      `json:"message"`
}

var timeHHMM = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

func (s *Service) ListSuggestions(ctx context.Context) ([]model.HabitSuggestionCard, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	rows, err := s.store.ListHabitSuggestions(ctx, actor.ID)
	if err != nil {
		return nil, normalize(err)
	}
	if len(rows) == 0 {
		if _, err := s.mineHabitsForUser(ctx, actor.ID); err != nil {
			return nil, err
		}
		rows, err = s.store.ListHabitSuggestions(ctx, actor.ID)
		if err != nil {
			return nil, normalize(err)
		}
	}
	out := make([]model.HabitSuggestionCard, 0, len(rows))
	for i := range rows {
		out = append(out, habitCard(&rows[i]))
	}
	return out, nil
}

func (s *Service) MineHabits(ctx context.Context) (*HabitMineResult, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	if _, err := s.mineHabitsForUser(ctx, actor.ID); err != nil {
		return nil, err
	}
	rows, err := s.store.ListHabitSuggestions(ctx, actor.ID)
	if err != nil {
		return nil, normalize(err)
	}
	cards := make([]model.HabitSuggestionCard, 0, len(rows))
	for i := range rows {
		cards = append(cards, habitCard(&rows[i]))
	}
	return &HabitMineResult{Suggestions: cards, MinedCount: len(cards), Message: fmt.Sprintf("习惯挖掘完成，共 %d 条建议", len(cards))}, nil
}

func (s *Service) mineHabitsForUser(ctx context.Context, userID uint) ([]model.HabitSuggestionCard, error) {
	s.butlerMu.Lock()
	defer s.butlerMu.Unlock()
	nowTime := s.now().UTC()
	logs, err := s.store.ListOperationLogs(ctx, userID, nowTime.Add(-30*24*time.Hour))
	if err != nil {
		return nil, normalize(err)
	}
	candidates := strategy.MineHabits(logs, nowTime)
	for _, candidate := range candidates {
		if candidate.UserID != userID {
			continue
		}
		existing, err := s.store.FindHabitSuggestion(ctx, userID, candidate.PatternKey)
		if err == nil {
			if existing.Status != "pending" {
				continue // dismissed/accepted patterns stay suppressed or settled
			}
			existing.DeviceName = candidate.DeviceName
			existing.Title = candidate.Title
			existing.Description = candidate.Description
			existing.Rationale = candidate.Rationale
			existing.Confidence = candidate.Confidence
			existing.CoverageRate = candidate.CoverageRate
			existing.HitDays = candidate.HitDays
			existing.ObservationDays = candidate.ObservationDays
			existing.WindowStartMinute = candidate.WindowStartMinute
			existing.Value = model.NewJSON(candidate.Value)
			existing.UpdatedAt = nowTime
			if err := s.store.SaveHabitSuggestion(ctx, existing); err != nil {
				return nil, normalize(err)
			}
			continue
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, normalize(err)
		}
		row := &model.HabitSuggestionRecord{
			ID:     fmt.Sprintf("habit-%d-%s", candidate.UserID, candidate.PatternKey),
			UserID: candidate.UserID, PatternKey: candidate.PatternKey,
			DeviceID: candidate.DeviceID, DeviceName: candidate.DeviceName,
			CapabilityKey: candidate.CapabilityKey, Value: model.NewJSON(candidate.Value),
			Title: candidate.Title, Description: candidate.Description, Rationale: candidate.Rationale,
			Confidence: candidate.Confidence, CoverageRate: candidate.CoverageRate,
			HitDays: candidate.HitDays, ObservationDays: candidate.ObservationDays,
			WindowStartMinute: candidate.WindowStartMinute, Status: "pending",
			CreatedAt: nowTime, UpdatedAt: nowTime,
		}
		if err := s.store.CreateHabitSuggestion(ctx, row); err != nil {
			return nil, normalize(err)
		}
	}
	rows, err := s.store.ListHabitSuggestions(ctx, userID)
	if err != nil {
		return nil, normalize(err)
	}
	out := make([]model.HabitSuggestionCard, 0, len(rows))
	for i := range rows {
		out = append(out, habitCard(&rows[i]))
	}
	return out, nil
}

func (s *Service) ActOnSuggestion(ctx context.Context, id, action string) (*model.HabitSuggestionCard, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	if action != "accept" && action != "dismiss" {
		return nil, fmt.Errorf("%w: action 必须为 accept 或 dismiss", ErrInvalid)
	}
	s.butlerMu.Lock()
	defer s.butlerMu.Unlock()
	row, err := s.store.GetHabitSuggestion(ctx, id, actor.ID)
	if err != nil {
		return nil, normalize(err)
	}
	nowTime := s.now().UTC()
	if action == "dismiss" {
		row.Status = "dismissed"
		row.DismissedAt = &nowTime
		row.UpdatedAt = nowTime
		if err := s.store.SaveHabitSuggestion(ctx, row); err != nil {
			return nil, normalize(err)
		}
		card := habitCard(row)
		return &card, nil
	}
	if row.Status != "accepted" {
		row.Status = "accepted"
		row.AcceptedAt = &nowTime
		row.UpdatedAt = nowTime
		if err := s.store.SaveHabitSuggestion(ctx, row); err != nil {
			return nil, normalize(err)
		}
	}
	if _, err := s.store.FindAutomationBySuggestion(ctx, row.ID); errors.Is(err, gorm.ErrRecordNotFound) {
		trigger := formatMinuteClock((row.WindowStartMinute + 30) % 1440)
		rule := model.AutomationRuleDTO{
			UserID: actor.ID, Name: row.Title, Description: row.Description, Enabled: true,
			DeviceID: row.DeviceID, CapabilityKey: row.CapabilityKey, Value: decodeValue(row.Value),
			TriggerTime: trigger, Trigger: "schedule:" + trigger, DaysOfWeek: "daily",
			Source: "habit", SuggestionID: row.ID,
		}
		if _, err := s.store.CreateAutomationRule(ctx, rule); err != nil && !errors.Is(normalize(err), ErrConflict) {
			return nil, normalize(err)
		}
	} else if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, normalize(err)
	}
	card := habitCard(row)
	return &card, nil
}

func (s *Service) GetAutomation(ctx context.Context, id uint) (*model.AutomationRuleDTO, error) {
	out, err := s.store.GetAutomationRule(ctx, id)
	return out, normalize(err)
}

func (s *Service) ListAutomations(ctx context.Context) ([]model.AutomationRuleDTO, error) {
	if actor, ok := auth.UserFromContext(ctx); ok && actor.Role != auth.RoleAdmin {
		return nil, fmt.Errorf("%w: 仅管理员可查看自动化规则", ErrForbidden)
	}
	out, err := s.store.ListAutomationRules(ctx, nil)
	return out, normalize(err)
}

func (s *Service) CreateAutomation(ctx context.Context, dto model.AutomationRuleDTO) (*model.AutomationRuleDTO, error) {
	actor, ok := auth.UserFromContext(ctx)
	if ok && actor.Role != auth.RoleAdmin {
		return nil, fmt.Errorf("%w: 仅管理员可创建自动化规则", ErrForbidden)
	}
	if dto.UserID == 0 && ok {
		dto.UserID = actor.ID
	}
	if dto.Source == "" {
		dto.Source = "manual"
	}
	if dto.DaysOfWeek == "" {
		dto.DaysOfWeek = "daily"
	}
	if dto.UserID == 0 {
		dto.UserID = 1
	}
	normalizeAutomationDTO(&dto)
	if err := s.validateAutomation(ctx, dto); err != nil {
		return nil, err
	}
	out, err := s.store.CreateAutomationRule(ctx, dto)
	return out, normalize(err)
}

func (s *Service) UpdateAutomation(ctx context.Context, id uint, dto model.AutomationRuleDTO) (*model.AutomationRuleDTO, error) {
	actor, ok := auth.UserFromContext(ctx)
	if ok && actor.Role != auth.RoleAdmin {
		return nil, fmt.Errorf("%w: 仅管理员可修改自动化规则", ErrForbidden)
	}
	existing, err := s.store.GetAutomationRule(ctx, id)
	if err != nil {
		return nil, normalize(err)
	}
	if dto.UserID == 0 {
		dto.UserID = existing.UserID
	}
	if dto.Source == "" {
		dto.Source = existing.Source
	}
	if dto.SuggestionID == "" {
		dto.SuggestionID = existing.SuggestionID
	}
	if dto.DaysOfWeek == "" {
		dto.DaysOfWeek = existing.DaysOfWeek
	}
	if dto.Description == "" {
		dto.Description = existing.Description
	}
	if len(dto.Actions) == 0 {
		dto.Actions = existing.Actions
	}
	if dto.Trigger == "" {
		dto.Trigger = existing.Trigger
	}
	if dto.TriggerTime == "" {
		dto.TriggerTime = existing.TriggerTime
	}
	if dto.DeviceID == "" {
		dto.DeviceID = existing.DeviceID
	}
	if dto.CapabilityKey == "" {
		dto.CapabilityKey = existing.CapabilityKey
	}
	if dto.Value == nil {
		dto.Value = existing.Value
	}
	if dto.Name == "" {
		dto.Name = existing.Name
	}
	normalizeAutomationDTO(&dto)
	if err := s.validateAutomation(ctx, dto); err != nil {
		return nil, err
	}
	out, err := s.store.UpdateAutomationRule(ctx, id, dto)
	return out, normalize(err)
}

type AutomationPatch struct {
	Name          *string
	Description   *string
	Enabled       *bool
	Trigger       *string
	TriggerTime   *string
	Actions       *[]model.SceneAction
	DeviceID      *string
	CapabilityKey *string
	Value         *any
	DaysOfWeek    *string
	Source        *string
	SuggestionID  *string
	UserID        *uint
}

func (s *Service) PatchAutomation(ctx context.Context, id uint, patch AutomationPatch) (*model.AutomationRuleDTO, error) {
	actor, ok := auth.UserFromContext(ctx)
	if ok && actor.Role != auth.RoleAdmin {
		return nil, fmt.Errorf("%w: 仅管理员可修改自动化规则", ErrForbidden)
	}
	existing, err := s.store.GetAutomationRule(ctx, id)
	if err != nil {
		return nil, normalize(err)
	}
	if patch.Name != nil {
		existing.Name = *patch.Name
	}
	if patch.Description != nil {
		existing.Description = *patch.Description
	}
	if patch.Enabled != nil {
		existing.Enabled = *patch.Enabled
	}
	if patch.Trigger != nil {
		existing.Trigger = *patch.Trigger
		if patch.TriggerTime == nil && timeHHMM.MatchString(*patch.Trigger) {
			existing.TriggerTime = *patch.Trigger
		}
	}
	if patch.TriggerTime != nil {
		existing.TriggerTime = *patch.TriggerTime
	}
	if patch.Actions != nil {
		existing.Actions = normalizeSceneActions(*patch.Actions)
		if len(existing.Actions) > 0 {
			first := existing.Actions[0]
			if capability, value, ok := actionCapabilityValue(first); ok {
				existing.DeviceID = first.DeviceID
				existing.CapabilityKey = capability
				existing.Value = value
			}
		}
	}
	if patch.DeviceID != nil {
		existing.DeviceID = *patch.DeviceID
	}
	if patch.CapabilityKey != nil {
		existing.CapabilityKey = *patch.CapabilityKey
	}
	if patch.Value != nil {
		existing.Value = *patch.Value
	}
	if patch.DaysOfWeek != nil {
		existing.DaysOfWeek = *patch.DaysOfWeek
	}
	if patch.Source != nil {
		existing.Source = *patch.Source
	}
	if patch.SuggestionID != nil {
		existing.SuggestionID = *patch.SuggestionID
	}
	if patch.UserID != nil {
		existing.UserID = *patch.UserID
	}
	normalizeAutomationDTO(existing)
	if err := s.validateAutomation(ctx, *existing); err != nil {
		return nil, err
	}
	out, err := s.store.UpdateAutomationRule(ctx, id, *existing)
	return out, normalize(err)
}

func (s *Service) DeleteAutomation(ctx context.Context, id uint) error {
	if actor, ok := auth.UserFromContext(ctx); ok && actor.Role != auth.RoleAdmin {
		return fmt.Errorf("%w: 仅管理员可删除自动化规则", ErrForbidden)
	}
	return normalize(s.store.DeleteAutomationRule(ctx, id))
}

func normalizeAutomationDTO(dto *model.AutomationRuleDTO) {
	dto.Actions = normalizeSceneActions(dto.Actions)
	if len(dto.Actions) > 0 {
		first := dto.Actions[0]
		if capability, value, ok := actionCapabilityValue(first); ok {
			if dto.DeviceID == "" {
				dto.DeviceID = first.DeviceID
			}
			if dto.CapabilityKey == "" {
				dto.CapabilityKey = capability
			}
			if dto.Value == nil {
				dto.Value = value
			}
		}
	}
	if dto.TriggerTime == "" {
		if timeHHMM.MatchString(dto.Trigger) {
			dto.TriggerTime = dto.Trigger
		} else {
			dto.TriggerTime = "00:00"
		}
	}
	if dto.Trigger == "" {
		dto.Trigger = dto.TriggerTime
	}
}

func actionCapabilityValue(action model.SceneAction) (string, any, bool) {
	if action.CapabilityKey != "" && action.Value != nil {
		return action.CapabilityKey, action.Value, true
	}
	if len(action.Patch) == 1 {
		for key, value := range action.Patch {
			return key, value, true
		}
	}
	return "", nil, false
}

func (s *Service) validateAutomation(ctx context.Context, dto model.AutomationRuleDTO) error {
	if strings.TrimSpace(dto.Name) == "" || strings.TrimSpace(dto.DeviceID) == "" || strings.TrimSpace(dto.CapabilityKey) == "" {
		return fmt.Errorf("%w: name、deviceId、capabilityKey 必填", ErrInvalid)
	}
	if !timeHHMM.MatchString(dto.TriggerTime) {
		return fmt.Errorf("%w: triggerTime 必须为 HH:MM", ErrInvalid)
	}
	devices := map[string]*model.DeviceDTO{}
	getDevice := func(id string) (*model.DeviceDTO, error) {
		if d, ok := devices[id]; ok {
			return d, nil
		}
		d, err := s.getDevice(ctx, id)
		if err != nil {
			return nil, err
		}
		devices[id] = d
		return d, nil
	}
	if len(dto.Actions) > 0 {
		for _, action := range dto.Actions {
			device, err := getDevice(action.DeviceID)
			if err != nil {
				return err
			}
			capability, value, ok := actionCapabilityValue(action)
			if !ok {
				return fmt.Errorf("%w: 自动化动作缺少能力与目标值", ErrInvalid)
			}
			if _, err := s.sim.ValidateCommand(device, capability, value); err != nil {
				return fmt.Errorf("%w: %v", ErrInvalid, err)
			}
		}
		return nil
	}
	device, err := getDevice(dto.DeviceID)
	if err != nil {
		return err
	}
	if _, err := s.sim.ValidateCommand(device, dto.CapabilityKey, dto.Value); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	return nil
}

func habitCard(row *model.HabitSuggestionRecord) model.HabitSuggestionCard {
	return model.HabitSuggestionCard{
		ID: row.ID, Title: row.Title, Description: row.Description, Rationale: row.Rationale,
		Confidence: row.Confidence, CoverageRate: row.CoverageRate, Coverage: row.CoverageRate,
		HitDays: row.HitDays, ObservationDays: row.ObservationDays, Status: row.Status,
		CreatedAt: row.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func formatMinuteClock(minute int) string {
	minute = ((minute % 1440) + 1440) % 1440
	return fmt.Sprintf("%02d:%02d", minute/60, minute%60)
}
