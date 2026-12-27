import { z } from 'zod';

const FiniteNumber = z.number().finite();

export const Vec2Schema = z.tuple([FiniteNumber, FiniteNumber]);
export const Vec3Schema = z.tuple([FiniteNumber, FiniteNumber, FiniteNumber]);
export const DimensionSchema = z.tuple([
  FiniteNumber.positive(),
  FiniteNumber.positive(),
  FiniteNumber.positive(),
]);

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

/** Known categories remain readable while backend-authored categories stay open-ended. */
export const FurnitureCategorySchema = z.string().trim().min(1);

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
  dimensions: DimensionSchema,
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

/* ==================== Auth & Roles ==================== */

export const UserRoleSchema = z.enum(['admin', 'member', 'guest']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const AuthUserSchema = z.object({
  username: z.string().min(1),
  displayName: z.string().min(1).optional(),
  role: UserRoleSchema,
  allowedRooms: z.array(z.string()).optional(),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

export interface AuthLoginResponse {
  token: string;
  user: AuthUser;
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

export const DeviceTypeDTOSchema = z.object({
  code: z.string().trim().min(1),
  name: z.string().trim().min(1),
  category: FurnitureCategorySchema,
  icon: z.string().optional(),
  modelKey: z.string().optional(),
  defaultDimensions: DimensionSchema.default([1, 0.6, 0.8]),
  capabilities: z.array(CapabilitySpecSchema).min(1),
  defaultState: z.record(z.string(), CapabilityValueSchema).optional(),
  description: z.string().optional(),
});
export type DeviceTypeDTO = z.infer<typeof DeviceTypeDTOSchema>;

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

/* ==================== Product Dashboard & Activity ==================== */

export interface DashboardRoomSummary {
  roomId: string;
  name?: string;
  temperature?: number;
  humidity?: number;
  illuminance?: number;
  occupancy?: boolean;
  sensorOnline?: boolean;
  deviceCount?: number;
  onlineDeviceCount?: number;
  activeDeviceCount?: number;
  alarmCount?: number;
  alarms?: string[];
  updatedAt?: string;
}

export interface DashboardSummary {
  generatedAt?: string;
  averageTemperature?: number;
  averageHumidity?: number;
  totalDevices?: number;
  onlineDevices?: number;
  activeDevices?: number;
  offlineDevices?: number;
  offlineAlerts?: number;
  rooms: DashboardRoomSummary[];
  source?: string;
}

export type ActivityType = 'device' | 'scene' | 'environment' | 'automation' | 'alert' | 'system';

export interface ActivityItem {
  id: string;
  type: ActivityType;
  title: string;
  description?: string;
  timestamp: string;
  roomId?: string;
  deviceId?: string;
  sceneId?: string;
  status?: string;
}

/* ==================== Environment, Configs, Scenes & Automations ==================== */

export const EnvironmentReadingSchema = z.object({
  roomId: z.string().min(1),
  temperature: FiniteNumber,
  humidity: FiniteNumber,
  illuminance: FiniteNumber,
  occupancy: z.boolean(),
  sensorOnline: z.boolean(),
  updatedAt: z.string().optional(),
});
export type EnvironmentReading = z.infer<typeof EnvironmentReadingSchema>;

export const EnvironmentReadingInputSchema = EnvironmentReadingSchema.omit({
  roomId: true,
  updatedAt: true,
});
export type EnvironmentReadingInput = z.infer<typeof EnvironmentReadingInputSchema>;

export const EnvironmentSimulationSchema = z.object({
  enabled: z.boolean(),
  intervalSeconds: z.number().int().min(5).max(300),
  status: z.string().min(1),
  lastUpdatedAt: z.string().optional(),
  lastPolicyExplanation: z.string().optional(),
}).passthrough();
export type EnvironmentSimulation = z.infer<typeof EnvironmentSimulationSchema>;

export const EnvironmentSimulationInputSchema = EnvironmentSimulationSchema.pick({
  enabled: true,
  intervalSeconds: true,
});
export type EnvironmentSimulationInput = z.infer<typeof EnvironmentSimulationInputSchema>;

export const EnvironmentEvaluationItemSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  roomId: z.string().optional(),
  deviceId: z.string().optional(),
  action: z.string().optional(),
  reason: z.string().min(1),
  status: z.string().optional(),
});
export type EnvironmentEvaluationItem = z.infer<typeof EnvironmentEvaluationItemSchema>;

export const EnvironmentEvaluationSchema = z.object({
  summary: z.string().optional(),
  explanations: z.array(z.string()).default([]),
  triggered: z.array(EnvironmentEvaluationItemSchema).default([]),
  evaluatedAt: z.string().optional(),
});
export type EnvironmentEvaluation = z.infer<typeof EnvironmentEvaluationSchema>;

export const StrategyConfigSchema = z
  .object({
    summerTargetTemp: FiniteNumber.optional(),
    winterTargetTemp: FiniteNumber.optional(),
    transitionTargetTemp: FiniteNumber.optional(),
    hysteresis: FiniteNumber.optional(),
    minCompressorOnMinutes: FiniteNumber.optional(),
    minCompressorOffMinutes: FiniteNumber.optional(),
    humidityHigh: FiniteNumber.optional(),
    illuminanceLow: FiniteNumber.optional(),
    unoccupiedOffMinutes: FiniteNumber.optional(),
    manualOverrideMinutes: FiniteNumber.optional(),
    awaySuppressLighting: z.boolean().optional(),
  })
  .passthrough();
export type StrategyConfig = z.infer<typeof StrategyConfigSchema>;

export const SceneActionSchema = z.object({
  deviceId: z.string().min(1),
  capabilityKey: z.string().min(1).optional(),
  value: CapabilityValueSchema.optional(),
  patch: z.record(z.string(), CapabilityValueSchema).optional(),
  delayMs: z.number().int().nonnegative().default(0),
});
export type SceneAction = z.infer<typeof SceneActionSchema>;

export const SceneDTOSchema = z.object({
  sceneId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  actions: z.array(SceneActionSchema).default([]),
  updatedAt: z.string().optional(),
});
export type SceneDTO = z.infer<typeof SceneDTOSchema>;

export const SceneExecutionSchema = z.object({
  executionId: z.union([z.string(), z.number()]).transform(String),
  sceneId: z.string().min(1),
  status: z.string().min(1),
  progress: z.number().min(0).max(100).optional(),
  currentActionIndex: z.number().int().nonnegative().optional(),
  totalActions: z.number().int().nonnegative().optional(),
  currentAction: z.string().optional(),
  explanation: z.string().optional(),
  reason: z.string().optional(),
  failures: z.array(z.string()).optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
}).passthrough();
export type SceneExecution = z.infer<typeof SceneExecutionSchema>;

export const SceneTriggerResponseSchema = SceneExecutionSchema.extend({
  accepted: z.boolean().default(true),
});
export type SceneTriggerResponse = z.infer<typeof SceneTriggerResponseSchema>;

export const AutomationRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  enabled: z.boolean().default(true),
  trigger: z.string().optional(),
  actions: z.array(SceneActionSchema).default([]),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
}).passthrough();
export type AutomationRule = z.infer<typeof AutomationRuleSchema>;

