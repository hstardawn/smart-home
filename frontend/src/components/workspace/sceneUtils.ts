import type {
  CapabilitySpec,
  CapabilityValue,
  DeviceDTO,
  EnvironmentSimulation,
  SceneAction,
  SceneDTO,
} from '../../types/schema';

const QUICK_SCENE_PRIORITY = ['home', 'away', 'sleep'];

export function orderedScenes(scenes: SceneDTO[]): SceneDTO[] {
  const rank = new Map(QUICK_SCENE_PRIORITY.map((id, index) => [id, index]));
  return scenes
    .map((scene, index) => ({ scene, index }))
    .sort((a, b) => {
      const rankA = rank.get(a.scene.sceneId) ?? QUICK_SCENE_PRIORITY.length;
      const rankB = rank.get(b.scene.sceneId) ?? QUICK_SCENE_PRIORITY.length;
      if (rankA !== rankB) return rankA - rankB;
      return a.index - b.index;
    })
    .map(({ scene }) => scene);
}

export type SceneActionRow = Omit<SceneAction, 'capabilityKey' | 'value' | 'delayMs'> & {
  capabilityKey: string;
  value: CapabilityValue;
  delayMs: number;
  selected: boolean;
};
export type SceneActionDraft = SceneActionRow;

export type SceneTemplateId = 'home' | 'away' | 'sleep' | 'movie' | 'reading';

export interface SceneTemplateDefinition {
  id: SceneTemplateId;
  name: string;
  description: string;
}

export const SCENE_TEMPLATES: SceneTemplateDefinition[] = [
  { id: 'home', name: '回家', description: '开启客厅照明与舒适温控，打开纱帘迎接归家' },
  { id: 'away', name: '离家', description: '关闭全屋照明、空调与电器，收合窗帘并上锁' },
  { id: 'sleep', name: '睡眠', description: '关闭公共区域照明，主卧保持柔和夜灯与静音温控' },
  { id: 'movie', name: '观影', description: '调暗客厅灯光、收合窗帘并保持舒适观影温度' },
  { id: 'reading', name: '阅读', description: '点亮书房阅读灯，调整色温并保持适宜温度' },
];

export interface SimulationStatusDisplay {
  label: string;
  color: 'green' | 'blue' | 'default' | 'gold' | 'red';
  description: string;
}

export function defaultCapabilityValue(capability: CapabilitySpec): CapabilityValue {
  if (capability.type === 'boolean') return capability.key === 'locked';
  if (capability.type === 'range') return capability.min;
  if (capability.type === 'enum') return capability.options[0]?.value ?? '';
  return 0;
}

function clampRangeValue(capability: Extract<CapabilitySpec, { type: 'range' }>, desired: unknown): number {
  const numeric = typeof desired === 'number' && Number.isFinite(desired) ? desired : (capability.min + capability.max) / 2;
  const clamped = Math.min(capability.max, Math.max(capability.min, numeric));
  const steps = Math.round((clamped - capability.min) / capability.step);
  const aligned = capability.min + steps * capability.step;
  return Number(Math.min(capability.max, Math.max(capability.min, aligned)).toFixed(6));
}

function coerceCapabilityValue(capability: CapabilitySpec, desired: unknown): CapabilityValue {
  if (capability.type === 'boolean') {
    if (typeof desired === 'boolean') return desired;
    if (typeof desired === 'string') {
      if (['true', 'on', '1', '开启', '上锁'].includes(desired.toLowerCase())) return true;
      if (['false', 'off', '0', '关闭', '解锁'].includes(desired.toLowerCase())) return false;
    }
    return defaultCapabilityValue(capability);
  }
  if (capability.type === 'range') return clampRangeValue(capability, desired);
  if (capability.type === 'enum') {
    if (typeof desired === 'string') {
      const exact = capability.options.find((option) => option.value === desired);
      if (exact) return exact.value;
      const byLabel = capability.options.find((option) => option.label === desired);
      if (byLabel) return byLabel.value;
    }
    return capability.options[0]?.value ?? '';
  }
  return typeof desired === 'boolean' || typeof desired === 'string' || typeof desired === 'number'
    ? desired
    : 0;
}

