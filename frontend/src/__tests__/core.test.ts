import { describe, expect, it } from 'vitest';
import {
  canonicalToThreeTransform,
  fromHome3DRawFurniture,
  HOME3D_LEGACY_CM_PROFILE,
  threeTransformToCanonical,
  toHome3DRawFurniture,
} from '../adapters/home3dAdapter';
import { useDeviceStore } from '../stores/useDeviceStore';
import { useFloorplanStore } from '../stores/useFloorplanStore';
import { useThemeStore } from '../stores/useThemeStore';
import { sanitizeFloorplanPayload, type DeviceDTO } from '../types/schema';
import { shouldShowDemoAccounts } from '../components/auth/demoMode';

describe('Floorplan Spatial Editing: Wall Deletion, Undo/Redo & Drag Transactions', () => {
  it('supports adding, selecting, updating, and deleting walls with full Undo/Redo', () => {
    useFloorplanStore.setState({
      rooms: [],
      walls: [{ id: 'w-init', start: [-2, 0], end: [2, 0], height: 2.6, thickness: 0.16 }],
      furniture: [
        {
          id: 'f-1',
          name: '客厅主灯',
          category: 'light',
          roomId: 'room-living',
          deviceId: null,
          position: [0, 2.25, 0],
          rotationY: 0,
          dimensions: [0.6, 0.2, 0.6],
        },
      ],
      past: [],
      future: [],
      selectedFurnitureId: 'f-1',
      selectedWallId: null,
      editMode: 'draw_wall',
      pendingWallStart: [0, 0],
      stress50Active: false,
    });

    // 1. Cancel wall drawing step clears pending start first, then exits draw_wall
    useFloorplanStore.getState().cancelWallDrawingStep();
    expect(useFloorplanStore.getState().pendingWallStart).toBeNull();
    expect(useFloorplanStore.getState().editMode).toBe('draw_wall');
    useFloorplanStore.getState().cancelWallDrawingStep();
    expect(useFloorplanStore.getState().editMode).toBe('select');

    // 2. Add a new wall -> selects new wall and clears selectedFurnitureId
    const added = useFloorplanStore.getState().addWall([0, 0], [0, 2.5]);
    expect(added).not.toBeNull();
    expect(useFloorplanStore.getState().walls).toHaveLength(2);
    expect(useFloorplanStore.getState().selectedWallId).toBe(added!.id);
    expect(useFloorplanStore.getState().selectedFurnitureId).toBeNull();

    // 3. Delete selected wall via deleteSelectedEntity
    useFloorplanStore.getState().deleteSelectedEntity();
    expect(useFloorplanStore.getState().walls).toHaveLength(1);
    expect(useFloorplanStore.getState().selectedWallId).toBeNull();

    // 4. Undo restores the deleted wall; second Undo removes the added wall
    useFloorplanStore.getState().undo();
    expect(useFloorplanStore.getState().walls).toHaveLength(2);
    useFloorplanStore.getState().undo();
    expect(useFloorplanStore.getState().walls).toHaveLength(1);

    // 5. Redo brings the added wall back
    useFloorplanStore.getState().redo();
    expect(useFloorplanStore.getState().walls).toHaveLength(2);
  });

  it('batches multi-frame continuous 3D drag into a single atomic Undo step', () => {
    useFloorplanStore.setState({
      rooms: [],
      walls: [],
      furniture: [
        {
          id: 'f-sofa',
          name: '原木三人沙发',
          category: 'sofa',
          roomId: 'room-living',
          deviceId: null,
          position: [-2, 0, 1.5],
          rotationY: 0,
          dimensions: [2.3, 0.8, 0.9],
        },
      ],
      past: [],
      future: [],
      selectedFurnitureId: 'f-sofa',
      selectedWallId: null,
      stress50Active: false,
    });

    useFloorplanStore.getState().beginDragTransaction();
    for (let step = 1; step <= 12; step += 1) {
      useFloorplanStore
        .getState()
        .moveFurniture('f-sofa', [-2 + step * 0.25, 0, 1.5], { recordHistory: false });
    }
    useFloorplanStore.getState().commitDragTransaction();

    expect(useFloorplanStore.getState().furniture[0].position).toEqual([1, 0, 1.5]);
    expect(useFloorplanStore.getState().past).toHaveLength(1);

    // Single Undo restores all the way back to initial pre-drag coordinate [-2, 0, 1.5]
    useFloorplanStore.getState().undo();
    expect(useFloorplanStore.getState().furniture[0].position).toEqual([-2, 0, 1.5]);

    // Single Redo restores final post-drag coordinate [1, 0, 1.5]
    useFloorplanStore.getState().redo();
    expect(useFloorplanStore.getState().furniture[0].position).toEqual([1, 0, 1.5]);
  });
});

