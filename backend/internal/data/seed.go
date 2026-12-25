package data

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func (s *Store) SeedDemo(ctx context.Context) error { return s.SeedMode(ctx, "demo") }

func (s *Store) SeedMode(ctx context.Context, mode string) error {
	if mode == "" {
		mode = "demo"
	}
	if mode != "demo" && mode != "blank" {
		return errors.New("SEED_MODE must be demo or blank")
	}
	admin, err := s.ensureUser(ctx, "admin", "admin123", "admin", []string{"room-living", "room-bedroom", "room-study"})
	if err != nil {
		return err
	}
	if err := s.ensureBasicDeviceTypes(ctx); err != nil {
		return err
	}
	if mode == "blank" {
		return nil
	}
	if _, err := s.ensureUser(ctx, "member", "member123", "member", []string{"room-living", "room-bedroom", "room-study"}); err != nil {
		return err
	}
	if _, err := s.ensureUser(ctx, "guest", "guest123", "guest", []string{"room-living"}); err != nil {
		return err
	}
	var floorCount int64
	if err := s.db.WithContext(ctx).Model(&model.FloorplanRecord{}).Count(&floorCount).Error; err != nil {
		return err
	}
	if floorCount > 0 {
		return s.ensureDemoExtras(ctx, admin.ID)
	}
	return s.seedDemoDomain(ctx, admin.ID)
}

func (s *Store) ensureUser(ctx context.Context, username, password, role string, rooms []string) (*model.UserRecord, error) {
	row := &model.UserRecord{}
	err := s.db.WithContext(ctx).Where("username = ?", username).First(row).Error
	if err == nil {
		return row, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return nil, err
	}
	row = &model.UserRecord{Username: username, PasswordHash: string(hash), Role: role, AllowedRooms: model.NewJSON(rooms)}
	if err := s.db.WithContext(ctx).Create(row).Error; err != nil {
		return nil, err
	}
	return row, nil
}

