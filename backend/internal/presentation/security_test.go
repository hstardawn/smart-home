package presentation_test

import (
	"bytes"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/presentation"
)

func requestRaw(t *testing.T, method, url, token string, body any, headers map[string]string) (int, http.Header, []byte) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return res.StatusCode, res.Header, raw
}

func TestSecurityHeadersRequestIDAndLoginRateLimit(t *testing.T) {
	presentation.ResetLoginRateLimit()
	defer presentation.ResetLoginRateLimit()
	env := newTestEnv(t, "demo")

	status, headers, _ := requestRaw(t, http.MethodGet, env.server.URL+"/healthz", "", nil, map[string]string{"X-Request-ID": "req-client-123"})
	if status != http.StatusOK {
		t.Fatalf("healthz status=%d", status)
	}
	if headers.Get("X-Content-Type-Options") != "nosniff" ||
		headers.Get("X-Frame-Options") != "DENY" ||
		headers.Get("Referrer-Policy") != "strict-origin-when-cross-origin" ||
		headers.Get("X-Request-ID") != "req-client-123" {
		t.Fatalf("security headers missing: %v", headers)
	}

	status, headers, _ = requestRaw(t, http.MethodGet, env.server.URL+"/api/floorplan", "", nil, nil)
	if status != http.StatusUnauthorized || headers.Get("X-Request-ID") == "" ||
		headers.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("unauthorized response headers: status=%d headers=%v", status, headers)
	}

	presentation.SetLoginRateLimit(3, time.Minute)
	wrong := map[string]any{"username": "admin", "password": "wrong"}
	ipA := map[string]string{"X-Forwarded-For": "203.0.113.77"}
	for i := 0; i < 3; i++ {
		status, _, raw := requestRaw(t, http.MethodPost, env.server.URL+"/api/auth/login", "", wrong, ipA)
		if status != http.StatusUnauthorized {
			t.Fatalf("failed login %d status=%d body=%s", i+1, status, raw)
		}
	}
	status, headers, raw := requestRaw(t, http.MethodPost, env.server.URL+"/api/auth/login", "", wrong, ipA)
	if status != http.StatusTooManyRequests || !strings.Contains(string(raw), "登录失败次数过多") || headers.Get("Retry-After") == "" {
		t.Fatalf("rate limited login: %d headers=%v body=%s", status, headers, raw)
	}
	status, _, raw = requestRaw(t, http.MethodPost, env.server.URL+"/api/auth/login", "", wrong, map[string]string{"X-Forwarded-For": "203.0.113.78"})
	if status != http.StatusUnauthorized {
		t.Fatalf("different IP should not share limit: %d %s", status, raw)
	}
	presentation.ResetLoginRateLimit()
	status, _, raw = requestRaw(t, http.MethodPost, env.server.URL+"/api/auth/login", "", map[string]any{"username": "admin", "password": "admin123"}, ipA)
	if status != http.StatusOK {
		t.Fatalf("login after reset: %d %s", status, raw)
	}
}

func TestLogsDoNotExposePasswordOrToken(t *testing.T) {
	env := newTestEnv(t, "demo")
	var captured bytes.Buffer
	originalWriter := log.Writer()
	originalFlags := log.Flags()
	log.SetOutput(&captured)
	log.SetFlags(0)
	defer func() {
		log.SetOutput(originalWriter)
		log.SetFlags(originalFlags)
	}()

	token := env.login(t, "admin", "admin123")
	status, _, raw := env.jsonRequest(t, http.MethodPost, "/api/devices/dev-light-living/commands", token, map[string]any{
		"requestId": "log-secret-check", "capabilityKey": "brightness", "value": 50,
	})
	if status != http.StatusOK {
		t.Fatalf("command: %d %s", status, raw)
	}
	output := captured.String()
	if strings.Contains(output, "admin123") || (token != "" && strings.Contains(output, token)) {
		t.Fatalf("logs leaked credentials: %s", output)
	}
}

func TestCORSIsSameOriginByDefaultAndAllowlistable(t *testing.T) {
	presentation.ResetLoginRateLimit()
	env := newTestEnv(t, "demo")
	status, headers, _ := requestRaw(t, http.MethodOptions, env.server.URL+"/api/floorplan", "", nil, map[string]string{
		"Origin": "https://evil.example", "Access-Control-Request-Method": "PUT",
	})
	if status != http.StatusNoContent || headers.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("unexpected wildcard CORS: status=%d headers=%v", status, headers)
	}

	t.Setenv("CORS_ALLOWED_ORIGINS", "https://trusted.example")
	env2 := newTestEnv(t, "demo")
	status, headers, _ = requestRaw(t, http.MethodOptions, env2.server.URL+"/api/floorplan", "", nil, map[string]string{
		"Origin": "https://trusted.example", "Access-Control-Request-Method": "PUT",
	})
	if status != http.StatusNoContent || headers.Get("Access-Control-Allow-Origin") != "https://trusted.example" || headers.Get("Vary") != "Origin" {
		t.Fatalf("allowlisted CORS missing: status=%d headers=%v", status, headers)
	}
	status, headers, _ = requestRaw(t, http.MethodOptions, env2.server.URL+"/api/floorplan", "", nil, map[string]string{
		"Origin": "https://evil.example", "Access-Control-Request-Method": "PUT",
	})
	if status != http.StatusNoContent || headers.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("non-allowlisted origin got CORS: status=%d headers=%v", status, headers)
	}
}
