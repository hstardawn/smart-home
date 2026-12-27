package presentation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/control"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

type Hub struct {
	mu      sync.Mutex
	clients map[*wsClient]struct{}
}

type wsClient struct {
	conn *websocket.Conn
	send chan []byte
	done chan struct{}
	once sync.Once
	user model.UserDTO
}

func NewHub() *Hub { return &Hub{clients: make(map[*wsClient]struct{})} }

func (c *wsClient) close() { c.once.Do(func() { close(c.done); _ = c.conn.Close() }) }

type eventMeta struct {
	Type    string `json:"type"`
	RoomID  string `json:"roomId"`
	SceneID string `json:"sceneId"`
}

func (h *Hub) Broadcast(event any) {
	payload, err := json.Marshal(event)
	if err != nil {
		return
	}
	var meta eventMeta
	_ = json.Unmarshal(payload, &meta)
	h.mu.Lock()
	defer h.mu.Unlock()
	for client := range h.clients {
		if !clientCanReceive(client.user, meta) {
			continue
		}
		select {
		case client.send <- payload:
		default:
			// Slow clients reconnect and resynchronize from the REST snapshot.
		}
	}
}

func clientCanReceive(user model.UserDTO, meta eventMeta) bool {
	if user.Role != auth.RoleGuest {
		return true
	}
	switch meta.Type {
	case "device_state_delta", "env_updated":
		return roomAllowed(user, meta.RoomID)
	case "scene_progress":
		return meta.SceneID == "home"
	default:
		return false
	}
}

func roomAllowed(user model.UserDTO, roomID string) bool {
	return auth.CanAccessRoom(user, roomID)
}

func filterSnapshotForUser(snapshot *model.DeviceSnapshot, user model.UserDTO) *model.DeviceSnapshot {
	if snapshot == nil || user.Role != auth.RoleGuest {
		return snapshot
	}
	filtered := &model.DeviceSnapshot{GeneratedAt: snapshot.GeneratedAt, Devices: make([]model.DeviceDTO, 0, len(snapshot.Devices))}
	for _, device := range snapshot.Devices {
		if !roomAllowed(user, device.RoomID) {
			continue
		}
		filtered.Devices = append(filtered.Devices, device)
		if device.StateVersion > filtered.SnapshotVersion {
			filtered.SnapshotVersion = device.StateVersion
		}
	}
	return filtered
}

func (h *Hub) remove(c *wsClient) {
	h.mu.Lock()
	delete(h.clients, c)
	h.mu.Unlock()
	c.close()
}

var upgrader = websocket.Upgrader{
	ReadBufferSize: 1024, WriteBufferSize: 2048,
	CheckOrigin: func(r *http.Request) bool {
		origin := r.Header.Get("Origin")
		if origin == "" {
			return true
		}
		u, err := url.Parse(origin)
		if err != nil {
			return false
		}
		host := strings.Split(r.Host, ":")[0]
		return strings.EqualFold(u.Host, r.Host) || strings.EqualFold(u.Hostname(), host) || u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"
	},
}

// HandleWS sends a full snapshot as the first frame, then ordered increments.
// The hub lock makes snapshot registration and delta subscription atomic.
func (h *Hub) HandleWS(c *gin.Context, snapshot func() (*model.DeviceSnapshot, error)) {
	conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return
	}
	user, _ := auth.UserFromContext(c.Request.Context())
	client := &wsClient{conn: conn, send: make(chan []byte, 256), done: make(chan struct{}), user: user}

	h.mu.Lock()
	snap, snapErr := snapshot()
	if snapErr != nil {
		h.mu.Unlock()
		_ = conn.Close()
		return
	}
	snap = filterSnapshotForUser(snap, user)
	frame := model.WsSnapshot{
		Type: "snapshot", SnapshotVersion: snap.SnapshotVersion,
		GeneratedAt: snap.GeneratedAt, Devices: snap.Devices,
	}
	raw, _ := json.Marshal(frame)
	client.send <- raw
	h.clients[client] = struct{}{}
	h.mu.Unlock()

	go writePump(client)
	defer h.remove(client)
	conn.SetReadLimit(4096)
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			return
		}
	}
}

func writePump(client *wsClient) {
	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-client.done:
			return
		case msg := <-client.send:
			_ = client.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if err := client.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				client.close()
				return
			}
		case <-ticker.C:
			_ = client.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if err := client.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				client.close()
				return
			}
		}
	}
}

type AuditFunc func(context.Context, model.OperationLogRecord) error

