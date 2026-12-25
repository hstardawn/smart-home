package data

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/data/query"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/gorm"
)

func (s *Store) ListScenes(ctx context.Context) ([]model.SceneDTO, error) {
	rows, err := s.q.SceneRecord.WithContext(ctx).Order(s.q.SceneRecord.ID).Find()
	if err != nil {
		return nil, err
	}
	out := make([]model.SceneDTO, 0, len(rows))
	for _, row := range rows {
		dto, err := sceneDTO(row)
		if err != nil {
			return nil, err
		}
		out = append(out, *dto)
	}
	return out, nil
}

func (s *Store) GetScene(ctx context.Context, id string) (*model.SceneDTO, error) {
	row, err := s.q.SceneRecord.WithContext(ctx).Where(s.q.SceneRecord.ID.Eq(id)).First()
	if err != nil {
		return nil, err
	}
	return sceneDTO(row)
}

func (s *Store) CreateScene(ctx context.Context, dto model.SceneDTO) (*model.SceneDTO, error) {
	row := sceneRecord(dto)
	if err := s.q.SceneRecord.WithContext(ctx).Create(row); err != nil {
		return nil, err
	}
	dto.ID, dto.SceneID = row.ID, row.ID
	return &dto, nil
}

func (s *Store) UpdateScene(ctx context.Context, id string, dto model.SceneDTO) (*model.SceneDTO, error) {
	var result model.SceneDTO
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := query.Use(tx)
		row, err := q.SceneRecord.WithContext(ctx).Where(q.SceneRecord.ID.Eq(id)).First()
		if err != nil {
			return err
		}
		row.Name = dto.Name
		row.Description = dto.Description
		row.Actions = model.NewJSON(dto.Actions)
		row.Condition = model.NewJSON(dto.Condition)
		row.UpdatedAt = time.Now().UTC()
		if err := tx.Save(row).Error; err != nil {
			return err
		}
		parsed, err := sceneDTO(row)
		if err != nil {
			return err
		}
		result = *parsed
		return nil
	})
	return &result, err
}