export const WsSceneProgressMessageSchema = z.object({
  type: z.literal('scene_progress'),
  executionId: z.union([z.string(), z.number()]).transform(String),
  sceneId: z.string().min(1),
  status: z.string().min(1),
  progress: z.number().min(0).max(100).optional(),
  currentActionIndex: z.number().int().nonnegative().optional(),
  totalActions: z.number().int().nonnegative().optional(),
  currentAction: z.string().optional(),
  explanation: z.string().optional(),
  reason: z.string().optional(),
  failures: z.array(z.string()).optional(),
  updatedAt: z.string().optional(),
});
export type WsSceneProgressMessage = z.infer<typeof WsSceneProgressMessageSchema>;

export const WsEnvUpdatedMessageSchema = z.object({
  type: z.literal('env_updated'),
  roomId: z.string().optional(),
  reading: EnvironmentReadingSchema.optional(),
  readings: z.array(EnvironmentReadingSchema).optional(),
  updatedAt: z.string().optional(),
});
export type WsEnvUpdatedMessage = z.infer<typeof WsEnvUpdatedMessageSchema>;

export type WsInboundMessage =
  | WsStateDeltaMessage
  | WsSceneProgressMessage
  | WsEnvUpdatedMessage
  | { type: string; [key: string]: unknown };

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
  sessionId?: string;
  status: 'executed' | 'ambiguous' | 'confirmation_required' | 'rejected';
  summary: string;
  explanation: string;
  ambiguityOptions?: AmbiguityOption[];
  confirmation?: HighRiskConfirmationPayload;
}

export interface AgentToolCall {
  name: string;
  arguments?: Record<string, unknown>;
  summary: string;
}

