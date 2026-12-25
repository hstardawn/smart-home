import { describe, expect, it } from 'vitest';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import type { EnvironmentReading, FurnitureItem, RoomDef, WallSegment } from '../../types/schema';
import { furnitureToCsv, parseFurnitureCsv } from '../../utils/furnitureCsv';
import {
  auditFloorplanSpatial,
  computeExteriorWindowSpans,
  computeRoomFocusPose,
  getFloorplanBounds,
  roomContainsFurniture,
  summarizeRoomDevices,
  summarizeRoomEnvironment,
} from '../../utils/spatial';

const livingRoom: RoomDef = {
  id: 'room-living',
  name: '客厅',
  color: '#dec5a4',
  bounds: { minX: -2, maxX: 2, minZ: -2, maxZ: 2 },
};

const bedroom: RoomDef = {
  id: 'room-bedroom',
  name: '主卧',
  color: '#d6ba96',
  bounds: { minX: 2, maxX: 5, minZ: -2, maxZ: 2 },
};

function furniture(overrides: Partial<FurnitureItem>): FurnitureItem {
  return {
    id: 'f-1',
    name: '沙发',
    category: 'sofa',
    roomId: 'room-living',
    deviceId: null,
    position: [0, 0, 0],
    rotationY: 0,
    dimensions: [1, 0.8, 0.8],
    ...overrides,
  };
}

describe('Scene V2 room focus and real environment summaries', () => {
  it('selects rooms and keeps room focus synchronized with furniture selection', () => {
    const item = furniture({ id: 'f-sofa', roomId: 'room-living' });
    useFloorplanStore.setState({
      rooms: [livingRoom, bedroom],
      walls: [],
      furniture: [item],
      selectedRoomId: null,
      selectedFurnitureId: null,
      selectedWallId: null,
      sceneRevision: 0,
    });

    useFloorplanStore.getState().selectRoom('room-living');
    expect(useFloorplanStore.getState().selectedRoomId).toBe('room-living');

    useFloorplanStore.getState().selectFurniture('f-sofa');
    expect(useFloorplanStore.getState().selectedRoomId).toBe('room-living');

    useFloorplanStore.getState().selectRoom('missing-room');
    expect(useFloorplanStore.getState().selectedRoomId).toBeNull();
  });

  it('averages only real online readings and never invents missing environment data', () => {
    const readings: EnvironmentReading[] = [
      { roomId: 'room-living', temperature: 24.2, humidity: 50, illuminance: 100, occupancy: false, sensorOnline: true },
      { roomId: 'room-living', temperature: 25.4, humidity: 54, illuminance: 120, occupancy: true, sensorOnline: true },
      { roomId: 'room-bedroom', temperature: 23, humidity: 45, illuminance: 0, occupancy: true, sensorOnline: false },
    ];

    expect(summarizeRoomEnvironment(readings, 'room-living')).toEqual({
      readingCount: 2,
      onlineCount: 2,
      temperature: 24.8,
      humidity: 52,
      occupied: true,
    });
    expect(summarizeRoomEnvironment(readings, 'room-bedroom')).toMatchObject({
      onlineCount: 0,
      temperature: null,
      humidity: null,
      occupied: null,
    });
    expect(summarizeRoomEnvironment([], 'room-living')).toBeNull();
  });

  it('summarizes real device online and active states for a room', () => {
    const summary = summarizeRoomDevices({
      light: {
        deviceId: 'light', name: '灯', deviceType: 'light', roomId: 'room-living', online: true,
        stateVersion: 1, updatedAt: '2026-12-24T00:00:00Z', state: { power: true },
        capabilities: [], manualOverrides: [],
      },
      curtain: {
        deviceId: 'curtain', name: '帘', deviceType: 'curtain', roomId: 'room-living', online: true,
        stateVersion: 1, updatedAt: '2026-12-24T00:00:00Z', state: { openness: 40 },
        capabilities: [], manualOverrides: [],
      },
      offline: {
        deviceId: 'offline', name: '离线', deviceType: 'ac', roomId: 'room-living', online: false,
        stateVersion: 1, updatedAt: '2026-12-24T00:00:00Z', state: { power: true },
        capabilities: [], manualOverrides: [],
      },
    }, 'room-living');
    expect(summary).toEqual({ total: 3, online: 2, active: 2 });
  });
});

