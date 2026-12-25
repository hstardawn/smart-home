import type {
  DeviceDTO,
  EnvironmentReading,
  FurnitureItem,
  RoomDef,
  WallSegment,
} from '../types/schema';

export type WallSnapKind = 'endpoint' | 'segment' | 'orthogonal' | 'grid';

export interface WallSnapResult {
  point: [number, number];
  kind: WallSnapKind;
  snappedToWallId?: string;
}

const BOUNDS = { minX: -4.8, maxX: 4.8, minZ: -3.4, maxZ: 3.4 };

export interface PlanBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface CameraFocusPose {
  target: [number, number, number];
  position: [number, number, number];
}

export interface RoomEnvironmentSummary {
  readingCount: number;
  onlineCount: number;
  temperature: number | null;
  humidity: number | null;
  occupied: boolean | null;
}

export interface RoomDeviceSummary {
  total: number;
  online: number;
  active: number;
}

export type SpatialIssueKind = 'out_of_bounds' | 'overlap' | 'wall_too_short';

export interface SpatialIssue {
  id: string;
  kind: SpatialIssueKind;
  entityType: 'furniture' | 'wall';
  entityIds: string[];
  roomId: string | null;
  label: string;
  position: [number, number, number];
}

function clampPoint(x: number, z: number): [number, number] {
  return [
    Math.max(BOUNDS.minX, Math.min(BOUNDS.maxX, x)),
    Math.max(BOUNDS.minZ, Math.min(BOUNDS.maxZ, z)),
  ];
}

/**
 * Snaps wall points to existing endpoints first, then wall segments, 0.1m grid,
 * and Shift-constrained orthogonal axes.
 */
export function snapWallPoint(
  rawX: number,
  rawZ: number,
  walls: WallSegment[],
  pendingStart: [number, number] | null,
  shiftKey = false,
  threshold = 0.24
): WallSnapResult {
  let bestEndpoint: { x: number; z: number; dist: number; wallId: string } | null = null;
  for (const wall of walls) {
    for (const endpoint of [wall.start, wall.end]) {
      const dist = Math.hypot(endpoint[0] - rawX, endpoint[1] - rawZ);
      if (dist <= threshold && (!bestEndpoint || dist < bestEndpoint.dist)) {
        bestEndpoint = { x: endpoint[0], z: endpoint[1], dist, wallId: wall.id };
      }
    }
  }
  if (bestEndpoint) {
    return {
      point: clampPoint(bestEndpoint.x, bestEndpoint.z),
      kind: 'endpoint',
      snappedToWallId: bestEndpoint.wallId,
    };
  }

  let bestSegment: { x: number; z: number; dist: number; wallId: string } | null = null;
  for (const wall of walls) {
    const dx = wall.end[0] - wall.start[0];
    const dz = wall.end[1] - wall.start[1];
    const lengthSq = dx * dx + dz * dz;
    if (lengthSq < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((rawX - wall.start[0]) * dx + (rawZ - wall.start[1]) * dz) / lengthSq));
    const px = wall.start[0] + t * dx;
    const pz = wall.start[1] + t * dz;
    const dist = Math.hypot(px - rawX, pz - rawZ);
    if (dist <= threshold && (!bestSegment || dist < bestSegment.dist)) {
      bestSegment = { x: px, z: pz, dist, wallId: wall.id };
    }
  }
  if (bestSegment) {
    return {
      point: clampPoint(bestSegment.x, bestSegment.z),
      kind: 'segment',
      snappedToWallId: bestSegment.wallId,
    };
  }

  let sx = Math.round(rawX * 10) / 10;
  let sz = Math.round(rawZ * 10) / 10;
  let kind: WallSnapKind = 'grid';
  if (shiftKey && pendingStart) {
    if (Math.abs(sx - pendingStart[0]) < Math.abs(sz - pendingStart[1])) {
      sx = pendingStart[0];
    } else {
      sz = pendingStart[1];
    }
    kind = 'orthogonal';
  }
  return { point: clampPoint(sx, sz), kind };
}