describe('Theme & Workspace Mode Store', () => {
  it('defaults to Day Mode and View & Control mode, and toggles cleanly to Night Mode', () => {
    expect(useThemeStore.getState().theme).toBe('day');
    expect(useThemeStore.getState().workspaceMode).toBe('control');
    useThemeStore.getState().toggleTheme();
    expect(useThemeStore.getState().theme).toBe('night');
    useThemeStore.getState().setTheme('day');
    expect(useThemeStore.getState().theme).toBe('day');
  });
});

describe('Home3D Coordinate & Unit Adapter', () => {
  it('round-trips legacy cm/deg/invertZ furniture accurately into canonical meters/rad', () => {
    const raw = {
      id: 'f-1',
      name: '测试灯具',
      category: 'light' as const,
      roomId: 'room-living',
      deviceId: 'dev-1',
      x: 250,
      y: 240,
      z: -150,
      rotation: 90,
      width: 80,
      height: 15,
      depth: 80,
    };

    const canonical = fromHome3DRawFurniture(raw, HOME3D_LEGACY_CM_PROFILE);
    expect(canonical.position).toEqual([2.5, 2.4, 1.5]);
    expect(canonical.dimensions).toEqual([0.8, 0.15, 0.8]);
    expect(canonical.rotationY).toBeCloseTo(-Math.PI / 2, 5);

    const back = toHome3DRawFurniture(canonical, HOME3D_LEGACY_CM_PROFILE);
    expect(back.x).toBe(250);
    expect(back.y).toBe(240);
    expect(back.z).toBe(-150);
    expect(back.rotation).toBe(90);
  });

  it('converts canonical floor-anchored coordinates to Three.js center transform and back', () => {
    const item = {
      id: 'f-sofa',
      name: '沙发',
      category: 'sofa' as const,
      roomId: 'room-living',
      deviceId: null,
      position: [-2, 0, 1.8] as [number, number, number],
      rotationY: Math.PI / 4,
      dimensions: [2.4, 0.8, 0.9] as [number, number, number],
    };

    const threeT = canonicalToThreeTransform(item);
    expect(threeT.position).toEqual([-2, 0.4, 1.8]);
    const restored = threeTransformToCanonical(threeT.position, threeT.rotation[1], threeT.dimensions);
    expect(restored.position).toEqual([-2, 0, 1.8]);
    expect(restored.rotationY).toBeCloseTo(Math.PI / 4, 5);
  });
});

describe('Floorplan Zod Runtime Sanitization', () => {
  it('strips transient UI selection fields and rejects non-finite coordinates', () => {
    const dirtyServerPayload = {
      schemaVersion: 1,
      floorplanVersion: 3,
      unit: 'm',
      selectedFurnitureId: 'f-1',
      isDragging: true,
      rooms: [],
      walls: [],
      furniture: [
        {
          id: 'f-1',
          name: '吸顶灯',
          category: 'light',
          roomId: 'room-1',
          position: [1, 2.5, 0],
          rotationY: 0,
          dimensions: [0.6, 0.12, 0.6],
          isSelected: true,
          isHovered: true,
        },
      ],
    };

    const clean = sanitizeFloorplanPayload(dirtyServerPayload);
    expect('selectedFurnitureId' in clean).toBe(false);
    expect('isSelected' in clean.furniture[0]).toBe(false);

    expect(() =>
      sanitizeFloorplanPayload({
        ...dirtyServerPayload,
        furniture: [
          {
            ...dirtyServerPayload.furniture[0],
            position: [Number.NaN, 0, 0],
          },
        ],
      })
    ).toThrow();
  });
});

