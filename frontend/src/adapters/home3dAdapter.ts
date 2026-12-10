/**
 * Unified Home3D <-> LuminaHome Coordinate & Unit Adapter (PoC Core)
 *
 * Explicit PoC Assumptions (when exact `Home_View` upstream fields are unconfirmed):
 * 1. LuminaHome canonical API & Three.js scene convention:
 *    - Length unit: meters (`m`)
 *    - Coordinate frame: Right-handed Y-up `[x, y, z]`, floor at `y = 0`
 *    - Orientation (`rotationY`): radians in `[-PI, PI]`, CCW around +Y (Three.js native)
 * 2. Upstream Home3D / `Home_View` profiles can vary (e.g., centimeters vs. meters,
 *    degrees vs. radians, 2D canvas Y-down vs. 3D Z-forward).
 * 3. ALL unit/axis/angle conversions MUST pass through this module. Business & 3D components
 *    never scatter `* 0.01`, `* 100`, or `* Math.PI / 180` inline.
 */

import type { FloorplanDTO, FurnitureItem, WallSegment } from '../types/schema';

export type LengthUnit = 'm' | 'cm' | 'mm';
export type AngleUnit = 'rad' | 'deg';

export interface Home3DCoordinateProfile {
  /** Unit used by upstream Home3D store */
  lengthUnit: LengthUnit;
  /** Yaw rotation unit used by upstream Home3D store */
  angleUnit: AngleUnit;
  /** Whether upstream Z/2D-Y axis is inverted relative to Three.js +Z */
  invertZ: boolean;
  /** Whether upstream yaw rotation direction is clockwise (inverted vs Three.js CCW +Y) */
  clockwiseYaw: boolean;
  /** Optional origin offset in upstream units */
  originOffset: readonly [number, number, number];
}

/**
 * Default profile for native LuminaHome canonical meters.
 */
export const CANONICAL_METERS_PROFILE: Home3DCoordinateProfile = {
  lengthUnit: 'm',
  angleUnit: 'rad',
  invertZ: false,
  clockwiseYaw: false,
  originOffset: [0, 0, 0],
};

/**
 * Typical Home3D / 2D-planner legacy profile assumption:
 * centimeters, degrees, clockwise heading, inverted 2D Y-axis.
 * Adjust only this profile once the exact `Home_View` store fields are inspected.
 */
export const HOME3D_LEGACY_CM_PROFILE: Home3DCoordinateProfile = {
  lengthUnit: 'cm',
  angleUnit: 'deg',
  invertZ: true,
  clockwiseYaw: true,
  originOffset: [0, 0, 0],
};

/** Raw item shape expected from an external Home3D / Home_View store */
export interface Home3DRawFurniture {
  id: string;
  name: string;
  category: FurnitureItem['category'];
  roomId: string;
  deviceId?: string | null;
  x: number;
  y: number;
  z: number;
  rotation: number;
  width: number;
  height: number;
  depth: number;
  notes?: string;
}

export interface Home3DRawWall {
  id: string;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  height: number;
  thickness: number;
}

export interface ThreeTransform {
  position: [number, number, number];
  rotation: [number, number, number];
  dimensions: [number, number, number];
}

const LENGTH_TO_METERS: Record<LengthUnit, number> = {
  m: 1,
  cm: 0.01,
  mm: 0.001,
};

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const TWO_PI = Math.PI * 2;