export interface AgentRulePreview {
  previewToken: string;
  kind: 'automation_rule' | string;
  title: string;
  summary: string;
  lines: string[];
  rule: AutomationRule;
  toolCalls?: AgentToolCall[];
  warnings?: string[];
  expiresAt?: string;
}

export interface AgentCommandResponse {
  requestId: string;
  sessionId?: string;
  status: 'preview_required' | 'executed' | 'answered' | 'clarification_required' | 'rejected';
  summary: string;
  explanation: string;
  toolCalls?: AgentToolCall[];
  preview?: AgentRulePreview;
  rule?: AutomationRule;
}

export interface HabitSuggestionCard {
  id: string;
  title: string;
  description: string;
  rationale: string;
  confidence: number;
  coverage?: number;
  hitDays?: number;
  observationDays?: number;
  status: 'pending' | 'accepted' | 'dismissed';
  createdAt: string;
  ruleId?: string;
}

export interface HabitMiningResponse {
  suggestions: HabitSuggestionCard[];
  minedCount?: number;
  message?: string;
}

/* ==================== Normalizers for Flexible Backend Payloads ==================== */

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function asNumber(value: unknown, fallback: number): number {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

export function normalizeCapability(raw: unknown): CapabilitySpec {
  const item = asRecord(raw);
  const key = String(item.key ?? item.capabilityKey ?? '').trim();
  const label = String(item.label ?? item.name ?? key).trim() || key;
  const rawType = String(item.type ?? '').toLowerCase();
  const optionsRaw = Array.isArray(item.options) ? item.options : [];
  const type = rawType === 'boolean' || rawType === 'bool' || rawType === 'switch'
    ? 'boolean'
    : rawType === 'range' || rawType === 'number' || rawType === 'slider'
      ? 'range'
      : rawType === 'enum' || rawType === 'select' || optionsRaw.length > 0
        ? 'enum'
        : 'readonly';

  if (type === 'boolean') {
    return CapabilitySpecSchema.parse({
      key,
      label,
      type: 'boolean',
      writable: item.writable !== false,
      unit: typeof item.unit === 'string' ? item.unit : undefined,
    });
  }
  if (type === 'range') {
    const min = asNumber(item.min, 0);
    const maxRaw = asNumber(item.max, min + 100);
    const max = maxRaw > min ? maxRaw : min + 100;
    const stepRaw = asNumber(item.step, 1);
    return CapabilitySpecSchema.parse({
      key,
      label,
      type: 'range',
      min,
      max,
      step: stepRaw > 0 ? stepRaw : 1,
      unit: typeof item.unit === 'string' ? item.unit : undefined,
      writable: item.writable !== false,
    });
  }
  if (type === 'enum') {
    const options = optionsRaw
      .map((opt) => {
        if (typeof opt === 'string') return { value: opt, label: opt };
        const o = asRecord(opt);
        const value = String(o.value ?? o.label ?? '');
        return { value, label: String(o.label ?? value) };
      })
      .filter((opt) => opt.value.length > 0);
    return CapabilitySpecSchema.parse({
      key,
      label,
      type: 'enum',
      options: options.length > 0 ? options : [{ value: 'auto', label: '自动' }],
      writable: item.writable !== false,
    });
  }
  return CapabilitySpecSchema.parse({
    key,
    label,
    type: 'readonly',
    writable: false,
    unit: typeof item.unit === 'string' ? item.unit : undefined,
  });
}

export function normalizeCapabilityList(raw: unknown): CapabilitySpec[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeCapability).filter((cap) => cap.key.length > 0);
}

const DEFAULT_TYPE_DIMENSIONS: Record<string, [number, number, number]> = {
  light: [0.64, 0.22, 0.64],
  curtain: [2.6, 2.3, 0.14],
  ac: [1.0, 0.3, 0.24],
  lock: [0.18, 0.38, 0.12],
  sensor: [0.12, 0.12, 0.12],
  sofa: [2.2, 0.8, 0.9],
  table: [1.2, 0.5, 0.7],
  bed: [2.0, 0.58, 2.1],
  cabinet: [1.0, 1.8, 0.5],
  appliance: [0.8, 0.8, 0.8],
  humidifier: [0.36, 0.42, 0.36],
  other: [1.0, 0.6, 0.8],
};

export function defaultDimensionsForCategory(category: string): [number, number, number] {
  return [...(DEFAULT_TYPE_DIMENSIONS[category] ?? DEFAULT_TYPE_DIMENSIONS.other)] as [number, number, number];
}

