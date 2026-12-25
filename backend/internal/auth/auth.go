package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/hstardawn/smart-home/backend/internal/model"
	"golang.org/x/crypto/bcrypt"
)

const (
	RoleAdmin  = "admin"
	RoleMember = "member"
	RoleGuest  = "guest"
)

var (
	ErrInvalidCredentials = errors.New("用户名或密码错误")
	ErrInvalidToken       = errors.New("无效或已过期的登录凭证")
)

type UserLookup interface {
	FindUserByUsername(context.Context, string) (*model.UserRecord, error)
	FindUserByID(context.Context, uint) (*model.UserRecord, error)
}

type Service struct {
	users  UserLookup
	secret []byte
	ttl    time.Duration
	now    func() time.Time
}

type Claims struct {
	Sub      string `json:"sub"`
	Username string `json:"username"`
	Role     string `json:"role"`
	Iat      int64  `json:"iat"`
	Exp      int64  `json:"exp"`
}

func New(users UserLookup, configuredSecret string) (*Service, error) {
	secret := strings.TrimSpace(configuredSecret)
	if secret == "" {
		raw := make([]byte, 32)
		if _, err := rand.Read(raw); err != nil {
			return nil, err
		}
		secret = base64.RawURLEncoding.EncodeToString(raw)
	} else if len([]byte(secret)) < 32 {
		return nil, errors.New("JWT_SECRET 至少需要 32 字节")
	}
	return &Service{users: users, secret: []byte(secret), ttl: 12 * time.Hour, now: time.Now}, nil
}

func NewWithTTL(users UserLookup, secret string, ttl time.Duration) (*Service, error) {
	s, err := New(users, secret)
	if err != nil {
		return nil, err
	}
	if ttl > 0 {
		s.ttl = ttl
	}
	return s, nil
}

func HashPassword(password string) (string, error) {
	raw, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(raw), err
}

func (s *Service) Login(ctx context.Context, username, password string) (*model.LoginResponse, error) {
	record, err := s.users.FindUserByUsername(ctx, strings.TrimSpace(username))
	if err != nil {
		return nil, ErrInvalidCredentials
	}
	if bcrypt.CompareHashAndPassword([]byte(record.PasswordHash), []byte(password)) != nil {
		return nil, ErrInvalidCredentials
	}
	user := userDTO(record)
	nowTime := s.now().UTC()
	expires := nowTime.Add(s.ttl)
	claims := Claims{Sub: strconv.FormatUint(uint64(user.ID), 10), Username: user.Username, Role: user.Role, Iat: nowTime.Unix(), Exp: expires.Unix()}
	token, err := signToken(claims, s.secret)
	if err != nil {
		return nil, err
	}
	return &model.LoginResponse{Token: token, ExpiresAt: expires.Format(time.RFC3339), User: user}, nil
}

func (s *Service) Authenticate(ctx context.Context, token string) (*model.UserDTO, error) {
	claims, err := verifyToken(token, s.secret, s.now().UTC())
	if err != nil {
		return nil, ErrInvalidToken
	}
	id64, err := strconv.ParseUint(claims.Sub, 10, 64)
	if err != nil || id64 == 0 {
		return nil, ErrInvalidToken
	}
	record, err := s.users.FindUserByID(ctx, uint(id64))
	if err != nil {
		return nil, ErrInvalidToken
	}
	user := userDTO(record)
	if user.Role != claims.Role || user.Username != claims.Username {
		return nil, ErrInvalidToken
	}
	return &user, nil
}

func (s *Service) RequireAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		token := bearerToken(c.GetHeader("Authorization"))
		if token == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": ErrInvalidToken.Error()})
			return
		}
		user, err := s.Authenticate(c.Request.Context(), token)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": ErrInvalidToken.Error()})
			return
		}
		attach(c, *user)
		c.Next()
	}
}

func (s *Service) RequireWSToken() gin.HandlerFunc {
	return func(c *gin.Context) {
		token := c.Query("token")
		if token == "" {
			token = bearerToken(c.GetHeader("Authorization"))
		}
		if token == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "缺少 WebSocket token"})
			return
		}
		user, err := s.Authenticate(c.Request.Context(), token)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": ErrInvalidToken.Error()})
			return
		}
		attach(c, *user)
		c.Next()
	}
}

