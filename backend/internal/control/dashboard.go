package control

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

const (
	defaultActivityLimit = 20
	maxActivityLimit     = 100
	guestActivityFetch   = 500
	// estimatedPowerWatts 的估算口径：开启的灯光优先使用设备上报的 powerWatts，
	// 否则按额定 12W × 亮度百分比估算；空调按运行模式估算（制冷/制热 900W、
	// 除湿 180W、送风 60W），关闭状态计 0W。
	defaultLightMaxWatts  = 12.0
	acHeatingCoolingWatts = 900.0
	acDryWatts            = 180.0
	acFanWatts            = 60.0
)

func (s *Service) DashboardSummary(ctx context.Context) (*model.DashboardSummaryDTO, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	plan, err := s.GetFloorplan(ctx)
	if err != nil {
		return nil, err
	}
	rooms, err := decodeRooms(plan.Rooms)
	if err != nil {
		return nil, fmt.Errorf("%w: 户型房间数据无效", ErrInvalid)
	}
	snapshot, err := s.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	readings, err := s.LatestEnvironment(ctx)
	if err != nil {
		return nil, err
	}
	cfg, err := s.config(ctx)
	if err != nil {
		return nil, err
	}
	deviceTypes, err := s.store.ListDeviceTypes(ctx)
	if err != nil {
		return nil, normalize(err)
	}
	scenes, err := s.store.ListScenes(ctx)
	if err != nil {
		return nil, normalize(err)
	}

	visibleRooms := make([]model.RoomDTO, 0, len(rooms))
	roomByID := make(map[string]model.RoomDTO, len(rooms))
	for _, room := range rooms {
		if !auth.CanAccessRoom(actor, room.ID) {
			continue
		}
		visibleRooms = append(visibleRooms, room)
		roomByID[room.ID] = room
	}
	visibleDevices := make([]model.DeviceDTO, 0, len(snapshot.Devices))
	allDevicesByID := make(map[string]model.DeviceDTO, len(snapshot.Devices))
	for _, device := range snapshot.Devices {
		allDevicesByID[device.DeviceID] = device
		if auth.CanAccessRoom(actor, device.RoomID) {
			visibleDevices = append(visibleDevices, device)
		}
	}
	readingByRoom := make(map[string]model.EnvironmentReadingDTO, len(readings))
	for _, reading := range readings {
		if _, visible := roomByID[reading.RoomID]; visible {
			readingByRoom[reading.RoomID] = reading
		}
	}

	alerts := buildDashboardAlerts(visibleRooms, readingByRoom, visibleDevices, cfg)
	alertCountByRoom := make(map[string]int, len(visibleRooms))
	for _, alert := range alerts {
		if alert.RoomID != "" {
			alertCountByRoom[alert.RoomID]++
		}
	}

	typeCategories := deviceTypeCategoryMap(deviceTypes)
	roomDevices := make(map[string][]*model.DeviceDTO, len(visibleRooms))
	for i := range visibleDevices {
		device := &visibleDevices[i]
		if _, visible := roomByID[device.RoomID]; visible {
			roomDevices[device.RoomID] = append(roomDevices[device.RoomID], device)
		}
	}

	roomSummaries := make([]model.DashboardRoomDTO, 0, len(visibleRooms))
	for _, room := range visibleRooms {
		item := model.DashboardRoomDTO{
			RoomID: room.ID, Name: room.Name,
			ActiveDevices: []string{}, AlertCount: alertCountByRoom[room.ID],
		}
		if reading, exists := readingByRoom[room.ID]; exists {
			temp, humidity, illuminance := reading.Temperature, reading.Humidity, reading.Illuminance
			item.Temperature, item.Humidity, item.Illuminance = &temp, &humidity, &illuminance
			item.Occupied = reading.Occupancy
		}
		for _, device := range roomDevices[room.ID] {
			item.DeviceCount++
			if device.Online {
				item.OnlineCount++
			}
			if deviceIsActive(device) {
				item.ActiveDevices = append(item.ActiveDevices, device.DeviceID)
			}
		}
		roomSummaries = append(roomSummaries, item)
	}

	home := model.DashboardHomeDTO{
		RoomCount: len(visibleRooms), DeviceCount: len(visibleDevices),
	}
	var tempSum, humiditySum float64
	var tempCount, humidityCount int
	for _, reading := range readingByRoom {
		tempSum += reading.Temperature
		tempCount++
		humiditySum += reading.Humidity
		humidityCount++
		if reading.Occupancy {
			home.OccupancyRooms++
		}
	}
	if tempCount > 0 {
		avg := roundOneDecimal(tempSum / float64(tempCount))
		home.TemperatureAvg = &avg
	}
	if humidityCount > 0 {
		avg := roundOneDecimal(humiditySum / float64(humidityCount))
		home.HumidityAvg = &avg
	}

	devicesSummary := model.DashboardDevicesDTO{ByCategory: map[string]int{}}
	for i := range visibleDevices {
		device := &visibleDevices[i]
		if device.Online {
			home.OnlineCount++
		}
		if deviceIsActive(device) {
			home.ActiveDeviceCount++
		}
		category := deviceCategory(device, typeCategories)
		devicesSummary.ByCategory[category]++
		kind := deviceKind(device)
		switch kind {
		case "light":
			if deviceIsActive(device) {
				devicesSummary.LightsOn++
			}
		case "ac":
			if deviceIsActive(device) {
				devicesSummary.ACOn++
			}
		case "curtain":
			if openness, ok := stateFloat(device.State, "openness"); ok && openness > 0 {
				devicesSummary.CurtainsOpen++
			}
		case "lock":
			if locked, ok := stateBool(device.State, "locked"); ok && locked {
				devicesSummary.LockSecured++
			}
		}
		devicesSummary.EstimatedPowerWatts += estimateDevicePowerWatts(device)
	}
	devicesSummary.EstimatedPowerWatts = roundOneDecimal(devicesSummary.EstimatedPowerWatts)
	home.OfflineCount = home.DeviceCount - home.OnlineCount

	sceneSummaries := make([]model.DashboardSceneDTO, 0, len(scenes))
	for _, scene := range scenes {
		if actor.Role == auth.RoleGuest && !sceneVisibleToGuest(scene, allDevicesByID, actor) {
			continue
		}
		sceneSummaries = append(sceneSummaries, model.DashboardSceneDTO{
			ID: scene.ID, Name: scene.Name, Description: scene.Description,
			Active: scene.ID == cfg.ActiveMode,
		})
	}

	return &model.DashboardSummaryDTO{
		GeneratedAt: s.now().UTC().Format(time.RFC3339Nano),
		User:        model.DashboardUserDTO{Username: actor.Username, Role: actor.Role},
		Home:        home,
		Rooms:       roomSummaries,
		Mode:        model.DashboardModeDTO{ActiveMode: cfg.ActiveMode, Label: modeLabel(cfg.ActiveMode)},
		Devices:     devicesSummary,
		Alerts:      alerts,
		Scenes:      sceneSummaries,
	}, nil
}

