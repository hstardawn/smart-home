/**
 * Isolated Mock Backend Transport.
 *
 * This module behaves like an external server double when `VITE_USE_MOCK=true`:
 * persistence lives in a dedicated mock-server storage namespace, while auth,
 * dynamic types, import/export, environments, configs, scenes, automations and
 * realtime events all follow the same API contracts as the live backend.
 */

import {
  DeviceDTOSchema,
  DeviceTypeDTOSchema,
  FurnitureItemSchema,
  normalizeEnvironmentEvaluation,
  normalizeEnvironmentReading,
  normalizeEnvironmentSimulation,
  normalizeAutomationRule,
  normalizeHabitSuggestion,
  normalizeScene,
  sanitizeFloorplanPayload,
  type ActivityItem,
  type AuthUser,
  type AutomationRule,
  type CapabilitySpec,
  type CapabilityValue,
  type DeviceCommandRequest,
  type DeviceCommandResponse,
  type DeviceDTO,
  type DashboardSummary,
  type DeviceHistoryResponse,
  type DeviceSnapshotResponse,
  type DeviceTypeDTO,
  type EnvironmentEvaluation,
  type EnvironmentReading,
  type EnvironmentReadingInput,
  type EnvironmentSimulation,
  type EnvironmentSimulationInput,
  type FloorplanDTO,
  type FurnitureItem,
  type HabitMiningResponse,
  type HabitSuggestionCard,
  type NlCommandResponse,
  type SceneAction,
  type SceneDTO,
  type SceneExecution,
  type SceneTriggerResponse,
  type StrategyConfig,
  type WsEnvUpdatedMessage,
  type WsInboundMessage,
  type WsSceneProgressMessage,
  type WsStateDeltaMessage,
} from '../types/schema';
import { furnitureToCsv, parseFurnitureCsv } from '../utils/furnitureCsv';

const MOCK_SERVER_FLOORPLAN_KEY = '__lumina_mock_server_floorplan_v2__';
const MOCK_SERVER_DEVICES_KEY = '__lumina_mock_server_devices_v1__';
const MOCK_SERVER_TYPES_KEY = '__lumina_mock_server_types_v1__';
const MOCK_SERVER_ENV_KEY = '__lumina_mock_server_env_v1__';
const MOCK_SERVER_SIMULATION_KEY = '__lumina_mock_server_simulation_v1__';
const MOCK_SERVER_CONFIG_KEY = '__lumina_mock_server_config_v1__';
const MOCK_SERVER_SCENES_KEY = '__lumina_mock_server_scenes_v1__';
const MOCK_SERVER_AUTOMATIONS_KEY = '__lumina_mock_server_automations_v1__';

export const INITIAL_MOCK_FLOORPLAN: FloorplanDTO = {
  schemaVersion: 1,
  floorplanVersion: 1,
  unit: 'm',
  updatedAt: new Date().toISOString(),
  rooms: [
    {
      id: 'room-living',
      name: '客厅',
      color: '#DEC5A4',
      bounds: { minX: -4.8, maxX: 0.6, minZ: -3.4, maxZ: 3.4 },
    },
    {
      id: 'room-bedroom',
      name: '主卧',
      color: '#D6BA96',
      bounds: { minX: 0.6, maxX: 4.8, minZ: -0.2, maxZ: 3.4 },
    },
    {
      id: 'room-study',
      name: '书房',
      color: '#DFC8A9',
      bounds: { minX: 0.6, maxX: 4.8, minZ: -3.4, maxZ: -0.2 },
    },
  ],
  walls: [
    { id: 'w-north', start: [-4.8, -3.4], end: [4.8, -3.4], height: 2.6, thickness: 0.16 },
    { id: 'w-south-left', start: [-4.8, 3.4], end: [-1.4, 3.4], height: 2.6, thickness: 0.16 },
    { id: 'w-south-right', start: [-0.1, 3.4], end: [4.8, 3.4], height: 2.6, thickness: 0.16 },
    { id: 'w-west', start: [-4.8, -3.4], end: [-4.8, 3.4], height: 2.6, thickness: 0.16 },
    { id: 'w-east', start: [4.8, -3.4], end: [4.8, 3.4], height: 2.6, thickness: 0.16 },
    { id: 'w-mid-top', start: [0.6, -3.4], end: [0.6, -1.5], height: 2.6, thickness: 0.14 },
    { id: 'w-mid-center', start: [0.6, -0.5], end: [0.6, 1.1], height: 2.6, thickness: 0.14 },
    { id: 'w-mid-bottom', start: [0.6, 2.1], end: [0.6, 3.4], height: 2.6, thickness: 0.14 },
    { id: 'w-study-div', start: [0.6, -0.2], end: [4.8, -0.2], height: 2.6, thickness: 0.14 },
  ],
  furniture: [
    {
      id: 'furn-living-light',
      name: '客厅主灯',
      category: 'light',
      roomId: 'room-living',
      deviceId: 'dev-light-living',
      position: [-2.1, 2.25, 0.2],
      rotationY: 0,
      dimensions: [0.72, 0.24, 0.72],
      notes: '支持亮度与色温无级调节',
    },
    {
      id: 'furn-living-ac',
      name: '客厅空调',
      category: 'ac',
      roomId: 'room-living',
      deviceId: 'dev-ac-living',
      position: [-4.58, 2.0, -1.1],
      rotationY: Math.PI / 2,
      dimensions: [1.05, 0.3, 0.24],
    },
    {
      id: 'furn-living-curtain',
      name: '客厅纱帘',
      category: 'curtain',
      roomId: 'room-living',
      deviceId: 'dev-curtain-living',
      position: [-2.1, 0.1, -3.22],
      rotationY: 0,
      dimensions: [3.4, 2.35, 0.14],
    },
    {
      id: 'furn-bedroom-light',
      name: '主卧吸顶灯',
      category: 'light',
      roomId: 'room-bedroom',
      deviceId: 'dev-light-bedroom',
      position: [2.7, 2.25, 1.6],
      rotationY: 0,
      dimensions: [0.6, 0.2, 0.6],
    },
    {
      id: 'furn-study-light',
      name: '书房阅读灯',
      category: 'light',
      roomId: 'room-study',
      deviceId: 'dev-light-study',
      position: [2.6, 2.25, -1.8],
      rotationY: 0,
      dimensions: [0.52, 0.18, 0.52],
    },
    {
      id: 'furn-front-lock',
      name: '入户门锁',
      category: 'lock',
      roomId: 'room-living',
      deviceId: 'dev-lock-front',
      position: [-1.45, 1.05, 3.3],
      rotationY: Math.PI,
      dimensions: [0.18, 0.38, 0.12],
    },
    {
      id: 'furn-sofa',
      name: '原木三人沙发',
      category: 'sofa',
      roomId: 'room-living',
      deviceId: null,
      position: [-2.1, 0, 1.55],
      rotationY: Math.PI,
      dimensions: [2.35, 0.78, 0.92],
    },
    {
      id: 'furn-table',
      name: '原木茶几',
      category: 'table',
      roomId: 'room-living',
      deviceId: null,
      position: [-2.1, 0, 0.25],
      rotationY: 0,
      dimensions: [1.22, 0.42, 0.66],
    },
    {
      id: 'furn-bed',
      name: '主卧双人床',
      category: 'bed',
      roomId: 'room-bedroom',
      deviceId: null,
      position: [2.85, 0, 1.65],
      rotationY: -Math.PI / 2,
      dimensions: [2.0, 0.58, 2.1],
    },
    {
      id: 'furn-study-desk',
      name: '书房长书桌',
      category: 'table',
      roomId: 'room-study',
      deviceId: null,
      position: [2.7, 0, -2.5],
      rotationY: 0,
      dimensions: [1.5, 0.74, 0.68],
    },
  ],
};

