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

var (
	ErrConfirmationNotFound  = errors.New("confirmation token not found")
	ErrConfirmationExpired   = errors.New("confirmation token expired")
	ErrConfirmationUsed      = errors.New("confirmation token already used")
	ErrConfirmationForbidden = errors.New("confirmation token belongs to another user")
)

func (s *Store) CreateOperationLog(ctx context.Context, log *model.OperationLogRecord) error {
	if log.CreatedAt.IsZero() {
		log.CreatedAt = time.Now().UTC()
	}
	return s.q.OperationLogRecord.WithContext(ctx).Create(log)
}

func (s *Store) ListOperationLogs(ctx context.Context, userID uint, since time.Time) ([]model.OperationLogRecord, error) {
	since = since.UTC()
	rows, err := s.q.OperationLogRecord.WithContext(ctx).
		Where(s.q.OperationLogRecord.UserID.Eq(userID), s.q.OperationLogRecord.CreatedAt.Gte(since)).
		Order(s.q.OperationLogRecord.CreatedAt).Find()
	if err != nil {
		return nil, err
	}
	out := make([]model.OperationLogRecord, 0, len(rows))
	for _, row := range rows {
		out = append(out, *row)
	}
	return out, nil
}

func (s *Store) GetNLSession(ctx context.Context, userID uint, id string) (*model.NLSessionDTO, error) {
	row, err := s.q.NLSessionRecord.WithContext(ctx).
		Where(s.q.NLSessionRecord.ID.Eq(id), s.q.NLSessionRecord.UserID.Eq(userID)).First()
	if err != nil {
		return nil, err
	}
	dto := &model.NLSessionDTO{
		ID: row.ID, UserID: row.UserID, RoomID: row.RoomID, DeviceID: row.DeviceID,
		LastAction: row.LastAction, ExpiresAt: row.ExpiresAt,
	}
	if len(row.LastParameter.JSON) > 0 {
		_ = json.Unmarshal(row.LastParameter.JSON, &dto.LastParameter)
	}
	return dto, nil
}

func (s *Store) SaveNLSession(ctx context.Context, dto model.NLSessionDTO) error {
	nowTime := time.Now().UTC()
	row := &model.NLSessionRecord{
		ID: dto.ID, UserID: dto.UserID, RoomID: dto.RoomID, DeviceID: dto.DeviceID,
		LastAction: dto.LastAction, LastParameter: model.NewJSON(dto.LastParameter),
		ExpiresAt: dto.ExpiresAt, UpdatedAt: nowTime,
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var existing model.NLSessionRecord
		err := tx.Where("id = ? AND user_id = ?", dto.ID, dto.UserID).First(&existing).Error
		if err == nil {
			row.CreatedAt = existing.CreatedAt
			return tx.Save(row).Error
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		return tx.Create(row).Error
	})
}

func (s *Store) CreateConfirmation(ctx context.Context, row *model.ConfirmationRecord) error {
	if row.CreatedAt.IsZero() {
		row.CreatedAt = time.Now().UTC()
	}
	return s.q.ConfirmationRecord.WithContext(ctx).Create(row)
}

func (s *Store) ConsumeConfirmation(ctx context.Context, token string, userID uint, nowTime time.Time) (*model.ConfirmationRecord, error) {
	var out *model.ConfirmationRecord
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row := &model.ConfirmationRecord{}
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("token = ?", token).First(row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrConfirmationNotFound
		}
		if err != nil {
			return err
		}
		if row.UserID != userID {
			return ErrConfirmationForbidden
		}
		if row.ConsumedAt != nil {
			return ErrConfirmationUsed
		}
		if !nowTime.Before(row.ExpiresAt) {
			return ErrConfirmationExpired
		}
		row.ConsumedAt = &nowTime
		if err := tx.Save(row).Error; err != nil {
			return err
		}
		out = row
		return nil
	})
	return out, err
}

