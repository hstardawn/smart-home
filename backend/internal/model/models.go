package model

import (
	"encoding/json"
	"time"
)

// ---------- Shared API DTOs ----------

type Capability struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Type     string   `json:"type"`
	Writable bool     `json:"writable"`
	Unit     *string  `json:"unit,omitempty"`
	Min      *float64 `json:"min,omitempty"`
	Max      *float64 `json:"max,omitempty"`
	Step     *float64 `json:"step,omitempty"`
	Options  []Option `json:"options,omitempty"`
}

type Option struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type ManualOverride struct {
	CapabilityKey string  `json:"capabilityKey"`
	Active        bool    `json:"active"`
	ExpiresAt     string  `json:"expiresAt"`
	Reason        *string `json:"reason,omitempty"`
}

type UserDTO struct {
	ID           uint     `json:"id"`
	Username     string   `json:"username"`
	Role         string   `json:"role"`
	AllowedRooms []string `json:"allowedRooms"`
}

type LoginRequest struct {
	Username string `json:"username" binding:"required"`
	Password string `json:"password" binding:"required"`
}

type LoginResponse struct {
	Token     string  `json:"token"`
	ExpiresAt string  `json:"expiresAt"`
	User      UserDTO `json:"user"`
}

type FloorplanDTO struct {
	SchemaVersion    int               `json:"schemaVersion"`
	FloorplanVersion int               `json:"floorplanVersion"`
	Unit             string            `json:"unit"`
	UpdatedAt        string            `json:"updatedAt,omitempty"`
	Rooms            []json.RawMessage `json:"rooms"`
	Walls            []json.RawMessage `json:"walls"`
	Furniture        []json.RawMessage `json:"furniture"`
}

type RoomDTO struct {
	ID     string     `json:"id"`
	Name   string     `json:"name"`
	Color  string     `json:"color,omitempty"`
	Bounds RoomBounds `json:"bounds"`
}

type RoomBounds struct {
	MinX float64 `json:"minX"`
	MaxX float64 `json:"maxX"`
	MinZ float64 `json:"minZ"`
	MaxZ float64 `json:"maxZ"`
}

type FurnitureDTO struct {
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	Category   string    `json:"category"`
	RoomID     string    `json:"roomId"`
	DeviceID   *string   `json:"deviceId,omitempty"`
	Position   []float64 `json:"position"`
	RotationY  float64   `json:"rotationY"`
	Dimensions []float64 `json:"dimensions"`
	Notes      string    `json:"notes,omitempty"`
}

type DeviceTypeDTO struct {
	ID                uint         `json:"id,omitempty"`
	Code              string       `json:"code"`
	Name              string       `json:"name"`
	Category          string       `json:"category"`
	Icon              string       `json:"icon,omitempty"`
	ModelKey          string       `json:"modelKey,omitempty"`
	DefaultWidth      float64      `json:"defaultWidth,omitempty"`
	DefaultHeight     float64      `json:"defaultHeight,omitempty"`
	DefaultDepth      float64      `json:"defaultDepth,omitempty"`
	DefaultDimensions []float64    `json:"defaultDimensions,omitempty"`
	Capabilities      []Capability `json:"capabilities"`
}

type DeviceDTO struct {
	DeviceID        string           `json:"deviceId"`
	Name            string           `json:"name"`
	DeviceType      string           `json:"deviceType"`
	RoomID          string           `json:"roomId"`
	Online          bool             `json:"online"`
	StateVersion    int64            `json:"stateVersion"`
	UpdatedAt       string           `json:"updatedAt"`
	State           map[string]any   `json:"state"`
	Capabilities    []Capability     `json:"capabilities"`
	ManualOverrides []ManualOverride `json:"manualOverrides"`
	FaultMode       string           `json:"-"`
	FaultRemaining  int              `json:"-"`
}

type DeviceSnapshot struct {
	SnapshotVersion int64       `json:"snapshotVersion"`
	GeneratedAt     string      `json:"generatedAt"`
	Devices         []DeviceDTO `json:"devices"`
}

