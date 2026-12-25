package control

import (
	"context"
	"strings"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

func (s *Service) deviceKind(ctx context.Context, d *model.DeviceDTO) string {
	if d == nil {
		return "other"
	}
	types, err := s.store.ListDeviceTypes(ctx)
	if err != nil {
		return resolveDeviceKind(d, nil)
	}
	return resolveDeviceKind(d, types)
}

func resolveDeviceKind(d *model.DeviceDTO, types []model.DeviceTypeDTO) string {
	if d == nil {
		return "other"
	}
	if kind, ok := deviceKindFromTypeConfig(d, types); ok {
		return kind
	}
	if kind, ok := deviceKindFromCapabilities(d); ok {
		return kind
	}
	return legacyDeviceKind(d)
}

func deviceKindFromTypeConfig(d *model.DeviceDTO, types []model.DeviceTypeDTO) (string, bool) {
	deviceType := normalizeTypeKey(d.DeviceType)
	if deviceType != "" {
		for _, typ := range types {
			if deviceType != normalizeTypeKey(typ.Code) && deviceType != normalizeTypeKey(typ.Name) {
				continue
			}
			for _, configured := range []string{typ.Category, typ.Code, typ.ModelKey} {
				if kind, ok := canonicalDeviceKind(configured); ok {
					return kind, true
				}
			}
		}
		if kind, ok := canonicalDeviceKind(deviceType); ok {
			return kind, true
		}
	}
	return "", false
}

func deviceKindFromCapabilities(d *model.DeviceDTO) (string, bool) {
	hasCapability := func(key string) bool {
		for _, capability := range d.Capabilities {
			if capability.Key == key {
				return true
			}
		}
		return false
	}
	switch {
	case hasCapability("locked"):
		return "lock", true
	case hasCapability("targetTemp"):
		return "ac", true
	case hasCapability("openness"):
		return "curtain", true
	case hasCapability("brightness"):
		return "light", true
	case hasCapability("targetHumidity"):
		return "humidifier", true
	case hasEnumOption(d, "mode", "dry"):
		return "humidifier", true
	default:
		return "", false
	}
}

func legacyDeviceKind(d *model.DeviceDTO) string {
	name := strings.ToLower(d.Name + d.DeviceType + d.DeviceID)
	switch {
	case strings.Contains(name, "lock") || strings.Contains(name, "门锁"):
		return "lock"
	case strings.Contains(name, "空调") || strings.Contains(name, "air conditioner") || strings.Contains(name, "air-conditioner") || containsASCIIWord(name, "ac"):
		return "ac"
	case strings.Contains(name, "窗帘") || strings.Contains(name, "curtain"):
		return "curtain"
	case strings.Contains(name, "灯") || strings.Contains(name, "light"):
		return "light"
	case strings.Contains(name, "湿") || strings.Contains(name, "humid"):
		return "humidifier"
	}
	for _, capability := range d.Capabilities {
		if capability.Key == "power" {
			return "appliance"
		}
	}
	return "other"
}

func canonicalDeviceKind(raw string) (string, bool) {
	value := strings.ToLower(strings.TrimSpace(raw))
	if value == "" {
		return "", false
	}
	normalized := strings.NewReplacer("_", "-", " ", "-").Replace(value)
	switch {
	case strings.Contains(normalized, "lock") || strings.Contains(normalized, "门锁"):
		return "lock", true
	case strings.Contains(normalized, "curtain") || strings.Contains(normalized, "blind") || strings.Contains(normalized, "窗帘"):
		return "curtain", true
	case strings.Contains(normalized, "sensor") || strings.Contains(normalized, "传感器") || normalized == "other" || normalized == "unknown":
		return "other", true
	case strings.Contains(normalized, "humidifier") || strings.Contains(normalized, "dehumidifier") || strings.Contains(normalized, "加湿器") || strings.Contains(normalized, "除湿机"):
		return "humidifier", true
	case strings.Contains(normalized, "light") || strings.Contains(normalized, "lamp") || strings.Contains(normalized, "bulb") || strings.Contains(normalized, "照明") || strings.Contains(normalized, "灯"):
		return "light", true
	case normalized == "ac" || strings.HasPrefix(normalized, "ac-") || strings.HasSuffix(normalized, "-ac") || strings.Contains(normalized, "air-conditioner") || strings.Contains(normalized, "hvac") || strings.Contains(normalized, "空调"):
		return "ac", true
	case strings.Contains(normalized, "appliance") || strings.Contains(normalized, "电器"):
		return "appliance", true
	default:
		return "", false
	}
}

func normalizeTypeKey(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func hasEnumOption(d *model.DeviceDTO, key, value string) bool {
	for _, capability := range d.Capabilities {
		if capability.Key != key {
			continue
		}
		for _, option := range capability.Options {
			if option.Value == value {
				return true
			}
		}
	}
	return false
}

func containsASCIIWord(text, word string) bool {
	for start := 0; start+len(word) <= len(text); start++ {
		if text[start:start+len(word)] != word {
			continue
		}
		beforeOK := start == 0 || !isASCIIAlphaNumeric(text[start-1])
		end := start + len(word)
		afterOK := end == len(text) || !isASCIIAlphaNumeric(text[end])
		if beforeOK && afterOK {
			return true
		}
	}
	return false
}

func isASCIIAlphaNumeric(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9')
}