func (s *Store) ListHabitSuggestions(ctx context.Context, userID uint) ([]model.HabitSuggestionRecord, error) {
	rows, err := s.q.HabitSuggestionRecord.WithContext(ctx).
		Where(s.q.HabitSuggestionRecord.UserID.Eq(userID)).
		Order(s.q.HabitSuggestionRecord.CreatedAt).Find()
	if err != nil {
		return nil, err
	}
	out := make([]model.HabitSuggestionRecord, 0, len(rows))
	for _, row := range rows {
		out = append(out, *row)
	}
	return out, nil
}

func (s *Store) FindHabitSuggestion(ctx context.Context, userID uint, patternKey string) (*model.HabitSuggestionRecord, error) {
	return s.q.HabitSuggestionRecord.WithContext(ctx).
		Where(s.q.HabitSuggestionRecord.UserID.Eq(userID), s.q.HabitSuggestionRecord.PatternKey.Eq(patternKey)).First()
}

func (s *Store) GetHabitSuggestion(ctx context.Context, id string, userID uint) (*model.HabitSuggestionRecord, error) {
	return s.q.HabitSuggestionRecord.WithContext(ctx).
		Where(s.q.HabitSuggestionRecord.ID.Eq(id), s.q.HabitSuggestionRecord.UserID.Eq(userID)).First()
}

func (s *Store) CreateHabitSuggestion(ctx context.Context, row *model.HabitSuggestionRecord) error {
	return s.q.HabitSuggestionRecord.WithContext(ctx).Create(row)
}

func (s *Store) SaveHabitSuggestion(ctx context.Context, row *model.HabitSuggestionRecord) error {
	return s.q.HabitSuggestionRecord.WithContext(ctx).Save(row)
}

func (s *Store) ListAutomationRules(ctx context.Context, userID *uint) ([]model.AutomationRuleDTO, error) {
	dao := s.q.AutomationRuleRecord.WithContext(ctx)
	if userID != nil {
		dao = dao.Where(s.q.AutomationRuleRecord.UserID.Eq(*userID))
	}
	rows, err := dao.Order(s.q.AutomationRuleRecord.ID).Find()
	if err != nil {
		return nil, err
	}
	out := make([]model.AutomationRuleDTO, 0, len(rows))
	for _, row := range rows {
		out = append(out, automationDTO(row))
	}
	return out, nil
}

func (s *Store) GetAutomationRule(ctx context.Context, id uint) (*model.AutomationRuleDTO, error) {
	row, err := s.q.AutomationRuleRecord.WithContext(ctx).Where(s.q.AutomationRuleRecord.ID.Eq(id)).First()
	if err != nil {
		return nil, err
	}
	dto := automationDTO(row)
	return &dto, nil
}

func (s *Store) FindAutomationBySuggestion(ctx context.Context, suggestionID string) (*model.AutomationRuleDTO, error) {
	row, err := s.q.AutomationRuleRecord.WithContext(ctx).
		Where(s.q.AutomationRuleRecord.SuggestionID.Eq(suggestionID)).First()
	if err != nil {
		return nil, err
	}
	dto := automationDTO(row)
	return &dto, nil
}

func (s *Store) CreateAutomationRule(ctx context.Context, dto model.AutomationRuleDTO) (*model.AutomationRuleDTO, error) {
	row := automationRecord(dto)
	row.ID = 0
	if err := s.q.AutomationRuleRecord.WithContext(ctx).Create(row); err != nil {
		return nil, err
	}
	result := automationDTO(row)
	return &result, nil
}

