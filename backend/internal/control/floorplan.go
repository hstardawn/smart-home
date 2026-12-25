package control

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/hstardawn/smart-home/backend/internal/data"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

func (s *Service) GetFloorplan(ctx context.Context) (*model.FloorplanDTO, error) {
	dto, err := s.store.GetFloorplan(ctx)
	return dto, normalize(err)
}

const (
	supportedFloorplanSchemaVersion = 1
	// maxFloorplanCoordinate is deliberately larger than the demo envelope so
	// legitimate room extensions (such as a 5-7m balcony) remain valid while
	// absurd/overflowing coordinates are still rejected.
	maxFloorplanCoordinate = 100.0
)

type wallDTO struct {
	ID        string    `json:"id"`
	Start     []float64 `json:"start"`
	End       []float64 `json:"end"`
	Height    float64   `json:"height"`
	Thickness float64   `json:"thickness"`
}

func (s *Service) SaveFloorplan(ctx context.Context, dto model.FloorplanDTO) (*model.FloorplanDTO, error) {
	if dto.Unit == "" {
		dto.Unit = "m"
	}
	if dto.Rooms == nil {
		dto.Rooms = []json.RawMessage{}
	}
	if dto.Walls == nil {
		dto.Walls = []json.RawMessage{}
	}
	if dto.Furniture == nil {
		dto.Furniture = []json.RawMessage{}
	}
	if err := validateFloorplan(dto); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	saved, err := s.store.SaveFloorplan(ctx, dto)
	if errors.Is(err, data.ErrFloorplanConflict) {
		return nil, fmt.Errorf("%w: 户型版本已更新，请刷新后重试", ErrConflict)
	}
	return saved, normalize(err)
}

func (s *Service) ListRooms(ctx context.Context) ([]model.RoomDTO, error) {
	plan, err := s.GetFloorplan(ctx)
	if err != nil {
		return nil, err
	}
	return decodeRooms(plan.Rooms)
}

func (s *Service) CreateRoom(ctx context.Context, room model.RoomDTO) (*model.RoomDTO, error) {
	if err := validateRoom(room); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	var created *model.RoomDTO
	_, err := s.store.MutateFloorplan(ctx, func(dto *model.FloorplanDTO) error {
		rooms, err := decodeRooms(dto.Rooms)
		if err != nil {
			return err
		}
		for _, existing := range rooms {
			if existing.ID == room.ID {
				return fmt.Errorf("%w: 房间 %s 已存在", ErrConflict, room.ID)
			}
		}
		rooms = append(rooms, room)
		dto.Rooms, err = encodeAny(rooms)
		created = &room
		return err
	})
	if err != nil {
		return nil, normalize(err)
	}
	return created, nil
}

func (s *Service) UpdateRoom(ctx context.Context, id string, room model.RoomDTO) (*model.RoomDTO, error) {
	room.ID = id
	if err := validateRoom(room); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	var updated *model.RoomDTO
	_, err := s.store.MutateFloorplan(ctx, func(dto *model.FloorplanDTO) error {
		found := false
		for i, raw := range dto.Rooms {
			var existing model.RoomDTO
			if json.Unmarshal(raw, &existing) != nil {
				continue
			}
			if existing.ID != id {
				continue
			}
			encoded, err := json.Marshal(room)
			if err != nil {
				return err
			}
			dto.Rooms[i] = encoded
			found = true
			updated = &room
			break
		}
		if !found {
			return fmt.Errorf("%w: 房间 %s 不存在", ErrNotFound, id)
		}
		return nil
	})
	if err != nil {
		return nil, normalize(err)
	}
	return updated, nil
}

func (s *Service) DeleteRoom(ctx context.Context, id string) error {
	_, err := s.store.MutateFloorplan(ctx, func(dto *model.FloorplanDTO) error {
		rooms, err := decodeRooms(dto.Rooms)
		if err != nil {
			return err
		}
		furniture, err := decodeFurniture(dto.Furniture)
		if err != nil {
			return err
		}
		found := false
		filtered := make([]model.RoomDTO, 0, len(rooms))
		for _, room := range rooms {
			if room.ID == id {
				found = true
				continue
			}
			filtered = append(filtered, room)
		}
		if !found {
			return fmt.Errorf("%w: 房间 %s 不存在", ErrNotFound, id)
		}
		for _, item := range furniture {
			if item.RoomID == id {
				return fmt.Errorf("%w: 房间内仍有家具，先移除家具再删除房间", ErrConflict)
			}
		}
		dto.Rooms, err = encodeAny(filtered)
		return err
	})
	return normalize(err)
}

