/**
 * Isolated Mock Backend Transport (PoC & Offline Frontend Debugging ONLY).
 *
 * Architectural boundary:
 * - Frontend UI/Store components NEVER compute rules or simulate hardware.
 * - This module acts strictly as an external server double when `VITE_USE_MOCK !== 'false'`.
 * - Persists mock server floorplan under a separate storage namespace so clearing
 *   frontend Zustand cache and reloading verifies end-to-end persistence recovery.
 */

import {
  sanitizeFloorplanPayload,
  type CapabilityValue,
  type DeviceCommandRequest,
  type DeviceCommandResponse,
  type DeviceDTO,
  type DeviceHistoryResponse,
  type DeviceSnapshotResponse,
  type FloorplanDTO,
  type HabitSuggestionCard,
  type NlCommandResponse,
  type WsStateDeltaMessage,
} from '../types/schema';

const MOCK_SERVER_FLOORPLAN_KEY = '__lumina_mock_server_floorplan_v2__';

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
  const overrideExpires = new Date(now.getTime() + 24 * 60 * 1000).toISOString();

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
      state: {
        openness: 65,
      },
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
      state: {
        power: false,
        brightness: 45,
        colorTemp: 3000,
      },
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
      state: {
        power: false,
        brightness: 70,
        colorTemp: 4500,
      },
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
      state: {
        locked: true,
        battery: 88,
      },
      capabilities: [
        { key: 'locked', label: '门锁上锁', type: 'boolean', writable: true },
        { key: 'battery', label: '电池电量', type: 'readonly', unit: '%', writable: false },
      ],
      manualOverrides: [],
    },
  ];
}

let mockDevices: DeviceDTO[] = createInitialDevices();
let mockGlobalVersion = 15;
let forceNextCommandTimeout504 = false;

let mockSuggestions: HabitSuggestionCard[] = [
  {
    id: 'sug-evening-light',
    title: '晚间柔和照明建议',
    description: '你常在 21:00 后将客厅主灯调暗至 35% 暖光，需要设为每日自动场景吗？',
    rationale: '基于近 14 天晚间调光记录生成',
    confidence: 0.86,
    status: 'pending',
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
  },
  {
    id: 'sug-morning-curtain',
    title: '清晨自然唤醒建议',
    description: '工作日 07:15 你通常会打开客厅纱帘至 80%，是否交由管家自动执行？',
    rationale: '基于近两周清晨窗帘操作生成',
    confidence: 0.79,
    status: 'pending',
    createdAt: new Date(Date.now() - 7200_000).toISOString(),
  },
];

type WsSubscriber = (msg: WsStateDeltaMessage) => void;
const wsSubscribers = new Set<WsSubscriber>();

export function subscribeMockWs(cb: WsSubscriber): () => void {
  wsSubscribers.add(cb);
  return () => wsSubscribers.delete(cb);
}

export function setMockForceTimeout504(enabled: boolean): void {
  forceNextCommandTimeout504 = enabled;
}

function broadcastDelta(msg: WsStateDeltaMessage): void {
  wsSubscribers.forEach((cb) => cb(msg));
}

function loadServerFloorplan(): FloorplanDTO {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(MOCK_SERVER_FLOORPLAN_KEY) : null;
    if (raw) {
      return sanitizeFloorplanPayload(JSON.parse(raw));
    }
  } catch {
    // fallback to default seed
  }
  return structuredClone(INITIAL_MOCK_FLOORPLAN);
}