func (s *Service) Activity(ctx context.Context, limit int) ([]model.ActivityItemDTO, error) {
	actor, ok := auth.UserFromContext(ctx)
	if !ok {
		return nil, fmt.Errorf("%w: 未登录", ErrForbidden)
	}
	if limit <= 0 {
		limit = defaultActivityLimit
	}
	if limit > maxActivityLimit {
		limit = maxActivityLimit
	}
	// shortcut: guest filtering fetches up to 500 rows per source; switch to
	// paginated SQL if activity volume can exceed that window in production.
	fetchLimit := limit
	if actor.Role == auth.RoleGuest {
		fetchLimit = guestActivityFetch
	}

	logs, err := s.store.RecentOperationLogs(ctx, fetchLimit)
	if err != nil {
		return nil, normalize(err)
	}
	executions, err := s.store.RecentSceneExecutions(ctx, fetchLimit)
	if err != nil {
		return nil, normalize(err)
	}
	executionIDs := make([]uint, 0, len(executions))
	for _, exec := range executions {
		executionIDs = append(executionIDs, exec.ID)
	}
	executionDevices, err := s.store.SceneExecutionDevices(ctx, executionIDs)
	if err != nil {
		return nil, normalize(err)
	}
	scenes, err := s.store.ListScenes(ctx)
	if err != nil {
		return nil, normalize(err)
	}
	sceneByID := make(map[string]model.SceneDTO, len(scenes))
	for _, scene := range scenes {
		sceneByID[scene.ID] = scene
	}
	snapshot, err := s.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	deviceByID := make(map[string]model.DeviceDTO, len(snapshot.Devices))
	for _, device := range snapshot.Devices {
		deviceByID[device.DeviceID] = device
	}

	entries := make([]activityEntry, 0, len(logs)+len(executions))
	for _, log := range logs {
		sceneID := ""
		if log.Action == "scene_activate" {
			sceneID = sceneIDFromPath(log.Path)
		}
		devices := []string{}
		if log.DeviceID != "" {
			devices = append(devices, log.DeviceID)
		} else if sceneID != "" {
			if scene, exists := sceneByID[sceneID]; exists {
				for _, action := range scene.Actions {
					devices = appendUnique(devices, action.DeviceID)
				}
			}
		}
		if actor.Role == auth.RoleGuest && !activityDevicesVisible(actor, devices, deviceByID) {
			continue
		}
		deviceName := log.DeviceName
		if device, exists := deviceByID[log.DeviceID]; exists && deviceName == "" {
			deviceName = device.Name
		}
		sceneName := ""
		if sceneID != "" {
			if scene, exists := sceneByID[sceneID]; exists {
				sceneName = scene.Name
			}
		}
		roomID := ""
		if device, exists := deviceByID[log.DeviceID]; exists {
			roomID = device.RoomID
		} else if sceneID != "" {
			roomID = commonRoomID(devices, deviceByID)
		}
		status := "FAILED"
		if log.Success {
			status = "SUCCESS"
		}
		entries = append(entries, activityEntry{
			at: log.CreatedAt,
			item: model.ActivityItemDTO{
				ID: fmt.Sprintf("operation-%d", log.ID), Type: "operation",
				Title: operationTitle(log, deviceName, sceneName), Detail: operationDetail(log),
				RoomID: roomID, DeviceID: log.DeviceID, Status: status,
				CreatedAt: log.CreatedAt.UTC().Format(time.RFC3339Nano),
			},
		})
	}

	for _, exec := range executions {
		devices := executionDevices[exec.ID]
		if actor.Role == auth.RoleGuest {
			if len(devices) == 0 || !activityDevicesVisible(actor, devices, deviceByID) {
				continue
			}
			if scene, exists := sceneByID[exec.SceneID]; exists && !sceneVisibleToGuest(scene, deviceByID, actor) {
				continue
			}
		}
		sceneName := exec.SceneID
		if scene, exists := sceneByID[exec.SceneID]; exists && scene.Name != "" {
			sceneName = scene.Name
		}
		singleDevice := ""
		if len(devices) == 1 {
			singleDevice = devices[0]
		}
		entries = append(entries, activityEntry{
			at: exec.StartedAt,
			item: model.ActivityItemDTO{
				ID: fmt.Sprintf("scene-%d", exec.ID), Type: "scene",
				Title: "场景执行 · " + sceneName, Detail: exec.Explanation,
				RoomID: commonRoomID(devices, deviceByID), DeviceID: singleDevice,
				Status: exec.Status, CreatedAt: exec.StartedAt.UTC().Format(time.RFC3339Nano),
			},
		})
	}

	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].at.Equal(entries[j].at) {
			return entries[i].item.ID > entries[j].item.ID
		}
		return entries[i].at.After(entries[j].at)
	})
	if len(entries) > limit {
		entries = entries[:limit]
	}
	out := make([]model.ActivityItemDTO, 0, len(entries))
	for _, entry := range entries {
		out = append(out, entry.item)
	}
	return out, nil
}