func (s *Service) ListFurniture(ctx context.Context, roomID, category, keyword string) ([]model.FurnitureDTO, error) {
	plan, err := s.GetFloorplan(ctx)
	if err != nil {
		return nil, err
	}
	items, err := decodeFurniture(plan.Furniture)
	if err != nil {
		return nil, err
	}
	keyword = strings.ToLower(strings.TrimSpace(keyword))
	out := make([]model.FurnitureDTO, 0, len(items))
	for _, item := range items {
		if roomID != "" && item.RoomID != roomID {
			continue
		}
		if category != "" && !strings.EqualFold(item.Category, category) {
			continue
		}
		if keyword != "" {
			hay := strings.ToLower(item.ID + " " + item.Name + " " + item.Category + " " + item.Notes)
			if !strings.Contains(hay, keyword) {
				continue
			}
		}
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func (s *Service) CreateFurniture(ctx context.Context, item model.FurnitureDTO) (*model.FurnitureDTO, error) {
	clearEmptyDeviceID(&item)
	if err := validateFurniture(item); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	createDevices, err := s.missingDevicesForFurniture(ctx, []model.FurnitureDTO{item})
	if err != nil {
		return nil, err
	}
	var created *model.FurnitureDTO
	_, err = s.store.MutateFloorplan(ctx, func(dto *model.FloorplanDTO) error {
		if roomMissing(dto.Rooms, item.RoomID) {
			return fmt.Errorf("%w: 房间 %s 不存在", ErrInvalid, item.RoomID)
		}
		items, err := decodeFurniture(dto.Furniture)
		if err != nil {
			return err
		}
		for _, existing := range items {
			if existing.ID == item.ID {
				return fmt.Errorf("%w: 家具 %s 已存在", ErrConflict, item.ID)
			}
		}
		items = append(items, item)
		rooms, err := roomsByID(dto.Rooms)
		if err != nil {
			return err
		}
		if err := validateFurnitureLayout(rooms, items); err != nil {
			return fmt.Errorf("%w: %v", ErrInvalid, err)
		}
		dto.Furniture, err = encodeAny(items)
		created = &item
		return err
	}, createDevices...)
	if err != nil {
		return nil, normalize(err)
	}
	return created, nil
}

func (s *Service) UpdateFurniture(ctx context.Context, id string, item model.FurnitureDTO) (*model.FurnitureDTO, error) {
	item.ID = id
	clearEmptyDeviceID(&item)
	if err := validateFurniture(item); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	createDevices, err := s.missingDevicesForFurniture(ctx, []model.FurnitureDTO{item})
	if err != nil {
		return nil, err
	}
	var updated *model.FurnitureDTO
	_, err = s.store.MutateFloorplan(ctx, func(dto *model.FloorplanDTO) error {
		if roomMissing(dto.Rooms, item.RoomID) {
			return fmt.Errorf("%w: 房间 %s 不存在", ErrInvalid, item.RoomID)
		}
		found := false
		for i, raw := range dto.Furniture {
			var existing model.FurnitureDTO
			if json.Unmarshal(raw, &existing) != nil {
				continue
			}
			if existing.ID != id {
				continue
			}
			encoded, err := json.Marshal(item)
			if err != nil {
				return err
			}
			dto.Furniture[i] = encoded
			found = true
			updated = &item
			break
		}
		if !found {
			return fmt.Errorf("%w: 家具 %s 不存在", ErrNotFound, id)
		}
		items, err := decodeFurniture(dto.Furniture)
		if err != nil {
			return err
		}
		rooms, err := roomsByID(dto.Rooms)
		if err != nil {
			return err
		}
		if err := validateFurnitureLayout(rooms, items); err != nil {
			return fmt.Errorf("%w: %v", ErrInvalid, err)
		}
		return nil
	}, createDevices...)
	if err != nil {
		return nil, normalize(err)
	}
	return updated, nil
}

func (s *Service) DeleteFurniture(ctx context.Context, id string) error {
	_, err := s.store.MutateFloorplan(ctx, func(dto *model.FloorplanDTO) error {
		items, err := decodeFurniture(dto.Furniture)
		if err != nil {
			return err
		}
		found := false
		filtered := make([]model.FurnitureDTO, 0, len(items))
		for _, item := range items {
			if item.ID == id {
				found = true
				continue
			}
			filtered = append(filtered, item)
		}
		if !found {
			return fmt.Errorf("%w: 家具 %s 不存在", ErrNotFound, id)
		}
		dto.Furniture, err = encodeAny(filtered)
		return err
	})
	return normalize(err)
}

func (s *Service) ImportFurniture(ctx context.Context, format string, data []byte) ([]model.FurnitureDTO, error) {
	format = strings.ToLower(strings.TrimSpace(format))
	trimmed := bytes.TrimSpace(bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF}))
	if len(trimmed) > 0 && trimmed[0] == '{' {
		var envelope struct {
			Format  string `json:"format"`
			Content string `json:"content"`
			Data    string `json:"data"`
		}
		if json.Unmarshal(trimmed, &envelope) == nil && (envelope.Content != "" || envelope.Data != "") {
			if envelope.Format != "" {
				format = strings.ToLower(envelope.Format)
			}
			payload := envelope.Content
			if payload == "" {
				payload = envelope.Data
			}
			trimmed = bytes.TrimSpace([]byte(payload))
		}
	}
	if format == "" || format == "auto" {
		if len(trimmed) > 0 && (trimmed[0] == '[' || trimmed[0] == '{') {
			format = "json"
		} else {
			format = "csv"
		}
	}
	var items []model.FurnitureDTO
	var err error
	switch format {
	case "json":
		items, err = parseFurnitureJSON(trimmed)
	case "csv":
		items, err = parseFurnitureCSV(trimmed)
	default:
		return nil, fmt.Errorf("%w: 仅支持 json 或 csv", ErrInvalid)
	}
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("%w: 导入文件中没有家具", ErrInvalid)
	}
	dedup := make([]model.FurnitureDTO, 0, len(items))
	index := map[string]int{}
	for _, item := range items {
		clearEmptyDeviceID(&item)
		if err := validateFurniture(item); err != nil {
			return nil, fmt.Errorf("%w: 家具 %s 无效：%v", ErrInvalid, item.ID, err)
		}
		if i, ok := index[item.ID]; ok {
			dedup[i] = item
		} else {
			index[item.ID] = len(dedup)
			dedup = append(dedup, item)
		}
	}
	createDevices, err := s.missingDevicesForFurniture(ctx, dedup)
	if err != nil {
		return nil, err
	}
	_, err = s.store.MutateFloorplan(ctx, func(dto *model.FloorplanDTO) error {
		for _, item := range dedup {
			if roomMissing(dto.Rooms, item.RoomID) {
				return fmt.Errorf("%w: 房间 %s 不存在", ErrInvalid, item.RoomID)
			}
		}
		existing, err := decodeFurniture(dto.Furniture)
		if err != nil {
			return err
		}
		pos := map[string]int{}
		for i, item := range existing {
			pos[item.ID] = i
		}
		for _, item := range dedup {
			if i, ok := pos[item.ID]; ok {
				existing[i] = item
			} else {
				pos[item.ID] = len(existing)
				existing = append(existing, item)
			}
		}
		rooms, err := roomsByID(dto.Rooms)
		if err != nil {
			return err
		}
		if err := validateFurnitureLayout(rooms, existing); err != nil {
			return fmt.Errorf("%w: %v", ErrInvalid, err)
		}
		dto.Furniture, err = encodeAny(existing)
		return err
	}, createDevices...)
	if err != nil {
		return nil, normalize(err)
	}
	return dedup, nil
}

