import { describe, expect, it } from 'vitest';
import {
  normalizeActivityList,
  normalizeDashboardSummary,
  normalizeEnvironmentSimulation,
  type DeviceDTO,
  type EnvironmentReading,
  type RoomDef,
  type SceneExecution,
} from '../../../types/schema';
import {
  SCENE_TEMPLATES,
  buildSceneActionsFromCurrentState,
  buildSceneTemplateActions,
  formatSceneActionPreview,
  getSimulationStatusDisplay,
  orderedScenes,
} from '../../workspace/sceneUtils';
import {
  buildEnergyComfortSuggestions,
  deriveActivityTimeline,
  deriveDashboardSnapshot,
  mergeDashboardSummary,
} from '../dashboardModel';

const rooms: RoomDef[] = [
  {
    id: 'room-living',
    name: '客厅',
    color: '#fff',
    bounds: { minX: 0, maxX: 4, minZ: 0, maxZ: 4 },
  },
  {
    id: 'room-bedroom',
    name: '主卧',
    color: '#fff',
    bounds: { minX: 4, maxX: 8, minZ: 0, maxZ: 4 },
  },
];

const environment: EnvironmentReading[] = [
  {
    roomId: 'room-living',
    temperature: 26,
    humidity: 72,
    illuminance: 100,
    occupancy: true,
    sensorOnline: true,
    updatedAt: '2026-12-24T10:00:00.000Z',
  },
  {
    roomId: 'room-bedroom',
    temperature: 24,
    humidity: 50,
    illuminance: 200,
    occupancy: false,
    sensorOnline: false,
    updatedAt: '2026-12-24T09:00:00.000Z',
  },
];

const devices: DeviceDTO[] = [
  {
    deviceId: 'dev-light-living',
    name: '客厅主灯',
    deviceType: '智能调光',
    roomId: 'room-living',
    online: true,
    stateVersion: 3,
    updatedAt: '2026-12-24T10:05:00.000Z',
    state: { power: true, brightness: 80 },
    capabilities: [
      { key: 'power', label: '开关', type: 'boolean', writable: true },
      { key: 'brightness', label: '亮度', type: 'range', min: 1, max: 100, step: 1, unit: '%', writable: true },
    ],
    manualOverrides: [],
  },
  {
    deviceId: 'dev-light-bedroom',
    name: '主卧灯',
    deviceType: '智能调光',
    roomId: 'room-bedroom',
    online: false,
    stateVersion: 2,
    updatedAt: '2026-12-24T09:30:00.000Z',
    state: { power: false, brightness: 20 },
    capabilities: [
      { key: 'power', label: '开关', type: 'boolean', writable: true },
      { key: 'brightness', label: '亮度', type: 'range', min: 1, max: 100, step: 1, unit: '%', writable: true },
    ],
    manualOverrides: [],
  },
];