function createInitialDevices(): DeviceDTO[] {
  const now = new Date();
  const overrideExpires = new Date(now.getTime() + 30 * 60 * 1000).toISOString();

  return [
    {
      deviceId: 'dev-light-living',
      name: '客厅主灯',
      deviceType: '智能调光',
      roomId: 'room-living',
      online: true,
      stateVersion: 12,
      updatedAt: now.toISOString(),
      state: {
        power: true,
        brightness: 82,
        colorTemp: 4000,
        powerWatts: 18.4,
      },
      capabilities: [
        { key: 'power', label: '电源开关', type: 'boolean', writable: true },
        { key: 'brightness', label: '亮度', type: 'range', min: 1, max: 100, step: 1, unit: '%', writable: true },
        { key: 'colorTemp', label: '色温', type: 'range', min: 2700, max: 6500, step: 100, unit: 'K', writable: true },
        { key: 'powerWatts', label: '实时功率', type: 'readonly', unit: 'W', writable: false },
      ],
      manualOverrides: [
        {
          capabilityKey: 'brightness',
          active: true,
          expiresAt: overrideExpires,
          reason: '手动调节，暂停自动光照调节',
        },
      ],
    },
    {
      deviceId: 'dev-ac-living',
      name: '客厅空调',
      deviceType: '恒温空调',
      roomId: 'room-living',
      online: true,
      stateVersion: 15,
      updatedAt: now.toISOString(),
      state: {
        power: true,
        targetTemp: 26,
        mode: 'cool',
        fanSpeed: 'auto',
        ambientTemp: 26.4,
      },
      capabilities: [
        { key: 'power', label: '电源开关', type: 'boolean', writable: true },
        { key: 'targetTemp', label: '目标温度', type: 'range', min: 16, max: 30, step: 0.5, unit: '°C', writable: true },
        {
          key: 'mode',
          label: '运行模式',
          type: 'enum',
          writable: true,
          options: [
            { value: 'cool', label: '制冷' },
            { value: 'heat', label: '制热' },
            { value: 'dry', label: '除湿' },
            { value: 'fan', label: '送风' },
          ],
        },
        {
          key: 'fanSpeed',
          label: '风速',
          type: 'enum',
          writable: true,
          options: [
            { value: 'auto', label: '自动' },
            { value: 'low', label: '静音' },
            { value: 'mid', label: '标准' },
            { value: 'high', label: '强劲' },
          ],
        },
        { key: 'ambientTemp', label: '当前室温', type: 'readonly', unit: '°C', writable: false },
      ],
      manualOverrides: [],
    },
    {
      deviceId: 'dev-curtain-living',
      name: '客厅纱帘',
      deviceType: '电动窗帘',
      roomId: 'room-living',
      online: true,
      stateVersion: 7,
      updatedAt: now.toISOString(),
      state: { openness: 65 },
      capabilities: [
        { key: 'openness', label: '开合幅度', type: 'range', min: 0, max: 100, step: 5, unit: '%', writable: true },
      ],
      manualOverrides: [],
    },
    {
      deviceId: 'dev-light-bedroom',
      name: '主卧吸顶灯',
      deviceType: '智能调光',
      roomId: 'room-bedroom',
      online: true,
      stateVersion: 9,
      updatedAt: now.toISOString(),
      state: { power: false, brightness: 45, colorTemp: 3000 },
      capabilities: [
        { key: 'power', label: '电源开关', type: 'boolean', writable: true },
        { key: 'brightness', label: '亮度', type: 'range', min: 1, max: 100, step: 1, unit: '%', writable: true },
        { key: 'colorTemp', label: '色温', type: 'range', min: 2700, max: 6500, step: 100, unit: 'K', writable: true },
      ],
      manualOverrides: [],
    },
    {
      deviceId: 'dev-light-study',
      name: '书房阅读灯',
      deviceType: '护眼照明',
      roomId: 'room-study',
      online: true,
      stateVersion: 6,
      updatedAt: now.toISOString(),
      state: { power: false, brightness: 70, colorTemp: 4500 },
      capabilities: [
        { key: 'power', label: '电源开关', type: 'boolean', writable: true },
        { key: 'brightness', label: '亮度', type: 'range', min: 1, max: 100, step: 1, unit: '%', writable: true },
        { key: 'colorTemp', label: '色温', type: 'range', min: 2700, max: 6500, step: 100, unit: 'K', writable: true },
      ],
      manualOverrides: [],
    },
    {
      deviceId: 'dev-lock-front',
      name: '入户门锁',
      deviceType: '安防门锁',
      roomId: 'room-living',
      online: true,
      stateVersion: 4,
      updatedAt: now.toISOString(),
      state: { locked: true, battery: 88 },
      capabilities: [
        { key: 'locked', label: '门锁上锁', type: 'boolean', writable: true },
        { key: 'battery', label: '电池电量', type: 'readonly', unit: '%', writable: false },
      ],
      manualOverrides: [],
    },
  ];
}

const MOCK_USERS: Record<string, { password: string; user: AuthUser }> = {
  admin: {
    password: 'admin123',
    user: { username: 'admin', displayName: '林管理员', role: 'admin', allowedRooms: ['room-living', 'room-bedroom', 'room-study'] },
  },
  member: {
    password: 'member123',
    user: { username: 'member', displayName: '林成员', role: 'member', allowedRooms: ['room-living', 'room-bedroom', 'room-study'] },
  },
  guest: {
    password: 'guest123',
    user: { username: 'guest', displayName: '访客', role: 'guest', allowedRooms: ['room-living'] },
  },
};

function mockError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

const mockMemoryStorage = new Map<string, string>();

function readStorage<T>(key: string, fallback: () => T): T {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(key) : mockMemoryStorage.get(key) ?? null;
    if (raw) return JSON.parse(raw) as T;
  } catch {
    // fallback to seed
  }
  return fallback();
}

function writeStorage(key: string, value: unknown): void {
  const serialized = JSON.stringify(value);
  if (typeof window === 'undefined') {
    mockMemoryStorage.set(key, serialized);
    return;
  }
  try {
    window.localStorage.setItem(key, serialized);
  } catch {
    mockMemoryStorage.set(key, serialized);
  }
}

function initialDeviceTypes(): DeviceTypeDTO[] {
  const caps = (items: CapabilitySpec[]) => items;
  return [
    DeviceTypeDTOSchema.parse({
      code: 'smart_light', name: '智能调光灯具', category: 'light', icon: 'light', modelKey: 'palm_lamp',
      defaultDimensions: [0.64, 0.22, 0.64],
      capabilities: caps([
        { key: 'power', label: '电源开关', type: 'boolean', writable: true },
        { key: 'brightness', label: '亮度', type: 'range', min: 1, max: 100, step: 1, unit: '%', writable: true },
        { key: 'colorTemp', label: '色温', type: 'range', min: 2700, max: 6500, step: 100, unit: 'K', writable: true },
      ]),
      defaultState: { power: false, brightness: 75, colorTemp: 4000 },
    }),
    DeviceTypeDTOSchema.parse({
      code: 'electric_curtain', name: '电动窗帘', category: 'curtain', icon: 'curtain', modelKey: 'linen_curtain',
      defaultDimensions: [2.6, 2.3, 0.14],
      capabilities: caps([{ key: 'openness', label: '开合幅度', type: 'range', min: 0, max: 100, step: 5, unit: '%', writable: true }]),
      defaultState: { openness: 50 },
    }),
    DeviceTypeDTOSchema.parse({
      code: 'air_conditioner', name: '恒温空调', category: 'ac', icon: 'ac', modelKey: 'wall_ac',
      defaultDimensions: [1.0, 0.3, 0.24],
      capabilities: caps([
        { key: 'power', label: '电源开关', type: 'boolean', writable: true },
        { key: 'targetTemp', label: '目标温度', type: 'range', min: 16, max: 30, step: 0.5, unit: '°C', writable: true },
        {
          key: 'mode', label: '运行模式', type: 'enum', writable: true,
          options: [{ value: 'cool', label: '制冷' }, { value: 'heat', label: '制热' }, { value: 'dry', label: '除湿' }, { value: 'fan', label: '送风' }],
        },
      ]),
      defaultState: { power: false, targetTemp: 26, mode: 'cool' },
    }),
    DeviceTypeDTOSchema.parse({
      code: 'environment_sensor', name: '环境传感器', category: 'sensor', icon: 'sensor', modelKey: 'sensor',
      defaultDimensions: [0.12, 0.12, 0.12],
      capabilities: caps([{ key: 'status', label: '传感器状态', type: 'readonly', writable: false }]),
      defaultState: { status: '在线' },
    }),
    DeviceTypeDTOSchema.parse({
      code: 'smart_lock', name: '智能门锁', category: 'lock', icon: 'lock', modelKey: 'door_lock',
      defaultDimensions: [0.18, 0.38, 0.12],
      capabilities: caps([
        { key: 'locked', label: '门锁上锁', type: 'boolean', writable: true },
        { key: 'battery', label: '电池电量', type: 'readonly', unit: '%', writable: false },
      ]),
      defaultState: { locked: true, battery: 96 },
    }),
    DeviceTypeDTOSchema.parse({
      code: 'sofa', name: '原木沙发', category: 'sofa', icon: 'sofa', modelKey: 'oak_sofa',
      defaultDimensions: [2.2, 0.8, 0.9],
      capabilities: caps([{ key: 'status', label: '陈设状态', type: 'readonly', writable: false }]),
    }),
    DeviceTypeDTOSchema.parse({
      code: 'table', name: '桌几书台', category: 'table', icon: 'table', modelKey: 'oak_table',
      defaultDimensions: [1.2, 0.5, 0.7],
      capabilities: caps([{ key: 'status', label: '陈设状态', type: 'readonly', writable: false }]),
    }),
    DeviceTypeDTOSchema.parse({
      code: 'bed', name: '卧室床具', category: 'bed', icon: 'bed', modelKey: 'linen_bed',
      defaultDimensions: [2.0, 0.58, 2.1],
      capabilities: caps([{ key: 'status', label: '陈设状态', type: 'readonly', writable: false }]),
    }),
    DeviceTypeDTOSchema.parse({
      code: 'cabinet', name: '储物柜体', category: 'cabinet', icon: 'cabinet', modelKey: 'cabinet',
      defaultDimensions: [1.0, 1.8, 0.5],
      capabilities: caps([{ key: 'status', label: '陈设状态', type: 'readonly', writable: false }]),
    }),
    DeviceTypeDTOSchema.parse({
      code: 'appliance', name: '生活家电', category: 'appliance', icon: 'appliance', modelKey: 'appliance',
      defaultDimensions: [0.8, 0.8, 0.8],
      capabilities: caps([
        { key: 'power', label: '电源开关', type: 'boolean', writable: true },
        { key: 'status', label: '运行状态', type: 'readonly', writable: false },
      ]),
      defaultState: { power: false, status: '待机' },
    }),
    DeviceTypeDTOSchema.parse({
      code: 'generic_item', name: '通用物品', category: 'other', icon: 'box', modelKey: 'generic_box',
      defaultDimensions: [1.0, 0.6, 0.8],
      capabilities: caps([{ key: 'status', label: '陈设状态', type: 'readonly', writable: false }]),
    }),
  ];
}