func NewRouter(svc *control.Service, hub *Hub, authService *auth.Service) *gin.Engine {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(gin.Recovery(), requestIDMiddleware(), securityHeadersMiddleware(), auditMiddleware(svc), cors())

	r.GET("/healthz", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"status": "ok"}) })
	r.POST("/api/auth/login", loginHandler(authService))
	r.GET("/ws/state", authService.RequireWSToken(), func(c *gin.Context) {
		hub.HandleWS(c, func() (*model.DeviceSnapshot, error) {
			return svc.Snapshot(c.Request.Context())
		})
	})

	api := r.Group("/api")
	api.Use(authService.RequireAuth())
	api.GET("/auth/me", meHandler())
	api.GET("/dashboard/summary", dashboardSummaryHandler(svc))
	api.GET("/activity", activityHandler(svc))
	registerFloorplanRoutes(api, svc)
	registerDeviceRoutes(api, svc, authService)
	registerSceneRoutes(api, svc, authService)
	registerEnvironmentRoutes(api, svc, authService)
	registerAutomationRoutes(api, svc, authService)
	registerNLRoutes(api, svc)
	registerButlerRoutes(api, svc)
	registerAgentRoutes(api, svc)
	return r
}

func registerFloorplanRoutes(api *gin.RouterGroup, svc *control.Service) {
	admin := auth.RequireRoles(auth.RoleAdmin)
	api.GET("/floorplan", func(c *gin.Context) {
		result, err := svc.GetFloorplan(c.Request.Context())
		if err == nil {
			user, _ := auth.UserFromContext(c.Request.Context())
			result = filterFloorplanForUser(result, user)
		}
		respond(c, result, err)
	})
	api.PUT("/floorplan", admin, func(c *gin.Context) {
		var dto model.FloorplanDTO
		if err := c.ShouldBindJSON(&dto); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.SaveFloorplan(c.Request.Context(), dto)
		respond(c, result, err)
	})

	api.GET("/rooms", func(c *gin.Context) {
		result, err := svc.ListRooms(c.Request.Context())
		if err == nil {
			user, _ := auth.UserFromContext(c.Request.Context())
			result = filterRoomsForUser(result, user)
		}
		respond(c, result, err)
	})
	api.POST("/rooms", admin, func(c *gin.Context) {
		var room model.RoomDTO
		if err := c.ShouldBindJSON(&room); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.CreateRoom(c.Request.Context(), room)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusCreated, result)
	})
	api.PUT("/rooms/:id", admin, func(c *gin.Context) {
		var room model.RoomDTO
		if err := c.ShouldBindJSON(&room); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.UpdateRoom(c.Request.Context(), c.Param("id"), room)
		respond(c, result, err)
	})
	api.DELETE("/rooms/:id", admin, func(c *gin.Context) {
		if err := svc.DeleteRoom(c.Request.Context(), c.Param("id")); err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})

	api.GET("/furniture", func(c *gin.Context) {
		roomID := c.Query("roomId")
		if roomID == "" {
			roomID = c.Query("room")
		}
		keyword := c.Query("keyword")
		if keyword == "" {
			keyword = c.Query("q")
		}
		result, err := svc.ListFurniture(c.Request.Context(), roomID, c.Query("category"), keyword)
		if err == nil {
			user, _ := auth.UserFromContext(c.Request.Context())
			result = filterFurnitureForUser(result, user)
		}
		respond(c, result, err)
	})
	api.POST("/furniture", admin, func(c *gin.Context) {
		var item model.FurnitureDTO
		if err := c.ShouldBindJSON(&item); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.CreateFurniture(c.Request.Context(), item)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusCreated, result)
	})
	api.PUT("/furniture/:id", admin, func(c *gin.Context) {
		var item model.FurnitureDTO
		if err := c.ShouldBindJSON(&item); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.UpdateFurniture(c.Request.Context(), c.Param("id"), item)
		respond(c, result, err)
	})
	api.DELETE("/furniture/:id", admin, func(c *gin.Context) {
		if err := svc.DeleteFurniture(c.Request.Context(), c.Param("id")); err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})
	api.POST("/furniture/import", admin, importFurnitureHandler(svc))
	api.GET("/furniture/export", auth.RequireRoles(auth.RoleAdmin, auth.RoleMember), exportFurnitureHandler(svc))

	api.GET("/furniture-types", func(c *gin.Context) {
		result, err := svc.ListDeviceTypes(c.Request.Context())
		respond(c, result, err)
	})
	api.GET("/furniture-types/:code", func(c *gin.Context) {
		result, err := svc.GetDeviceType(c.Request.Context(), c.Param("code"))
		respond(c, result, err)
	})
	api.POST("/furniture-types", admin, func(c *gin.Context) {
		var dto model.DeviceTypeDTO
		if err := c.ShouldBindJSON(&dto); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.CreateDeviceType(c.Request.Context(), dto)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusCreated, result)
	})
	api.PUT("/furniture-types/:code", admin, func(c *gin.Context) {
		var dto model.DeviceTypeDTO
		if err := c.ShouldBindJSON(&dto); err != nil {
			bad(c, err)
			return
		}
		result, err := svc.UpdateDeviceType(c.Request.Context(), c.Param("code"), dto)
		respond(c, result, err)
	})
	api.DELETE("/furniture-types/:code", admin, func(c *gin.Context) {
		if err := svc.DeleteDeviceType(c.Request.Context(), c.Param("code")); err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})
}

