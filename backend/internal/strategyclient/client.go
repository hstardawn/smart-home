// Package strategyclient calls the optional internal FastAPI strategy sidecar.
package strategyclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const defaultTimeout = 3 * time.Second

type UserContext struct {
	UserID         string   `json:"user_id"`
	Role           string   `json:"role"`
	AllowedRoomIDs []string `json:"allowed_room_ids"`
}

type Capability struct {
	Key      string   `json:"key"`
	Writable bool     `json:"writable"`
	Type     string   `json:"type"`
	Min      *float64 `json:"min,omitempty"`
	Max      *float64 `json:"max,omitempty"`
	Step     *float64 `json:"step,omitempty"`
	Options  []string `json:"options,omitempty"`
}

type Device struct {
	DeviceID     string         `json:"device_id"`
	Name         string         `json:"name"`
	DeviceType   string         `json:"device_type"`
	RoomID       string         `json:"room_id"`
	RoomName     string         `json:"room_name"`
	Online       bool           `json:"online"`
	Capabilities []Capability   `json:"capabilities"`
	State        map[string]any `json:"state"`
}

type Room struct {
	RoomID string `json:"room_id"`
	Name   string `json:"name"`
}

type ConversationContext struct {
	DeviceID      string `json:"device_id,omitempty"`
	CapabilityKey string `json:"capability_key,omitempty"`
	Value         any    `json:"value,omitempty"`
}

type NLParseRequest struct {
	Text      string               `json:"text"`
	SessionID string               `json:"session_id"`
	User      UserContext          `json:"user"`
	Devices   []Device             `json:"devices"`
	Rooms     []Room               `json:"rooms,omitempty"`
	Context   *ConversationContext `json:"context,omitempty"`
	Now       string               `json:"now,omitempty"`
}

type Intent struct {
	DeviceID      string  `json:"deviceId"`
	CapabilityKey string  `json:"capabilityKey"`
	Value         any     `json:"value"`
	Priority      int     `json:"priority"`
	Source        string  `json:"source"`
	Reason        string  `json:"reason"`
	DelaySeconds  float64 `json:"delaySeconds"`
}

type AmbiguityOption struct {
	OptionID    string `json:"optionId"`
	Label       string `json:"label"`
	Description string `json:"description"`
	CommandText string `json:"commandText"`
}

type NLParseResponse struct {
	Status               string            `json:"status"`
	Summary              string            `json:"summary"`
	Explanation          string            `json:"explanation"`
	Intents              []Intent          `json:"intents"`
	AmbiguityOptions     []AmbiguityOption `json:"ambiguityOptions"`
	ConfirmationRequired bool              `json:"confirmationRequired"`
	TargetDeviceID       string            `json:"targetDeviceId"`
	TargetCapability     string            `json:"targetCapability"`
	TargetValue          any               `json:"targetValue"`
}

type Client struct {
	baseURL    string
	token      string
	httpClient *http.Client
}

// New returns nil when no internal strategy URL is configured.
func New(baseURL, token string, timeout time.Duration) *Client {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		return nil
	}
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	return &Client{
		baseURL: baseURL, token: strings.TrimSpace(token),
		httpClient: &http.Client{Timeout: timeout},
	}
}

func (c *Client) ParseNL(ctx context.Context, payload NLParseRequest) (*NLParseResponse, error) {
	if c == nil || c.baseURL == "" {
		return nil, errors.New("strategy service is not configured")
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("encode strategy request: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/internal/v1/nl/parse", bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("build strategy request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if c.token != "" {
		req.Header.Set("X-Internal-Token", c.token)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("call strategy service: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, fmt.Errorf("read strategy response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		detail := strings.TrimSpace(string(raw))
		if len(detail) > 512 {
			detail = detail[:512]
		}
		return nil, fmt.Errorf("strategy service status %d: %s", resp.StatusCode, detail)
	}
	var out NLParseResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("decode strategy response: %w", err)
	}
	if strings.TrimSpace(out.Status) == "" {
		return nil, errors.New("strategy service returned an empty status")
	}
	return &out, nil
}
