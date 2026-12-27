package control

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

// ProcessAutomations executes enabled HH:MM rules once per matching day.
func (s *Service) ProcessAutomations(ctx context.Context) error {
	s.automationMu.Lock()
	defer s.automationMu.Unlock()

	rules, err := s.store.ListAutomationRules(ctx, nil)
	if err != nil {
		return normalize(err)
	}
	nowTime := s.now()
	today := nowTime.Format("2006-01-02")
	for _, rule := range rules {
		if !automationDue(rule, nowTime) {
			continue
		}
		actions := rule.Actions
		if len(actions) == 0 && rule.DeviceID != "" && rule.CapabilityKey != "" {
			actions = []model.SceneAction{{
				DeviceID: rule.DeviceID, CapabilityKey: rule.CapabilityKey,
				Value: rule.Value, Patch: map[string]any{rule.CapabilityKey: rule.Value},
			}}
		}
		if len(actions) == 0 {
			continue
		}
		allSucceeded := true
		for _, action := range actions {
			patch := action.Patch
			if len(patch) == 0 && action.CapabilityKey != "" {
				patch = map[string]any{action.CapabilityKey: action.Value}
			}
			if len(patch) == 0 {
				allSucceeded = false
				continue
			}
			if err := s.applyPatchContinue(ctx, action.DeviceID, patch, "automation"); err != nil {
				allSucceeded = false
			}
		}
		if !allSucceeded {
			continue
		}
		rule.LastFiredOn = today
		if _, err := s.store.UpdateAutomationRule(ctx, rule.ID, rule); err != nil {
			return fmt.Errorf("mark automation %d fired: %w", rule.ID, normalize(err))
		}
	}
	return nil
}

func automationDue(rule model.AutomationRuleDTO, nowTime time.Time) bool {
	if !rule.Enabled || rule.LastFiredOn == nowTime.Format("2006-01-02") {
		return false
	}
	trigger := strings.TrimSpace(rule.TriggerTime)
	if trigger == "" {
		trigger = strings.TrimSpace(rule.Trigger)
	}
	if trigger != nowTime.Format("15:04") {
		return false
	}
	return dayAllowed(rule.DaysOfWeek, nowTime.Weekday())
}

func dayAllowed(spec string, weekday time.Weekday) bool {
	spec = strings.TrimSpace(spec)
	if spec == "" || strings.EqualFold(spec, "daily") || spec == "每天" {
		return true
	}
	want := int(weekday)
	if want == 0 {
		want = 7
	}
	for _, raw := range strings.Split(spec, ",") {
		value, err := strconv.Atoi(strings.TrimSpace(raw))
		if err == nil && value == want {
			return true
		}
	}
	return false
}
