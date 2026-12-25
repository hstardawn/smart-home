package auth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

type memoryUsers map[string]*model.UserRecord

func (m memoryUsers) FindUserByUsername(_ context.Context, username string) (*model.UserRecord, error) {
	if user, ok := m[username]; ok {
		return user, nil
	}
	return nil, errors.New("not found")
}

func (m memoryUsers) FindUserByID(_ context.Context, id uint) (*model.UserRecord, error) {
	for _, user := range m {
		if user.ID == id {
			return user, nil
		}
	}
	return nil, errors.New("not found")
}

func TestJWTSecretIsRandomWhenUnsetAndHS256(t *testing.T) {
	hash, err := HashPassword("secret123")
	if err != nil {
		t.Fatal(err)
	}
	repo := memoryUsers{"alice": {ID: 1, Username: "alice", PasswordHash: hash, Role: RoleAdmin, AllowedRooms: model.NewJSON([]string{"room-living"})}}
	first, err := New(repo, "")
	if err != nil {
		t.Fatal(err)
	}
	second, err := New(repo, "")
	if err != nil {
		t.Fatal(err)
	}
	login, err := first.Login(context.Background(), "alice", "secret123")
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(login.Token, ".")
	if len(parts) != 3 {
		t.Fatalf("token is not three JWT parts: %s", login.Token)
	}
	headerRaw, _ := base64.RawURLEncoding.DecodeString(parts[0])
	var header map[string]string
	_ = json.Unmarshal(headerRaw, &header)
	if header["alg"] != "HS256" {
		t.Fatalf("unexpected alg: %v", header)
	}
	if _, err := first.Authenticate(context.Background(), login.Token); err != nil {
		t.Fatalf("own token rejected: %v", err)
	}
	if _, err := second.Authenticate(context.Background(), login.Token); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("random secret was not used: %v", err)
	}
	tampered := login.Token[:len(login.Token)-1] + "x"
	if _, err := first.Authenticate(context.Background(), tampered); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("tampered token accepted: %v", err)
	}
	if _, err := first.Login(context.Background(), "alice", "wrong"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("wrong password error=%v", err)
	}
}

func TestJWTSecretRejectsShortExplicitValue(t *testing.T) {
	repo := memoryUsers{}
	if _, err := New(repo, "short-secret"); err == nil || !strings.Contains(err.Error(), "32") {
		t.Fatalf("short explicit JWT secret should be rejected, got %v", err)
	}
}
