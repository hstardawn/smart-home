import { create } from 'zustand';
import {
  normalizeRadians,
  roundMeters,
  toCanonicalFloorplanPayload,
} from '../adapters/home3dAdapter';
import { INITIAL_MOCK_FLOORPLAN } from '../mocks/mockBackendTransport';
import { ApiError, apiClient } from '../services/apiClient';
import { toChineseErrorMessage } from '../utils/error';
import { findFurnitureCollision } from '../utils/spatial';
import {
  sanitizeFloorplanPayload,
  type FloorplanDTO,
  type FurnitureCategory,
  type FurnitureItem,
  type RoomDef,
  type WallSegment,
} from '../types/schema';

export type FloorplanEditMode = 'select' | 'draw_wall';
export type SyncStatus = 'idle' | 'loading' | 'saving' | 'saved' | 'error';

export interface SpatialSnapshot {
  rooms: RoomDef[];
  walls: WallSegment[];
  furniture: FurnitureItem[];
}

interface FloorplanState {
  // Authoritative server projection (low-frequency spatial layout)
  schemaVersion: number;
  floorplanVersion: number;
  updatedAt: string | null;
  rooms: RoomDef[];
  walls: WallSegment[];
  furniture: FurnitureItem[];

  // Undo / Redo stacks (transient, capped at MAX_HISTORY)
  past: SpatialSnapshot[];
  future: SpatialSnapshot[];

  // Transient UI state (NEVER persisted to PUT /api/floorplan)
  selectedFurnitureId: string | null;
  selectedWallId: string | null;
  selectedRoomId: string | null;
  editMode: FloorplanEditMode;
  pendingWallStart: [number, number] | null;
  showAllLabels: boolean;
  stress50Active: boolean;
  syncStatus: SyncStatus;
  syncError: string | null;
  collisionWarning: string | null;
  sceneRevision: number;

  // Selection & mode actions
  loadFloorplan: () => Promise<void>;
  clearMemoryCacheAndReload: () => Promise<void>;
  resetToDefaultFloorplan: () => void;
  selectFurniture: (id: string | null) => void;
  selectWall: (wallId: string | null) => void;
  selectRoom: (roomId: string | null) => void;
  clearSelection: () => void;
  setEditMode: (mode: FloorplanEditMode) => void;
  setPendingWallStart: (pt: [number, number] | null) => void;
  cancelWallDrawingStep: () => void;
  setShowAllLabels: (show: boolean) => void;
  toggleStress50: () => void;

  // Undo / Redo & Drag Transaction boundaries
  undo: () => void;
  redo: () => void;
  beginDragTransaction: () => void;
  commitDragTransaction: () => void;

  // Spatial mutations (instant memory update + Undo record + 400ms debounced PUT /api/floorplan)
  addWall: (start: [number, number], end: [number, number]) => WallSegment | null;
  updateWall: (wallId: string, patch: Partial<Omit<WallSegment, 'id'>>) => void;
  deleteWall: (wallId: string) => void;
  addFurniture: (item: Omit<FurnitureItem, 'id'> & { id?: string }) => FurnitureItem;
  updateFurniture: (id: string, patch: Partial<Omit<FurnitureItem, 'id'>>) => void;
  moveFurniture: (id: string, position: [number, number, number], options?: { recordHistory?: boolean }) => boolean;
  rotateFurniture: (id: string, deltaRad: number) => void;
  clearCollisionWarning: () => void;
  deleteFurniture: (id: string) => void;
  deleteSelectedEntity: () => void;
  importFurnitureBatch: (items: FurnitureItem[]) => void;
  createFurnitureRemote: (item: Omit<FurnitureItem, 'id'> & { id?: string }) => Promise<FurnitureItem>;
  updateFurnitureRemote: (id: string, patch: Partial<Omit<FurnitureItem, 'id'>>) => Promise<FurnitureItem>;
  deleteFurnitureRemote: (id: string) => Promise<void>;
  importFurnitureContent: (content: string, format: 'json' | 'csv') => Promise<FloorplanDTO>;
  exportFurnitureContent: (format: 'json' | 'csv') => Promise<string>;
  flushSaveNow: () => Promise<void>;
}