function isValidCapabilityValue(capability: CapabilitySpec, value: unknown): value is CapabilityValue {
  if (capability.type === 'boolean') return typeof value === 'boolean';
  if (capability.type === 'range') {
    return typeof value === 'number' && Number.isFinite(value) && value >= capability.min && value <= capability.max;
  }
  if (capability.type === 'enum') return typeof value === 'string' && capability.options.some((option) => option.value === value);
  return typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function currentCapabilityValue(device: DeviceDTO, capability: CapabilitySpec): CapabilityValue {
  const current = device.state[capability.key];
  return isValidCapabilityValue(capability, current) ? current : defaultCapabilityValue(capability);
}

function findWritableCapability(device: DeviceDTO, keys: string[]): CapabilitySpec | undefined {
  for (const key of keys) {
    const match = device.capabilities.find((cap) => cap.writable && cap.key === key);
    if (match) return match;
  }
  return undefined;
}

function detectDeviceKind(device: DeviceDTO): 'light' | 'ac' | 'curtain' | 'lock' | 'humidifier' | 'other' {
  const keys = new Set(device.capabilities.filter((cap) => cap.writable).map((cap) => cap.key));
  if (keys.has('targetHumidity')) return 'humidifier';
  if (keys.has('locked')) return 'lock';
  if (keys.has('openness')) return 'curtain';
  if (keys.has('brightness') || keys.has('colorTemp')) return 'light';
  if (keys.has('targetTemp')) return 'ac';
  const text = `${device.deviceType} ${device.name} ${device.deviceId}`.toLowerCase();
  if (/humidif|加湿/.test(text)) return 'humidifier';
  if (/门锁|门禁|smart[-_ ]?lock|door[-_ ]?lock/.test(text)) return 'lock';
  if (/curtain|blind|窗帘|纱帘|百叶/.test(text)) return 'curtain';
  if (/light|lamp|照明|灯|调光/.test(text)) return 'light';
  if (/空调|air[-_ ]?condition|hvac|温控/.test(text)) return 'ac';
  return 'other';
}

function detectRoomZone(device: DeviceDTO): 'living' | 'bedroom' | 'study' | 'other' {
  const text = `${device.roomId} ${device.name}`.toLowerCase();
  if (/living|客厅|起居|公共|common/.test(text)) return 'living';
  if (/bedroom|主卧|次卧|卧室|睡/.test(text)) return 'bedroom';
  if (/study|书房|阅读|read/.test(text)) return 'study';
  return 'other';
}

function appendAction(
  actions: SceneActionRow[],
  seen: Set<string>,
  device: DeviceDTO,
  capability: CapabilitySpec | undefined,
  desired: unknown,
  delayMs: number
) {
  if (!capability || !capability.writable) return;
  const key = `${device.deviceId}:${capability.key}`;
  if (seen.has(key)) return;
  seen.add(key);
  const value = coerceCapabilityValue(capability, desired);
  actions.push({
    deviceId: device.deviceId,
    capabilityKey: capability.key,
    value,
    patch: { [capability.key]: value },
    delayMs: Math.max(0, Math.round(delayMs)),
    selected: true,
  });
}

function pickDevices(devices: DeviceDTO[], kind: ReturnType<typeof detectDeviceKind>, zone?: ReturnType<typeof detectRoomZone>): DeviceDTO[] {
  const matching = devices.filter((device) => detectDeviceKind(device) === kind);
  if (!zone) return matching;
  const zoned = matching.filter((device) => detectRoomZone(device) === zone);
  return zoned.length > 0 ? zoned : matching;
}

export function buildSceneActionsFromCurrentState(devicesById: Record<string, DeviceDTO>): SceneActionRow[] {
  return Object.values(devicesById).flatMap((device) =>
    device.capabilities
      .filter((capability) => capability.writable)
      .map((capability) => {
        const value = currentCapabilityValue(device, capability);
        return {
          deviceId: device.deviceId,
          capabilityKey: capability.key,
          value,
          patch: { [capability.key]: value },
          delayMs: 0,
          selected: true,
        };
      })
  );
}

export function buildSceneTemplateActions(
  templateId: SceneTemplateId,
  devicesById: Record<string, DeviceDTO>
): SceneActionRow[] {
  const devices = Object.values(devicesById);
  const actions: SceneActionRow[] = [];
  const seen = new Set<string>();
  const add = (device: DeviceDTO, capability: CapabilitySpec | undefined, desired: unknown, delayMs: number) =>
    appendAction(actions, seen, device, capability, desired, delayMs);

  const powerCap = (device: DeviceDTO) => findWritableCapability(device, ['power', 'switch', 'enabled', 'on']);
  const lights = devices.filter((device) => detectDeviceKind(device) === 'light');
  const acs = devices.filter((device) => detectDeviceKind(device) === 'ac');
  const curtains = devices.filter((device) => detectDeviceKind(device) === 'curtain');
  const locks = devices.filter((device) => detectDeviceKind(device) === 'lock');

  if (templateId === 'home') {
    pickDevices(devices, 'light', 'living').forEach((device, index) => {
      add(device, powerCap(device), true, index * 40);
      add(device, findWritableCapability(device, ['brightness', 'bright', 'level']), 80, 80 + index * 40);
      add(device, findWritableCapability(device, ['colorTemp', 'color_temp', 'colorTemperature']), 3800, 140 + index * 40);
    });
    pickDevices(devices, 'curtain', 'living').forEach((device, index) => {
      add(device, findWritableCapability(device, ['openness', 'position', 'openPercent']), 65, 260 + index * 50);
    });
    pickDevices(devices, 'ac', 'living').forEach((device, index) => {
      add(device, powerCap(device), true, 360 + index * 60);
      add(device, findWritableCapability(device, ['targetTemp', 'target_temp', 'temperature']), 26, 450 + index * 60);
      add(device, findWritableCapability(device, ['mode', 'hvacMode']), 'cool', 540 + index * 60);
    });
    return actions;
  }

  if (templateId === 'away') {
    lights.forEach((device, index) => add(device, powerCap(device), false, index * 40));
    acs.forEach((device, index) => add(device, powerCap(device), false, 200 + index * 40));
    curtains.forEach((device, index) => {
      add(device, findWritableCapability(device, ['openness', 'position', 'openPercent']), 0, 320 + index * 40);
    });
    locks.forEach((device, index) => {
      add(device, findWritableCapability(device, ['locked', 'lock']), true, 460 + index * 40);
    });
    devices
      .filter((device) => ['humidifier', 'other'].includes(detectDeviceKind(device)))
      .forEach((device, index) => add(device, powerCap(device), false, 540 + index * 40));
    return actions;
  }

  if (templateId === 'sleep') {
    lights.forEach((device, index) => {
      if (detectRoomZone(device) === 'bedroom') {
        add(device, powerCap(device), true, 120 + index * 40);
        add(device, findWritableCapability(device, ['brightness', 'bright', 'level']), 15, 180 + index * 40);
        add(device, findWritableCapability(device, ['colorTemp', 'color_temp', 'colorTemperature']), 2700, 240 + index * 40);
      } else {
        add(device, powerCap(device), false, index * 40);
      }
    });
    curtains.forEach((device, index) => {
      add(device, findWritableCapability(device, ['openness', 'position', 'openPercent']), 0, 320 + index * 40);
    });
    const targetAc = pickDevices(devices, 'ac', 'bedroom')[0] ?? pickDevices(devices, 'ac', 'living')[0];
    if (targetAc) {
      add(targetAc, powerCap(targetAc), true, 420);
      add(targetAc, findWritableCapability(targetAc, ['targetTemp', 'target_temp', 'temperature']), 25, 500);
      add(targetAc, findWritableCapability(targetAc, ['mode', 'hvacMode']), 'cool', 560);
      add(targetAc, findWritableCapability(targetAc, ['fanSpeed', 'fan_speed', 'windSpeed']), 'low', 620);
    }
    locks.forEach((device, index) => {
      add(device, findWritableCapability(device, ['locked', 'lock']), true, 680 + index * 40);
    });
    return actions;
  }

  if (templateId === 'movie') {
    const targetLights = pickDevices(devices, 'light', 'living');
    const targetIds = new Set(targetLights.map((device) => device.deviceId));
    lights.forEach((device) => {
      if (!targetIds.has(device.deviceId)) add(device, powerCap(device), false, 180);
    });
    targetLights.slice(0, 2).forEach((device, index) => {
      add(device, powerCap(device), true, index * 40);
      add(device, findWritableCapability(device, ['brightness', 'bright', 'level']), 15, 80 + index * 40);
      add(device, findWritableCapability(device, ['colorTemp', 'color_temp', 'colorTemperature']), 2700, 140 + index * 40);
    });
    curtains.forEach((device, index) => {
      add(device, findWritableCapability(device, ['openness', 'position', 'openPercent']), 0, 280 + index * 40);
    });
    const targetAc = pickDevices(devices, 'ac', 'living')[0];
    if (targetAc) {
      add(targetAc, powerCap(targetAc), true, 400);
      add(targetAc, findWritableCapability(targetAc, ['targetTemp', 'target_temp', 'temperature']), 25, 480);
      add(targetAc, findWritableCapability(targetAc, ['mode', 'hvacMode']), 'cool', 540);
      add(targetAc, findWritableCapability(targetAc, ['fanSpeed', 'fan_speed', 'windSpeed']), 'low', 600);
    }
    return actions;
  }

  const targetLights = pickDevices(devices, 'light', 'study');
  const targetIds = new Set(targetLights.map((device) => device.deviceId));
  lights.forEach((device) => {
    if (!targetIds.has(device.deviceId)) add(device, powerCap(device), false, 0);
  });
  targetLights.forEach((device, index) => {
    add(device, powerCap(device), true, 120 + index * 40);
    add(device, findWritableCapability(device, ['brightness', 'bright', 'level']), 90, 180 + index * 40);
    add(device, findWritableCapability(device, ['colorTemp', 'color_temp', 'colorTemperature']), 4200, 240 + index * 40);
  });
  pickDevices(devices, 'curtain', 'study').forEach((device, index) => {
    add(device, findWritableCapability(device, ['openness', 'position', 'openPercent']), 85, 320 + index * 40);
  });
  const targetAc = pickDevices(devices, 'ac', 'study')[0] ?? pickDevices(devices, 'ac', 'living')[0];
  if (targetAc) {
    add(targetAc, powerCap(targetAc), true, 420);
    add(targetAc, findWritableCapability(targetAc, ['targetTemp', 'target_temp', 'temperature']), 26, 500);
    add(targetAc, findWritableCapability(targetAc, ['mode', 'hvacMode']), 'cool', 560);
    add(targetAc, findWritableCapability(targetAc, ['fanSpeed', 'fan_speed', 'windSpeed']), 'low', 620);
  }
  return actions;
}

export function formatCapabilityValue(
  capability: CapabilitySpec | undefined,
  value: CapabilityValue | undefined,
  capabilityKey?: string
): string {
  if (value === undefined) return '未设置';
  if (capability?.type === 'boolean' || typeof value === 'boolean') {
    if (capability?.key === 'locked' || capabilityKey === 'locked') return value ? '上锁' : '解锁';
    return value ? '开启' : '关闭';
  }
  if (capability?.type === 'enum') {
    const matched = capability.options.find((option) => option.value === String(value));
    return matched?.label ?? String(value);
  }
  if (typeof value === 'number') {
    const unit = capability && (capability.type === 'range' || capability.type === 'readonly') ? capability.unit ?? '' : '';
    return `${value}${unit}`;
  }
  return String(value);
}

function actionEntries(action: SceneAction): Array<[string, CapabilityValue]> {
  if (action.capabilityKey) return [[action.capabilityKey, action.value ?? true]];
  return Object.entries(action.patch ?? {});
}

export function formatSceneActionPreview(action: SceneAction, devicesById: Record<string, DeviceDTO>): string {
  const device = devicesById[action.deviceId];
  const deviceName = device?.name ?? `设备 ${action.deviceId}`;
  const entries = actionEntries(action);
  if (entries.length === 0) return `${deviceName} · 未配置能力 · 立即执行`;
  const capabilityText = entries
    .map(([key, value]) => {
      const capability = device?.capabilities.find((cap) => cap.key === key);
      return `${capability?.label ?? key}：${formatCapabilityValue(capability, value, key)}`;
    })
    .join('、');
  const delayText = action.delayMs > 0 ? `延时 ${action.delayMs} ms` : '立即执行';
  return `${deviceName} · ${capabilityText} · ${delayText}`;
}

export function formatSceneExecutionStatusLabel(status: string): string {
  const normalized = status.trim().toUpperCase();
  if (['RUNNING', 'IN_PROGRESS', 'EXECUTING'].includes(normalized)) return '执行中';
  if (['PENDING', 'QUEUED', 'ACCEPTED'].includes(normalized)) return '等待执行';
  if (['SUCCEEDED', 'COMPLETED', 'SUCCESS'].includes(normalized)) return '已完成';
  if (normalized === 'PARTIAL') return '部分完成';
  if (['FAILED', 'ERROR'].includes(normalized)) return '执行失败';
  if (normalized === 'CANCELLED') return '已取消';
  return /[\u4e00-\u9fff]/.test(status) ? status : '状态未知';
}

export function getSimulationStatusDisplay(simulation: EnvironmentSimulation | null | undefined): SimulationStatusDisplay {
  if (!simulation) {
    return { label: '未加载', color: 'default', description: '尚未获取自主环境模拟状态' };
  }
  const status = simulation.status.toLowerCase();
  if (/error|fail|异常|失败/.test(status)) {
    return { label: '运行异常', color: 'red', description: simulation.lastPolicyExplanation ?? '自主环境模拟最近一次运行失败' };
  }
  if (!simulation.enabled) {
    return { label: '已停止', color: 'default', description: simulation.lastPolicyExplanation ?? '自主环境模拟当前未开启' };
  }
  if (/pause|暂停/.test(status)) {
    return { label: '已暂停', color: 'gold', description: simulation.lastPolicyExplanation ?? '自主环境模拟已暂停' };
  }
  if (/starting|pending|初始化|启动/.test(status)) {
    return { label: '启动中', color: 'blue', description: simulation.lastPolicyExplanation ?? '正在启动自主环境模拟' };
  }
  return {
    label: '运行中',
    color: 'green',
    description: simulation.lastPolicyExplanation ?? `每 ${simulation.intervalSeconds} 秒自动评估一次环境策略`,
  };
}

export function formatWorkspaceTimestamp(value: string | undefined): string {
  if (!value) return '暂无更新';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '暂无更新';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