type DeviceCommandRequest struct {
	RequestID     string `json:"requestId"`
	DeviceID      string `json:"deviceId"`
	CapabilityKey string `json:"capabilityKey"`
	Value         any    `json:"value"`
	Source        string `json:"source,omitempty"`
}

type DeviceCommandResponse struct {
	RequestID       string           `json:"requestId"`
	DeviceID        string           `json:"deviceId"`
	Accepted        bool             `json:"accepted"`
	Status          string           `json:"status,omitempty"`
	RetryCount      int              `json:"retryCount,omitempty"`
	Source          string           `json:"source,omitempty"`
	StateVersion    *int64           `json:"stateVersion,omitempty"`
	State           map[string]any   `json:"state,omitempty"`
	UpdatedAt       string           `json:"updatedAt,omitempty"`
	ManualOverrides []ManualOverride `json:"manualOverrides,omitempty"`
	Error           string           `json:"error,omitempty"`
}

type HistoryPoint struct {
	Timestamp string  `json:"timestamp"`
	Value     float64 `json:"value"`
	MetricKey string  `json:"metricKey"`
	Unit      string  `json:"unit,omitempty"`
}

type DeviceHistoryResponse struct {
	DeviceID    string         `json:"deviceId"`
	MetricKey   string         `json:"metricKey"`
	MetricLabel string         `json:"metricLabel"`
	Unit        string         `json:"unit"`
	Points      []HistoryPoint `json:"points"`
}

type WsDelta struct {
	Type            string           `json:"type"`
	DeviceID        string           `json:"deviceId"`
	RoomID          string           `json:"roomId,omitempty"`
	StateVersion    int64            `json:"stateVersion"`
	UpdatedAt       string           `json:"updatedAt"`
	Online          *bool            `json:"online,omitempty"`
	Patch           map[string]any   `json:"patch"`
	ManualOverrides []ManualOverride `json:"manualOverrides,omitempty"`
}

type WsSnapshot struct {
	Type            string      `json:"type"`
	SnapshotVersion int64       `json:"snapshotVersion"`
	GeneratedAt     string      `json:"generatedAt"`
	Devices         []DeviceDTO `json:"devices"`
}

// ---------- F5 scenes ----------

type SceneAction struct {
	DeviceID      string         `json:"deviceId"`
	CapabilityKey string         `json:"capabilityKey,omitempty"`
	Value         any            `json:"value,omitempty"`
	Patch         map[string]any `json:"patch,omitempty"`
	DelayMs       int64          `json:"delayMs,omitempty"`
}

type SceneDTO struct {
	ID          string         `json:"id"`
	SceneID     string         `json:"sceneId"`
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Actions     []SceneAction  `json:"actions"`
	Condition   map[string]any `json:"condition,omitempty"`
	UpdatedAt   string         `json:"updatedAt,omitempty"`
}

type SceneActionExecutionDTO struct {
	ID          uint           `json:"id"`
	ActionIndex int            `json:"actionIndex"`
	DeviceID    string         `json:"deviceId"`
	Patch       map[string]any `json:"patch"`
	DelayMs     int64          `json:"delayMs"`
	Status      string         `json:"status"`
	Attempts    int            `json:"attempts"`
	Error       string         `json:"error,omitempty"`
	DueAt       string         `json:"dueAt"`
	StartedAt   string         `json:"startedAt,omitempty"`
	FinishedAt  string         `json:"finishedAt,omitempty"`
}

type SceneExecutionDTO struct {
	ID                 uint                      `json:"id"`
	ExecutionID        uint                      `json:"executionId"`
	SceneID            string                    `json:"sceneId"`
	Status             string                    `json:"status"`
	Progress           int                       `json:"progress"`
	CurrentActionIndex int                       `json:"currentActionIndex,omitempty"`
	CurrentAction      string                    `json:"currentAction,omitempty"`
	Explanation        string                    `json:"explanation"`
	TotalActions       int                       `json:"totalActions"`
	Completed          int                       `json:"completed"`
	Failed             int                       `json:"failed"`
	Failures           []string                  `json:"failures,omitempty"`
	StartedAt          string                    `json:"startedAt"`
	FinishedAt         string                    `json:"finishedAt,omitempty"`
	Actions            []SceneActionExecutionDTO `json:"actions"`
}

