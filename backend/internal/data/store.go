package data

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/data/query"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

var ErrRequestConflict = errors.New("requestId already used with a different payload")

type Store struct {
	db          *gorm.DB
	q           *query.Query
	floorplanMu sync.Mutex
}

func Open(dsn string) (*Store, error) {
	gormLogger := logger.New(log.New(os.Stdout, "\r\n", log.LstdFlags), logger.Config{
		SlowThreshold: time.Second, LogLevel: logger.Warn, IgnoreRecordNotFoundError: true, Colorful: false,
	})
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: gormLogger})
	if err != nil {
		return nil, err
	}
	if err := Migrate(db); err != nil {
		return nil, err
	}
	return New(db), nil
}

func Migrate(db *gorm.DB) error {
	return db.AutoMigrate(
		&model.UserRecord{},
		&model.DeviceTypeRecord{},
		&model.FloorplanRecord{},
		&model.DeviceRecord{},
		&model.DeviceHistoryRecord{},
		&model.DeviceCommandRecord{},
		&model.SceneRecord{},
		&model.SceneExecutionRecord{},
		&model.SceneActionExecutionRecord{},
		&model.EnvironmentReadingRecord{},
		&model.StrategyConfigRecord{},
		&model.AutomationRuleRecord{},
		&model.HabitSuggestionRecord{},
		&model.OperationLogRecord{},
		&model.NLSessionRecord{},
		&model.ConfirmationRecord{},
		&model.AgentPreviewRecord{},
	)
}

func New(db *gorm.DB) *Store { return &Store{db: db, q: query.Use(db)} }

func (s *Store) DB() *gorm.DB { return s.db }

func (s *Store) Snapshot(ctx context.Context) (*model.DeviceSnapshot, error) {
	rows, err := s.q.DeviceRecord.WithContext(ctx).Order(s.q.DeviceRecord.DeviceID).Find()
	if err != nil {
		return nil, err
	}
	out := &model.DeviceSnapshot{GeneratedAt: now(), Devices: make([]model.DeviceDTO, 0, len(rows))}
	for _, row := range rows {
		d, err := deviceDTO(row)
		if err != nil {
			return nil, err
		}
		if d.StateVersion > out.SnapshotVersion {
			out.SnapshotVersion = d.StateVersion
		}
		out.Devices = append(out.Devices, *d)
	}
	return out, nil
}

func (s *Store) GetDevice(ctx context.Context, id string) (*model.DeviceDTO, error) {
	row, err := s.q.DeviceRecord.WithContext(ctx).Where(s.q.DeviceRecord.DeviceID.Eq(id)).First()
	if err != nil {
		return nil, err
	}
	return deviceDTO(row)
}

func (s *Store) UpsertDevices(ctx context.Context, devices ...model.DeviceDTO) error {
	if len(devices) == 0 {
		return nil
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for i := range devices {
			if err := upsertDeviceTx(tx, devices[i]); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) UpsertDevice(ctx context.Context, d model.DeviceDTO) error {
	return s.UpsertDevices(ctx, d)
}

func upsertDeviceTx(tx *gorm.DB, d model.DeviceDTO) error {
	if d.StateVersion <= 0 {
		d.StateVersion = 1
	}
	if d.State == nil {
		d.State = map[string]any{}
	}
	if d.ManualOverrides == nil {
		d.ManualOverrides = []model.ManualOverride{}
	}
	updated := parseTime(d.UpdatedAt)
	if updated.IsZero() {
		updated = time.Now().UTC()
	}
	faultMode := d.FaultMode
	if faultMode == "" {
		faultMode = "none"
	}
	row := &model.DeviceRecord{}
	err := tx.Where("device_id = ?", d.DeviceID).First(row).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		row = &model.DeviceRecord{
			DeviceID: d.DeviceID, Name: d.Name, DeviceType: d.DeviceType, RoomID: d.RoomID,
			Online: d.Online, StateVersion: d.StateVersion, State: model.NewJSON(d.State),
			Capabilities: model.NewJSON(d.Capabilities), ManualOverrides: model.NewJSON(d.ManualOverrides),
			FaultMode: faultMode, FaultRemaining: d.FaultRemaining, UpdatedAt: updated,
		}
		return tx.Create(row).Error
	case err != nil:
		return err
	default:
		row.Name, row.DeviceType, row.RoomID, row.Online = d.Name, d.DeviceType, d.RoomID, d.Online
		row.StateVersion = d.StateVersion
		row.State = model.NewJSON(d.State)
		row.Capabilities = model.NewJSON(d.Capabilities)
		row.ManualOverrides = model.NewJSON(d.ManualOverrides)
		row.UpdatedAt = updated
		if d.FaultMode != "" {
			row.FaultMode = d.FaultMode
			row.FaultRemaining = d.FaultRemaining
		}
		return tx.Save(row).Error
	}
}

func (s *Store) DeleteDevice(ctx context.Context, id string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		info := tx.Where("device_id = ?", id).Delete(&model.DeviceRecord{})
		if info.Error != nil {
			return info.Error
		}
		if info.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		if err := tx.Where("device_id = ?", id).Delete(&model.DeviceHistoryRecord{}).Error; err != nil {
			return err
		}
		return nil
	})
}