const SAVE_DEBOUNCE_MS = 400;
const MAX_HISTORY = 50;

let saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let preStressFurnitureBackup: FurnitureItem[] | null = null;
let activeDragSnapshot: SpatialSnapshot | null = null;

function cloneSpatialSnapshot(state: Pick<FloorplanState, 'rooms' | 'walls' | 'furniture'>): SpatialSnapshot {
  return {
    rooms: structuredClone(state.rooms),
    walls: structuredClone(state.walls),
    furniture: structuredClone(state.furniture),
  };
}

function snapshotsEqual(a: SpatialSnapshot, b: SpatialSnapshot): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function pushPast(past: SpatialSnapshot[], snap: SpatialSnapshot): SpatialSnapshot[] {
  const next = [...past, snap];
  return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
}

function buildCleanDto(state: FloorplanState): FloorplanDTO {
  const rawDto: FloorplanDTO = {
    schemaVersion: state.schemaVersion,
    floorplanVersion: state.floorplanVersion,
    unit: 'm',
    updatedAt: state.updatedAt ?? undefined,
    rooms: state.rooms,
    walls: state.walls,
    furniture: state.stress50Active && preStressFurnitureBackup ? preStressFurnitureBackup : state.furniture,
  };
  return sanitizeFloorplanPayload(toCanonicalFloorplanPayload(rawDto));
}

function generateStressFurniture(base: FurnitureItem[], targetCount = 50): FurnitureItem[] {
  const result = [...base];
  const categories: FurnitureCategory[] = ['table', 'sofa', 'cabinet', 'appliance', 'other'];
  let idx = 1;
  while (result.length < targetCount) {
    const col = (idx - 1) % 7;
    const row = Math.floor((idx - 1) / 7);
    const x = roundMeters(-4.2 + col * 1.35);
    const z = roundMeters(-2.6 + row * 1.1);
    const cat = categories[idx % categories.length];
    result.push({
      id: `stress-furn-${idx}`,
      name: `压测家具 #${idx}`,
      category: cat,
      roomId: x < 0.6 ? 'room-living' : z < -0.2 ? 'room-study' : 'room-bedroom',
      deviceId: null,
      position: [x, 0, z],
      rotationY: normalizeRadians((idx * Math.PI) / 6),
      dimensions: [0.65, 0.55 + (idx % 3) * 0.22, 0.6],
    });
    idx += 1;
  }
  return result;
}