export function normalizeDeviceType(raw: unknown): DeviceTypeDTO {
  const envelope = asRecord(raw);
  const nested = asRecord(envelope.item ?? envelope.data ?? (envelope.type && typeof envelope.type === 'object' ? envelope.type : undefined));
  const item = Object.keys(nested).length > 0 && envelope.code === undefined ? nested : envelope;
  const code = String(item.code ?? item.typeCode ?? item.type_code ?? item.deviceType ?? item.id ?? '').trim();
  const name = String(item.name ?? item.label ?? code).trim() || code;
  const category = String(item.category ?? inferCategoryFromCode(code) ?? 'other').trim() || 'other';
  const rawDims = Array.isArray(item.defaultDimensions)
    ? item.defaultDimensions
    : Array.isArray(item.dimensions)
      ? item.dimensions
      : [item.defaultWidth, item.defaultHeight, item.defaultDepth];
  const fallbackDims = defaultDimensionsForCategory(category);
  const dimensions: [number, number, number] = [
    Math.max(0.05, asNumber(rawDims[0], fallbackDims[0])),
    Math.max(0.05, asNumber(rawDims[1], fallbackDims[1])),
    Math.max(0.05, asNumber(rawDims[2], fallbackDims[2])),
  ];
  const capabilities = normalizeCapabilityList(item.capabilities ?? item.caps);
  const defaultStateRaw = asRecord(item.defaultState ?? item.default_state);
  const defaultState = Object.keys(defaultStateRaw).length > 0
    ? Object.fromEntries(
        Object.entries(defaultStateRaw).filter(
          ([, value]) => typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
        )
      ) as Record<string, CapabilityValue>
    : undefined;
  return DeviceTypeDTOSchema.parse({
    code,
    name,
    category,
    icon: typeof item.icon === 'string' ? item.icon : undefined,
    modelKey: typeof item.modelKey === 'string'
      ? item.modelKey
      : typeof item.model_key === 'string'
        ? item.model_key
        : code,
    defaultDimensions: dimensions,
    capabilities: capabilities.length > 0
      ? capabilities
      : [{ key: 'status', label: '状态', type: 'readonly', writable: false }],
    defaultState,
    description: typeof item.description === 'string' ? item.description : undefined,
  });
}

function inferCategoryFromCode(code: string): string {
  const lower = code.toLowerCase();
  if (lower.includes('light') || lower.includes('lamp')) return 'light';
  if (lower.includes('curtain')) return 'curtain';
  if (lower === 'ac' || lower.includes('air')) return 'ac';
  if (lower.includes('lock')) return 'lock';
  if (lower.includes('sensor')) return 'sensor';
  if (lower.includes('humid')) return 'humidifier';
  return lower || 'other';
}

export function buildInitialStateFromCapabilities(
  capabilities: CapabilitySpec[],
  explicit?: Record<string, CapabilityValue>
): Record<string, CapabilityValue> {
  const state: Record<string, CapabilityValue> = { ...(explicit ?? {}) };
  for (const cap of capabilities) {
    if (state[cap.key] !== undefined) continue;
    if (cap.type === 'boolean') state[cap.key] = cap.key === 'locked' ? true : false;
    else if (cap.type === 'range') state[cap.key] = cap.key === 'waterLevel' ? 80 : Math.round(((cap.min + cap.max) / 2) / cap.step) * cap.step;
    else if (cap.type === 'enum') state[cap.key] = cap.options[0]?.value ?? '';
    else state[cap.key] = 0;
  }
  return state;
}

export function normalizeEnvironmentReading(raw: unknown): EnvironmentReading {
  const envelope = asRecord(raw);
  const nested = asRecord(envelope.reading ?? envelope.item ?? envelope.data);
  const item = Object.keys(nested).length > 0 && envelope.roomId === undefined && envelope.room_id === undefined ? nested : envelope;
  const sensorOnlineRaw = item.sensorOnline ?? item.online ?? item.sensor_online;
  return EnvironmentReadingSchema.parse({
    roomId: String(item.roomId ?? item.room_id ?? item.id ?? '').trim(),
    temperature: asNumber(item.temperature ?? item.temp, 24),
    humidity: asNumber(item.humidity, 50),
    illuminance: asNumber(item.illuminance ?? item.light ?? item.lux, 300),
    occupancy: Boolean(item.occupancy ?? item.occupied ?? item.presence ?? false),
    sensorOnline: sensorOnlineRaw === undefined ? true : Boolean(sensorOnlineRaw),
    updatedAt: typeof item.updatedAt === 'string'
      ? item.updatedAt
      : typeof item.updated_at === 'string'
        ? item.updated_at
        : undefined,
  });
}

