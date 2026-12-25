import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockBackendTransport } from '../mocks/mockBackendTransport';
import { apiClient } from '../services/apiClient';
import { clearAuthToken, getAuthToken, setAuthToken } from '../services/authSession';
import { buildWsUrl, handleInboundWsMessage } from '../services/wsClient';
import {
  can,
  canControlDevice,
  canEditFloorplan,
  canManageSystem,
  useAuthStore,
} from '../stores/useAuthStore';
import { useDeviceStore } from '../stores/useDeviceStore';
import { useDeviceTypeStore } from '../stores/useDeviceTypeStore';
import { useHomeManagementStore } from '../stores/useHomeManagementStore';
import { useFloorplanStore } from '../stores/useFloorplanStore';
import {
  buildInitialStateFromCapabilities,
  normalizeDeviceType,
  sanitizeFloorplanPayload,
  type AuthUser,
  type DeviceDTO,
  type FurnitureItem,
} from '../types/schema';
import { furnitureToCsv, parseFurnitureCsv } from '../utils/furnitureCsv';
import { findFurnitureCollision, snapWallPoint } from '../utils/spatial';

const admin: AuthUser = { username: 'admin', role: 'admin' };
const member: AuthUser = { username: 'member', role: 'member' };
const guest: AuthUser = { username: 'guest', role: 'guest', allowedRooms: ['room-living'] };

function capabilityDevice(overrides: Partial<DeviceDTO> = {}): DeviceDTO {
  return {
    deviceId: 'dev-light-living',
    name: '客厅主灯',
    deviceType: '智能调光',
    roomId: 'room-living',
    online: true,
    stateVersion: 3,
    updatedAt: '2026-12-24T00:00:00.000Z',
    state: { power: true, brightness: 80 },
    capabilities: [
      { key: 'power', label: '开关', type: 'boolean', writable: true },
      { key: 'brightness', label: '亮度', type: 'range', min: 1, max: 100, step: 1, writable: true },
    ],
    manualOverrides: [],
    ...overrides,
  };
}

describe('Auth roles, token persistence and WS authentication', () => {
  it('enforces admin/member/guest UI permissions and guest device allow-list', () => {
    expect(canEditFloorplan(admin)).toBe(true);
    expect(canManageSystem(admin)).toBe(true);
    expect(canEditFloorplan(member)).toBe(false);
    expect(canManageSystem(member)).toBe(false);
    expect(can(member, 'trigger_scene')).toBe(true);
    expect(can(member, 'use_assistant')).toBe(true);
    expect(can(guest, 'trigger_scene')).toBe(false);
    expect(can(guest, 'use_assistant')).toBe(false);

    const livingLight = capabilityDevice();
    const livingCurtain = capabilityDevice({
      deviceId: 'dev-curtain-living',
      name: '客厅纱帘',
      state: { openness: 50 },
      capabilities: [{ key: 'openness', label: '开合', type: 'range', min: 0, max: 100, step: 5, writable: true }],
    });
    const livingAc = capabilityDevice({ deviceId: 'dev-ac-living', name: '客厅空调' });
    const bedroomLight = capabilityDevice({ deviceId: 'dev-light-bedroom', name: '主卧灯', roomId: 'room-bedroom' });

    expect(canControlDevice(guest, livingLight, 'light')).toBe(true);
    expect(canControlDevice(guest, livingCurtain, 'curtain')).toBe(true);
    expect(canControlDevice(guest, livingAc, 'ac')).toBe(false);
    expect(canControlDevice(guest, bedroomLight, 'light')).toBe(false);
    expect(canControlDevice(member, livingAc, 'ac')).toBe(true);
  });

  it('persists auth token through the session helper and appends it to the WS URL', () => {
    setAuthToken('jwt-demo-token');
    expect(getAuthToken()).toBe('jwt-demo-token');
    expect(buildWsUrl('ws://localhost:18080/ws/state', 'jwt-demo-token')).toBe(
      'ws://localhost:18080/ws/state?token=jwt-demo-token'
    );
    expect(buildWsUrl('ws://localhost/ws/state?room=1', 'abc def')).toBe(
      'ws://localhost/ws/state?room=1&token=abc%20def'
    );
    clearAuthToken();
    expect(getAuthToken()).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearAuthToken();
  });

  it('sends Authorization Bearer automatically and returns to login on 401', async () => {
    setAuthToken('live-jwt-token');
    useAuthStore.setState({ user: admin, token: 'live-jwt-token', initialized: true });
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      schemaVersion: 1,
      floorplanVersion: 1,
      unit: 'm',
      rooms: [],
      walls: [],
      furniture: [],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await apiClient.getFloorplan();
    const firstInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect((firstInit.headers as Record<string, string>).Authorization).toBe('Bearer live-jwt-token');

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: '登录已过期' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    }));
    await expect(apiClient.getFloorplan()).rejects.toMatchObject({ status: 401 });
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().sessionNotice).toContain('登录已过期');
  });

  it('authenticates mock demo accounts and exposes the matching role', async () => {
    const result = await mockBackendTransport.login('guest', 'guest123');
    expect(result.user.role).toBe('guest');
    await expect(mockBackendTransport.getMe(result.token)).resolves.toMatchObject({ username: 'guest', role: 'guest' });
    await expect(mockBackendTransport.login('guest', 'wrong')).rejects.toThrow('用户名或密码错误');
  });
});