function loadDeviceTypes(): DeviceTypeDTO[] {
  const stored = readStorage<unknown>(MOCK_SERVER_TYPES_KEY, () => initialDeviceTypes());
  const list = Array.isArray(stored) ? stored : initialDeviceTypes();
  return list.map((item) => DeviceTypeDTOSchema.parse(item));
}

function saveDeviceTypes(types: DeviceTypeDTO[]): void {
  writeStorage(MOCK_SERVER_TYPES_KEY, types);
}

function loadServerFloorplan(): FloorplanDTO {
  return sanitizeFloorplanPayload(readStorage<unknown>(MOCK_SERVER_FLOORPLAN_KEY, () => structuredClone(INITIAL_MOCK_FLOORPLAN)));
}

function saveServerFloorplan(plan: FloorplanDTO, bumpVersion = true): FloorplanDTO {
  const clean = sanitizeFloorplanPayload({
    ...plan,
    floorplanVersion: bumpVersion ? (plan.floorplanVersion ?? 0) + 1 : plan.floorplanVersion,
    updatedAt: new Date().toISOString(),
  });
  writeStorage(MOCK_SERVER_FLOORPLAN_KEY, clean);
  return clean;
}

function loadMockDevices(): DeviceDTO[] {
  const stored = readStorage<unknown>(MOCK_SERVER_DEVICES_KEY, () => null);
  if (Array.isArray(stored)) {
    try {
      return stored.map((item) => DeviceDTOSchema.parse(item));
    } catch {
      // fall through to seed
    }
  }
  return createInitialDevices();
}

let mockDevices: DeviceDTO[] = loadMockDevices();
let mockGlobalVersion = mockDevices.reduce((max, device) => Math.max(max, device.stateVersion), 15);

function persistDevices(): void {
  writeStorage(MOCK_SERVER_DEVICES_KEY, mockDevices);
}
let forceNextCommandTimeout504 = false;
const mockCommandReceipts = new Map<string, { payloadKey: string; response: DeviceCommandResponse }>();

function defaultEnvironmentReadings(): EnvironmentReading[] {
  return [
    { roomId: 'room-living', temperature: 25.8, humidity: 58, illuminance: 180, occupancy: true, sensorOnline: true, updatedAt: new Date().toISOString() },
    { roomId: 'room-bedroom', temperature: 24.5, humidity: 52, illuminance: 90, occupancy: false, sensorOnline: true, updatedAt: new Date().toISOString() },
    { roomId: 'room-study', temperature: 25.2, humidity: 48, illuminance: 260, occupancy: true, sensorOnline: true, updatedAt: new Date().toISOString() },
  ];
}

let mockEnvReadings: EnvironmentReading[] = readStorage(MOCK_SERVER_ENV_KEY, defaultEnvironmentReadings).map(normalizeEnvironmentReading);

function defaultEnvironmentSimulation(): EnvironmentSimulation {
  return {
    enabled: true,
    intervalSeconds: 15,
    status: 'running',
    lastPolicyExplanation: '模拟器按 15 秒间隔平滑更新环境并评估策略',
  };
}

let mockSimulation: EnvironmentSimulation = normalizeEnvironmentSimulation(
  readStorage<unknown>(MOCK_SERVER_SIMULATION_KEY, defaultEnvironmentSimulation)
);

function defaultConfigs(): StrategyConfig {
  return {
    summerTargetTemp: 26,
    winterTargetTemp: 20,
    transitionTargetTemp: 24,
    hysteresis: 1,
    minCompressorOnMinutes: 5,
    minCompressorOffMinutes: 3,
    humidityHigh: 70,
    illuminanceLow: 150,
    unoccupiedOffMinutes: 15,
    manualOverrideMinutes: 30,
    awaySuppressLighting: true,
  };
}

let mockConfigs: StrategyConfig = { ...defaultConfigs(), ...readStorage<StrategyConfig>(MOCK_SERVER_CONFIG_KEY, defaultConfigs) };

function buildAction(deviceId: string, capabilityKey: string, value: CapabilityValue, delayMs = 0): SceneAction {
  return { deviceId, capabilityKey, value, patch: { [capabilityKey]: value }, delayMs };
}

function defaultScenes(): SceneDTO[] {
  return [
    {
      sceneId: 'home', name: '回家', description: '开启客厅照明、舒适温控并打开纱帘',
      actions: [
        buildAction('dev-light-living', 'power', true, 0),
        buildAction('dev-ac-living', 'power', true, 300),
        buildAction('dev-ac-living', 'targetTemp', 26, 420),
        buildAction('dev-curtain-living', 'openness', 65, 600),
      ],
    },
    {
      sceneId: 'away', name: '离家', description: '关闭全屋照明空调并上锁',
      actions: [
        buildAction('dev-light-living', 'power', false, 0),
        buildAction('dev-light-bedroom', 'power', false, 120),
        buildAction('dev-light-study', 'power', false, 240),
        buildAction('dev-ac-living', 'power', false, 360),
        buildAction('dev-curtain-living', 'openness', 0, 480),
        buildAction('dev-lock-front', 'locked', true, 600),
      ],
    },
    {
      sceneId: 'sleep', name: '睡眠', description: '关闭公共区域照明并保持安防',
      actions: [
        buildAction('dev-light-living', 'power', false, 0),
        buildAction('dev-light-study', 'power', false, 100),
        buildAction('dev-light-bedroom', 'power', true, 200),
        buildAction('dev-light-bedroom', 'brightness', 18, 260),
        buildAction('dev-curtain-living', 'openness', 0, 360),
        buildAction('dev-lock-front', 'locked', true, 480),
      ],
    },
  ];
}

let mockScenes: SceneDTO[] = defaultScenes();
try {
  mockScenes = readStorage<unknown[]>(MOCK_SERVER_SCENES_KEY, defaultScenes).map(normalizeScene);
} catch {
  mockScenes = defaultScenes();
}

const mockExecutions = new Map<string, SceneExecution>();

function defaultAutomations(): AutomationRule[] {
  return [
    {
      id: 'auto-away-unoccupied',
      name: '无人超时关灯',
      description: '房间无人超过 15 分钟后关闭照明',
      enabled: true,
      trigger: 'occupancy_timeout',
      actions: [buildAction('dev-light-living', 'power', false, 0)],
    },
    {
      id: 'auto-humidity-dehumidify',
      name: '高湿优先除湿',
      description: '室内湿度超过阈值时优先进入除湿模式',
      enabled: true,
      trigger: 'humidity_high',
      actions: [buildAction('dev-ac-living', 'mode', 'dry', 0)],
    },
  ];
}

let mockAutomations: AutomationRule[] = readStorage<AutomationRule[]>(MOCK_SERVER_AUTOMATIONS_KEY, defaultAutomations);

let mockSuggestions: HabitSuggestionCard[] = [
  {
    id: 'sug-evening-light',
    title: '晚间柔和照明建议',
    description: '你常在 21:00 后将客厅主灯调暗至 35% 暖光，需要设为每日自动场景吗？',
    rationale: '最近 10 个有效观察日中有 7 天在 21:00 ±30 分钟内将亮度调至约 35%',
    confidence: 0.86,
    coverage: 0.7,
    hitDays: 7,
    observationDays: 10,
    status: 'pending',
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
  },
  {
    id: 'sug-morning-curtain',
    title: '清晨自然唤醒建议',
    description: '工作日 07:15 你通常会打开客厅纱帘至 80%，是否交由管家自动执行？',
    rationale: '最近 12 个有效观察日中有 9 天在 07:15 ±30 分钟内打开纱帘至约 80%',
    confidence: 0.79,
    coverage: 0.75,
    hitDays: 9,
    observationDays: 12,
    status: 'pending',
    createdAt: new Date(Date.now() - 7200_000).toISOString(),
  },
];

const mockNlSessions = new Map<string, { lastDeviceId?: string; lastDomain?: string }>();

const mockActivityLog: ActivityItem[] = [];

function recordMockActivity(item: ActivityItem): void {
  mockActivityLog.unshift(item);
  if (mockActivityLog.length > 200) mockActivityLog.length = 200;
}

function mockDeviceIsActive(device: DeviceDTO): boolean {
  if (typeof device.state.power === 'boolean') return device.state.power;
  if (typeof device.state.openness === 'number') return device.state.openness > 0;
  return device.manualOverrides.some((override) => override.active);
}