export const useFloorplanStore = create<FloorplanState>((set, get) => {
  const scheduleDebouncedSave = () => {
    if (get().stress50Active) return;
    if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
    set({ syncStatus: 'saving', syncError: null });
    saveDebounceTimer = setTimeout(() => {
      void get().flushSaveNow();
    }, SAVE_DEBOUNCE_MS);
  };

  return {
    schemaVersion: 1,
    floorplanVersion: 0,
    updatedAt: null,
    rooms: [],
    walls: [],
    furniture: [],

    past: [],
    future: [],

    selectedFurnitureId: null,
    selectedWallId: null,
    selectedRoomId: null,
    editMode: 'select',
    pendingWallStart: null,
    showAllLabels: false,
    stress50Active: false,
    syncStatus: 'idle',
    syncError: null,
    collisionWarning: null,
    sceneRevision: 0,

    async loadFloorplan() {
      set({ syncStatus: 'loading', syncError: null });
      try {
        const dto = await apiClient.getFloorplan();
        const validated = sanitizeFloorplanPayload(dto);
        preStressFurnitureBackup = null;
        activeDragSnapshot = null;
        set((s) => ({
          schemaVersion: validated.schemaVersion,
          floorplanVersion: validated.floorplanVersion,
          updatedAt: validated.updatedAt ?? new Date().toISOString(),
          rooms: validated.rooms,
          walls: validated.walls,
          furniture: validated.furniture,
          past: [],
          future: [],
          stress50Active: false,
          selectedWallId: null,
          selectedRoomId:
            s.selectedRoomId && validated.rooms.some((room) => room.id === s.selectedRoomId)
              ? s.selectedRoomId
              : null,
          selectedFurnitureId:
            s.selectedFurnitureId && validated.furniture.some((f) => f.id === s.selectedFurnitureId)
              ? s.selectedFurnitureId
              : validated.furniture[0]?.id ?? null,
          syncStatus: 'saved',
          syncError: null,
          collisionWarning: null,
          sceneRevision: s.sceneRevision + 1,
        }));
      } catch (err) {
        set({
          syncStatus: 'error',
          syncError: toChineseErrorMessage(err, '加载户型数据失败，请检查网络或数据格式'),
        });
      }
    },

    async clearMemoryCacheAndReload() {
      if (saveDebounceTimer) {
        clearTimeout(saveDebounceTimer);
        saveDebounceTimer = null;
      }
      preStressFurnitureBackup = null;
      activeDragSnapshot = null;
      set((s) => ({
        rooms: [],
        walls: [],
        furniture: [],
        past: [],
        future: [],
        selectedFurnitureId: null,
        selectedWallId: null,
        selectedRoomId: null,
        stress50Active: false,
        floorplanVersion: 0,
        sceneRevision: s.sceneRevision + 1,
      }));
      await get().loadFloorplan();
    },

    resetToDefaultFloorplan() {
      const state = get();
      if (state.stress50Active) return;
      const before = cloneSpatialSnapshot(state);
      const seed = structuredClone(INITIAL_MOCK_FLOORPLAN);
      set((s) => ({
        past: pushPast(s.past, before),
        future: [],
        rooms: seed.rooms,
        walls: seed.walls,
        furniture: seed.furniture,
        selectedWallId: null,
        selectedRoomId: null,
        selectedFurnitureId: seed.furniture[0]?.id ?? null,
        pendingWallStart: null,
        sceneRevision: s.sceneRevision + 1,
      }));
      scheduleDebouncedSave();
    },

    selectFurniture(id) {
      set((s) => {
        const target = id ? s.furniture.find((item) => item.id === id) : null;
        return {
          selectedFurnitureId: id,
          selectedWallId: id ? null : s.selectedWallId,
          selectedRoomId: target?.roomId ?? s.selectedRoomId,
          sceneRevision: s.sceneRevision + 1,
        };
      });
    },

    selectWall(wallId) {
      set((s) => ({
        selectedWallId: wallId,
        selectedFurnitureId: wallId ? null : s.selectedFurnitureId,
        sceneRevision: s.sceneRevision + 1,
      }));
    },

    selectRoom(roomId) {
      set((s) => {
        const validRoomId = roomId && s.rooms.some((room) => room.id === roomId) ? roomId : null;
        if (validRoomId === s.selectedRoomId && (!validRoomId || (!s.selectedFurnitureId && !s.selectedWallId))) {
          return {};
        }
        return {
          selectedRoomId: validRoomId,
          selectedFurnitureId: validRoomId ? null : s.selectedFurnitureId,
          selectedWallId: validRoomId ? null : s.selectedWallId,
          sceneRevision: s.sceneRevision + 1,
        };
      });
    },

    clearSelection() {
      const s = get();
      if (!s.selectedFurnitureId && !s.selectedWallId) return;
      set({
        selectedFurnitureId: null,
        selectedWallId: null,
        sceneRevision: s.sceneRevision + 1,
      });
    },

    setEditMode(mode) {
      set((s) => ({
        editMode: mode,
        pendingWallStart: null,
        sceneRevision: s.sceneRevision + 1,
      }));
    },

    setPendingWallStart(pt) {
      set((s) => ({
        pendingWallStart: pt,
        sceneRevision: s.sceneRevision + 1,
      }));
    },

    cancelWallDrawingStep() {
      const s = get();
      if (s.pendingWallStart) {
        set({ pendingWallStart: null, sceneRevision: s.sceneRevision + 1 });
      } else if (s.editMode === 'draw_wall') {
        set({ editMode: 'select', pendingWallStart: null, sceneRevision: s.sceneRevision + 1 });
      } else {
        get().clearSelection();
      }
    },

    setShowAllLabels(show) {
      set((s) => ({
        showAllLabels: show,
        sceneRevision: s.sceneRevision + 1,
      }));
    },

    toggleStress50() {
      const state = get();
      if (!state.stress50Active) {
        preStressFurnitureBackup = state.furniture;
        set((s) => ({
          stress50Active: true,
          furniture: generateStressFurniture(state.furniture, 50),
          showAllLabels: false,
          sceneRevision: s.sceneRevision + 1,
        }));
      } else {
        const restored = preStressFurnitureBackup ?? state.furniture;
        preStressFurnitureBackup = null;
        set((s) => ({
          stress50Active: false,
          furniture: restored,
          sceneRevision: s.sceneRevision + 1,
        }));
      }
    },

    beginDragTransaction() {
      const s = get();
      if (s.stress50Active) return;
      activeDragSnapshot = cloneSpatialSnapshot(s);
    },

    commitDragTransaction() {
      const s = get();
      if (!activeDragSnapshot) return;
      const current = cloneSpatialSnapshot(s);
      const startSnap = activeDragSnapshot;
      activeDragSnapshot = null;
      if (!snapshotsEqual(startSnap, current)) {
        set({
          past: pushPast(s.past, startSnap),
          future: [],
        });
        scheduleDebouncedSave();
      }
    },

    undo() {
      const s = get();
      if (s.stress50Active || s.past.length === 0) return;
      const previous = s.past[s.past.length - 1];
      const current = cloneSpatialSnapshot(s);
      set({
        past: s.past.slice(0, -1),
        future: [current, ...s.future].slice(0, MAX_HISTORY),
        rooms: structuredClone(previous.rooms),
        walls: structuredClone(previous.walls),
        furniture: structuredClone(previous.furniture),
        selectedFurnitureId:
          s.selectedFurnitureId && previous.furniture.some((f) => f.id === s.selectedFurnitureId)
            ? s.selectedFurnitureId
            : null,
        selectedWallId:
          s.selectedWallId && previous.walls.some((w) => w.id === s.selectedWallId)
            ? s.selectedWallId
            : null,
        pendingWallStart: null,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
    },

    redo() {
      const s = get();
      if (s.stress50Active || s.future.length === 0) return;
      const next = s.future[0];
      const current = cloneSpatialSnapshot(s);
      set({
        past: pushPast(s.past, current),
        future: s.future.slice(1),
        rooms: structuredClone(next.rooms),
        walls: structuredClone(next.walls),
        furniture: structuredClone(next.furniture),
        selectedFurnitureId:
          s.selectedFurnitureId && next.furniture.some((f) => f.id === s.selectedFurnitureId)
            ? s.selectedFurnitureId
            : null,
        selectedWallId:
          s.selectedWallId && next.walls.some((w) => w.id === s.selectedWallId)
            ? s.selectedWallId
            : null,
        pendingWallStart: null,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
    },

    addWall(start, end) {
      const len = Math.hypot(end[0] - start[0], end[1] - start[1]);
      if (len < 0.25) return null;
      const s = get();
      const before = cloneSpatialSnapshot(s);
      const wall: WallSegment = {
        id: `wall-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        start: [roundMeters(start[0]), roundMeters(start[1])],
        end: [roundMeters(end[0]), roundMeters(end[1])],
        height: 2.6,
        thickness: 0.16,
      };
      set({
        past: s.stress50Active ? s.past : pushPast(s.past, before),
        future: [],
        walls: [...s.walls, wall],
        selectedWallId: wall.id,
        selectedFurnitureId: null,
        pendingWallStart: null,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
      return wall;
    },

    updateWall(wallId, patch) {
      const s = get();
      if (!s.walls.some((w) => w.id === wallId)) return;
      const before = cloneSpatialSnapshot(s);
      set({
        past: s.stress50Active ? s.past : pushPast(s.past, before),
        future: [],
        walls: s.walls.map((w) => {
          if (w.id !== wallId) return w;
          return {
            ...w,
            ...patch,
            start: patch.start ? [roundMeters(patch.start[0]), roundMeters(patch.start[1])] : w.start,
            end: patch.end ? [roundMeters(patch.end[0]), roundMeters(patch.end[1])] : w.end,
            height: patch.height !== undefined ? Math.max(0.5, roundMeters(patch.height)) : w.height,
            thickness:
              patch.thickness !== undefined ? Math.max(0.05, roundMeters(patch.thickness)) : w.thickness,
          };
        }),
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
    },

    deleteWall(wallId) {
      const s = get();
      if (!s.walls.some((w) => w.id === wallId)) return;
      const before = cloneSpatialSnapshot(s);
      set({
        past: s.stress50Active ? s.past : pushPast(s.past, before),
        future: [],
        walls: s.walls.filter((w) => w.id !== wallId),
        selectedWallId: s.selectedWallId === wallId ? null : s.selectedWallId,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
    },

    addFurniture(item) {
      const s = get();
      const before = cloneSpatialSnapshot(s);
      const created: FurnitureItem = {
        ...item,
        id: item.id ?? `furn-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        position: [
          roundMeters(item.position[0]),
          roundMeters(item.position[1]),
          roundMeters(item.position[2]),
        ],
        rotationY: normalizeRadians(item.rotationY),
      };
      set({
        past: s.stress50Active ? s.past : pushPast(s.past, before),
        future: [],
        furniture: [...s.furniture, created],
        selectedFurnitureId: created.id,
        selectedWallId: null,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
      return created;
    },

    updateFurniture(id, patch) {
      const s = get();
      const target = s.furniture.find((f) => f.id === id);
      if (!target) return;
      const candidate: FurnitureItem = {
        ...target,
        ...patch,
        position: patch.position
          ? [roundMeters(patch.position[0]), roundMeters(patch.position[1]), roundMeters(patch.position[2])]
          : target.position,
        rotationY: patch.rotationY !== undefined ? normalizeRadians(patch.rotationY) : target.rotationY,
        dimensions: patch.dimensions
          ? [
              Math.max(0.1, roundMeters(patch.dimensions[0])),
              Math.max(0.1, roundMeters(patch.dimensions[1])),
              Math.max(0.1, roundMeters(patch.dimensions[2])),
            ]
          : target.dimensions,
      };
      const spatialChanged = Boolean(patch.position || patch.rotationY !== undefined || patch.dimensions);
      if (spatialChanged) {
        const collision = findFurnitureCollision(candidate, s.furniture);
        if (collision) {
          set({ collisionWarning: `${candidate.name} 与「${collision.name}」重叠，未应用本次调整` });
          return;
        }
      }
      const before = cloneSpatialSnapshot(s);
      set({
        past: s.stress50Active ? s.past : pushPast(s.past, before),
        future: [],
        furniture: s.furniture.map((f) => (f.id === id ? candidate : f)),
        collisionWarning: null,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
    },

    moveFurniture(id, position, options) {
      const recordHistory = options?.recordHistory ?? activeDragSnapshot === null;
      const s = get();
      const target = s.furniture.find((f) => f.id === id);
      if (!target) return false;
      const nextPos: [number, number, number] = [
        roundMeters(position[0]),
        roundMeters(position[1]),
        roundMeters(position[2]),
      ];
      if (
        target.position[0] === nextPos[0] &&
        target.position[1] === nextPos[1] &&
        target.position[2] === nextPos[2]
      ) {
        return true;
      }

      const candidate = { ...target, position: nextPos };
      const collision = findFurnitureCollision(candidate, s.furniture);
      if (collision) {
        set({ collisionWarning: `${target.name} 将与「${collision.name}」碰撞，已保持原位` });
        return false;
      }

      const before = recordHistory && !s.stress50Active ? cloneSpatialSnapshot(s) : null;
      set({
        past: before ? pushPast(s.past, before) : s.past,
        future: before ? [] : s.future,
        furniture: s.furniture.map((f) => (f.id === id ? candidate : f)),
        collisionWarning: null,
        sceneRevision: s.sceneRevision + 1,
      });
      if (recordHistory) scheduleDebouncedSave();
      return true;
    },

    rotateFurniture(id, deltaRad) {
      const s = get();
      const target = s.furniture.find((f) => f.id === id);
      if (!target) return;
      const candidate = { ...target, rotationY: normalizeRadians(target.rotationY + deltaRad) };
      const collision = findFurnitureCollision(candidate, s.furniture);
      if (collision) {
        set({ collisionWarning: `${target.name} 旋转后会与「${collision.name}」碰撞，已阻止旋转` });
        return;
      }
      const before = cloneSpatialSnapshot(s);
      set({
        past: s.stress50Active ? s.past : pushPast(s.past, before),
        future: [],
        furniture: s.furniture.map((f) => (f.id === id ? candidate : f)),
        collisionWarning: null,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
    },

    clearCollisionWarning() {
      set({ collisionWarning: null });
    },

    deleteFurniture(id) {
      const s = get();
      if (!s.furniture.some((f) => f.id === id)) return;
      const before = cloneSpatialSnapshot(s);
      set({
        past: s.stress50Active ? s.past : pushPast(s.past, before),
        future: [],
        furniture: s.furniture.filter((f) => f.id !== id),
        selectedFurnitureId: s.selectedFurnitureId === id ? null : s.selectedFurnitureId,
        collisionWarning: null,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
    },

    deleteSelectedEntity() {
      const s = get();
      if (s.selectedWallId) {
        get().deleteWall(s.selectedWallId);
      } else if (s.selectedFurnitureId) {
        get().deleteFurniture(s.selectedFurnitureId);
      }
    },

    importFurnitureBatch(items) {
      const s = get();
      const before = cloneSpatialSnapshot(s);
      const existingMap = new Map(s.furniture.map((f) => [f.id, f]));
      items.forEach((item) => existingMap.set(item.id, item));
      set({
        past: s.stress50Active ? s.past : pushPast(s.past, before),
        future: [],
        furniture: Array.from(existingMap.values()),
        collisionWarning: null,
        sceneRevision: s.sceneRevision + 1,
      });
      scheduleDebouncedSave();
    },

    async createFurnitureRemote(item) {
      const created: FurnitureItem = {
        ...item,
        id: item.id ?? `furn-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        position: [
          roundMeters(item.position[0]),
          roundMeters(item.position[1]),
          roundMeters(item.position[2]),
        ],
        rotationY: normalizeRadians(item.rotationY),
      };
      set({ syncStatus: 'saving', syncError: null });
      try {
        const saved = await apiClient.createFurniture(created);
        const s = get();
        const before = cloneSpatialSnapshot(s);
        set({
          past: s.stress50Active ? s.past : pushPast(s.past, before),
          future: [],
          furniture: [...s.furniture.filter((entry) => entry.id !== saved.id), saved],
          selectedFurnitureId: saved.id,
          selectedWallId: null,
          collisionWarning: null,
          syncStatus: 'saved',
          syncError: null,
          sceneRevision: s.sceneRevision + 1,
        });
        return saved;
      } catch (err) {
        const message = toChineseErrorMessage(err, '新增家具失败');
        set({ syncStatus: 'error', syncError: message });
        throw new Error(message);
      }
    },

    async updateFurnitureRemote(id, patch) {
      const s = get();
      const target = s.furniture.find((item) => item.id === id);
      if (!target) throw new Error('未找到要编辑的家具');
      const candidate: FurnitureItem = {
        ...target,
        ...patch,
        position: patch.position
          ? [roundMeters(patch.position[0]), roundMeters(patch.position[1]), roundMeters(patch.position[2])]
          : target.position,
        rotationY: patch.rotationY !== undefined ? normalizeRadians(patch.rotationY) : target.rotationY,
        dimensions: patch.dimensions
          ? [
              Math.max(0.1, roundMeters(patch.dimensions[0])),
              Math.max(0.1, roundMeters(patch.dimensions[1])),
              Math.max(0.1, roundMeters(patch.dimensions[2])),
            ]
          : target.dimensions,
      };
      const spatialChanged = Boolean(patch.position || patch.rotationY !== undefined || patch.dimensions);
      if (spatialChanged) {
        const collision = findFurnitureCollision(candidate, s.furniture);
        if (collision) {
          const message = `${candidate.name} 与「${collision.name}」重叠，未保存本次空间调整`;
          set({ collisionWarning: message, syncStatus: 'error', syncError: message });
          throw new Error(message);
        }
      }
      set({ syncStatus: 'saving', syncError: null });
      try {
        const saved = await apiClient.updateFurniture(id, candidate);
        const latest = get();
        const before = cloneSpatialSnapshot(latest);
        set({
          past: latest.stress50Active ? latest.past : pushPast(latest.past, before),
          future: [],
          furniture: latest.furniture.map((item) => (item.id === id ? saved : item)),
          collisionWarning: null,
          syncStatus: 'saved',
          syncError: null,
          sceneRevision: latest.sceneRevision + 1,
        });
        return saved;
      } catch (err) {
        const message = toChineseErrorMessage(err, '保存家具修改失败');
        set({ syncStatus: 'error', syncError: message });
        throw new Error(message);
      }
    },

    async deleteFurnitureRemote(id) {
      set({ syncStatus: 'saving', syncError: null });
      try {
        await apiClient.deleteFurniture(id);
        const s = get();
        const target = s.furniture.find((item) => item.id === id);
        if (target) {
          const before = cloneSpatialSnapshot(s);
          set({
            past: s.stress50Active ? s.past : pushPast(s.past, before),
            future: [],
            furniture: s.furniture.filter((item) => item.id !== id),
            selectedFurnitureId: s.selectedFurnitureId === id ? null : s.selectedFurnitureId,
            collisionWarning: null,
            syncStatus: 'saved',
            syncError: null,
            sceneRevision: s.sceneRevision + 1,
          });
        }
      } catch (err) {
        const message = toChineseErrorMessage(err, '删除家具失败');
        set({ syncStatus: 'error', syncError: message });
        throw new Error(message);
      }
    },

    async importFurnitureContent(content, format) {
      set({ syncStatus: 'saving', syncError: null });
      try {
        const imported = await apiClient.importFurniture(content, format);
        await get().loadFloorplan();
        return imported;
      } catch (err) {
        const message = toChineseErrorMessage(err, '导入家具失败，请检查文件格式');
        set({ syncStatus: 'error', syncError: message });
        throw new Error(message);
      }
    },

    async exportFurnitureContent(format) {
      try {
        return await apiClient.exportFurniture(format);
      } catch (err) {
        const message = toChineseErrorMessage(err, '导出家具失败');
        set({ syncError: message });
        throw new Error(message);
      }
    },

    async flushSaveNow() {
      if (saveDebounceTimer) {
        clearTimeout(saveDebounceTimer);
        saveDebounceTimer = null;
      }
      set({ syncStatus: 'saving', syncError: null });
      try {
        const payload = buildCleanDto(get());
        const saved = await apiClient.putFloorplan(payload);
        set({
          floorplanVersion: saved.floorplanVersion,
          updatedAt: saved.updatedAt ?? new Date().toISOString(),
          syncStatus: 'saved',
          syncError: null,
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          await get().loadFloorplan();
          set({
            syncStatus: 'error',
            syncError: '户型已被其他窗口更新，已载入最新版本，请重做刚才的修改',
          });
          return;
        }
        set({
          syncStatus: 'error',
          syncError: toChineseErrorMessage(err, '保存户型失败，请检查网络后重试'),
        });
      }
    },
  };
});
