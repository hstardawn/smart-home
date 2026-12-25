package data

import (
	"context"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

func (s *Store) RecentOperationLogs(ctx context.Context, limit int) ([]model.OperationLogRecord, error) {
	if limit <= 0 {
		return []model.OperationLogRecord{}, nil
	}
	rows, err := s.q.OperationLogRecord.WithContext(ctx).
		Order(s.q.OperationLogRecord.CreatedAt.Desc(), s.q.OperationLogRecord.ID.Desc()).
		Limit(limit).Find()
	if err != nil {
		return nil, err
	}
	out := make([]model.OperationLogRecord, 0, len(rows))
	for _, row := range rows {
		out = append(out, *row)
	}
	return out, nil
}

func (s *Store) RecentSceneExecutions(ctx context.Context, limit int) ([]model.SceneExecutionRecord, error) {
	if limit <= 0 {
		return []model.SceneExecutionRecord{}, nil
	}
	rows, err := s.q.SceneExecutionRecord.WithContext(ctx).
		Order(s.q.SceneExecutionRecord.StartedAt.Desc(), s.q.SceneExecutionRecord.ID.Desc()).
		Limit(limit).Find()
	if err != nil {
		return nil, err
	}
	out := make([]model.SceneExecutionRecord, 0, len(rows))
	for _, row := range rows {
		out = append(out, *row)
	}
	return out, nil
}

func (s *Store) SceneExecutionDevices(ctx context.Context, executionIDs []uint) (map[uint][]string, error) {
	out := make(map[uint][]string, len(executionIDs))
	if len(executionIDs) == 0 {
		return out, nil
	}
	rows, err := s.q.SceneActionExecutionRecord.WithContext(ctx).
		Where(s.q.SceneActionExecutionRecord.ExecutionID.In(executionIDs...)).
		Order(s.q.SceneActionExecutionRecord.ExecutionID, s.q.SceneActionExecutionRecord.ActionIndex).Find()
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		seen := false
		for _, existing := range out[row.ExecutionID] {
			if existing == row.DeviceID {
				seen = true
				break
			}
		}
		if !seen {
			out[row.ExecutionID] = append(out[row.ExecutionID], row.DeviceID)
		}
	}
	return out, nil
}
