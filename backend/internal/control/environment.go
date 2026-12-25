package control

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
	"github.com/hstardawn/smart-home/backend/internal/strategy"
	"gorm.io/gorm"
)

type EnvironmentPatch struct {
	Temperature  *float64 `json:"temperature"`
	Temp         *float64 `json:"temp"`
	Humidity     *float64 `json:"humidity"`
	Illuminance  *float64 `json:"illuminance"`
	Light        *float64 `json:"light"`
	Presence     *bool    `json:"presence"`
	Occupancy    *bool    `json:"occupancy"`
	Occupied     *bool    `json:"occupied"`
	SensorOnline *bool    `json:"sensorOnline"`
	SensorStatus string   `json:"sensorStatus"`
}

type EvaluationPlanResult struct {
	DeviceID      string `json:"deviceId"`
	CapabilityKey string `json:"capabilityKey"`
	Value         any    `json:"value"`
	Priority      int    `json:"priority"`
	Reason        string `json:"reason"`
	Applied       bool   `json:"applied"`
	Error         string `json:"error,omitempty"`
}

type EvaluationTrigger struct {
	ID       string `json:"id"`
	Name     string `json:"name,omitempty"`
	RoomID   string `json:"roomId,omitempty"`
	DeviceID string `json:"deviceId,omitempty"`
	Action   string `json:"action,omitempty"`
	Status   string `json:"status,omitempty"`
	Reason   string `json:"reason"`
}

type EvaluationResult struct {
	EvaluatedAt  string                 `json:"evaluatedAt"`
	Summary      string                 `json:"summary,omitempty"`
	Explanations []string               `json:"explanations"`
	Triggered    []EvaluationTrigger    `json:"triggered"`
	Plans        []EvaluationPlanResult `json:"plans"`
}

type ConfigPatch struct {
	LowIlluminance          *float64 `json:"lowIlluminance"`
	IlluminanceHysteresis   *float64 `json:"illuminanceHysteresis"`
	LightBrightness         *float64 `json:"lightBrightness"`
	LightColorTemp          *float64 `json:"lightColorTemp"`
	HighHumidity            *float64 `json:"highHumidity"`
	HumidityHysteresis      *float64 `json:"humidityHysteresis"`
	DehumidifyHumidity      *float64 `json:"dehumidifyHumidity"`
	ManualOverrideMinutes   *int     `json:"manualOverrideMinutes"`
	PresenceTimeoutMinutes  *int     `json:"presenceTimeoutMinutes"`
	SafetyMaxTemp           *float64 `json:"safetyMaxTemp"`
	SafetyMaxHumidity       *float64 `json:"safetyMaxHumidity"`
	ActiveMode              *string  `json:"activeMode"`
	TargetUpdateMinutes     *int     `json:"targetUpdateMinutes"`
	MinCompressorOnMinutes  *int     `json:"minCompressorOnMinutes"`
	MinCompressorOffMinutes *int     `json:"minCompressorOffMinutes"`
	SummerTargetTemp        *float64 `json:"summerTargetTemp"`
	WinterTargetTemp        *float64 `json:"winterTargetTemp"`
	TransitionTargetTemp    *float64 `json:"transitionTargetTemp"`
	Hysteresis              *float64 `json:"hysteresis"`
	AwaySuppressLighting    *bool    `json:"awaySuppressLighting"`
	HumidityHigh            *float64 `json:"humidityHigh"`
	IlluminanceLow          *float64 `json:"illuminanceLow"`
	UnoccupiedOffMinutes    *int     `json:"unoccupiedOffMinutes"`
	UnoccupiedMinutes       *int     `json:"unoccupiedMinutes"`
}

func (s *Service) LatestEnvironment(ctx context.Context) ([]model.EnvironmentReadingDTO, error) {
	out, err := s.store.LatestReadings(ctx)
	return out, normalize(err)
}