// ---------- E1 environment / config ----------

type EnvironmentReadingDTO struct {
	RoomID        string  `json:"roomId"`
	Temperature   float64 `json:"temperature"`
	Humidity      float64 `json:"humidity"`
	Illuminance   float64 `json:"illuminance"`
	Presence      bool    `json:"presence"`
	Occupancy     bool    `json:"occupancy"`
	PresenceSince string  `json:"presenceSince,omitempty"`
	SensorOnline  bool    `json:"sensorOnline"`
	SensorStatus  string  `json:"sensorStatus"`
	UpdatedAt     string  `json:"updatedAt"`
}

type StrategyConfigDTO struct {
	LowIlluminance          float64 `json:"lowIlluminance"`
	IlluminanceLow          float64 `json:"illuminanceLow,omitempty"`
	IlluminanceHysteresis   float64 `json:"illuminanceHysteresis"`
	LightBrightness         float64 `json:"lightBrightness"`
	LightColorTemp          float64 `json:"lightColorTemp"`
	HighHumidity            float64 `json:"highHumidity"`
	HumidityHigh            float64 `json:"humidityHigh,omitempty"`
	HumidityHysteresis      float64 `json:"humidityHysteresis"`
	DehumidifyHumidity      float64 `json:"dehumidifyHumidity"`
	ManualOverrideMinutes   int     `json:"manualOverrideMinutes"`
	PresenceTimeoutMinutes  int     `json:"presenceTimeoutMinutes"`
	UnoccupiedOffMinutes    int     `json:"unoccupiedOffMinutes,omitempty"`
	SafetyMaxTemp           float64 `json:"safetyMaxTemp"`
	SafetyMaxHumidity       float64 `json:"safetyMaxHumidity"`
	ActiveMode              string  `json:"activeMode"`
	TargetUpdateMinutes     int     `json:"targetUpdateMinutes"`
	MinCompressorOnMinutes  int     `json:"minCompressorOnMinutes"`
	MinCompressorOffMinutes int     `json:"minCompressorOffMinutes"`
	SummerTargetTemp        float64 `json:"summerTargetTemp"`
	WinterTargetTemp        float64 `json:"winterTargetTemp"`
	TransitionTargetTemp    float64 `json:"transitionTargetTemp"`
	Hysteresis              float64 `json:"hysteresis"`
	AwaySuppressLighting    bool    `json:"awaySuppressLighting"`
	UpdatedAt               string  `json:"updatedAt,omitempty"`
}

func DefaultStrategyConfig() StrategyConfigDTO {
	return StrategyConfigDTO{
		LowIlluminance: 120, IlluminanceLow: 120, IlluminanceHysteresis: 40, LightBrightness: 70, LightColorTemp: 3500,
		HighHumidity: 70, HumidityHigh: 70, HumidityHysteresis: 8, DehumidifyHumidity: 50,
		ManualOverrideMinutes: 30, PresenceTimeoutMinutes: 15, UnoccupiedOffMinutes: 15,
		SafetyMaxTemp: 38, SafetyMaxHumidity: 90, ActiveMode: "home",
		TargetUpdateMinutes: 10, MinCompressorOnMinutes: 5, MinCompressorOffMinutes: 3,
		SummerTargetTemp: 26, WinterTargetTemp: 20, TransitionTargetTemp: 24,
		Hysteresis: 1, AwaySuppressLighting: true,
	}
}

// ---------- E3 NL / confirmations ----------

type AmbiguityOption struct {
	OptionID    string `json:"optionId"`
	Label       string `json:"label"`
	Description string `json:"description"`
	CommandText string `json:"commandText"`
}

