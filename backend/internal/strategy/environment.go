package strategy

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

const (
	PrioritySafety  = 0
	PriorityManual  = 1
	PriorityMode    = 2
	PriorityComfort = 3
	PriorityEnergy  = 4
)

type CommandPlan struct {
	DeviceID      string `json:"deviceId"`
	CapabilityKey string `json:"capabilityKey"`
	Value         any    `json:"value"`
	Priority      int    `json:"priority"`
	PriorityLabel string `json:"priorityLabel"`
	Reason        string `json:"reason"`
}

// EvaluateEnvironment is a pure five-level arbiter:
// P0 safety > P1 manual capability override > P2 mode > P3 comfort > P4 energy.
// It only emits CommandPlan values and never touches storage or drivers.
func EvaluateEnvironment(devices []model.DeviceDTO, readings []model.EnvironmentReadingDTO, cfg model.StrategyConfigDTO, now time.Time) []CommandPlan {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if cfg.ActiveMode == "" {
		cfg.ActiveMode = "home"
	}
	readingByRoom := make(map[string]model.EnvironmentReadingDTO, len(readings))
	for _, r := range readings {
		readingByRoom[r.RoomID] = r
	}
	byRoom := make(map[string][]model.DeviceDTO)
	for _, d := range devices {
		byRoom[d.RoomID] = append(byRoom[d.RoomID], d)
	}

	selected := make(map[string]CommandPlan)
	add := func(priority int, d model.DeviceDTO, key string, value any, reason string, ignoreOverride bool) {
		if !d.Online {
			return
		}
		if priority > PriorityManual && overrideActive(d, key, now) {
			return
		}
		normalized, ok := normalizeForCapability(d, key, value)
		if !ok {
			return
		}
		if sameStateValue(d.State[key], normalized) {
			return
		}
		id := d.DeviceID + "\x00" + key
		if existing, exists := selected[id]; exists && existing.Priority < priority {
			return
		}
		selected[id] = CommandPlan{
			DeviceID: d.DeviceID, CapabilityKey: key, Value: normalized,
			Priority: priority, PriorityLabel: priorityLabel(priority), Reason: reason,
		}
	}

	for roomID, roomDevices := range byRoom {
		reading, ok := readingByRoom[roomID]
		if !ok || !reading.SensorOnline {
			continue
		}

		// P0 safety: overrides every manual takeover.
		if cfg.SafetyMaxTemp > 0 && reading.Temperature >= cfg.SafetyMaxTemp {
			for _, d := range roomDevices {
				if isACDevice(d) {
					reason := fmt.Sprintf("P0 安全保护：室温 %.1f℃ 达到安全上限 %.1f℃", reading.Temperature, cfg.SafetyMaxTemp)
					add(PrioritySafety, d, "power", true, reason, true)
					add(PrioritySafety, d, "mode", "cool", reason, true)
					add(PrioritySafety, d, "targetTemp", 24.0, reason, true)
				}
			}
		}
		if cfg.SafetyMaxHumidity > 0 && reading.Humidity >= cfg.SafetyMaxHumidity {
			for _, d := range roomDevices {
				if isDehumidifierDevice(d) {
					reason := fmt.Sprintf("P0 安全保护：湿度 %.0f%% 达到安全上限 %.0f%%", reading.Humidity, cfg.SafetyMaxHumidity)
					addDehumidify(add, PrioritySafety, d, cfg, reason, true)
				}
			}
		}

		// P2 mode takes precedence over comfort/energy.
		if strings.EqualFold(cfg.ActiveMode, "away") {
			for _, d := range roomDevices {
				if isLightDevice(d) {
					add(PriorityMode, d, "power", false, "P2 离家模式：关闭照明并抑制低照度补光", false)
				}
				if isACDevice(d) {
					add(PriorityMode, d, "power", false, "P2 离家模式：关闭空调", false)
				}
			}
		} else {
			// P3 comfort: low-light fill and humidity control.
			if reading.Presence && reading.Illuminance < cfg.LowIlluminance {
				for _, d := range roomDevices {
					if !isLightDevice(d) {
						continue
					}
					reason := fmt.Sprintf("P3 舒适：有人且照度 %.0f lux 低于阈值 %.0f lux，开启补光", reading.Illuminance, cfg.LowIlluminance)
					add(PriorityComfort, d, "power", true, reason, false)
					add(PriorityComfort, d, "brightness", cfg.LightBrightness, reason, false)
					add(PriorityComfort, d, "colorTemp", cfg.LightColorTemp, reason, false)
				}
			}
			if reading.Humidity >= cfg.HighHumidity {
				for _, d := range roomDevices {
					if !isDehumidifierDevice(d) {
						continue
					}
					reason := fmt.Sprintf("P3 舒适：湿度 %.0f%% 高于阈值 %.0f%%，启动除湿", reading.Humidity, cfg.HighHumidity)
					addDehumidify(add, PriorityComfort, d, cfg, reason, false)
				}
			}
			if !reading.Presence && presenceTimedOut(reading, cfg.PresenceTimeoutMinutes, now) {
				for _, d := range roomDevices {
					if isLightDevice(d) {
						add(PriorityComfort, d, "power", false,
							fmt.Sprintf("P3 舒适：无人超过 %d 分钟，自动关灯", cfg.PresenceTimeoutMinutes), false)
					}
				}
			}

			// P4 energy recovery with hysteresis to prevent repeated toggling.
			if reading.Illuminance >= cfg.LowIlluminance+cfg.IlluminanceHysteresis {
				for _, d := range roomDevices {
					if isLightDevice(d) && boolState(d.State["power"]) {
						add(PriorityEnergy, d, "power", false, "P4 节能：自然光充足，关闭补光", false)
					}
				}
			}
			if reading.Humidity <= cfg.HighHumidity-cfg.HumidityHysteresis {
				for _, d := range roomDevices {
					if isDehumidifierDevice(d) && boolState(d.State["power"]) {
						add(PriorityEnergy, d, "power", false, "P4 节能：湿度回落到滞回线下，停止除湿", false)
					}
				}
			}
		}
	}

	out := make([]CommandPlan, 0, len(selected))
	for _, p := range selected {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Priority != out[j].Priority {
			return out[i].Priority < out[j].Priority
		}
		if out[i].DeviceID != out[j].DeviceID {
			return out[i].DeviceID < out[j].DeviceID
		}
		return out[i].CapabilityKey < out[j].CapabilityKey
	})
	return out
}