describe('Dynamic furniture categories and device types', () => {
  it('accepts unknown category strings while still validating floorplan coordinates', () => {
    const plan = sanitizeFloorplanPayload({
      schemaVersion: 1,
      floorplanVersion: 2,
      unit: 'm',
      rooms: [],
      walls: [],
      furniture: [{
        id: 'f-humid',
        name: '加湿器',
        category: 'humidifier',
        roomId: 'room-living',
        position: [0, 0, 0],
        rotationY: 0,
        dimensions: [0.36, 0.42, 0.36],
      }],
    });
    expect(plan.furniture[0].category).toBe('humidifier');
    expect(() => sanitizeFloorplanPayload({
      schemaVersion: 1,
      floorplanVersion: 1,
      unit: 'm',
      rooms: [],
      walls: [],
      furniture: [{ ...plan.furniture[0], category: '   ' }],
    })).toThrow();
  });

  it('normalizes backend capability schema and creates matching initial device state', () => {
    const type = normalizeDeviceType({
      code: 'humidifier',
      name: '智能加湿器',
      category: 'humidifier',
      capabilities: [
        { key: 'power', label: '电源', type: 'boolean', writable: true },
        { key: 'targetHumidity', label: '目标湿度', type: 'range', min: 30, max: 80, step: 5, unit: '%', writable: true },
        {
          key: 'mode',
          label: '模式',
          type: 'enum',
          writable: true,
          options: [{ value: 'auto', label: '自动' }, { value: 'sleep', label: '睡眠' }],
        },
      ],
    });
    expect(type.defaultDimensions).toHaveLength(3);
    const state = buildInitialStateFromCapabilities(type.capabilities, { waterLevel: 80 });
    expect(state.power).toBe(false);
    expect(state.targetHumidity).toBe(55);
    expect(state.mode).toBe('auto');
    expect(state.waterLevel).toBe(80);

    useDeviceTypeStore.setState({ types: [type], loaded: true, loading: false, error: null });
    expect(useDeviceTypeStore.getState().getByCategory('humidifier')).toHaveLength(1);
    expect(useDeviceTypeStore.getState().getByCode('humidifier')?.capabilities[1].type).toBe('range');
  });

  it('persists newly registered mock device types across list calls', async () => {
    const type = normalizeDeviceType({
      code: 'humidifier_test',
      name: '测试加湿器',
      category: 'humidifier',
      capabilities: [{ key: 'power', label: '电源', type: 'boolean', writable: true }],
    });
    await mockBackendTransport.createFurnitureType(type);
    const listed = await mockBackendTransport.listFurnitureTypes();
    expect(listed.some((item) => item.code === 'humidifier_test')).toBe(true);
    await mockBackendTransport.deleteFurnitureType('humidifier_test');
  });
});

