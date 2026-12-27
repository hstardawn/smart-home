package data

import (
	"context"
	"errors"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var (
	ErrAgentPreviewNotFound  = errors.New("agent preview not found")
	ErrAgentPreviewForbidden = errors.New("agent preview belongs to another user")
	ErrAgentPreviewExpired   = errors.New("agent preview expired")
	ErrAgentPreviewUsed      = errors.New("agent preview already used")
)

func (s *Store) CreateAgentPreview(ctx context.Context, row *model.AgentPreviewRecord) error {
	if row.CreatedAt.IsZero() {
		row.CreatedAt = time.Now().UTC()
	}
	return s.db.WithContext(ctx).Create(row).Error
}

func (s *Store) ConsumeAgentPreview(ctx context.Context, token string, userID uint, nowTime time.Time) (*model.AgentPreviewRecord, error) {
	var out *model.AgentPreviewRecord
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row := &model.AgentPreviewRecord{}
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("token = ?", token).First(row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrAgentPreviewNotFound
		}
		if err != nil {
			return err
		}
		if row.UserID != userID {
			return ErrAgentPreviewForbidden
		}
		if row.ConsumedAt != nil {
			return ErrAgentPreviewUsed
		}
		if !nowTime.Before(row.ExpiresAt) {
			return ErrAgentPreviewExpired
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
