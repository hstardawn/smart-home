import type { DeviceDTO, FurnitureItem, RoomDef } from '../../types/schema';

export const DEVICE_CATEGORY_LABELS: Record<string, string> = {
  light: '照明灯具',
  curtain: '电动窗帘',
  ac: '空调温控',
  sensor: '环境传感',
  lock: '智能门锁',
  sofa: '客厅沙发',
  table: '桌几书台',
  bed: '卧室床具',
  cabinet: '储物柜体',
  appliance: '生活家电',
  humidifier: '加湿设备',
  other: '其他设备',
};

export function deviceCategoryLabel(category: string): string {
  return DEVICE_CATEGORY_LABELS[category] ?? category;
}

export function inferDeviceCategory(device: DeviceDTO, furniture?: FurnitureItem): string {
  if (furniture?.category) return furniture.category;
  const text = `${device.deviceType} ${device.name}`.toLowerCase();
  if (/灯|照明|light|lamp/.test(text)) return 'light';
  if (/空调|温控|air|ac\b/.test(text)) return 'ac';
  if (/窗帘|纱帘|curtain|blind/.test(text)) return 'curtain';
  if (/门锁|智能锁|lock/.test(text)) return 'lock';
  if (/加湿|humid/.test(text)) return 'humidifier';
  if (/传感|sensor/.test(text)) return 'sensor';
  if (/插座|家电|appliance/.test(text)) return 'appliance';

  const keys = new Set(device.capabilities.map((cap) => cap.key));
  if (keys.has('openness')) return 'curtain';
  if (keys.has('targetTemp') || keys.has('ambientTemp')) return 'ac';
  if (keys.has('targetHumidity')) return 'humidifier';
  if (keys.has('locked')) return 'lock';
  if (keys.has('brightness')) return 'light';
  if (keys.has('power')) return 'appliance';
  return 'other';
}

export function isDeviceActive(device: DeviceDTO): boolean {
  if (typeof device.state.power === 'boolean') return device.state.power;
  if (typeof device.state.openness === 'number') return device.state.openness > 0;
  return device.manualOverrides.some((override) => override.active);
}

export function describeDeviceState(device: DeviceDTO): string {
  if (!device.online) return '离线';
  const state = device.state;
  if (typeof state.power === 'boolean') {
    if (!state.power) return '已关闭';
    if (typeof state.targetTemp === 'number') {
      const mode = state.mode === 'heat' ? '制热' : state.mode === 'dry' ? '除湿' : state.mode === 'fan' ? '送风' : '制冷';
      return `${mode} · 目标 ${state.targetTemp}°C`;
    }
    if (typeof state.brightness === 'number') return `亮度 ${state.brightness}%`;
    if (typeof state.targetHumidity === 'number') return `目标湿度 ${state.targetHumidity}%`;
    return '运行中';
  }
  if (typeof state.openness === 'number') return `开合 ${state.openness}%`;
  if (typeof state.locked === 'boolean') {
    const battery = typeof state.battery === 'number' ? ` · 电量 ${state.battery}%` : '';
    return `${state.locked ? '已上锁' : '已解锁'}${battery}`;
  }
  if (typeof state.humidity === 'number') return `湿度 ${state.humidity}%`;
  if (typeof state.temperature === 'number') return `温度 ${state.temperature}°C`;
  return '在线';
}

export function formatUpdatedAt(iso?: string): string {
  if (!iso) return '--';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function deviceRoomName(roomId: string, rooms: RoomDef[], category?: string): string {
  if (category === 'lock') return '玄关';
  const room = rooms.find((item) => item.id === roomId);
  if (room) return room.name;
  return roomId || '未分配房间';
}
