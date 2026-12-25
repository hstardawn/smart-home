package presentation

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

const (
	DefaultLoginFailureLimit = 20
	DefaultLoginWindow       = time.Minute
)

type loginFailureLimiter struct {
	mu       sync.Mutex
	limit    int
	window   time.Duration
	failures map[string][]time.Time
	now      func() time.Time
}

func newLoginFailureLimiter(limit int, window time.Duration) *loginFailureLimiter {
	if limit <= 0 {
		limit = DefaultLoginFailureLimit
	}
	if window <= 0 {
		window = DefaultLoginWindow
	}
	return &loginFailureLimiter{limit: limit, window: window, failures: make(map[string][]time.Time), now: time.Now}
}

var loginLimiter = newLoginFailureLimiter(DefaultLoginFailureLimit, DefaultLoginWindow)

// SetLoginRateLimit configures and resets the in-memory login failure limiter for tests.
func SetLoginRateLimit(limit int, window time.Duration) {
	loginLimiter.mu.Lock()
	defer loginLimiter.mu.Unlock()
	if limit <= 0 {
		limit = DefaultLoginFailureLimit
	}
	if window <= 0 {
		window = DefaultLoginWindow
	}
	loginLimiter.limit = limit
	loginLimiter.window = window
	loginLimiter.failures = make(map[string][]time.Time)
}

// ResetLoginRateLimit clears failures and restores the default 20/minute policy.
func ResetLoginRateLimit() {
	loginLimiter.mu.Lock()
	defer loginLimiter.mu.Unlock()
	loginLimiter.limit = DefaultLoginFailureLimit
	loginLimiter.window = DefaultLoginWindow
	loginLimiter.failures = make(map[string][]time.Time)
}

func (l *loginFailureLimiter) blocked(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.pruneLocked(ip, l.now())
	return len(l.failures[ip]) >= l.limit
}

func (l *loginFailureLimiter) fail(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	nowTime := l.now()
	l.pruneLocked(ip, nowTime)
	l.failures[ip] = append(l.failures[ip], nowTime)
	if len(l.failures) > 10000 {
		for key := range l.failures {
			l.pruneLocked(key, nowTime)
			if len(l.failures[key]) == 0 {
				delete(l.failures, key)
			}
		}
	}
}

func (l *loginFailureLimiter) succeed(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.failures, ip)
}

func (l *loginFailureLimiter) pruneLocked(ip string, nowTime time.Time) {
	cutoff := nowTime.Add(-l.window)
	items := l.failures[ip]
	kept := items[:0]
	for _, at := range items {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) == 0 {
		delete(l.failures, ip)
		return
	}
	l.failures[ip] = kept
}

func requestClientIP(c *gin.Context) string {
	if ip := strings.TrimSpace(c.GetHeader("X-Real-IP")); ip != "" {
		return ip
	}
	return c.ClientIP()
}

func requestIDMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		id := usableRequestID(c.GetHeader("X-Request-ID"))
		if id == "" {
			id = newRequestID()
		}
		c.Header("X-Request-ID", id)
		c.Set("requestID", id)
		c.Next()
	}
}

func securityHeadersMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("X-Frame-Options", "DENY")
		c.Header("Referrer-Policy", "strict-origin-when-cross-origin")
		c.Next()
	}
}

func usableRequestID(value string) string {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 128 {
		return ""
	}
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') ||
			r == '-' || r == '_' || r == '.' || r == ':' {
			continue
		}
		return ""
	}
	return value
}

func newRequestID() string {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err == nil {
		return hex.EncodeToString(raw)
	}
	return fmt.Sprintf("req-%d", time.Now().UnixNano())
}

func (l *loginFailureLimiter) retryAfter() time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.window
}

func loginRateLimitResponse(c *gin.Context, window time.Duration) {
	seconds := int((window + time.Second - 1) / time.Second)
	if seconds < 1 {
		seconds = 1
	}
	c.Header("Retry-After", strconv.Itoa(seconds))
	c.JSON(http.StatusTooManyRequests, gin.H{"error": "登录失败次数过多，请稍后再试"})
}