func (s *Store) UpdateAutomationRule(ctx context.Context, id uint, dto model.AutomationRuleDTO) (*model.AutomationRuleDTO, error) {
	var result model.AutomationRuleDTO
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := query.Use(tx)
		row, err := q.AutomationRuleRecord.WithContext(ctx).Where(q.AutomationRuleRecord.ID.Eq(id)).First()
		if err != nil {
			return err
		}
		row.UserID = dto.UserID
		row.Name = dto.Name
		row.Description = dto.Description
		row.Enabled = dto.Enabled
		row.DeviceID = dto.DeviceID
		row.CapabilityKey = dto.CapabilityKey
		row.Value = model.NewJSON(dto.Value)
		row.Actions = model.NewJSON(dto.Actions)
		row.TriggerTime = dto.TriggerTime
		row.Trigger = dto.Trigger
		row.DaysOfWeek = dto.DaysOfWeek
		row.Source = dto.Source
		row.SuggestionID = dto.SuggestionID
		row.LastFiredOn = dto.LastFiredOn
		row.UpdatedAt = time.Now().UTC()
		if err := tx.Save(row).Error; err != nil {
			return err
		}
		result = automationDTO(row)
		return nil
	})
	return &result, err
}

func (s *Store) DeleteAutomationRule(ctx context.Context, id uint) error {
	info, err := s.q.AutomationRuleRecord.WithContext(ctx).Where(s.q.AutomationRuleRecord.ID.Eq(id)).Delete()
	if err != nil {
		return err
	}
	if info.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func automationDTO(row *model.AutomationRuleRecord) model.AutomationRuleDTO {
	dto := model.AutomationRuleDTO{
		ID: row.ID, UserID: row.UserID, Name: row.Name, Description: row.Description,
		Enabled: row.Enabled, DeviceID: row.DeviceID, CapabilityKey: row.CapabilityKey,
		TriggerTime: row.TriggerTime, Trigger: row.Trigger, DaysOfWeek: row.DaysOfWeek,
		Source: row.Source, SuggestionID: row.SuggestionID, LastFiredOn: row.LastFiredOn,
		Actions:   []model.SceneAction{},
		CreatedAt: row.CreatedAt.UTC().Format(time.RFC3339Nano),
		UpdatedAt: row.UpdatedAt.UTC().Format(time.RFC3339Nano),
	}
	if len(row.Value.JSON) > 0 {
		_ = json.Unmarshal(row.Value.JSON, &dto.Value)
	}
	if len(row.Actions.JSON) > 0 {
		_ = json.Unmarshal(row.Actions.JSON, &dto.Actions)
	}
	if len(dto.Actions) == 0 && row.DeviceID != "" && row.CapabilityKey != "" {
		dto.Actions = []model.SceneAction{{
			DeviceID: row.DeviceID, CapabilityKey: row.CapabilityKey, Value: dto.Value,
			Patch: map[string]any{row.CapabilityKey: dto.Value},
		}}
	}
	if dto.Trigger == "" {
		dto.Trigger = dto.TriggerTime
	}
	return dto
}

func automationRecord(dto model.AutomationRuleDTO) *model.AutomationRuleRecord {
	actions := dto.Actions
	if len(actions) == 0 && dto.DeviceID != "" && dto.CapabilityKey != "" {
		actions = []model.SceneAction{{
			DeviceID: dto.DeviceID, CapabilityKey: dto.CapabilityKey, Value: dto.Value,
			Patch: map[string]any{dto.CapabilityKey: dto.Value},
		}}
	}
	row := &model.AutomationRuleRecord{
		ID: dto.ID, UserID: dto.UserID, Name: dto.Name, Description: dto.Description,
		Enabled: dto.Enabled, DeviceID: dto.DeviceID, CapabilityKey: dto.CapabilityKey,
		Value: model.NewJSON(dto.Value), TriggerTime: dto.TriggerTime, Trigger: dto.Trigger,
		DaysOfWeek: dto.DaysOfWeek, Source: dto.Source, SuggestionID: dto.SuggestionID,
		LastFiredOn: dto.LastFiredOn,
	}
	if len(actions) > 0 {
		row.Actions = model.NewJSON(actions)
	}
	return row
}
