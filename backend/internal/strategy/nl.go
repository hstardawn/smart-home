package strategy

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

var (
	numberPattern      = regexp.MustCompile(`-?\d+(?:\.\d+)?`)
	temperaturePattern = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(?:度|℃|°c)`)
	percentPattern     = regexp.MustCompile(`(\d+(?:\.\d+)?)\s*[%％]`)
	kelvinPattern      = regexp.MustCompile(`(?i)(\d{4,5})\s*(?:k|开尔文)`)
	setValuePattern    = regexp.MustCompile(`(?:调到|调至|设为|设置为|温度(?:为|设为|调到|调至)?|湿度(?:为|设为|调到|调至)?|亮度(?:为|调到|调至|设为)?|色温(?:为|调到|调至|设为)?|到)\s*(\d+(?:\.\d+)?)`)
)

const (
	NLSummaryParameterOutOfRange = "参数超出允许范围"
	NLSummaryParameterStep       = "参数不符合步进要求"
)

type nlValidationError struct {
	summary string
	detail  string
}

func (e *nlValidationError) Error() string { return e.detail }

type nlIntent struct {
	Domain     string
	Power      *bool
	TargetTemp *float64
	Brightness *float64
	ColorTemp  *float64
	Openness   *float64
	Humidity   *float64
	Mode       string
	FanSpeed   string
	LockValue  *bool
}

type NLCandidate struct {
	DeviceID    string `json:"deviceId"`
	Name        string `json:"name"`
	Description string `json:"description"`
	CommandText string `json:"commandText"`
}

type NLInterpretation struct {
	Selected             *NLCandidate
	Candidates           []NLCandidate
	Ambiguous            bool
	Error                string
	ErrorSummary         string
	Intent               model.ParsedIntent
	Patch                map[string]any
	Summary              string
	Explanation          string
	RequiresConfirmation bool
	Domain               string
	SessionAction        string
	SessionParameter     any
}

// InterpretNL deterministically parses {room, device, action, parameter}, room
// ambiguity and multi-turn references. It is used both as the primary parser
// and the no-LLM fallback; every value is validated against real capabilities.
func InterpretNL(text string, devices []model.DeviceDTO, rooms []model.RoomDTO, session *model.NLSessionDTO) NLInterpretation {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return NLInterpretation{Error: "请输入要执行的家居控制指令"}
	}
	states := make([]stateDevice, 0, len(devices))
	for _, d := range devices {
		states = append(states, stateFromDTO(d))
	}

	// Multi-turn relative command: "调高一点" / "调低一点" / "再高一点".
	if isRelativeCommand(trimmed) {
		var device stateDevice
		ok := false
		if session != nil && session.DeviceID != "" {
			device, ok = findStateByID(states, session.DeviceID)
		}
		if !ok {
			explicit := matchExplicitDevices(states, trimmed)
			if len(explicit) == 1 {
				device, ok = explicit[0], true
			} else {
				candidates := filterByRoom(states, detectRooms(trimmed, rooms))
				if intent := parseNLIntent(trimmed); intent.Domain != "" {
					candidates = filterByDomain(candidates, intent.Domain)
				} else if strings.Contains(trimmed, "空调") {
					candidates = filterByDomain(candidates, "ac")
				} else if containsAny(trimmed, "灯", "照明", "亮度") {
					candidates = filterByDomain(candidates, "light")
				} else if containsAny(trimmed, "窗帘", "帘", "开合") {
					candidates = filterByDomain(candidates, "curtain")
				}
				if len(candidates) == 1 {
					device, ok = candidates[0], true
				}
			}
		}
		if !ok {
			return NLInterpretation{Error: "当前会话没有可调节的设备，请先指定房间或设备"}
		}
		var last any
		if session != nil && session.DeviceID == device.ID {
			last = session.LastParameter
		}
		patch, parameter, err := adjustRelative(device, trimmed, last)
		if err != nil {
			return NLInterpretation{Error: err.Error()}
		}
		action := "increase"
		if strings.Contains(trimmed, "低") || strings.Contains(trimmed, "降") || strings.Contains(trimmed, "减") {
			action = "decrease"
		}
		roomName := roomDisplayName(rooms, device.RoomID)
		candidate := NLCandidate{DeviceID: device.ID, Name: device.Name, Description: roomName + " · " + device.Type}
		interp := NLInterpretation{
			Selected: &candidate, Domain: device.kind(), Patch: patch,
			SessionAction: action, SessionParameter: parameter,
			Summary:     fmt.Sprintf("已将%s调整到 %s", device.Name, firstPatchText(patch)),
			Explanation: "已根据当前会话中的设备与当前状态计算相对调整值，并通过能力白名单校验。",
		}
		interp.Intent = model.ParsedIntent{Room: roomName, Device: device.Name, Action: action, Parameter: parameter}
		return interp
	}

	intent := parseNLIntent(trimmed)
	pronoun := containsAny(trimmed, "它", "这个", "那个")
	explicitNameMatches := matchExplicitDevices(states, trimmed)

	var selected *stateDevice
	if pronoun || (len(explicitNameMatches) == 0 && intent.Domain == "" && session != nil && session.DeviceID != "" && isSimplePronounAction(trimmed)) {
		if session == nil || session.DeviceID == "" {
			return NLInterpretation{Error: "无法从会话中确定要控制的设备"}
		}
		d, ok := findStateByID(states, session.DeviceID)
		if !ok {
			return NLInterpretation{Error: "会话中的设备已不存在"}
		}
		selected = &d
		if intent.Domain == "" {
			intent.Domain = d.kind()
		}
		if intent.Domain == "" && containsAny(trimmed, "关闭", "关掉", "关上", "关") {
			intent.Power = boolPointer(false)
		}
	}

	var candidates []stateDevice
	if selected != nil {
		candidates = []stateDevice{*selected}
	} else if len(explicitNameMatches) > 0 {
		candidates = explicitNameMatches
	} else {
		candidates = filterByRoom(states, detectRooms(trimmed, rooms))
		if intent.Domain != "" {
			candidates = filterByDomain(candidates, intent.Domain)
		} else if containsAny(trimmed, "打开", "开启", "关闭", "关掉", "关") {
			candidates = filterPowerDevices(candidates)
		}
	}

	if len(candidates) == 0 {
		return NLInterpretation{Error: "当前没有匹配该房间或类型的设备"}
	}
	if len(candidates) > 1 {
		options := make([]NLCandidate, 0, len(candidates))
		var firstErr error
		for _, d := range candidates {
			roomName := roomDisplayName(rooms, d.RoomID)
			patch, err := buildPatch(d, intent)
			if err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			options = append(options, NLCandidate{
				DeviceID: d.ID, Name: d.Name, Description: roomName + " · " + d.Type,
				CommandText: commandTextForCandidate(roomName, d, intent, patch),
			})
		}
		if len(options) == 0 {
			if firstErr != nil {
				return interpretationError(firstErr)
			}
			return NLInterpretation{Error: "候选设备均不支持该参数，请检查能力值域"}
		}
		return NLInterpretation{
			Ambiguous: true, Candidates: options,
			Intent: model.ParsedIntent{Room: joinedRoomNames(rooms, candidates), Device: deviceTypes(candidates), Action: actionName(intent, nil)},
		}
	}

	device := candidates[0]
	patch, err := buildPatch(device, intent)
	if err != nil {
		return interpretationError(err)
	}
	roomName := roomDisplayName(rooms, device.RoomID)
	action := actionName(intent, patch)
	capKey := primaryPatchKey(patch)
	parameter := patch[capKey]
	interp := NLInterpretation{
		Selected: &NLCandidate{DeviceID: device.ID, Name: device.Name, Description: roomName + " · " + device.Type},
		Domain:   device.kind(), Patch: patch,
		SessionAction: action, SessionParameter: map[string]any{"capabilityKey": capKey, "value": parameter},
		Summary:     executionSummary(device, intent, patch),
		Explanation: "指令已通过四元组解析、房间匹配和能力值域白名单校验。",
	}
	interp.Intent = model.ParsedIntent{Room: roomName, Device: device.Name, Action: action, Parameter: parameter}
	if device.isLock() {
		if locked, ok := patch["locked"].(bool); ok && !locked {
			interp.RequiresConfirmation = true
			interp.Explanation = "门锁解锁属于高危操作，需要二次确认；确认凭证单次有效且 60 秒后过期。"
		}
	}
	return interp
}

func stateFromDTO(d model.DeviceDTO) stateDevice {
	caps := make(map[string]deviceCapability, len(d.Capabilities))
	for _, c := range d.Capabilities {
		unit := ""
		if c.Unit != nil {
			unit = *c.Unit
		}
		minV, maxV, stepV := 0.0, 0.0, 0.0
		if c.Min != nil {
			minV = *c.Min
		}
		if c.Max != nil {
			maxV = *c.Max
		}
		if c.Step != nil {
			stepV = *c.Step
		}
		options := make([]string, 0, len(c.Options))
		for _, opt := range c.Options {
			options = append(options, opt.Value)
		}
		caps[c.Key] = deviceCapability{Key: c.Key, Label: c.Label, Type: c.Type, Unit: unit, Min: minV, Max: maxV, Step: stepV, Writable: c.Writable, Options: options}
	}
	state := make(map[string]any, len(d.State))
	for k, v := range d.State {
		state[k] = v
	}
	return stateDevice{ID: d.DeviceID, Name: d.Name, Type: d.DeviceType, RoomID: d.RoomID, Online: d.Online, State: state, Caps: caps}
}

func parseNLIntent(text string) nlIntent {
	intent := nlIntent{}
	if containsAny(text, "门锁", "锁门", "解锁", "开锁", "上锁", "锁上", "开门") {
		intent.Domain = "lock"
		lock := false
		if containsAny(text, "上锁", "锁门", "锁上", "关闭门锁", "关门") && !containsAny(text, "解锁", "开锁", "打开", "开门") {
			lock = true
		}
		intent.LockValue = boolPointer(lock)
		return intent
	}
	if containsAny(text, "空调") || (strings.Contains(text, "温度") && temperaturePattern.MatchString(text)) {
		intent.Domain = "ac"
		intent.Power = parsePower(text)
		if value, ok := firstNumber(temperaturePattern, text); ok {
			intent.TargetTemp = floatPointer(value)
		} else if containsAny(text, "调到", "调至", "设为", "设置为", "温度") {
			if value, ok := firstNumber(setValuePattern, text); ok {
				intent.TargetTemp = floatPointer(value)
			} else if value, ok := firstNumber(numberPattern, text); ok {
				intent.TargetTemp = floatPointer(value)
			}
		}
		switch {
		case containsAny(text, "制冷", "cool"):
			intent.Mode = "cool"
		case containsAny(text, "制热", "heat"):
			intent.Mode = "heat"
		case containsAny(text, "除湿", "dry"):
			intent.Mode = "dry"
		case containsAny(text, "送风", "fan"):
			intent.Mode = "fan"
		}
		switch {
		case containsAny(text, "静音", "低风", "低档风"):
			intent.FanSpeed = "low"
		case containsAny(text, "强劲", "高风", "最大风"):
			intent.FanSpeed = "high"
		case containsAny(text, "标准风", "中风"):
			intent.FanSpeed = "mid"
		case containsAny(text, "自动风"):
			intent.FanSpeed = "auto"
		}
		if intent.Power == nil {
			intent.Power = boolPointer(true)
		}
		return intent
	}
	if containsAny(text, "窗帘", "纱帘", "帘") {
		intent.Domain = "curtain"
		intent.Power = parsePower(text)
		openness := 100.0
		switch {
		case percentPattern.MatchString(text):
			if value, ok := firstNumber(percentPattern, text); ok {
				openness = value
			}
		case containsAny(text, "一半", "半开", "半拉"):
			openness = 50
		case intent.Power != nil && !*intent.Power:
			openness = 0
		}
		intent.Openness = floatPointer(openness)
		return intent
	}
	if containsAny(text, "灯", "照明") {
		intent.Domain = "light"
		intent.Power = parsePower(text)
		if percentPattern.MatchString(text) {
			if value, ok := firstNumber(percentPattern, text); ok {
				intent.Brightness = floatPointer(value)
			}
		} else if containsAny(text, "亮度", "调到", "调至", "设为", "设置为") {
			if value, ok := firstNumber(setValuePattern, text); ok {
				intent.Brightness = floatPointer(value)
			}
		}
		if kelvinPattern.MatchString(text) {
			if value, ok := firstNumber(kelvinPattern, text); ok {
				intent.ColorTemp = floatPointer(value)
			}
		} else if strings.Contains(text, "色温") {
			if value, ok := firstNumber(setValuePattern, text); ok {
				intent.ColorTemp = floatPointer(value)
			}
		} else {
			switch {
			case containsAny(text, "暖光"):
				intent.ColorTemp = floatPointer(3000)
			case containsAny(text, "自然光"):
				intent.ColorTemp = floatPointer(4000)
			case containsAny(text, "冷光", "白光"):
				intent.ColorTemp = floatPointer(5000)
			}
		}
		if intent.Power == nil && (intent.Brightness != nil || intent.ColorTemp != nil) {
			intent.Power = boolPointer(true)
		}
		return intent
	}
	if containsAny(text, "加湿", "除湿") {
		intent.Domain = "humidifier"
		intent.Power = parsePower(text)
		if value, ok := firstNumber(setValuePattern, text); ok {
			intent.Humidity = floatPointer(value)
		} else if percentPattern.MatchString(text) {
			if value, ok := firstNumber(percentPattern, text); ok {
				intent.Humidity = floatPointer(value)
			}
		}
		if intent.Power == nil && intent.Humidity != nil {
			intent.Power = boolPointer(true)
		}
		return intent
	}
	if containsAny(text, "打开", "开启", "关闭", "关掉") {
		intent.Power = parsePower(text)
	}
	return intent
}

func buildPatch(device stateDevice, intent nlIntent) (map[string]any, error) {
	switch intent.Domain {
	case "lock":
		if intent.LockValue == nil {
			return nil, fmt.Errorf("请说明要上锁还是解锁")
		}
		if _, ok := device.Caps["locked"]; !ok {
			return nil, fmt.Errorf("%s不支持门锁控制", device.Name)
		}
		return map[string]any{"locked": *intent.LockValue}, nil
	case "ac":
		patch := map[string]any{}
		if intent.Power != nil {
			if _, ok := device.Caps["power"]; !ok && !*intent.Power {
				return nil, fmt.Errorf("%s不支持电源控制", device.Name)
			}
			patch["power"] = *intent.Power
		}
		if intent.Power != nil && !*intent.Power {
			return patch, nil
		}
		if intent.TargetTemp != nil {
			if err := validateNumericCapability(device, "targetTemp", *intent.TargetTemp, 16, 30, 0.5, "目标温度"); err != nil {
				return nil, err
			}
			patch["targetTemp"] = *intent.TargetTemp
		}
		if intent.Mode != "" {
			if err := validateEnumCapability(device, "mode", intent.Mode, []string{"cool", "heat", "dry", "fan"}, "运行模式"); err != nil {
				return nil, err
			}
			patch["mode"] = intent.Mode
		}
		if intent.FanSpeed != "" {
			if err := validateEnumCapability(device, "fanSpeed", intent.FanSpeed, []string{"auto", "low", "mid", "high"}, "风速"); err != nil {
				return nil, err
			}
			patch["fanSpeed"] = intent.FanSpeed
		}
		if len(patch) == 0 {
			patch["power"] = true
		}
		return patch, nil
	case "light":
		patch := map[string]any{}
		if intent.Brightness != nil {
			if err := validateNumericCapability(device, "brightness", *intent.Brightness, 1, 100, 1, "亮度"); err != nil {
				return nil, err
			}
			patch["brightness"] = *intent.Brightness
		}
		if intent.ColorTemp != nil {
			if err := validateNumericCapability(device, "colorTemp", *intent.ColorTemp, 2700, 6500, 100, "色温"); err != nil {
				return nil, err
			}
			patch["colorTemp"] = *intent.ColorTemp
		}
		if intent.Power != nil {
			patch["power"] = *intent.Power
		} else if len(patch) > 0 {
			patch["power"] = true
		} else {
			current, _ := device.stateBool("power")
			patch["power"] = !current
		}
		return patch, nil
	case "curtain":
		value := 100.0
		if intent.Openness != nil {
			value = *intent.Openness
		}
		if err := validateNumericCapability(device, "openness", value, 0, 100, 1, "窗帘开合度"); err != nil {
			return nil, err
		}
		return map[string]any{"openness": value}, nil
	case "humidifier":
		patch := map[string]any{}
		if _, ok := device.Caps["power"]; !ok {
			return nil, fmt.Errorf("%s不支持开关控制", device.Name)
		}
		if intent.Power != nil {
			patch["power"] = *intent.Power
		}
		if intent.Humidity != nil {
			if err := validateNumericCapability(device, "targetHumidity", *intent.Humidity, 0, 100, 1, "目标湿度"); err != nil {
				return nil, err
			}
			patch["targetHumidity"] = *intent.Humidity
			patch["power"] = true
		}
		if len(patch) == 0 {
			current, _ := device.stateBool("power")
			patch["power"] = !current
		}
		return patch, nil
	default:
		patch, err := buildGenericPatch(device, intent)
		if err != nil {
			return nil, err
		}
		if len(patch) == 0 {
			return nil, fmt.Errorf("该设备没有可执行的控制能力")
		}
		return patch, nil
	}
}

func buildGenericPatch(device stateDevice, intent nlIntent) (map[string]any, error) {
	patch := map[string]any{}
	if intent.Power != nil {
		if _, ok := device.Caps["power"]; ok {
			patch["power"] = *intent.Power
		}
	}
	if intent.TargetTemp != nil {
		if _, ok := device.Caps["targetTemp"]; ok {
			if err := validateNumericCapability(device, "targetTemp", *intent.TargetTemp, 16, 30, 0.5, "目标温度"); err != nil {
				return nil, err
			}
			patch["targetTemp"] = *intent.TargetTemp
		}
	}
	if intent.Brightness != nil {
		if _, ok := device.Caps["brightness"]; ok {
			if err := validateNumericCapability(device, "brightness", *intent.Brightness, 1, 100, 1, "亮度"); err != nil {
				return nil, err
			}
			patch["brightness"] = *intent.Brightness
		}
	}
	if intent.ColorTemp != nil {
		if _, ok := device.Caps["colorTemp"]; ok {
			if err := validateNumericCapability(device, "colorTemp", *intent.ColorTemp, 2700, 6500, 100, "色温"); err != nil {
				return nil, err
			}
			patch["colorTemp"] = *intent.ColorTemp
		}
	}
	if intent.Openness != nil {
		if _, ok := device.Caps["openness"]; ok {
			if err := validateNumericCapability(device, "openness", *intent.Openness, 0, 100, 1, "窗帘开合度"); err != nil {
				return nil, err
			}
			patch["openness"] = *intent.Openness
		}
	}
	if intent.Humidity != nil {
		if _, ok := device.Caps["targetHumidity"]; ok {
			if err := validateNumericCapability(device, "targetHumidity", *intent.Humidity, 0, 100, 1, "目标湿度"); err != nil {
				return nil, err
			}
			patch["targetHumidity"] = *intent.Humidity
			if _, ok := device.Caps["power"]; ok {
				patch["power"] = true
			}
		}
	}
	if intent.Mode != "" {
		if _, ok := device.Caps["mode"]; ok {
			patch["mode"] = intent.Mode
		}
	}
	return patch, nil
}

func validateNumericCapability(device stateDevice, key string, value, defaultMin, defaultMax, defaultStep float64, label string) error {
	capability, ok := device.Caps[key]
	if !ok {
		return fmt.Errorf("%s不支持%s", device.Name, label)
	}
	if !capability.Writable {
		return fmt.Errorf("%s不支持写入", label)
	}
	minV, maxV, step := defaultMin, defaultMax, defaultStep
	if capability.Min != 0 || capability.Max != 0 {
		minV, maxV = capability.Min, capability.Max
	}
	if capability.Step > 0 {
		step = capability.Step
	}
	if value < minV || value > maxV {
		return &nlValidationError{
			summary: NLSummaryParameterOutOfRange,
			detail:  fmt.Sprintf("%s %s 超出允许范围，允许范围 [%s, %s]", label, formatNumber(value), formatNumber(minV), formatNumber(maxV)),
		}
	}
	if step > 0 {
		steps := (value - minV) / step
		if math.Abs(steps-math.Round(steps)) > 1e-6 {
			return &nlValidationError{
				summary: NLSummaryParameterStep,
				detail:  fmt.Sprintf("%s必须按 %s 步进设置", label, formatNumber(step)),
			}
		}
	}
	return nil
}

func interpretationError(err error) NLInterpretation {
	out := NLInterpretation{Error: err.Error()}
	var validationErr *nlValidationError
	if errors.As(err, &validationErr) {
		out.ErrorSummary = validationErr.summary
	}
	return out
}

func validateEnumCapability(device stateDevice, key, value string, defaults []string, label string) error {
	capability, ok := device.Caps[key]
	if !ok {
		return fmt.Errorf("%s不支持%s", device.Name, label)
	}
	if !capability.Writable {
		return fmt.Errorf("%s不支持写入", label)
	}
	options := defaults
	if len(capability.Options) > 0 {
		options = capability.Options
	}
	for _, option := range options {
		if option == value {
			return nil
		}
	}
	return fmt.Errorf("%s不支持选项 %q", label, value)
}

func parsePower(text string) *bool {
	normalized := strings.ReplaceAll(text, "开关", "")
	if containsAny(normalized, "关闭", "关掉", "关上", "关了", "合上", "拉上", "停止") || strings.Contains(normalized, "关") {
		return boolPointer(false)
	}
	if containsAny(normalized, "打开", "开启", "启动", "开灯", "开空调", "开窗帘", "开一下") || strings.Contains(normalized, "开") {
		return boolPointer(true)
	}
	return nil
}

func isRelativeCommand(text string) bool {
	return containsAny(text, "调高一点", "再高一点", "高一点", "调低一点", "再低一点", "低一点", "提高一点", "降低一点")
}

func adjustRelative(device stateDevice, text string, last any) (map[string]any, any, error) {
	if !device.Online {
		return nil, nil, fmt.Errorf("%s当前离线", device.Name)
	}
	key := ""
	if m, ok := last.(map[string]any); ok {
		if k, ok := m["capabilityKey"].(string); ok {
			if cap, exists := device.Caps[k]; exists && cap.Writable && cap.Type == "range" {
				key = k
			}
		}
	}
	if key == "" {
		for _, candidate := range []string{"targetTemp", "brightness", "colorTemp", "openness", "targetHumidity"} {
			if c, ok := device.Caps[candidate]; ok && c.Writable {
				key = candidate
				break
			}
		}
	}
	if key == "" {
		return nil, nil, fmt.Errorf("%s没有可调节的连续能力", device.Name)
	}
	cap := device.Caps[key]
	current := toFloat(device.State[key])
	if _, ok := device.State[key]; !ok {
		current = cap.Min
	}
	delta := map[string]float64{"targetTemp": 0.5, "brightness": 10, "colorTemp": 200, "openness": 10, "targetHumidity": 5}[key]
	if delta == 0 {
		delta = cap.Step
	}
	if delta <= 0 {
		delta = 1
	}
	if strings.Contains(text, "低") || strings.Contains(text, "降") || strings.Contains(text, "减") {
		delta = -delta
	}
	next := current + delta
	if cap.Max != 0 && next > cap.Max {
		next = cap.Max
	}
	if next < cap.Min {
		next = cap.Min
	}
	if cap.Step > 0 {
		next = cap.Min + math.Round((next-cap.Min)/cap.Step)*cap.Step
	}
	next = math.Round(next*1000) / 1000
	if math.Abs(next-current) < 1e-9 {
		return nil, nil, fmt.Errorf("%s的%s已到边界", device.Name, cap.Label)
	}
	patch := map[string]any{key: next}
	return patch, map[string]any{"capabilityKey": key, "value": next}, nil
}

func detectRooms(text string, rooms []model.RoomDTO) []model.RoomDTO {
	lower := strings.ToLower(text)
	seen := map[string]bool{}
	var out []model.RoomDTO
	add := func(r model.RoomDTO) {
		if !seen[r.ID] {
			seen[r.ID] = true
			out = append(out, r)
		}
	}
	for _, room := range rooms {
		if strings.Contains(lower, strings.ToLower(room.Name)) || strings.Contains(lower, strings.ToLower(room.ID)) {
			add(room)
		}
	}
	if strings.Contains(text, "卧室") {
		for _, room := range rooms {
			name := strings.ToLower(room.Name)
			id := strings.ToLower(room.ID)
			if strings.Contains(name, "卧") || strings.Contains(id, "bedroom") || strings.Contains(id, "bed") {
				add(room)
			}
		}
	}
	aliases := map[string][]string{"客厅": {"living"}, "书房": {"study"}, "厨房": {"kitchen"}, "卫生间": {"bathroom"}, "餐厅": {"dining"}, "阳台": {"balcony"}, "玄关": {"entry", "hall"}}
	for token, hints := range aliases {
		if !strings.Contains(text, token) {
			continue
		}
		for _, room := range rooms {
			hay := strings.ToLower(room.Name + " " + room.ID)
			for _, hint := range hints {
				if strings.Contains(hay, hint) {
					add(room)
				}
			}
		}
	}
	return out
}

func filterByRoom(devices []stateDevice, rooms []model.RoomDTO) []stateDevice {
	if len(rooms) == 0 {
		return devices
	}
	allowed := map[string]bool{}
	for _, r := range rooms {
		allowed[r.ID] = true
	}
	out := make([]stateDevice, 0, len(devices))
	for _, d := range devices {
		if allowed[d.RoomID] {
			out = append(out, d)
		}
	}
	return out
}

func filterByDomain(devices []stateDevice, domain string) []stateDevice {
	out := make([]stateDevice, 0, len(devices))
	for _, d := range devices {
		if d.kind() == domain {
			out = append(out, d)
		} else if domain == "humidifier" && strings.Contains(strings.ToLower(d.Name+d.Type), "湿") {
			out = append(out, d)
		} else if domain == "any" {
			out = append(out, d)
		}
	}
	return out
}

func filterPowerDevices(devices []stateDevice) []stateDevice {
	out := make([]stateDevice, 0, len(devices))
	for _, d := range devices {
		if _, ok := d.Caps["power"]; ok {
			out = append(out, d)
		}
	}
	return out
}

func matchExplicitDevices(devices []stateDevice, text string) []stateDevice {
	lower := strings.ToLower(text)
	var out []stateDevice
	for _, d := range devices {
		name := strings.ToLower(strings.TrimSpace(d.Name))
		if name != "" && strings.Contains(lower, name) {
			out = append(out, d)
		}
	}
	if len(out) > 0 {
		return out
	}
	for _, keyword := range []string{"加湿器", "除湿机", "净化器", "空气净化器"} {
		if !strings.Contains(text, keyword) {
			continue
		}
		for _, d := range devices {
			if strings.Contains(strings.ToLower(d.Name+d.Type), keyword) {
				out = appendUniqueDevice(out, d)
			}
		}
	}
	return out
}

func findStateByID(devices []stateDevice, id string) (stateDevice, bool) {
	for _, d := range devices {
		if d.ID == id {
			return d, true
		}
	}
	return stateDevice{}, false
}

func isSimplePronounAction(text string) bool {
	return containsAny(text, "打开", "关闭", "关掉", "开启", "关", "开")
}

func actionName(intent nlIntent, patch map[string]any) string {
	if intent.Domain == "lock" {
		if intent.LockValue != nil && *intent.LockValue {
			return "lock"
		}
		return "unlock"
	}
	if intent.Power != nil && !*intent.Power {
		return "turn_off"
	}
	if intent.Power != nil && *intent.Power && len(patch) <= 1 {
		return "turn_on"
	}
	if len(patch) > 0 {
		return "set"
	}
	return "toggle"
}

func executionSummary(device stateDevice, intent nlIntent, patch map[string]any) string {
	if locked, ok := patch["locked"].(bool); ok {
		if locked {
			return "已上锁" + device.Name
		}
		return "已解锁" + device.Name
	}
	if power, ok := patch["power"].(bool); ok && !power {
		return "已关闭" + device.Name
	}
	if temp, ok := patch["targetTemp"].(float64); ok {
		return fmt.Sprintf("已将%s调至 %s°C", device.Name, formatNumber(temp))
	}
	if brightness, ok := patch["brightness"].(float64); ok {
		return fmt.Sprintf("已将%s亮度调至 %s%%", device.Name, formatNumber(brightness))
	}
	if openness, ok := patch["openness"].(float64); ok {
		return fmt.Sprintf("已将%s开启至 %s%%", device.Name, formatNumber(openness))
	}
	if humidity, ok := patch["targetHumidity"].(float64); ok {
		return fmt.Sprintf("已将%s目标湿度调至 %s%%", device.Name, formatNumber(humidity))
	}
	if device.isLight() || device.isAC() {
		return "已开启" + device.Name
	}
	return "指令已下发至" + device.Name
}

func commandTextForCandidate(room string, d stateDevice, intent nlIntent, patch map[string]any) string {
	if !d.isLock() && len(patch) == 1 {
		if power, ok := patch["power"].(bool); ok {
			if power {
				return "打开" + room + d.Name
			}
			return "关闭" + room + d.Name
		}
	}
	if v, ok := patch["targetTemp"].(float64); ok {
		return fmt.Sprintf("将%s%s空调调到 %s 度", room, d.Name, formatNumber(v))
	}
	if v, ok := patch["brightness"].(float64); ok {
		return fmt.Sprintf("将%s%s亮度调到 %s%%", room, d.Name, formatNumber(v))
	}
	if v, ok := patch["openness"].(float64); ok {
		return fmt.Sprintf("将%s%s调到 %s%%", room, d.Name, formatNumber(v))
	}
	if v, ok := patch["targetHumidity"].(float64); ok {
		return fmt.Sprintf("将%s%s湿度调到 %s%%", room, d.Name, formatNumber(v))
	}
	if v, ok := patch["locked"].(bool); ok && !v {
		return "解锁" + room + d.Name
	}
	return "打开" + room + d.Name
}

func primaryPatchKey(patch map[string]any) string {
	for _, key := range []string{"targetTemp", "brightness", "colorTemp", "openness", "targetHumidity", "mode", "fanSpeed", "locked", "power"} {
		if _, ok := patch[key]; ok {
			return key
		}
	}
	for key := range patch {
		return key
	}
	return ""
}

func firstPatchText(patch map[string]any) string {
	key := primaryPatchKey(patch)
	return fmt.Sprintf("%s=%v", key, patch[key])
}

func roomDisplayName(rooms []model.RoomDTO, roomID string) string {
	for _, room := range rooms {
		if room.ID == roomID {
			return room.Name
		}
	}
	switch roomID {
	case "room-living":
		return "客厅"
	case "room-bedroom":
		return "主卧"
	case "room-study":
		return "书房"
	default:
		return roomID
	}
}

func joinedRoomNames(rooms []model.RoomDTO, candidates []stateDevice) string {
	var names []string
	seen := map[string]bool{}
	for _, d := range candidates {
		name := roomDisplayName(rooms, d.RoomID)
		if !seen[name] {
			seen[name] = true
			names = append(names, name)
		}
	}
	return strings.Join(names, "/")
}

func deviceTypes(candidates []stateDevice) string {
	seen := map[string]bool{}
	var names []string
	for _, d := range candidates {
		if !seen[d.Type] {
			seen[d.Type] = true
			names = append(names, d.Type)
		}
	}
	return strings.Join(names, "/")
}

func firstNumber(pattern *regexp.Regexp, text string) (float64, bool) {
	match := pattern.FindStringSubmatch(text)
	if len(match) < 2 {
		return 0, false
	}
	value, err := strconv.ParseFloat(match[1], 64)
	return value, err == nil
}

func formatNumber(value float64) string {
	return strings.TrimRight(strings.TrimRight(fmt.Sprintf("%.2f", value), "0"), ".")
}

func containsAny(text string, words ...string) bool {
	lower := strings.ToLower(text)
	for _, word := range words {
		if strings.Contains(lower, strings.ToLower(word)) {
			return true
		}
	}
	return false
}

func boolPointer(v bool) *bool        { return &v }
func floatPointer(v float64) *float64 { return &v }