describe('Scene V2 geometry, camera and spatial audit helpers', () => {
  it('computes room focus poses from bounds in both projections', () => {
    const pose2d = computeRoomFocusPose(livingRoom.bounds, '2d');
    expect(pose2d.target).toEqual([0, 0, 0]);
    expect(pose2d.position[0]).toBe(0);
    expect(pose2d.position[1]).toBeGreaterThan(5);
    expect(pose2d.position[2]).toBeCloseTo(0.01, 5);

    const pose3d = computeRoomFocusPose(livingRoom.bounds, '3d');
    expect(pose3d.target).toEqual([0, 0.55, 0]);
    expect(pose3d.position[1]).toBeGreaterThan(pose3d.target[1]);
  });

  it('uses rotated furniture corners for boundary checks', () => {
    const inside = furniture({ position: [1.4, 0, 0], rotationY: Math.PI / 4, dimensions: [0.8, 0.8, 0.8] });
    const outside = furniture({ id: 'outside', position: [1.9, 0, 0], rotationY: Math.PI / 4, dimensions: [0.8, 0.8, 0.8] });
    expect(roomContainsFurniture(livingRoom, inside)).toBe(true);
    expect(roomContainsFurniture(livingRoom, outside)).toBe(false);
  });

  it('reports out-of-bounds, overlap and short-wall issues without mutating geometry', () => {
    const walls: WallSegment[] = [
      { id: 'short', start: [0, 0], end: [0.1, 0], height: 2.6, thickness: 0.16 },
    ];
    const items = [
      furniture({ id: 'a', position: [0, 0, 0] }),
      furniture({ id: 'b', position: [0.3, 0, 0.1] }),
      furniture({ id: 'outside', position: [2.8, 0, 0] }),
    ];
    const before = JSON.stringify({ walls, items });
    const issues = auditFloorplanSpatial([livingRoom], walls, items);
    expect(issues.map((issue) => issue.kind)).toEqual(expect.arrayContaining(['wall_too_short', 'out_of_bounds', 'overlap']));
    expect(issues.find((issue) => issue.kind === 'overlap')?.entityIds).toEqual(['a', 'b']);
    expect(JSON.stringify({ walls, items })).toBe(before);
  });

  it('places glazing spans only on exterior walls and preserves source wall data', () => {
    const bounds = getFloorplanBounds([livingRoom, bedroom], []);
    const exterior: WallSegment = { id: 'north', start: [-2, -2], end: [5, -2], height: 2.6, thickness: 0.16 };
    const interior: WallSegment = { id: 'mid', start: [0, -1], end: [0, 1], height: 2.6, thickness: 0.14 };
    const snapshot = JSON.stringify(exterior);
    const spans = computeExteriorWindowSpans(exterior, bounds);
    expect(spans.length).toBe(1);
    expect(spans[0].width).toBeGreaterThanOrEqual(1.05);
    expect(computeExteriorWindowSpans(interior, bounds)).toEqual([]);
    expect(JSON.stringify(exterior)).toBe(snapshot);
  });
});

describe('Scene V2 furniture interchange compatibility', () => {
  it('round-trips 20 exported records through CSV without losing categories or transforms', () => {
    const records = Array.from({ length: 20 }, (_, index) => furniture({
      id: `batch-${index + 1}`,
      name: `家具 ${index + 1}`,
      category: index % 2 === 0 ? 'sofa' : 'table',
      position: [round(index / 10), 0, index % 4],
      rotationY: index * 0.15,
      dimensions: [1 + index * 0.02, 0.7, 0.8],
      notes: `第 ${index + 1} 条`,
    }));
    const parsed = parseFurnitureCsv(furnitureToCsv(records));
    expect(parsed).toHaveLength(20);
    expect(parsed[19]).toMatchObject({
      id: 'batch-20',
      category: 'table',
      roomId: 'room-living',
    });
    expect(parsed[7].position[0]).toBeCloseTo(0.7, 6);
    expect(parsed[7].rotationY).toBeCloseTo(1.05, 6);
  });
});

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