func (s *Store) DeleteScene(ctx context.Context, id string) error {
	info, err := s.q.SceneRecord.WithContext(ctx).Where(s.q.SceneRecord.ID.Eq(id)).Delete()
	if err != nil {
		return err
	}
	if info.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (s *Store) CreateSceneExecution(ctx context.Context, sceneID string, userID uint, actions []model.SceneAction, explanation string) (*model.SceneExecutionDTO, error) {
	nowTime := time.Now().UTC()
	exec := &model.SceneExecutionRecord{
		SceneID: sceneID, UserID: userID, Status: "RUNNING", Explanation: explanation,
		TotalActions: len(actions), StartedAt: nowTime,
	}
	actionRows := make([]model.SceneActionExecutionRecord, 0, len(actions))
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(exec).Error; err != nil {
			return err
		}
		for i, action := range actions {
			delay := action.DelayMs
			if delay < 0 {
				delay = 0
			}
			actionRows = append(actionRows, model.SceneActionExecutionRecord{
				ExecutionID: exec.ID, ActionIndex: i, DeviceID: action.DeviceID,
				Patch: model.NewJSON(action.Patch), DelayMs: delay, Status: "PENDING",
				DueAt: nowTime.Add(time.Duration(delay) * time.Millisecond),
			})
		}
		if len(actionRows) > 0 {
			if err := tx.Create(&actionRows).Error; err != nil {
				return err
			}
		}
		if len(actions) == 0 {
			finished := nowTime
			exec.Status = "SUCCEEDED"
			exec.Explanation = "场景不包含任何动作，已空执行完成。"
			exec.FinishedAt = &finished
			return tx.Save(exec).Error
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.GetSceneExecution(ctx, exec.ID)
}

func (s *Store) GetSceneExecution(ctx context.Context, id uint) (*model.SceneExecutionDTO, error) {
	row, err := s.q.SceneExecutionRecord.WithContext(ctx).Where(s.q.SceneExecutionRecord.ID.Eq(id)).First()
	if err != nil {
		return nil, err
	}
	actions, err := s.q.SceneActionExecutionRecord.WithContext(ctx).
		Where(s.q.SceneActionExecutionRecord.ExecutionID.Eq(id)).
		Order(s.q.SceneActionExecutionRecord.ActionIndex).Find()
	if err != nil {
		return nil, err
	}
	dto := &model.SceneExecutionDTO{
		ID: row.ID, ExecutionID: row.ID, SceneID: row.SceneID, Status: row.Status,
		Explanation: row.Explanation, TotalActions: row.TotalActions,
		Completed: row.CompletedActions, Failed: row.FailedActions,
		StartedAt: row.StartedAt.UTC().Format(time.RFC3339Nano),
		Actions:   make([]model.SceneActionExecutionDTO, 0, len(actions)),
	}
	if row.FinishedAt != nil {
		dto.FinishedAt = row.FinishedAt.UTC().Format(time.RFC3339Nano)
	}
	for _, a := range actions {
		if a.Status == "PENDING" || a.Status == "RUNNING" {
			if dto.CurrentAction == "" {
				dto.CurrentActionIndex = a.ActionIndex
				dto.CurrentAction = a.DeviceID
			}
		}
		if a.Status == "FAILED" && a.Error != "" {
			dto.Failures = append(dto.Failures, a.DeviceID+": "+a.Error)
		}
		dto.Actions = append(dto.Actions, sceneActionExecutionDTO(*a))
	}
	if dto.TotalActions > 0 {
		dto.Progress = (dto.Completed + dto.Failed) * 100 / dto.TotalActions
	}
	return dto, nil
}

func (s *Store) ListDueSceneActions(ctx context.Context, due time.Time) ([]model.SceneActionExecutionRecord, error) {
	rows, err := s.q.SceneActionExecutionRecord.WithContext(ctx).
		Where(s.q.SceneActionExecutionRecord.Status.Eq("PENDING"), s.q.SceneActionExecutionRecord.DueAt.Lte(due)).
		Order(s.q.SceneActionExecutionRecord.ExecutionID, s.q.SceneActionExecutionRecord.ActionIndex).Find()
	if err != nil {
		return nil, err
	}
	out := make([]model.SceneActionExecutionRecord, 0, len(rows))
	for _, row := range rows {
		out = append(out, *row)
	}
	return out, nil
}

func (s *Store) ClaimSceneAction(ctx context.Context, id uint, nowTime time.Time) (bool, error) {
	info := s.db.WithContext(ctx).Model(&model.SceneActionExecutionRecord{}).
		Where("id = ? AND status = ?", id, "PENDING").
		Updates(map[string]any{"status": "RUNNING", "started_at": nowTime, "attempts": gorm.Expr("attempts + 1")})
	return info.RowsAffected == 1, info.Error
}

func (s *Store) FinishSceneAction(ctx context.Context, id uint, status, errMessage string, nowTime time.Time) error {
	updates := map[string]any{"status": status, "finished_at": nowTime, "error": errMessage}
	return s.db.WithContext(ctx).Model(&model.SceneActionExecutionRecord{}).Where("id = ?", id).Updates(updates).Error
}

func (s *Store) RecalculateSceneExecution(ctx context.Context, executionID uint) (*model.SceneExecutionDTO, error) {
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		q := query.Use(tx)
		row, err := q.SceneExecutionRecord.WithContext(ctx).Where(q.SceneExecutionRecord.ID.Eq(executionID)).First()
		if err != nil {
			return err
		}
		actions, err := q.SceneActionExecutionRecord.WithContext(ctx).
			Where(q.SceneActionExecutionRecord.ExecutionID.Eq(executionID)).Find()
		if err != nil {
			return err
		}
		completed, failed, running, pending := 0, 0, 0, 0
		var firstFailure string
		for _, a := range actions {
			switch a.Status {
			case "SUCCEEDED":
				completed++
			case "FAILED":
				failed++
				if firstFailure == "" {
					firstFailure = fmt.Sprintf("%s：%s", a.DeviceID, a.Error)
				}
			case "RUNNING":
				running++
			default:
				pending++
			}
		}
		row.CompletedActions, row.FailedActions = completed, failed
		if pending > 0 || running > 0 {
			row.Status = "RUNNING"
			row.Explanation = fmt.Sprintf("场景执行中：已完成 %d 个，失败 %d 个，剩余 %d 个动作。", completed, failed, pending+running)
			row.FinishedAt = nil
		} else {
			nowTime := time.Now().UTC()
			row.FinishedAt = &nowTime
			switch {
			case failed == 0:
				row.Status = "SUCCEEDED"
				row.Explanation = fmt.Sprintf("场景执行完成：%d 个动作全部成功。", completed)
			case completed == 0:
				row.Status = "FAILED"
				row.Explanation = fmt.Sprintf("场景执行失败：%d 个动作均未成功，首个错误为 %s。", failed, firstFailure)
			default:
				row.Status = "PARTIAL"
				row.Explanation = fmt.Sprintf("场景部分完成：%d 个动作成功，%d 个失败，已成功的动作不会回滚。首个错误为 %s。", completed, failed, firstFailure)
			}
		}
		return tx.Save(row).Error
	})
	if err != nil {
		return nil, err
	}
	return s.GetSceneExecution(ctx, executionID)
}