interface Footprint {
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
  cos: number;
  sin: number;
}

function footprintOf(item: FurnitureItem): Footprint {
  return {
    cx: item.position[0],
    cz: item.position[2],
    halfW: item.dimensions[0] * 0.5,
    halfD: item.dimensions[2] * 0.5,
    cos: Math.cos(item.rotationY),
    sin: Math.sin(item.rotationY),
  };
}

function projectRadius(fp: Footprint, axisX: number, axisZ: number): number {
  // Local X axis is (cos, -sin), local Z axis is (sin, cos) in XZ.
  const axisDotX = Math.abs(axisX * fp.cos + axisZ * -fp.sin);
  const axisDotZ = Math.abs(axisX * fp.sin + axisZ * fp.cos);
  return fp.halfW * axisDotX + fp.halfD * axisDotZ;
}

function rectanglesOverlap(a: Footprint, b: Footprint): boolean {
  const dx = b.cx - a.cx;
  const dz = b.cz - a.cz;
  const axes: Array<[number, number]> = [
    [a.cos, -a.sin],
    [a.sin, a.cos],
    [b.cos, -b.sin],
    [b.sin, b.cos],
  ];
  for (const [ax, az] of axes) {
    const distance = Math.abs(dx * ax + dz * az);
    if (distance >= projectRadius(a, ax, az) + projectRadius(b, ax, az) - 0.015) {
      return false;
    }
  }
  return true;
}

export function furnitureCollides(a: FurnitureItem, b: FurnitureItem): boolean {
  if (a.id === b.id) return false;
  const aBottom = a.position[1];
  const bBottom = b.position[1];
  const aTop = aBottom + a.dimensions[1];
  const bTop = bBottom + b.dimensions[1];
  if (Math.min(aTop, bTop) - Math.max(aBottom, bBottom) <= 0.03) return false;
  return rectanglesOverlap(footprintOf(a), footprintOf(b));
}

export function findFurnitureCollision(
  candidate: FurnitureItem,
  furniture: FurnitureItem[]
): FurnitureItem | null {
  for (const other of furniture) {
    if (furnitureCollides(candidate, other)) return other;
  }
  return null;
}

export function findOpenFurniturePosition(
  seed: FurnitureItem,
  furniture: FurnitureItem[],
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  step = 0.55
): [number, number, number] {
  const marginX = Math.min(seed.dimensions[0] * 0.5 + 0.1, Math.max(0.1, (bounds.maxX - bounds.minX) * 0.2));
  const marginZ = Math.min(seed.dimensions[2] * 0.5 + 0.1, Math.max(0.1, (bounds.maxZ - bounds.minZ) * 0.2));
  for (let z = bounds.minZ + marginZ; z <= bounds.maxZ - marginZ + 1e-6; z += step) {
    for (let x = bounds.minX + marginX; x <= bounds.maxX - marginX + 1e-6; x += step) {
      const candidate = { ...seed, position: [Math.round(x * 100) / 100, seed.position[1], Math.round(z * 100) / 100] as [number, number, number] };
      if (!findFurnitureCollision(candidate, furniture)) return candidate.position;
    }
  }
  return seed.position;
}

/** Axis-aligned floor bounds derived from real rooms, falling back to wall endpoints. */
export function getFloorplanBounds(rooms: RoomDef[], walls: WallSegment[]): PlanBounds & { width: number; depth: number } {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const room of rooms) {
    minX = Math.min(minX, room.bounds.minX);
    maxX = Math.max(maxX, room.bounds.maxX);
    minZ = Math.min(minZ, room.bounds.minZ);
    maxZ = Math.max(maxZ, room.bounds.maxZ);
  }
  if (!Number.isFinite(minX)) {
    for (const wall of walls) {
      for (const [x, z] of [wall.start, wall.end]) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: -4.8, maxX: 4.8, minZ: -3.4, maxZ: 3.4, width: 9.6, depth: 6.8 };
  }
  return { minX, maxX, minZ, maxZ, width: maxX - minX, depth: maxZ - minZ };
}

