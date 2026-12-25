package model

// DashboardSummaryDTO is the read-only aggregate returned by GET /api/dashboard/summary.
type DashboardSummaryDTO struct {
	GeneratedAt string              `json:"generatedAt"`
	User        DashboardUserDTO    `json:"user"`
	Home        DashboardHomeDTO    `json:"home"`
	Rooms       []DashboardRoomDTO  `json:"rooms"`
	Mode        DashboardModeDTO    `json:"mode"`
	Devices     DashboardDevicesDTO `json:"devices"`
	Alerts      []DashboardAlertDTO `json:"alerts"`
	Scenes      []DashboardSceneDTO `json:"scenes"`
}

type DashboardUserDTO struct {
	Username string `json:"username"`
	Role     string `json:"role"`
}

type DashboardHomeDTO struct {
	RoomCount         int      `json:"roomCount"`
	DeviceCount       int      `json:"deviceCount"`
	OnlineCount       int      `json:"onlineCount"`
	ActiveDeviceCount int      `json:"activeDeviceCount"`
	OfflineCount      int      `json:"offlineCount"`
	TemperatureAvg    *float64 `json:"temperatureAvg"`
	HumidityAvg       *float64 `json:"humidityAvg"`
	OccupancyRooms    int      `json:"occupancyRooms"`
}

type DashboardRoomDTO struct {
	RoomID        string   `json:"roomId"`
	Name          string   `json:"name"`
	Temperature   *float64 `json:"temperature"`
	Humidity      *float64 `json:"humidity"`
	Illuminance   *float64 `json:"illuminance"`
	Occupied      bool     `json:"occupied"`
	DeviceCount   int      `json:"deviceCount"`
	OnlineCount   int      `json:"onlineCount"`
	ActiveDevices []string `json:"activeDevices"`
	AlertCount    int      `json:"alertCount"`
}

type DashboardModeDTO struct {
	ActiveMode string `json:"activeMode"`
	Label      string `json:"label"`
}

type DashboardDevicesDTO struct {
	ByCategory          map[string]int `json:"byCategory"`
	LightsOn            int            `json:"lightsOn"`
	ACOn                int            `json:"acOn"`
	CurtainsOpen        int            `json:"curtainsOpen"`
	LockSecured         int            `json:"lockSecured"`
	EstimatedPowerWatts float64        `json:"estimatedPowerWatts"`
}

type DashboardAlertDTO struct {
	ID       string `json:"id"`
	Severity string `json:"severity"`
	Title    string `json:"title"`
	Detail   string `json:"detail"`
	RoomID   string `json:"roomId,omitempty"`
}

type DashboardSceneDTO struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Active      bool   `json:"active"`
}

// ActivityItemDTO is one merged timeline entry from operation logs or scene executions.
type ActivityItemDTO struct {
	ID        string `json:"id"`
	Type      string `json:"type"`
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	RoomID    string `json:"roomId,omitempty"`
	DeviceID  string `json:"deviceId,omitempty"`
	Status    string `json:"status"`
	CreatedAt string `json:"createdAt"`
}