type activityEntry struct {
	at   time.Time
	item model.ActivityItemDTO
}

func buildDashboardAlerts(rooms []model.RoomDTO, readings map[string]model.EnvironmentReadingDTO, devices []model.DeviceDTO, cfg model.StrategyConfigDTO) []model.DashboardAlertDTO {
	alerts := make([]model.DashboardAlertDTO, 0)
	roomName := make(map[string]string, len(rooms))
	for _, room := range rooms {
		roomName[room.ID] = room.Name
	}
	for _, room := range rooms {
		reading, exists := readings[room.ID]
		if !exists {
			continue
		}
		if !reading.SensorOnline || (reading.SensorStatus != "" && !strings.EqualFold(reading.SensorStatus, "online")) {
			alerts = append(alerts, model.DashboardAlertDTO{
				ID: "env-sensor-" + room.ID, Severity: "warning", Title: "传感器离线",
				Detail: fmt.Sprintf("%s环境传感器离线，读数可能不是最新", room.Name), RoomID: room.ID,
			})
		}
		if reading.Temperature > cfg.SafetyMaxTemp {
			alerts = append(alerts, model.DashboardAlertDTO{
				ID: "env-temp-" + room.ID, Severity: "critical", Title: "室内温度过高",
				Detail: fmt.Sprintf("%s当前温度 %.1f°C，高于安全阈值 %.1f°C", room.Name, reading.Temperature, cfg.SafetyMaxTemp),
				RoomID: room.ID,
			})
		}
		if reading.Humidity > cfg.SafetyMaxHumidity {
			alerts = append(alerts, model.DashboardAlertDTO{
				ID: "env-humidity-" + room.ID, Severity: "critical", Title: "室内湿度过高",
				Detail: fmt.Sprintf("%s当前湿度 %.1f%%，高于安全阈值 %.1f%%", room.Name, reading.Humidity, cfg.SafetyMaxHumidity),
				RoomID: room.ID,
			})
		}
	}
	for i := range devices {
		device := &devices[i]
		if !device.Online {
			alerts = append(alerts, model.DashboardAlertDTO{
				ID: "device-offline-" + device.DeviceID, Severity: "warning", Title: "设备离线",
				Detail: fmt.Sprintf("%s（%s）当前离线", device.Name, roomName[device.RoomID]), RoomID: device.RoomID,
			})
		}
		if battery, ok := stateFloat(device.State, "battery"); ok && battery < 20 {
			alerts = append(alerts, model.DashboardAlertDTO{
				ID: "device-battery-" + device.DeviceID, Severity: "warning", Title: "设备电量不足",
				Detail: fmt.Sprintf("%s剩余电量 %.0f%%", device.Name, battery), RoomID: device.RoomID,
			})
		}
	}
	return alerts
}