export function findRoomAtPoint(rooms: RoomDef[], x: number, z: number): RoomDef | null {
  let matched: RoomDef | null = null;
  let matchedArea = Number.POSITIVE_INFINITY;
  for (const room of rooms) {
    const { minX, maxX, minZ, maxZ } = room.bounds;
    if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) {
      const area = (maxX - minX) * (maxZ - minZ);
      if (area < matchedArea) {
        matched = room;
        matchedArea = area;
      }
    }
  }
  return matched;
}

/** Four world-space corners of a rotated furniture footprint in the XZ plane. */
export function furnitureFootprintCorners(item: FurnitureItem): Array<[number, number]> {
  const halfW = item.dimensions[0] * 0.5;
  const halfD = item.dimensions[2] * 0.5;
  const cos = Math.cos(item.rotationY);
  const sin = Math.sin(item.rotationY);
  const cx = item.position[0];
  const cz = item.position[2];
  const localCorners: Array<[number, number]> = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ];
  return localCorners.map(([lx, lz]) => [
    cx + lx * cos + lz * sin,
    cz - lx * sin + lz * cos,
  ]);
}

export function roomContainsFurniture(room: RoomDef, item: FurnitureItem, tolerance = 0.03): boolean {
  return furnitureFootprintCorners(item).every(([x, z]) => (
    x >= room.bounds.minX - tolerance &&
    x <= room.bounds.maxX + tolerance &&
    z >= room.bounds.minZ - tolerance &&
    z <= room.bounds.maxZ + tolerance
  ));
}

/** Average real sensor readings for one room. Returns null when no reading exists. */
export function summarizeRoomEnvironment(
  readings: EnvironmentReading[],
  roomId: string
): RoomEnvironmentSummary | null {
  const scoped = readings.filter((reading) => reading.roomId === roomId);
  if (scoped.length === 0) return null;

  const online = scoped.filter((reading) => reading.sensorOnline && Number.isFinite(reading.temperature) && Number.isFinite(reading.humidity));
  const average = (values: number[]) => values.length === 0
    ? null
    : Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;

  return {
    readingCount: scoped.length,
    onlineCount: online.length,
    temperature: average(online.map((reading) => reading.temperature)),
    humidity: average(online.map((reading) => reading.humidity)),
    occupied: online.length > 0 ? online.some((reading) => reading.occupancy) : null,
  };
}

export function summarizeRoomDevices(devicesById: Record<string, DeviceDTO>, roomId: string): RoomDeviceSummary {
  const devices = Object.values(devicesById).filter((device) => device.roomId === roomId);
  let online = 0;
  let active = 0;
  for (const device of devices) {
    if (!device.online) continue;
    online += 1;
    const openness = device.state.openness;
    if (
      device.state.power === true ||
      device.state.locked === false ||
      (typeof openness === 'number' && openness > 0)
    ) {
      active += 1;
    }
  }
  return { total: devices.length, online, active };
}

/** Smooth-focus destination computed from a real room's bounds. */
export function computeRoomFocusPose(
  bounds: PlanBounds,
  projection: '2d' | '3d'
): CameraFocusPose {
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const depth = Math.max(1, bounds.maxZ - bounds.minZ);
  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cz = (bounds.minZ + bounds.maxZ) * 0.5;
  const span = Math.max(width, depth);

  if (projection === '2d') {
    const distance = Math.max(5, Math.min(20, span * 1.45 + 2.2));
    return {
      target: [cx, 0, cz],
      position: [cx, distance, cz + 0.01],
    };
  }

  const distance = Math.max(5.8, Math.min(19, span * 1.15 + 3.3));
  return {
    target: [cx, 0.55, cz],
    position: [cx + distance * 0.52, distance * 0.82, cz + distance * 0.56],
  };
}