func registerDeviceRoutes(api *gin.RouterGroup, svc *control.Service, authService *auth.Service) {
	admin := auth.RequireRoles(auth.RoleAdmin)
	api.GET("/devices", snapshotHandler(svc))
	api.GET("/devices/snapshot", snapshotHandler(svc))
	api.PUT("/devices/:id", admin, func(c *gin.Context) {
		var dto model.DeviceDTO
		if err := c.ShouldBindJSON(&dto); err != nil {
			bad(c, err)
			return
		}
		dto.DeviceID = c.Param("id")
		if err := svc.UpsertDevice(c.Request.Context(), dto); err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, dto)
	})
	api.DELETE("/devices/:id", admin, func(c *gin.Context) {
		if err := svc.DeleteDevice(c.Request.Context(), c.Param("id")); err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})
	commandHandler := func(c *gin.Context) {
		var req model.DeviceCommandRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			bad(c, err)
			return
		}
		if req.DeviceID != "" && req.DeviceID != c.Param("id") {
			bad(c, errors.New("deviceId 与路径不一致"))
			return
		}
		req.DeviceID = c.Param("id")
		result, err := svc.SendCommand(c.Request.Context(), req)
		if err != nil {
			if result != nil {
				c.JSON(errorStatus(err), result)
				return
			}
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, result)
	}
	api.POST("/devices/:id/commands", commandHandler)
	api.POST("/devices/:id/command", commandHandler)
	api.GET("/devices/:id/history", historyHandler(svc))
	api.GET("/devices/:id/state-logs", historyHandler(svc))
	api.POST("/devices/:id/fault", admin, func(c *gin.Context) {
		var body struct {
			Mode      string `json:"mode"`
			FailCount int    `json:"failCount"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			bad(c, err)
			return
		}
		dto, err := svc.SetFault(c.Request.Context(), c.Param("id"), body.Mode, body.FailCount)
		if err != nil {
			respondError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"deviceId": dto.DeviceID, "mode": body.Mode, "failCount": dto.FaultRemaining, "online": dto.Online})
	})
	_ = authService
}

func snapshotHandler(svc *control.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		result, err := svc.Snapshot(c.Request.Context())
		if err == nil {
			user, _ := auth.UserFromContext(c.Request.Context())
			result = filterSnapshotForUser(result, user)
		}
		respond(c, result, err)
	}
}

func historyHandler(svc *control.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		result, err := svc.History(c.Request.Context(), c.Param("id"), c.DefaultQuery("range", "24h"))
		respond(c, result, err)
	}
}

func loginHandler(authService *auth.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		ip := requestClientIP(c)
		if loginLimiter.blocked(ip) {
			loginRateLimitResponse(c, loginLimiter.retryAfter())
			return
		}
		var req model.LoginRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			bad(c, err)
			return
		}
		result, err := authService.Login(c.Request.Context(), req.Username, req.Password)
		if err != nil {
			if errors.Is(err, auth.ErrInvalidCredentials) {
				loginLimiter.fail(ip)
				c.JSON(http.StatusUnauthorized, gin.H{"error": err.Error()})
				return
			}
			respondError(c, err)
			return
		}
		loginLimiter.succeed(ip)
		c.JSON(http.StatusOK, result)
	}
}

func meHandler() gin.HandlerFunc {
	return func(c *gin.Context) {
		user, ok := auth.CurrentUser(c)
		if !ok {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
			return
		}
		c.JSON(http.StatusOK, user)
	}
}

func cors() gin.HandlerFunc {
	allowed := make(map[string]struct{})
	for _, origin := range strings.Split(os.Getenv("CORS_ALLOWED_ORIGINS"), ",") {
		origin = strings.TrimSpace(origin)
		if origin != "" && origin != "*" {
			allowed[origin] = struct{}{}
		}
	}
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" {
			c.Header("Vary", "Origin")
			if _, ok := allowed[origin]; ok {
				c.Header("Access-Control-Allow-Origin", origin)
				c.Header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Request-ID")
				c.Header("Access-Control-Expose-Headers", "X-Request-ID")
				c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			}
		}
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

func auditMiddleware(svc *control.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.URL.Path == "/api/auth/login" {
			c.Next()
			return
		}
		var rawBody []byte
		if strings.Contains(c.GetHeader("Content-Type"), "application/json") && c.Request.Body != nil {
			rawBody, _ = io.ReadAll(c.Request.Body)
			c.Request.Body = io.NopCloser(bytes.NewReader(rawBody))
		}
		c.Next()
		if c.GetBool("auditSkip") {
			return
		}
		user, ok := auth.CurrentUser(c)
		if !ok {
			return
		}
		method := c.Request.Method
		status := c.Writer.Status()
		action := c.GetString("auditAction")
		if action == "" && method == http.MethodGet && status != http.StatusForbidden {
			return
		}
		if action == "" && method == http.MethodOptions {
			return
		}
		if action == "" {
			action = actionForRoute(method, c.FullPath())
		}
		entry := model.OperationLogRecord{
			UserID: user.ID, Username: user.Username, Method: method, Path: c.Request.URL.Path,
			Action: action, HTTPStatus: status, Success: status < 400,
			Detail: c.GetString("auditDetail"),
		}
		if strings.Contains(c.FullPath(), "/devices/:id") {
			entry.DeviceID = c.Param("id")
		}
		if len(rawBody) > 0 {
			var payload map[string]json.RawMessage
			if json.Unmarshal(rawBody, &payload) == nil {
				if raw, exists := payload["requestId"]; exists {
					_ = json.Unmarshal(raw, &entry.RequestID)
				}
				if raw, exists := payload["capabilityKey"]; exists {
					_ = json.Unmarshal(raw, &entry.CapabilityKey)
				}
				if raw, exists := payload["value"]; exists {
					var value any
					if json.Unmarshal(raw, &value) == nil {
						entry.Value = model.NewJSON(value)
					}
				}
				if entry.Detail == "" {
					if raw, exists := payload["mode"]; exists {
						var mode string
						_ = json.Unmarshal(raw, &mode)
						entry.Detail = "fault mode=" + mode
					}
					if raw, exists := payload["text"]; exists {
						var text string
						_ = json.Unmarshal(raw, &text)
						entry.Detail = text
					}
				}
			}
		}
		if entry.DeviceID != "" && c.Request.Method == http.MethodPost && strings.Contains(c.FullPath(), "/devices/:id") {
			if device, err := svc.GetDevice(c.Request.Context(), entry.DeviceID); err == nil {
				entry.DeviceName = device.Name
			}
		}
		if err := svc.RecordOperation(c.Request.Context(), entry); err != nil {
			log.Printf("audit operation log failed: %v", err)
		}
	}
}

func actionForRoute(method, route string) string {
	switch {
	case strings.Contains(route, "/agent/previews/"):
		return "agent_rule_confirm"
	case strings.Contains(route, "/agent/command"):
		return "agent_command"
	case strings.Contains(route, "/cmd") || strings.Contains(route, "/command"):
		return "device_command"
	case strings.Contains(route, "/fault"):
		return "fault_injection"
	case strings.Contains(route, "/scenes/") && (strings.Contains(route, "/trigger") || strings.Contains(route, "/activate")):
		return "scene_activate"
	case strings.Contains(route, "/furniture/import"):
		return "furniture_import"
	case strings.Contains(route, "/nl/command"):
		return "nl_command"
	case strings.Contains(route, "/confirmations/"):
		return "confirmation"
	case strings.Contains(route, "/suggestions/") && strings.Contains(route, "/action"):
		return "suggestion_action"
	case strings.Contains(route, "/butler/mine"):
		return "habit_mine"
	default:
		return "http_" + strings.ToLower(method)
	}
}

func respond(c *gin.Context, value any, err error) {
	if err != nil {
		respondError(c, err)
		return
	}
	c.JSON(http.StatusOK, value)
}

func respondError(c *gin.Context, err error) {
	status := errorStatus(err)
	if status == http.StatusInternalServerError {
		log.Printf("request failed: %v", err)
	}
	c.JSON(status, gin.H{"error": err.Error()})
}

func errorStatus(err error) int {
	switch {
	case errors.Is(err, control.ErrInvalid):
		return http.StatusBadRequest
	case errors.Is(err, control.ErrForbidden):
		return http.StatusForbidden
	case errors.Is(err, control.ErrNotFound):
		return http.StatusNotFound
	case errors.Is(err, control.ErrConflict):
		return http.StatusConflict
	case errors.Is(err, control.ErrTimeout):
		return http.StatusGatewayTimeout
	case errors.Is(err, control.ErrOffline):
		return http.StatusServiceUnavailable
	default:
		return http.StatusInternalServerError
	}
}

func bad(c *gin.Context, err error) { c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()}) }

func parseUint(c *gin.Context, name string) (uint, bool) {
	value, err := strconv.ParseUint(c.Param(name), 10, 64)
	if err != nil || value == 0 {
		bad(c, errors.New("无效的 ID"))
		return 0, false
	}
	return uint(value), true
}
