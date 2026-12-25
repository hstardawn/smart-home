package control

import (
	"testing"

	"github.com/hstardawn/smart-home/backend/internal/auth"
	"github.com/hstardawn/smart-home/backend/internal/model"
)

func TestResolveDeviceKindUsesTypeConfigBeforeNameAndCapabilities(t *testing.T) {
	types := []model.DeviceTypeDTO{
		{Code: "light", Name: "智能调光", Category: "light"},
		{Code: "ac", Name: "恒温空调", Category: "ac"},
		{Code: "lock", Name: "安防门锁", Category: "lock"},
		{Code: "curtain", Name: "电动窗帘", Category: "curtain"},
		{Code: "ambient", Name: "氛围设备", Category: "light"},
		{Code: "sensor", Name: "环境传感器", Category: "sensor"},
	}
	tests := []struct {
		name   string
		device model.DeviceDTO
		types  []model.DeviceTypeDTO
		want   string
	}{
		{
			name: "light renamed as air conditioner stays light",
			device: model.DeviceDTO{
				DeviceID: "dev-living", Name: "客厅空调", DeviceType: "智能调光",
				Capabilities: []model.Capability{{Key: "power", Type: "boolean", Writable: true}},
			},
			types: types, want: "light",
		},
		{
			name: "light renamed to arbitrary name still stays light",
			device: model.DeviceDTO{
				DeviceID: "dev-living", Name: "空间调节器", DeviceType: "智能调光",
				Capabilities: []model.Capability{{Key: "power", Type: "boolean", Writable: true}},
			},
			types: types, want: "light",
		},
		{
			name: "air conditioner renamed as a lamp stays ac",
			device: model.DeviceDTO{
				DeviceID: "dev-ac", Name: "客厅主灯", DeviceType: "恒温空调",
				Capabilities: []model.Capability{{Key: "power", Type: "boolean", Writable: true}},
			},
			types: types, want: "ac",
		},
		{
			name: "custom type code resolves through category",
			device: model.DeviceDTO{
				DeviceID: "dev-custom", Name: "客厅空调", DeviceType: "ambient",
				Capabilities: []model.Capability{{Key: "power", Type: "boolean", Writable: true}},
			},
			types: types, want: "light",
		},
		{
			name: "sensor category stays non-controllable even with misleading capability",
			device: model.DeviceDTO{
				DeviceID: "dev-sensor", Name: "客厅灯", DeviceType: "环境传感器",
				Capabilities: []model.Capability{{Key: "brightness", Type: "range", Writable: true}},
			},
			types: types, want: "other",
		},
		{
			name: "legacy fallback uses capabilities when type is unregistered",
			device: model.DeviceDTO{
				DeviceID: "dev-legacy", Name: "客厅空调", DeviceType: "旧型号",
				Capabilities: []model.Capability{{Key: "brightness", Type: "range", Writable: true}},
			},
			want: "light",
		},
		{
			name: "legacy fallback keeps curtain name before generic power",
			device: model.DeviceDTO{
				DeviceID: "dev-legacy", Name: "客厅窗帘", DeviceType: "旧型号",
				Capabilities: []model.Capability{{Key: "power", Type: "boolean", Writable: true}},
			},
			want: "curtain",
		},
		{
			name: "legacy power appliance remains appliance",
			device: model.DeviceDTO{
				DeviceID: "dev-purifier", Name: "空气净化器", DeviceType: "旧电器",
				Capabilities: []model.Capability{{Key: "power", Type: "boolean", Writable: true}},
			},
			want: "appliance",
		},
	}
	guest := model.UserDTO{ID: 3, Username: "guest", Role: auth.RoleGuest}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := resolveDeviceKind(&tc.device, tc.types)
			if got != tc.want {
				t.Fatalf("resolveDeviceKind() = %q, want %q", got, tc.want)
			}
			allowed := auth.CanControlDevice(guest, "room-living", got)
			if wantAllowed := tc.want == "light" || tc.want == "curtain"; allowed != wantAllowed {
				t.Fatalf("guest CanControlDevice(kind=%q) = %v, want %v", got, allowed, wantAllowed)
			}
		})
	}
}
