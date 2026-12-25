package control

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

const (
	DefaultEnvironmentSimulationIntervalSeconds = 15
	MinEnvironmentSimulationIntervalSeconds     = 5
	MaxEnvironmentSimulationIntervalSeconds     = 300
	defaultEnvironmentSimulationInterval        = DefaultEnvironmentSimulationIntervalSeconds * time.Second
)

type EnvironmentSimulationDTO struct {
	Enabled         bool   `json:"enabled"`
	IntervalSeconds int    `json:"intervalSeconds"`
	LastUpdatedAt   string `json:"lastUpdatedAt,omitempty"`
}

type EnvironmentSimulationPatch struct {
	Enabled         *bool `json:"enabled"`
	IntervalSeconds *int  `json:"intervalSeconds,omitempty"`
}

func (s *Service) EnvironmentSimulationState() EnvironmentSimulationDTO {
	s.simMu.Lock()
	defer s.simMu.Unlock()
	return s.environmentSimulationLocked()
}

func (s *Service) UpdateEnvironmentSimulation(patch EnvironmentSimulationPatch) (EnvironmentSimulationDTO, error) {
	if patch.Enabled == nil {
		return EnvironmentSimulationDTO{}, fmt.Errorf("%w: enabled 必填", ErrInvalid)
	}
	s.simMu.Lock()
	defer s.simMu.Unlock()
	interval := s.simInterval
	if patch.IntervalSeconds != nil {
		seconds := *patch.IntervalSeconds
		if seconds < MinEnvironmentSimulationIntervalSeconds || seconds > MaxEnvironmentSimulationIntervalSeconds {
			return EnvironmentSimulationDTO{}, fmt.Errorf("%w: intervalSeconds 必须在 %d 到 %d 之间", ErrInvalid, MinEnvironmentSimulationIntervalSeconds, MaxEnvironmentSimulationIntervalSeconds)
		}
		interval = time.Duration(seconds) * time.Second
	}
	changed := s.simEnabled != *patch.Enabled || interval != s.simInterval
	s.simEnabled = *patch.Enabled
	s.simInterval = interval
	if changed {
		if s.simCancel != nil {
			s.simCancel()
			s.simCancel = nil
		}
		s.startEnvironmentSimulationLocked()
	}
	return s.environmentSimulationLocked(), nil
}

// SimulateEnvironmentStep advances every online room by one smooth daily-cycle
// step, publishes the readings and lets E1 evaluate the updated environment.
func (s *Service) SimulateEnvironmentStep(ctx context.Context) error {
	s.simStepMu.Lock()
	defer s.simStepMu.Unlock()

	s.simMu.Lock()
	enabled := s.simEnabled
	s.simMu.Unlock()
	if !enabled {
		return nil
	}
	readings, err := s.store.LatestReadings(ctx)
	if err != nil {
		return normalize(err)
	}
	nowTime := s.now().UTC()
	updatedAt := nowTime.Format(time.RFC3339Nano)
	updated := false
	for _, reading := range readings {
		if !environmentSensorOnline(reading) {
			continue
		}
		next := simulateEnvironmentReading(reading, nowTime)
		next.UpdatedAt = updatedAt
		saved, err := s.store.AddEnvironmentReading(ctx, next)
		if err != nil {
			return normalize(err)
		}
		updated = true
		s.broadcastEvent(map[string]any{"type": "env_updated", "roomId": next.RoomID, "reading": saved, "updatedAt": updatedAt})
	}
	if updated {
		s.simMu.Lock()
		s.simUpdatedAt = updatedAt
		s.simMu.Unlock()
	}
	_, err = s.EvaluateEnvironment(ctx)
	return err
}

func (s *Service) environmentSimulationLocked() EnvironmentSimulationDTO {
	seconds := int(s.simInterval / time.Second)
	if seconds <= 0 {
		seconds = DefaultEnvironmentSimulationIntervalSeconds
	}
	return EnvironmentSimulationDTO{Enabled: s.simEnabled, IntervalSeconds: seconds, LastUpdatedAt: s.simUpdatedAt}
}

func (s *Service) startEnvironmentSimulationLocked() {
	if !s.simEnabled || s.simWorkerCtx == nil || s.simWorkerCtx.Err() != nil {
		return
	}
	ctx, cancel := context.WithCancel(s.simWorkerCtx)
	s.simCancel = cancel
	interval := s.simInterval
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = s.SimulateEnvironmentStep(ctx)
			}
		}
	}()
}

func environmentSensorOnline(reading model.EnvironmentReadingDTO) bool {
	if !reading.SensorOnline {
		return false
	}
	status := strings.ToLower(strings.TrimSpace(reading.SensorStatus))
	return status == "" || status == "online" || status == "ok"
}

func simulateEnvironmentReading(reading model.EnvironmentReadingDTO, now time.Time) model.EnvironmentReadingDTO {
	tempTarget, humidityTarget, lightTarget := environmentPhaseTargets(now)
	tempOffset, humidityOffset, lightFactor := simulationRoomOffsets(reading.RoomID)
	next := reading
	next.Occupancy = reading.Presence
	next.Temperature = roundTo(clampFloat(approachValue(reading.Temperature, tempTarget+tempOffset, 0.25, 0.2), -40, 80), 1)
	next.Humidity = roundTo(clampFloat(approachValue(reading.Humidity, humidityTarget+humidityOffset, 0.25, 2.0), 0, 100), 1)
	next.Illuminance = math.Round(clampFloat(approachValue(reading.Illuminance, lightTarget*lightFactor, 0.25, 40.0), 0, 200000))
	return next
}

func simulationRoomOffsets(roomID string) (temperature, humidity, lightFactor float64) {
	switch roomID {
	case "room-bedroom":
		return -0.6, -2, 0.85
	case "room-study":
		return 0.3, 1.5, 1.1
	default:
		return 0, 0, 1
	}
}

func roundTo(value float64, digits int) float64 {
	factor := math.Pow10(digits)
	return math.Round(value*factor) / factor
}

func environmentPhaseTargets(now time.Time) (temperature, humidity, illuminance float64) {
	utc := now.UTC()
	hour := float64(utc.Hour()) + float64(utc.Minute())/60 + float64(utc.Second())/3600 + float64(utc.Nanosecond())/3.6e12
	thermalPhase := 0.5 - 0.5*math.Cos(2*math.Pi*(hour-4)/24)
	humidityPhase := 1 - thermalPhase
	temperature = 21.5 + 6.5*thermalPhase
	humidity = 58 + 16*humidityPhase
	solar := 0.0
	if hour >= 6 && hour <= 18 {
		solar = math.Sin(math.Pi * (hour - 6) / 12)
	}
	if solar < 0 {
		solar = 0
	}
	illuminance = 12 + 620*math.Pow(solar, 1.3)
	return temperature, humidity, illuminance
}

func approachValue(current, target, fraction, maxStep float64) float64 {
	delta := (target - current) * fraction
	if delta > maxStep {
		delta = maxStep
	}
	if delta < -maxStep {
		delta = -maxStep
	}
	return current + delta
}

func clampFloat(value, minValue, maxValue float64) float64 {
	if value < minValue {
		return minValue
	}
	if value > maxValue {
		return maxValue
	}
	return value
}