function mockDeviceStateSummary(device: DeviceDTO): string {
  if (typeof device.state.power === 'boolean' && !device.state.power) return '已关闭';
  if (typeof device.state.targetTemp === 'number') return `目标温度 ${device.state.targetTemp}°C`;
  if (typeof device.state.brightness === 'number') {
    return `亮度 ${device.state.brightness}%`;
  }
  if (typeof device.state.openness === 'number') return `开合 ${device.state.openness}%`;
  if (typeof device.state.locked === 'boolean') return device.state.locked ? '已上锁' : '已解锁';
  if (typeof device.state.targetHumidity === 'number') return `目标湿度 ${device.state.targetHumidity}%`;
  return device.online ? '在线' : '离线';
}

function mockAverage(values: number[]): number | undefined {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return undefined;
  return Math.round((finite.reduce((sum, value) => sum + value, 0) / finite.length) * 10) / 10;
}

function mockRoomName(roomId: string): string {
  const floorplan = loadServerFloorplan();
  return floorplan.rooms.find((room) => room.id === roomId)?.name ?? roomId;
}

function buildMockDashboardSummary(): DashboardSummary {
  const floorplan = loadServerFloorplan();
  const onlineReadings = mockEnvReadings.filter((reading) => reading.sensorOnline);
  const ambientTemps = mockDevices
    .map((device) => device.state.ambientTemp)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const offlineDevices = mockDevices.filter((device) => !device.online).length;
  const offlineSensors = mockEnvReadings.filter((reading) => !reading.sensorOnline).length;
  const humidityHigh = Number(mockConfigs.humidityHigh ?? 70);
  const illuminanceLow = Number(mockConfigs.illuminanceLow ?? 150);
  const rooms = floorplan.rooms.map((room) => {
    const reading = mockEnvReadings.find((item) => item.roomId === room.id);
    const roomDevices = mockDevices.filter((device) => device.roomId === room.id);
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
      activeDeviceCount: roomDevices.filter(mockDeviceIsActive).length,
      alarmCount: alarms.length,
      alarms,
      updatedAt: reading?.updatedAt,
    };
  });
  return {
    generatedAt: new Date().toISOString(),
    averageTemperature: mockAverage(onlineReadings.map((reading) => reading.temperature)) ?? mockAverage(ambientTemps),
    averageHumidity: mockAverage(onlineReadings.map((reading) => reading.humidity)),
    totalDevices: mockDevices.length,
    onlineDevices: mockDevices.filter((device) => device.online).length,
    activeDevices: mockDevices.filter(mockDeviceIsActive).length,
    offlineDevices,
    offlineAlerts: offlineDevices + offlineSensors,
    rooms,
    source: 'mock-derived',
  };
}

function buildMockActivityTimeline(limit: number): ActivityItem[] {
  const items: ActivityItem[] = [...mockActivityLog];
  const loggedDeviceKeys = new Set(
    items.filter((item) => item.deviceId).map((item) => `${item.deviceId}|${item.timestamp}`)
  );
  const loggedEnvKeys = new Set(
    items.filter((item) => item.roomId).map((item) => `${item.roomId}|${item.timestamp}`)
  );
  for (const device of mockDevices) {
    if (!device.updatedAt) continue;
    if (loggedDeviceKeys.has(`${device.deviceId}|${device.updatedAt}`)) continue;
    items.push({
      id: `device-${device.deviceId}-${device.updatedAt}`,
      type: 'device',
      title: `${device.name} 状态已同步`,
      description: `${device.deviceType} · ${mockDeviceStateSummary(device)}`,
      timestamp: device.updatedAt,
      roomId: device.roomId,
      deviceId: device.deviceId,
      status: device.online ? 'online' : 'offline',
    });
  }
  for (const reading of mockEnvReadings) {
    if (!reading.updatedAt) continue;
    if (loggedEnvKeys.has(`${reading.roomId}|${reading.updatedAt}`)) continue;
    items.push({
      id: `env-${reading.roomId}-${reading.updatedAt}`,
      type: 'environment',
      title: `${mockRoomName(reading.roomId)}环境读数更新`,
      description: `温度 ${reading.temperature}°C · 湿度 ${reading.humidity}% · 光照 ${reading.illuminance}lx`,
      timestamp: reading.updatedAt,
      roomId: reading.roomId,
      status: reading.sensorOnline ? 'online' : 'offline',
    });
  }
  return items
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, limit);
}

type WsSubscriber = (msg: WsInboundMessage) => void;
const wsSubscribers = new Set<WsSubscriber>();

export function subscribeMockWs(cb: WsSubscriber): () => void {
  wsSubscribers.add(cb);
  return () => wsSubscribers.delete(cb);
}

export function setMockForceTimeout504(enabled: boolean): void {
  forceNextCommandTimeout504 = enabled;
}

function broadcastWs(msg: WsInboundMessage): void {
  wsSubscribers.forEach((cb) => cb(msg));
}

function broadcastDelta(msg: WsStateDeltaMessage): void {
  broadcastWs(msg);
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function decodeToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const match = /^mock-token-([a-z]+)-/.exec(token);
  return match ? match[1] : null;
}

function patchForAction(action: SceneAction): Record<string, CapabilityValue> {
  if (action.patch && Object.keys(action.patch).length > 0) return action.patch;
  if (action.capabilityKey) return { [action.capabilityKey]: action.value ?? true };
  return {};
}

function thermalDecisionForScene(env?: { season: string; indoorTemp?: number; outdoorTemp: number; humidity: number }): { patch: Record<string, CapabilityValue>; reason: string } {
  if (!env) {
    return {
      patch: { power: true, targetTemp: 26, mode: 'cool' },
      reason: '按回家默认策略开启空调，目标温度 26.0℃',
    };
  }
  const ac = mockDevices.find((d) => d.deviceId === 'dev-ac-living');
  const indoor = env.indoorTemp ?? Number(ac?.state.ambientTemp ?? 26);
  const season = env.season === 'winter' ? 'winter' : env.season === 'transition' ? 'transition' : 'summer';
  if (season === 'transition' && env.outdoorTemp >= 18 && env.outdoorTemp <= 26 && indoor >= 18 && indoor <= 27 && env.humidity <= 75) {
    return {
      patch: { power: false, mode: 'fan' },
      reason: `当前室温 ${indoor.toFixed(1)}℃、湿度 ${env.humidity}%，春秋舒适窗内建议自然通风并关闭压缩机`,
    };
  }
  if (season === 'winter') {
    const target = env.outdoorTemp < 0 ? 20.5 : 20;
    return {
      patch: { power: true, targetTemp: target, mode: 'heat' },
      reason: `室外 ${env.outdoorTemp}℃、室内 ${indoor.toFixed(1)}℃，冬季策略执行制热并将目标温度设为 ${target}℃`,
    };
  }
  const humidityHigh = Number(mockConfigs.humidityHigh ?? 70);
  if (env.humidity >= humidityHigh) {
    const target = env.humidity >= 70 ? 25.5 : 26;
    return {
      patch: { power: true, targetTemp: target, mode: 'dry' },
      reason: `室内湿度 ${env.humidity}% 超过 ${humidityHigh}% 阈值，优先除湿并设定 ${target}℃`,
    };
  }
  const target = env.humidity <= 45 ? 26.5 : 26;
  return {
    patch: { power: true, targetTemp: target, mode: 'cool' },
    reason: `室内 ${indoor.toFixed(1)}℃、湿度 ${env.humidity}%，夏季策略执行制冷并设定 ${target}℃`,
  };
}

function broadcastSceneProgress(execution: SceneExecution): void {
  const message: WsSceneProgressMessage = {
    type: 'scene_progress',
    executionId: execution.executionId,
    sceneId: execution.sceneId,
    status: execution.status,
    progress: execution.progress,
    currentActionIndex: execution.currentActionIndex,
    totalActions: execution.totalActions,
    currentAction: execution.currentAction,
    explanation: execution.explanation,
    reason: execution.reason,
    failures: execution.failures,
    updatedAt: new Date().toISOString(),
  };
  broadcastWs(message);
}

function getScene(sceneId: string): SceneDTO | undefined {
  return mockScenes.find((scene) => scene.sceneId === sceneId);
}

function persistScenes(): void {
  writeStorage(MOCK_SERVER_SCENES_KEY, mockScenes);
}

function persistAutomations(): void {
  writeStorage(MOCK_SERVER_AUTOMATIONS_KEY, mockAutomations);
}

function applyActionPatch(action: SceneAction): void {
  const device = mockDevices.find((d) => d.deviceId === action.deviceId);
  if (!device) return;
  const patch = patchForAction(action);
  if (Object.keys(patch).length === 0) return;
  mockGlobalVersion += 1;
  const updatedAt = new Date().toISOString();
  device.state = { ...device.state, ...patch };
  device.stateVersion = mockGlobalVersion;
  device.updatedAt = updatedAt;
  persistDevices();
  broadcastDelta({
    type: 'device_state_delta',
    deviceId: device.deviceId,
    stateVersion: device.stateVersion,
    updatedAt,
    patch,
    manualOverrides: structuredClone(device.manualOverrides),
  });
}