export function normalizeRadians(rad: number): number {
  let angle = ((rad + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
  if (Object.is(angle, -0)) angle = 0;
  return angle;
}

export function roundMeters(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function rawLengthToMeters(value: number, profile: Home3DCoordinateProfile): number {
  return roundMeters(value * LENGTH_TO_METERS[profile.lengthUnit]);
}

export function metersToRawLength(meters: number, profile: Home3DCoordinateProfile): number {
  return roundMeters(meters / LENGTH_TO_METERS[profile.lengthUnit]);
}

export function rawYawToCanonicalRad(yaw: number, profile: Home3DCoordinateProfile): number {
  const rad = profile.angleUnit === 'deg' ? yaw * DEG_TO_RAD : yaw;
  return normalizeRadians(profile.clockwiseYaw ? -rad : rad);
}

export function canonicalRadToRawYaw(rad: number, profile: Home3DCoordinateProfile): number {
  const signed = profile.clockwiseYaw ? -normalizeRadians(rad) : normalizeRadians(rad);
  return profile.angleUnit === 'deg' ? Math.round(signed * RAD_TO_DEG * 100) / 100 : signed;
}

export function rawPointToCanonical(
  point: readonly [number, number, number],
  profile: Home3DCoordinateProfile
): [number, number, number] {
  const scale = LENGTH_TO_METERS[profile.lengthUnit];
  const x = (point[0] - profile.originOffset[0]) * scale;
  const y = (point[1] - profile.originOffset[1]) * scale;
  const zRaw = (point[2] - profile.originOffset[2]) * scale;
  const z = profile.invertZ ? -zRaw : zRaw;
  return [roundMeters(x), roundMeters(y), roundMeters(z)];
}

export function canonicalPointToRaw(
  point: readonly [number, number, number],
  profile: Home3DCoordinateProfile
): [number, number, number] {
  const invScale = 1 / LENGTH_TO_METERS[profile.lengthUnit];
  const x = point[0] * invScale + profile.originOffset[0];
  const y = point[1] * invScale + profile.originOffset[1];
  const zSigned = profile.invertZ ? -point[2] : point[2];
  const z = zSigned * invScale + profile.originOffset[2];
  return [roundMeters(x), roundMeters(y), roundMeters(z)];
}

export function fromHome3DRawFurniture(
  raw: Home3DRawFurniture,
  profile: Home3DCoordinateProfile = HOME3D_LEGACY_CM_PROFILE
): FurnitureItem {
  return {
    id: raw.id,
    name: raw.name,
    category: raw.category,
    roomId: raw.roomId,
    deviceId: raw.deviceId ?? null,
    position: rawPointToCanonical([raw.x, raw.y, raw.z], profile),
    rotationY: rawYawToCanonicalRad(raw.rotation, profile),
    dimensions: [
      rawLengthToMeters(raw.width, profile),
      rawLengthToMeters(raw.height, profile),
      rawLengthToMeters(raw.depth, profile),
    ],
    notes: raw.notes,
  };
}

export function toHome3DRawFurniture(
  item: FurnitureItem,
  profile: Home3DCoordinateProfile = HOME3D_LEGACY_CM_PROFILE
): Home3DRawFurniture {
  const [x, y, z] = canonicalPointToRaw(item.position, profile);
  return {
    id: item.id,
    name: item.name,
    category: item.category,
    roomId: item.roomId,
    deviceId: item.deviceId ?? null,
    x,
    y,
    z,
    rotation: canonicalRadToRawYaw(item.rotationY, profile),
    width: metersToRawLength(item.dimensions[0], profile),
    height: metersToRawLength(item.dimensions[1], profile),
    depth: metersToRawLength(item.dimensions[2], profile),
    notes: item.notes,
  };
}

export function fromHome3DRawWall(
  raw: Home3DRawWall,
  profile: Home3DCoordinateProfile = HOME3D_LEGACY_CM_PROFILE
): WallSegment {
  const [sx, , sz] = rawPointToCanonical([raw.x1, 0, raw.z1], profile);
  const [ex, , ez] = rawPointToCanonical([raw.x2, 0, raw.z2], profile);
  return {
    id: raw.id,
    start: [sx, sz],
    end: [ex, ez],
    height: rawLengthToMeters(raw.height, profile),
    thickness: rawLengthToMeters(raw.thickness, profile),
  };
}

/**
 * Canonical floorplan item -> Three.js mesh transform (meters, Y-up, center-pivot on floor).
 */
export function canonicalToThreeTransform(item: FurnitureItem): ThreeTransform {
  const [w, h, d] = item.dimensions;
  return {
    position: [item.position[0], item.position[1] + h * 0.5, item.position[2]],
    rotation: [0, normalizeRadians(item.rotationY), 0],
    dimensions: [w, h, d],
  };
}

/**
 * Three.js world-space placement back to canonical floorplan coordinates (floor-anchored Y).
 */
export function threeTransformToCanonical(
  centerPosition: readonly [number, number, number],
  rotationY: number,
  dimensions: readonly [number, number, number]
): { position: [number, number, number]; rotationY: number } {
  return {
    position: [
      roundMeters(centerPosition[0]),
      roundMeters(Math.max(0, centerPosition[1] - dimensions[1] * 0.5)),
      roundMeters(centerPosition[2]),
    ],
    rotationY: normalizeRadians(rotationY),
  };
}

/**
 * Compute wall center, length, and Y-rotation in Three.js meters directly from canonical WallSegment.
 */
export function wallToThreeGeometry(wall: WallSegment): {
  center: [number, number, number];
  length: number;
  rotationY: number;
} {
  const dx = wall.end[0] - wall.start[0];
  const dz = wall.end[1] - wall.start[1];
  const length = Math.hypot(dx, dz);
  const rotationY = -Math.atan2(dz, dx);
  return {
    center: [(wall.start[0] + wall.end[0]) * 0.5, wall.height * 0.5, (wall.start[1] + wall.end[1]) * 0.5],
    length,
    rotationY,
  };
}

/**
 * Format canonical meters / radians for UI display only.
 */
export function formatOrientationDegrees(rotationYRad: number): number {
  return Math.round(normalizeRadians(rotationYRad) * RAD_TO_DEG);
}

export function degreesToCanonicalRad(deg: number): number {
  return normalizeRadians(deg * DEG_TO_RAD);
}

/**
 * Export floorplan into a normalized payload stripped of any transient fields.
 */
export function toCanonicalFloorplanPayload(plan: FloorplanDTO): FloorplanDTO {
  return {
    schemaVersion: plan.schemaVersion,
    floorplanVersion: plan.floorplanVersion,
    unit: 'm',
    updatedAt: plan.updatedAt,
    rooms: plan.rooms,
    walls: plan.walls,
    furniture: plan.furniture.map((item) => ({
      ...item,
      position: [roundMeters(item.position[0]), roundMeters(item.position[1]), roundMeters(item.position[2])],
      rotationY: normalizeRadians(item.rotationY),
    })),
  };
}
