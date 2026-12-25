package strategy

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"strings"
)

type deviceCapability struct {
	Key      string
	Label    string
	Type     string
	Unit     string
	Min      float64
	Max      float64
	Step     float64
	Writable bool
	Options  []string
}

type stateDevice struct {
	ID     string
	Name   string
	Type   string
	RoomID string
	Online bool
	State  map[string]any
	Caps   map[string]deviceCapability
	Raw    map[string]any
}

func readDevices(snapshot func() []map[string]any) []stateDevice {
	if snapshot == nil {
		return nil
	}
	raw := snapshot()
	out := make([]stateDevice, 0, len(raw))
	for _, item := range raw {
		d := stateDevice{
			ID:     getString(item, "deviceId", "device_id", "id"),
			Name:   getString(item, "name"),
			Type:   getString(item, "deviceType", "device_type", "type"),
			RoomID: getString(item, "roomId", "room_id"),
			Online: true,
			State:  asMap(item["state"]),
			Caps:   map[string]deviceCapability{},
			Raw:    item,
		}
		if online, ok := getBoolOK(item, "online"); ok {
			d.Online = online
		}
		if d.State == nil {
			d.State = map[string]any{}
		}
		for _, rawCap := range asMaps(item["capabilities"]) {
			capability := parseCapability(rawCap)
			if capability.Key != "" {
				d.Caps[capability.Key] = capability
			}
		}
		if d.ID == "" {
			continue
		}
		out = append(out, d)
	}
	return out
}

func parseCapability(m map[string]any) deviceCapability {
	c := deviceCapability{
		Key:      getString(m, "key", "capabilityKey", "capability_key"),
		Label:    getString(m, "label"),
		Type:     getString(m, "type"),
		Unit:     getString(m, "unit"),
		Min:      getFloat(m, "min"),
		Max:      getFloat(m, "max"),
		Step:     getFloat(m, "step"),
		Writable: true,
	}
	if writable, ok := getBoolOK(m, "writable"); ok {
		c.Writable = writable
	}
	for _, option := range asMaps(m["options"]) {
		value := getString(option, "value")
		if value == "" {
			value = getString(option, "label")
		}
		if value != "" {
			c.Options = append(c.Options, value)
		}
	}
	return c
}

func getString(m map[string]any, keys ...string) string {
	v, ok := getField(m, keys...)
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

func getFloat(m map[string]any, keys ...string) float64 {
	v, ok := getField(m, keys...)
	if !ok {
		return 0
	}
	return toFloat(v)
}

func (d stateDevice) stateFloat(keys ...string) float64 {
	return getFloat(d.State, keys...)
}

func (d stateDevice) stateBool(keys ...string) (bool, bool) {
	return getBoolOK(d.State, keys...)
}

func getBoolOK(m map[string]any, keys ...string) (bool, bool) {
	v, ok := getField(m, keys...)
	if !ok || v == nil {
		return false, false
	}
	switch x := v.(type) {
	case bool:
		return x, true
	case string:
		b, err := strconv.ParseBool(strings.TrimSpace(x))
		return b, err == nil
	case float64:
		return x != 0, true
	case int:
		return x != 0, true
	default:
		return false, false
	}
}

func toFloat(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case float32:
		return float64(x)
	case int:
		return float64(x)
	case int8:
		return float64(x)
	case int16:
		return float64(x)
	case int32:
		return float64(x)
	case int64:
		return float64(x)
	case uint:
		return float64(x)
	case uint8:
		return float64(x)
	case uint16:
		return float64(x)
	case uint32:
		return float64(x)
	case uint64:
		return float64(x)
	case json.Number:
		f, _ := x.Float64()
		return f
	case string:
		f, _ := strconv.ParseFloat(strings.TrimSpace(x), 64)
		return f
	default:
		return 0
	}
}

func asMap(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return nil
}

func asMaps(v any) []map[string]any {
	switch x := v.(type) {
	case []map[string]any:
		return x
	case []any:
		out := make([]map[string]any, 0, len(x))
		for _, item := range x {
			if m, ok := item.(map[string]any); ok {
				out = append(out, m)
			}
		}
		return out
	default:
		rv := reflect.ValueOf(v)
		if !rv.IsValid() || (rv.Kind() != reflect.Slice && rv.Kind() != reflect.Array) {
			return nil
		}
		out := make([]map[string]any, 0, rv.Len())
		for i := 0; i < rv.Len(); i++ {
			if m, ok := rv.Index(i).Interface().(map[string]any); ok {
				out = append(out, m)
			}
		}
		return out
	}
}