func deviceTypeCategoryMap(types []model.DeviceTypeDTO) map[string]string {
	out := make(map[string]string, len(types)*2)
	for _, typ := range types {
		category := strings.ToLower(strings.TrimSpace(typ.Category))
		if category == "" {
			category = strings.ToLower(strings.TrimSpace(typ.Code))
		}
		if category == "" {
			continue
		}
		if name := strings.ToLower(strings.TrimSpace(typ.Name)); name != "" {
			out[name] = category
		}
		if code := strings.ToLower(strings.TrimSpace(typ.Code)); code != "" {
			out[code] = category
		}
	}
	return out
}

func deviceCategory(device *model.DeviceDTO, categories map[string]string) string {
	if category, ok := categories[strings.ToLower(strings.TrimSpace(device.DeviceType))]; ok && category != "" {
		return category
	}
	return deviceKind(device)
}

func deviceIsActive(device *model.DeviceDTO) bool {
	if power, ok := stateBool(device.State, "power"); ok {
		return power
	}
	switch deviceKind(device) {
	case "curtain":
		openness, ok := stateFloat(device.State, "openness")
		return ok && openness > 0
	case "light":
		brightness, ok := stateFloat(device.State, "brightness")
		return ok && brightness > 0
	default:
		return false
	}
}

func estimateDevicePowerWatts(device *model.DeviceDTO) float64 {
	switch deviceKind(device) {
	case "light":
		if !deviceIsActive(device) {
			return 0
		}
		if watts, ok := stateFloat(device.State, "powerWatts"); ok && watts > 0 {
			return watts
		}
		brightness, ok := stateFloat(device.State, "brightness")
		if !ok {
			brightness = 100
		}
		brightness = math.Max(0, math.Min(100, brightness))
		return defaultLightMaxWatts * brightness / 100
	case "ac":
		if !deviceIsActive(device) {
			return 0
		}
		mode, _ := device.State["mode"].(string)
		switch strings.ToLower(strings.TrimSpace(mode)) {
		case "dry":
			return acDryWatts
		case "fan":
			return acFanWatts
		case "heat", "cool", "":
			return acHeatingCoolingWatts
		default:
			return acHeatingCoolingWatts
		}
	default:
		return 0
	}
}

func stateBool(state map[string]any, key string) (bool, bool) {
	value, exists := state[key]
	if !exists {
		return false, false
	}
	b, ok := value.(bool)
	return b, ok
}