export function normalizeEnvironmentSimulation(raw: unknown): EnvironmentSimulation {
  const envelope = asRecord(raw);
  const nested = asRecord(envelope.simulation ?? envelope.config ?? envelope.item ?? envelope.data);
  const item = Object.keys(nested).length > 0 && envelope.enabled === undefined && envelope.intervalSeconds === undefined
    ? nested
    : envelope;
  const enabledRaw = item.enabled ?? item.active ?? item.running;
  const enabled = typeof enabledRaw === 'string'
    ? !['false', '0', 'off', 'disabled', 'stopped'].includes(enabledRaw.trim().toLowerCase())
    : enabledRaw === undefined
      ? false
      : Boolean(enabledRaw);
  const intervalRaw = item.intervalSeconds ?? item.interval_seconds ?? item.interval ?? item.seconds;
  const intervalSeconds = Math.min(300, Math.max(5, Math.round(asNumber(intervalRaw, 30))));
  const statusRaw = item.status ?? item.state;
  const status = typeof statusRaw === 'string' && statusRaw.trim()
    ? statusRaw.trim().toLowerCase()
    : enabled
      ? 'running'
      : 'stopped';
  const lastUpdatedRaw =
    item.lastUpdatedAt ?? item.last_updated_at ?? item.lastRunAt ?? item.last_run_at ?? item.updatedAt ?? item.updated_at;
  const explanationRaw =
    item.lastPolicyExplanation ?? item.last_policy_explanation ?? item.lastExplanation ?? item.last_explanation ??
    item.policyExplanation ?? item.explanation ?? item.lastDecision ?? item.last_decision;
  return EnvironmentSimulationSchema.parse({
    ...item,
    enabled,
    intervalSeconds,
    status,
    lastUpdatedAt: typeof lastUpdatedRaw === 'string' ? lastUpdatedRaw : undefined,
    lastPolicyExplanation: typeof explanationRaw === 'string' && explanationRaw.trim()
      ? explanationRaw.trim()
      : undefined,
  });
}

export function normalizeEnvironmentEvaluation(raw: unknown): EnvironmentEvaluation {
  const item = asRecord(raw);
  const triggeredRaw = Array.isArray(item.triggered)
    ? item.triggered
    : Array.isArray(item.actions)
      ? item.actions
      : [];
  const triggered = triggeredRaw.map((entry) => {
    const rule = asRecord(entry);
    const reason = String(rule.reason ?? rule.explanation ?? rule.message ?? '').trim();
    return {
      id: rule.id === undefined ? undefined : String(rule.id),
      name: rule.name === undefined ? undefined : String(rule.name),
      roomId: rule.roomId === undefined ? undefined : String(rule.roomId),
      deviceId: rule.deviceId === undefined ? undefined : String(rule.deviceId),
      action: rule.action === undefined ? undefined : String(rule.action),
      status: rule.status === undefined ? undefined : String(rule.status),
      reason: reason || '策略条件已命中',
    };
  });
  const explanations = Array.isArray(item.explanations)
    ? item.explanations.map(String)
    : triggered.map((entry) => entry.reason);
  return EnvironmentEvaluationSchema.parse({
    summary: typeof item.summary === 'string' ? item.summary : undefined,
    explanations,
    triggered,
    evaluatedAt: typeof item.evaluatedAt === 'string' ? item.evaluatedAt : undefined,
  });
}

export function normalizeSceneAction(raw: unknown): SceneAction {
  const item = asRecord(raw);
  const patchRaw = asRecord(item.patch ?? item.patches);
  let capabilityKey = item.capabilityKey === undefined ? undefined : String(item.capabilityKey);
  let value = item.value as CapabilityValue | undefined;
  const patchEntries = Object.entries(patchRaw).filter(
    ([, v]) => typeof v === 'boolean' || typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))
  );
  if (!capabilityKey && patchEntries.length === 1) {
    capabilityKey = patchEntries[0][0];
    value = patchEntries[0][1] as CapabilityValue;
  }
  return SceneActionSchema.parse({
    deviceId: String(item.deviceId ?? item.device_id ?? item.id ?? '').trim(),
    capabilityKey,
    value,
    patch: patchEntries.length > 0 ? Object.fromEntries(patchEntries) as Record<string, CapabilityValue> : undefined,
    delayMs: Math.max(0, Math.round(asNumber(item.delayMs ?? item.delay_ms ?? item.delay, 0))),
  });
}

