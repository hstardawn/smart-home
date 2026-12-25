package presentation

import (
	"encoding/json"
	"fmt"
	"math"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

type floorplanWall struct {
	ID        string    `json:"id"`
	Start     []float64 `json:"start"`
	End       []float64 `json:"end"`
	Height    float64   `json:"height"`
	Thickness float64   `json:"thickness"`
}

func filterFloorplanForUser(plan *model.FloorplanDTO, user model.UserDTO) *model.FloorplanDTO {
	if plan == nil || user.Role != auth.RoleGuest {
		return plan
	}
	filtered := *plan
	filtered.Rooms = []json.RawMessage{}
	filtered.Walls = []json.RawMessage{}
	filtered.Furniture = []json.RawMessage{}

	allowedRooms := make([]model.RoomDTO, 0)
	for _, raw := range plan.Rooms {
		var room model.RoomDTO
		if json.Unmarshal(raw, &room) != nil || !auth.CanAccessRoom(user, room.ID) {
			continue
		}
		allowedRooms = append(allowedRooms, room)
		filtered.Rooms = append(filtered.Rooms, raw)
	}
	for _, raw := range plan.Furniture {
		var item model.FurnitureDTO
		if json.Unmarshal(raw, &item) != nil || !auth.CanAccessRoom(user, item.RoomID) {
			continue
		}
		filtered.Furniture = append(filtered.Furniture, raw)
	}
	if len(allowedRooms) == 0 {
		return &filtered
	}

	wallIndex := 0
	for _, raw := range plan.Walls {
		var wall floorplanWall
		if json.Unmarshal(raw, &wall) != nil || len(wall.Start) != 2 || len(wall.End) != 2 {
			continue
		}
		seen := map[string]bool{}
		for _, room := range allowedRooms {
			start, end, ok := clipSegmentToRoom(wall.Start, wall.End, room.Bounds)
			if !ok {
				continue
			}
			key := fmt.Sprintf("%.4f,%.4f,%.4f,%.4f", start[0], start[1], end[0], end[1])
			if seen[key] {
				continue
			}
			seen[key] = true
			wallIndex++
			clipped := floorplanWall{
				ID: fmt.Sprintf("guest-wall-%d", wallIndex), Start: start, End: end,
				Height: wall.Height, Thickness: wall.Thickness,
			}
			encoded, err := json.Marshal(clipped)
			if err == nil {
				filtered.Walls = append(filtered.Walls, encoded)
			}
		}
	}
	return &filtered
}

func filterRoomsForUser(rooms []model.RoomDTO, user model.UserDTO) []model.RoomDTO {
	if user.Role != auth.RoleGuest {
		return rooms
	}
	out := make([]model.RoomDTO, 0, len(rooms))
	for _, room := range rooms {
		if auth.CanAccessRoom(user, room.ID) {
			out = append(out, room)
		}
	}
	return out
}

func filterFurnitureForUser(items []model.FurnitureDTO, user model.UserDTO) []model.FurnitureDTO {
	if user.Role != auth.RoleGuest {
		return items
	}
	out := make([]model.FurnitureDTO, 0, len(items))
	for _, item := range items {
		if auth.CanAccessRoom(user, item.RoomID) {
			out = append(out, item)
		}
	}
	return out
}

// clipSegmentToRoom applies Liang-Barsky clipping to the allowed room's bounds.
// Guests therefore only receive wall coordinates inside rooms they may see.
func clipSegmentToRoom(start, end []float64, bounds model.RoomBounds) ([]float64, []float64, bool) {
	dx, dz := end[0]-start[0], end[1]-start[1]
	t0, t1 := 0.0, 1.0
	p := [4]float64{-dx, dx, -dz, dz}
	q := [4]float64{
		start[0] - bounds.MinX,
		bounds.MaxX - start[0],
		start[1] - bounds.MinZ,
		bounds.MaxZ - start[1],
	}
	for i := 0; i < 4; i++ {
		if p[i] == 0 {
			if q[i] < 0 {
				return nil, nil, false
			}
			continue
		}
		ratio := q[i] / p[i]
		if p[i] < 0 {
			if ratio > t1 {
				return nil, nil, false
			}
			if ratio > t0 {
				t0 = ratio
			}
		} else {
			if ratio < t0 {
				return nil, nil, false
			}
			if ratio < t1 {
				t1 = ratio
			}
		}
	}
	if t1-t0 < 1e-9 {
		return nil, nil, false
	}
	round := func(v float64) float64 { return math.Round(v*1e6) / 1e6 }
	return []float64{
		round(start[0] + t0*dx),
		round(start[1] + t0*dz),
	}, []float64{
		round(start[0] + t1*dx),
		round(start[1] + t1*dz),
	}, true
}
