package main

import (
	"context"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/control"
	"github.com/hstardawn/smart-home/backend/internal/data"
	"github.com/hstardawn/smart-home/backend/internal/presentation"
	"github.com/hstardawn/smart-home/backend/internal/strategyclient"
)

func main() {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		dsn = "postgres://postgres:postgres@localhost:5432/smarthome?sslmode=disable"
	}
	store, err := data.Open(dsn)
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	if err := store.SeedMode(ctx, os.Getenv("SEED_MODE")); err != nil {
		cancel()
		log.Fatalf("seed database: %v", err)
	}
	cancel()

	authService, err := auth.New(store, os.Getenv("JWT_SECRET"))
	if err != nil {
		log.Fatalf("initialize auth: %v", err)
	}
	hub := presentation.NewHub()
	service := control.New(store, hub.Broadcast)
	if client := strategyclient.New(
		os.Getenv("STRATEGY_SERVICE_URL"),
		os.Getenv("STRATEGY_SERVICE_TOKEN"),
		strategyServiceTimeout(),
	); client != nil {
		client.SetAgentTimeout(strategyAgentTimeout())
		service.SetRemoteNLStrategy(client)
		service.SetRemoteAgent(client)
		log.Printf("strategy service client enabled")
	}
	router := presentation.NewRouter(service, hub, authService)
	simEnabled, simIntervalSeconds := environmentSimulationConfig()
	if _, err := service.UpdateEnvironmentSimulation(control.EnvironmentSimulationPatch{
		Enabled: &simEnabled, IntervalSeconds: &simIntervalSeconds,
	}); err != nil {
		log.Fatalf("configure environment simulation: %v", err)
	}

	envInterval := 15 * time.Second
	if raw := os.Getenv("STRATEGY_SCAN_INTERVAL"); raw != "" {
		if parsed, parseErr := time.ParseDuration(raw); parseErr == nil && parsed > 0 {
			envInterval = parsed
		}
	}
	workerCtx, stopWorkers := context.WithCancel(context.Background())
	defer stopWorkers()
	service.StartWorkers(workerCtx, envInterval, 250*time.Millisecond)

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	log.Printf("smart-home backend listening on :%s", port)
	if err := router.Run(":" + port); err != nil {
		log.Fatal(err)
	}
}

func strategyServiceTimeout() time.Duration {
	const fallback = 3 * time.Second
	raw := strings.TrimSpace(os.Getenv("STRATEGY_SERVICE_TIMEOUT_MS"))
	if raw == "" {
		return fallback
	}
	milliseconds, err := strconv.Atoi(raw)
	if err != nil || milliseconds <= 0 {
		log.Printf("invalid STRATEGY_SERVICE_TIMEOUT_MS=%q, using default %s", raw, fallback)
		return fallback
	}
	return time.Duration(milliseconds) * time.Millisecond
}

func strategyAgentTimeout() time.Duration {
	const fallback = 30 * time.Second
	raw := strings.TrimSpace(os.Getenv("STRATEGY_AGENT_TIMEOUT_MS"))
	if raw == "" {
		return fallback
	}
	milliseconds, err := strconv.Atoi(raw)
	if err != nil || milliseconds <= 0 {
		log.Printf("invalid STRATEGY_AGENT_TIMEOUT_MS=%q, using default %s", raw, fallback)
		return fallback
	}
	return time.Duration(milliseconds) * time.Millisecond
}

func environmentSimulationConfig() (bool, int) {
	enabled := true
	if raw := strings.TrimSpace(os.Getenv("SIMULATE_ENV")); raw != "" {
		if parsed, err := strconv.ParseBool(raw); err == nil {
			enabled = parsed
		} else {
			log.Printf("invalid SIMULATE_ENV=%q, using default true", raw)
		}
	}
	intervalSeconds := control.DefaultEnvironmentSimulationIntervalSeconds
	if raw := strings.TrimSpace(os.Getenv("ENV_SIM_INTERVAL_SECONDS")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed >= control.MinEnvironmentSimulationIntervalSeconds && parsed <= control.MaxEnvironmentSimulationIntervalSeconds {
			intervalSeconds = parsed
		} else {
			log.Printf("invalid ENV_SIM_INTERVAL_SECONDS=%q, using default %d", raw, intervalSeconds)
		}
	}
	return enabled, intervalSeconds
}