func sceneDTO(row *model.SceneRecord) (*model.SceneDTO, error) {
	dto := &model.SceneDTO{
		ID: row.ID, SceneID: row.ID, Name: row.Name, Description: row.Description,
		Actions: []model.SceneAction{}, Condition: map[string]any{},
	}
	if !row.UpdatedAt.IsZero() {
		dto.UpdatedAt = row.UpdatedAt.UTC().Format(time.RFC3339Nano)
	}
	if len(row.Actions.JSON) > 0 {
		if err := json.Unmarshal(row.Actions.JSON, &dto.Actions); err != nil {
			return nil, err
		}
	}
	if len(row.Condition.JSON) > 0 {
		_ = json.Unmarshal(row.Condition.JSON, &dto.Condition)
	}
	if dto.Condition == nil {
		dto.Condition = map[string]any{}
	}
	return dto, nil
}

func sceneRecord(dto model.SceneDTO) *model.SceneRecord {
	row := &model.SceneRecord{
		ID: dto.ID, Name: dto.Name, Description: dto.Description,
		Actions: model.NewJSON(dto.Actions), UpdatedAt: time.Now().UTC(),
	}
	if len(dto.Condition) > 0 {
		row.Condition = model.NewJSON(dto.Condition)
	}
	return row
}

func sceneActionExecutionDTO(row model.SceneActionExecutionRecord) model.SceneActionExecutionDTO {
	dto := model.SceneActionExecutionDTO{
		ID: row.ID, ActionIndex: row.ActionIndex, DeviceID: row.DeviceID,
		Patch: map[string]any{}, DelayMs: row.DelayMs, Status: row.Status,
		Attempts: row.Attempts, Error: row.Error, DueAt: row.DueAt.UTC().Format(time.RFC3339Nano),
	}
	if len(row.Patch.JSON) > 0 {
		_ = json.Unmarshal(row.Patch.JSON, &dto.Patch)
	}
	if row.StartedAt != nil {
		dto.StartedAt = row.StartedAt.UTC().Format(time.RFC3339Nano)
	}
	if row.FinishedAt != nil {
		dto.FinishedAt = row.FinishedAt.UTC().Format(time.RFC3339Nano)
	}
	return dto
}
