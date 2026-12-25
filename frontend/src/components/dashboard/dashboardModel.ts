import type {
  ActivityItem,
  DashboardRoomSummary,
  DashboardSummary,
  DeviceDTO,
  EnvironmentEvaluation,
  EnvironmentReading,
  FurnitureItem,
  RoomDef,
  SceneDTO,
  SceneExecution,
  StrategyConfig,
} from '../../types/schema';
import { isDeviceActive, inferDeviceCategory } from '../workspace/deviceHelpers';

export interface RoomDashboardCard {
  roomId: string;
  name: string;
  temperature?: number;
  humidity?: number;
  illuminance?: number;
  occupancy?: boolean;
  sensorOnline?: boolean;
  deviceCount: number;
  onlineDeviceCount: number;
  activeDeviceCount: number;
  alarmCount: number;
  alarms: string[];
  updatedAt?: string;
}

export interface DashboardViewData {
  generatedAt: string;
  averageTemperature?: number;
  averageHumidity?: number;
  totalDevices: number;
  onlineDevices: number;
  activeDevices: number;
  offlineDevices: number;
  offlineAlerts: number;
  rooms: RoomDashboardCard[];
  source?: string;
}

export interface DashboardDerivationInput {
  rooms: RoomDef[];
  furniture: FurnitureItem[];
  devices: DeviceDTO[];
  environment: EnvironmentReading[];
  configs: StrategyConfig;
}

export interface EnergyComfortSuggestion {
  id: string;
  tone: 'energy' | 'comfort' | 'alert';
  title: string;
  detail: string;
  targetMode?: 'devices' | 'insights' | 'spatial';
}

function roundOne(value: number): number {
  return Math.round(value * 10) / 10;
}

function average(values: number[]): number | undefined {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return undefined;
  return roundOne(finite.reduce((sum, value) => sum + value, 0) / finite.length);
}