func (s *Service) ExportFurniture(ctx context.Context, format string) ([]byte, string, error) {
	items, err := s.ListFurniture(ctx, "", "", "")
	if err != nil {
		return nil, "", err
	}
	switch strings.ToLower(format) {
	case "", "json":
		raw, err := json.MarshalIndent(items, "", "  ")
		return raw, "application/json; charset=utf-8", err
	case "csv":
		var buf bytes.Buffer
		w := csv.NewWriter(&buf)
		_ = w.Write([]string{"id", "name", "category", "roomId", "deviceId", "position", "rotationY", "dimensions", "notes"})
		for _, item := range items {
			deviceID := ""
			if item.DeviceID != nil {
				deviceID = *item.DeviceID
			}
			pos, _ := json.Marshal(item.Position)
			dims, _ := json.Marshal(item.Dimensions)
			_ = w.Write([]string{item.ID, item.Name, item.Category, item.RoomID, deviceID, string(pos), strconv.FormatFloat(item.RotationY, 'f', -1, 64), string(dims), item.Notes})
		}
		w.Flush()
		return buf.Bytes(), "text/csv; charset=utf-8", w.Error()
	default:
		return nil, "", fmt.Errorf("%w: format 必须为 json 或 csv", ErrInvalid)
	}
}

func (s *Service) ListDeviceTypes(ctx context.Context) ([]model.DeviceTypeDTO, error) {
	out, err := s.store.ListDeviceTypes(ctx)
	return out, normalize(err)
}