function saveServerFloorplan(plan: FloorplanDTO): FloorplanDTO {
  const clean = sanitizeFloorplanPayload({
    ...plan,
    floorplanVersion: (plan.floorplanVersion ?? 0) + 1,
    updatedAt: new Date().toISOString(),
  });
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(MOCK_SERVER_FLOORPLAN_KEY, JSON.stringify(clean));
  }
  return clean;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const mockBackendTransport = {
  async getFloorplan(): Promise<FloorplanDTO> {
    await delay(90);
    return loadServerFloorplan();
  },

  async putFloorplan(plan: FloorplanDTO): Promise<FloorplanDTO> {
    await delay(110);
    return saveServerFloorplan(plan);
  },

  async getDeviceSnapshot(): Promise<DeviceSnapshotResponse> {
    await delay(90);
    return {
      snapshotVersion: mockGlobalVersion,
      generatedAt: new Date().toISOString(),
      devices: structuredClone(mockDevices),
    };
  },

  async upsertDevice(device: DeviceDTO): Promise<DeviceDTO> {
    await delay(80);
    const idx = mockDevices.findIndex((d) => d.deviceId === device.deviceId);
    const next = { ...device, updatedAt: new Date().toISOString() };
    if (idx >= 0) {
      mockDevices[idx] = next;
    } else {
      mockDevices.push(next);
    }
    return structuredClone(next);
  },

  async deleteDevice(deviceId: string): Promise<void> {
    await delay(70);
    mockDevices = mockDevices.filter((d) => d.deviceId !== deviceId);
  },

  async sendDeviceCommand(req: DeviceCommandRequest): Promise<DeviceCommandResponse> {
    await delay(160);

    if (forceNextCommandTimeout504) {
      forceNextCommandTimeout504 = false;
      const err = new Error('设备响应超时 (504)，请点击重试') as Error & { status?: number };
      err.status = 504;
      throw err;
    }

    const device = mockDevices.find((d) => d.deviceId === req.deviceId);
    if (!device) {
      return {
        requestId: req.requestId,
        deviceId: req.deviceId,
        accepted: false,
        error: `未找到设备`,
      };
    }

    mockGlobalVersion += 1;
    const updatedAt = new Date().toISOString();
    device.state = {
      ...device.state,
      [req.capabilityKey]: req.value,
    };
    device.stateVersion = mockGlobalVersion;
    device.updatedAt = updatedAt;

    broadcastDelta({
      type: 'device_state_delta',
      deviceId: device.deviceId,
      stateVersion: device.stateVersion,
      updatedAt,
      patch: { [req.capabilityKey]: req.value },
      manualOverrides: device.manualOverrides,
    });

    return {
      requestId: req.requestId,
      deviceId: device.deviceId,
      accepted: true,
      stateVersion: device.stateVersion,
      state: structuredClone(device.state),
      updatedAt,
      manualOverrides: structuredClone(device.manualOverrides),
    };
  },

  async activateScene(sceneId: string): Promise<{ sceneId: string; accepted: boolean }> {
    await delay(140);
    const patches: Array<{ id: string; patch: Record<string, CapabilityValue> }> =
      sceneId === 'away'
        ? [
            { id: 'dev-light-living', patch: { power: false } },
            { id: 'dev-light-bedroom', patch: { power: false } },
            { id: 'dev-light-study', patch: { power: false } },
            { id: 'dev-ac-living', patch: { power: false } },
            { id: 'dev-curtain-living', patch: { openness: 0 } },
            { id: 'dev-lock-front', patch: { locked: true } },
          ]
        : sceneId === 'sleep'
          ? [
              { id: 'dev-light-living', patch: { power: false } },
              { id: 'dev-light-study', patch: { power: false } },
              { id: 'dev-light-bedroom', patch: { power: true, brightness: 18, colorTemp: 2800 } },
              { id: 'dev-curtain-living', patch: { openness: 0 } },
              { id: 'dev-lock-front', patch: { locked: true } },
            ]
          : [
              { id: 'dev-light-living', patch: { power: true, brightness: 82, colorTemp: 4000 } },
              { id: 'dev-ac-living', patch: { power: true, targetTemp: 26, mode: 'cool' } },
              { id: 'dev-curtain-living', patch: { openness: 65 } },
            ];

    for (const item of patches) {
      const dev = mockDevices.find((d) => d.deviceId === item.id);
      if (!dev) continue;
      mockGlobalVersion += 1;
      const updatedAt = new Date().toISOString();
      dev.state = { ...dev.state, ...item.patch };
      dev.stateVersion = mockGlobalVersion;
      dev.updatedAt = updatedAt;
      broadcastDelta({
        type: 'device_state_delta',
        deviceId: dev.deviceId,
        stateVersion: dev.stateVersion,
        updatedAt,
        patch: item.patch,
      });
    }

    return { sceneId, accepted: true };
  },

  async getDeviceHistory(deviceId: string): Promise<DeviceHistoryResponse> {
    await delay(80);
    const device = mockDevices.find((d) => d.deviceId === deviceId);
    const now = Date.now();
    const isAc = device?.capabilities.some((c) => c.key === 'targetTemp');
    const isCurtain = device?.capabilities.some((c) => c.key === 'openness');
    const metricKey = isAc ? 'ambientTemp' : isCurtain ? 'openness' : 'brightness';
    const metricLabel = isAc ? '过去 24 小时温度趋势' : isCurtain ? '过去 24 小时开合趋势' : '过去 24 小时亮度趋势';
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

  async submitNlCommand(text: string): Promise<NlCommandResponse> {
    await delay(220);
    const requestId = `nl-${Date.now()}`;
    const trimmed = text.trim();

    if (/开门|解锁|门锁/.test(trimmed)) {
      return {
        requestId,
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

    if (/空调/.test(trimmed)) {
      const numMatch = trimmed.match(/(\d{2}(?:\.\d)?)/);
      const nextPower = !/关/.test(trimmed);
      const nextTemp = numMatch ? Math.max(16, Math.min(30, Number(numMatch[1]))) : 26;
      await this.sendDeviceCommand({
        requestId,
        deviceId: 'dev-ac-living',
        capabilityKey: 'power',
        value: nextPower,
      });
      if (nextPower) {
        await this.sendDeviceCommand({
          requestId: `${requestId}-t`,
          deviceId: 'dev-ac-living',
          capabilityKey: 'targetTemp',
          value: nextTemp,
        });
      }
      return {
        requestId,
        status: 'executed',
        summary: nextPower ? `已将客厅空调调至 ${nextTemp}°C` : '已关闭客厅空调',
        explanation: '已完成温控指令下发并同步至 3D 房间视图。',
      };
    }

    if (/灯/.test(trimmed) && !/客厅|主卧|书房/.test(trimmed)) {
      return {
        requestId,
        status: 'ambiguous',
        summary: '家里有多盏灯光，你想控制哪一处？',
        explanation: '请选择你要操作的具体房间灯具：',
        ambiguityOptions: [
          {
            optionId: 'opt-living-light',
            label: '客厅主灯',
            description: '客厅 · 智能调光',
            commandText: /关/.test(trimmed) ? '关闭客厅主灯' : '打开客厅主灯',
          },
          {
            optionId: 'opt-bedroom-light',
            label: '主卧吸顶灯',
            description: '主卧 · 智能调光',
            commandText: /关/.test(trimmed) ? '关闭主卧吸顶灯' : '打开主卧吸顶灯',
          },
          {
            optionId: 'opt-study-light',
            label: '书房阅读灯',
            description: '书房 · 护眼照明',
            commandText: /关/.test(trimmed) ? '关闭书房阅读灯' : '打开书房阅读灯',
          },
        ],
      };
    }

    if (/主卧|书房|客厅/.test(trimmed) && /灯/.test(trimmed)) {
      const deviceId = /主卧/.test(trimmed)
        ? 'dev-light-bedroom'
        : /书房/.test(trimmed)
          ? 'dev-light-study'
          : 'dev-light-living';
      const target = mockDevices.find((d) => d.deviceId === deviceId);
      const nextPower = /关/.test(trimmed) ? false : /开/.test(trimmed) ? true : !Boolean(target?.state.power);
      await this.sendDeviceCommand({
        requestId,
        deviceId,
        capabilityKey: 'power',
        value: nextPower,
      });
      return {
        requestId,
        status: 'executed',
        summary: `已${nextPower ? '开启' : '关闭'}${target?.name ?? '灯光'}`,
        explanation: '灯光状态已实时同步。',
      };
    }

    if (/窗帘|纱帘/.test(trimmed)) {
      const openness = /关/.test(trimmed) ? 0 : /半/.test(trimmed) ? 50 : 100;
      await this.sendDeviceCommand({
        requestId,
        deviceId: 'dev-curtain-living',
        capabilityKey: 'openness',
        value: openness,
      });
      return {
        requestId,
        status: 'executed',
        summary: openness === 0 ? '已合上客厅纱帘' : `已将客厅纱帘开启至 ${openness}%`,
        explanation: '窗帘状态已同步至空间视图。',
      };
    }

    return {
      requestId,
      status: 'executed',
      summary: `已传达指令「${trimmed}」`,
      explanation: '可尝试：“把客厅空调调到 26 度”、“打开主卧灯”、“开灯”（消歧）或“解锁入户门锁”（二次确认）。',
    };
  },

  async confirmHighRiskAction(token: string): Promise<NlCommandResponse> {
    await delay(150);
    await this.sendDeviceCommand({
      requestId: `confirm-${Date.now()}`,
      deviceId: 'dev-lock-front',
      capabilityKey: 'locked',
      value: false,
    });
    return {
      requestId: `confirm-${Date.now()}`,
      status: 'executed',
      summary: '已完成安全确认，入户门锁已解锁',
      explanation: `安全确认凭证（${token.slice(0, 14)}...）校验通过。`,
    };
  },

  async listButlerSuggestions(): Promise<HabitSuggestionCard[]> {
    await delay(70);
    return structuredClone(mockSuggestions);
  },

  async actOnButlerSuggestion(id: string, action: 'accept' | 'dismiss'): Promise<HabitSuggestionCard> {
    await delay(90);
    const card = mockSuggestions.find((s) => s.id === id);
    if (!card) throw new Error('建议不存在');
    card.status = action === 'accept' ? 'accepted' : 'dismissed';
    return structuredClone(card);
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
};
