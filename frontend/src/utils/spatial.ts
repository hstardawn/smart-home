import type { FurnitureItem, WallSegment } from '../types/schema';

export type WallSnapKind = 'endpoint' | 'segment' | 'orthogonal' | 'grid';

export interface WallSnapResult {
  point: [number, number];
  kind: WallSnapKind;
  snappedToWallId?: string;
}

const BOUNDS = { minX: -4.8, maxX: 4.8, minZ: -3.4, maxZ: 3.4 };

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