func (s *Service) GetDeviceType(ctx context.Context, code string) (*model.DeviceTypeDTO, error) {
	out, err := s.store.GetDeviceType(ctx, strings.ToLower(strings.TrimSpace(code)))
	return out, normalize(err)
}

func (s *Service) CreateDeviceType(ctx context.Context, dto model.DeviceTypeDTO) (*model.DeviceTypeDTO, error) {
	dto.Code = strings.ToLower(strings.TrimSpace(dto.Code))
	if strings.TrimSpace(dto.Category) == "" {
		dto.Category = dto.Code
	}
	normalizeDeviceTypeDimensions(&dto)
	if err := validateDeviceType(dto); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	out, err := s.store.CreateDeviceType(ctx, dto)
	return out, normalize(err)
}

func (s *Service) UpdateDeviceType(ctx context.Context, code string, dto model.DeviceTypeDTO) (*model.DeviceTypeDTO, error) {
	code = strings.ToLower(strings.TrimSpace(code))
	if strings.TrimSpace(dto.Code) == "" {
		dto.Code = code
	}
	dto.Code = strings.ToLower(strings.TrimSpace(dto.Code))
	if strings.TrimSpace(dto.Category) == "" {
		dto.Category = dto.Code
	}
	normalizeDeviceTypeDimensions(&dto)
	if err := validateDeviceType(dto); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	out, err := s.store.UpdateDeviceType(ctx, code, dto)
	return out, normalize(err)
}

func (s *Service) DeleteDeviceType(ctx context.Context, code string) error {
	return normalize(s.store.DeleteDeviceType(ctx, strings.ToLower(strings.TrimSpace(code))))
}

func (s *Service) missingDevicesForFurniture(ctx context.Context, items []model.FurnitureDTO) ([]model.DeviceDTO, error) {
	snap, err := s.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	existing := map[string]bool{}
	for _, d := range snap.Devices {
		existing[d.DeviceID] = true
	}
	types, err := s.store.ListDeviceTypes(ctx)
	if err != nil && !errors.Is(normalize(err), ErrNotFound) {
		return nil, normalize(err)
	}
	typeByCode := map[string]model.DeviceTypeDTO{}
	typeByCategory := map[string]model.DeviceTypeDTO{}
	for _, typ := range types {
		typeByCode[strings.ToLower(typ.Code)] = typ
		typeByCategory[strings.ToLower(typ.Code)] = typ
		typeByCategory[strings.ToLower(typ.Category)] = typ
	}
	out := make([]model.DeviceDTO, 0)
	for _, item := range items {
		if item.DeviceID == nil || strings.TrimSpace(*item.DeviceID) == "" || existing[*item.DeviceID] {
			continue
		}
		category := strings.ToLower(strings.TrimSpace(item.Category))
		typ, ok := typeByCode[category]
		if !ok {
			typ, ok = typeByCategory[category]
		}
		if !ok {
			return nil, fmt.Errorf("%w: 家具 %s 的类型 %q 未注册，请先注册设备类型", ErrInvalid, item.ID, item.Category)
		}
		deviceID := *item.DeviceID
		out = append(out, buildDeviceFromType(deviceID, item.Name, item.RoomID, typ))
		existing[deviceID] = true
	}
	return out, nil
}

func buildDeviceFromType(id, name, roomID string, typ model.DeviceTypeDTO) model.DeviceDTO {
	state := map[string]any{}
	for _, cap := range typ.Capabilities {
		switch cap.Type {
		case "boolean":
			state[cap.Key] = cap.Key == "locked"
		case "range":
			v := 0.0
			if cap.Min != nil && cap.Max != nil {
				v = (*cap.Min + *cap.Max) / 2
			}
			switch cap.Key {
			case "targetTemp":
				v = 26
			case "brightness":
				v = 70
			case "colorTemp":
				v = 3500
			case "targetHumidity":
				v = 50
			}
			if cap.Min != nil && v < *cap.Min {
				v = *cap.Min
			}
			if cap.Max != nil && v > *cap.Max {
				v = *cap.Max
			}
			if cap.Min != nil && cap.Step != nil && *cap.Step > 0 {
				v = *cap.Min + float64(int((v-*cap.Min) / *cap.Step + 0.5))**cap.Step
			}
			state[cap.Key] = v
		case "enum":
			if len(cap.Options) > 0 {
				state[cap.Key] = cap.Options[0].Value
			}
		default:
			state[cap.Key] = 0.0
		}
	}
	deviceType := typ.Name
	if deviceType == "" {
		deviceType = typ.Code
	}
	return model.DeviceDTO{
		DeviceID: id, Name: name, DeviceType: deviceType, RoomID: roomID, Online: true,
		StateVersion: 1, State: state, Capabilities: append([]model.Capability(nil), typ.Capabilities...),
		ManualOverrides: []model.ManualOverride{},
	}
}

