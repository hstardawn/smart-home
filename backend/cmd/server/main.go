package main

import (
	"context"
	"log"
	"os"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/control"
	"github.com/hstardawn/smart-home/backend/internal/data"
	"github.com/hstardawn/smart-home/backend/internal/presentation"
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
	router := presentation.NewRouter(service, hub, authService)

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