/** Passive edit-mode check. Issues never mutate geometry or undo history. */
export function auditFloorplanSpatial(
  rooms: RoomDef[],
  walls: WallSegment[],
  furniture: FurnitureItem[]
): SpatialIssue[] {
  const issues: SpatialIssue[] = [];
  const roomById = new Map(rooms.map((room) => [room.id, room]));

  for (const wall of walls) {
    const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
    if (length < 0.25) {
      const mx = (wall.start[0] + wall.end[0]) * 0.5;
      const mz = (wall.start[1] + wall.end[1]) * 0.5;
      issues.push({
        id: `wall-short-${wall.id}`,
        kind: 'wall_too_short',
        entityType: 'wall',
        entityIds: [wall.id],
        roomId: findRoomAtPoint(rooms, mx, mz)?.id ?? null,
        label: `墙体过短 · ${length.toFixed(2)}m（需 ≥0.25m）`,
        position: [mx, 0.4, mz],
      });
    }
  }

  for (const item of furniture) {
    const room = roomById.get(item.roomId);
    if (room && !roomContainsFurniture(room, item)) {
      issues.push({
        id: `furniture-bounds-${item.id}`,
        kind: 'out_of_bounds',
        entityType: 'furniture',
        entityIds: [item.id],
        roomId: room.id,
        label: `${item.name} 超出「${room.name}」边界`,
        position: [item.position[0], item.position[1] + 0.25, item.position[2]],
      });
    }
  }

  for (let i = 0; i < furniture.length; i += 1) {
    for (let j = i + 1; j < furniture.length; j += 1) {
      const a = furniture[i];
      const b = furniture[j];
      if (!furnitureCollides(a, b)) continue;
      const mx = (a.position[0] + b.position[0]) * 0.5;
      const mz = (a.position[2] + b.position[2]) * 0.5;
      issues.push({
        id: `furniture-overlap-${a.id}-${b.id}`,
        kind: 'overlap',
        entityType: 'furniture',
        entityIds: [a.id, b.id],
        roomId: a.roomId === b.roomId ? a.roomId : findRoomAtPoint(rooms, mx, mz)?.id ?? null,
        label: `${a.name} 与「${b.name}」重叠`,
        position: [mx, Math.max(a.position[1], b.position[1]) + 0.35, mz],
      });
    }
  }

  return issues;
}

export function isExteriorWall(
  wall: WallSegment,
  bounds: PlanBounds,
  tolerance = 0.22
): boolean {
  const dx = wall.end[0] - wall.start[0];
  const dz = wall.end[1] - wall.start[1];
  const mx = (wall.start[0] + wall.end[0]) * 0.5;
  const mz = (wall.start[1] + wall.end[1]) * 0.5;
  if (Math.abs(dz) >= Math.abs(dx)) {
    return Math.abs(mx - bounds.minX) <= tolerance || Math.abs(mx - bounds.maxX) <= tolerance;
  }
  return Math.abs(mz - bounds.minZ) <= tolerance || Math.abs(mz - bounds.maxZ) <= tolerance;
}

/** Exterior window spans along a wall's local length axis; wall geometry/data stay untouched. */
export function computeExteriorWindowSpans(
  wall: WallSegment,
  bounds: PlanBounds
): Array<{ center: number; width: number }> {
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
  if (!isExteriorWall(wall, bounds) || length < 2.8) return [];
  const width = Math.min(2.1, Math.max(1.05, length * 0.3));
  if (length >= 7.2 && length - width * 2 >= 1.2) {
    return [
      { center: -length * 0.24, width },
      { center: length * 0.24, width },
    ];
  }
  return [{ center: 0, width }];
}