func normalizeDeviceTypeDimensions(dto *model.DeviceTypeDTO) {
	if len(dto.DefaultDimensions) == 3 {
		dto.DefaultWidth = dto.DefaultDimensions[0]
		dto.DefaultHeight = dto.DefaultDimensions[1]
		dto.DefaultDepth = dto.DefaultDimensions[2]
	} else if dto.DefaultWidth > 0 || dto.DefaultHeight > 0 || dto.DefaultDepth > 0 {
		dto.DefaultDimensions = []float64{dto.DefaultWidth, dto.DefaultHeight, dto.DefaultDepth}
	}
}

func validateDeviceType(dto model.DeviceTypeDTO) error {
	if dto.Code == "" {
		return errors.New("code 必填")
	}
	for _, r := range dto.Code {
		if !(r >= 'a' && r <= 'z') && !(r >= '0' && r <= '9') && r != '-' && r != '_' {
			return errors.New("code 只能包含小写字母、数字、- 和 _")
		}
	}
	if strings.TrimSpace(dto.Name) == "" {
		return errors.New("name 必填")
	}
	if strings.TrimSpace(dto.Category) == "" {
		dto.Category = dto.Code
	}
	return validateCapabilities(dto.Capabilities)
}

func validateRoom(room model.RoomDTO) error {
	if strings.TrimSpace(room.ID) == "" || strings.TrimSpace(room.Name) == "" {
		return errors.New("id 和 name 必填")
	}
	b := room.Bounds
	for _, v := range []float64{b.MinX, b.MaxX, b.MinZ, b.MaxZ} {
		if !finiteInFloorplanRange(v) {
			return errors.New("room bounds 超出允许坐标范围")
		}
	}
	if b.MinX >= b.MaxX || b.MinZ >= b.MaxZ {
		return errors.New("bounds 的 min 必须小于 max")
	}
	return nil
}

