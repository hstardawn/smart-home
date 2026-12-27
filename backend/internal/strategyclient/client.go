// Package strategyclient calls the optional internal FastAPI strategy and Agent sidecar.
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

const (
	defaultTimeout      = 3 * time.Second
	defaultAgentTimeout = 30 * time.Second
)

type UserContext struct {
	UserID         string   `json:"user_id"`
	Role           string   `json:"role"`
	AllowedRoomIDs []string `json:"allowed_room_ids"`
}

type Capability struct {
	Key      string   `json:"key"`
	Label    string   `json:"label,omitempty"`
	Unit     string   `json:"unit,omitempty"`
	Writable bool     `json:"writable"`
	Type     string   `json:"type"`
	Min      *float64 `json:"min,omitempty"`
	Max      *float64 `json:"max,omitempty"`
	Step     *float64 `json:"step,omitempty"`
	Options  []string `json:"options,omitempty"`
}

type Device struct {
	DeviceID        string           `json:"device_id"`
	Name            string           `json:"name"`
	DeviceType      string           `json:"device_type"`
	DisplayType     string           `json:"display_type,omitempty"`
	RoomID          string           `json:"room_id"`
	RoomName        string           `json:"room_name"`
	Online          bool             `json:"online"`
	Capabilities    []Capability     `json:"capabilities"`
	State           map[string]any   `json:"state"`
	ManualOverrides []map[string]any `json:"manual_overrides,omitempty"`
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

type AgentHomeContext struct {
	Rooms         []Room                    `json:"rooms"`
	Devices       []Device                  `json:"devices"`
	Config        map[string]any            `json:"config,omitempty"`
	Furniture     []map[string]any          `json:"furniture,omitempty"`
	Environment   []map[string]any          `json:"environment,omitempty"`
	Scenes        []map[string]any          `json:"scenes,omitempty"`
	Automations   []map[string]any          `json:"automations,omitempty"`
	Suggestions   []map[string]any          `json:"suggestions,omitempty"`
	Activity      []map[string]any          `json:"activity,omitempty"`
	OperationLogs []map[string]any          `json:"operation_logs,omitempty"`
	History       map[string]map[string]any `json:"history,omitempty"`
	Dashboard     map[string]any            `json:"dashboard,omitempty"`
}

type AgentRunRequest struct {
	Text      string           `json:"text"`
	SessionID string           `json:"session_id"`
	User      UserContext      `json:"user"`
	Home      AgentHomeContext `json:"home"`
	Now       string           `json:"now,omitempty"`
}

type AgentToolCall struct {
	Name      string         `json:"name"`
	Arguments map[string]any `json:"arguments,omitempty"`
	Summary   string         `json:"summary"`
}

type AgentRulePreview struct {
	Kind      string          `json:"kind"`
	Title     string          `json:"title"`
	Summary   string          `json:"summary"`
	Lines     []string        `json:"lines"`
	Rule      json.RawMessage `json:"rule"`
	ToolCalls []AgentToolCall `json:"toolCalls,omitempty"`
	Warnings  []string        `json:"warnings,omitempty"`
}

type AgentRunResponse struct {
	Status      string            `json:"status"`
	Summary     string            `json:"summary"`
	Explanation string            `json:"explanation"`
	ToolCalls   []AgentToolCall   `json:"toolCalls,omitempty"`
	Preview     *AgentRulePreview `json:"preview,omitempty"`
}

type Client struct {
	baseURL     string
	token       string
	httpClient  *http.Client
	agentClient *http.Client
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
		httpClient:  &http.Client{Timeout: timeout},
		agentClient: &http.Client{Timeout: defaultAgentTimeout},
	}
}

func (c *Client) SetAgentTimeout(timeout time.Duration) {
	if c != nil && timeout > 0 {
		c.agentClient.Timeout = timeout
	}
}

func (c *Client) ParseNL(ctx context.Context, payload NLParseRequest) (*NLParseResponse, error) {
	if c == nil {
		return nil, errors.New("strategy service is not configured")
	}
	var out NLParseResponse
	if err := c.postJSON(ctx, c.httpClient, "/internal/v1/nl/parse", payload, &out); err != nil {
		return nil, err
	}
	if strings.TrimSpace(out.Status) == "" {
		return nil, errors.New("strategy service returned an empty status")
	}
	return &out, nil
}

func (c *Client) RunAgent(ctx context.Context, payload AgentRunRequest) (*AgentRunResponse, error) {
	if c == nil {
		return nil, errors.New("strategy service is not configured")
	}
	var out AgentRunResponse
	if err := c.postJSON(ctx, c.agentClient, "/internal/v1/agent/run", payload, &out); err != nil {
		return nil, err
	}
	if strings.TrimSpace(out.Status) == "" {
		return nil, errors.New("agent service returned an empty status")
	}
	return &out, nil
}

func (c *Client) postJSON(ctx context.Context, httpClient *http.Client, path string, payload any, out any) error {
	if c == nil || c.baseURL == "" || httpClient == nil {
		return errors.New("strategy service is not configured")
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode strategy request: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("build strategy request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if c.token != "" {
		req.Header.Set("X-Internal-Token", c.token)
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("call strategy service: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("read strategy response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		detail := strings.TrimSpace(string(raw))
		if len(detail) > 512 {
			detail = detail[:512]
		}
		return fmt.Errorf("strategy service status %d: %s", resp.StatusCode, detail)
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("decode strategy response: %w", err)
	}
	return nil
}
