package presentation

import (
	"testing"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

func TestGuestEventFiltering(t *testing.T) {
	guest := model.UserDTO{ID: 3, Username: "guest", Role: auth.RoleGuest, AllowedRooms: []string{"room-living"}}
	if !clientCanReceive(guest, eventMeta{Type: "device_state_delta", RoomID: "room-living"}) {
		t.Fatal("guest should receive living-room device delta")
	}
	if clientCanReceive(guest, eventMeta{Type: "device_state_delta", RoomID: "room-bedroom"}) {
		t.Fatal("guest must not receive bedroom delta")
	}
	if clientCanReceive(guest, eventMeta{Type: "env_updated", RoomID: "room-study"}) {
		t.Fatal("guest must not receive study environment")
	}
	if clientCanReceive(guest, eventMeta{Type: "scene_progress", SceneID: "away"}) {
		t.Fatal("guest must not receive sensitive scene progress")
	}
	member := model.UserDTO{ID: 2, Username: "member", Role: auth.RoleMember}
	if !clientCanReceive(member, eventMeta{Type: "device_state_delta", RoomID: "room-bedroom"}) {
		t.Fatal("member should receive all room deltas")
	}
}
