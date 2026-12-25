package data

import (
	"context"
	"encoding/json"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/data/query"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/gorm"
)

func (s *Store) FindUserByUsername(ctx context.Context, username string) (*model.UserRecord, error) {
	return s.q.UserRecord.WithContext(ctx).Where(s.q.UserRecord.Username.Eq(username)).First()
}

func (s *Store) FindUserByID(ctx context.Context, id uint) (*model.UserRecord, error) {
	return s.q.UserRecord.WithContext(ctx).Where(s.q.UserRecord.ID.Eq(id)).First()
}

func (s *Store) CreateUser(ctx context.Context, user *model.UserRecord) error {
	return s.q.UserRecord.WithContext(ctx).Create(user)
}

func (s *Store) ListDeviceTypes(ctx context.Context) ([]model.DeviceTypeDTO, error) {
	rows, err := s.q.DeviceTypeRecord.WithContext(ctx).Order(s.q.DeviceTypeRecord.Code).Find()
	if err != nil {
		return nil, err
	}
	out := make([]model.DeviceTypeDTO, 0, len(rows))
	for _, row := range rows {
		out = append(out, deviceTypeDTO(row))
	}
	return out, nil
}

func (s *Store) GetDeviceType(ctx context.Context, code string) (*model.DeviceTypeDTO, error) {
	row, err := s.q.DeviceTypeRecord.WithContext(ctx).Where(s.q.DeviceTypeRecord.Code.Eq(code)).First()
	if err != nil {
		return nil, err
	}
	dto := deviceTypeDTO(row)
	return &dto, nil
}

func (s *Store) CreateDeviceType(ctx context.Context, dto model.DeviceTypeDTO) (*model.DeviceTypeDTO, error) {
	row := deviceTypeRecord(dto)
	row.ID = 0
	if err := s.q.DeviceTypeRecord.WithContext(ctx).Create(row); err != nil {
		return nil, err
	}
	dto = deviceTypeDTO(row)
	return &dto, nil
}

func (s *Store) UpdateDeviceType(ctx context.Context, code string, dto model.DeviceTypeDTO) (*model.DeviceTypeDTO, error) {
	var result model.DeviceTypeDTO
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := query.Use(tx)
		row, err := q.DeviceTypeRecord.WithContext(ctx).Where(q.DeviceTypeRecord.Code.Eq(code)).First()
		if err != nil {
			return err
		}
		row.Code = dto.Code
		row.Name = dto.Name
		row.Category = dto.Category
		row.Icon = dto.Icon
		row.ModelKey = dto.ModelKey
		row.DefaultWidth = dto.DefaultWidth
		row.DefaultHeight = dto.DefaultHeight
		row.DefaultDepth = dto.DefaultDepth
		row.Capabilities = model.NewJSON(dto.Capabilities)
		row.UpdatedAt = time.Now().UTC()
		if err := tx.Save(row).Error; err != nil {
			return err
		}
		result = deviceTypeDTO(row)
		return nil
	})
	return &result, err
}

func (s *Store) DeleteDeviceType(ctx context.Context, code string) error {
	info, err := s.q.DeviceTypeRecord.WithContext(ctx).Where(s.q.DeviceTypeRecord.Code.Eq(code)).Delete()
	if err != nil {
		return err
	}
	if info.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func deviceTypeDTO(row *model.DeviceTypeRecord) model.DeviceTypeDTO {
	dto := model.DeviceTypeDTO{
		ID: row.ID, Code: row.Code, Name: row.Name, Category: row.Category, Icon: row.Icon,
		ModelKey: row.ModelKey, DefaultWidth: row.DefaultWidth, DefaultHeight: row.DefaultHeight,
		DefaultDepth:      row.DefaultDepth,
		DefaultDimensions: []float64{row.DefaultWidth, row.DefaultHeight, row.DefaultDepth},
		Capabilities:      []model.Capability{},
	}
	if len(row.Capabilities.JSON) > 0 {
		_ = json.Unmarshal(row.Capabilities.JSON, &dto.Capabilities)
	}
	return dto
}

func deviceTypeRecord(dto model.DeviceTypeDTO) *model.DeviceTypeRecord {
	return &model.DeviceTypeRecord{
		ID: dto.ID, Code: dto.Code, Name: dto.Name, Category: dto.Category, Icon: dto.Icon,
		ModelKey: dto.ModelKey, DefaultWidth: dto.DefaultWidth, DefaultHeight: dto.DefaultHeight,
		DefaultDepth: dto.DefaultDepth, Capabilities: model.NewJSON(dto.Capabilities),
	}
}