func RequireRoles(roles ...string) gin.HandlerFunc {
	allowed := make(map[string]bool, len(roles))
	for _, role := range roles {
		allowed[role] = true
	}
	return func(c *gin.Context) {
		user, ok := CurrentUser(c)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
			return
		}
		if !allowed[user.Role] {
			c.Set("auditAction", "permission_denied")
			c.Set("auditDetail", fmt.Sprintf("角色 %s 无权访问 %s", user.Role, c.Request.URL.Path))
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "权限不足"})
			return
		}
		c.Next()
	}
}

func attach(c *gin.Context, user model.UserDTO) {
	c.Set("user", user)
	c.Request = c.Request.WithContext(WithUser(c.Request.Context(), user))
}

type userCtxKey struct{}

func WithUser(ctx context.Context, user model.UserDTO) context.Context {
	return context.WithValue(ctx, userCtxKey{}, user)
}

func UserFromContext(ctx context.Context) (model.UserDTO, bool) {
	user, ok := ctx.Value(userCtxKey{}).(model.UserDTO)
	return user, ok
}

func CurrentUser(c *gin.Context) (model.UserDTO, bool) {
	if ctxUser, ok := UserFromContext(c.Request.Context()); ok {
		return ctxUser, true
	}
	v, ok := c.Get("user")
	if !ok {
		return model.UserDTO{}, false
	}
	user, ok := v.(model.UserDTO)
	return user, ok
}

func IsAdmin(user model.UserDTO) bool  { return user.Role == RoleAdmin }
func IsMember(user model.UserDTO) bool { return user.Role == RoleMember }
func IsGuest(user model.UserDTO) bool  { return user.Role == RoleGuest }

func CanControlDevice(user model.UserDTO, roomID, kind string) bool {
	if user.Role == RoleAdmin || user.Role == RoleMember {
		return true
	}
	if user.Role != RoleGuest {
		return false
	}
	if roomID != "room-living" {
		return false
	}
	return kind == "light" || kind == "curtain"
}

func CanTriggerSensitiveScene(user model.UserDTO, sceneID string) bool {
	if sceneID == "away" || sceneID == "sleep" {
		return user.Role == RoleAdmin || user.Role == RoleMember
	}
	return true
}

// CanAccessRoom applies guest room allow-list filtering. An empty list keeps
// the legacy default of exposing the living room only.
func CanAccessRoom(user model.UserDTO, roomID string) bool {
	if user.Role != RoleGuest {
		return true
	}
	if len(user.AllowedRooms) == 0 {
		return roomID == "room-living"
	}
	for _, allowed := range user.AllowedRooms {
		if allowed == roomID {
			return true
		}
	}
	return false
}

func userDTO(row *model.UserRecord) model.UserDTO {
	dto := model.UserDTO{ID: row.ID, Username: row.Username, Role: row.Role, AllowedRooms: []string{}}
	if len(row.AllowedRooms.JSON) > 0 {
		_ = json.Unmarshal(row.AllowedRooms.JSON, &dto.AllowedRooms)
	}
	return dto
}

func bearerToken(header string) string {
	parts := strings.Fields(header)
	if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		return parts[1]
	}
	return ""
}

func signToken(claims Claims, secret []byte) (string, error) {
	header, _ := json.Marshal(map[string]string{"alg": "HS256", "typ": "JWT"})
	body, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	head := base64.RawURLEncoding.EncodeToString(header)
	payload := base64.RawURLEncoding.EncodeToString(body)
	unsigned := head + "." + payload
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(unsigned))
	signature := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return unsigned + "." + signature, nil
}

func verifyToken(token string, secret []byte, nowTime time.Time) (*Claims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, ErrInvalidToken
	}
	headerRaw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, ErrInvalidToken
	}
	var header struct {
		Alg string `json:"alg"`
		Typ string `json:"typ"`
	}
	if json.Unmarshal(headerRaw, &header) != nil || header.Alg != "HS256" {
		return nil, ErrInvalidToken
	}
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(parts[0] + "." + parts[1]))
	want := mac.Sum(nil)
	got, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !hmac.Equal(got, want) {
		return nil, ErrInvalidToken
	}
	payloadRaw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, ErrInvalidToken
	}
	var claims Claims
	if json.Unmarshal(payloadRaw, &claims) != nil {
		return nil, ErrInvalidToken
	}
	if claims.Exp <= nowTime.Unix() || claims.Sub == "" {
		return nil, ErrInvalidToken
	}
	return &claims, nil
}
