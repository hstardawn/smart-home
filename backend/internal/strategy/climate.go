package strategy

import (
	"fmt"
	"math"
	"strings"
	"time"
)

const (
	targetUpdateInterval = 10 * time.Minute
	minCompressorOn      = 5 * time.Minute
	minCompressorOff     = 3 * time.Minute
	modeSwitchInterval   = 10 * time.Minute
)

type Season string

const (
	SeasonSummer     Season = "summer"
	SeasonWinter     Season = "winter"
	SeasonTransition Season = "transition"
)

const (
	ThermalActionStart          = "start"
	ThermalActionStop           = "stop"
	ThermalActionHold           = "hold"
	ThermalActionVentilate      = "ventilate"
	ThermalActionSensorOffline  = "sensor_offline"
	ThermalActionManualOverride = "manual_override"
	ThermalActionInvalid        = "invalid"
)

type ThermalInput struct {
	Season               Season    `json:"season"`
	IndoorTemp           float64   `json:"indoorTemp"`
	IndoorHumidity       float64   `json:"indoorHumidity"`
	OutdoorTemp          float64   `json:"outdoorTemp"`
	OutdoorHumidity      float64   `json:"outdoorHumidity"`
	Preference           float64   `json:"preference"`
	Running              bool      `json:"running"`
	Mode                 string    `json:"mode"`
	TargetTemp           float64   `json:"targetTemp"`
	SensorStale          bool      `json:"sensorStale"`
	ManualOverride       bool      `json:"manualOverride"`
	ManualOverrideUntil  time.Time `json:"manualOverrideUntil"`
	Now                  time.Time `json:"now"`
	LastTargetUpdate     time.Time `json:"lastTargetUpdate"`
	LastPowerChange      time.Time `json:"lastPowerChange"`
	LastModeChange       time.Time `json:"lastModeChange"`
	SummerTargetTemp     float64   `json:"summerTargetTemp,omitempty"`
	WinterTargetTemp     float64   `json:"winterTargetTemp,omitempty"`
	TransitionTargetTemp float64   `json:"transitionTargetTemp,omitempty"`
	Hysteresis           float64   `json:"hysteresis,omitempty"`
}

type ThermalDecision struct {
	Action     string  `json:"action"`
	Power      bool    `json:"power"`
	Mode       string  `json:"mode"`
	TargetTemp float64 `json:"targetTemp"`
	Reason     string  `json:"reason"`
}

// EvaluateThermal implements the F5 heuristic: seasonal target temperature,
// 1 C hysteresis, minimum run-time protection and manual-override priority.
func EvaluateThermal(in ThermalInput) ThermalDecision {
	if in.ManualOverride && (in.ManualOverrideUntil.IsZero() || in.Now.IsZero() || in.Now.Before(in.ManualOverrideUntil)) {
		return ThermalDecision{
			Action: ThermalActionManualOverride, Power: in.Running, Mode: in.Mode,
			TargetTemp: in.TargetTemp, Reason: "用户手动接管期间，自动温控继续让位直至接管期结束",
		}
	}
	if in.SensorStale {
		return ThermalDecision{
			Action: ThermalActionSensorOffline, Power: in.Running, Mode: in.Mode,
			TargetTemp: in.TargetTemp, Reason: "房间温度传感器离线，已暂停自动温控并触发告警",
		}
	}

	season, ok := normalizeSeason(in.Season)
	if !ok {
		return ThermalDecision{Action: ThermalActionInvalid, Power: in.Running, Mode: in.Mode, TargetTemp: in.TargetTemp, Reason: "无法识别季节，请使用夏季、冬季或春秋过渡季"}
	}
	desiredMode := seasonalMode(season, in.IndoorHumidity)
	if season == SeasonTransition {
		if in.OutdoorTemp >= 18 && in.OutdoorTemp <= 26 && in.OutdoorHumidity <= 75 && in.IndoorTemp >= 18 && in.IndoorTemp <= 27 {
			return ThermalDecision{
				Action: ThermalActionVentilate, Power: false, Mode: "vent", TargetTemp: 0,
				Reason: fmt.Sprintf("室外 %.1f℃、湿度 %.0f%%，室内 %.1f℃处于春秋舒适窗，建议自然通风并关闭压缩机", in.OutdoorTemp, in.OutdoorHumidity, in.IndoorTemp),
			}
		}
		if in.IndoorTemp > 27 {
			desiredMode = "cool"
		} else if in.IndoorTemp < 18 {
			desiredMode = "heat"
		} else {
			return ThermalDecision{
				Action: ThermalActionVentilate, Power: false, Mode: "vent", TargetTemp: 0,
				Reason: fmt.Sprintf("春秋过渡季室内 %.1f℃处于舒适范围，建议维持自然通风并关闭压缩机", in.IndoorTemp),
			}
		}
	}

	activeMode, modeHeld := applyModeGuard(desiredMode, in)
	target := targetForMode(activeMode, season, in)
	targetHeld := false
	if in.TargetTemp > 0 && target != in.TargetTemp && recent(in.Now, in.LastTargetUpdate, targetUpdateInterval) {
		target = in.TargetTemp
		targetHeld = true
	}

	power, action := applyHysteresis(activeMode, target, in)
	powerHeld := false
	if power != in.Running && !in.Now.IsZero() && !in.LastPowerChange.IsZero() {
		elapsed := in.Now.Sub(in.LastPowerChange)
		if in.Running && elapsed < minCompressorOn {
			power, action, powerHeld = true, ThermalActionHold, true
		} else if !in.Running && elapsed < minCompressorOff {
			power, action, powerHeld = false, ThermalActionHold, true
		}
	}

	reason := buildThermalReason(season, activeMode, target, in)
	if modeHeld {
		reason += "；模式切换保护期内保持原模式"
	}
	if targetHeld {
		reason += "；目标温度最小更新间隔内保持原设定"
	}
	if powerHeld {
		if in.Running {
			reason += "；压缩机最小开机时长内暂不关机"
		} else {
			reason += "；压缩机最小停机时长内暂不开机"
		}
	}
	return ThermalDecision{Action: action, Power: power, Mode: activeMode, TargetTemp: target, Reason: reason}
}