func (s *Service) UpdateEnvironment(ctx context.Context, roomID string, patch EnvironmentPatch) (*model.EnvironmentReadingDTO, error) {
	if roomID == "" {
		return nil, fmt.Errorf("%w: roomId 必填", ErrInvalid)
	}
	prev, err := s.store.GetLatestReading(ctx, roomID)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, normalize(err)
	}
	if prev == nil {
		prev = &model.EnvironmentReadingDTO{RoomID: roomID, Temperature: 24, Humidity: 50, Illuminance: 0, Presence: false, SensorOnline: true, SensorStatus: "online"}
	}
	next := *prev
	next.RoomID = roomID
	temp := patch.Temperature
	if temp == nil {
		temp = patch.Temp
	}
	if temp != nil {
		next.Temperature = *temp
	}
	if patch.Humidity != nil {
		next.Humidity = *patch.Humidity
	}
	light := patch.Illuminance
	if light == nil {
		light = patch.Light
	}
	if light != nil {
		next.Illuminance = *light
	}
	if patch.Presence != nil {
		next.Presence = *patch.Presence
	} else if patch.Occupancy != nil {
		next.Presence = *patch.Occupancy
	} else if patch.Occupied != nil {
		next.Presence = *patch.Occupied
	}
	next.Occupancy = next.Presence
	if next.Temperature < -40 || next.Temperature > 80 {
		return nil, fmt.Errorf("%w: temperature 超出范围", ErrInvalid)
	}
	if next.Humidity < 0 || next.Humidity > 100 {
		return nil, fmt.Errorf("%w: humidity 超出范围", ErrInvalid)
	}
	if next.Illuminance < 0 || next.Illuminance > 200000 {
		return nil, fmt.Errorf("%w: illuminance 超出范围", ErrInvalid)
	}
	if patch.SensorOnline != nil {
		next.SensorOnline = *patch.SensorOnline
		if patch.SensorStatus == "" {
			if next.SensorOnline {
				next.SensorStatus = "online"
			} else {
				next.SensorStatus = "offline"
			}
		}
	}
	if patch.SensorStatus != "" {
		next.SensorStatus = patch.SensorStatus
		if patch.SensorOnline == nil {
			next.SensorOnline = patch.SensorStatus == "online" || patch.SensorStatus == "ok"
		}
	}
	if next.SensorStatus == "" {
		if next.SensorOnline {
			next.SensorStatus = "online"
		} else {
			next.SensorStatus = "offline"
		}
	}
	nowText := s.now().UTC().Format(time.RFC3339Nano)
	if next.Presence {
		next.PresenceSince = ""
	} else if prev.Presence || prev.PresenceSince == "" {
		next.PresenceSince = nowText
	}
	next.UpdatedAt = nowText
	saved, err := s.store.AddEnvironmentReading(ctx, next)
	if err != nil {
		return nil, normalize(err)
	}
	s.broadcastEvent(map[string]any{"type": "env_updated", "roomId": roomID, "reading": saved, "updatedAt": nowText})
	// Automatic evaluation is serialized by evalMu inside EvaluateEnvironment.
	_, _ = s.EvaluateEnvironment(ctx)
	return saved, nil
}

func (s *Service) EvaluateEnvironment(ctx context.Context) (*EvaluationResult, error) {
	s.evalMu.Lock()
	defer s.evalMu.Unlock()
	snap, err := s.store.Snapshot(ctx)
	if err != nil {
		return nil, normalize(err)
	}
	readings, err := s.store.LatestReadings(ctx)
	if err != nil {
		return nil, normalize(err)
	}
	cfg, err := s.config(ctx)
	if err != nil {
		return nil, err
	}
	nowTime := s.now().UTC()
	plans := strategy.EvaluateEnvironment(snap.Devices, readings, cfg, nowTime)
	deviceByID := make(map[string]model.DeviceDTO, len(snap.Devices))
	for _, d := range snap.Devices {
		deviceByID[d.DeviceID] = d
	}
	out := &EvaluationResult{
		EvaluatedAt: nowTime.Format(time.RFC3339Nano), Explanations: []string{},
		Triggered: []EvaluationTrigger{}, Plans: make([]EvaluationPlanResult, 0, len(plans)),
	}
	applied := 0
	for _, plan := range plans {
		req := model.DeviceCommandRequest{
			RequestID: s.requestID("env"), DeviceID: plan.DeviceID, CapabilityKey: plan.CapabilityKey,
			Value: plan.Value, Source: "strategy",
		}
		_, sendErr := s.SendCommand(ctx, req)
		result := EvaluationPlanResult{
			DeviceID: plan.DeviceID, CapabilityKey: plan.CapabilityKey, Value: plan.Value,
			Priority: plan.Priority, Reason: plan.Reason, Applied: sendErr == nil,
		}
		status := "applied"
		if sendErr != nil {
			result.Error = sendErr.Error()
			status = "failed"
		} else {
			applied++
		}
		out.Plans = append(out.Plans, result)
		device := deviceByID[plan.DeviceID]
		trigger := EvaluationTrigger{
			ID: plan.DeviceID + ":" + plan.CapabilityKey, Name: device.Name, RoomID: device.RoomID,
			DeviceID: plan.DeviceID, Action: plan.CapabilityKey + "=" + fmt.Sprint(plan.Value),
			Status: status, Reason: plan.Reason,
		}
		out.Triggered = append(out.Triggered, trigger)
		out.Explanations = append(out.Explanations, plan.Reason)
	}
	out.Summary = fmt.Sprintf("环境仲裁生成 %d 条指令，成功应用 %d 条", len(plans), applied)
	return out, nil
}