export function normalizeScene(raw: unknown): SceneDTO {
  const envelope = asRecord(raw);
  const nested = asRecord(envelope.scene ?? envelope.item ?? envelope.data);
  const item = Object.keys(nested).length > 0 && envelope.sceneId === undefined && envelope.id === undefined ? nested : envelope;
  const actions = Array.isArray(item.actions) ? item.actions.map(normalizeSceneAction) : [];
  return SceneDTOSchema.parse({
    sceneId: String(item.sceneId ?? item.scene_id ?? item.id ?? '').trim(),
    name: String(item.name ?? item.sceneId ?? item.id ?? '未命名场景'),
    description: typeof item.description === 'string' ? item.description : undefined,
    actions,
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
  });
}

export function normalizeStrategyConfig(raw: unknown): StrategyConfig {
  const item = asRecord(raw);
  const nested = asRecord(item.config ?? item.values ?? item.strategy);
  const source = Object.keys(nested).length > 0 ? nested : item;
  const mapped: Record<string, unknown> = { ...source };
  const aliases: Record<string, string[]> = {
    summerTargetTemp: ['summerTarget', 'summer_temp'],
    winterTargetTemp: ['winterTarget', 'winter_temp'],
    hysteresis: ['tempHysteresis'],
    humidityHigh: ['highHumidity', 'humidityThreshold'],
    illuminanceLow: ['lowIlluminance', 'lowLux'],
    minCompressorOnMinutes: ['minOnMinutes'],
    minCompressorOffMinutes: ['minOffMinutes'],
    unoccupiedOffMinutes: ['unoccupiedMinutes'],
    manualOverrideMinutes: ['overrideMinutes'],
  };
  for (const [canonical, candidates] of Object.entries(aliases)) {
    if (mapped[canonical] === undefined) {
      for (const candidate of candidates) {
        if (source[candidate] !== undefined) {
          mapped[canonical] = source[candidate];
          break;
        }
      }
    }
  }
  return StrategyConfigSchema.parse(mapped);
}

export function normalizeAutomationRule(raw: unknown): AutomationRule {
  const envelope = asRecord(raw);
  const nested = asRecord(envelope.rule ?? envelope.item ?? envelope.data);
  const item = Object.keys(nested).length > 0 && envelope.id === undefined && envelope.ruleId === undefined ? nested : envelope;
  const actions = Array.isArray(item.actions) ? item.actions.map(normalizeSceneAction) : [];
  return AutomationRuleSchema.parse({
    ...item,
    id: String(item.id ?? item.ruleId ?? item.rule_id ?? '').trim(),
    name: String(item.name ?? item.title ?? '自动化规则'),
    enabled: item.enabled !== false,
    actions,
  });
}

export function normalizeHabitSuggestion(raw: unknown): HabitSuggestionCard {
  const item = asRecord(raw);
  const rawCoverage = item.coverage ?? item.coverageRate ?? item.coverage_rate;
  let coverage = typeof rawCoverage === 'number' ? rawCoverage : undefined;
  if (coverage !== undefined && coverage > 1) coverage /= 100;
  return {
    id: String(item.id ?? ''),
    title: String(item.title ?? '习惯建议'),
    description: String(item.description ?? ''),
    rationale: String(item.rationale ?? item.reason ?? ''),
    confidence: asNumber(item.confidence, coverage ?? 0.7),
    coverage,
    hitDays: item.hitDays === undefined ? undefined : asNumber(item.hitDays, 0),
    observationDays: item.observationDays === undefined ? undefined : asNumber(item.observationDays, 0),
    status: item.status === 'accepted' || item.status === 'dismissed' ? item.status : 'pending',
    createdAt: String(item.createdAt ?? item.created_at ?? new Date().toISOString()),
    ruleId: item.ruleId === undefined ? undefined : String(item.ruleId),
  };
}

function optionalFiniteNumber(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1) return true;
  if (value === 'false' || value === 0) return false;
  return undefined;
}