type HighRiskConfirmationPayload struct {
	ConfirmationToken string   `json:"confirmationToken"`
	RiskLevel         string   `json:"riskLevel"`
	Title             string   `json:"title"`
	Description       string   `json:"description"`
	AffectedDevices   []string `json:"affectedDevices"`
	ExpiresAt         string   `json:"expiresAt"`
}

type NLCommandResponse struct {
	RequestID        string                       `json:"requestId"`
	SessionID        string                       `json:"sessionId,omitempty"`
	Status           string                       `json:"status"`
	Summary          string                       `json:"summary"`
	Explanation      string                       `json:"explanation"`
	AmbiguityOptions []AmbiguityOption            `json:"ambiguityOptions,omitempty"`
	Confirmation     *HighRiskConfirmationPayload `json:"confirmation,omitempty"`
	Parsed           *ParsedIntent                `json:"parsed,omitempty"`
}

type ParsedIntent struct {
	Room      string `json:"room,omitempty"`
	Device    string `json:"device,omitempty"`
	Action    string `json:"action,omitempty"`
	Parameter any    `json:"parameter,omitempty"`
}

type AgentToolCall struct {
	Name      string         `json:"name"`
	Arguments map[string]any `json:"arguments,omitempty"`
	Summary   string         `json:"summary"`
}

type AgentRulePreview struct {
	PreviewToken string            `json:"previewToken,omitempty"`
	Kind         string            `json:"kind"`
	Title        string            `json:"title"`
	Summary      string            `json:"summary"`
	Lines        []string          `json:"lines"`
	Rule         AutomationRuleDTO `json:"rule"`
	ToolCalls    []AgentToolCall   `json:"toolCalls,omitempty"`
	Warnings     []string          `json:"warnings,omitempty"`
	ExpiresAt    string            `json:"expiresAt,omitempty"`
}

type AgentCommandResponse struct {
	RequestID   string             `json:"requestId"`
	SessionID   string             `json:"sessionId,omitempty"`
	Status      string             `json:"status"`
	Summary     string             `json:"summary"`
	Explanation string             `json:"explanation"`
	ToolCalls   []AgentToolCall    `json:"toolCalls,omitempty"`
	Preview     *AgentRulePreview  `json:"preview,omitempty"`
	Rule        *AutomationRuleDTO `json:"rule,omitempty"`
}

type AgentPreviewPayload struct {
	Title     string            `json:"title"`
	Summary   string            `json:"summary"`
	Lines     []string          `json:"lines"`
	Rule      AutomationRuleDTO `json:"rule"`
	ToolCalls []AgentToolCall   `json:"toolCalls,omitempty"`
	Warnings  []string          `json:"warnings,omitempty"`
}

type AgentPreviewRecord struct {
	Token      string     `gorm:"primaryKey;size:128"`
	UserID     uint       `gorm:"index;not null"`
	Kind       string     `gorm:"size:32;not null"`
	Payload    JSON       `gorm:"not null"`
	ExpiresAt  time.Time  `gorm:"index;not null"`
	ConsumedAt *time.Time `gorm:"index"`
	CreatedAt  time.Time
}

func (AgentPreviewRecord) TableName() string { return "agent_previews" }

// ---------- E4 habits / automations ----------

type HabitSuggestionCard struct {
	ID              string  `json:"id"`
	Title           string  `json:"title"`
	Description     string  `json:"description"`
	Rationale       string  `json:"rationale"`
	Confidence      float64 `json:"confidence"`
	CoverageRate    float64 `json:"coverageRate,omitempty"`
	Coverage        float64 `json:"coverage,omitempty"`
	HitDays         int     `json:"hitDays,omitempty"`
	ObservationDays int     `json:"observationDays,omitempty"`
	Status          string  `json:"status"`
	CreatedAt       string  `json:"createdAt"`
}