export function deriveDashboardSnapshot(input: DashboardDerivationInput): DashboardViewData {
  const { rooms, devices, environment, configs } = input;
  const onlineReadings = environment.filter((reading) => reading.sensorOnline);
  const deviceAmbientTemps = devices
    .map((device) => device.state.ambientTemp)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const offlineDevices = devices.filter((device) => !device.online).length;
  const offlineSensors = environment.filter((reading) => !reading.sensorOnline).length;
  const humidityHigh = configs.humidityHigh ?? 70;
  const illuminanceLow = configs.illuminanceLow ?? 150;

  const roomCards = rooms.map((room): RoomDashboardCard => {
    const reading = environment.find((item) => item.roomId === room.id);
    const roomDevices = devices.filter((device) => device.roomId === room.id);
    const alarms: string[] = [];
    if (reading && !reading.sensorOnline) alarms.push('环境传感器离线');
    if (reading && reading.humidity >= humidityHigh) alarms.push(`湿度偏高 ${reading.humidity}%`);
    if (reading && reading.occupancy && reading.illuminance < illuminanceLow) alarms.push('有人但光照偏低');
    const offlineInRoom = roomDevices.filter((device) => !device.online).length;
    if (offlineInRoom > 0) alarms.push(`${offlineInRoom} 台设备离线`);
    return {
      roomId: room.id,
      name: room.name,
      temperature: reading?.temperature,
      humidity: reading?.humidity,
      illuminance: reading?.illuminance,
      occupancy: reading?.occupancy,
      sensorOnline: reading?.sensorOnline,
      deviceCount: roomDevices.length,
      onlineDeviceCount: roomDevices.filter((device) => device.online).length,
      activeDeviceCount: roomDevices.filter(isDeviceActive).length,
      alarmCount: alarms.length,
      alarms,
      updatedAt: reading?.updatedAt,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    averageTemperature: average(onlineReadings.map((reading) => reading.temperature)) ?? average(deviceAmbientTemps),
    averageHumidity: average(onlineReadings.map((reading) => reading.humidity)),
    totalDevices: devices.length,
    onlineDevices: devices.filter((device) => device.online).length,
    activeDevices: devices.filter(isDeviceActive).length,
    offlineDevices,
    offlineAlerts: offlineDevices + offlineSensors,
    rooms: roomCards,
  };
}

function mergeRoomCard(
  roomId: string,
  fallback: RoomDashboardCard | undefined,
  apiRoom: DashboardRoomSummary | undefined,
  roomName: string
): RoomDashboardCard {
  const base: RoomDashboardCard = fallback ?? {
    roomId,
    name: roomName,
    deviceCount: 0,
    onlineDeviceCount: 0,
    activeDeviceCount: 0,
    alarmCount: 0,
    alarms: [],
  };
  const apiAlarms = apiRoom?.alarms && apiRoom.alarms.length > 0 ? apiRoom.alarms : base.alarms;
  return {
    roomId,
    name: apiRoom?.name ?? base.name ?? roomName,
    temperature: apiRoom?.temperature ?? base.temperature,
    humidity: apiRoom?.humidity ?? base.humidity,
    illuminance: apiRoom?.illuminance ?? base.illuminance,
    occupancy: apiRoom?.occupancy ?? base.occupancy,
    sensorOnline: apiRoom?.sensorOnline ?? base.sensorOnline,
    deviceCount: apiRoom?.deviceCount ?? base.deviceCount,
    onlineDeviceCount: apiRoom?.onlineDeviceCount ?? base.onlineDeviceCount,
    activeDeviceCount: apiRoom?.activeDeviceCount ?? base.activeDeviceCount,
    alarmCount: apiRoom?.alarmCount ?? apiAlarms.length,
    alarms: apiAlarms,
    updatedAt: apiRoom?.updatedAt ?? base.updatedAt,
  };
}

export function mergeDashboardSummary(
  apiSummary: DashboardSummary | null,
  derived: DashboardViewData,
  rooms: RoomDef[]
): DashboardViewData {
  const derivedById = new Map(derived.rooms.map((room) => [room.roomId, room]));
  const apiById = new Map((apiSummary?.rooms ?? []).map((room) => [room.roomId, room]));
  const orderedIds = [
    ...rooms.map((room) => room.id),
    ...(apiSummary?.rooms ?? []).map((room) => room.roomId),
    ...derived.rooms.map((room) => room.roomId),
  ].filter((roomId, index, list) => roomId && list.indexOf(roomId) === index);

  const mergedRooms = orderedIds.map((roomId) => {
    const roomName = rooms.find((room) => room.id === roomId)?.name ?? apiById.get(roomId)?.name ?? roomId;
    return mergeRoomCard(roomId, derivedById.get(roomId), apiById.get(roomId), roomName);
  });

  return {
    generatedAt: apiSummary?.generatedAt ?? derived.generatedAt,
    averageTemperature: apiSummary?.averageTemperature ?? derived.averageTemperature,
    averageHumidity: apiSummary?.averageHumidity ?? derived.averageHumidity,
    totalDevices: apiSummary?.totalDevices ?? derived.totalDevices,
    onlineDevices: apiSummary?.onlineDevices ?? derived.onlineDevices,
    activeDevices: apiSummary?.activeDevices ?? derived.activeDevices,
    offlineDevices: apiSummary?.offlineDevices ?? derived.offlineDevices,
    offlineAlerts: apiSummary?.offlineAlerts ?? apiSummary?.offlineDevices ?? derived.offlineAlerts,
    rooms: mergedRooms,
    source: apiSummary?.source,
  };
}

function statusLabel(status: string): string {
  const upper = status.toUpperCase();
  if (upper === 'SUCCEEDED' || upper === 'COMPLETED') return '已完成';
  if (upper === 'FAILED') return '失败';
  if (upper === 'PARTIAL') return '部分完成';
  if (upper === 'CANCELLED') return '已取消';
  if (upper === 'RUNNING') return '执行中';
  return status;
}

export function deriveActivityTimeline(input: {
  devices: DeviceDTO[];
  environment: EnvironmentReading[];
  rooms: RoomDef[];
  executions: SceneExecution[];
  scenes: SceneDTO[];
  limit?: number;
}): ActivityItem[] {
  const { devices, environment, rooms, executions, scenes } = input;
  const limit = Math.max(1, Math.min(50, input.limit ?? 12));
  const sceneNames = new Map(scenes.map((scene) => [scene.sceneId, scene.name]));
  const roomNames = new Map(rooms.map((room) => [room.id, room.name]));
  const items: ActivityItem[] = [];

  for (const device of devices) {
    if (!device.updatedAt || Number.isNaN(new Date(device.updatedAt).getTime())) continue;
    items.push({
      id: `device-${device.deviceId}-${device.updatedAt}`,
      type: 'device',
      title: `${device.name} 状态已同步`,
      description: `${device.deviceType} · ${device.online ? '在线' : '离线'}`,
      timestamp: device.updatedAt,
      roomId: device.roomId,
      deviceId: device.deviceId,
      status: device.online ? 'online' : 'offline',
    });
  }

  for (const reading of environment) {
    if (!reading.updatedAt || Number.isNaN(new Date(reading.updatedAt).getTime())) continue;
    items.push({
      id: `env-${reading.roomId}-${reading.updatedAt}`,
      type: 'environment',
      title: `${roomNames.get(reading.roomId) ?? reading.roomId}环境读数更新`,
      description: `温度 ${reading.temperature}°C · 湿度 ${reading.humidity}% · 光照 ${reading.illuminance}lx`,
      timestamp: reading.updatedAt,
      roomId: reading.roomId,
      status: reading.sensorOnline ? 'online' : 'offline',
    });
  }

  for (const execution of executions) {
    const timestamp = execution.finishedAt ?? execution.startedAt;
    if (!timestamp || Number.isNaN(new Date(timestamp).getTime())) continue;
    items.push({
      id: `scene-${execution.executionId}`,
      type: 'scene',
      title: `场景「${sceneNames.get(execution.sceneId) ?? execution.sceneId}」${statusLabel(execution.status)}`,
      description: execution.reason ?? execution.explanation ?? execution.currentAction,
      timestamp,
      sceneId: execution.sceneId,
      status: execution.status,
    });
  }

  return items
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, limit);
}

export function buildEnergyComfortSuggestions(input: {
  rooms: RoomDef[];
  furniture: FurnitureItem[];
  devices: DeviceDTO[];
  environment: EnvironmentReading[];
  configs: StrategyConfig;
  averageTemperature?: number;
  scenes: SceneDTO[];
}): EnergyComfortSuggestion[] {
  const { rooms, devices, environment, configs, averageTemperature, scenes } = input;
  const roomNames = new Map(rooms.map((room) => [room.id, room.name]));
  const humidityHigh = configs.humidityHigh ?? 70;
  const illuminanceLow = configs.illuminanceLow ?? 150;
  const suggestions: EnergyComfortSuggestion[] = [];

  for (const reading of environment) {
    const roomName = roomNames.get(reading.roomId) ?? reading.roomId;
    if (!reading.sensorOnline) {
      suggestions.push({
        id: `sensor-offline-${reading.roomId}`,
        tone: 'alert',
        title: `${roomName}环境传感器离线`,
        detail: '自动温控与光照策略已暂停，请检查传感器供电或网络连接。',
        targetMode: 'spatial',
      });
      continue;
    }
    if (reading.humidity >= humidityHigh) {
      suggestions.push({
        id: `humidity-${reading.roomId}`,
        tone: 'comfort',
        title: `${roomName}湿度偏高（${reading.humidity}%）`,
        detail: `当前高于策略阈值 ${humidityHigh}%，建议开启除湿或检查门窗状态。`,
        targetMode: 'devices',
      });
    }
    if (reading.occupancy && reading.illuminance < illuminanceLow) {
      suggestions.push({
        id: `light-${reading.roomId}`,
        tone: 'comfort',
        title: `${roomName}有人但光照偏低（${reading.illuminance}lx）`,
        detail: `低于补光阈值 ${illuminanceLow}lx，建议开启照明或调整窗帘。`,
        targetMode: 'devices',
      });
    }
    if (!reading.occupancy) {
      const activeLights = devices.filter(
        (device) => device.roomId === reading.roomId && isDeviceActive(device) && inferDeviceCategory(device) === 'light'
      ).length;
      if (activeLights > 0) {
        suggestions.push({
          id: `vacant-light-${reading.roomId}`,
          tone: 'energy',
          title: `${roomName}无人但仍有 ${activeLights} 盏灯开启`,
          detail: '可关闭照明，或使用无人节能规则减少待机耗电。',
          targetMode: 'insights',
        });
      }
    }
  }

  const offlineDevices = devices.filter((device) => !device.online).length;
  if (offlineDevices > 0) {
    suggestions.push({
      id: 'offline-devices',
      tone: 'alert',
      title: `${offlineDevices} 台设备当前离线`,
      detail: '请检查网络连接与设备供电，离线期间将无法执行远程控制。',
      targetMode: 'devices',
    });
  }

  const activeAc = devices.find(
    (device) => device.state.power === true && typeof device.state.targetTemp === 'number'
  );
  if (averageTemperature !== undefined && activeAc && typeof activeAc.state.targetTemp === 'number') {
    const target = activeAc.state.targetTemp;
    const gap = Math.abs(averageTemperature - target);
    if (gap >= 1) {
      suggestions.push({
        id: 'temperature-gap',
        tone: 'comfort',
        title: `全屋平均温度 ${averageTemperature}°C，偏离设定目标 ${target}°C`,
        detail: '可适当调整目标温度或检查门窗保温，避免空调持续高负载运行。',
        targetMode: 'devices',
      });
    } else {
      suggestions.push({
        id: 'temperature-comfort',
        tone: 'comfort',
        title: `当前全屋平均温度 ${averageTemperature}°C，处于舒适区间`,
        detail: `与运行中的空调目标 ${target}°C 相差 ${roundOne(gap)}°C，可保持当前设置。`,
      });
    }
  }

  if (devices.filter(isDeviceActive).length > 0 && scenes.some((scene) => scene.sceneId === 'away')) {
    suggestions.push({
      id: 'away-energy-plan',
      tone: 'energy',
      title: `${devices.filter(isDeviceActive).length} 台设备当前处于活跃状态`,
      detail: '离家时执行「离家」场景可关闭照明、空调并收合窗帘。',
      targetMode: 'insights',
    });
  }

  if (suggestions.length === 0) {
    suggestions.push({
      id: 'waiting-for-data',
      tone: 'comfort',
      title: '等待更多环境与设备数据',
      detail: '当前暂无明确的节能或舒适建议，系统会基于真实读数持续分析。',
    });
  }

  return suggestions.slice(0, 6);
}

export function buildPolicyExplanations(input: {
  environment: EnvironmentReading[];
  configs: StrategyConfig;
  evaluation: EnvironmentEvaluation | null;
  rooms: RoomDef[];
}): string[] {
  const { environment, configs, evaluation, rooms } = input;
  if (evaluation?.explanations.length) return evaluation.explanations;
  if (evaluation?.summary) return [evaluation.summary];
  if (environment.length === 0) return ['等待环境数据以生成策略解释'];

  const roomNames = new Map(rooms.map((room) => [room.id, room.name]));
  const humidityHigh = configs.humidityHigh ?? 70;
  const illuminanceLow = configs.illuminanceLow ?? 150;
  const unoccupiedOffMinutes = configs.unoccupiedOffMinutes ?? 15;
  const lines: string[] = [];

  for (const reading of environment) {
    const roomName = roomNames.get(reading.roomId) ?? reading.roomId;
    if (!reading.sensorOnline) {
      lines.push(`${roomName}传感器离线，已暂停自动光照与温控策略`);
      continue;
    }
    if (reading.humidity >= humidityHigh) {
      lines.push(`${roomName}湿度 ${reading.humidity}% 超过 ${humidityHigh}%，优先除湿`);
    }
    if (reading.occupancy && reading.illuminance < illuminanceLow) {
      lines.push(`${roomName}有人且光照 ${reading.illuminance}lx 低于 ${illuminanceLow}lx，触发补光`);
    }
    if (!reading.occupancy) {
      lines.push(`${roomName}无人，超过 ${unoccupiedOffMinutes} 分钟后执行无人节能`);
    }
  }

  return lines.length > 0 ? lines : ['当前环境读数处于策略阈值内，未触发自动动作'];
}