function normalizeDashboardRoom(raw: unknown, roomAlerts?: string[]): DashboardRoomSummary | null {
  const record = asRecord(raw);
  const roomId = String(record.roomId ?? record.room_id ?? record.id ?? '').trim();
  if (!roomId) return null;
  const rawAlarms = Array.isArray(record.alarms)
    ? record.alarms
    : Array.isArray(record.alerts)
      ? record.alerts
      : [];
  const alarms = rawAlarms
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      const alarm = asRecord(item);
      return String(alarm.message ?? alarm.reason ?? alarm.title ?? '').trim();
    })
    .filter(Boolean);
  const name = record.name ?? record.roomName ?? record.room_name;
  const updatedAt = record.updatedAt ?? record.updated_at;
  const alarmCountRaw = record.alarmCount
    ?? record.alarm_count
    ?? record.alertsCount
    ?? record.alertCount
    ?? record.alert_count;
  const activeDevicesRaw = record.activeDevices ?? record.active_devices;
  const activeDeviceCount = optionalFiniteNumber(record.activeDeviceCount ?? record.active_device_count)
    ?? (Array.isArray(activeDevicesRaw) ? activeDevicesRaw.length : undefined)
    ?? optionalFiniteNumber(record.activeCount ?? record.active_count);
  return {
    roomId,
    name: typeof name === 'string' && name.trim() ? name.trim() : undefined,
    temperature: optionalFiniteNumber(record.temperature ?? record.temp),
    humidity: optionalFiniteNumber(record.humidity),
    illuminance: optionalFiniteNumber(record.illuminance ?? record.light ?? record.lux),
    occupancy: optionalBoolean(record.occupancy ?? record.occupied ?? record.occupancyDetected ?? record.presence),
    sensorOnline: optionalBoolean(record.sensorOnline ?? record.sensor_online ?? record.online),
    deviceCount: optionalFiniteNumber(record.deviceCount ?? record.device_count),
    onlineDeviceCount: optionalFiniteNumber(
      record.onlineDeviceCount ?? record.online_device_count ?? record.onlineCount ?? record.online_count
    ),
    activeDeviceCount,
    alarmCount: optionalFiniteNumber(alarmCountRaw) ?? (alarms.length > 0 ? alarms.length : roomAlerts?.length),
    alarms: alarms.length > 0 ? alarms : roomAlerts && roomAlerts.length > 0 ? roomAlerts : undefined,
    updatedAt: typeof updatedAt === 'string' ? updatedAt : undefined,
  };
}

export function normalizeDashboardSummary(raw: unknown): DashboardSummary {
  const envelope = asRecord(raw);
  const data = asRecord(envelope.data ?? envelope.summary);
  const source = Object.keys(data).length > 0 ? { ...envelope, ...data } : envelope;
  const environment = asRecord(source.environment);
  const home = asRecord(source.home);
  const kpis = asRecord(source.kpis ?? source.deviceStats);
  const rawAlerts = collectArray(source, ['alerts']);
  const roomAlertMap = new Map<string, string[]>();
  for (const rawAlert of rawAlerts) {
    const alert = asRecord(rawAlert);
    const roomId = String(alert.roomId ?? alert.room_id ?? '').trim();
    if (!roomId) continue;
    const label = String(alert.title ?? alert.detail ?? alert.message ?? alert.reason ?? '').trim();
    if (!label) continue;
    const existing = roomAlertMap.get(roomId) ?? [];
    existing.push(label);
    roomAlertMap.set(roomId, existing);
  }
  const roomsRaw = Array.isArray(source.rooms)
    ? source.rooms
    : Array.isArray(source.roomSummaries)
      ? source.roomSummaries
      : Array.isArray(source.roomCards)
        ? source.roomCards
        : [];
  const rooms = roomsRaw
    .map((room) => {
      const roomId = String(asRecord(room).roomId ?? asRecord(room).room_id ?? asRecord(room).id ?? '').trim();
      return normalizeDashboardRoom(room, roomAlertMap.get(roomId));
    })
    .filter((room): room is DashboardRoomSummary => room !== null);
  const generatedAt = source.generatedAt ?? source.generated_at;
  const sourceLabel = source.source;
  const parsedOnlineDevices = optionalFiniteNumber(
    source.onlineDevices
      ?? source.online_devices
      ?? home.onlineCount
      ?? home.online_count
      ?? kpis.onlineDevices
      ?? kpis.online
  );
  const parsedOfflineDevices = optionalFiniteNumber(
    source.offlineDevices ?? source.offline_devices ?? home.offlineCount ?? home.offline_count ?? kpis.offlineDevices ?? kpis.offline
  );
  const offlineAlertCount = rawAlerts.filter((rawAlert) => {
    const alert = asRecord(rawAlert);
    const text = `${String(alert.id ?? '')} ${String(alert.title ?? '')} ${String(alert.detail ?? '')}`;
    return /offline|离线|sensor[_ -]?offline|传感器/i.test(text);
  }).length;
  const derivedOfflineAlerts = parsedOfflineDevices !== undefined
    ? Math.max(parsedOfflineDevices, offlineAlertCount)
    : rawAlerts.length > 0
      ? offlineAlertCount
      : undefined;
  return {
    generatedAt: typeof generatedAt === 'string' ? generatedAt : undefined,
    averageTemperature: optionalFiniteNumber(
      source.averageTemperature
        ?? source.avgTemperature
        ?? source.avgTemp
        ?? home.temperatureAvg
        ?? home.temperature_avg
        ?? environment.averageTemperature
    ),
    averageHumidity: optionalFiniteNumber(
      source.averageHumidity
        ?? source.avgHumidity
        ?? home.humidityAvg
        ?? home.humidity_avg
        ?? environment.averageHumidity
    ),
    totalDevices: optionalFiniteNumber(
      source.totalDevices ?? source.total_devices ?? home.deviceCount ?? home.device_count ?? kpis.totalDevices ?? kpis.total
    ),
    onlineDevices: parsedOnlineDevices,
    activeDevices: optionalFiniteNumber(
      source.activeDevices
        ?? source.active_devices
        ?? home.activeDeviceCount
        ?? home.active_device_count
        ?? kpis.activeDevices
        ?? kpis.active
    ),
    offlineDevices: parsedOfflineDevices,
    offlineAlerts: optionalFiniteNumber(
      source.offlineAlerts
        ?? source.offline_alerts
        ?? derivedOfflineAlerts
        ?? kpis.offlineAlerts
    ),
    rooms,
    source: typeof sourceLabel === 'string' ? sourceLabel : undefined,
  };
}