type AutomationRuleDTO struct {
	ID            uint          `json:"id"`
	UserID        uint          `json:"userId"`
	Name          string        `json:"name"`
	Description   string        `json:"description,omitempty"`
	Enabled       bool          `json:"enabled"`
	DeviceID      string        `json:"deviceId"`
	CapabilityKey string        `json:"capabilityKey"`
	Value         any           `json:"value"`
	Actions       []SceneAction `json:"actions,omitempty"`
	TriggerTime   string        `json:"triggerTime"`
	Trigger       string        `json:"trigger,omitempty"`
	DaysOfWeek    string        `json:"daysOfWeek,omitempty"`
	Source        string        `json:"source,omitempty"`
	SuggestionID  string        `json:"suggestionId,omitempty"`
	LastFiredOn   string        `json:"lastFiredOn,omitempty"`
	CreatedAt     string        `json:"createdAt,omitempty"`
	UpdatedAt     string        `json:"updatedAt,omitempty"`
}

// ---------- GORM records ----------

type UserRecord struct {
	ID           uint   `gorm:"primaryKey"`
	Username     string `gorm:"size:64;uniqueIndex;not null"`
	PasswordHash string `gorm:"size:255;not null"`
	Role         string `gorm:"size:32;index;not null"`
	AllowedRooms JSON   `gorm:"not null"`
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

func (UserRecord) TableName() string { return "users" }

type DeviceTypeRecord struct {
	ID            uint   `gorm:"primaryKey"`
	Code          string `gorm:"size:64;uniqueIndex;not null"`
	Name          string `gorm:"size:128;not null"`
	Category      string `gorm:"size:64;index;not null"`
	Icon          string `gorm:"size:128"`
	ModelKey      string `gorm:"size:128"`
	DefaultWidth  float64
	DefaultHeight float64
	DefaultDepth  float64
	Capabilities  JSON `gorm:"not null"`
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

func (DeviceTypeRecord) TableName() string { return "device_types" }

type FloorplanRecord struct {
	ID               uint   `gorm:"primaryKey"`
	SchemaVersion    int    `gorm:"not null"`
	FloorplanVersion int    `gorm:"not null"`
	Unit             string `gorm:"size:16;not null"`
	LayoutData       JSON   `gorm:"not null"`
	UpdatedAt        time.Time
}

func (FloorplanRecord) TableName() string { return "floorplans" }

type DeviceRecord struct {
	DeviceID        string `gorm:"primaryKey;size:128"`
	Name            string `gorm:"size:128;not null"`
	DeviceType      string `gorm:"size:128;not null"`
	RoomID          string `gorm:"size:128;index;not null"`
	Online          bool   `gorm:"not null"`
	StateVersion    int64  `gorm:"not null;default:1"`
	State           JSON   `gorm:"not null"`
	Capabilities    JSON   `gorm:"not null"`
	ManualOverrides JSON   `gorm:"not null"`
	FaultMode       string `gorm:"size:16;not null;default:'none'"`
	FaultRemaining  int    `gorm:"not null;default:0"`
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

func (DeviceRecord) TableName() string { return "devices" }

type DeviceHistoryRecord struct {
	ID         uint      `gorm:"primaryKey"`
	DeviceID   string    `gorm:"size:128;index;not null"`
	MetricKey  string    `gorm:"size:64;not null"`
	Value      float64   `gorm:"not null"`
	Unit       string    `gorm:"size:32"`
	RecordedAt time.Time `gorm:"index;not null"`
}

func (DeviceHistoryRecord) TableName() string { return "device_histories" }

type DeviceCommandRecord struct {
	RequestID     string `gorm:"primaryKey;size:128"`
	DeviceID      string `gorm:"size:128;index;not null"`
	CapabilityKey string `gorm:"size:128;not null"`
	Value         JSON   `gorm:"not null"`
	Source        string `gorm:"size:32;not null;default:'manual'"`
	Status        string `gorm:"size:32;index;not null"`
	RetryCount    int    `gorm:"not null;default:0"`
	Error         string `gorm:"type:text"`
	Response      JSON
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

func (DeviceCommandRecord) TableName() string { return "device_commands" }

type SceneRecord struct {
	ID          string `gorm:"primaryKey;size:128"`
	Name        string `gorm:"size:128;not null"`
	Description string `gorm:"type:text"`
	Actions     JSON   `gorm:"not null"`
	Condition   JSON
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

func (SceneRecord) TableName() string { return "scenes" }

type SceneExecutionRecord struct {
	ID               uint   `gorm:"primaryKey"`
	SceneID          string `gorm:"size:128;index;not null"`
	UserID           uint   `gorm:"index"`
	Status           string `gorm:"size:32;index;not null"`
	Detail           JSON
	Explanation      string    `gorm:"type:text"`
	TotalActions     int       `gorm:"not null;default:0"`
	CompletedActions int       `gorm:"not null;default:0"`
	FailedActions    int       `gorm:"not null;default:0"`
	StartedAt        time.Time `gorm:"not null"`
	FinishedAt       *time.Time
}

func (SceneExecutionRecord) TableName() string { return "scene_executions" }

type SceneActionExecutionRecord struct {
	ID          uint      `gorm:"primaryKey"`
	ExecutionID uint      `gorm:"index;not null"`
	ActionIndex int       `gorm:"not null"`
	DeviceID    string    `gorm:"size:128;index;not null"`
	Patch       JSON      `gorm:"not null"`
	DelayMs     int64     `gorm:"not null;default:0"`
	Status      string    `gorm:"size:32;index;not null"`
	Attempts    int       `gorm:"not null;default:0"`
	Error       string    `gorm:"type:text"`
	DueAt       time.Time `gorm:"index;not null"`
	StartedAt   *time.Time
	FinishedAt  *time.Time
}

func (SceneActionExecutionRecord) TableName() string { return "scene_action_executions" }

type EnvironmentReadingRecord struct {
	ID            uint    `gorm:"primaryKey"`
	RoomID        string  `gorm:"size:128;index;not null"`
	Temperature   float64 `gorm:"not null"`
	Humidity      float64 `gorm:"not null"`
	Illuminance   float64 `gorm:"not null"`
	Presence      bool    `gorm:"not null"`
	PresenceSince *time.Time
	SensorOnline  bool      `gorm:"not null"`
	SensorStatus  string    `gorm:"size:32;not null"`
	UpdatedAt     time.Time `gorm:"index;not null"`
}

func (EnvironmentReadingRecord) TableName() string { return "environment_readings" }

type StrategyConfigRecord struct {
	ID                      uint    `gorm:"primaryKey"`
	LowIlluminance          float64 `gorm:"not null;default:120"`
	IlluminanceHysteresis   float64 `gorm:"not null;default:40"`
	LightBrightness         float64 `gorm:"not null;default:70"`
	LightColorTemp          float64 `gorm:"not null;default:3500"`
	HighHumidity            float64 `gorm:"not null;default:70"`
	HumidityHysteresis      float64 `gorm:"not null;default:8"`
	DehumidifyHumidity      float64 `gorm:"not null;default:50"`
	ManualOverrideMinutes   int     `gorm:"not null;default:30"`
	PresenceTimeoutMinutes  int     `gorm:"not null;default:15"`
	SafetyMaxTemp           float64 `gorm:"not null;default:38"`
	SafetyMaxHumidity       float64 `gorm:"not null;default:90"`
	ActiveMode              string  `gorm:"size:32;not null;default:home"`
	TargetUpdateMinutes     int     `gorm:"not null;default:10"`
	MinCompressorOnMinutes  int     `gorm:"not null;default:5"`
	MinCompressorOffMinutes int     `gorm:"not null;default:3"`
	SummerTargetTemp        float64 `gorm:"not null;default:26"`
	WinterTargetTemp        float64 `gorm:"not null;default:20"`
	TransitionTargetTemp    float64 `gorm:"not null;default:24"`
	Hysteresis              float64 `gorm:"not null;default:1"`
	AwaySuppressLighting    bool    `gorm:"not null;default:true"`
	UpdatedAt               time.Time
}

func (StrategyConfigRecord) TableName() string { return "strategy_configs" }

type AutomationRuleRecord struct {
	ID            uint   `gorm:"primaryKey"`
	UserID        uint   `gorm:"index;not null"`
	Name          string `gorm:"size:160;not null"`
	Description   string `gorm:"type:text"`
	Enabled       bool   `gorm:"not null"`
	DeviceID      string `gorm:"size:128;index;not null"`
	CapabilityKey string `gorm:"size:128;not null"`
	Value         JSON   `gorm:"not null"`
	Actions       JSON
	TriggerTime   string `gorm:"size:16;not null"`
	Trigger       string `gorm:"size:64"`
	DaysOfWeek    string `gorm:"size:64"`
	Source        string `gorm:"size:32"`
	SuggestionID  string `gorm:"size:128;index"`
	LastFiredOn   string `gorm:"size:16"`
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

func (AutomationRuleRecord) TableName() string { return "automation_rules" }

type HabitSuggestionRecord struct {
	ID                string  `gorm:"primaryKey;size:128"`
	UserID            uint    `gorm:"uniqueIndex:idx_habit_user_pattern;index;not null"`
	PatternKey        string  `gorm:"size:255;uniqueIndex:idx_habit_user_pattern;not null"`
	DeviceID          string  `gorm:"size:128;index;not null"`
	DeviceName        string  `gorm:"size:128"`
	CapabilityKey     string  `gorm:"size:128;not null"`
	Value             JSON    `gorm:"not null"`
	Title             string  `gorm:"size:255;not null"`
	Description       string  `gorm:"type:text"`
	Rationale         string  `gorm:"type:text"`
	Confidence        float64 `gorm:"not null"`
	CoverageRate      float64 `gorm:"not null"`
	HitDays           int     `gorm:"not null"`
	ObservationDays   int     `gorm:"not null"`
	WindowStartMinute int     `gorm:"not null"`
	Status            string  `gorm:"size:32;index;not null"`
	DismissedAt       *time.Time
	AcceptedAt        *time.Time
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

func (HabitSuggestionRecord) TableName() string { return "habit_suggestions" }

type OperationLogRecord struct {
	ID            uint   `gorm:"primaryKey"`
	UserID        uint   `gorm:"index"`
	Username      string `gorm:"size:64"`
	Method        string `gorm:"size:16"`
	Path          string `gorm:"size:255"`
	Action        string `gorm:"size:128;index"`
	DeviceID      string `gorm:"size:128;index"`
	DeviceName    string `gorm:"size:128"`
	CapabilityKey string `gorm:"size:128"`
	Value         JSON
	HTTPStatus    int
	Success       bool
	RequestID     string    `gorm:"size:128"`
	Detail        string    `gorm:"type:text"`
	CreatedAt     time.Time `gorm:"index;not null"`
}

func (OperationLogRecord) TableName() string { return "operation_logs" }

type NLSessionRecord struct {
	ID            string `gorm:"primaryKey;size:128"`
	UserID        uint   `gorm:"primaryKey;autoIncrement:false;index;not null"`
	RoomID        string `gorm:"size:128"`
	DeviceID      string `gorm:"size:128"`
	LastAction    string `gorm:"size:128"`
	LastParameter JSON
	ExpiresAt     time.Time `gorm:"index"`
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

func (NLSessionRecord) TableName() string { return "nl_sessions" }

type NLSessionDTO struct {
	ID            string
	UserID        uint
	RoomID        string
	DeviceID      string
	LastAction    string
	LastParameter any
	ExpiresAt     time.Time
}

type ConfirmationRecord struct {
	Token       string     `gorm:"primaryKey;size:128"`
	UserID      uint       `gorm:"index;not null"`
	DeviceID    string     `gorm:"size:128;not null"`
	Patch       JSON       `gorm:"not null"`
	Summary     string     `gorm:"type:text"`
	Explanation string     `gorm:"type:text"`
	ExpiresAt   time.Time  `gorm:"index;not null"`
	ConsumedAt  *time.Time `gorm:"index"`
	CreatedAt   time.Time
}

func (ConfirmationRecord) TableName() string { return "confirmations" }

type CommandExecutionResult struct {
	Device      *DeviceDTO
	Response    *DeviceCommandResponse
	Duplicate   bool
	FailureMode string
}