describe('dashboard real-data derivation', () => {
  it('derives averages, device KPIs and room alarms without hardcoded values', () => {
    const summary = deriveDashboardSnapshot({
      rooms,
      furniture: [],
      devices,
      environment,
      configs: { humidityHigh: 70, illuminanceLow: 150 },
    });

    expect(summary.averageTemperature).toBe(26);
    expect(summary.averageHumidity).toBe(72);
    expect(summary.totalDevices).toBe(2);
    expect(summary.onlineDevices).toBe(1);
    expect(summary.activeDevices).toBe(1);
    expect(summary.offlineDevices).toBe(1);
    expect(summary.offlineAlerts).toBe(2);
    expect(summary.rooms[0].alarms).toContain('湿度偏高 72%');
    expect(summary.rooms[0].alarms).toContain('有人但光照偏低');
    expect(summary.rooms[1].alarms).toContain('环境传感器离线');
  });

  it('merges backend summary fields over local fallback values', () => {
    const derived = deriveDashboardSnapshot({
      rooms,
      furniture: [],
      devices,
      environment,
      configs: {},
    });
    const merged = mergeDashboardSummary({
      averageTemperature: 25.5,
      onlineDevices: 2,
      rooms: [{ roomId: 'room-living', temperature: 25.5, deviceCount: 5 }],
    }, derived, rooms);

    expect(merged.averageTemperature).toBe(25.5);
    expect(merged.onlineDevices).toBe(2);
    expect(merged.averageHumidity).toBe(72);
    expect(merged.rooms.find((room) => room.roomId === 'room-living')).toMatchObject({
      temperature: 25.5,
      deviceCount: 5,
    });
  });

  it('derives activity timestamps from real device/environment/execution state', () => {
    const execution: SceneExecution = {
      executionId: 'exec-1',
      sceneId: 'home',
      status: 'SUCCEEDED',
      progress: 100,
      startedAt: '2026-12-24T10:06:00.000Z',
      finishedAt: '2026-12-24T10:07:00.000Z',
    };
    const timeline = deriveActivityTimeline({
      devices,
      environment,
      rooms,
      executions: [execution],
      scenes: [{ sceneId: 'home', name: '回家', actions: [] }],
      limit: 12,
    });

    expect(timeline[0].id).toBe('scene-exec-1');
    expect(timeline.some((item) => item.type === 'environment' && item.timestamp === '2026-12-24T10:00:00.000Z')).toBe(true);
    expect(timeline.some((item) => item.type === 'device' && item.timestamp === '2026-12-24T10:05:00.000Z')).toBe(true);
  });

  it('builds energy/comfort suggestions from actual readings and offline state', () => {
    const suggestions = buildEnergyComfortSuggestions({
      rooms,
      furniture: [],
      devices,
      environment,
      configs: { humidityHigh: 70, illuminanceLow: 150 },
      averageTemperature: 26,
      scenes: [{ sceneId: 'away', name: '离家', actions: [] }],
    });
    const titles = suggestions.map((item) => item.title).join('|');
    expect(titles).toContain('客厅湿度偏高（72%）');
    expect(titles).toContain('主卧环境传感器离线');
    expect(titles).toContain('1 台设备当前离线');
  });

  it('normalizes the backend dashboard and activity response contracts', () => {
    const summary = normalizeDashboardSummary({
      generatedAt: '2026-12-24T11:00:00.000Z',
      home: {
        deviceCount: 6,
        onlineCount: 5,
        activeDeviceCount: 3,
        offlineCount: 1,
        temperatureAvg: 23.9,
        humidityAvg: 55,
      },
      rooms: [
        {
          roomId: 'room-living',
          name: '客厅',
          temperature: 24.2,
          humidity: 58,
          illuminance: 80,
          occupied: true,
          deviceCount: 4,
          onlineCount: 3,
          activeDevices: ['dev-light-living', 'dev-ac-living'],
          alertCount: 1,
        },
      ],
      alerts: [
        {
          id: 'device-offline-dev-light-living',
          severity: 'warning',
          title: '设备离线',
          detail: '客厅主灯已离线',
          roomId: 'room-living',
        },
      ],
    });

    expect(summary).toMatchObject({
      averageTemperature: 23.9,
      averageHumidity: 55,
      totalDevices: 6,
      onlineDevices: 5,
      activeDevices: 3,
      offlineDevices: 1,
      offlineAlerts: 1,
    });
    expect(summary.rooms[0]).toMatchObject({
      roomId: 'room-living',
      occupancy: true,
      onlineDeviceCount: 3,
      activeDeviceCount: 2,
      alarmCount: 1,
      alarms: ['设备离线'],
    });

    const activity = normalizeActivityList([
      {
        id: 'operation-1',
        type: 'operation',
        title: '调整客厅主灯亮度',
        detail: '亮度设为 35%',
        roomId: 'room-living',
        deviceId: 'dev-light-living',
        status: 'SUCCESS',
        createdAt: '2026-12-24T11:00:00.000Z',
      },
    ]);
    expect(activity[0]).toMatchObject({
      type: 'device',
      title: '调整客厅主灯亮度',
      description: '亮度设为 35%',
      timestamp: '2026-12-24T11:00:00.000Z',
    });
  });

  it('keeps home/away/sleep first while preserving additional store scenes', () => {
    const ordered = orderedScenes([
      { sceneId: 'movie', name: '观影', actions: [] },
      { sceneId: 'sleep', name: '睡眠', actions: [] },
      { sceneId: 'away', name: '离家', actions: [] },
      { sceneId: 'home', name: '回家', actions: [] },
    ]);
    expect(ordered.map((scene) => scene.sceneId)).toEqual(['home', 'away', 'sleep', 'movie']);
  });
});

describe('scene authoring and environment simulation UI model', () => {
  it('builds editable scene actions from current writable state and readable templates', () => {
    const devicesById = Object.fromEntries(devices.map((device) => [device.deviceId, device]));
    const current = buildSceneActionsFromCurrentState(devicesById);
    expect(current).toHaveLength(4);
    expect(current.every((row) => row.selected)).toBe(true);
    expect(current[0]).toMatchObject({
      deviceId: 'dev-light-living',
      capabilityKey: 'power',
      value: true,
    });

    expect(SCENE_TEMPLATES.map((template) => template.id)).toEqual(['home', 'away', 'sleep', 'movie', 'reading']);
    for (const template of SCENE_TEMPLATES) {
      const rows = buildSceneTemplateActions(template.id, devicesById);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.selected && row.capabilityKey)).toBe(true);
    }

    const preview = formatSceneActionPreview({ deviceId: 'dev-light-living', capabilityKey: 'brightness', value: 80, delayMs: 200 }, devicesById);
    expect(preview).toBe('客厅主灯 · 亮度：80% · 延时 200 ms');
  });

  it('normalizes backend simulation contract and readable status', () => {
    const running = normalizeEnvironmentSimulation({ enabled: true, intervalSeconds: 15, lastUpdatedAt: '2026-12-25T10:00:00.000Z' });
    expect(running).toMatchObject({ enabled: true, intervalSeconds: 15, status: 'running', lastUpdatedAt: '2026-12-25T10:00:00.000Z' });
    expect(getSimulationStatusDisplay(running)).toMatchObject({ label: '运行中', color: 'green' });

    const stopped = normalizeEnvironmentSimulation({ enabled: false, intervalSeconds: 999 });
    expect(stopped.intervalSeconds).toBe(300);
    expect(getSimulationStatusDisplay(stopped)).toMatchObject({ label: '已停止', color: 'default' });
  });
});
