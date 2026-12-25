package strategy

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/hstardawn/smart-home/backend/internal/model"
)

type HabitCandidate struct {
	UserID            uint
	PatternKey        string
	DeviceID          string
	DeviceName        string
	CapabilityKey     string
	Value             any
	Title             string
	Description       string
	Rationale         string
	Confidence        float64
	CoverageRate      float64
	HitDays           int
	ObservationDays   int
	WindowStartMinute int
}

type habitEvent struct {
	userID        uint
	deviceID      string
	deviceName    string
	capabilityKey string
	date          string
	minute        int
	valueJSON     string
	value         any
}

// MineHabits extracts repeated device operations from real operation logs.
// Per user: same device+capability+value, ±30 minute window, one hit per date,
// coverage = hit dates / effective observation dates, >=70% and >=3 hit days.
func MineHabits(logs []model.OperationLogRecord, now time.Time) []HabitCandidate {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	since := now.Add(-30 * 24 * time.Hour)
	today := now.UTC().Format("2006-01-02")
	eventsByUser := map[uint][]habitEvent{}
	datesByUser := map[uint]map[string]bool{}

	for _, log := range logs {
		if !log.Success || log.UserID == 0 || log.DeviceID == "" || log.CapabilityKey == "" || len(log.Value.JSON) == 0 {
			continue
		}
		if log.CreatedAt.Before(since) || log.CreatedAt.After(now.Add(time.Minute)) {
			continue
		}
		var value any
		if err := json.Unmarshal(log.Value.JSON, &value); err != nil || value == nil {
			continue
		}
		canonical, err := json.Marshal(value)
		if err != nil {
			continue
		}
		at := log.CreatedAt.UTC()
		date := at.Format("2006-01-02")
		// Only completed observation days count; today's partial activity must not
		// lower coverage before the day is over.
		if date == today {
			continue
		}
		if datesByUser[log.UserID] == nil {
			datesByUser[log.UserID] = map[string]bool{}
		}
		datesByUser[log.UserID][date] = true
		eventsByUser[log.UserID] = append(eventsByUser[log.UserID], habitEvent{
			userID: log.UserID, deviceID: log.DeviceID, deviceName: log.DeviceName,
			capabilityKey: log.CapabilityKey, date: date, minute: at.Hour()*60 + at.Minute(),
			valueJSON: string(canonical), value: value,
		})
	}

	candidatesByKey := map[string]HabitCandidate{}
	userIDs := make([]uint, 0, len(eventsByUser))
	for userID := range eventsByUser {
		userIDs = append(userIDs, userID)
	}
	sort.Slice(userIDs, func(i, j int) bool { return userIDs[i] < userIDs[j] })
	for _, userID := range userIDs {
		observationDays := len(datesByUser[userID])
		if observationDays < 3 {
			continue
		}
		groups := map[string][]habitEvent{}
		for _, event := range eventsByUser[userID] {
			key := event.deviceID + "\x00" + event.capabilityKey + "\x00" + event.valueJSON
			groups[key] = append(groups[key], event)
		}
		for groupKey, group := range groups {
			bestCenter, bestHits, bestDistance := 0, 0, 1<<30
			for _, pivot := range group {
				hitDates := map[string]bool{}
				distanceSum := 0
				for _, event := range group {
					diff := absMinuteDiff(event.minute, pivot.minute)
					if diff <= 30 {
						hitDates[event.date] = true
						distanceSum += diff
					}
				}
				if len(hitDates) > bestHits || (len(hitDates) == bestHits && distanceSum < bestDistance) {
					bestCenter, bestHits, bestDistance = pivot.minute, len(hitDates), distanceSum
				}
			}
			coverage := float64(bestHits) / float64(observationDays)
			if bestHits < 3 || coverage < 0.70-1e-9 {
				continue
			}
			parts := strings.Split(groupKey, "\x00")
			if len(parts) != 3 {
				continue
			}
			deviceID, capabilityKey, valueJSON := parts[0], parts[1], parts[2]
			windowStart := ((bestCenter-30)%1440 + 1440) % 1440
			windowStart = (windowStart / 30) * 30
			patternRaw := fmt.Sprintf("%s|%s|%s|%03d", deviceID, capabilityKey, valueJSON, windowStart)
			sum := sha256.Sum256([]byte(patternRaw))
			patternKey := hex.EncodeToString(sum[:8])
			deviceName := group[0].deviceName
			for _, e := range group {
				if e.deviceName != "" {
					deviceName = e.deviceName
					break
				}
			}
			if deviceName == "" {
				deviceName = deviceID
			}
			var value any
			_ = json.Unmarshal([]byte(valueJSON), &value)
			hhmm := formatClock(bestCenter)
			capLabel := capabilityLabel(capabilityKey)
			valueText := formatHabitValue(value)
			candidate := HabitCandidate{
				UserID: userID, PatternKey: patternKey, DeviceID: deviceID, DeviceName: deviceName,
				CapabilityKey: capabilityKey, Value: value,
				Title:       fmt.Sprintf("%s自动控制建议", deviceName),
				Description: fmt.Sprintf("你经常在 %s 左右将%s的%s调到 %s，需要设为自动化规则吗？", hhmm, deviceName, capLabel, valueText),
				Rationale:   fmt.Sprintf("在最近 %d 个有效观察日中，有 %d 天于 %s 前后 30 分钟内执行相同操作，覆盖率 %.0f%%（%d/%d）。", observationDays, bestHits, hhmm, coverage*100, bestHits, observationDays),
				Confidence:  math.Round(coverage*1000) / 1000, CoverageRate: coverage,
				HitDays: bestHits, ObservationDays: observationDays, WindowStartMinute: windowStart,
			}
			cacheKey := fmt.Sprintf("%d|%s", userID, patternKey)
			if existing, ok := candidatesByKey[cacheKey]; !ok || candidate.CoverageRate > existing.CoverageRate || (candidate.CoverageRate == existing.CoverageRate && candidate.HitDays > existing.HitDays) {
				candidatesByKey[cacheKey] = candidate
			}
		}
	}
	out := make([]HabitCandidate, 0, len(candidatesByKey))
	for _, c := range candidatesByKey {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CoverageRate != out[j].CoverageRate {
			return out[i].CoverageRate > out[j].CoverageRate
		}
		if out[i].HitDays != out[j].HitDays {
			return out[i].HitDays > out[j].HitDays
		}
		return out[i].PatternKey < out[j].PatternKey
	})
	return out
}

func absMinuteDiff(a, b int) int {
	diff := a - b
	if diff < 0 {
		diff = -diff
	}
	if diff > 720 {
		diff = 1440 - diff
	}
	return diff
}

func formatClock(minute int) string {
	minute = ((minute % 1440) + 1440) % 1440
	return fmt.Sprintf("%02d:%02d", minute/60, minute%60)
}

func capabilityLabel(key string) string {
	labels := map[string]string{
		"power": "电源", "brightness": "亮度", "colorTemp": "色温", "targetTemp": "目标温度",
		"openness": "开合度", "targetHumidity": "目标湿度", "mode": "模式", "fanSpeed": "风速", "locked": "门锁状态",
	}
	if label, ok := labels[key]; ok {
		return label
	}
	return key
}

func formatHabitValue(value any) string {
	switch v := value.(type) {
	case bool:
		if v {
			return "开启"
		}
		return "关闭"
	case float64:
		return formatNumber(v)
	case string:
		return v
	default:
		return fmt.Sprint(v)
	}
}
