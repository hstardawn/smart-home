package data

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/data/query"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *Store) GetFloorplan(ctx context.Context) (*model.FloorplanDTO, error) {
	row, err := s.q.FloorplanRecord.WithContext(ctx).Where(s.q.FloorplanRecord.ID.Eq(1)).First()
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return emptyFloorplan(), nil
	}
	if err != nil {
		return nil, err
	}
	dto, err := floorplanFromRecord(row)
	if err != nil {
		return nil, err
	}
	return dto, nil
}

var ErrFloorplanConflict = errors.New("floorplan version conflict")

func (s *Store) SaveFloorplan(ctx context.Context, dto model.FloorplanDTO) (*model.FloorplanDTO, error) {
	s.floorplanMu.Lock()
	defer s.floorplanMu.Unlock()

	var saved *model.FloorplanDTO
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := query.Use(tx)
		current, err := q.FloorplanRecord.WithContext(ctx).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Where(q.FloorplanRecord.ID.Eq(1)).First()
		currentVersion := 0
		if err == nil {
			currentVersion = current.FloorplanVersion
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if dto.FloorplanVersion != currentVersion {
			return ErrFloorplanConflict
		}
		if dto.SchemaVersion <= 0 {
			dto.SchemaVersion = 1
		}
		if dto.Unit == "" {
			dto.Unit = "m"
		}
		dto.FloorplanVersion = currentVersion + 1
		nowTime := time.Now().UTC()
		dto.UpdatedAt = nowTime.Format(time.RFC3339Nano)
		row := &model.FloorplanRecord{
			ID: 1, SchemaVersion: dto.SchemaVersion, FloorplanVersion: dto.FloorplanVersion,
			Unit: dto.Unit, LayoutData: model.NewJSON(dto), UpdatedAt: nowTime,
		}
		if err := tx.Save(row).Error; err != nil {
			return err
		}
		saved = &dto
		return nil
	})
	return saved, err
}

// MutateFloorplan is the single write path for rooms and furniture. It reads
// the JSONB document, applies the callback and writes it back in one transaction.
func (s *Store) MutateFloorplan(ctx context.Context, mutate func(*model.FloorplanDTO) error, createDevices ...model.DeviceDTO) (*model.FloorplanDTO, error) {
	s.floorplanMu.Lock()
	defer s.floorplanMu.Unlock()

	var saved *model.FloorplanDTO
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row := &model.FloorplanRecord{}
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", 1).First(row).Error
		var dto *model.FloorplanDTO
		if errors.Is(err, gorm.ErrRecordNotFound) {
			dto = emptyFloorplan()
		} else if err != nil {
			return err
		} else {
			dto, err = floorplanFromRecord(row)
			if err != nil {
				return err
			}
		}
		if err := mutate(dto); err != nil {
			return err
		}
		if dto.SchemaVersion <= 0 {
			dto.SchemaVersion = 1
		}
		if dto.Unit == "" {
			dto.Unit = "m"
		}
		nextVersion := 1
		if row.ID != 0 {
			nextVersion = row.FloorplanVersion + 1
		}
		nowTime := time.Now().UTC()
		dto.FloorplanVersion = nextVersion
		dto.UpdatedAt = nowTime.Format(time.RFC3339Nano)
		next := &model.FloorplanRecord{
			ID: 1, SchemaVersion: dto.SchemaVersion, FloorplanVersion: nextVersion,
			Unit: dto.Unit, LayoutData: model.NewJSON(dto), UpdatedAt: nowTime,
		}
		if err := tx.Save(next).Error; err != nil {
			return err
		}
		for _, device := range createDevices {
			var count int64
			if err := tx.Model(&model.DeviceRecord{}).Where("device_id = ?", device.DeviceID).Count(&count).Error; err != nil {
				return err
			}
			if count == 0 {
				if err := upsertDeviceTx(tx, device); err != nil {
					return err
				}
			}
		}
		saved = dto
		return nil
	})
	return saved, err
}

func floorplanFromRecord(row *model.FloorplanRecord) (*model.FloorplanDTO, error) {
	dto := emptyFloorplan()
	if len(row.LayoutData.JSON) > 0 {
		if err := json.Unmarshal(row.LayoutData.JSON, dto); err != nil {
			return nil, err
		}
	}
	if dto.Rooms == nil {
		dto.Rooms = []json.RawMessage{}
	}
	if dto.Walls == nil {
		dto.Walls = []json.RawMessage{}
	}
	if dto.Furniture == nil {
		dto.Furniture = []json.RawMessage{}
	}
	dto.SchemaVersion = row.SchemaVersion
	dto.FloorplanVersion = row.FloorplanVersion
	dto.Unit = row.Unit
	dto.UpdatedAt = row.UpdatedAt.UTC().Format(time.RFC3339Nano)
	return dto, nil
}

func emptyFloorplan() *model.FloorplanDTO {
	return &model.FloorplanDTO{
		SchemaVersion: 1, FloorplanVersion: 0, Unit: "m",
		Rooms: []json.RawMessage{}, Walls: []json.RawMessage{}, Furniture: []json.RawMessage{},
	}
}
