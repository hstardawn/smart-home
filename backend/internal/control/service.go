package control

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/device"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/gorm"
)

var (
	ErrNotFound  = errors.New("not found")
	ErrInvalid   = errors.New("invalid request")
	ErrConflict  = errors.New("conflict")
	ErrForbidden = errors.New("forbidden")
	ErrTimeout   = errors.New("device timeout")
	ErrOffline   = errors.New("device offline")
)

type Store interface {
	Snapshot(context.Context) (*model.DeviceSnapshot, error)
	GetDevice(context.Context, string) (*model.DeviceDTO, error)
	UpsertDevice(context.Context, model.DeviceDTO) error
	UpsertDevices(context.Context, ...model.DeviceDTO) error
	DeleteDevice(context.Context, string) error
	SetFault(context.Context, string, string, int) (*model.DeviceDTO, error)
	GetCommand(context.Context, string) (*model.DeviceCommandRecord, error)
	ExecuteCommand(context.Context, model.DeviceCommandRequest, func(*model.DeviceDTO) (map[string]any, error)) (*model.CommandExecutionResult, error)
	History(context.Context, string, string) (*model.DeviceHistoryResponse, error)

	GetFloorplan(context.Context) (*model.FloorplanDTO, error)
	SaveFloorplan(context.Context, model.FloorplanDTO) (*model.FloorplanDTO, error)
	MutateFloorplan(context.Context, func(*model.FloorplanDTO) error, ...model.DeviceDTO) (*model.FloorplanDTO, error)

	ListDeviceTypes(context.Context) ([]model.DeviceTypeDTO, error)
	GetDeviceType(context.Context, string) (*model.DeviceTypeDTO, error)
	CreateDeviceType(context.Context, model.DeviceTypeDTO) (*model.DeviceTypeDTO, error)
	UpdateDeviceType(context.Context, string, model.DeviceTypeDTO) (*model.DeviceTypeDTO, error)
	DeleteDeviceType(context.Context, string) error

	ListScenes(context.Context) ([]model.SceneDTO, error)
	GetScene(context.Context, string) (*model.SceneDTO, error)
	CreateScene(context.Context, model.SceneDTO) (*model.SceneDTO, error)
	UpdateScene(context.Context, string, model.SceneDTO) (*model.SceneDTO, error)
	DeleteScene(context.Context, string) error
	CreateSceneExecution(context.Context, string, uint, []model.SceneAction, string) (*model.SceneExecutionDTO, error)
	GetSceneExecution(context.Context, uint) (*model.SceneExecutionDTO, error)
	ListDueSceneActions(context.Context, time.Time) ([]model.SceneActionExecutionRecord, error)
	ClaimSceneAction(context.Context, uint, time.Time) (bool, error)
	FinishSceneAction(context.Context, uint, string, string, time.Time) error
	RecalculateSceneExecution(context.Context, uint) (*model.SceneExecutionDTO, error)

	LatestReadings(context.Context) ([]model.EnvironmentReadingDTO, error)
	GetLatestReading(context.Context, string) (*model.EnvironmentReadingDTO, error)
	AddEnvironmentReading(context.Context, model.EnvironmentReadingDTO) (*model.EnvironmentReadingDTO, error)
	GetConfig(context.Context) (*model.StrategyConfigDTO, error)
	SaveConfig(context.Context, model.StrategyConfigDTO) (*model.StrategyConfigDTO, error)

	CreateOperationLog(context.Context, *model.OperationLogRecord) error
	ListOperationLogs(context.Context, uint, time.Time) ([]model.OperationLogRecord, error)
	RecentOperationLogs(context.Context, int) ([]model.OperationLogRecord, error)
	RecentSceneExecutions(context.Context, int) ([]model.SceneExecutionRecord, error)
	SceneExecutionDevices(context.Context, []uint) (map[uint][]string, error)
	GetNLSession(context.Context, uint, string) (*model.NLSessionDTO, error)
	SaveNLSession(context.Context, model.NLSessionDTO) error
	CreateConfirmation(context.Context, *model.ConfirmationRecord) error
	ConsumeConfirmation(context.Context, string, uint, time.Time) (*model.ConfirmationRecord, error)
	CreateAgentPreview(context.Context, *model.AgentPreviewRecord) error
	ConsumeAgentPreview(context.Context, string, uint, time.Time) (*model.AgentPreviewRecord, error)

	ListHabitSuggestions(context.Context, uint) ([]model.HabitSuggestionRecord, error)
	FindHabitSuggestion(context.Context, uint, string) (*model.HabitSuggestionRecord, error)
	GetHabitSuggestion(context.Context, string, uint) (*model.HabitSuggestionRecord, error)
	CreateHabitSuggestion(context.Context, *model.HabitSuggestionRecord) error
	SaveHabitSuggestion(context.Context, *model.HabitSuggestionRecord) error

	ListAutomationRules(context.Context, *uint) ([]model.AutomationRuleDTO, error)
	GetAutomationRule(context.Context, uint) (*model.AutomationRuleDTO, error)
	FindAutomationBySuggestion(context.Context, string) (*model.AutomationRuleDTO, error)
	CreateAutomationRule(context.Context, model.AutomationRuleDTO) (*model.AutomationRuleDTO, error)
	UpdateAutomationRule(context.Context, uint, model.AutomationRuleDTO) (*model.AutomationRuleDTO, error)
	DeleteAutomationRule(context.Context, uint) error
}