func getField(m map[string]any, keys ...string) (any, bool) {
	if m == nil {
		return nil, false
	}
	for _, key := range keys {
		if v, ok := m[key]; ok {
			return v, true
		}
	}
	for _, key := range keys {
		want := normalizeKey(key)
		for k, v := range m {
			if normalizeKey(k) == want {
				return v, true
			}
		}
	}
	return nil, false
}

func normalizeKey(s string) string {
	return strings.ReplaceAll(strings.ToLower(s), "_", "")
}

func (d stateDevice) kind() string {
	if d.isLock() {
		return "lock"
	}
	if d.isAC() {
		return "ac"
	}
	if d.isCurtain() {
		return "curtain"
	}
	if d.isLight() {
		return "light"
	}
	return ""
}

func (d stateDevice) isAC() bool {
	if _, ok := d.Caps["targetTemp"]; ok {
		return true
	}
	if _, ok := d.State["targetTemp"]; ok {
		return true
	}
	s := d.Name + d.Type
	return strings.Contains(s, "空调") || strings.Contains(strings.ToLower(s), "air conditioner")
}

func (d stateDevice) isCurtain() bool {
	if _, ok := d.Caps["openness"]; ok {
		return true
	}
	if _, ok := d.State["openness"]; ok {
		return true
	}
	s := d.Name + d.Type
	return strings.Contains(s, "窗帘") || strings.Contains(s, "纱帘") || strings.Contains(s, "帘")
}

func (d stateDevice) isLight() bool {
	s := d.Name + d.Type
	if strings.Contains(s, "灯") || strings.Contains(s, "照明") || strings.Contains(strings.ToLower(s), "light") {
		return true
	}
	_, hasPower := d.Caps["power"]
	_, hasBrightness := d.State["brightness"]
	return hasPower && hasBrightness
}

func (d stateDevice) isLock() bool {
	if _, ok := d.Caps["locked"]; ok {
		return true
	}
	if _, ok := d.State["locked"]; ok {
		return true
	}
	s := d.Name + d.Type
	return strings.Contains(s, "门锁") || strings.Contains(s, "锁")
}

var roomHints = []struct {
	token   string
	aliases []string
}{
	{"客厅", []string{"客厅", "living"}},
	{"主卧", []string{"主卧", "master", "bedroom"}},
	{"次卧", []string{"次卧", "second-bedroom"}},
	{"卧室", []string{"卧室", "bedroom"}},
	{"书房", []string{"书房", "study"}},
	{"厨房", []string{"厨房", "kitchen"}},
	{"卫生间", []string{"卫生间", "浴室", "bathroom"}},
	{"餐厅", []string{"餐厅", "dining"}},
	{"阳台", []string{"阳台", "balcony"}},
	{"玄关", []string{"玄关", "入户", "entry", "hallway"}},
}

func filterCandidates(devices []stateDevice, kind, text string) []stateDevice {
	base := make([]stateDevice, 0, len(devices))
	for _, d := range devices {
		if d.kind() == kind {
			base = append(base, d)
		}
	}
	if len(base) == 0 {
		return nil
	}
	lowerText := strings.ToLower(text)
	exact := make([]stateDevice, 0, 1)
	for _, d := range base {
		name := strings.ToLower(strings.TrimSpace(d.Name))
		if name != "" && strings.Contains(lowerText, name) {
			exact = append(exact, d)
		}
	}
	if len(exact) > 0 {
		return exact
	}

	var matchedRoom []stateDevice
	roomMentioned := false
	for _, hint := range roomHints {
		if !strings.Contains(text, hint.token) {
			continue
		}
		roomMentioned = true
		for _, d := range base {
			haystack := strings.ToLower(d.Name + " " + d.Type + " " + d.RoomID)
			for _, alias := range hint.aliases {
				if strings.Contains(haystack, strings.ToLower(alias)) {
					matchedRoom = appendUniqueDevice(matchedRoom, d)
					break
				}
			}
		}
	}
	if roomMentioned {
		return matchedRoom
	}
	return base
}

func appendUniqueDevice(list []stateDevice, d stateDevice) []stateDevice {
	for _, existing := range list {
		if existing.ID == d.ID {
			return list
		}
	}
	return append(list, d)
}

func roomDescription(roomID string) string {
	aliases := map[string]string{
		"room-living": "客厅", "room-bedroom": "主卧", "room-study": "书房",
		"room-kitchen": "厨房", "room-bathroom": "卫生间", "room-dining": "餐厅",
	}
	if name, ok := aliases[roomID]; ok {
		return name
	}
	if roomID == "" {
		return "未分区"
	}
	return roomID
}