func validateFurniture(item model.FurnitureDTO) error {
	if strings.TrimSpace(item.ID) == "" || strings.TrimSpace(item.Name) == "" || strings.TrimSpace(item.Category) == "" || strings.TrimSpace(item.RoomID) == "" {
		return errors.New("id、name、category、roomId 必填")
	}
	if len(item.Position) != 3 {
		return errors.New("position 必须包含 3 个坐标")
	}
	for _, v := range item.Position {
		if !finiteInFloorplanRange(v) {
			return errors.New("position 超出允许坐标范围")
		}
	}
	if !isFinite(item.RotationY) {
		return errors.New("rotationY 必须为有限数值")
	}
	if len(item.Dimensions) != 3 {
		return errors.New("dimensions 必须为 3 个正数")
	}
	for _, v := range item.Dimensions {
		if !isFinite(v) || v <= 0 || v > maxFloorplanCoordinate {
			return errors.New("dimensions 必须为 3 个正数")
		}
	}
	if item.DeviceID != nil && strings.TrimSpace(*item.DeviceID) == "" {
		item.DeviceID = nil
	}
	return nil
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func finiteInFloorplanRange(v float64) bool {
	return isFinite(v) && math.Abs(v) <= maxFloorplanCoordinate
}

func validateFloorplan(dto model.FloorplanDTO) error {
	if dto.SchemaVersion != supportedFloorplanSchemaVersion {
		return fmt.Errorf("schemaVersion 必须为 %d", supportedFloorplanSchemaVersion)
	}
	if dto.Unit != "m" {
		return errors.New("unit 必须为 m")
	}
	for _, group := range [][]json.RawMessage{dto.Rooms, dto.Walls, dto.Furniture} {
		for _, raw := range group {
			if !json.Valid(raw) {
				return errors.New("floorplan 包含无效 JSON")
			}
		}
	}
	rooms, err := decodeRooms(dto.Rooms)
	if err != nil {
		return fmt.Errorf("rooms 格式无效：%v", err)
	}
	roomIDs := make(map[string]bool, len(rooms))
	roomByID := make(map[string]model.RoomDTO, len(rooms))
	for _, room := range rooms {
		if err := validateRoom(room); err != nil {
			return fmt.Errorf("房间 %s 无效：%v", room.ID, err)
		}
		if roomIDs[room.ID] {
			return fmt.Errorf("房间 id %s 重复", room.ID)
		}
		roomIDs[room.ID] = true
		roomByID[room.ID] = room
	}
	walls, err := decodeWalls(dto.Walls)
	if err != nil {
		return fmt.Errorf("walls 格式无效：%v", err)
	}
	wallIDs := make(map[string]bool, len(walls))
	for _, wall := range walls {
		if err := validateWall(wall); err != nil {
			return fmt.Errorf("墙体 %s 无效：%v", wall.ID, err)
		}
		if wallIDs[wall.ID] {
			return fmt.Errorf("墙体 id %s 重复", wall.ID)
		}
		wallIDs[wall.ID] = true
	}
	if err := validateWallsWithinRooms(rooms, walls); err != nil {
		return err
	}
	furniture, err := decodeFurniture(dto.Furniture)
	if err != nil {
		return fmt.Errorf("furniture 格式无效：%v", err)
	}
	furnitureIDs := make(map[string]bool, len(furniture))
	for _, item := range furniture {
		if err := validateFurniture(item); err != nil {
			return fmt.Errorf("家具 %s 无效：%v", item.ID, err)
		}
		if furnitureIDs[item.ID] {
			return fmt.Errorf("家具 id %s 重复", item.ID)
		}
		furnitureIDs[item.ID] = true
		if !roomIDs[item.RoomID] {
			return fmt.Errorf("家具 %s 引用了不存在的房间 %s", item.ID, item.RoomID)
		}
	}
	if err := validateFurnitureLayout(roomByID, furniture); err != nil {
		return err
	}
	return nil
}

type footprintPoint struct {
	x float64
	z float64
}

func validateFurnitureLayout(rooms map[string]model.RoomDTO, furniture []model.FurnitureDTO) error {
	for _, item := range furniture {
		room := rooms[item.RoomID]
		const tolerance = 0.02
		for _, corner := range furnitureFootprint(item) {
			if corner.x < room.Bounds.MinX-tolerance || corner.x > room.Bounds.MaxX+tolerance ||
				corner.z < room.Bounds.MinZ-tolerance || corner.z > room.Bounds.MaxZ+tolerance {
				return fmt.Errorf("家具 %s 超出所属房间 %s 的边界", item.ID, room.Name)
			}
		}
	}
	for i := 0; i < len(furniture); i++ {
		for j := i + 1; j < len(furniture); j++ {
			a, b := furniture[i], furniture[j]
			if math.Min(a.Position[1]+a.Dimensions[1], b.Position[1]+b.Dimensions[1])-math.Max(a.Position[1], b.Position[1]) <= 0.03 {
				continue
			}
			if furnitureFootprintsOverlap(furnitureFootprint(a), furnitureFootprint(b)) {
				return fmt.Errorf("家具 %s 与 %s 发生空间重叠", a.ID, b.ID)
			}
		}
	}
	return nil
}

func validateWallsWithinRooms(rooms []model.RoomDTO, walls []wallDTO) error {
	if len(rooms) == 0 || len(walls) == 0 {
		return nil
	}
	minX, maxX := rooms[0].Bounds.MinX, rooms[0].Bounds.MaxX
	minZ, maxZ := rooms[0].Bounds.MinZ, rooms[0].Bounds.MaxZ
	for _, room := range rooms[1:] {
		minX = math.Min(minX, room.Bounds.MinX)
		maxX = math.Max(maxX, room.Bounds.MaxX)
		minZ = math.Min(minZ, room.Bounds.MinZ)
		maxZ = math.Max(maxZ, room.Bounds.MaxZ)
	}
	const tolerance = 0.25
	for _, wall := range walls {
		for _, point := range [][]float64{wall.Start, wall.End} {
			if point[0] < minX-tolerance || point[0] > maxX+tolerance ||
				point[1] < minZ-tolerance || point[1] > maxZ+tolerance {
				return fmt.Errorf("墙体 %s 超出房间整体范围", wall.ID)
			}
		}
	}
	return nil
}

func furnitureFootprint(item model.FurnitureDTO) [4]footprintPoint {
	halfW := item.Dimensions[0] * 0.5
	halfD := item.Dimensions[2] * 0.5
	cosValue := math.Cos(item.RotationY)
	sinValue := math.Sin(item.RotationY)
	cx, cz := item.Position[0], item.Position[2]
	local := [4][2]float64{{-halfW, -halfD}, {halfW, -halfD}, {halfW, halfD}, {-halfW, halfD}}
	var out [4]footprintPoint
	for i, point := range local {
		out[i] = footprintPoint{
			x: cx + point[0]*cosValue + point[1]*sinValue,
			z: cz - point[0]*sinValue + point[1]*cosValue,
		}
	}
	return out
}

func furnitureFootprintsOverlap(a, b [4]footprintPoint) bool {
	const tolerance = 0.02
	for _, polygon := range [][4]footprintPoint{a, b} {
		for i := 0; i < len(polygon); i++ {
			p1, p2 := polygon[i], polygon[(i+1)%len(polygon)]
			edgeX, edgeZ := p2.x-p1.x, p2.z-p1.z
			axisX, axisZ := -edgeZ, edgeX
			length := math.Hypot(axisX, axisZ)
			if length < 1e-9 {
				continue
			}
			axisX, axisZ = axisX/length, axisZ/length
			minA, maxA := projectFootprint(a, axisX, axisZ)
			minB, maxB := projectFootprint(b, axisX, axisZ)
			if maxA <= minB+tolerance || maxB <= minA+tolerance {
				return false
			}
		}
	}
	return true
}

func projectFootprint(polygon [4]footprintPoint, axisX, axisZ float64) (float64, float64) {
	minValue := polygon[0].x*axisX + polygon[0].z*axisZ
	maxValue := minValue
	for i := 1; i < len(polygon); i++ {
		value := polygon[i].x*axisX + polygon[i].z*axisZ
		if value < minValue {
			minValue = value
		}
		if value > maxValue {
			maxValue = value
		}
	}
	return minValue, maxValue
}

func roomsByID(raw []json.RawMessage) (map[string]model.RoomDTO, error) {
	rooms, err := decodeRooms(raw)
	if err != nil {
		return nil, err
	}
	out := make(map[string]model.RoomDTO, len(rooms))
	for _, room := range rooms {
		out[room.ID] = room
	}
	return out, nil
}

func decodeWalls(raw []json.RawMessage) ([]wallDTO, error) {
	out := make([]wallDTO, 0, len(raw))
	for _, item := range raw {
		var wall wallDTO
		if err := json.Unmarshal(item, &wall); err != nil {
			return nil, err
		}
		out = append(out, wall)
	}
	return out, nil
}

func validateWall(wall wallDTO) error {
	if strings.TrimSpace(wall.ID) == "" {
		return errors.New("id 必填")
	}
	if len(wall.Start) != 2 || len(wall.End) != 2 {
		return errors.New("start 和 end 必须为 2 维坐标")
	}
	for _, v := range append(append([]float64{}, wall.Start...), wall.End...) {
		if !finiteInFloorplanRange(v) {
			return errors.New("坐标超出允许范围")
		}
	}
	if math.Abs(wall.Start[0]-wall.End[0]) < 1e-9 && math.Abs(wall.Start[1]-wall.End[1]) < 1e-9 {
		return errors.New("起止点不能重合")
	}
	if !isFinite(wall.Height) || wall.Height <= 0 || wall.Height > maxFloorplanCoordinate {
		return errors.New("height 必须为正数")
	}
	if !isFinite(wall.Thickness) || wall.Thickness <= 0 || wall.Thickness > maxFloorplanCoordinate {
		return errors.New("thickness 必须为正数")
	}
	return nil
}

func clearEmptyDeviceID(item *model.FurnitureDTO) {
	if item.DeviceID != nil && strings.TrimSpace(*item.DeviceID) == "" {
		item.DeviceID = nil
	}
}

func roomMissing(rawRooms []json.RawMessage, roomID string) bool {
	rooms, err := decodeRooms(rawRooms)
	if err != nil {
		return true
	}
	for _, room := range rooms {
		if room.ID == roomID {
			return false
		}
	}
	return true
}

func decodeRooms(raw []json.RawMessage) ([]model.RoomDTO, error) {
	out := make([]model.RoomDTO, 0, len(raw))
	for _, item := range raw {
		var room model.RoomDTO
		if err := json.Unmarshal(item, &room); err != nil {
			return nil, err
		}
		out = append(out, room)
	}
	return out, nil
}

func decodeFurniture(raw []json.RawMessage) ([]model.FurnitureDTO, error) {
	out := make([]model.FurnitureDTO, 0, len(raw))
	for _, item := range raw {
		var furniture model.FurnitureDTO
		if err := json.Unmarshal(item, &furniture); err != nil {
			return nil, err
		}
		out = append(out, furniture)
	}
	return out, nil
}

func encodeAny[T any](items []T) ([]json.RawMessage, error) {
	out := make([]json.RawMessage, 0, len(items))
	for _, item := range items {
		raw, err := json.Marshal(item)
		if err != nil {
			return nil, err
		}
		out = append(out, raw)
	}
	return out, nil
}

func parseFurnitureJSON(data []byte) ([]model.FurnitureDTO, error) {
	if len(data) == 0 {
		return nil, errors.New("JSON 内容为空")
	}
	if data[0] == '[' {
		var items []model.FurnitureDTO
		if err := json.Unmarshal(data, &items); err != nil {
			return nil, err
		}
		return items, nil
	}
	var envelope struct {
		Furniture []model.FurnitureDTO `json:"furniture"`
		Items     []model.FurnitureDTO `json:"items"`
	}
	if err := json.Unmarshal(data, &envelope); err != nil {
		return nil, err
	}
	if len(envelope.Furniture) > 0 {
		return envelope.Furniture, nil
	}
	if len(envelope.Items) > 0 {
		return envelope.Items, nil
	}
	var single model.FurnitureDTO
	if err := json.Unmarshal(data, &single); err != nil {
		return nil, err
	}
	if single.ID == "" {
		return nil, errors.New("JSON 中未找到 furniture 或 items 数组")
	}
	return []model.FurnitureDTO{single}, nil
}

func parseFurnitureCSV(data []byte) ([]model.FurnitureDTO, error) {
	reader := csv.NewReader(bytes.NewReader(data))
	reader.FieldsPerRecord = -1
	reader.TrimLeadingSpace = true
	rows, err := reader.ReadAll()
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	if len(rows) < 2 {
		return nil, errors.New("CSV 需要表头和至少一行数据")
	}
	index := map[string]int{}
	for i, h := range rows[0] {
		norm := strings.ReplaceAll(strings.ReplaceAll(strings.ToLower(strings.TrimSpace(h)), "_", ""), " ", "")
		index[norm] = i
	}
	get := func(row []string, names ...string) string {
		for _, name := range names {
			if i, ok := index[name]; ok && i < len(row) {
				return strings.TrimSpace(row[i])
			}
		}
		return ""
	}
	out := make([]model.FurnitureDTO, 0, len(rows)-1)
	for line, row := range rows[1:] {
		if len(row) == 0 || strings.TrimSpace(strings.Join(row, "")) == "" {
			continue
		}
		id, name, category, roomID := get(row, "id"), get(row, "name"), get(row, "category"), get(row, "roomid")
		if id == "" || name == "" || category == "" || roomID == "" {
			return nil, fmt.Errorf("CSV 第 %d 行缺少 id/name/category/roomId", line+2)
		}
		deviceIDRaw := get(row, "deviceid")
		var deviceID *string
		if deviceIDRaw != "" && !strings.EqualFold(deviceIDRaw, "null") {
			deviceID = &deviceIDRaw
		}
		position, err := parseVec3OrCols(get(row, "position"), get(row, "x", "positionx"), get(row, "y", "positiony"), get(row, "z", "positionz"), []float64{0, 0, 0})
		if err != nil {
			return nil, fmt.Errorf("CSV 第 %d 行 position 无效：%w", line+2, err)
		}
		dimensions, err := parseVec3OrCols(get(row, "dimensions"), get(row, "width", "w"), get(row, "height", "h"), get(row, "depth", "d"), []float64{0.5, 0.5, 0.5})
		if err != nil {
			return nil, fmt.Errorf("CSV 第 %d 行 dimensions 无效：%w", line+2, err)
		}
		rotation, _ := strconv.ParseFloat(get(row, "rotationy"), 64)
		out = append(out, model.FurnitureDTO{
			ID: id, Name: name, Category: category, RoomID: roomID, DeviceID: deviceID,
			Position: position, RotationY: rotation, Dimensions: dimensions, Notes: get(row, "notes"),
		})
	}
	return out, nil
}

func parseVec3OrCols(jsonValue, x, y, z string, fallback []float64) ([]float64, error) {
	if jsonValue != "" {
		var vec []float64
		if err := json.Unmarshal([]byte(jsonValue), &vec); err != nil {
			return nil, err
		}
		return vec, nil
	}
	if x != "" || y != "" || z != "" {
		parse := func(s string, fallback float64) (float64, error) {
			if s == "" {
				return fallback, nil
			}
			return strconv.ParseFloat(s, 64)
		}
		vx, err := parse(x, fallback[0])
		if err != nil {
			return nil, err
		}
		vy, err := parse(y, fallback[1])
		if err != nil {
			return nil, err
		}
		vz, err := parse(z, fallback[2])
		if err != nil {
			return nil, err
		}
		return []float64{vx, vy, vz}, nil
	}
	return append([]float64(nil), fallback...), nil
}