func stateFloat(state map[string]any, key string) (float64, bool) {
	value, exists := state[key]
	if !exists {
		return 0, false
	}
	var out float64
	switch n := value.(type) {
	case float64:
		out = n
	case float32:
		out = float64(n)
	case int:
		out = float64(n)
	case int64:
		out = float64(n)
	case json.Number:
		parsed, err := n.Float64()
		if err != nil {
			return 0, false
		}
		out = parsed
	default:
		return 0, false
	}
	if math.IsNaN(out) || math.IsInf(out, 0) {
		return 0, false
	}
	return out, true
}

func roundOneDecimal(value float64) float64 {
	return math.Round(value*10) / 10
}

func modeLabel(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "home":
		return "回家"
	case "away":
		return "离家"
	case "sleep":
		return "睡眠"
	default:
		return mode
	}
}

func sceneVisibleToGuest(scene model.SceneDTO, devices map[string]model.DeviceDTO, user model.UserDTO) bool {
	if len(scene.Actions) == 0 {
		return true
	}
	for _, action := range scene.Actions {
		device, exists := devices[action.DeviceID]
		if !exists || !auth.CanAccessRoom(user, device.RoomID) {
			return false
		}
	}
	return true
}

func activityDevicesVisible(user model.UserDTO, deviceIDs []string, devices map[string]model.DeviceDTO) bool {
	if len(deviceIDs) == 0 {
		return false
	}
	for _, id := range deviceIDs {
		device, exists := devices[id]
		if !exists {
			return false
		}
		if !activityRoomVisible(user, device.RoomID) {
			return false
		}
	}
	return true
}

func activityRoomVisible(user model.UserDTO, roomID string) bool {
	if auth.CanAccessRoom(user, roomID) {
		return true
	}
	return roomID == "" || roomID == "public" || strings.HasPrefix(roomID, "room-public")
}

func commonRoomID(deviceIDs []string, devices map[string]model.DeviceDTO) string {
	common := ""
	for _, id := range deviceIDs {
		device, exists := devices[id]
		if !exists || device.RoomID == "" {
			return ""
		}
		if common == "" {
			common = device.RoomID
			continue
		}
		if common != device.RoomID {
			return ""
		}
	}
	return common
}

func sceneIDFromPath(path string) string {
	const prefix = "/api/scenes/"
	if !strings.HasPrefix(path, prefix) {
		return ""
	}
	rest := strings.TrimPrefix(path, prefix)
	if idx := strings.IndexByte(rest, '/'); idx >= 0 {
		rest = rest[:idx]
	}
	if decoded, err := url.PathUnescape(rest); err == nil {
		return decoded
	}
	return rest
}

func operationTitle(log model.OperationLogRecord, deviceName, sceneName string) string {
	deviceLabel := deviceName
	if deviceLabel == "" {
		deviceLabel = log.DeviceID
	}
	withDevice := func(prefix string) string {
		if deviceLabel == "" {
			return prefix
		}
		return prefix + " · " + deviceLabel
	}
	switch log.Action {
	case "device_command":
		return withDevice("设备控制")
	case "scene_activate":
		if sceneName != "" {
			return "场景触发 · " + sceneName
		}
		return "场景触发"
	case "fault_injection":
		return withDevice("故障注入")
	case "nl_command":
		return withDevice("自然语言控制")
	case "confirmation":
		return "确认高风险操作"
	case "permission_denied":
		return withDevice("越权访问")
	case "furniture_import":
		return "导入家具"
	case "suggestion_action":
		return "处理习惯建议"
	case "habit_mine":
		return "挖掘习惯建议"
	default:
		if strings.HasPrefix(log.Action, "http_") {
			resource := operationResource(log.Path)
			method := strings.TrimPrefix(log.Action, "http_")
			switch strings.ToUpper(method) {
			case "PUT":
				if log.Success {
					return resource + "已保存"
				}
				return resource + "保存失败"
			case "POST":
				if log.Success {
					return resource + "已提交"
				}
				return resource + "提交失败"
			case "DELETE":
				if log.Success {
					return resource + "已删除"
				}
				return resource + "删除失败"
			case "PATCH":
				if log.Success {
					return resource + "已更新"
				}
				return resource + "更新失败"
			default:
				if log.Success {
					return resource + "已同步"
				}
				return resource + "读取失败"
			}
		}
		if log.Action != "" {
			return log.Action
		}
		return "操作记录"
	}
}

