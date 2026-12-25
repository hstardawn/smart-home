package device

import (
	"fmt"
	"math"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

const (
	FaultNone    = "none"
	FaultTimeout = "timeout"
	FaultOffline = "offline"
)

// FaultError is returned by the simulated transport. Data/control layers only
// inspect its FaultMode method, keeping the driver boundary independent.
type FaultError struct {
	Mode    string
	Message string
}

func (e *FaultError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	if e.Mode == FaultTimeout {
		return "设备响应超时"
	}
	return "设备离线"
}

func (e *FaultError) FaultMode() string { return e.Mode }

// Simulator is the device-layer boundary. It validates capabilities and
// produces absolute state changes for deterministic software devices.
type Simulator struct{}

func NewSimulator() *Simulator { return &Simulator{} }

func (s *Simulator) ValidateCommand(d *model.DeviceDTO, key string, value any) (any, error) {
	for _, cap := range d.Capabilities {
		if cap.Key != key {
			continue
		}
		if !cap.Writable || cap.Type == "readonly" {
			return nil, fmt.Errorf("能力 %s 为只读，不能写入", key)
		}
		switch cap.Type {
		case "boolean":
			v, ok := value.(bool)
			if !ok {
				return nil, fmt.Errorf("能力 %s 需要布尔值", key)
			}
			return v, nil
		case "range":
			v, ok := number(value)
			if !ok {
				return nil, fmt.Errorf("能力 %s 需要数值", key)
			}
			if (cap.Min != nil && v < *cap.Min) || (cap.Max != nil && v > *cap.Max) {
				return nil, fmt.Errorf("能力 %s 超出范围", key)
			}
			if cap.Step != nil && *cap.Step > 0 {
				origin := 0.0
				if cap.Min != nil {
					origin = *cap.Min
				}
				steps := (v - origin) / *cap.Step
				if math.Abs(steps-math.Round(steps)) > 1e-6 {
					return nil, fmt.Errorf("能力 %s 必须按 %.4g 步进设置", key, *cap.Step)
				}
			}
			return v, nil
		case "enum":
			v, ok := value.(string)
			if !ok {
				return nil, fmt.Errorf("能力 %s 需要字符串", key)
			}
			for _, opt := range cap.Options {
				if opt.Value == v {
					return v, nil
				}
			}
			return nil, fmt.Errorf("能力 %s 的值 %q 不在枚举中", key, v)
		default:
			return nil, fmt.Errorf("能力 %s 类型不受支持", key)
		}
	}
	return nil, fmt.Errorf("设备 %s 不存在能力 %s", d.DeviceID, key)
}

func (s *Simulator) ApplyCommand(d *model.DeviceDTO, key string, value any) (map[string]any, error) {
	normalized, err := s.ValidateCommand(d, key, value)
	if err != nil {
		return nil, err
	}
	if err := consumeTransport(d); err != nil {
		return nil, err
	}
	if d.State == nil {
		d.State = map[string]any{}
	}
	d.State[key] = normalized
	return map[string]any{key: normalized}, nil
}

func (s *Simulator) ApplyPatch(d *model.DeviceDTO, patch map[string]any) (map[string]any, error) {
	normalized, err := s.ValidatePatch(d, patch)
	if err != nil {
		return nil, err
	}
	if err := consumeTransport(d); err != nil {
		return nil, err
	}
	if d.State == nil {
		d.State = map[string]any{}
	}
	for key, value := range normalized {
		d.State[key] = value
	}
	return normalized, nil
}

func (s *Simulator) ValidatePatch(d *model.DeviceDTO, patch map[string]any) (map[string]any, error) {
	if len(patch) == 0 {
		return nil, fmt.Errorf("patch 不能为空")
	}
	normalized := make(map[string]any, len(patch))
	for key, value := range patch {
		v, err := s.ValidateCommand(d, key, value)
		if err != nil {
			return nil, err
		}
		normalized[key] = v
	}
	return normalized, nil
}

func consumeTransport(d *model.DeviceDTO) error {
	mode := d.FaultMode
	if mode == "" {
		mode = FaultNone
	}
	if d.FaultRemaining > 0 && (mode == FaultTimeout || mode == FaultOffline) {
		d.FaultRemaining--
		if d.FaultRemaining == 0 {
			d.FaultMode = FaultNone
			if mode == FaultOffline {
				d.Online = true
			}
		}
		if mode == FaultTimeout {
			return &FaultError{Mode: FaultTimeout, Message: "设备响应超时，状态未改变"}
		}
		return &FaultError{Mode: FaultOffline, Message: "设备离线，状态未改变"}
	}
	if !d.Online {
		return &FaultError{Mode: FaultOffline, Message: "设备离线，状态未改变"}
	}
	return nil
}

func number(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, !math.IsNaN(n) && !math.IsInf(n, 0)
	case float32:
		f := float64(n)
		return f, !math.IsNaN(f) && !math.IsInf(f, 0)
	case int:
		return float64(n), true
	case int8:
		return float64(n), true
	case int16:
		return float64(n), true
	case int32:
		return float64(n), true
	case int64:
		return float64(n), true
	case uint:
		return float64(n), true
	case uint32:
		return float64(n), true
	case uint64:
		return float64(n), true
	default:
		return 0, false
	}
}