func (s *Store) SetFault(ctx context.Context, id, mode string, failCount int) (*model.DeviceDTO, error) {
	var dto *model.DeviceDTO
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row := &model.DeviceRecord{}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("device_id = ?", id).First(row).Error; err != nil {
			return err
		}
		switch mode {
		case "none":
			failCount = 0
			row.FaultMode = "none"
			row.FaultRemaining = 0
			row.Online = true
		case "timeout":
			if failCount <= 0 {
				failCount = 1
			}
			row.FaultMode = "timeout"
			row.FaultRemaining = failCount
			row.Online = true
		case "offline":
			if failCount <= 0 {
				failCount = 1
			}
			row.FaultMode = "offline"
			row.FaultRemaining = failCount
			row.Online = false
		default:
			return fmt.Errorf("unsupported fault mode %q", mode)
		}
		if err := tx.Save(row).Error; err != nil {
			return err
		}
		var err error
		dto, err = deviceDTO(row)
		return err
	})
	return dto, err
}

func (s *Store) GetCommand(ctx context.Context, requestID string) (*model.DeviceCommandRecord, error) {
	return s.q.DeviceCommandRecord.WithContext(ctx).Where(s.q.DeviceCommandRecord.RequestID.Eq(requestID)).First()
}

// ExecuteCommand runs one logical command with one automatic retry. Failed
// attempts are committed so retries and fault counters survive restarts.
func (s *Store) ExecuteCommand(ctx context.Context, req model.DeviceCommandRequest, mutate func(*model.DeviceDTO) (map[string]any, error)) (*model.CommandExecutionResult, error) {
	if req.Source == "" {
		req.Source = "manual"
	}
	result := &model.CommandExecutionResult{}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := query.Use(tx)
		nowTime := time.Now().UTC()
		existing := &model.DeviceCommandRecord{}
		foundExisting := false
		err := tx.Where("request_id = ?", req.RequestID).First(existing).Error
		if err == nil {
			foundExisting = true
			if existing.DeviceID != req.DeviceID || existing.CapabilityKey != req.CapabilityKey || !sameValue(existing.Value, req.Value) {
				return ErrRequestConflict
			}
			if existing.Status == "SUCCEEDED" {
				var response model.DeviceCommandResponse
				_ = json.Unmarshal(existing.Response.JSON, &response)
				row, getErr := q.DeviceRecord.WithContext(ctx).Where(q.DeviceRecord.DeviceID.Eq(req.DeviceID)).First()
				if getErr != nil {
					return getErr
				}
				dto, dtoErr := deviceDTO(row)
				if dtoErr != nil {
					return dtoErr
				}
				result.Device, result.Response, result.Duplicate = dto, &response, true
				return nil
			}
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}

		row := &model.DeviceRecord{}
		if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("device_id = ?", req.DeviceID).First(row).Error; err != nil {
			return err
		}
		dto, err := deviceDTO(row)
		if err != nil {
			return err
		}
		originalState := cloneMap(dto.State)
		originalOverrides := append([]model.ManualOverride(nil), dto.ManualOverrides...)
		originalVersion, originalUpdated, originalOnline := dto.StateVersion, dto.UpdatedAt, dto.Online

		retries := 0
		if foundExisting {
			retries = existing.RetryCount
		}
		var lastErr error
		var patch map[string]any
		succeeded := false
		for attempt := 0; attempt < 2; attempt++ {
			if foundExisting || attempt > 0 {
				retries++
			}
			patch, lastErr = mutate(dto)
			if lastErr == nil {
				succeeded = true
				break
			}
			// Failure must not change device state. Fault bookkeeping/online state is retained.
			dto.State = cloneMap(originalState)
			dto.ManualOverrides = append([]model.ManualOverride(nil), originalOverrides...)
			dto.StateVersion = originalVersion
			dto.UpdatedAt = originalUpdated
		}

		source := req.Source
		if source == "" {
			source = "manual"
		}
		if !succeeded {
			// Preserve online/fault counter mutations from the last failed attempt.
			dto.State = cloneMap(originalState)
			dto.ManualOverrides = append([]model.ManualOverride(nil), originalOverrides...)
			dto.StateVersion = originalVersion
			dto.UpdatedAt = originalUpdated
			row.State = model.NewJSON(dto.State)
			row.ManualOverrides = model.NewJSON(dto.ManualOverrides)
			row.StateVersion = originalVersion
			row.Online = dto.Online
			row.FaultMode = dto.FaultMode
			row.FaultRemaining = dto.FaultRemaining
			row.UpdatedAt = parseTime(originalUpdated)
			if err := tx.Save(row).Error; err != nil {
				return err
			}
			failure := lastErr.Error()
			resp := &model.DeviceCommandResponse{
				RequestID: req.RequestID, DeviceID: req.DeviceID, Accepted: false,
				Status: "FAILED", RetryCount: retries, Source: source, Error: failure,
				StateVersion: &originalVersion, State: cloneMap(originalState), UpdatedAt: originalUpdated,
				ManualOverrides: append([]model.ManualOverride(nil), originalOverrides...),
			}
			cmd := &model.DeviceCommandRecord{
				RequestID: req.RequestID, DeviceID: req.DeviceID, CapabilityKey: req.CapabilityKey,
				Value: model.NewJSON(req.Value), Source: source, Status: "FAILED", RetryCount: retries,
				Error: failure, Response: model.NewJSON(resp), UpdatedAt: nowTime,
			}
			if foundExisting {
				cmd.CreatedAt = existing.CreatedAt
				if err := tx.Save(cmd).Error; err != nil {
					return err
				}
			} else if err := tx.Create(cmd).Error; err != nil {
				return err
			}
			result.Device, result.Response = dto, resp
			if fm, ok := lastErr.(interface{ FaultMode() string }); ok {
				result.FailureMode = fm.FaultMode()
			} else if strings.Contains(strings.ToLower(lastErr.Error()), "离线") {
				result.FailureMode = "offline"
			} else {
				result.FailureMode = "driver"
			}
			return nil
		}

		var maxVersion int64
		if err := tx.Model(&model.DeviceRecord{}).Select("COALESCE(MAX(state_version), 0)").Scan(&maxVersion).Error; err != nil {
			return err
		}
		dto.StateVersion = maxVersion + 1
		dto.UpdatedAt = nowTime.Format(time.RFC3339Nano)
		row.State = model.NewJSON(dto.State)
		row.StateVersion = dto.StateVersion
		row.Online = dto.Online
		row.FaultMode = dto.FaultMode
		row.FaultRemaining = dto.FaultRemaining
		row.ManualOverrides = model.NewJSON(dto.ManualOverrides)
		row.UpdatedAt = nowTime
		if err := tx.Save(row).Error; err != nil {
			return err
		}
		resp := &model.DeviceCommandResponse{
			RequestID: req.RequestID, DeviceID: req.DeviceID, Accepted: true, Status: "SUCCEEDED",
			RetryCount: retries, Source: source, StateVersion: &dto.StateVersion,
			State: dto.State, UpdatedAt: dto.UpdatedAt, ManualOverrides: dto.ManualOverrides,
		}
		cmd := &model.DeviceCommandRecord{
			RequestID: req.RequestID, DeviceID: req.DeviceID, CapabilityKey: req.CapabilityKey,
			Value: model.NewJSON(req.Value), Source: source, Status: "SUCCEEDED", RetryCount: retries,
			Response: model.NewJSON(resp), UpdatedAt: nowTime,
		}
		if foundExisting {
			cmd.CreatedAt = existing.CreatedAt
			if err := tx.Save(cmd).Error; err != nil {
				return err
			}
		} else if err := tx.Create(cmd).Error; err != nil {
			return err
		}
		for key, val := range patch {
			n, ok := numeric(val)
			if !ok {
				if b, isBool := val.(bool); isBool {
					ok = true
					if b {
						n = 1
					}
				}
			}
			if ok {
				_, unitName := historyMetric(dto, key)
				h := &model.DeviceHistoryRecord{DeviceID: dto.DeviceID, MetricKey: key, Value: n, Unit: unitName, RecordedAt: nowTime}
				if err := q.DeviceHistoryRecord.WithContext(ctx).Create(h); err != nil {
					return err
				}
			}
		}
		_ = originalOnline
		result.Device, result.Response = dto, resp
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (s *Store) History(ctx context.Context, deviceID, rangeKey string) (*model.DeviceHistoryResponse, error) {
	dto, err := s.GetDevice(ctx, deviceID)
	if err != nil {
		return nil, err
	}
	metric, unit := primaryMetric(dto)
	label := map[string]string{
		"ambientTemp": "过去 24 小时温度趋势", "openness": "过去 24 小时开合趋势",
		"brightness": "过去 24 小时亮度趋势", "powerWatts": "过去 24 小时功率趋势",
	}[metric]
	if label == "" {
		label = "过去 24 小时状态趋势"
	}
	since := time.Now().UTC().Add(-24 * time.Hour)
	switch rangeKey {
	case "1h":
		since = time.Now().UTC().Add(-time.Hour)
	case "7d":
		since = time.Now().UTC().Add(-7 * 24 * time.Hour)
	}
	rows, err := s.q.DeviceHistoryRecord.WithContext(ctx).
		Where(s.q.DeviceHistoryRecord.DeviceID.Eq(deviceID), s.q.DeviceHistoryRecord.MetricKey.Eq(metric), s.q.DeviceHistoryRecord.RecordedAt.Gte(since)).
		Order(s.q.DeviceHistoryRecord.RecordedAt).Find()
	if err != nil {
		return nil, err
	}
	out := &model.DeviceHistoryResponse{DeviceID: deviceID, MetricKey: metric, MetricLabel: label, Unit: unit, Points: make([]model.HistoryPoint, 0, len(rows))}
	for _, r := range rows {
		out.Points = append(out.Points, model.HistoryPoint{Timestamp: r.RecordedAt.UTC().Format(time.RFC3339Nano), Value: r.Value, MetricKey: r.MetricKey, Unit: r.Unit})
	}
	return out, nil
}

func deviceDTO(row *model.DeviceRecord) (*model.DeviceDTO, error) {
	faultMode := row.FaultMode
	if faultMode == "" {
		faultMode = "none"
	}
	d := &model.DeviceDTO{
		DeviceID: row.DeviceID, Name: row.Name, DeviceType: row.DeviceType, RoomID: row.RoomID,
		Online: row.Online, StateVersion: row.StateVersion, UpdatedAt: row.UpdatedAt.UTC().Format(time.RFC3339Nano),
		State: map[string]any{}, Capabilities: []model.Capability{}, ManualOverrides: []model.ManualOverride{},
		FaultMode: faultMode, FaultRemaining: row.FaultRemaining,
	}
	if len(row.State.JSON) > 0 {
		if err := json.Unmarshal(row.State.JSON, &d.State); err != nil {
			return nil, err
		}
	}
	if len(row.Capabilities.JSON) > 0 {
		if err := json.Unmarshal(row.Capabilities.JSON, &d.Capabilities); err != nil {
			return nil, err
		}
	}
	if len(row.ManualOverrides.JSON) > 0 {
		if err := json.Unmarshal(row.ManualOverrides.JSON, &d.ManualOverrides); err != nil {
			return nil, err
		}
	}
	nowTime := time.Now().UTC()
	activeOverrides := make([]model.ManualOverride, 0, len(d.ManualOverrides))
	for _, override := range d.ManualOverrides {
		if override.Active {
			until, err := time.Parse(time.RFC3339Nano, override.ExpiresAt)
			if err != nil {
				until, err = time.Parse(time.RFC3339, override.ExpiresAt)
			}
			if err == nil && !nowTime.Before(until) {
				continue
			}
		}
		activeOverrides = append(activeOverrides, override)
	}
	d.ManualOverrides = activeOverrides
	return d, nil
}

func sameValue(raw model.JSON, want any) bool {
	var got any
	if len(raw.JSON) == 0 || json.Unmarshal(raw.JSON, &got) != nil {
		return false
	}
	a, _ := json.Marshal(got)
	b, _ := json.Marshal(want)
	return string(a) == string(b)
}

func numeric(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, !math.IsNaN(n)
	case float32:
		return float64(n), true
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
	case uint64:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	default:
		return 0, false
	}
}

func primaryMetric(d *model.DeviceDTO) (string, string) {
	for _, key := range []string{"ambientTemp", "openness", "brightness", "powerWatts", "targetTemp", "targetHumidity", "battery", "power", "locked"} {
		if _, ok := d.State[key]; ok {
			for _, c := range d.Capabilities {
				if c.Key == key && c.Unit != nil {
					return key, *c.Unit
				}
			}
			if key == "ambientTemp" || key == "targetTemp" {
				return key, "°C"
			}
			if key == "power" || key == "locked" {
				return key, ""
			}
			return key, "%"
		}
	}
	return "value", ""
}

func historyMetric(d *model.DeviceDTO, key string) (string, string) {
	for _, c := range d.Capabilities {
		if c.Key == key && c.Unit != nil {
			return key, *c.Unit
		}
	}
	return key, ""
}

func cloneMap(in map[string]any) map[string]any {
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func parseTime(v string) time.Time {
	if v == "" {
		return time.Time{}
	}
	t, _ := time.Parse(time.RFC3339Nano, v)
	return t
}

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }
