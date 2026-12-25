package control

import (
	"context"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/data"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type simulationTestEnv struct {
	svc   *Service
	store *data.Store
	db    *gorm.DB
	now   func() time.Time

	eventsMu sync.Mutex
	events   []any
}

func newSimulationTestEnv(t *testing.T, now func() time.Time) *simulationTestEnv {
	t.Helper()
	dsn := fmt.Sprintf("file:%s?_busy_timeout=5000&_journal_mode=WAL", filepath.Join(t.TempDir(), "simulation.db"))
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := data.Migrate(db); err != nil {
		t.Fatal(err)
	}
	store := data.New(db)
	if err := store.SeedMode(context.Background(), "demo"); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("DELETE FROM environment_readings").Error; err != nil {
		t.Fatal(err)
	}
	env := &simulationTestEnv{store: store, db: db, now: now}
	env.svc = NewWithClock(store, env.broadcast, func() time.Time { return env.now() })
	t.Cleanup(func() {
		sqlDB, _ := db.DB()
		if sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	return env
}

func (e *simulationTestEnv) broadcast(event any) {
	e.eventsMu.Lock()
	e.events = append(e.events, event)
	e.eventsMu.Unlock()
}

func (e *simulationTestEnv) eventsOfType(kind string) []map[string]any {
	e.eventsMu.Lock()
	defer e.eventsMu.Unlock()
	out := make([]map[string]any, 0)
	for _, event := range e.events {
		if payload, ok := event.(map[string]any); ok && payload["type"] == kind {
			out = append(out, payload)
		}
	}
	return out
}

func (e *simulationTestEnv) addReading(t *testing.T, reading model.EnvironmentReadingDTO) {
	t.Helper()
	if reading.SensorStatus == "" {
		if reading.SensorOnline {
			reading.SensorStatus = "online"
		} else {
			reading.SensorStatus = "offline"
		}
	}
	if reading.UpdatedAt == "" {
		reading.UpdatedAt = e.now().UTC().Format(time.RFC3339Nano)
	}
	if _, err := e.store.AddEnvironmentReading(context.Background(), reading); err != nil {
		t.Fatal(err)
	}
}

func (e *simulationTestEnv) latestReading(t *testing.T, roomID string) *model.EnvironmentReadingDTO {
	t.Helper()
	reading, err := e.store.GetLatestReading(context.Background(), roomID)
	if err != nil {
		t.Fatal(err)
	}
	return reading
}

func (e *simulationTestEnv) setDeviceState(t *testing.T, deviceID string, state map[string]any) {
	t.Helper()
	device, err := e.store.GetDevice(context.Background(), deviceID)
	if err != nil {
		t.Fatal(err)
	}
	device.State = state
	device.ManualOverrides = []model.ManualOverride{}
	if err := e.store.UpsertDevice(context.Background(), *device); err != nil {
		t.Fatal(err)
	}
}

func TestSimulateEnvironmentStepSmoothDriftBroadcastAndOfflineProtection(t *testing.T) {
	now := time.Date(2026, 7, 1, 14, 0, 0, 0, time.UTC)
	env := newSimulationTestEnv(t, func() time.Time { return now })
	ctx := context.Background()

	env.addReading(t, model.EnvironmentReadingDTO{
		RoomID: "room-living", Temperature: 24, Humidity: 58, Illuminance: 80,
		Presence: true, SensorOnline: true, SensorStatus: "online",
	})
	offlineUpdatedAt := now.Add(-time.Hour).UTC().Format(time.RFC3339Nano)
	env.addReading(t, model.EnvironmentReadingDTO{
		RoomID: "room-bedroom", Temperature: 30, Humidity: 75, Illuminance: 900,
		Presence: true, SensorOnline: false, SensorStatus: "offline", UpdatedAt: offlineUpdatedAt,
	})

	if err := env.svc.SimulateEnvironmentStep(ctx); err != nil {
		t.Fatal(err)
	}
	first := env.latestReading(t, "room-living")
	if !(first.Temperature > 24 && first.Temperature <= 24.2001) {
		t.Fatalf("temperature did not drift smoothly within step cap: %v", first.Temperature)
	}
	if !(first.Humidity > 58 && first.Humidity <= 60) {
		t.Fatalf("humidity did not drift smoothly within step cap: %v", first.Humidity)
	}
	if !(first.Illuminance > 80 && first.Illuminance <= 120.0001) {
		t.Fatalf("illuminance did not drift smoothly within step cap: %v", first.Illuminance)
	}
	if first.Temperature >= 28 || first.Humidity >= 70 || first.Illuminance >= 600 {
		t.Fatalf("simulated value jumped directly to a daily boundary: %+v", first)
	}

	if err := env.svc.SimulateEnvironmentStep(ctx); err != nil {
		t.Fatal(err)
	}
	second := env.latestReading(t, "room-living")
	if second.Temperature <= first.Temperature || second.Temperature-first.Temperature > 0.2001 {
		t.Fatalf("second temperature step not smooth: first=%v second=%v", first.Temperature, second.Temperature)
	}
	if second.Humidity <= first.Humidity || second.Humidity-first.Humidity > 2.0001 {
		t.Fatalf("second humidity step not smooth: first=%v second=%v", first.Humidity, second.Humidity)
	}
	if second.Illuminance <= first.Illuminance || second.Illuminance-first.Illuminance > 40.0001 {
		t.Fatalf("second illuminance step not smooth: first=%v second=%v", first.Illuminance, second.Illuminance)
	}

	offline := env.latestReading(t, "room-bedroom")
	if offline.Temperature != 30 || offline.Humidity != 75 || offline.Illuminance != 900 || offline.SensorOnline || offline.SensorStatus != "offline" || offline.UpdatedAt != offlineUpdatedAt {
		t.Fatalf("offline sensor reading was overwritten: %+v", offline)
	}

	envUpdates := env.eventsOfType("env_updated")
	if len(envUpdates) == 0 {
		t.Fatal("simulation did not broadcast env_updated")
	}
	for _, event := range envUpdates {
		if event["roomId"] == "room-bedroom" {
			t.Fatalf("offline room should not broadcast env_updated: %+v", event)
		}
	}
	state := env.svc.EnvironmentSimulationState()
	if !state.Enabled || state.IntervalSeconds != DefaultEnvironmentSimulationIntervalSeconds || state.LastUpdatedAt != now.Format(time.RFC3339Nano) {
		t.Fatalf("unexpected simulation state: %+v", state)
	}
}

func TestEnvironmentPhaseTargetsFollowDailyCycle(t *testing.T) {
	dawnTemp, dawnHumidity, dawnLight := environmentPhaseTargets(time.Date(2026, 7, 1, 4, 0, 0, 0, time.UTC))
	noonTemp, noonHumidity, noonLight := environmentPhaseTargets(time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC))
	afternoonTemp, afternoonHumidity, afternoonLight := environmentPhaseTargets(time.Date(2026, 7, 1, 16, 0, 0, 0, time.UTC))
	_, _, nightLight := environmentPhaseTargets(time.Date(2026, 7, 1, 22, 0, 0, 0, time.UTC))
	if dawnTemp > noonTemp || noonTemp > afternoonTemp || afternoonTemp-dawnTemp < 5 {
		t.Fatalf("temperature daily phase is not meaningful: dawn=%v noon=%v afternoon=%v", dawnTemp, noonTemp, afternoonTemp)
	}
	if dawnHumidity < noonHumidity || noonHumidity < afternoonHumidity || dawnHumidity-afternoonHumidity < 10 {
		t.Fatalf("humidity daily phase is not meaningful: dawn=%v noon=%v afternoon=%v", dawnHumidity, noonHumidity, afternoonHumidity)
	}
	if dawnLight >= 20 || noonLight < 500 || afternoonLight >= noonLight || nightLight >= 20 {
		t.Fatalf("illuminance daily phase is not meaningful: dawn=%v noon=%v afternoon=%v night=%v", dawnLight, noonLight, afternoonLight, nightLight)
	}
}

func TestEnvironmentSimulationToggleValidationAndWorkerLifecycle(t *testing.T) {
	now := time.Date(2026, 7, 1, 10, 0, 0, 0, time.UTC)
	env := newSimulationTestEnv(t, func() time.Time { return now })
	ctx := context.Background()
	env.addReading(t, model.EnvironmentReadingDTO{
		RoomID: "room-living", Temperature: 24, Humidity: 58, Illuminance: 80,
		Presence: true, SensorOnline: true, SensorStatus: "online",
	})

	initial := env.svc.EnvironmentSimulationState()
	if !initial.Enabled || initial.IntervalSeconds != 15 || initial.LastUpdatedAt != "" {
		t.Fatalf("unexpected default simulation state: %+v", initial)
	}
	if _, err := env.svc.UpdateEnvironmentSimulation(EnvironmentSimulationPatch{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("missing enabled should be invalid: %v", err)
	}
	for _, invalid := range []int{4, 301} {
		if _, err := env.svc.UpdateEnvironmentSimulation(EnvironmentSimulationPatch{Enabled: boolPointer(true), IntervalSeconds: &invalid}); !errors.Is(err, ErrInvalid) {
			t.Fatalf("interval %d should be invalid: %v", invalid, err)
		}
	}

	disabled, err := env.svc.UpdateEnvironmentSimulation(EnvironmentSimulationPatch{Enabled: boolPointer(false)})
	if err != nil || disabled.Enabled || disabled.IntervalSeconds != 15 {
		t.Fatalf("disable failed: %+v err=%v", disabled, err)
	}
	before := env.latestReading(t, "room-living")
	if err := env.svc.SimulateEnvironmentStep(ctx); err != nil {
		t.Fatal(err)
	}
	afterDisabled := env.latestReading(t, "room-living")
	if afterDisabled.UpdatedAt != before.UpdatedAt || len(env.eventsOfType("env_updated")) != 0 {
		t.Fatalf("disabled simulator still updated readings: before=%+v after=%+v", before, afterDisabled)
	}

	enabled, err := env.svc.UpdateEnvironmentSimulation(EnvironmentSimulationPatch{Enabled: boolPointer(true), IntervalSeconds: intPointer(30)})
	if err != nil || !enabled.Enabled || enabled.IntervalSeconds != 30 {
		t.Fatalf("enable failed: %+v err=%v", enabled, err)
	}
	if err := env.svc.SimulateEnvironmentStep(ctx); err != nil {
		t.Fatal(err)
	}
	if len(env.eventsOfType("env_updated")) == 0 {
		t.Fatal("enabled simulator step did not update environment")
	}

	workerCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	env.svc.StartWorkers(workerCtx, time.Hour, time.Hour)
	env.svc.simMu.Lock()
	runningAfterStart := env.svc.simCancel != nil
	env.svc.simMu.Unlock()
	if !runningAfterStart {
		t.Fatal("simulation worker did not start with StartWorkers")
	}
	if _, err := env.svc.UpdateEnvironmentSimulation(EnvironmentSimulationPatch{Enabled: boolPointer(false)}); err != nil {
		t.Fatal(err)
	}
	env.svc.simMu.Lock()
	runningAfterDisable := env.svc.simCancel != nil
	env.svc.simMu.Unlock()
	if runningAfterDisable {
		t.Fatal("simulation worker did not stop immediately when disabled")
	}
	if _, err := env.svc.UpdateEnvironmentSimulation(EnvironmentSimulationPatch{Enabled: boolPointer(true), IntervalSeconds: intPointer(5)}); err != nil {
		t.Fatal(err)
	}
	env.svc.simMu.Lock()
	runningAfterEnable := env.svc.simCancel != nil
	interval := env.svc.simInterval
	env.svc.simMu.Unlock()
	if !runningAfterEnable || interval != 5*time.Second {
		t.Fatalf("simulation worker did not restart immediately: running=%v interval=%v", runningAfterEnable, interval)
	}
}

func TestSimulateEnvironmentStepTriggersE1Automations(t *testing.T) {
	now := time.Date(2026, 7, 1, 3, 0, 0, 0, time.UTC)
	env := newSimulationTestEnv(t, func() time.Time { return now })
	env.addReading(t, model.EnvironmentReadingDTO{
		RoomID: "room-living", Temperature: 24, Humidity: 69.6, Illuminance: 80,
		Presence: true, SensorOnline: true, SensorStatus: "online",
	})
	env.addReading(t, model.EnvironmentReadingDTO{
		RoomID: "room-study", Temperature: 24, Humidity: 50, Illuminance: 400, Presence: false,
		PresenceSince: now.Add(-30 * time.Minute).Format(time.RFC3339Nano), SensorOnline: true, SensorStatus: "online",
	})
	env.setDeviceState(t, "dev-light-living", map[string]any{"power": false, "brightness": 20.0, "colorTemp": 5000.0})
	env.setDeviceState(t, "dev-ac-living", map[string]any{"power": false, "targetTemp": 26.0, "mode": "cool", "fanSpeed": "auto", "ambientTemp": 26.0})
	env.setDeviceState(t, "dev-light-study", map[string]any{"power": true, "brightness": 50.0, "colorTemp": 3000.0})

	if err := env.svc.SimulateEnvironmentStep(context.Background()); err != nil {
		t.Fatal(err)
	}
	living := env.latestReading(t, "room-living")
	if living.Illuminance >= 120 || living.Humidity < 70 {
		t.Fatalf("night step should cross low-light and high-humidity thresholds: %+v", living)
	}
	light, _ := env.store.GetDevice(context.Background(), "dev-light-living")
	if light.State["power"] != true || math.Abs(light.State["brightness"].(float64)-70) > 0.001 || math.Abs(light.State["colorTemp"].(float64)-3500) > 0.001 {
		t.Fatalf("E1 low-light fill did not trigger automatically: %v", light.State)
	}
	ac, _ := env.store.GetDevice(context.Background(), "dev-ac-living")
	if ac.State["power"] != true || ac.State["mode"] != "dry" {
		t.Fatalf("E1 dehumidify did not trigger automatically: %v", ac.State)
	}
	studyLight, _ := env.store.GetDevice(context.Background(), "dev-light-study")
	if studyLight.State["power"] != false {
		t.Fatalf("E1 unoccupied turn-off did not trigger automatically: %v", studyLight.State)
	}
	if updates := env.eventsOfType("env_updated"); len(updates) != 2 {
		t.Fatalf("expected env_updated for two online rooms, got %d: %+v", len(updates), updates)
	}
}

func TestSimulateEnvironmentStepConcurrentSafe(t *testing.T) {
	now := time.Date(2026, 7, 1, 12, 0, 0, 0, time.UTC)
	env := newSimulationTestEnv(t, func() time.Time { return now })
	env.addReading(t, model.EnvironmentReadingDTO{
		RoomID: "room-living", Temperature: 24, Humidity: 58, Illuminance: 80,
		Presence: true, SensorOnline: true, SensorStatus: "online",
	})
	env.addReading(t, model.EnvironmentReadingDTO{
		RoomID: "room-bedroom", Temperature: 23.5, Humidity: 55, Illuminance: 30,
		Presence: true, SensorOnline: true, SensorStatus: "online",
	})

	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for worker := 0; worker < 4; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 3; i++ {
				if err := env.svc.SimulateEnvironmentStep(context.Background()); err != nil {
					errs <- err
				}
			}
		}()
	}
	for reader := 0; reader < 2; reader++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 10; i++ {
				_ = env.svc.EnvironmentSimulationState()
				if _, err := env.svc.UpdateEnvironmentSimulation(EnvironmentSimulationPatch{
					Enabled: boolPointer(true), IntervalSeconds: intPointer(15),
				}); err != nil {
					errs <- err
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	state := env.svc.EnvironmentSimulationState()
	if !state.Enabled || state.LastUpdatedAt != now.Format(time.RFC3339Nano) {
		t.Fatalf("concurrent simulation state lost updates: %+v", state)
	}
}

func boolPointer(value bool) *bool { return &value }

func intPointer(value int) *int { return &value }