func (s *Service) GetConfig(ctx context.Context) (*model.StrategyConfigDTO, error) {
	cfg, err := s.config(ctx)
	if err != nil {
		return nil, err
	}
	return &cfg, nil
}

func (s *Service) UpdateConfig(ctx context.Context, patch ConfigPatch) (*model.StrategyConfigDTO, error) {
	s.configMu.Lock()
	defer s.configMu.Unlock()
	cfg, err := s.config(ctx)
	if err != nil {
		return nil, err
	}
	if patch.IlluminanceLow != nil && patch.LowIlluminance == nil {
		patch.LowIlluminance = patch.IlluminanceLow
	}
	if patch.HumidityHigh != nil && patch.HighHumidity == nil {
		patch.HighHumidity = patch.HumidityHigh
	}
	if patch.UnoccupiedOffMinutes != nil && patch.PresenceTimeoutMinutes == nil {
		patch.PresenceTimeoutMinutes = patch.UnoccupiedOffMinutes
	}
	if patch.PresenceTimeoutMinutes != nil {
		cfg.UnoccupiedOffMinutes = *patch.PresenceTimeoutMinutes
	}
	if patch.UnoccupiedMinutes != nil && patch.PresenceTimeoutMinutes == nil {
		patch.PresenceTimeoutMinutes = patch.UnoccupiedMinutes
	}
	if patch.LowIlluminance != nil {
		cfg.LowIlluminance = *patch.LowIlluminance
	}
	if patch.IlluminanceHysteresis != nil {
		cfg.IlluminanceHysteresis = *patch.IlluminanceHysteresis
	}
	if patch.LightBrightness != nil {
		cfg.LightBrightness = *patch.LightBrightness
	}
	if patch.LightColorTemp != nil {
		cfg.LightColorTemp = *patch.LightColorTemp
	}
	if patch.HighHumidity != nil {
		cfg.HighHumidity = *patch.HighHumidity
	}
	if patch.HumidityHysteresis != nil {
		cfg.HumidityHysteresis = *patch.HumidityHysteresis
	}
	if patch.DehumidifyHumidity != nil {
		cfg.DehumidifyHumidity = *patch.DehumidifyHumidity
	}
	if patch.ManualOverrideMinutes != nil {
		cfg.ManualOverrideMinutes = *patch.ManualOverrideMinutes
	}
	if patch.PresenceTimeoutMinutes != nil {
		cfg.PresenceTimeoutMinutes = *patch.PresenceTimeoutMinutes
		cfg.UnoccupiedOffMinutes = *patch.PresenceTimeoutMinutes
	}
	if patch.SafetyMaxTemp != nil {
		cfg.SafetyMaxTemp = *patch.SafetyMaxTemp
	}
	if patch.SafetyMaxHumidity != nil {
		cfg.SafetyMaxHumidity = *patch.SafetyMaxHumidity
	}
	if patch.ActiveMode != nil {
		cfg.ActiveMode = *patch.ActiveMode
	}
	if patch.TargetUpdateMinutes != nil {
		cfg.TargetUpdateMinutes = *patch.TargetUpdateMinutes
	}
	if patch.MinCompressorOnMinutes != nil {
		cfg.MinCompressorOnMinutes = *patch.MinCompressorOnMinutes
	}
	if patch.MinCompressorOffMinutes != nil {
		cfg.MinCompressorOffMinutes = *patch.MinCompressorOffMinutes
	}
	if patch.SummerTargetTemp != nil {
		cfg.SummerTargetTemp = *patch.SummerTargetTemp
	}
	if patch.WinterTargetTemp != nil {
		cfg.WinterTargetTemp = *patch.WinterTargetTemp
	}
	if patch.TransitionTargetTemp != nil {
		cfg.TransitionTargetTemp = *patch.TransitionTargetTemp
	}
	if patch.Hysteresis != nil {
		cfg.Hysteresis = *patch.Hysteresis
	}
	if patch.AwaySuppressLighting != nil {
		cfg.AwaySuppressLighting = *patch.AwaySuppressLighting
	}
	cfg.IlluminanceLow = cfg.LowIlluminance
	cfg.HumidityHigh = cfg.HighHumidity
	cfg.UnoccupiedOffMinutes = cfg.PresenceTimeoutMinutes
	if err := validateConfig(cfg); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	saved, err := s.store.SaveConfig(ctx, cfg)
	if err != nil {
		return nil, normalize(err)
	}
	s.broadcastEvent(map[string]any{"type": "config_updated", "config": saved})
	return saved, nil
}