describe('Device Store WS stateVersion & Snapshot Buffer Replay', () => {
  const sampleDevice: DeviceDTO = {
    deviceId: 'dev-light-1',
    name: '客厅灯',
    deviceType: 'smart_light',
    roomId: 'room-living',
    online: true,
    stateVersion: 10,
    updatedAt: '2026-12-07T06:00:00.000Z',
    state: { power: false, brightness: 40 },
    capabilities: [{ key: 'power', label: '开关', type: 'boolean', writable: true }],
    manualOverrides: [],
  };

  it('buffers in-flight WS deltas during snapshot sync, replays newer ones, and discards stale versions', () => {
    useDeviceStore.setState({
      devicesById: {},
      deviceIds: [],
      snapshotVersion: 0,
      isSyncingSnapshot: false,
      bufferedDeltas: [],
      droppedStaleCount: 0,
      replayedDeltaCount: 0,
    });

    const store = useDeviceStore.getState();
    store.beginSnapshotSync();

    // Arriving during snapshot fetch: v9 (stale vs snapshot v10), v12 & v11 (out-of-order newer)
    expect(
      useDeviceStore.getState().ingestWsDelta({
        type: 'device_state_delta',
        deviceId: 'dev-light-1',
        stateVersion: 9,
        updatedAt: '2026-12-07T06:00:01.000Z',
        patch: { brightness: 10 },
      })
    ).toBe('buffered');

    expect(
      useDeviceStore.getState().ingestWsDelta({
        type: 'device_state_delta',
        deviceId: 'dev-light-1',
        stateVersion: 12,
        updatedAt: '2026-12-07T06:00:03.000Z',
        patch: { brightness: 95 },
      })
    ).toBe('buffered');

    expect(
      useDeviceStore.getState().ingestWsDelta({
        type: 'device_state_delta',
        deviceId: 'dev-light-1',
        stateVersion: 11,
        updatedAt: '2026-12-07T06:00:02.000Z',
        patch: { power: true, brightness: 60 },
      })
    ).toBe('buffered');

    // Commit snapshot v10 -> should replay v11 then v12, leaving power=true & brightness=95
    useDeviceStore.getState().commitSnapshot({
      snapshotVersion: 10,
      generatedAt: '2026-12-07T06:00:00.500Z',
      devices: [sampleDevice],
    });

    const after = useDeviceStore.getState();
    expect(after.devicesById['dev-light-1'].stateVersion).toBe(12);
    expect(after.devicesById['dev-light-1'].state.power).toBe(true);
    expect(after.devicesById['dev-light-1'].state.brightness).toBe(95);
    expect(after.replayedDeltaCount).toBe(2);
    expect(after.droppedStaleCount).toBe(1);

    // Live stale delta v11 must be discarded
    const liveRes = useDeviceStore.getState().ingestWsDelta({
      type: 'device_state_delta',
      deviceId: 'dev-light-1',
      stateVersion: 11,
      updatedAt: '2026-12-07T06:00:04.000Z',
      patch: { brightness: 5 },
    });
    expect(liveRes).toBe('dropped_stale');
    expect(useDeviceStore.getState().devicesById['dev-light-1'].state.brightness).toBe(95);
  });
});

describe('Login demo affordance', () => {
  it('only shows demo credentials when explicitly requested', () => {
    expect(shouldShowDemoAccounts('')).toBe(false);
    expect(shouldShowDemoAccounts('?debug=1')).toBe(false);
    expect(shouldShowDemoAccounts('?demo=1')).toBe(true);
  });
});