func (s *Store) ensureBasicDeviceTypes(ctx context.Context) error {
	types := []model.DeviceTypeDTO{
		{Code: "light", Name: "智能调光", Category: "light", Icon: "bulb", ModelKey: "generic-light", DefaultWidth: 0.6, DefaultHeight: 0.2, DefaultDepth: 0.6, Capabilities: []model.Capability{
			{Key: "power", Label: "电源开关", Type: "boolean", Writable: true},
			{Key: "brightness", Label: "亮度", Type: "range", Writable: true, Min: fptr(1), Max: fptr(100), Step: fptr(1), Unit: sptr("%")},
			{Key: "colorTemp", Label: "色温", Type: "range", Writable: true, Min: fptr(2700), Max: fptr(6500), Step: fptr(100), Unit: sptr("K")},
		}},
		{Code: "curtain", Name: "电动窗帘", Category: "curtain", Icon: "curtain", ModelKey: "generic-curtain", DefaultWidth: 2.4, DefaultHeight: 2.3, DefaultDepth: 0.14, Capabilities: []model.Capability{
			{Key: "openness", Label: "开合幅度", Type: "range", Writable: true, Min: fptr(0), Max: fptr(100), Step: fptr(5), Unit: sptr("%")},
		}},
		{Code: "ac", Name: "恒温空调", Category: "ac", Icon: "snow", ModelKey: "generic-ac", DefaultWidth: 1.05, DefaultHeight: 0.3, DefaultDepth: 0.24, Capabilities: []model.Capability{
			{Key: "power", Label: "电源开关", Type: "boolean", Writable: true},
			{Key: "targetTemp", Label: "目标温度", Type: "range", Writable: true, Min: fptr(16), Max: fptr(30), Step: fptr(0.5), Unit: sptr("°C")},
			{Key: "mode", Label: "运行模式", Type: "enum", Writable: true, Options: []model.Option{{Value: "cool", Label: "制冷"}, {Value: "heat", Label: "制热"}, {Value: "dry", Label: "除湿"}, {Value: "fan", Label: "送风"}}},
			{Key: "fanSpeed", Label: "风速", Type: "enum", Writable: true, Options: []model.Option{{Value: "auto", Label: "自动"}, {Value: "low", Label: "静音"}, {Value: "mid", Label: "标准"}, {Value: "high", Label: "强劲"}}},
			{Key: "ambientTemp", Label: "环境温度", Type: "readonly", Writable: false, Unit: sptr("°C")},
		}},
		{Code: "lock", Name: "安防门锁", Category: "lock", Icon: "lock", ModelKey: "generic-lock", DefaultWidth: 0.18, DefaultHeight: 0.38, DefaultDepth: 0.12, Capabilities: []model.Capability{
			{Key: "locked", Label: "门锁上锁", Type: "boolean", Writable: true},
			{Key: "battery", Label: "电池电量", Type: "readonly", Writable: false, Unit: sptr("%")},
		}},
		{Code: "sensor", Name: "环境传感器", Category: "sensor", Icon: "sensor", ModelKey: "generic-sensor", DefaultWidth: 0.12, DefaultHeight: 0.12, DefaultDepth: 0.12, Capabilities: []model.Capability{
			{Key: "temperature", Label: "温度", Type: "readonly", Writable: false, Unit: sptr("°C")},
			{Key: "humidity", Label: "湿度", Type: "readonly", Writable: false, Unit: sptr("%")},
			{Key: "illuminance", Label: "光照", Type: "readonly", Writable: false, Unit: sptr("lux")},
		}},
		{Code: "appliance", Name: "通用电器", Category: "appliance", Icon: "appliance", ModelKey: "generic-appliance", DefaultWidth: 0.6, DefaultHeight: 0.6, DefaultDepth: 0.6, Capabilities: []model.Capability{
			{Key: "power", Label: "电源开关", Type: "boolean", Writable: true},
		}},
	}
	for _, dto := range types {
		row := &model.DeviceTypeRecord{}
		err := s.db.WithContext(ctx).Where("code = ?", dto.Code).First(row).Error
		if err == nil {
			continue
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		if err := s.db.WithContext(ctx).Create(deviceTypeRecord(dto)).Error; err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) seedDemoDomain(ctx context.Context, adminUserID uint) error {
	nowTime := time.Now().UTC()
	rooms := []model.RoomDTO{
		{ID: "room-living", Name: "客厅", Color: "#DEC5A4", Bounds: model.RoomBounds{MinX: -4.8, MaxX: 0.6, MinZ: -3.4, MaxZ: 3.4}},
		{ID: "room-bedroom", Name: "主卧", Color: "#D6BA96", Bounds: model.RoomBounds{MinX: 0.6, MaxX: 4.8, MinZ: -0.2, MaxZ: 3.4}},
		{ID: "room-study", Name: "书房", Color: "#DFC8A9", Bounds: model.RoomBounds{MinX: 0.6, MaxX: 4.8, MinZ: -3.4, MaxZ: -0.2}},
	}
	walls := []map[string]any{
		{"id": "w-north", "start": []float64{-4.8, -3.4}, "end": []float64{4.8, -3.4}, "height": 2.6, "thickness": 0.16},
		{"id": "w-south", "start": []float64{-4.8, 3.4}, "end": []float64{4.8, 3.4}, "height": 2.6, "thickness": 0.16},
		{"id": "w-west", "start": []float64{-4.8, -3.4}, "end": []float64{-4.8, 3.4}, "height": 2.6, "thickness": 0.16},
		{"id": "w-east", "start": []float64{4.8, -3.4}, "end": []float64{4.8, 3.4}, "height": 2.6, "thickness": 0.16},
		{"id": "w-mid", "start": []float64{0.6, -3.4}, "end": []float64{0.6, 3.4}, "height": 2.6, "thickness": 0.14},
		{"id": "w-study", "start": []float64{0.6, -0.2}, "end": []float64{4.8, -0.2}, "height": 2.6, "thickness": 0.14},
	}
	furniture := []model.FurnitureDTO{
		smartFurniture("furn-living-light", "客厅主灯", "light", "room-living", "dev-light-living", []float64{-2.1, 2.25, 0.2}, 0, []float64{0.72, 0.24, 0.72}),
		smartFurniture("furn-living-ac", "客厅空调", "ac", "room-living", "dev-ac-living", []float64{-4.58, 2.0, -1.1}, 1.5708, []float64{1.05, 0.3, 0.24}),
		smartFurniture("furn-living-curtain", "客厅纱帘", "curtain", "room-living", "dev-curtain-living", []float64{-2.1, 0.1, -3.22}, 0, []float64{3.4, 2.35, 0.14}),
		smartFurniture("furn-bedroom-light", "主卧吸顶灯", "light", "room-bedroom", "dev-light-bedroom", []float64{2.7, 2.25, 1.6}, 0, []float64{0.6, 0.2, 0.6}),
		smartFurniture("furn-study-light", "书房阅读灯", "light", "room-study", "dev-light-study", []float64{2.6, 2.25, -1.8}, 0, []float64{0.52, 0.18, 0.52}),
		smartFurniture("furn-lock", "入户门锁", "lock", "room-living", "dev-lock-front", []float64{-1.45, 1.05, 3.3}, 3.1416, []float64{0.18, 0.38, 0.12}),
		{ID: "furn-sofa", Name: "原木三人沙发", Category: "sofa", RoomID: "room-living", Position: []float64{-2.1, 0, 1.55}, RotationY: 3.1416, Dimensions: []float64{2.35, 0.78, 0.92}},
		{ID: "furn-table", Name: "原木茶几", Category: "table", RoomID: "room-living", Position: []float64{-2.1, 0, 0.25}, RotationY: 0, Dimensions: []float64{1.22, 0.42, 0.66}},
		{ID: "furn-bed", Name: "主卧双人床", Category: "bed", RoomID: "room-bedroom", Position: []float64{2.85, 0, 1.65}, RotationY: -1.5708, Dimensions: []float64{2.0, 0.58, 2.1}},
		{ID: "furn-study-desk", Name: "书房长书桌", Category: "table", RoomID: "room-study", Position: []float64{2.7, 0, -2.5}, RotationY: 0, Dimensions: []float64{1.5, 0.74, 0.68}},
	}
	// Keep the default home at 15 items; the frontend has a separate 50-item stress mode.
	extraFurniture := []model.FurnitureDTO{
		{ID: "furn-cabinet-living", Name: "客厅边柜", Category: "cabinet", RoomID: "room-living", Position: []float64{-4.35, 0, 1.5}, RotationY: 1.5708, Dimensions: []float64{1.1, 0.72, 0.42}},
		{ID: "furn-appliance-study", Name: "书房空气净化器", Category: "appliance", RoomID: "room-study", Position: []float64{4.3, 0, -2.9}, RotationY: 0, Dimensions: []float64{0.38, 0.62, 0.38}},
		{ID: "furn-shelf-bedroom", Name: "主卧衣柜", Category: "cabinet", RoomID: "room-bedroom", Position: []float64{4.45, 0, 2.3}, RotationY: 1.5708, Dimensions: []float64{1.5, 2.05, 0.55}},
		{ID: "furn-side-table", Name: "客厅边几", Category: "table", RoomID: "room-living", Position: []float64{-0.35, 0, 1.35}, RotationY: 0, Dimensions: []float64{0.48, 0.52, 0.48}},
		{ID: "furn-study-chair", Name: "书房座椅", Category: "sofa", RoomID: "room-study", Position: []float64{2.7, 0, -1.55}, RotationY: 3.1416, Dimensions: []float64{0.58, 0.82, 0.58}},
	}
	furniture = append(furniture, extraFurniture...)
	layoutMap := map[string]any{
		"schemaVersion": 1, "floorplanVersion": 1, "unit": "m", "updatedAt": nowTime.Format(time.RFC3339Nano),
		"rooms": rooms, "walls": walls, "furniture": furniture,
	}
	layoutRaw, _ := json.Marshal(layoutMap)

	devices := []model.DeviceRecord{
		seedDevice("dev-light-living", "客厅主灯", "智能调光", "room-living", 12, map[string]any{"power": true, "brightness": 82.0, "colorTemp": 4000.0, "powerWatts": 18.4}, []model.Capability{
			{Key: "power", Label: "电源开关", Type: "boolean", Writable: true},
			{Key: "brightness", Label: "亮度", Type: "range", Writable: true, Min: fptr(1), Max: fptr(100), Step: fptr(1), Unit: sptr("%")},
			{Key: "colorTemp", Label: "色温", Type: "range", Writable: true, Min: fptr(2700), Max: fptr(6500), Step: fptr(100), Unit: sptr("K")},
			{Key: "powerWatts", Label: "实时功率", Type: "readonly", Writable: false, Unit: sptr("W")},
		}),
		seedDevice("dev-ac-living", "客厅空调", "恒温空调", "room-living", 15, map[string]any{"power": true, "targetTemp": 26.0, "mode": "cool", "fanSpeed": "auto", "ambientTemp": 26.4}, []model.Capability{
			{Key: "power", Label: "电源开关", Type: "boolean", Writable: true},
			{Key: "targetTemp", Label: "目标温度", Type: "range", Writable: true, Min: fptr(16), Max: fptr(30), Step: fptr(0.5), Unit: sptr("°C")},
			{Key: "mode", Label: "运行模式", Type: "enum", Writable: true, Options: []model.Option{{Value: "cool", Label: "制冷"}, {Value: "heat", Label: "制热"}, {Value: "dry", Label: "除湿"}, {Value: "fan", Label: "送风"}}},
			{Key: "fanSpeed", Label: "风速", Type: "enum", Writable: true, Options: []model.Option{{Value: "auto", Label: "自动"}, {Value: "low", Label: "静音"}, {Value: "mid", Label: "标准"}, {Value: "high", Label: "强劲"}}},
			{Key: "ambientTemp", Label: "环境温度", Type: "readonly", Writable: false, Unit: sptr("°C")},
		}),
		seedDevice("dev-curtain-living", "客厅纱帘", "电动窗帘", "room-living", 7, map[string]any{"openness": 65.0}, []model.Capability{
			{Key: "openness", Label: "开合幅度", Type: "range", Writable: true, Min: fptr(0), Max: fptr(100), Step: fptr(5), Unit: sptr("%")},
		}),
		seedDevice("dev-light-bedroom", "主卧吸顶灯", "智能调光", "room-bedroom", 9, map[string]any{"power": false, "brightness": 45.0, "colorTemp": 3000.0}, []model.Capability{
			{Key: "power", Label: "电源开关", Type: "boolean", Writable: true},
			{Key: "brightness", Label: "亮度", Type: "range", Writable: true, Min: fptr(1), Max: fptr(100), Step: fptr(1), Unit: sptr("%")},
			{Key: "colorTemp", Label: "色温", Type: "range", Writable: true, Min: fptr(2700), Max: fptr(6500), Step: fptr(100), Unit: sptr("K")},
		}),
		seedDevice("dev-light-study", "书房阅读灯", "护眼照明", "room-study", 6, map[string]any{"power": false, "brightness": 70.0, "colorTemp": 4500.0}, []model.Capability{
			{Key: "power", Label: "电源开关", Type: "boolean", Writable: true},
			{Key: "brightness", Label: "亮度", Type: "range", Writable: true, Min: fptr(1), Max: fptr(100), Step: fptr(1), Unit: sptr("%")},
			{Key: "colorTemp", Label: "色温", Type: "range", Writable: true, Min: fptr(2700), Max: fptr(6500), Step: fptr(100), Unit: sptr("K")},
		}),
		seedDevice("dev-lock-front", "入户门锁", "安防门锁", "room-living", 4, map[string]any{"locked": true, "battery": 88.0}, []model.Capability{
			{Key: "locked", Label: "门锁上锁", Type: "boolean", Writable: true},
			{Key: "battery", Label: "电池电量", Type: "readonly", Writable: false, Unit: sptr("%")},
		}),
	}
	scenes := []struct {
		id, name, desc string
		actions        []model.SceneAction
	}{
		{"home", "回家", "开启客厅照明与舒适温控", []model.SceneAction{
			{DeviceID: "dev-light-living", Patch: map[string]any{"power": true, "brightness": 82.0, "colorTemp": 4000.0}},
			{DeviceID: "dev-ac-living", Patch: map[string]any{"power": true, "targetTemp": 26.0, "mode": "cool"}},
			{DeviceID: "dev-curtain-living", Patch: map[string]any{"openness": 65.0}},
		}},
		{"away", "离家", "关闭全屋照明空调并上锁", []model.SceneAction{
			{DeviceID: "dev-light-living", Patch: map[string]any{"power": false}},
			{DeviceID: "dev-light-bedroom", Patch: map[string]any{"power": false}},
			{DeviceID: "dev-light-study", Patch: map[string]any{"power": false}},
			{DeviceID: "dev-ac-living", Patch: map[string]any{"power": false}},
			{DeviceID: "dev-curtain-living", Patch: map[string]any{"openness": 0.0}},
			{DeviceID: "dev-lock-front", Patch: map[string]any{"locked": true}},
		}},
		{"sleep", "睡眠", "关闭公共区域照明并保持安防", []model.SceneAction{
			{DeviceID: "dev-light-living", Patch: map[string]any{"power": false}},
			{DeviceID: "dev-light-study", Patch: map[string]any{"power": false}},
			{DeviceID: "dev-light-bedroom", Patch: map[string]any{"power": true, "brightness": 18.0, "colorTemp": 2800.0}},
			{DeviceID: "dev-curtain-living", Patch: map[string]any{"openness": 0.0}},
			{DeviceID: "dev-lock-front", Patch: map[string]any{"locked": true}},
		}},
	}
	readings := []model.EnvironmentReadingDTO{
		{RoomID: "room-living", Temperature: 24.2, Humidity: 58, Illuminance: 80, Presence: true, Occupancy: true, SensorOnline: true, SensorStatus: "online"},
		{RoomID: "room-bedroom", Temperature: 23.5, Humidity: 55, Illuminance: 30, Presence: true, Occupancy: true, SensorOnline: true, SensorStatus: "online"},
		{RoomID: "room-study", Temperature: 24.0, Humidity: 52, Illuminance: 400, Presence: false, Occupancy: false, SensorOnline: true, SensorStatus: "online"},
	}
	cfg := model.DefaultStrategyConfig()

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&model.FloorplanRecord{ID: 1, SchemaVersion: 1, FloorplanVersion: 1, Unit: "m", LayoutData: model.JSON{JSON: layoutRaw}, UpdatedAt: nowTime}).Error; err != nil {
			return err
		}
		for i := range devices {
			if err := tx.Create(&devices[i]).Error; err != nil {
				return err
			}
		}
		for _, sc := range scenes {
			if err := tx.Create(&model.SceneRecord{ID: sc.id, Name: sc.name, Description: sc.desc, Actions: model.NewJSON(sc.actions)}).Error; err != nil {
				return err
			}
		}
		profile := []float64{28, 26, 24, 25, 32, 46, 54, 48, 42, 50, 62, 74, 80, 78, 82, 85, 84, 86, 88, 84, 82, 80, 81, 82}
		for i := range devices {
			dto, _ := deviceDTO(&devices[i])
			metric, unitName := primaryMetric(dto)
			for j, base := range profile {
				val := base
				if metric == "ambientTemp" {
					val = math.Round((235+base*0.35)*10) / 10
				}
				if metric == "colorTemp" {
					val = 2700 + base*40
				}
				if err := tx.Create(&model.DeviceHistoryRecord{DeviceID: dto.DeviceID, MetricKey: metric, Value: val, Unit: unitName, RecordedAt: nowTime.Add(-time.Duration(23-j) * time.Hour)}).Error; err != nil {
					return err
				}
			}
		}
		for _, reading := range readings {
			reading.UpdatedAt = nowTime.Format(time.RFC3339Nano)
			presence := time.Time{}
			if !reading.Presence {
				presence = nowTime.Add(-30 * time.Minute)
				reading.PresenceSince = presence.Format(time.RFC3339Nano)
			}
			row := &model.EnvironmentReadingRecord{
				RoomID: reading.RoomID, Temperature: reading.Temperature, Humidity: reading.Humidity,
				Illuminance: reading.Illuminance, Presence: reading.Presence, SensorOnline: reading.SensorOnline,
				SensorStatus: reading.SensorStatus, UpdatedAt: nowTime,
			}
			if !presence.IsZero() {
				row.PresenceSince = &presence
			}
			if err := tx.Create(row).Error; err != nil {
				return err
			}
		}
		cfgRow := &model.StrategyConfigRecord{
			ID: 1, LowIlluminance: cfg.LowIlluminance, IlluminanceHysteresis: cfg.IlluminanceHysteresis,
			LightBrightness: cfg.LightBrightness, LightColorTemp: cfg.LightColorTemp,
			HighHumidity: cfg.HighHumidity, HumidityHysteresis: cfg.HumidityHysteresis,
			DehumidifyHumidity: cfg.DehumidifyHumidity, ManualOverrideMinutes: cfg.ManualOverrideMinutes,
			PresenceTimeoutMinutes: cfg.PresenceTimeoutMinutes, SafetyMaxTemp: cfg.SafetyMaxTemp,
			SafetyMaxHumidity: cfg.SafetyMaxHumidity, ActiveMode: cfg.ActiveMode,
			TargetUpdateMinutes: cfg.TargetUpdateMinutes, MinCompressorOnMinutes: cfg.MinCompressorOnMinutes,
			MinCompressorOffMinutes: cfg.MinCompressorOffMinutes,
			SummerTargetTemp:        cfg.SummerTargetTemp, WinterTargetTemp: cfg.WinterTargetTemp,
			TransitionTargetTemp: cfg.TransitionTargetTemp, Hysteresis: cfg.Hysteresis,
			AwaySuppressLighting: cfg.AwaySuppressLighting, UpdatedAt: nowTime,
		}
		if err := tx.Create(cfgRow).Error; err != nil {
			return err
		}
		if err := seedHabitLogs(tx, adminUserID, nowTime); err != nil {
			return err
		}
		return nil
	})
}