func addDehumidify(add func(int, model.DeviceDTO, string, any, string, bool), priority int, d model.DeviceDTO, cfg model.StrategyConfigDTO, reason string, ignoreOverride bool) {
	add(priority, d, "power", true, reason, ignoreOverride)
	if supportsCapability(d, "mode", "dry") {
		add(priority, d, "mode", "dry", reason, ignoreOverride)
	}
	if supportsCapability(d, "targetHumidity", nil) {
		add(priority, d, "targetHumidity", cfg.DehumidifyHumidity, reason, ignoreOverride)
	}
}

func overrideActive(d model.DeviceDTO, key string, now time.Time) bool {
	for _, override := range d.ManualOverrides {
		if override.CapabilityKey != key || !override.Active {
			continue
		}
		until, err := time.Parse(time.RFC3339Nano, override.ExpiresAt)
		if err != nil {
			until, err = time.Parse(time.RFC3339, override.ExpiresAt)
		}
		if err != nil || now.Before(until) {
			return true
		}
	}
	return false
}

func presenceTimedOut(r model.EnvironmentReadingDTO, timeoutMinutes int, now time.Time) bool {
	if timeoutMinutes <= 0 {
		timeoutMinutes = 15
	}
	since := r.PresenceSince
	if since == "" {
		since = r.UpdatedAt
	}
	t, err := time.Parse(time.RFC3339Nano, since)
	if err != nil {
		t, err = time.Parse(time.RFC3339, since)
	}
	if err != nil {
		return false
	}
	return now.Sub(t) >= time.Duration(timeoutMinutes)*time.Minute
}

func normalizeForCapability(d model.DeviceDTO, key string, value any) (any, bool) {
	var cap *model.Capability
	for i := range d.Capabilities {
		if d.Capabilities[i].Key == key {
			cap = &d.Capabilities[i]
			break
		}
	}
	if cap == nil || !cap.Writable || cap.Type == "readonly" {
		return nil, false
	}
	switch cap.Type {
	case "boolean":
		v, ok := value.(bool)
		return v, ok
	case "range":
		v, ok := strategyNumber(value)
		if !ok || math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, false
		}
		origin := 0.0
		if cap.Min != nil {
			origin = *cap.Min
			if v < *cap.Min {
				v = *cap.Min
			}
		}
		if cap.Max != nil && v > *cap.Max {
			v = *cap.Max
		}
		if cap.Step != nil && *cap.Step > 0 {
			v = origin + math.Round((v-origin) / *cap.Step)**cap.Step
		}
		return math.Round(v*1000) / 1000, true
	case "enum":
		v, ok := value.(string)
		if !ok {
			return nil, false
		}
		for _, option := range cap.Options {
			if option.Value == v {
				return v, true
			}
		}
		return nil, false
	default:
		return nil, false
	}
}

func strategyNumber(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case int32:
		return float64(n), true
	default:
		return 0, false
	}
}

func supportsCapability(d model.DeviceDTO, key string, enumValue any) bool {
	for _, cap := range d.Capabilities {
		if cap.Key != key || !cap.Writable {
			continue
		}
		if enumValue == nil {
			return true
		}
		want, ok := enumValue.(string)
		if !ok {
			return false
		}
		for _, option := range cap.Options {
			if option.Value == want {
				return true
			}
		}
	}
	return false
}

func isLightDevice(d model.DeviceDTO) bool {
	if supportsCapability(d, "brightness", nil) && supportsCapability(d, "power", nil) {
		return true
	}
	s := strings.ToLower(d.Name + d.DeviceType)
	return strings.Contains(s, "灯") || strings.Contains(s, "light")
}

func isACDevice(d model.DeviceDTO) bool {
	if supportsCapability(d, "targetTemp", nil) {
		return true
	}
	s := strings.ToLower(d.Name + d.DeviceType)
	return strings.Contains(s, "空调") || strings.Contains(s, "air conditioner")
}

func isDehumidifierDevice(d model.DeviceDTO) bool {
	if supportsCapability(d, "targetHumidity", nil) {
		return true
	}
	if supportsCapability(d, "mode", "dry") {
		return true
	}
	s := strings.ToLower(d.Name + d.DeviceType)
	return strings.Contains(s, "除湿") || strings.Contains(s, "humidifier") || strings.Contains(s, "dehumid")
}

func boolState(v any) bool { b, _ := v.(bool); return b }

func sameStateValue(current, desired any) bool {
	a, aok := strategyNumber(current)
	b, bok := strategyNumber(desired)
	if aok && bok {
		return math.Abs(a-b) < 1e-6
	}
	return fmt.Sprint(current) == fmt.Sprint(desired)
}

func priorityLabel(p int) string {
	switch p {
	case PrioritySafety:
		return "P0 安全保护"
	case PriorityManual:
		return "P1 手动接管"
	case PriorityMode:
		return "P2 家庭模式"
	case PriorityComfort:
		return "P3 环境舒适"
	default:
		return "P4 节能习惯"
	}
}