describe('WebSocket event routing and version guards', () => {
  beforeEach(() => {
    useDeviceStore.setState({
      devicesById: {},
      deviceIds: [],
      snapshotVersion: 0,
      isSyncingSnapshot: false,
      bufferedDeltas: [],
      droppedStaleCount: 0,
      replayedDeltaCount: 0,
    });
    useHomeManagementStore.setState({
      environment: [],
      evaluation: null,
      sceneProgressByExecution: {},
      activeExecutionId: null,
      sceneNotice: null,
    });
  });

  it('ignores unknown WS events without touching device state', () => {
    const device = capabilityDevice({ stateVersion: 5 });
    useDeviceStore.getState().commitSnapshot({
      snapshotVersion: 5,
      generatedAt: '2026-12-24T00:00:00.000Z',
      devices: [device],
    });
    expect(handleInboundWsMessage({ type: 'future_heartbeat', payload: { foo: 'bar' } })).toBe(false);
    expect(useDeviceStore.getState().devicesById[device.deviceId].stateVersion).toBe(5);
    expect(useDeviceStore.getState().devicesById[device.deviceId].state.power).toBe(true);
  });

  it('applies env_updated and scene_progress events and drops stale device versions', () => {
    const device = capabilityDevice({ stateVersion: 8 });
    useDeviceStore.getState().commitSnapshot({
      snapshotVersion: 8,
      generatedAt: '2026-12-24T00:00:00.000Z',
      devices: [device],
    });

    expect(handleInboundWsMessage({
      type: 'env_updated',
      roomId: 'room-living',
      reading: {
        roomId: 'room-living',
        temperature: 27,
        humidity: 72,
        illuminance: 120,
        occupancy: true,
        sensorOnline: true,
      },
    })).toBe(true);
    expect(useHomeManagementStore.getState().environment[0].humidity).toBe(72);

    expect(handleInboundWsMessage({
      type: 'scene_progress',
      executionId: 'exec-1',
      sceneId: 'home',
      status: 'RUNNING',
      progress: 50,
      reason: '夏季制冷策略目标 26℃',
    })).toBe(true);
    const management = useHomeManagementStore.getState();
    expect(management.activeExecutionId).toBe('exec-1');
    expect(management.sceneProgressByExecution['exec-1'].progress).toBe(50);

    expect(handleInboundWsMessage({
      type: 'device_state_delta',
      deviceId: device.deviceId,
      stateVersion: 7,
      updatedAt: '2026-12-24T00:00:01.000Z',
      patch: { power: false },
    })).toBe(true);
    expect(useDeviceStore.getState().devicesById[device.deviceId].state.power).toBe(true);
    expect(useDeviceStore.getState().droppedStaleCount).toBeGreaterThanOrEqual(1);
  });
});

describe('CSV import/export parsing', () => {
  it('parses quoted commas, escaped quotes, embedded newlines and dynamic categories', () => {
    const csv = [
      'id,name,category,roomId,deviceId,x,y,z,rotationY,width,height,depth,notes',
      'f-1,"客厅, 主灯",humidifier,room-living,,1.5,2,3,0.5,0.4,0.5,0.4,"第一行',
      '第二行 ""备注"""',
    ].join('\n');
    const items = parseFurnitureCsv(csv);
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('客厅, 主灯');
    expect(items[0].category).toBe('humidifier');
    expect(items[0].notes).toBe('第一行\n第二行 "备注"');
    expect(items[0].position).toEqual([1.5, 2, 3]);

    const exported = furnitureToCsv(items);
    const roundTrip = parseFurnitureCsv(exported);
    expect(roundTrip[0]).toMatchObject({
      id: 'f-1',
      name: '客厅, 主灯',
      category: 'humidifier',
      notes: '第一行\n第二行 "备注"',
    });
  });

  it('imports through the mock import endpoint and exports from persisted server floorplan', async () => {
    const original = await mockBackendTransport.getFloorplan();
    const csv = [
      'id,name,category,roomId,deviceId,x,y,z,rotationY,width,height,depth,notes',
      'import-1,导入加湿器,humidifier,room-living,,0.5,0,0.5,0,0.36,0.42,0.36,CSV 导入',
      'import-2,导入落地灯,light,room-bedroom,,2.1,0,1.2,0,0.5,1.6,0.5,JSON/CSV 均可',
    ].join('\n');
    const imported = await mockBackendTransport.importFurniture(csv, 'csv');
    expect(imported.furniture.some((item) => item.id === 'import-1')).toBe(true);
    const listed = await mockBackendTransport.getFloorplan();
    expect(listed.furniture.find((item) => item.id === 'import-1')?.category).toBe('humidifier');

    const exportedCsv = await mockBackendTransport.exportFurniture('csv');
    expect(exportedCsv).toContain('import-1');
    expect(exportedCsv).toContain('humidifier');
    const exportedJson = JSON.parse(await mockBackendTransport.exportFurniture('json')) as FurnitureItem[];
    expect(exportedJson.some((item) => item.id === 'import-2')).toBe(true);
    await mockBackendTransport.putFloorplan(original);
  });

  it('rejects malformed CSV rows with understandable Chinese errors', () => {
    expect(() => parseFurnitureCsv('id,name\n1,test')).toThrow('缺少必要列');
    expect(() => parseFurnitureCsv([
      'id,name,category,roomId,deviceId,x,y,z,rotationY,width,height,depth,notes',
      'f-1,bad,light,room-living,,0,0,0,0,-1,1,1,',
    ].join('\n'))).toThrow('尺寸必须为正数');
  });
});