func (s *Store) ensureDemoExtras(ctx context.Context, adminUserID uint) error {
	nowTime := time.Now().UTC()
	readings := []model.EnvironmentReadingDTO{
		{RoomID: "room-living", Temperature: 24.2, Humidity: 58, Illuminance: 80, Presence: true, Occupancy: true, SensorOnline: true, SensorStatus: "online"},
		{RoomID: "room-bedroom", Temperature: 23.5, Humidity: 55, Illuminance: 30, Presence: true, Occupancy: true, SensorOnline: true, SensorStatus: "online"},
		{RoomID: "room-study", Temperature: 24.0, Humidity: 52, Illuminance: 400, Presence: false, Occupancy: false, SensorOnline: true, SensorStatus: "online"},
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, reading := range readings {
			var count int64
			if err := tx.Model(&model.EnvironmentReadingRecord{}).Where("room_id = ?", reading.RoomID).Count(&count).Error; err != nil {
				return err
			}
			if count > 0 {
				continue
			}
			row := &model.EnvironmentReadingRecord{
				RoomID: reading.RoomID, Temperature: reading.Temperature, Humidity: reading.Humidity,
				Illuminance: reading.Illuminance, Presence: reading.Presence, SensorOnline: reading.SensorOnline,
				SensorStatus: reading.SensorStatus, UpdatedAt: nowTime,
			}
			if !reading.Presence {
				presence := nowTime.Add(-30 * time.Minute)
				row.PresenceSince = &presence
			}
			if err := tx.Create(row).Error; err != nil {
				return err
			}
		}

		var configCount int64
		if err := tx.Model(&model.StrategyConfigRecord{}).Count(&configCount).Error; err != nil {
			return err
		}
		if configCount == 0 {
			cfg := model.DefaultStrategyConfig()
			if err := tx.Create(defaultStrategyConfigRecord(cfg, nowTime)).Error; err != nil {
				return err
			}
		}

		var sceneCount int64
		if err := tx.Model(&model.SceneRecord{}).Count(&sceneCount).Error; err != nil {
			return err
		}
		if sceneCount == 0 {
			scenes := []model.SceneRecord{
				{ID: "home", Name: "回家", Description: "开启客厅照明与舒适温控", Actions: model.NewJSON([]model.SceneAction{
					{DeviceID: "dev-light-living", Patch: map[string]any{"power": true, "brightness": 82.0, "colorTemp": 4000.0}},
					{DeviceID: "dev-ac-living", Patch: map[string]any{"power": true, "targetTemp": 26.0, "mode": "cool"}},
					{DeviceID: "dev-curtain-living", Patch: map[string]any{"openness": 65.0}},
				})},
				{ID: "away", Name: "离家", Description: "关闭全屋照明空调并上锁", Actions: model.NewJSON([]model.SceneAction{
					{DeviceID: "dev-light-living", Patch: map[string]any{"power": false}},
					{DeviceID: "dev-light-bedroom", Patch: map[string]any{"power": false}},
					{DeviceID: "dev-light-study", Patch: map[string]any{"power": false}},
					{DeviceID: "dev-ac-living", Patch: map[string]any{"power": false}},
					{DeviceID: "dev-curtain-living", Patch: map[string]any{"openness": 0.0}},
					{DeviceID: "dev-lock-front", Patch: map[string]any{"locked": true}},
				})},
				{ID: "sleep", Name: "睡眠", Description: "关闭公共区域照明并保持安防", Actions: model.NewJSON([]model.SceneAction{
					{DeviceID: "dev-light-living", Patch: map[string]any{"power": false}},
					{DeviceID: "dev-light-study", Patch: map[string]any{"power": false}},
					{DeviceID: "dev-light-bedroom", Patch: map[string]any{"power": true, "brightness": 18.0, "colorTemp": 2800.0}},
					{DeviceID: "dev-curtain-living", Patch: map[string]any{"openness": 0.0}},
					{DeviceID: "dev-lock-front", Patch: map[string]any{"locked": true}},
				})},
			}
			for i := range scenes {
				if err := tx.Create(&scenes[i]).Error; err != nil {
					return err
				}
			}
		}

		var habitLogCount int64
		if err := tx.Model(&model.OperationLogRecord{}).Where("request_id LIKE ?", "seed-habit-%").Count(&habitLogCount).Error; err != nil {
			return err
		}
		if habitLogCount == 0 {
			return seedHabitLogs(tx, adminUserID, nowTime)
		}
		return nil
	})
}