func operationDetail(log model.OperationLogRecord) string {
	parts := make([]string, 0, 2)
	if log.CapabilityKey != "" {
		if value := decodeValue(log.Value); value != nil {
			parts = append(parts, formatOperationCapability(log.CapabilityKey, value))
		} else {
			parts = append(parts, operationCapabilityLabel(log.CapabilityKey))
		}
	}
	if detail := strings.TrimSpace(log.Detail); detail != "" {
		parts = append(parts, detail)
	}
	if len(parts) > 0 {
		return strings.Join(parts, " · ")
	}
	if log.Success {
		return operationResource(log.Path) + "操作已完成"
	}
	if log.HTTPStatus == 403 {
		return "当前账号无权执行此操作"
	}
	return operationResource(log.Path) + "操作未完成，请检查填写内容后重试"
}

func operationCapabilityLabel(key string) string {
	switch key {
	case "power", "switch":
		return "电源开关"
	case "brightness":
		return "亮度"
	case "colorTemp":
		return "色温"
	case "targetTemp":
		return "目标温度"
	case "mode":
		return "运行模式"
	case "fanSpeed":
		return "风速"
	case "openness":
		return "开合幅度"
	case "locked":
		return "门锁状态"
	case "targetHumidity":
		return "目标湿度"
	default:
		return key
	}
}

func formatOperationCapability(key string, value any) string {
	label := operationCapabilityLabel(key)
	switch v := value.(type) {
	case bool:
		if key == "locked" {
			if v {
				return label + "：上锁"
			}
			return label + "：解锁"
		}
		if v {
			return label + "：开启"
		}
		return label + "：关闭"
	case float64:
		text := formatActivityNumber(v)
		switch key {
		case "brightness", "openness", "targetHumidity":
			return label + "：" + text + "%"
		case "targetTemp":
			return label + "：" + text + "°C"
		case "colorTemp":
			return label + "：" + text + "K"
		default:
			return label + "：" + text
		}
	case string:
		if mapped, exists := operationEnumLabel(key, v); exists {
			return label + "：" + mapped
		}
		return label + "：" + v
	default:
		return fmt.Sprintf("%s：%v", label, value)
	}
}

func operationEnumLabel(key, value string) (string, bool) {
	if key == "mode" {
		labels := map[string]string{"cool": "制冷", "heat": "制热", "dry": "除湿", "fan": "送风", "auto": "自动"}
		label, ok := labels[value]
		return label, ok
	}
	if key == "fanSpeed" {
		labels := map[string]string{"auto": "自动", "low": "静音", "mid": "标准", "high": "强劲"}
		label, ok := labels[value]
		return label, ok
	}
	return "", false
}

func formatActivityNumber(value float64) string {
	if math.Abs(value-math.Round(value)) < 1e-9 {
		return fmt.Sprintf("%.0f", value)
	}
	return strings.TrimRight(strings.TrimRight(fmt.Sprintf("%.2f", value), "0"), ".")
}

func operationResource(path string) string {
	lower := strings.ToLower(path)
	switch {
	case strings.Contains(lower, "/floorplan"):
		return "户型"
	case strings.Contains(lower, "/env/simulation"):
		return "环境模拟设置"
	case strings.Contains(lower, "/env/evaluate"):
		return "环境策略"
	case strings.Contains(lower, "/env/"):
		return "环境读数"
	case strings.Contains(lower, "/scenes"):
		return "场景"
	case strings.Contains(lower, "/automations"):
		return "自动化规则"
	case strings.Contains(lower, "/butler"):
		return "习惯建议"
	case strings.Contains(lower, "/nl/"):
		return "语音指令"
	case strings.Contains(lower, "/devices"):
		return "设备"
	case strings.Contains(lower, "/furniture-types"):
		return "设备类型"
	case strings.Contains(lower, "/furniture"):
		return "家具"
	case strings.Contains(lower, "/configs"):
		return "策略配置"
	default:
		return "系统数据"
	}
}

func appendUnique(items []string, value string) []string {
	if value == "" {
		return items
	}
	for _, existing := range items {
		if existing == value {
			return items
		}
	}
	return append(items, value)
}
