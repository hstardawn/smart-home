package control

import (
	"testing"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

func TestAutomationDueWindowDayAndDeduplication(t *testing.T) {
	now := time.Date(2026, 7, 1, 21, 30, 0, 0, time.UTC) // Wednesday
	rule := model.AutomationRuleDTO{
		Enabled: true, TriggerTime: "21:30", DaysOfWeek: "1,2,3,4,5",
	}
	if !automationDue(rule, now) {
		t.Fatal("enabled weekday rule should be due at its minute")
	}
	rule.LastFiredOn = "2026-07-01"
	if automationDue(rule, now) {
		t.Fatal("rule must fire at most once per day")
	}
	rule.LastFiredOn = ""
	rule.Enabled = false
	if automationDue(rule, now) {
		t.Fatal("disabled rule must not fire")
	}
	rule.Enabled = true
	rule.DaysOfWeek = "6,7"
	if automationDue(rule, now) {
		t.Fatal("rule must obey day-of-week")
	}
	rule.DaysOfWeek = "daily"
	if !automationDue(rule, now) {
		t.Fatal("legacy daily rule should fire every day")
	}
	rule.DaysOfWeek = "每天"
	if !automationDue(rule, now) {
		t.Fatal("Chinese daily rule should fire every day")
	}
	rule.DaysOfWeek = ""
	rule.TriggerTime = "21:31"
	if automationDue(rule, now) {
		t.Fatal("rule must wait for its minute")
	}
}
