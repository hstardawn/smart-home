import { z } from 'zod';

const FiniteNumber = z.number().finite();

export const Vec2Schema = z.tuple([FiniteNumber, FiniteNumber]);
export const Vec3Schema = z.tuple([FiniteNumber, FiniteNumber, FiniteNumber]);

export const RoomDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  color: z.string().default('#1e293b'),
  bounds: z.object({
    minX: FiniteNumber,
    maxX: FiniteNumber,
    minZ: FiniteNumber,
    maxZ: FiniteNumber,
  }),
});

export const WallSegmentSchema = z.object({
  id: z.string().min(1),
  start: Vec2Schema,
  end: Vec2Schema,
  height: FiniteNumber.positive().default(2.8),
  thickness: FiniteNumber.positive().default(0.16),
});

export const FurnitureCategorySchema = z.enum([
  'light',
  'curtain',
  'ac',
  'sensor',
  'lock',
  'sofa',
  'table',
  'bed',
  'cabinet',
  'appliance',
  'other',
]);

export const FurnitureItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: FurnitureCategorySchema,
  roomId: z.string().min(1),
  deviceId: z.string().min(1).nullable().optional(),
  /** Canonical meters in right-handed Y-up space [x, y, z] */
  position: Vec3Schema,
  /** Canonical yaw angle in radians, normalized to [-PI, PI] */
  rotationY: FiniteNumber,
  /** Canonical meters [width, height, depth] */
  dimensions: z.tuple([
    FiniteNumber.positive(),
    FiniteNumber.positive(),
    FiniteNumber.positive(),
  ]),
  notes: z.string().optional(),
});

/**
 * Zod default strip mode automatically drops transient UI fields such as
 * `isSelected`, `isHovered`, `isDragging`, `selectedFurnitureId` so dirty UI state
 * can never pollute persistence or corrupt the 3D scene tree.
 */
export const FloorplanDTOSchema = z.object({
  schemaVersion: z.number().int().positive().default(1),
  floorplanVersion: z.number().int().nonnegative().default(1),
  unit: z.literal('m').default('m'),
  updatedAt: z.string().optional(),
  rooms: z.array(RoomDefSchema).default([]),
  walls: z.array(WallSegmentSchema).default([]),
  furniture: z.array(FurnitureItemSchema).default([]),
});

export type RoomDef = z.infer<typeof RoomDefSchema>;
export type WallSegment = z.infer<typeof WallSegmentSchema>;
export type FurnitureCategory = z.infer<typeof FurnitureCategorySchema>;
export type FurnitureItem = z.infer<typeof FurnitureItemSchema>;
export type FloorplanDTO = z.infer<typeof FloorplanDTOSchema>;

export function sanitizeFloorplanPayload(raw: unknown): FloorplanDTO {
  return FloorplanDTOSchema.parse(raw);
}

/* ==================== Device & Capability Metadata ==================== */

export const CapabilityValueSchema = z.union([z.boolean(), FiniteNumber, z.string()]);
export type CapabilityValue = z.infer<typeof CapabilityValueSchema>;

export const CapabilitySpecSchema = z.discriminatedUnion('type', [
  z.object({
    key: z.string().min(1),
    label: z.string().min(1),
    type: z.literal('boolean'),
    writable: z.boolean().default(true),
    unit: z.string().optional(),
  }),
  z.object({
    key: z.string().min(1),
    label: z.string().min(1),
    type: z.literal('range'),
    min: FiniteNumber,
    max: FiniteNumber,
    step: FiniteNumber.positive().default(1),
    unit: z.string().optional(),
    writable: z.boolean().default(true),
  }),
  z.object({
    key: z.string().min(1),
    label: z.string().min(1),
    type: z.literal('enum'),
    options: z.array(
      z.object({
        value: z.string(),
        label: z.string(),
      })
    ),
    writable: z.boolean().default(true),
  }),
  z.object({
    key: z.string().min(1),
    label: z.string().min(1),
    type: z.literal('readonly'),
    unit: z.string().optional(),
    writable: z.literal(false).default(false),
  }),
]);

export type CapabilitySpec = z.infer<typeof CapabilitySpecSchema>;

export const ManualOverrideInfoSchema = z.object({
  capabilityKey: z.string().min(1),
  active: z.boolean(),
  expiresAt: z.string(),
  reason: z.string().optional(),
});

export type ManualOverrideInfo = z.infer<typeof ManualOverrideInfoSchema>;

export const DeviceDTOSchema = z.object({
  deviceId: z.string().min(1),
  name: z.string().min(1),
  deviceType: z.string().min(1),
  roomId: z.string().min(1),
  online: z.boolean(),
  stateVersion: z.number().int().nonnegative(),
  updatedAt: z.string(),
  state: z.record(z.string(), CapabilityValueSchema),
  capabilities: z.array(CapabilitySpecSchema),
  manualOverrides: z.array(ManualOverrideInfoSchema).default([]),
});

export type DeviceDTO = z.infer<typeof DeviceDTOSchema>;

export const DeviceSnapshotResponseSchema = z.object({
  snapshotVersion: z.number().int().nonnegative(),
  generatedAt: z.string(),
  devices: z.array(DeviceDTOSchema),
});

export type DeviceSnapshotResponse = z.infer<typeof DeviceSnapshotResponseSchema>;

export const WsStateDeltaMessageSchema = z.object({
  type: z.literal('device_state_delta'),
  deviceId: z.string().min(1),
  stateVersion: z.number().int().nonnegative(),
  updatedAt: z.string(),
  online: z.boolean().optional(),
  patch: z.record(z.string(), CapabilityValueSchema),
  manualOverrides: z.array(ManualOverrideInfoSchema).optional(),
});

export type WsStateDeltaMessage = z.infer<typeof WsStateDeltaMessageSchema>;

export interface DeviceCommandRequest {
  requestId: string;
  deviceId: string;
  capabilityKey: string;
  value: CapabilityValue;
}

export interface DeviceCommandResponse {
  requestId: string;
  deviceId: string;
  accepted: boolean;
  stateVersion?: number;
  state?: Record<string, CapabilityValue>;
  updatedAt?: string;
  manualOverrides?: ManualOverrideInfo[];
  error?: string;
}

export interface HistoryPoint {
  timestamp: string;
  value: number;
  metricKey: string;
  unit?: string;
}

export interface DeviceHistoryResponse {
  deviceId: string;
  metricKey: string;
  metricLabel: string;
  unit: string;
  points: HistoryPoint[];
}

/* ==================== NL, High-Risk Confirmation & Butler ==================== */

export interface HighRiskConfirmationPayload {
  confirmationToken: string;
  riskLevel: 'high' | 'critical';
  title: string;
  description: string;
  affectedDevices: string[];
  expiresAt: string;
}

export interface AmbiguityOption {
  optionId: string;
  label: string;
  description: string;
  commandText: string;
}

export interface NlCommandResponse {
  requestId: string;
  status: 'executed' | 'ambiguous' | 'confirmation_required' | 'rejected';
  summary: string;
  explanation: string;
  ambiguityOptions?: AmbiguityOption[];
  confirmation?: HighRiskConfirmationPayload;
}

export interface HabitSuggestionCard {
  id: string;
  title: string;
  description: string;
  rationale: string;
  confidence: number;
  status: 'pending' | 'accepted' | 'dismissed';
  createdAt: string;
}