func validateConfig(cfg model.StrategyConfigDTO) error {
	if cfg.LowIlluminance < 0 || cfg.LowIlluminance > 100000 {
		return errors.New("lowIlluminance 超出范围")
	}
	if cfg.IlluminanceHysteresis < 0 || cfg.IlluminanceHysteresis > 100000 {
		return errors.New("illuminanceHysteresis 超出范围")
	}
	if cfg.LightBrightness < 1 || cfg.LightBrightness > 100 {
		return errors.New("lightBrightness 必须在 1 到 100 之间")
	}
	if cfg.LightColorTemp < 2700 || cfg.LightColorTemp > 6500 {
		return errors.New("lightColorTemp 必须在 2700 到 6500 之间")
	}
	if cfg.HighHumidity < 20 || cfg.HighHumidity > 100 {
		return errors.New("highHumidity 必须在 20 到 100 之间")
	}
	if cfg.HumidityHysteresis < 0 || cfg.HumidityHysteresis > 50 {
		return errors.New("humidityHysteresis 超出范围")
	}
	if cfg.DehumidifyHumidity < 0 || cfg.DehumidifyHumidity > 100 {
		return errors.New("dehumidifyHumidity 超出范围")
	}
	if cfg.ManualOverrideMinutes < 1 || cfg.ManualOverrideMinutes > 1440 {
		return errors.New("manualOverrideMinutes 必须在 1 到 1440 之间")
	}
	if cfg.PresenceTimeoutMinutes < 1 || cfg.PresenceTimeoutMinutes > 1440 {
		return errors.New("presenceTimeoutMinutes 必须在 1 到 1440 之间")
	}
	if cfg.SafetyMaxTemp < -20 || cfg.SafetyMaxTemp > 80 {
		return errors.New("safetyMaxTemp 超出范围")
	}
	if cfg.SafetyMaxHumidity < 0 || cfg.SafetyMaxHumidity > 100 {
		return errors.New("safetyMaxHumidity 超出范围")
	}
	if cfg.ActiveMode == "" {
		return errors.New("activeMode 不能为空")
	}
	if cfg.TargetUpdateMinutes < 1 || cfg.TargetUpdateMinutes > 1440 {
		return errors.New("targetUpdateMinutes 超出范围")
	}
	if cfg.MinCompressorOnMinutes < 0 || cfg.MinCompressorOnMinutes > 60 || cfg.MinCompressorOffMinutes < 0 || cfg.MinCompressorOffMinutes > 60 {
		return errors.New("压缩机最小启停分钟数超出范围")
	}
	if cfg.SummerTargetTemp != 0 && (cfg.SummerTargetTemp < 16 || cfg.SummerTargetTemp > 30) {
		return errors.New("summerTargetTemp 超出范围")
	}
	if cfg.WinterTargetTemp != 0 && (cfg.WinterTargetTemp < 16 || cfg.WinterTargetTemp > 30) {
		return errors.New("winterTargetTemp 超出范围")
	}
	if cfg.TransitionTargetTemp != 0 && (cfg.TransitionTargetTemp < 16 || cfg.TransitionTargetTemp > 30) {
		return errors.New("transitionTargetTemp 超出范围")
	}
	if cfg.Hysteresis != 0 && (cfg.Hysteresis < 0.1 || cfg.Hysteresis > 5) {
		return errors.New("hysteresis 超出范围")
	}
	return nil
}

func (s *Service) setActiveMode(ctx context.Context, mode string) error {
	s.configMu.Lock()
	defer s.configMu.Unlock()
	cfg, err := s.config(ctx)
	if err != nil {
		return err
	}
	cfg.ActiveMode = mode
	_, err = s.store.SaveConfig(ctx, cfg)
	return normalize(err)
}