function upsertManualOverride(device: DeviceDTO, capabilityKey: string, reason: string): void {
  const minutes = Math.max(1, Number(mockConfigs.manualOverrideMinutes ?? 30));
  const expiresAt = new Date(Date.now() + minutes * 60_000).toISOString();
  const existing = device.manualOverrides.find((item) => item.capabilityKey === capabilityKey);
  if (existing) {
    existing.active = true;
    existing.expiresAt = expiresAt;
    existing.reason = reason;
  } else {
    device.manualOverrides.push({ capabilityKey, active: true, expiresAt, reason });
  }
}

function validateCommandValue(device: DeviceDTO, capabilityKey: string, value: CapabilityValue): void {
  const spec = device.capabilities.find((cap) => cap.key === capabilityKey);
  if (!spec) throw mockError(`设备不支持能力「${capabilityKey}」`, 400);
  if (!spec.writable) throw mockError(`「${spec.label}」为只读能力，不能直接控制`, 400);
  if (spec.type === 'boolean' && typeof value !== 'boolean') throw mockError(`${spec.label}必须为布尔值`, 400);
  if (spec.type === 'range') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw mockError(`${spec.label}必须为有效数值`, 400);
    if (value < spec.min || value > spec.max) throw mockError(`${spec.label}范围必须为 ${spec.min} - ${spec.max}${spec.unit ?? ''}`, 400);
  }
  if (spec.type === 'enum' && (typeof value !== 'string' || !spec.options.some((opt) => opt.value === value))) {
    throw mockError(`${spec.label}不支持该选项`, 400);
  }
}