func defaultStrategyConfigRecord(cfg model.StrategyConfigDTO, nowTime time.Time) *model.StrategyConfigRecord {
	return &model.StrategyConfigRecord{
		ID: 1, LowIlluminance: cfg.LowIlluminance, IlluminanceHysteresis: cfg.IlluminanceHysteresis,
		LightBrightness: cfg.LightBrightness, LightColorTemp: cfg.LightColorTemp,
		HighHumidity: cfg.HighHumidity, HumidityHysteresis: cfg.HumidityHysteresis,
		DehumidifyHumidity: cfg.DehumidifyHumidity, ManualOverrideMinutes: cfg.ManualOverrideMinutes,
		PresenceTimeoutMinutes: cfg.PresenceTimeoutMinutes, SafetyMaxTemp: cfg.SafetyMaxTemp,
		SafetyMaxHumidity: cfg.SafetyMaxHumidity, ActiveMode: cfg.ActiveMode,
		TargetUpdateMinutes: cfg.TargetUpdateMinutes, MinCompressorOnMinutes: cfg.MinCompressorOnMinutes,
		MinCompressorOffMinutes: cfg.MinCompressorOffMinutes,
		SummerTargetTemp:        cfg.SummerTargetTemp, WinterTargetTemp: cfg.WinterTargetTemp,
		TransitionTargetTemp: cfg.TransitionTargetTemp, Hysteresis: cfg.Hysteresis,
		AwaySuppressLighting: cfg.AwaySuppressLighting, UpdatedAt: nowTime,
	}
}