describe('Wall snapping, furniture collision and 50-item mode', () => {
  const walls = [
    { id: 'wall-a', start: [-2, 0] as [number, number], end: [2, 0] as [number, number], height: 2.6, thickness: 0.16 },
  ];

  it('snaps to wall endpoints before segments and supports Shift orthogonal alignment', () => {
    const endpoint = snapWallPoint(2.06, 0.04, walls, null, false);
    expect(endpoint.kind).toBe('endpoint');
    expect(endpoint.point).toEqual([2, 0]);
    expect(endpoint.snappedToWallId).toBe('wall-a');

    const segment = snapWallPoint(1.0, 0.08, walls, null, false);
    expect(segment.kind).toBe('segment');
    expect(segment.point[1]).toBe(0);

    const orthogonal = snapWallPoint(1.02, 0.47, walls, [0, 0], true);
    expect(orthogonal.kind).toBe('orthogonal');
    expect(orthogonal.point[1]).toBe(0);
  });

  it('detects rotated footprint collisions and blocks moving furniture into another item', () => {
    const base: FurnitureItem = {
      id: 'sofa',
      name: '沙发',
      category: 'sofa',
      roomId: 'room-living',
      deviceId: null,
      position: [0, 0, 0],
      rotationY: 0,
      dimensions: [2, 0.8, 1],
    };
    const table: FurnitureItem = {
      id: 'table',
      name: '茶几',
      category: 'table',
      roomId: 'room-living',
      deviceId: null,
      position: [0.4, 0, 0.2],
      rotationY: Math.PI / 4,
      dimensions: [0.8, 0.5, 0.8],
    };
    const far: FurnitureItem = { ...table, id: 'far', position: [5, 0, 5] };
    expect(findFurnitureCollision(table, [base])).not.toBeNull();
    expect(findFurnitureCollision(far, [base])).toBeNull();

    useFloorplanStore.setState({
      rooms: [],
      walls: [],
      furniture: [base, far],
      past: [],
      future: [],
      stress50Active: false,
      collisionWarning: null,
      selectedFurnitureId: null,
      selectedWallId: null,
    });
    expect(useFloorplanStore.getState().moveFurniture('far', [0.3, 0, 0.1])).toBe(false);
    expect(useFloorplanStore.getState().collisionWarning).toContain('碰撞');
    expect(useFloorplanStore.getState().furniture.find((item) => item.id === 'far')?.position).toEqual([5, 0, 5]);
  });

  it('creates exactly 50 rendered furniture items in stress mode and restores afterward', () => {
    const starter: FurnitureItem = {
      id: 'sofa',
      name: '沙发',
      category: 'sofa',
      roomId: 'room-living',
      deviceId: null,
      position: [0, 0, 0],
      rotationY: 0,
      dimensions: [2, 0.8, 1],
    };
    useFloorplanStore.setState({ furniture: [starter], past: [], future: [], stress50Active: false });
    useFloorplanStore.getState().toggleStress50();
    expect(useFloorplanStore.getState().furniture).toHaveLength(50);
    useFloorplanStore.getState().toggleStress50();
    expect(useFloorplanStore.getState().furniture).toHaveLength(1);
  });
});