export const mockBackendTransport = {
  async login(username: string, password: string): Promise<{ token: string; user: AuthUser }> {
    await delay(80);
    const account = MOCK_USERS[username.trim()];
    if (!account || account.password !== password) throw mockError('用户名或密码错误', 401);
    const token = `mock-token-${account.user.username}-${Date.now()}`;
    return { token, user: structuredClone(account.user) };
  },

  async getMe(token: string | null): Promise<AuthUser> {
    await delay(40);
    const username = decodeToken(token);
    const account = username ? MOCK_USERS[username] : undefined;
    if (!account) throw mockError('未登录或登录已过期', 401);
    return structuredClone(account.user);
  },

  async getFloorplan(): Promise<FloorplanDTO> {
    await delay(60);
    return loadServerFloorplan();
  },

  async getDashboardSummary(): Promise<DashboardSummary> {
    await delay(40);
    return structuredClone(buildMockDashboardSummary());
  },

  async listActivity(limit = 12): Promise<ActivityItem[]> {
    await delay(35);
    return structuredClone(buildMockActivityTimeline(Math.max(1, Math.min(100, Math.floor(limit)))));
  },

  async putFloorplan(plan: FloorplanDTO): Promise<FloorplanDTO> {
    await delay(80);
    return saveServerFloorplan(plan);
  },

  async listFurniture(): Promise<FurnitureItem[]> {
    await delay(50);
    return structuredClone(loadServerFloorplan().furniture);
  },

  async createFurniture(item: FurnitureItem): Promise<FurnitureItem> {
    await delay(60);
    const valid = FurnitureItemSchema.parse(item);
    const plan = loadServerFloorplan();
    if (plan.furniture.some((entry) => entry.id === valid.id)) throw mockError('家具 ID 已存在', 409);
    plan.furniture.push(valid);
    saveServerFloorplan(plan);
    return structuredClone(valid);
  },

  async updateFurniture(id: string, patch: Partial<FurnitureItem>): Promise<FurnitureItem> {
    await delay(60);
    const plan = loadServerFloorplan();
    const idx = plan.furniture.findIndex((item) => item.id === id);
    if (idx < 0) throw mockError('未找到该家具', 404);
    const updated = FurnitureItemSchema.parse({ ...plan.furniture[idx], ...patch, id });
    plan.furniture[idx] = updated;
    saveServerFloorplan(plan);
    return structuredClone(updated);
  },

  async deleteFurniture(id: string): Promise<void> {
    await delay(50);
    const plan = loadServerFloorplan();
    const next = plan.furniture.filter((item) => item.id !== id);
    if (next.length === plan.furniture.length) throw mockError('未找到该家具', 404);
    plan.furniture = next;
    saveServerFloorplan(plan);
  },

  async importFurniture(content: string, format: 'json' | 'csv'): Promise<FloorplanDTO> {
    await delay(90);
    let incoming: FurnitureItem[];
    if (format === 'csv') {
      incoming = parseFurnitureCsv(content);
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw mockError('JSON 文件格式无效', 400);
      }
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).furniture)
          ? ((parsed as Record<string, unknown>).furniture as unknown[])
          : null;
      if (!list) throw mockError('JSON 需要是家具数组或户型对象', 400);
      try {
        incoming = list.map((item) => FurnitureItemSchema.parse(item));
      } catch (err) {
        throw mockError(`导入数据校验失败：${err instanceof Error ? err.message : '格式错误'}`, 400);
      }
    }
    const plan = loadServerFloorplan();
    const map = new Map(plan.furniture.map((item) => [item.id, item]));
    incoming.forEach((item) => map.set(item.id, item));
    plan.furniture = Array.from(map.values());
    return saveServerFloorplan(plan);
  },

  async exportFurniture(format: 'json' | 'csv'): Promise<string> {
    await delay(50);
    const furniture = loadServerFloorplan().furniture;
    return format === 'csv' ? furnitureToCsv(furniture) : JSON.stringify(furniture, null, 2);
  },

  async listFurnitureTypes(): Promise<DeviceTypeDTO[]> {
    await delay(50);
    return structuredClone(loadDeviceTypes());
  },

  async createFurnitureType(dto: DeviceTypeDTO): Promise<DeviceTypeDTO> {
    await delay(70);
    const valid = DeviceTypeDTOSchema.parse(dto);
    const types = loadDeviceTypes();
    if (types.some((item) => item.code === valid.code)) throw mockError('设备类型编码已存在', 409);
    types.push(valid);
    saveDeviceTypes(types);
    return structuredClone(valid);
  },

  async updateFurnitureType(code: string, dto: DeviceTypeDTO): Promise<DeviceTypeDTO> {
    await delay(70);
    const valid = DeviceTypeDTOSchema.parse({ ...dto, code });
    const types = loadDeviceTypes();
    const idx = types.findIndex((item) => item.code === code);
    if (idx < 0) throw mockError('未找到该设备类型', 404);
    types[idx] = valid;
    saveDeviceTypes(types);
    return structuredClone(valid);
  },

  async deleteFurnitureType(code: string): Promise<void> {
    await delay(50);
    const types = loadDeviceTypes();
    const next = types.filter((item) => item.code !== code);
    if (next.length === types.length) throw mockError('未找到该设备类型', 404);
    saveDeviceTypes(next);
  },

  async getDeviceSnapshot(): Promise<DeviceSnapshotResponse> {
    await delay(70);
    return {
      snapshotVersion: mockGlobalVersion,
      generatedAt: new Date().toISOString(),
      devices: structuredClone(mockDevices),
    };
  },

  async upsertDevice(device: DeviceDTO): Promise<DeviceDTO> {
    await delay(60);
    const idx = mockDevices.findIndex((d) => d.deviceId === device.deviceId);
    const next = { ...device, updatedAt: new Date().toISOString() };
    if (idx >= 0) mockDevices[idx] = next;
    else mockDevices.push(next);
    persistDevices();
    return structuredClone(next);
  },

  async deleteDevice(deviceId: string): Promise<void> {
    await delay(50);
    mockDevices = mockDevices.filter((d) => d.deviceId !== deviceId);
    persistDevices();
  },

  async sendDeviceCommand(req: DeviceCommandRequest): Promise<DeviceCommandResponse> {
    await delay(140);

    const payloadKey = `${req.deviceId}|${req.capabilityKey}|${JSON.stringify(req.value)}`;
    const existingReceipt = mockCommandReceipts.get(req.requestId);
    if (existingReceipt) {
      if (existingReceipt.payloadKey !== payloadKey) throw mockError('requestId 已被不同指令占用', 409);
      return structuredClone(existingReceipt.response);
    }

    if (forceNextCommandTimeout504) {
      forceNextCommandTimeout504 = false;
      throw mockError('设备响应超时 (504)，请点击重试', 504);
    }

    const device = mockDevices.find((d) => d.deviceId === req.deviceId);
    if (!device) return { requestId: req.requestId, deviceId: req.deviceId, accepted: false, error: '未找到设备' };
    try {
      validateCommandValue(device, req.capabilityKey, req.value);
    } catch (err) {
      return {
        requestId: req.requestId,
        deviceId: req.deviceId,
        accepted: false,
        error: err instanceof Error ? err.message : '指令校验失败',
      };
    }

    mockGlobalVersion += 1;
    const updatedAt = new Date().toISOString();
    device.state = { ...device.state, [req.capabilityKey]: req.value };
    device.stateVersion = mockGlobalVersion;
    device.updatedAt = updatedAt;
    upsertManualOverride(device, req.capabilityKey, '手动控制，期间自动策略让位');

    const response: DeviceCommandResponse = {
      requestId: req.requestId,
      deviceId: device.deviceId,
      accepted: true,
      stateVersion: device.stateVersion,
      state: structuredClone(device.state),
      updatedAt,
      manualOverrides: structuredClone(device.manualOverrides),
    };
    const capability = device.capabilities.find((item) => item.key === req.capabilityKey);
    const capabilityUnit = capability && 'unit' in capability ? capability.unit ?? '' : '';
    const valueLabel = typeof req.value === 'boolean'
      ? req.value ? '开启' : '关闭'
      : `${req.value}${capabilityUnit}`;
    recordMockActivity({
      id: `command-${req.requestId}`,
      type: 'device',
      title: `${device.name} · ${capability?.label ?? req.capabilityKey}${valueLabel}`,
      description: '手动控制已同步到设备状态',
      timestamp: updatedAt,
      roomId: device.roomId,
      deviceId: device.deviceId,
      status: 'success',
    });
    mockCommandReceipts.set(req.requestId, { payloadKey, response });
    persistDevices();
    broadcastDelta({
      type: 'device_state_delta',
      deviceId: device.deviceId,
      stateVersion: device.stateVersion,
      updatedAt,
      online: device.online,
      patch: { [req.capabilityKey]: req.value },
      manualOverrides: structuredClone(device.manualOverrides),
    });
    return structuredClone(response);
  },

  async getDeviceHistory(deviceId: string): Promise<DeviceHistoryResponse> {
    await delay(60);
    const device = mockDevices.find((d) => d.deviceId === deviceId);
    const now = Date.now();
    const isAc = device?.capabilities.some((c) => c.key === 'targetTemp');
    const isCurtain = device?.capabilities.some((c) => c.key === 'openness');
    const isHumidifier = device?.capabilities.some((c) => c.key === 'targetHumidity');
    const metricKey = isAc ? 'ambientTemp' : isCurtain ? 'openness' : isHumidifier ? 'humidity' : 'brightness';
    const metricLabel = isAc ? '过去 24 小时温度趋势' : isCurtain ? '过去 24 小时开合趋势' : isHumidifier ? '过去 24 小时湿度趋势' : '过去 24 小时亮度趋势';
    const unit = isAc ? '°C' : '%';
    const curveProfile = [28, 26, 24, 25, 32, 46, 54, 48, 42, 50, 62, 74, 80, 78, 82, 85, 84, 86, 88, 84, 82, 80, 81, 82];
    const points = Array.from({ length: 24 }, (_, idx) => {
      const hourOffset = 23 - idx;
      const ts = new Date(now - hourOffset * 3600_000).toISOString();
      const base = curveProfile[idx] ?? 60;
      const value = isAc ? Math.round((23.5 + (base / 100) * 3.5) * 10) / 10 : base;
      return { timestamp: ts, value, metricKey, unit };
    });
    return { deviceId, metricKey, metricLabel, unit, points };
  },

  async listScenes(): Promise<SceneDTO[]> {
    await delay(50);
    return structuredClone(mockScenes);
  },

  async createScene(input: Omit<SceneDTO, 'sceneId'> & { sceneId?: string }): Promise<SceneDTO> {
    await delay(70);
    const sceneId = (input.sceneId ?? `scene-${Date.now().toString(36)}`).trim();
    if (!sceneId) throw mockError('场景 ID 不能为空', 400);
    if (getScene(sceneId)) throw mockError('场景 ID 已存在', 409);
    const created = normalizeScene({ ...input, sceneId });
    mockScenes.push(created);
    persistScenes();
    return structuredClone(created);
  },

  async updateScene(sceneId: string, patch: Partial<SceneDTO>): Promise<SceneDTO> {
    await delay(70);
    const idx = mockScenes.findIndex((scene) => scene.sceneId === sceneId);
    if (idx < 0) throw mockError('未找到该场景', 404);
    const updated = normalizeScene({ ...mockScenes[idx], ...patch, sceneId });
    mockScenes[idx] = updated;
    persistScenes();
    return structuredClone(updated);
  },

  async deleteScene(sceneId: string): Promise<void> {
    await delay(50);
    const next = mockScenes.filter((scene) => scene.sceneId !== sceneId);
    if (next.length === mockScenes.length) throw mockError('未找到该场景', 404);
    mockScenes = next;
    persistScenes();
  },

  async triggerScene(
    sceneId: string,
    env?: { season: string; indoorTemp?: number; outdoorTemp: number; humidity: number }
  ): Promise<SceneTriggerResponse> {
    await delay(70);
    const scene = getScene(sceneId);
    if (!scene) throw mockError('未找到该场景', 404);
    const executionId = `exec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const actions = [...scene.actions].sort((a, b) => a.delayMs - b.delayMs);
    const execution: SceneExecution = {
      executionId,
      sceneId,
      status: 'RUNNING',
      progress: 0,
      currentActionIndex: 0,
      totalActions: actions.length,
      startedAt: new Date().toISOString(),
    };
    mockExecutions.set(executionId, execution);
    broadcastSceneProgress(execution);

    const thermal = sceneId === 'home' ? thermalDecisionForScene(env) : null;
    if (thermal) {
      execution.reason = thermal.reason;
      execution.explanation = thermal.reason;
    }
    recordMockActivity({
      id: `scene-${executionId}-start`,
      type: 'scene',
      title: `场景「${scene.name}」开始执行`,
      description: thermal?.reason ?? scene.description,
      timestamp: execution.startedAt ?? new Date().toISOString(),
      sceneId,
      status: 'RUNNING',
    });

    const runActions = async () => {
      const failures: string[] = [];
      const startedMs = Date.now();
      for (let i = 0; i < actions.length; i += 1) {
        const action = actions[i];
        const wait = Math.max(0, Math.min(1200, startedMs + action.delayMs - Date.now()));
        if (wait > 0) await delay(wait);
        execution.currentActionIndex = i;
        const actionDevice = mockDevices.find((device) => device.deviceId === action.deviceId);
        execution.currentAction = `${actionDevice?.name ?? action.deviceId} · ${action.capabilityKey ?? Object.keys(action.patch ?? {}).join(',')}`;
        execution.progress = Math.round((i / Math.max(1, actions.length)) * 100);
        execution.status = 'RUNNING';
        broadcastSceneProgress(execution);
        try {
          if (action.deviceId === 'dev-ac-living' && thermal) {
            applyActionPatch({ ...action, patch: thermal.patch });
          } else {
            applyActionPatch(action);
          }
        } catch (err) {
          failures.push(`${action.deviceId}: ${err instanceof Error ? err.message : '执行失败'}`);
        }
      }
      execution.status = failures.length > 0 ? 'PARTIAL' : 'SUCCEEDED';
      execution.progress = 100;
      execution.currentActionIndex = actions.length;
      execution.currentAction = undefined;
      execution.failures = failures;
      execution.explanation = failures.length > 0 ? `部分动作执行失败：${failures.join('；')}` : '场景动作已全部执行完成';
      execution.finishedAt = new Date().toISOString();
      recordMockActivity({
        id: `scene-${executionId}-finish`,
        type: 'scene',
        title: `场景「${scene.name}」${failures.length > 0 ? '部分完成' : '执行完成'}`,
        description: execution.explanation,
        timestamp: execution.finishedAt,
        sceneId,
        status: execution.status,
      });
      broadcastSceneProgress(execution);
    };
    void runActions();

    return {
      ...execution,
      accepted: true,
      reason: thermal?.reason,
    };
  },

  async getSceneExecution(executionId: string): Promise<SceneExecution> {
    await delay(30);
    const execution = mockExecutions.get(executionId);
    if (!execution) throw mockError('未找到场景执行记录', 404);
    return structuredClone(execution);
  },

  async getLatestEnvironment(): Promise<EnvironmentReading[]> {
    await delay(50);
    return structuredClone(mockEnvReadings);
  },

  async updateEnvironment(roomId: string, input: EnvironmentReadingInput): Promise<EnvironmentReading> {
    await delay(60);
    const next = normalizeEnvironmentReading({
      ...input,
      roomId,
      updatedAt: new Date().toISOString(),
    });
    const idx = mockEnvReadings.findIndex((item) => item.roomId === roomId);
    if (idx >= 0) mockEnvReadings[idx] = next;
    else mockEnvReadings.push(next);
    writeStorage(MOCK_SERVER_ENV_KEY, mockEnvReadings);
    const message: WsEnvUpdatedMessage = {
      type: 'env_updated',
      roomId,
      reading: next,
      updatedAt: next.updatedAt,
    };
    recordMockActivity({
      id: `env-update-${roomId}-${next.updatedAt ?? Date.now()}`,
      type: 'environment',
      title: `${mockRoomName(roomId)}环境读数已更新`,
      description: `温度 ${next.temperature}°C · 湿度 ${next.humidity}% · 光照 ${next.illuminance}lx`,
      timestamp: next.updatedAt ?? new Date().toISOString(),
      roomId,
      status: next.sensorOnline ? 'online' : 'offline',
    });
    broadcastWs(message);
    return structuredClone(next);
  },

  async evaluateEnvironment(payload?: Record<string, unknown>): Promise<EnvironmentEvaluation> {
    await delay(70);
    const triggered: EnvironmentEvaluation['triggered'] = [];
    const explanations: string[] = [];
    for (const reading of mockEnvReadings) {
      const roomName = reading.roomId === 'room-living' ? '客厅' : reading.roomId === 'room-bedroom' ? '主卧' : '书房';
      if (!reading.sensorOnline) {
        const reason = `${roomName}传感器离线，已暂停自动光照与温控策略并触发告警`;
        triggered.push({ id: 'sensor_offline', roomId: reading.roomId, action: '告警', reason, status: 'alert' });
        explanations.push(reason);
        continue;
      }
      if (reading.humidity >= Number(mockConfigs.humidityHigh ?? 70)) {
        const reason = `${roomName}湿度 ${reading.humidity}% 超过阈值 ${mockConfigs.humidityHigh ?? 70}%，优先触发除湿`;
        triggered.push({ id: 'humidity_high', roomId: reading.roomId, action: '除湿', reason, status: 'triggered' });
        explanations.push(reason);
      }
      if (reading.occupancy && reading.illuminance < Number(mockConfigs.illuminanceLow ?? 150)) {
        const reason = `${roomName}有人且光照 ${reading.illuminance}lx 低于 ${mockConfigs.illuminanceLow ?? 150}lx，触发补光`;
        triggered.push({ id: 'low_light', roomId: reading.roomId, action: '补光', reason, status: 'triggered' });
        explanations.push(reason);
      }
      if (!reading.occupancy) {
        const reason = `${roomName}无人，超过 ${mockConfigs.unoccupiedOffMinutes ?? 15} 分钟后执行无人节能关灯`;
        triggered.push({ id: 'unoccupied', roomId: reading.roomId, action: '无人节能', reason, status: 'pending' });
        explanations.push(reason);
      }
    }
    if (typeof payload?.season === 'string') {
      const thermal = thermalDecisionForScene({
        season: payload.season,
        indoorTemp: typeof payload.indoorTemp === 'number' ? payload.indoorTemp : undefined,
        outdoorTemp: typeof payload.outdoorTemp === 'number' ? payload.outdoorTemp : 32,
        humidity: typeof payload.humidity === 'number' ? payload.humidity : 55,
      });
      explanations.push(thermal.reason);
      triggered.push({ id: 'thermal', action: '温控', reason: thermal.reason, status: 'evaluated' });
    }
    const evaluation: EnvironmentEvaluation = {
      summary: triggered.length > 0 ? `策略评估完成，共命中 ${triggered.length} 项` : '环境处于舒适区间，未触发策略',
      triggered,
      explanations,
      evaluatedAt: new Date().toISOString(),
    };
    const normalizedEvaluation = normalizeEnvironmentEvaluation(evaluation);
    if (mockSimulation.enabled) {
      mockSimulation = normalizeEnvironmentSimulation({
        ...mockSimulation,
        status: 'running',
        lastUpdatedAt: normalizedEvaluation.evaluatedAt ?? new Date().toISOString(),
        lastPolicyExplanation: normalizedEvaluation.summary,
      });
      writeStorage(MOCK_SERVER_SIMULATION_KEY, mockSimulation);
    }
    return normalizedEvaluation;
  },

  async getEnvironmentSimulation(): Promise<EnvironmentSimulation> {
    await delay(35);
    return structuredClone(mockSimulation);
  },

  async updateEnvironmentSimulation(input: EnvironmentSimulationInput): Promise<EnvironmentSimulation> {
    await delay(55);
    const intervalSeconds = Math.round(Number(input.intervalSeconds));
    if (!Number.isFinite(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 300) {
      throw mockError('环境模拟间隔必须在 5 到 300 秒之间', 400);
    }
    const enabled = Boolean(input.enabled);
    const updatedAt = new Date().toISOString();
    mockSimulation = normalizeEnvironmentSimulation({
      ...mockSimulation,
      enabled,
      intervalSeconds,
      status: enabled ? 'running' : 'stopped',
      lastUpdatedAt: updatedAt,
      lastPolicyExplanation: enabled
        ? `自主环境模拟运行中，每 ${intervalSeconds} 秒更新环境并评估策略`
        : '自主环境模拟已停止，环境读数保持当前值',
    });
    writeStorage(MOCK_SERVER_SIMULATION_KEY, mockSimulation);
    recordMockActivity({
      id: `simulation-${updatedAt}`,
      type: 'environment',
      title: enabled ? '自主环境模拟已开启' : '自主环境模拟已停止',
      description: mockSimulation.lastPolicyExplanation,
      timestamp: updatedAt,
      status: enabled ? 'online' : 'offline',
    });
    return structuredClone(mockSimulation);
  },

  async getConfigs(): Promise<StrategyConfig> {
    await delay(40);
    return structuredClone(mockConfigs);
  },

  async putConfigs(config: StrategyConfig): Promise<StrategyConfig> {
    await delay(70);
    mockConfigs = { ...mockConfigs, ...config };
    writeStorage(MOCK_SERVER_CONFIG_KEY, mockConfigs);
    return structuredClone(mockConfigs);
  },

  async listAutomations(): Promise<AutomationRule[]> {
    await delay(50);
    return structuredClone(mockAutomations);
  },

  async createAutomation(rule: Omit<AutomationRule, 'id'> & { id?: string }): Promise<AutomationRule> {
    await delay(60);
    const id = (rule.id ?? `auto-${Date.now().toString(36)}`).trim();
    if (mockAutomations.some((item) => item.id === id)) throw mockError('自动化规则 ID 已存在', 409);
    const actions = Array.isArray(rule.actions) ? rule.actions : [];
    const created = normalizeAutomationRule({ ...rule, id, enabled: rule.enabled !== false, actions });
    mockAutomations.push(created);
    persistAutomations();
    return structuredClone(created);
  },

  async updateAutomation(id: string, patch: Partial<AutomationRule>): Promise<AutomationRule> {
    await delay(60);
    const idx = mockAutomations.findIndex((item) => item.id === id);
    if (idx < 0) throw mockError('未找到自动化规则', 404);
    const updated = { ...mockAutomations[idx], ...patch, id };
    mockAutomations[idx] = updated;
    persistAutomations();
    return structuredClone(updated);
  },

  async deleteAutomation(id: string): Promise<void> {
    await delay(50);
    const next = mockAutomations.filter((item) => item.id !== id);
    if (next.length === mockAutomations.length) throw mockError('未找到自动化规则', 404);
    mockAutomations = next;
    persistAutomations();
  },

  async submitNlCommand(text: string, sessionId?: string): Promise<NlCommandResponse> {
    await delay(170);
    const requestId = `nl-${Date.now()}`;
    const trimmed = text.trim();
    const sessionKey = sessionId || 'default';
    const session = mockNlSessions.get(sessionKey) ?? {};

    if (/开门|解锁|门锁/.test(trimmed)) {
      session.lastDeviceId = 'dev-lock-front';
      session.lastDomain = 'lock';
      mockNlSessions.set(sessionKey, session);
      return {
        requestId,
        sessionId: sessionKey,
        status: 'confirmation_required',
        summary: '需要确认安防操作：解锁入户门锁',
        explanation: '入户门锁属于居家安防设备，请确认门外访客身份后继续。',
        confirmation: {
          confirmationToken: `tok-unlock-${Date.now()}`,
          riskLevel: 'critical',
          title: '确认解锁入户门锁？',
          description: '解锁后入户门将解除反锁状态，请确认周围环境安全。',
          affectedDevices: ['入户门锁'],
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      };
    }

    if (/它|再高一点|再低一点/.test(trimmed) && session.lastDeviceId) {
      const device = mockDevices.find((d) => d.deviceId === session.lastDeviceId);
      if (device) {
        const cap = device.capabilities.find((item) => item.type === 'range' && item.writable);
        if (cap && cap.type === 'range') {
          const current = Number(device.state[cap.key] ?? cap.min);
          const delta = /低/.test(trimmed) ? -cap.step : cap.step;
          const next = Math.max(cap.min, Math.min(cap.max, current + delta));
          await this.sendDeviceCommand({ requestId, deviceId: device.deviceId, capabilityKey: cap.key, value: next });
          return {
            requestId,
            sessionId: sessionKey,
            status: 'executed',
            summary: `已将会话中的${device.name}${cap.label}调整为 ${next}${cap.unit ?? ''}`,
            explanation: '已沿用当前会话上下文并完成指令下发。',
          };
        }
      }
    }

    if (/加湿器|湿度/.test(trimmed)) {
      const device = mockDevices.find((d) => d.capabilities.some((c) => c.key === 'targetHumidity'));
      if (device) {
        const numMatch = trimmed.match(/(\d{2,3})/);
        const target = numMatch ? Math.max(30, Math.min(80, Number(numMatch[1]))) : 55;
        await this.sendDeviceCommand({ requestId, deviceId: device.deviceId, capabilityKey: 'power', value: true });
        await this.sendDeviceCommand({ requestId: `${requestId}-h`, deviceId: device.deviceId, capabilityKey: 'targetHumidity', value: target });
        session.lastDeviceId = device.deviceId;
        session.lastDomain = 'humidifier';
        mockNlSessions.set(sessionKey, session);
        return {
          requestId,
          sessionId: sessionKey,
          status: 'executed',
          summary: `已开启${device.name}并将目标湿度设为 ${target}%`,
          explanation: '动态设备能力校验通过，状态已同步。',
        };
      }
    }

    if (/空调/.test(trimmed)) {
      const numMatch = trimmed.match(/(\d{2}(?:\.\d)?)/);
      const nextPower = !/关/.test(trimmed);
      const nextTemp = numMatch ? Math.max(16, Math.min(30, Number(numMatch[1]))) : 26;
      await this.sendDeviceCommand({ requestId, deviceId: 'dev-ac-living', capabilityKey: 'power', value: nextPower });
      if (nextPower) {
        await this.sendDeviceCommand({ requestId: `${requestId}-t`, deviceId: 'dev-ac-living', capabilityKey: 'targetTemp', value: nextTemp });
      }
      session.lastDeviceId = 'dev-ac-living';
      session.lastDomain = 'ac';
      mockNlSessions.set(sessionKey, session);
      return {
        requestId,
        sessionId: sessionKey,
        status: 'executed',
        summary: nextPower ? `已将客厅空调调至 ${nextTemp}°C` : '已关闭客厅空调',
        explanation: '已完成温控指令下发并同步至 3D 房间视图。',
      };
    }

    if (/灯/.test(trimmed) && !/客厅|主卧|书房/.test(trimmed)) {
      return {
        requestId,
        sessionId: sessionKey,
        status: 'ambiguous',
        summary: '家里有多盏灯光，你想控制哪一处？',
        explanation: '请选择你要操作的具体房间灯具：',
        ambiguityOptions: [
          { optionId: 'opt-living-light', label: '客厅主灯', description: '客厅 · 智能调光', commandText: /关/.test(trimmed) ? '关闭客厅主灯' : '打开客厅主灯' },
          { optionId: 'opt-bedroom-light', label: '主卧吸顶灯', description: '主卧 · 智能调光', commandText: /关/.test(trimmed) ? '关闭主卧吸顶灯' : '打开主卧吸顶灯' },
          { optionId: 'opt-study-light', label: '书房阅读灯', description: '书房 · 护眼照明', commandText: /关/.test(trimmed) ? '关闭书房阅读灯' : '打开书房阅读灯' },
        ],
      };
    }

    if (/主卧|书房|客厅/.test(trimmed) && /灯/.test(trimmed)) {
      const deviceId = /主卧/.test(trimmed) ? 'dev-light-bedroom' : /书房/.test(trimmed) ? 'dev-light-study' : 'dev-light-living';
      const target = mockDevices.find((d) => d.deviceId === deviceId);
      const nextPower = /关/.test(trimmed) ? false : /开/.test(trimmed) ? true : !Boolean(target?.state.power);
      await this.sendDeviceCommand({ requestId, deviceId, capabilityKey: 'power', value: nextPower });
      session.lastDeviceId = deviceId;
      session.lastDomain = 'light';
      mockNlSessions.set(sessionKey, session);
      return {
        requestId,
        sessionId: sessionKey,
        status: 'executed',
        summary: `已${nextPower ? '开启' : '关闭'}${target?.name ?? '灯光'}`,
        explanation: '灯光状态已实时同步。',
      };
    }

    if (/窗帘|纱帘/.test(trimmed)) {
      const percentMatch = trimmed.match(/(\d{1,3})\s*[%％]/);
      const openness = /关/.test(trimmed) ? 0 : percentMatch ? Math.max(0, Math.min(100, Number(percentMatch[1]))) : /半/.test(trimmed) ? 50 : 100;
      await this.sendDeviceCommand({ requestId, deviceId: 'dev-curtain-living', capabilityKey: 'openness', value: openness });
      session.lastDeviceId = 'dev-curtain-living';
      session.lastDomain = 'curtain';
      mockNlSessions.set(sessionKey, session);
      return {
        requestId,
        sessionId: sessionKey,
        status: 'executed',
        summary: openness === 0 ? '已合上客厅纱帘' : `已将客厅纱帘开启至 ${openness}%`,
        explanation: '窗帘状态已同步至空间视图。',
      };
    }

    return {
      requestId,
      sessionId: sessionKey,
      status: 'executed',
      summary: `已传达指令「${trimmed}」`,
      explanation: '可尝试：“把客厅空调调到 26 度”、“打开主卧灯”、“开灯”（消歧）或“解锁入户门锁”（二次确认）。',
    };
  },

  async confirmHighRiskAction(token: string, sessionId?: string): Promise<NlCommandResponse> {
    await delay(120);
    await this.sendDeviceCommand({
      requestId: `confirm-${Date.now()}`,
      deviceId: 'dev-lock-front',
      capabilityKey: 'locked',
      value: false,
    });
    return {
      requestId: `confirm-${Date.now()}`,
      sessionId,
      status: 'executed',
      summary: '已完成安全确认，入户门锁已解锁',
      explanation: `安全确认凭证（${token.slice(0, 14)}...）校验通过。`,
    };
  },

  async listButlerSuggestions(): Promise<HabitSuggestionCard[]> {
    await delay(50);
    return structuredClone(mockSuggestions);
  },

  async actOnButlerSuggestion(id: string, action: 'accept' | 'dismiss', _sessionId?: string): Promise<HabitSuggestionCard> {
    await delay(70);
    const card = mockSuggestions.find((s) => s.id === id);
    if (!card) throw mockError('建议不存在', 404);
    card.status = action === 'accept' ? 'accepted' : 'dismissed';
    if (action === 'accept') {
      const ruleId = `auto-${card.id}`;
      card.ruleId = ruleId;
      if (!mockAutomations.some((rule) => rule.id === ruleId)) {
        mockAutomations.push({
          id: ruleId,
          name: card.title.replace(/建议$/, ''),
          description: card.description,
          enabled: true,
          trigger: 'habit_learned',
          actions: [buildAction('dev-light-living', 'brightness', 35, 0)],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        persistAutomations();
      }
    }
    return normalizeHabitSuggestion(structuredClone(card));
  },

  async mineHabits(sessionId?: string): Promise<HabitMiningResponse> {
    await delay(110);
    if (!mockSuggestions.some((item) => item.id === 'sug-humidifier-sync')) {
      mockSuggestions.push({
        id: 'sug-humidifier-sync',
        title: '干燥时段加湿建议',
        description: '你在湿度低于 40% 时通常会开启加湿器，建议在环境干燥时自动开启。',
        rationale: '最近 10 个有效观察日中有 8 天在湿度低于 40% 时开启加湿器',
        confidence: 0.8,
        coverage: 0.8,
        hitDays: 8,
        observationDays: 10,
        status: 'pending',
        createdAt: new Date().toISOString(),
      });
    }
    return {
      suggestions: structuredClone(mockSuggestions),
      minedCount: mockSuggestions.length,
      message: `习惯挖掘完成，共评估 ${mockSuggestions.length} 条候选建议（会话 ${sessionId ?? 'default'}）`,
    };
  },

  simulateBackendLightToggle(deviceId = 'dev-light-living'): WsStateDeltaMessage {
    const dev = mockDevices.find((d) => d.deviceId === deviceId) ?? mockDevices[0];
    mockGlobalVersion += 1;
    const nextPower = !Boolean(dev.state.power);
    const updatedAt = new Date().toISOString();
    dev.state = {
      ...dev.state,
      power: nextPower,
      brightness: nextPower ? Math.max(60, Number(dev.state.brightness ?? 80)) : Number(dev.state.brightness ?? 80),
    };
    dev.stateVersion = mockGlobalVersion;
    dev.updatedAt = updatedAt;
    persistDevices();
    const delta: WsStateDeltaMessage = {
      type: 'device_state_delta',
      deviceId: dev.deviceId,
      stateVersion: dev.stateVersion,
      updatedAt,
      patch: { power: nextPower, brightness: dev.state.brightness as CapabilityValue },
    };
    broadcastDelta(delta);
    return delta;
  },

  simulateStaleWsDelta(deviceId = 'dev-light-living'): WsStateDeltaMessage {
    const dev = mockDevices.find((d) => d.deviceId === deviceId) ?? mockDevices[0];
    const staleDelta: WsStateDeltaMessage = {
      type: 'device_state_delta',
      deviceId: dev.deviceId,
      stateVersion: Math.max(1, dev.stateVersion - 3),
      updatedAt: new Date(Date.now() - 60_000).toISOString(),
      patch: { brightness: 5, power: false },
    };
    broadcastDelta(staleDelta);
    return staleDelta;
  },

  simulateUnknownWsEvent(): void {
    broadcastWs({ type: 'heartbeat_vnext', payload: { ok: true } });
  },
};
