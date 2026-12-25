package data

import (
	"context"
	"errors"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/data/query"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/gorm"
)

func (s *Store) LatestReadings(ctx context.Context) ([]model.EnvironmentReadingDTO, error) {
	rows, err := s.q.EnvironmentReadingRecord.WithContext(ctx).
		Order(s.q.EnvironmentReadingRecord.UpdatedAt.Desc(), s.q.EnvironmentReadingRecord.ID.Desc()).Find()
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	out := make([]model.EnvironmentReadingDTO, 0, len(rows))
	for _, row := range rows {
		if seen[row.RoomID] {
			continue
		}
		seen[row.RoomID] = true
		out = append(out, environmentDTO(row))
	}
	return out, nil
}

func (s *Store) GetLatestReading(ctx context.Context, roomID string) (*model.EnvironmentReadingDTO, error) {
	row, err := s.q.EnvironmentReadingRecord.WithContext(ctx).
		Where(s.q.EnvironmentReadingRecord.RoomID.Eq(roomID)).
		Order(s.q.EnvironmentReadingRecord.UpdatedAt.Desc(), s.q.EnvironmentReadingRecord.ID.Desc()).First()
	if err != nil {
		return nil, err
	}
	dto := environmentDTO(row)
	return &dto, nil
}

func (s *Store) AddEnvironmentReading(ctx context.Context, dto model.EnvironmentReadingDTO) (*model.EnvironmentReadingDTO, error) {
	updated := parseTime(dto.UpdatedAt)
	if updated.IsZero() {
		updated = time.Now().UTC()
	}
	var presenceSince *time.Time
	if dto.PresenceSince != "" {
		t := parseTime(dto.PresenceSince)
		if !t.IsZero() {
			presenceSince = &t
		}
	}
	row := &model.EnvironmentReadingRecord{
		RoomID: dto.RoomID, Temperature: dto.Temperature, Humidity: dto.Humidity,
		Illuminance: dto.Illuminance, Presence: dto.Presence, PresenceSince: presenceSince,
		SensorOnline: dto.SensorOnline, SensorStatus: dto.SensorStatus, UpdatedAt: updated,
	}
	if err := s.q.EnvironmentReadingRecord.WithContext(ctx).Create(row); err != nil {
		return nil, err
	}
	result := environmentDTO(row)
	return &result, nil
}

func (s *Store) GetConfig(ctx context.Context) (*model.StrategyConfigDTO, error) {
	row, err := s.q.StrategyConfigRecord.WithContext(ctx).Where(s.q.StrategyConfigRecord.ID.Eq(1)).First()
	if errors.Is(err, gorm.ErrRecordNotFound) {
		cfg := model.DefaultStrategyConfig()
		return &cfg, nil
	}
	if err != nil {
		return nil, err
	}
	cfg := configDTO(row)
	return &cfg, nil
}

func (s *Store) SaveConfig(ctx context.Context, dto model.StrategyConfigDTO) (*model.StrategyConfigDTO, error) {
	nowTime := time.Now().UTC()
	row := &model.StrategyConfigRecord{
		ID: 1, LowIlluminance: dto.LowIlluminance, IlluminanceHysteresis: dto.IlluminanceHysteresis,
		LightBrightness: dto.LightBrightness, LightColorTemp: dto.LightColorTemp,
		HighHumidity: dto.HighHumidity, HumidityHysteresis: dto.HumidityHysteresis,
		DehumidifyHumidity: dto.DehumidifyHumidity, ManualOverrideMinutes: dto.ManualOverrideMinutes,
		PresenceTimeoutMinutes: dto.PresenceTimeoutMinutes, SafetyMaxTemp: dto.SafetyMaxTemp,
		SafetyMaxHumidity: dto.SafetyMaxHumidity, ActiveMode: dto.ActiveMode,
		TargetUpdateMinutes: dto.TargetUpdateMinutes, MinCompressorOnMinutes: dto.MinCompressorOnMinutes,
		MinCompressorOffMinutes: dto.MinCompressorOffMinutes, SummerTargetTemp: dto.SummerTargetTemp,
		WinterTargetTemp: dto.WinterTargetTemp, TransitionTargetTemp: dto.TransitionTargetTemp,
		Hysteresis: dto.Hysteresis, AwaySuppressLighting: dto.AwaySuppressLighting, UpdatedAt: nowTime,
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := query.Use(tx)
		existing, err := q.StrategyConfigRecord.WithContext(ctx).Where(q.StrategyConfigRecord.ID.Eq(1)).First()
		if err == nil {
			_ = existing
			return tx.Save(row).Error
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		return tx.Create(row).Error
	})
	if err != nil {
		return nil, err
	}
	dto.UpdatedAt = nowTime.Format(time.RFC3339Nano)
	return &dto, nil
}

func environmentDTO(row *model.EnvironmentReadingRecord) model.EnvironmentReadingDTO {
	dto := model.EnvironmentReadingDTO{
		RoomID: row.RoomID, Temperature: row.Temperature, Humidity: row.Humidity,
		Illuminance: row.Illuminance, Presence: row.Presence, Occupancy: row.Presence,
		SensorOnline: row.SensorOnline, SensorStatus: row.SensorStatus,
		UpdatedAt: row.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
	if row.PresenceSince != nil {
		dto.PresenceSince = row.PresenceSince.UTC().Format(time.RFC3339Nano)
	}
	return dto
}

func configDTO(row *model.StrategyConfigRecord) model.StrategyConfigDTO {
	return model.StrategyConfigDTO{
		LowIlluminance: row.LowIlluminance, IlluminanceLow: row.LowIlluminance,
		IlluminanceHysteresis: row.IlluminanceHysteresis,
		LightBrightness:       row.LightBrightness, LightColorTemp: row.LightColorTemp,
		HighHumidity: row.HighHumidity, HumidityHigh: row.HighHumidity,
		HumidityHysteresis: row.HumidityHysteresis,
		DehumidifyHumidity: row.DehumidifyHumidity, ManualOverrideMinutes: row.ManualOverrideMinutes,
		PresenceTimeoutMinutes: row.PresenceTimeoutMinutes, UnoccupiedOffMinutes: row.PresenceTimeoutMinutes,
		SafetyMaxTemp:     row.SafetyMaxTemp,
		SafetyMaxHumidity: row.SafetyMaxHumidity, ActiveMode: row.ActiveMode,
		TargetUpdateMinutes: row.TargetUpdateMinutes, MinCompressorOnMinutes: row.MinCompressorOnMinutes,
		MinCompressorOffMinutes: row.MinCompressorOffMinutes,
		SummerTargetTemp:        row.SummerTargetTemp, WinterTargetTemp: row.WinterTargetTemp,
		TransitionTargetTemp: row.TransitionTargetTemp, Hysteresis: row.Hysteresis,
		AwaySuppressLighting: row.AwaySuppressLighting, UpdatedAt: row.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
}
