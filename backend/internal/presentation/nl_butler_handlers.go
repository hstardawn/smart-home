package presentation

import (
	"encoding/json"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/hstardawn/smart-home/backend/internal/control"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

type automationBody struct {
	UserID        uint                `json:"userId"`
	Name          string              `json:"name"`
	Description   string              `json:"description"`
	Enabled       *bool               `json:"enabled"`
	DeviceID      string              `json:"deviceId"`
	CapabilityKey string              `json:"capabilityKey"`
	Value         any                 `json:"value"`
	Actions       []model.SceneAction `json:"actions"`
	Trigger       string              `json:"trigger"`
	TriggerTime   string              `json:"triggerTime"`
	DaysOfWeek    string              `json:"daysOfWeek"`
	Source        string              `json:"source"`
	SuggestionID  string              `json:"suggestionId"`
}

func (b automationBody) dto() model.AutomationRuleDTO {
	enabled := true
	if b.Enabled != nil {
		enabled = *b.Enabled
	}
	return model.AutomationRuleDTO{
		UserID: b.UserID, Name: b.Name, Description: b.Description, Enabled: enabled,
		DeviceID: b.DeviceID, CapabilityKey: b.CapabilityKey, Value: b.Value,
		Actions: b.Actions, TriggerTime: b.TriggerTime, Trigger: b.Trigger,
		DaysOfWeek: b.DaysOfWeek, Source: b.Source, SuggestionID: b.SuggestionID,
	}
}

func registerAutomationCreate(c *gin.Context, svc *control.Service) {
	var body automationBody
	if err := c.ShouldBindJSON(&body); err != nil {
		bad(c, err)
		return
	}
	result, err := svc.CreateAutomation(c.Request.Context(), body.dto())
	if err != nil {
		respondError(c, err)
		return
	}
	c.JSON(http.StatusCreated, result)
}

func registerNLRoutes(api *gin.RouterGroup, svc *control.Service) {
	api.POST("/nl/command", func(c *gin.Context) {
		var request struct {
			Text      string `json:"text"`
			SessionID string `json:"sessionId"`
		}
		if err := c.ShouldBindJSON(&request); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "请求格式错误"})
			return
		}
		result, err := svc.NLCommand(c.Request.Context(), request.Text, request.SessionID)
		if err != nil {
			respondError(c, err)
			return
		}
		if result != nil && result.Status == "executed" {
			c.Set("auditAction", "nl_command")
			c.Set("auditDetail", request.Text)
			c.Set("auditSkip", true)
		}
		c.JSON(http.StatusOK, result)
	})
	api.POST("/confirmations/:token", func(c *gin.Context) {
		result, err := svc.ConfirmAction(c.Request.Context(), c.Param("token"))
		if err != nil {
			respondError(c, err)
			return
		}
		c.Set("auditAction", "confirmation")
		if result != nil && result.Status == "executed" {
			c.Set("auditSkip", true)
		}
		c.JSON(http.StatusOK, result)
	})
}

func registerButlerRoutes(api *gin.RouterGroup, svc *control.Service) {
	api.GET("/butler/suggestions", func(c *gin.Context) {
		result, err := svc.ListSuggestions(c.Request.Context())
		respond(c, result, err)
	})
	api.POST("/butler/mine", func(c *gin.Context) {
		result, err := svc.MineHabits(c.Request.Context())
		respond(c, result, err)
	})
	api.POST("/butler/suggestions/:id/action", func(c *gin.Context) {
		var request struct {
			Action string `json:"action"`
		}
		if err := c.ShouldBindJSON(&request); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "action 必须为 accept 或 dismiss"})
			return
		}
		result, err := svc.ActOnSuggestion(c.Request.Context(), c.Param("id"), request.Action)
		respond(c, result, err)
	})
}

func decodeAutomationPatch(raw map[string]json.RawMessage) (control.AutomationPatch, error) {
	var patch control.AutomationPatch
	unmarshalPtr := func(key string, dst any) error {
		value, ok := raw[key]
		if !ok {
			return nil
		}
		return json.Unmarshal(value, dst)
	}
	var name, description, trigger, triggerTime, deviceID, capabilityKey, days, source, suggestionID string
	if err := unmarshalPtr("name", &name); err != nil {
		return patch, err
	}
	if _, ok := raw["name"]; ok {
		patch.Name = &name
	}
	if err := unmarshalPtr("description", &description); err != nil {
		return patch, err
	}
	if _, ok := raw["description"]; ok {
		patch.Description = &description
	}
	var enabled bool
	if err := unmarshalPtr("enabled", &enabled); err != nil {
		return patch, err
	}
	if _, ok := raw["enabled"]; ok {
		patch.Enabled = &enabled
	}
	if err := unmarshalPtr("trigger", &trigger); err != nil {
		return patch, err
	}
	if _, ok := raw["trigger"]; ok {
		patch.Trigger = &trigger
	}
	if err := unmarshalPtr("triggerTime", &triggerTime); err != nil {
		return patch, err
	}
	if _, ok := raw["triggerTime"]; ok {
		patch.TriggerTime = &triggerTime
	}
	if err := unmarshalPtr("deviceId", &deviceID); err != nil {
		return patch, err
	}
	if _, ok := raw["deviceId"]; ok {
		patch.DeviceID = &deviceID
	}
	if err := unmarshalPtr("capabilityKey", &capabilityKey); err != nil {
		return patch, err
	}
	if _, ok := raw["capabilityKey"]; ok {
		patch.CapabilityKey = &capabilityKey
	}
	var value any
	if err := unmarshalPtr("value", &value); err != nil {
		return patch, err
	}
	if _, ok := raw["value"]; ok {
		patch.Value = &value
	}
	var actions []model.SceneAction
	if err := unmarshalPtr("actions", &actions); err != nil {
		return patch, err
	}
	if _, ok := raw["actions"]; ok {
		patch.Actions = &actions
	}
	if err := unmarshalPtr("daysOfWeek", &days); err != nil {
		return patch, err
	}
	if _, ok := raw["daysOfWeek"]; ok {
		patch.DaysOfWeek = &days
	}
	if err := unmarshalPtr("source", &source); err != nil {
		return patch, err
	}
	if _, ok := raw["source"]; ok {
		patch.Source = &source
	}
	if err := unmarshalPtr("suggestionId", &suggestionID); err != nil {
		return patch, err
	}
	if _, ok := raw["suggestionId"]; ok {
		patch.SuggestionID = &suggestionID
	}
	var userID uint
	if err := unmarshalPtr("userId", &userID); err != nil {
		return patch, err
	}
	if _, ok := raw["userId"]; ok {
		patch.UserID = &userID
	}
	return patch, nil
}