func normalizeSeason(s Season) (Season, bool) {
	v := strings.ToLower(strings.TrimSpace(string(s)))
	switch {
	case strings.Contains(v, "夏") || strings.Contains(v, "summer"):
		return SeasonSummer, true
	case strings.Contains(v, "冬") || strings.Contains(v, "winter"):
		return SeasonWinter, true
	case strings.Contains(v, "春") || strings.Contains(v, "秋") || strings.Contains(v, "transition") || strings.Contains(v, "shoulder"):
		return SeasonTransition, true
	default:
		return "", false
	}
}

func seasonalMode(season Season, indoorHumidity float64) string {
	if season == SeasonWinter {
		return "heat"
	}
	if season == SeasonSummer && indoorHumidity > 75 {
		return "dry"
	}
	return "cool"
}

func targetForMode(mode string, season Season, in ThermalInput) float64 {
	if mode == "vent" {
		return 0
	}
	if mode == "heat" {
		base := 20.0
		if season == SeasonWinter && in.WinterTargetTemp > 0 {
			base = in.WinterTargetTemp
		} else if season == SeasonTransition && in.TransitionTargetTemp > 0 {
			base = in.TransitionTargetTemp
		}
		t := base + clamp(in.Preference, -1, 1)
		if in.IndoorHumidity < 35 {
			t -= 0.5
		}
		if in.OutdoorTemp < 0 {
			t += 0.5
		}
		return roundHalf(clamp(t, 16, 28))
	}
	base := 26.0
	if season == SeasonSummer && in.SummerTargetTemp > 0 {
		base = in.SummerTargetTemp
	} else if season == SeasonTransition && in.TransitionTargetTemp > 0 {
		base = in.TransitionTargetTemp
	}
	t := base + clamp(in.Preference, -1, 1)
	switch {
	case in.IndoorHumidity >= 70:
		t -= 0.5
	case in.IndoorHumidity <= 45:
		t += 0.5
	}
	if in.OutdoorTemp >= 34 && base >= 26 && t < base {
		t = base
	}
	return roundHalf(clamp(t, 16, 30))
}

func applyModeGuard(desired string, in ThermalInput) (string, bool) {
	if in.Mode == "" || !in.Running || desired == in.Mode || !recent(in.Now, in.LastModeChange, modeSwitchInterval) {
		return desired, false
	}
	opposite := (in.Mode == "cool" || in.Mode == "dry") && desired == "heat" || in.Mode == "heat" && (desired == "cool" || desired == "dry")
	if opposite {
		return in.Mode, true
	}
	return desired, false
}

func applyHysteresis(mode string, target float64, in ThermalInput) (bool, string) {
	hysteresis := in.Hysteresis
	if hysteresis <= 0 {
		hysteresis = 1
	}
	band := hysteresis / 2
	if mode == "heat" {
		if in.Running {
			if in.IndoorTemp >= target+band {
				return false, ThermalActionStop
			}
			return true, ThermalActionHold
		}
		if in.IndoorTemp <= target-band {
			return true, ThermalActionStart
		}
		return false, ThermalActionHold
	}
	if in.Running {
		if in.IndoorTemp <= target-band {
			return false, ThermalActionStop
		}
		return true, ThermalActionHold
	}
	if in.IndoorTemp >= target+band {
		return true, ThermalActionStart
	}
	return false, ThermalActionHold
}

func buildThermalReason(season Season, mode string, target float64, in ThermalInput) string {
	seasonLabel := "春季过渡季"
	if season == SeasonSummer {
		seasonLabel = "夏季温控策略"
	} else if season == SeasonWinter {
		seasonLabel = "冬季温控策略"
	}
	modeLabel := map[string]string{"cool": "制冷", "dry": "除湿", "heat": "制热"}[mode]
	if modeLabel == "" {
		modeLabel = mode
	}
	return fmt.Sprintf("当前室温 %.1f℃、室内湿度 %.0f%%、室外温度 %.1f℃，按照%s执行%s，设定目标温度 %.1f℃", in.IndoorTemp, in.IndoorHumidity, in.OutdoorTemp, seasonLabel, modeLabel, target)
}

func recent(now, last time.Time, interval time.Duration) bool {
	return !now.IsZero() && !last.IsZero() && now.After(last) && now.Sub(last) < interval
}

func clamp(v, lo, hi float64) float64 {
	return math.Max(lo, math.Min(hi, v))
}

func roundHalf(v float64) float64 {
	return math.Round(v*2) / 2
}