type BroadcastFunc func(any)

type Service struct {
	store        Store
	sim          *device.Simulator
	broadcast    BroadcastFunc
	now          func() time.Time
	sequence     atomic.Uint64
	evalMu       sync.Mutex
	configMu     sync.Mutex
	butlerMu     sync.Mutex
	commandMu    sync.Mutex
	sceneMu      sync.Mutex
	automationMu sync.Mutex
	simMu        sync.Mutex
	simStepMu    sync.Mutex
	simEnabled   bool
	simInterval  time.Duration
	simUpdatedAt string
	simWorkerCtx context.Context
	simCancel    context.CancelFunc
	remoteNL     RemoteNLStrategy
	remoteAgent  RemoteAgentStrategy
}

func New(store Store, broadcast BroadcastFunc) *Service {
	return NewWithClock(store, broadcast, time.Now)
}

func NewWithClock(store Store, broadcast BroadcastFunc, now func() time.Time) *Service {
	if now == nil {
		now = time.Now
	}
	return &Service{
		store: store, sim: device.NewSimulator(), broadcast: broadcast, now: now,
		simEnabled: true, simInterval: defaultEnvironmentSimulationInterval,
	}
}

func (s *Service) StartWorkers(ctx context.Context, envInterval, sceneInterval time.Duration) {
	if envInterval <= 0 {
		envInterval = 15 * time.Second
	}
	if sceneInterval <= 0 {
		sceneInterval = 250 * time.Millisecond
	}
	s.simMu.Lock()
	if s.simCancel != nil {
		s.simCancel()
		s.simCancel = nil
	}
	s.simWorkerCtx = ctx
	s.startEnvironmentSimulationLocked()
	s.simMu.Unlock()
	go func() {
		_ = s.ProcessPendingScenes(ctx)
		ticker := time.NewTicker(sceneInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = s.ProcessPendingScenes(ctx)
			}
		}
	}()
	go func() {
		ticker := time.NewTicker(envInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_, _ = s.EvaluateEnvironment(ctx)
				_ = s.ProcessAutomations(ctx)
			}
		}
	}()
	_ = s.ProcessAutomations(ctx)
}

func (s *Service) RecordOperation(ctx context.Context, entry model.OperationLogRecord) error {
	if user, ok := auth.UserFromContext(ctx); ok {
		if entry.UserID == 0 {
			entry.UserID = user.ID
		}
		if entry.Username == "" {
			entry.Username = user.Username
		}
	}
	if entry.CreatedAt.IsZero() {
		entry.CreatedAt = s.now().UTC()
	}
	return s.store.CreateOperationLog(ctx, &entry)
}

func (s *Service) broadcastEvent(event any) {
	if s.broadcast != nil && event != nil {
		s.broadcast(event)
	}
}

func (s *Service) requestID(prefix string) string {
	n := s.sequence.Add(1)
	raw := make([]byte, 6)
	_, _ = rand.Read(raw)
	return fmt.Sprintf("%s-%d-%d-%s", prefix, s.now().UnixNano(), n, hex.EncodeToString(raw))
}

func randomID(prefix string) string {
	raw := make([]byte, 16)
	_, _ = rand.Read(raw)
	return prefix + "-" + hex.EncodeToString(raw)
}

func normalize(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return fmt.Errorf("%w: %v", ErrNotFound, err)
	}
	if errors.Is(err, ErrInvalid) || errors.Is(err, ErrConflict) || errors.Is(err, ErrNotFound) || errors.Is(err, ErrForbidden) || errors.Is(err, ErrTimeout) || errors.Is(err, ErrOffline) {
		return err
	}
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "already exists") || strings.Contains(msg, "different payload") || strings.Contains(msg, "unique constraint") || strings.Contains(msg, "duplicate key") {
		return fmt.Errorf("%w: %v", ErrConflict, err)
	}
	return err
}

func (s *Service) getDevice(ctx context.Context, id string) (*model.DeviceDTO, error) {
	dto, err := s.store.GetDevice(ctx, id)
	return dto, normalize(err)
}

func (s *Service) config(ctx context.Context) (model.StrategyConfigDTO, error) {
	cfg, err := s.store.GetConfig(ctx)
	if err != nil {
		return model.StrategyConfigDTO{}, normalize(err)
	}
	if cfg == nil {
		return model.DefaultStrategyConfig(), nil
	}
	return *cfg, nil
}

func manualSource(source string) bool {
	source = strings.ToLower(strings.TrimSpace(source))
	return source == "" || source == "manual" || source == "nl" || source == "user"
}

func manualOverrideUntil(value string, now time.Time) (time.Time, bool) {
	if value == "" {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		t, err = time.Parse(time.RFC3339, value)
	}
	if err != nil {
		return time.Time{}, false
	}
	return t, now.Before(t)
}

func deviceKind(d *model.DeviceDTO) string {
	return resolveDeviceKind(d, nil)
}

func decodeValue(raw model.JSON) any {
	if len(raw.JSON) == 0 {
		return nil
	}
	var out any
	_ = json.Unmarshal(raw.JSON, &out)
	return out
}