const activityTypes = new Set<ActivityType>(['device', 'scene', 'environment', 'automation', 'alert', 'system']);

function collectArray(raw: unknown, keys: string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  const record = asRecord(raw);
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return [];
}

function normalizeActivityType(value: unknown): ActivityType {
  const raw = String(value ?? '').toLowerCase();
  if (raw.includes('scene') || raw.includes('场景')) return 'scene';
  if (raw.includes('env') || raw.includes('climate') || raw.includes('环境')) return 'environment';
  if (raw.includes('auto') || raw.includes('habit') || raw.includes('自动化')) return 'automation';
  if (raw.includes('alert') || raw.includes('alarm') || raw.includes('告警')) return 'alert';
  if (raw.includes('device') || raw.includes('operation') || raw.includes('设备')) return 'device';
  return activityTypes.has(raw as ActivityType) ? (raw as ActivityType) : 'system';
}

export function normalizeActivityList(raw: unknown): ActivityItem[] {
  const list = collectArray(raw, ['activities', 'items', 'events', 'timeline', 'data']);
  return list
    .map((entry, index): ActivityItem | null => {
      const envelope = asRecord(entry);
      const nested = asRecord(envelope.item ?? envelope.event ?? envelope.data);
      const item = Object.keys(nested).length > 0 ? { ...envelope, ...nested } : envelope;
      const timestampRaw = item.timestamp ?? item.createdAt ?? item.created_at ?? item.time ?? item.updatedAt;
      const timestamp = typeof timestampRaw === 'string' ? timestampRaw : '';
      if (!timestamp || Number.isNaN(new Date(timestamp).getTime())) return null;
      const type = normalizeActivityType(item.type ?? item.kind ?? item.category ?? item.eventType);
      const descriptionRaw = item.description ?? item.detail ?? item.message;
      const description = typeof descriptionRaw === 'string' && descriptionRaw.trim() ? descriptionRaw.trim() : undefined;
      const rawTitle = item.title ?? item.name ?? item.summary ?? item.label;
      const title = typeof rawTitle === 'string' && rawTitle.trim()
        ? rawTitle.trim()
        : description ?? `${type} 活动`;
      const roomId = item.roomId ?? item.room_id;
      const deviceId = item.deviceId ?? item.device_id;
      const sceneId = item.sceneId ?? item.scene_id;
      const status = item.status;
      return {
        id: String(item.id ?? `${type}-${timestamp}-${index}`),
        type,
        title,
        description: description && description !== title ? description : undefined,
        timestamp,
        roomId: typeof roomId === 'string' ? roomId : undefined,
        deviceId: typeof deviceId === 'string' ? deviceId : undefined,
        sceneId: typeof sceneId === 'string' ? sceneId : undefined,
        status: typeof status === 'string' ? status : undefined,
      };
    })
    .filter((item): item is ActivityItem => item !== null);
}