func seedHabitLogs(tx *gorm.DB, adminID uint, nowTime time.Time) error {
	// Ten distinct observation days. Seven days share brightness=35 around 21:00;
	// three other days use unrelated operations, giving 7/10 = 70% coverage.
	baseDay := time.Date(nowTime.Year(), nowTime.Month(), nowTime.Day(), 0, 0, 0, 0, time.UTC)
	minuteOffsets := []int{-15, -10, -5, 0, 5, 10, 15}
	for i := 0; i < 7; i++ {
		day := baseDay.AddDate(0, 0, -(i + 1)).Add(21*time.Hour + time.Duration(minuteOffsets[i])*time.Minute)
		log := &model.OperationLogRecord{
			UserID: adminID, Username: "admin", Method: "POST", Path: "/api/devices/dev-light-living/commands",
			Action: "device_command", DeviceID: "dev-light-living", DeviceName: "客厅主灯",
			CapabilityKey: "brightness", Value: model.NewJSON(35.0), HTTPStatus: 200, Success: true,
			RequestID: "seed-habit-" + pad2(i+1), CreatedAt: day,
		}
		if err := tx.Create(log).Error; err != nil {
			return err
		}
	}
	otherMinutes := []int{8 * 60, 9*60 + 30, 14 * 60}
	for i := 0; i < 3; i++ {
		day := baseDay.AddDate(0, 0, -(i + 8)).Add(time.Duration(otherMinutes[i]) * time.Minute)
		log := &model.OperationLogRecord{
			UserID: adminID, Username: "admin", Method: "POST", Path: "/api/devices/dev-light-bedroom/commands",
			Action: "device_command", DeviceID: "dev-light-bedroom", DeviceName: "主卧吸顶灯",
			CapabilityKey: "brightness", Value: model.NewJSON(float64(50 + i*5)), HTTPStatus: 200, Success: true,
			RequestID: "seed-other-" + pad2(i+1), CreatedAt: day,
		}
		if err := tx.Create(log).Error; err != nil {
			return err
		}
	}
	return nil
}

func seedDevice(id, name, typ, room string, version int64, state map[string]any, caps []model.Capability) model.DeviceRecord {
	return model.DeviceRecord{
		DeviceID: id, Name: name, DeviceType: typ, RoomID: room, Online: true, StateVersion: version,
		State: model.NewJSON(state), Capabilities: model.NewJSON(caps), ManualOverrides: model.NewJSON([]model.ManualOverride{}),
		FaultMode: "none", FaultRemaining: 0,
	}
}

func smartFurniture(id, name, category, room, deviceID string, pos []float64, rotation float64, dims []float64) model.FurnitureDTO {
	return model.FurnitureDTO{ID: id, Name: name, Category: category, RoomID: room, DeviceID: &deviceID, Position: pos, RotationY: rotation, Dimensions: dims}
}

func fptr(v float64) *float64 { return &v }
func sptr(v string) *string   { return &v }
func pad2(v int) string {
	if v < 10 {
		return "0" + string(rune('0'+v))
	}
	return string(rune('0'+v/10)) + string(rune('0'+v%10))
}
