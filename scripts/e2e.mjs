#!/usr/bin/env node
import crypto from 'node:crypto';
import process from 'node:process';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:8888').replace(/\/+$/, '');
const SUFFIX = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

const CREDENTIALS = {
  admin: {
    username: process.env.ADMIN_USER || 'admin',
    password: process.env.PASSWORD || process.env.ADMIN_PASSWORD || 'admin123',
  },
  guest: {
    username: process.env.GUEST_USER || 'guest',
    password: process.env.GUEST_PASSWORD || 'guest123',
  },
};

const cleanups = new Map();
const ownedFurnitureIds = new Set();
const ownedDeviceIds = new Set();
const ownedTypes = new Map();
const ownedRuleIds = new Set();
const faultArmedDevices = new Set();
const touchedDevices = new Set();
const touchedEnvRooms = new Set();
const envBaseline = new Map();
const baselineDevices = new Map();

let adminToken = null;
let adminUser = null;
let guestToken = null;
let guestUser = null;
let initialSnapshot = null;
let initialFloorplan = null;
let simulationBaseline = null;
let requestSequence = 0;
let completedSteps = 0;

function logStep(name) {
  completedSteps += 1;
  console.log(`\n[${String(completedSteps).padStart(2, '0')}] ${name}`);
}

function ok(message) {
  console.log(`  ✓ ${message}`);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pick(object, keys) {
  if (!isObject(object)) return undefined;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(object, key) && object[key] !== undefined) {
      return object[key];
    }
  }
  return undefined;
}

function snippet(value, limit = 360) {
  const text = typeof value === 'string' ? value : safeStringify(value);
  return text.replace(/\s+/g, ' ').slice(0, limit);
}

function safeStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function check(condition, message, details) {
  if (condition) return;
  const suffix = details === undefined ? '' : `；实际值: ${snippet(details)}`;
  throw new Error(`断言失败：${message}${suffix}`);
}

function checkStatus(response, expected, message) {
  const accepted = Array.isArray(expected) ? expected.includes(response.status) : response.status === expected;
  check(
    accepted,
    `${message}（期望 HTTP ${Array.isArray(expected) ? expected.join('/') : expected}，实际 ${response.status}）`,
    response.text || response.json
  );
  return response;
}

function checkOk(response, message) {
  check(
    response.status >= 200 && response.status < 300,
    `${message}（期望 2xx，实际 HTTP ${response.status}）`,
    response.text || response.json
  );
  return response;
}

function num(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function bool(value) {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function valuesEqual(a, b) {
  if (typeof a === 'number' || typeof b === 'number') {
    const left = num(a);
    const right = num(b);
    return left !== null && right !== null && Math.abs(left - right) < 1e-6;
  }
  return a === b;
}

function nextRequestId(prefix = 'e2e') {
  requestSequence += 1;
  return `${prefix}-${SUFFIX}-${requestSequence}`;
}

function markAllDevicesTouched() {
  if (!initialSnapshot) return;
  for (const device of initialSnapshot.devices) {
    const id = deviceIdOf(device);
    if (id) touchedDevices.add(id);
  }
}

function addCleanup(key, fn) {
  cleanups.set(key, fn);
}

async function removeCleanup(key) {
  cleanups.delete(key);
}

function deepClone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function extractArray(body, preferredKeys = []) {
  if (Array.isArray(body)) return body;
  if (!isObject(body)) return null;
  for (const key of preferredKeys) {
    if (Array.isArray(body[key])) return body[key];
    if (isObject(body[key]) && Array.isArray(body[key].items)) return body[key].items;
    if (isObject(body[key]) && Array.isArray(body[key].suggestions)) return body[key].suggestions;
  }
  for (const wrapper of ['data', 'result', 'payload']) {
    if (isObject(body[wrapper])) {
      const nested = extractArray(body[wrapper], preferredKeys);
      if (Array.isArray(nested)) return nested;
    }
  }
  return null;
}

function extractObject(body, preferredKeys = []) {
  if (!isObject(body)) return null;
  for (const key of preferredKeys) {
    if (isObject(body[key])) return body[key];
  }
  for (const wrapper of ['data', 'result', 'payload']) {
    if (isObject(body[wrapper])) {
      const nested = extractObject(body[wrapper], preferredKeys);
      if (nested) return nested;
    }
  }
  return body;
}

function tokenFrom(body) {
  const candidate = pick(body, ['token', 'accessToken', 'access_token', 'jwt']);
  if (typeof candidate === 'string' && candidate.trim()) return candidate;
  const nested = extractObject(body, ['data', 'auth', 'result']);
  const nestedToken = pick(nested, ['token', 'accessToken', 'access_token', 'jwt']);
  return typeof nestedToken === 'string' && nestedToken.trim() ? nestedToken : null;
}

function userFrom(body) {
  const direct = pick(body, ['user', 'profile', 'account']);
  if (isObject(direct)) return direct;
  const nested = extractObject(body, ['data', 'result']);
  const nestedUser = pick(nested, ['user', 'profile', 'account']);
  return isObject(nestedUser) ? nestedUser : nested;
}

async function request(method, path, options = {}) {
  const {
    token,
    body,
    rawBody,
    contentType,
    accept = 'application/json',
    headers = {},
  } = options;
  const requestHeaders = { Accept: accept, ...headers };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;

  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
    if (contentType) requestHeaders['Content-Type'] = contentType;
  } else if (body !== undefined) {
    payload = typeof body === 'string' ? body : JSON.stringify(body);
    requestHeaders['Content-Type'] = contentType || 'application/json';
  }

  const url = path.startsWith('http') ? path : `${BASE_URL}${path.startsWith('/') ? '' : '/'}${path}`;
  let response;
  try {
    response = await fetch(url, { method, headers: requestHeaders, body: payload });
  } catch (error) {
    throw new Error(`${method} ${path} 请求失败（${url}）：${error.message}`);
  }

  const text = await response.text();
  let json;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }
  return {
    method,
    path,
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    text,
    json,
  };
}

async function requestFirst(method, paths, options = {}) {
  let last;
  for (const path of paths) {
    last = await request(method, path, options);
    if (last.status !== 404 && last.status !== 405) return last;
  }
  return last;
}

async function login(role) {
  const credentials = CREDENTIALS[role];
  const response = await request('POST', '/api/auth/login', {
    body: { username: credentials.username, password: credentials.password },
  });
  check(
    response.status >= 200 && response.status < 300,
    `${role} 登录失败（用户 ${credentials.username}）。请检查种子账号，或设置 ${role === 'admin' ? 'ADMIN_USER/PASSWORD' : 'GUEST_USER/GUEST_PASSWORD'}`,
    response.text || response.json
  );
  const token = tokenFrom(response.json);
  check(Boolean(token), `${role} 登录响应缺少 JWT token`, response.json);
  const user = userFrom(response.json) || {};
  return { token, user, response };
}

async function getFloorplan(token) {
  const response = await request('GET', '/api/floorplan', { token });
  checkOk(response, '获取户型失败');
  const plan = extractObject(response.json, ['floorplan', 'data', 'result']);
  check(isObject(plan), '户型响应必须是 JSON 对象', response.text);
  return plan;
}

function deviceIdOf(device) {
  const value = pick(device, ['deviceId', 'id']);
  return typeof value === 'string' ? value : null;
}

function capabilitiesOf(device) {
  const caps = pick(device, ['capabilities', 'caps']);
  return Array.isArray(caps) ? caps : [];
}

function capabilityKeyOf(capability) {
  const value = pick(capability, ['key', 'capabilityKey']);
  return typeof value === 'string' ? value : '';
}

function stateOf(device) {
  const state = pick(device, ['state', 'stateValues', 'values']);
  return isObject(state) ? state : {};
}

function manualOverridesOf(device) {
  const overrides = pick(device, ['manualOverrides', 'manual_overrides']);
  return Array.isArray(overrides) ? overrides : [];
}

async function getSnapshot(token) {
  const response = await requestFirst('GET', ['/api/devices/snapshot', '/api/devices'], { token });
  checkOk(response, '获取设备快照失败');
  const devices = Array.isArray(response.json)
    ? response.json
    : extractArray(response.json, ['devices', 'items']);
  check(Array.isArray(devices), '设备快照响应缺少 devices 数组', response.text);
  return { raw: response.json, devices, response };
}

async function getDeviceFromSnapshot(token, id) {
  const snapshot = await getSnapshot(token);
  const device = snapshot.devices.find((item) => deviceIdOf(item) === id);
  check(device, `快照中未找到设备 ${id}`, snapshot.devices.map(deviceIdOf));
  return device;
}

function commandPaths(id) {
  const encoded = encodeURIComponent(id);
  return [`/api/devices/${encoded}/commands`, `/api/devices/${encoded}/command`];
}

async function sendCommand(token, deviceId, capabilityKey, value, requestId = nextRequestId('cmd'), extra = {}) {
  touchedDevices.add(deviceId);
  return requestFirst('POST', commandPaths(deviceId), {
    token,
    body: {
      requestId,
      deviceId,
      capabilityKey,
      value,
      ...extra,
    },
  });
}

function checkCommandAccepted(response, message) {
  checkOk(response, message);
  const body = isObject(response.json) ? response.json : {};
  check(pick(body, ['accepted', 'ok', 'success']) === true, `${message}：响应 accepted 应为 true`, body);
  return body;
}

function capByKey(device, key) {
  return capabilitiesOf(device).find((capability) => capabilityKeyOf(capability) === key) || null;
}

function isWritableCapability(capability) {
  return Boolean(capability) && pick(capability, ['writable']) !== false && String(pick(capability, ['type']) || '').toLowerCase() !== 'readonly';
}

function alternativeValue(capability, original) {
  const type = String(pick(capability, ['type']) || '').toLowerCase();
  if (typeof original === 'boolean' || type === 'boolean' || type === 'bool') return !Boolean(original);
  const min = num(pick(capability, ['min'])) ?? 0;
  const max = num(pick(capability, ['max'])) ?? 100;
  const step = num(pick(capability, ['step'])) ?? 1;
  const originalNumber = num(original);
  if (originalNumber !== null) {
    const up = originalNumber + step;
    const down = originalNumber - step;
    if (up <= max) return up;
    if (down >= min) return down;
  }
  return Math.round(((min + max) / 2) / step) * step;
}

async function clearFault(deviceId) {
  const response = await request('POST', `/api/devices/${encodeURIComponent(deviceId)}/fault`, {
    token: adminToken,
    body: { mode: 'none', failCount: 0 },
  });
  if (response.ok) {
    faultArmedDevices.delete(deviceId);
    return true;
  }
  return false;
}

async function restoreCapability(deviceId, capabilityKey, value) {
  const baseline = baselineDevices.get(deviceId);
  const current = await getDeviceFromSnapshot(adminToken, deviceId);
  if (current && valuesEqual(stateOf(current)[capabilityKey], value)) {
    touchedDevices.add(deviceId);
    return;
  }
  const response = await sendCommand(adminToken, deviceId, capabilityKey, value, nextRequestId('restore'));
  checkCommandAccepted(response, `恢复设备 ${deviceId}.${capabilityKey} 失败`);
  if (baseline) touchedDevices.add(deviceId);
}

async function restoreDeviceBaseline(deviceId) {
  if (!baselineDevices.has(deviceId)) return;
  const baseline = baselineDevices.get(deviceId);
  let current;
  try {
    current = await getDeviceFromSnapshot(adminToken, deviceId);
  } catch {
    return;
  }
  const currentState = stateOf(current);
  const baseState = stateOf(baseline);
  for (const capability of capabilitiesOf(baseline)) {
    const key = capabilityKeyOf(capability);
    if (!key || !isWritableCapability(capability)) continue;
    if (!Object.prototype.hasOwnProperty.call(baseState, key)) continue;
    if (valuesEqual(currentState[key], baseState[key])) continue;
    const response = await sendCommand(adminToken, deviceId, key, baseState[key], nextRequestId('restore-all'));
    if (!response.ok) {
      throw new Error(`恢复 ${deviceId}.${key} 失败：HTTP ${response.status} ${snippet(response.text)}`);
    }
  }

  current = await getDeviceFromSnapshot(adminToken, deviceId);
  const currentOverrides = manualOverridesOf(current);
  const baselineOverrides = manualOverridesOf(baseline);
  if (snippet(currentOverrides) !== snippet(baselineOverrides)) {
    const resetDto = {
      ...current,
      deviceId,
      state: deepClone(baseState),
      manualOverrides: deepClone(baselineOverrides),
    };
    await request('PUT', `/api/devices/${encodeURIComponent(deviceId)}`, {
      token: adminToken,
      body: resetDto,
    });
  }
}

function normalizeCsvHeader(text) {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || 'id,name,category,roomId,deviceId,x,y,z,rotationY,width,height,depth,notes';
  return firstLine.replace(/^\uFEFF/, '').split(',').map((cell) => cell.trim().replace(/^"|"$/g, ''));
}

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csvCellForHeader(column, item) {
  const key = column.trim().replace(/^\uFEFF/, '').toLowerCase();
  switch (key) {
    case 'id':
      return item.id;
    case 'name':
      return item.name;
    case 'category':
    case 'type':
      return item.category;
    case 'roomid':
    case 'room_id':
    case 'room':
      return item.roomId;
    case 'deviceid':
    case 'device_id':
    case 'device':
      return item.deviceId ?? '';
    case 'position':
    case 'pos':
      return JSON.stringify(item.position);
    case 'x':
    case 'positionx':
    case 'position_x':
      return item.position[0];
    case 'y':
    case 'positiony':
    case 'position_y':
      return item.position[1];
    case 'z':
    case 'positionz':
    case 'position_z':
      return item.position[2];
    case 'rotationy':
    case 'rotation_y':
      return item.rotationY;
    case 'dimensions':
    case 'size':
      return JSON.stringify(item.dimensions);
    case 'width':
    case 'dimensionsx':
    case 'dimensions_x':
    case 'dx':
      return item.dimensions[0];
    case 'height':
    case 'dimensionsy':
    case 'dimensions_y':
    case 'dy':
      return item.dimensions[1];
    case 'depth':
    case 'dimensionsz':
    case 'dimensions_z':
    case 'dz':
      return item.dimensions[2];
    case 'notes':
    case 'description':
      return item.notes || '';
    default:
      return '';
  }
}

function makeFurnitureBatch(prefix, roomId, compact = false) {
  return Array.from({ length: 20 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0');
    const position = compact
      ? [Number((0.85 + (index % 2) * 0.45).toFixed(2)), 0, Number((0.1 + Math.floor(index / 2) * 0.32).toFixed(2))]
      : [
          Number((-3.8 + (index % 10) * 0.42).toFixed(2)),
          0,
          Number((-2.6 + Math.floor(index / 10) * 0.55).toFixed(2)),
        ];
    return {
      id: `${prefix}-${SUFFIX}-${number}`,
      name: `E2E-${prefix}-${number}-${SUFFIX}`,
      category: 'table',
      roomId,
      deviceId: null,
      position,
      rotationY: 0,
      dimensions: compact ? [0.2, 0.2, 0.2] : [0.3, 0.2, 0.3],
      notes: `e2e ${prefix}`,
    };
  });
}

function makeHumidifierType() {
  const code = `humidifier-${SUFFIX}`;
  return {
    code,
    name: `加湿器 ${SUFFIX}`,
    category: 'humidifier',
    icon: 'droplets',
    modelKey: code,
    defaultDimensions: [0.36, 0.42, 0.36],
    defaultWidth: 0.36,
    defaultHeight: 0.42,
    defaultDepth: 0.36,
    capabilities: [
      { key: 'power', label: '电源开关', type: 'boolean', writable: true },
      { key: 'targetHumidity', label: '目标湿度', type: 'range', writable: true, min: 30, max: 80, step: 1, unit: '%' },
      { key: 'waterLevel', label: '水位', type: 'readonly', writable: false, unit: '%' },
    ],
    defaultState: { power: false, targetHumidity: 50, waterLevel: 80 },
    description: '端到端动态类型验收',
  };
}

function findThermalDecision(root) {
  const seen = new Set();
  function visit(value, depth) {
    if (!isObject(value) || seen.has(value) || depth > 6) return null;
    seen.add(value);

    let target = num(pick(value, ['targetTemp', 'targetTemperature', 'setpoint', 'temperature']));
    if (target === null) {
      const capKey = pick(value, ['capabilityKey', 'capability']);
      if (capKey === 'targetTemp') target = num(pick(value, ['value', 'target']));
    }
    const mode = pick(value, ['mode', 'thermalMode', 'hvacMode']);
    const power = bool(pick(value, ['power', 'running', 'on']));
    const reason = pick(value, ['reason', 'explanation', 'summary', 'message']);
    if (target !== null && (typeof mode === 'string' || power !== null) && typeof reason === 'string' && reason.trim()) {
      return {
        targetTemp: target,
        mode: typeof mode === 'string' ? mode.toLowerCase() : '',
        power,
        reason,
      };
    }

    for (const key of ['thermal', 'decision', 'evaluation', 'climate', 'result', 'data', 'payload']) {
      if (isObject(value[key]) || Array.isArray(value[key])) {
        const nested = visit(value[key], depth + 1);
        if (nested) return nested;
      }
    }
    for (const child of Object.values(value)) {
      if (isObject(child) || Array.isArray(child)) {
        const nested = visit(child, depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  }
  return visit(root, 0);
}

function findStringDeep(root, keys, depth = 0) {
  if (!isObject(root) || depth > 5) return '';
  for (const key of keys) {
    if (typeof root[key] === 'string' && root[key].trim()) return root[key];
  }
  for (const child of Object.values(root)) {
    if (isObject(child)) {
      const value = findStringDeep(child, keys, depth + 1);
      if (value) return value;
    }
  }
  return '';
}

function unwrapEnvReading(raw, roomId) {
  if (Array.isArray(raw)) return raw.find((item) => String(pick(item, ['roomId', 'room_id', 'id']) || '') === roomId) || null;
  if (!isObject(raw)) return null;
  const list = extractArray(raw, ['readings', 'latest', 'items', 'environments']);
  if (Array.isArray(list)) return list.find((item) => String(pick(item, ['roomId', 'room_id', 'id']) || '') === roomId) || null;
  const directRoom = String(pick(raw, ['roomId', 'room_id', 'id']) || '');
  if (directRoom === roomId) return raw;
  const nested = pick(raw, ['reading', 'latest', 'environment']);
  if (isObject(nested) && String(pick(nested, ['roomId', 'room_id', 'id']) || roomId) === roomId) return nested;
  if (raw[roomId] && isObject(raw[roomId])) return raw[roomId];
  return null;
}

function envInputFrom(raw, fallbackRoomId) {
  if (!isObject(raw)) return null;
  const presence = bool(pick(raw, ['presence', 'occupancy', 'occupied'])) ?? false;
  return {
    temperature: num(pick(raw, ['temperature', 'indoorTemp', 'ambientTemp', 'temp'])) ?? 24,
    humidity: num(pick(raw, ['humidity', 'indoorHumidity'])) ?? 50,
    illuminance: num(pick(raw, ['illuminance', 'light', 'lux'])) ?? 300,
    presence,
    occupancy: presence,
    sensorOnline: bool(pick(raw, ['sensorOnline', 'sensor_online', 'online'])) ?? true,
    sensorStatus: String(pick(raw, ['sensorStatus', 'sensor_status']) || 'online'),
    roomId: String(pick(raw, ['roomId', 'room_id', 'id']) || fallbackRoomId),
  };
}

function configObject(raw) {
  if (!isObject(raw)) return {};
  if (isObject(raw.config)) return deepClone(raw.config);
  if (isObject(raw.configs)) return deepClone(raw.configs);
  if (isObject(raw.values)) return deepClone(raw.values);
  if (isObject(raw.strategy)) return deepClone(raw.strategy);
  if (isObject(raw.strategyConfig)) return deepClone(raw.strategyConfig);
  const copy = deepClone(raw);
  delete copy.updatedAt;
  delete copy.updated_at;
  delete copy.message;
  return copy;
}

async function getConfigs(token) {
  const response = await request('GET', '/api/configs', { token });
  checkOk(response, '获取策略配置失败');
  return response.json;
}

async function putConfigs(token, config, rawShape) {
  let response = await request('PUT', '/api/configs', { token, body: config });
  if ((response.status === 400 || response.status === 422) && isObject(rawShape)) {
    if (isObject(rawShape.config)) {
      response = await request('PUT', '/api/configs', { token, body: { ...rawShape, config } });
    } else if (isObject(rawShape.configs)) {
      response = await request('PUT', '/api/configs', { token, body: { ...rawShape, configs: config } });
    }
  }
  checkOk(response, '更新策略配置失败');
  return response.json;
}

async function triggerScene(token, sceneId, env) {
  const encoded = encodeURIComponent(sceneId);
  const response = await requestFirst('POST', [`/api/scenes/${encoded}/trigger`, `/api/scenes/${encoded}/activate`], {
    token,
    body: env || {},
  });
  checkOk(response, `触发场景 ${sceneId} 失败`);
  return response;
}

function sceneAccepted(body) {
  if (!isObject(body)) return true;
  const accepted = pick(body, ['accepted', 'ok', 'success']);
  return accepted === undefined ? true : Boolean(accepted);
}

async function safeCleanup() {
  if (adminToken) {
    for (const deviceId of [...faultArmedDevices]) {
      try {
        await clearFault(deviceId);
      } catch (error) {
        console.warn(`清理警告：清除故障注入 ${deviceId} 失败：${error.message}`);
      }
    }

    for (const [key, fn] of [...cleanups.entries()].reverse()) {
      try {
        await fn();
      } catch (error) {
        console.warn(`清理警告：${key} 失败：${error.message}`);
      } finally {
        cleanups.delete(key);
      }
    }

    for (const roomId of [...touchedEnvRooms]) {
      const baseline = envBaseline.get(roomId);
      if (!baseline) continue;
      try {
        await request('PUT', `/api/env/${encodeURIComponent(roomId)}`, {
          token: adminToken,
          body: baseline,
        });
      } catch (error) {
        console.warn(`清理警告：恢复环境读数 ${roomId} 失败：${error.message}`);
      }
    }

    for (const deviceId of [...touchedDevices]) {
      try {
        await restoreDeviceBaseline(deviceId);
      } catch (error) {
        console.warn(`清理警告：恢复设备 ${deviceId} 失败：${error.message}`);
      }
    }

    for (const deviceId of [...ownedDeviceIds]) {
      try {
        const response = await request('DELETE', `/api/devices/${encodeURIComponent(deviceId)}`, { token: adminToken });
        if (response.ok || response.status === 404) ownedDeviceIds.delete(deviceId);
      } catch (error) {
        console.warn(`清理警告：删除临时设备 ${deviceId} 失败：${error.message}`);
      }
    }

    for (const furnitureId of [...ownedFurnitureIds]) {
      try {
        const response = await request('DELETE', `/api/furniture/${encodeURIComponent(furnitureId)}`, { token: adminToken });
        if (response.ok || response.status === 404) ownedFurnitureIds.delete(furnitureId);
      } catch (error) {
        console.warn(`清理警告：删除临时家具 ${furnitureId} 失败：${error.message}`);
      }
    }

    if (ownedFurnitureIds.size > 0) {
      try {
        const current = await getFloorplan(adminToken);
        const furniture = Array.isArray(current.furniture) ? current.furniture : [];
        const filtered = furniture.filter((item) => {
          const id = String(pick(item, ['id']) || '');
          return !ownedFurnitureIds.has(id) && !id.includes(SUFFIX);
        });
        if (filtered.length !== furniture.length) {
          const response = await request('PUT', '/api/floorplan', {
            token: adminToken,
            body: { ...current, furniture: filtered },
          });
          if (response.ok) ownedFurnitureIds.clear();
          else console.warn(`清理警告：保存清理后的户型失败：HTTP ${response.status}`);
        }
      } catch (error) {
        console.warn(`清理警告：通过户型保存移除残留临时家具失败：${error.message}`);
      }
    }

    for (const [code, basePath] of [...ownedTypes.entries()].reverse()) {
      try {
        let response = await request('DELETE', `${basePath}/${encodeURIComponent(code)}`, { token: adminToken });
        if (response.status === 404 && basePath === '/api/furniture-types') {
          response = await request('DELETE', `/api/device-types/${encodeURIComponent(code)}`, { token: adminToken });
        }
        if (response.ok || response.status === 404) ownedTypes.delete(code);
      } catch (error) {
        console.warn(`清理警告：删除动态类型 ${code} 失败：${error.message}`);
      }
    }

    for (const ruleId of [...ownedRuleIds]) {
      try {
        const response = await request('DELETE', `/api/automations/${encodeURIComponent(ruleId)}`, { token: adminToken });
        if (response.ok || response.status === 404) ownedRuleIds.delete(ruleId);
      } catch (error) {
        console.warn(`清理警告：删除临时规则 ${ruleId} 失败：${error.message}`);
      }
    }

    if (simulationBaseline) {
      try {
        await request('PUT', '/api/env/simulation', {
          token: adminToken,
          body: {
            enabled: Boolean(simulationBaseline.enabled),
            intervalSeconds: Number(simulationBaseline.intervalSeconds) || 15,
          },
        });
      } catch (error) {
        console.warn(`清理警告：恢复环境模拟设置失败：${error.message}`);
      }
    }
  }
}

async function main() {
  check(typeof WebSocket === 'function', '当前 Node 不支持内置 WebSocket；请使用 Node 22+');
  check(BASE_URL.startsWith('http://') || BASE_URL.startsWith('https://'), `BASE_URL 无效：${BASE_URL}`);

  logStep('前端页面与未授权访问');
  const index = await request('GET', '/', { accept: 'text/html' });
  checkStatus(index, 200, '前端首页应可访问');
  check(index.text.includes('<html') && index.text.includes('root'), '前端首页应返回应用入口 HTML', index.text);
  const unauthorized = await request('GET', '/api/floorplan');
  checkStatus(unauthorized, 401, '未授权访问 /api/floorplan 必须返回 401');
  ok('前端 200，未授权 REST 返回 401');

  logStep('三角色登录与身份校验');
  const admin = await login('admin');
  adminToken = admin.token;
  adminUser = admin.user;
  const initialSimulation = await request('GET', '/api/env/simulation', { token: adminToken });
  if (initialSimulation.ok && isObject(initialSimulation.json)) {
    simulationBaseline = deepClone(initialSimulation.json);
    const stopped = await request('PUT', '/api/env/simulation', {
      token: adminToken,
      body: { enabled: false, intervalSeconds: Number(simulationBaseline.intervalSeconds) || 15 },
    });
    checkOk(stopped, '端到端测试前暂停自主环境模拟失败');
  }
  const me = await request('GET', '/api/auth/me', { token: adminToken });
  checkOk(me, 'GET /api/auth/me 失败');
  const meUser = extractObject(me.json, ['user', 'data', 'result']);
  check((pick(meUser, ['role']) || pick(adminUser, ['role'])) === 'admin', '管理员令牌的角色应为 admin', me.json);
  const guest = await login('guest');
  guestToken = guest.token;
  guestUser = guest.user;
  check((pick(guestUser, ['role']) || 'guest') === 'guest', '访客账号角色应为 guest', guestUser);
  ok('admin、guest 登录成功，JWT 身份有效');

  logStep('户型读取、保存与刷新恢复');
  initialFloorplan = await getFloorplan(adminToken);
  const rooms = Array.isArray(initialFloorplan.rooms) ? initialFloorplan.rooms : [];
  const furniture = Array.isArray(initialFloorplan.furniture) ? initialFloorplan.furniture : [];
  check(rooms.length > 0, 'demo 数据集应包含至少一个房间；请使用 SEED_MODE=demo 启动', initialFloorplan);
  check(initialFloorplan.unit === 'm', '户型单位应为米制 unit=m', initialFloorplan.unit);
  check(Array.isArray(initialFloorplan.walls), '户型响应应包含 walls 数组', initialFloorplan);
  const livingRoom = rooms.find((room) => String(pick(room, ['id']) || '') === 'room-living') || rooms[0];
  const livingRoomId = String(pick(livingRoom, ['id']) || '');
  check(livingRoomId, '无法确定客厅 roomId', livingRoom);
  const savedFloorplan = await request('PUT', '/api/floorplan', { token: adminToken, body: initialFloorplan });
  checkOk(savedFloorplan, 'PUT /api/floorplan 保存失败');
  const rereadFloorplan = await getFloorplan(adminToken);
  check((rereadFloorplan.rooms || []).length === rooms.length, '保存后房间数量应与原数据一致', rereadFloorplan.rooms);
  check((rereadFloorplan.furniture || []).length === furniture.length, '保存后家具数量应与原数据一致', rereadFloorplan.furniture);
  ok('户型保存、读取一致，房间/墙体/家具字段完整');

  logStep('设备快照与别名');
  initialSnapshot = await getSnapshot(adminToken);
  check(initialSnapshot.devices.length > 0, 'demo 数据集应包含设备；请使用 SEED_MODE=demo 启动', initialSnapshot.raw);
  for (const device of initialSnapshot.devices) {
    const id = deviceIdOf(device);
    if (id) baselineDevices.set(id, deepClone(device));
  }
  const aliasSnapshot = await request('GET', '/api/devices', { token: adminToken });
  checkOk(aliasSnapshot, 'GET /api/devices 别名失败');
  const aliasDevices = Array.isArray(aliasSnapshot.json) ? aliasSnapshot.json : extractArray(aliasSnapshot.json, ['devices', 'items']);
  check(Array.isArray(aliasDevices) && aliasDevices.length === initialSnapshot.devices.length, '/api/devices 与 /api/devices/snapshot 设备数应一致', aliasSnapshot.json);

  const findDevice = (predicate) => initialSnapshot.devices.find(predicate);
  const livingLight =
    findDevice((device) => String(pick(device, ['roomId']) || '') === livingRoomId && capByKey(device, 'power') && capByKey(device, 'brightness')) ||
    findDevice((device) => capByKey(device, 'brightness'));
  const acDevice = findDevice((device) => capByKey(device, 'targetTemp') && capByKey(device, 'mode'));
  const lockDevice = findDevice((device) => capByKey(device, 'locked'));
  const curtainDevice = findDevice((device) => capByKey(device, 'openness'));
  const nonLivingLight = findDevice((device) => String(pick(device, ['roomId']) || '') !== livingRoomId && capByKey(device, 'power') && capByKey(device, 'brightness'));
  check(livingLight && acDevice && lockDevice && curtainDevice, 'demo 数据应包含客厅灯、空调、门锁和窗帘设备', initialSnapshot.devices.map(deviceIdOf));
  check(nonLivingLight, 'demo 数据应包含非客厅灯具用于访客越权检查', initialSnapshot.devices.map(deviceIdOf));

  const livingLightId = deviceIdOf(livingLight);
  const acDeviceId = deviceIdOf(acDevice);
  const lockDeviceId = deviceIdOf(lockDevice);
  const curtainDeviceId = deviceIdOf(curtainDevice);
  const nonLivingLightId = deviceIdOf(nonLivingLight);
  ok(`快照含 ${initialSnapshot.devices.length} 台设备及别名路由`);

  const commandTarget = capByKey(livingLight, 'power') && isWritableCapability(capByKey(livingLight, 'power'))
    ? { deviceId: livingLightId, capabilityKey: 'power', capability: capByKey(livingLight, 'power') }
    : (() => {
        for (const device of initialSnapshot.devices) {
          const cap = capabilitiesOf(device).find(isWritableCapability);
          if (cap) return { deviceId: deviceIdOf(device), capabilityKey: capabilityKeyOf(cap), capability: cap };
        }
        return null;
      })();
  check(commandTarget, '未找到可写的设备能力用于命令验收', initialSnapshot.devices);

  logStep('命令幂等、冲突与范围校验');
  const targetBaselineDevice = baselineDevices.get(commandTarget.deviceId);
  const targetOriginal = stateOf(targetBaselineDevice)[commandTarget.capabilityKey];
  const targetNew = alternativeValue(commandTarget.capability, targetOriginal);
  const idemRequestId = nextRequestId('idem');
  const firstCommand = await sendCommand(adminToken, commandTarget.deviceId, commandTarget.capabilityKey, targetNew, idemRequestId);
  const firstBody = checkCommandAccepted(firstCommand, '首次设备命令失败');
  const afterFirst = await getDeviceFromSnapshot(adminToken, commandTarget.deviceId);
  check(valuesEqual(stateOf(afterFirst)[commandTarget.capabilityKey], targetNew), '首次命令后设备状态未更新', stateOf(afterFirst));

  const duplicateCommand = await sendCommand(adminToken, commandTarget.deviceId, commandTarget.capabilityKey, targetNew, idemRequestId);
  const duplicateBody = checkCommandAccepted(duplicateCommand, '相同 requestId 重试失败');
  const firstVersion = num(pick(firstBody, ['stateVersion']));
  const duplicateVersion = num(pick(duplicateBody, ['stateVersion']));
  if (firstVersion !== null && duplicateVersion !== null) {
    check(firstVersion === duplicateVersion, '相同 requestId 幂等重试不应增加 stateVersion', { firstVersion, duplicateVersion });
  }
  const afterDuplicate = await getDeviceFromSnapshot(adminToken, commandTarget.deviceId);
  check(num(pick(afterDuplicate, ['stateVersion'])) === num(pick(afterFirst, ['stateVersion'])), '幂等重试不应改变设备 stateVersion', afterDuplicate);

  const conflictCommand = await sendCommand(adminToken, commandTarget.deviceId, commandTarget.capabilityKey, targetOriginal, idemRequestId);
  checkStatus(conflictCommand, 409, '同一 requestId 携带不同 payload 应返回 409');

  let rangeDevice = null;
  let rangeCapability = null;
  for (const device of initialSnapshot.devices) {
    const capability = capabilitiesOf(device).find((cap) => String(pick(cap, ['type']) || '').toLowerCase() === 'range' && isWritableCapability(cap));
    if (capability) {
      rangeDevice = device;
      rangeCapability = capability;
      break;
    }
  }
  if (rangeDevice && rangeCapability) {
    const max = num(pick(rangeCapability, ['max'])) ?? 100;
    const invalid = await sendCommand(adminToken, deviceIdOf(rangeDevice), capabilityKeyOf(rangeCapability), max + 999, nextRequestId('bad-range'));
    checkStatus(invalid, 400, '超出能力值域的命令应返回 400');
  }
  await restoreCapability(commandTarget.deviceId, commandTarget.capabilityKey, targetOriginal);
  ok('requestId 幂等、冲突 409、越界 400 与状态恢复通过');

  logStep('故障注入 504 与同 requestId 重试');
  const faultDeviceId = commandTarget.deviceId;
  const faultOriginal = stateOf(await getDeviceFromSnapshot(adminToken, faultDeviceId))[commandTarget.capabilityKey];
  const faultNew = alternativeValue(commandTarget.capability, faultOriginal);
  async function injectTimeout(failCount) {
    const inject = await request('POST', `/api/devices/${encodeURIComponent(faultDeviceId)}/fault`, {
      token: adminToken,
      body: { mode: 'timeout', failCount },
    });
    checkOk(inject, `注入 timeout 故障（failCount=${failCount}）失败`);
    faultArmedDevices.add(faultDeviceId);
  }
  let timedOutOnce = false;
  try {
    for (const failCount of [1, 2]) {
      const faultRequestId = nextRequestId('fault');
      await injectTimeout(failCount);
      const firstAttempt = await sendCommand(adminToken, faultDeviceId, commandTarget.capabilityKey, faultNew, faultRequestId);
      if (firstAttempt.status === 504) {
        const retry = await sendCommand(adminToken, faultDeviceId, commandTarget.capabilityKey, faultNew, faultRequestId);
        checkCommandAccepted(retry, '同 requestId 重试超时命令失败');
        const afterRetry = await getDeviceFromSnapshot(adminToken, faultDeviceId);
        check(valuesEqual(stateOf(afterRetry)[commandTarget.capabilityKey], faultNew), '同 requestId 重试后设备状态未生效', stateOf(afterRetry));
        timedOutOnce = true;
        break;
      }
      checkStatus(firstAttempt, [200, 201, 202], '故障注入下命令应成功或返回 504 超时回执');
      checkCommandAccepted(firstAttempt, '故障注入下首包成功响应应接受命令');
      // 某些实现会在一次逻辑命令内自动重试；恢复后提高 failCount 以覆盖 504 外部重试路径。
      await restoreCapability(faultDeviceId, commandTarget.capabilityKey, faultOriginal);
    }
    check(timedOutOnce, 'timeout 故障注入应至少触发一次 504 超时回执');
  } finally {
    await clearFault(faultDeviceId);
    await restoreCapability(faultDeviceId, commandTarget.capabilityKey, faultOriginal);
  }
  ok('首次 504 超时，同 requestId 重试成功且故障已清除');

  logStep('24 小时历史曲线');
  const historyDeviceId = livingLightId;
  const historyResponse = await requestFirst(
    'GET',
    [`/api/devices/${encodeURIComponent(historyDeviceId)}/state-logs?range=24h`, `/api/devices/${encodeURIComponent(historyDeviceId)}/history?range=24h`],
    { token: adminToken },
  );
  checkOk(historyResponse, '获取设备 24 小时历史失败');
  const historyPoints = Array.isArray(historyResponse.json)
    ? historyResponse.json
    : extractArray(historyResponse.json, ['points', 'history', 'series', 'items']);
  check(Array.isArray(historyPoints) && historyPoints.length > 0, '24 小时历史应返回至少一个数据点', historyResponse.json);
  const firstPoint = historyPoints[0];
  const pointTimestamp = pick(firstPoint, ['timestamp', 'time', 'recordedAt', 'recorded_at']);
  const pointValue = num(pick(firstPoint, ['value', 'reading']));
  check(typeof pointTimestamp === 'string' && pointValue !== null, '历史点应包含时间戳与数值', firstPoint);
  ok(`历史端点返回 ${historyPoints.length} 个数据点`);

  logStep('WebSocket 增量推送');
  const wsUrl = new URL('/ws/state', BASE_URL.endsWith('/') ? BASE_URL : `${BASE_URL}/`);
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  wsUrl.searchParams.set('token', adminToken);
  const ws = new WebSocket(wsUrl);
  const seenWsMessages = [];
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket 连接超时（5 秒）')), 5000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error(`WebSocket 连接失败：${wsUrl.origin}${wsUrl.pathname}`));
      }, { once: true });
    });

    const wsStateBefore = stateOf(await getDeviceFromSnapshot(adminToken, commandTarget.deviceId))[commandTarget.capabilityKey];
    const wsNew = alternativeValue(commandTarget.capability, wsStateBefore);
    const deltaPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`WebSocket 5 秒内未收到 ${commandTarget.deviceId}.${commandTarget.capabilityKey} 增量；已收到: ${snippet(seenWsMessages.slice(-5))}`));
      }, 5000);
      const listener = (event) => {
        let message;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        seenWsMessages.push(message?.type || Object.keys(message || {}).join(','));
        const payload = isObject(message?.data) ? message.data : isObject(message?.payload) ? message.payload : message;
        const type = String(pick(payload, ['type', 'event']) || pick(message, ['type', 'event']) || '');
        const incomingDeviceId = pick(payload, ['deviceId', 'device_id']);
        const patch = pick(payload, ['patch', 'changes', 'stateDelta']);
        const isDelta = !type || /device_state_delta|device.*delta|state_delta/i.test(type);
        if (isDelta && incomingDeviceId === commandTarget.deviceId && isObject(patch)
          && Object.prototype.hasOwnProperty.call(patch, commandTarget.capabilityKey)
          && valuesEqual(patch[commandTarget.capabilityKey], wsNew)) {
          clearTimeout(timer);
          ws.removeEventListener('message', listener);
          resolve(message);
        }
      };
      ws.addEventListener('message', listener);
    });

    const wsCommand = await sendCommand(adminToken, commandTarget.deviceId, commandTarget.capabilityKey, wsNew, nextRequestId('ws'));
    checkCommandAccepted(wsCommand, '触发 WebSocket 增量的命令失败');
    await deltaPromise;
    const wsSnapshot = await getDeviceFromSnapshot(adminToken, commandTarget.deviceId);
    check(valuesEqual(stateOf(wsSnapshot)[commandTarget.capabilityKey], wsNew), 'WebSocket 增量对应的快照状态不一致', stateOf(wsSnapshot));
    await restoreCapability(commandTarget.deviceId, commandTarget.capabilityKey, stateOf(baselineDevices.get(commandTarget.deviceId))[commandTarget.capabilityKey]);
  } finally {
    ws.close();
  }
  ok('WebSocket 收到匹配 deviceId/patch 的 device_state_delta');

  logStep('动态温控：夏 / 冬 / 春秋三季');
  const acBaseState = stateOf(baselineDevices.get(acDeviceId));
  async function evaluateSeason(season, environment, validate) {
    const body = {
      roomId: livingRoomId,
      season,
      indoorTemp: environment.indoorTemp,
      outdoorTemp: environment.outdoorTemp,
      humidity: environment.humidity,
      indoorHumidity: environment.humidity,
      temperature: environment.indoorTemp,
      illuminance: 300,
      occupancy: true,
      sensorOnline: true,
    };
    const response = await request('POST', '/api/env/evaluate', { token: adminToken, body });
    let source = '/api/env/evaluate';
    let decision = null;
    if (response.ok) {
      decision = findThermalDecision(response.json);
    } else if (![404, 405].includes(response.status)) {
      checkOk(response, '环境策略评估失败');
    }

    if (!decision) {
      source = '回家场景温控';
      const sceneResponse = await triggerScene(adminToken, 'home', {
        season,
        indoorTemp: environment.indoorTemp,
        outdoorTemp: environment.outdoorTemp,
        humidity: environment.humidity,
      });
      check(sceneAccepted(sceneResponse.json), '回家场景应被受理', sceneResponse.json);
      markAllDevicesTouched();
      decision = findThermalDecision(sceneResponse.json);
      if (!decision) {
        const acNow = await getDeviceFromSnapshot(adminToken, acDeviceId);
        decision = {
          targetTemp: num(stateOf(acNow).targetTemp),
          mode: String(stateOf(acNow).mode || '').toLowerCase(),
          power: bool(stateOf(acNow).power),
          reason: findStringDeep(sceneResponse.json, ['reason', 'explanation', 'summary', 'message']) || '场景已返回设备状态',
        };
      }
    }
    check(decision !== null, `${season} 温控评估未返回目标温度/模式/原因`, response.json);
    validate(decision, source);
    return decision;
  }

  const summer = await evaluateSeason('summer', { indoorTemp: 31, outdoorTemp: 35, humidity: 72 }, (decision) => {
    check(decision.mode.includes('cool'), '夏季高温应使用制冷模式', decision);
    check(decision.power === true, '夏季室内 31°C 应启动空调', decision);
    check(decision.targetTemp >= 22 && decision.targetTemp <= 28, '夏季目标温度应在 22–28°C 范围', decision);
    check(decision.reason.trim().length > 0, '夏季温控应返回中文原因', decision);
  });
  const winter = await evaluateSeason('winter', { indoorTemp: 16, outdoorTemp: 2, humidity: 45 }, (decision) => {
    check(decision.mode.includes('heat'), '冬季低温应使用制热模式', decision);
    check(decision.power === true, '冬季室内 16°C 应启动空调', decision);
    check(decision.targetTemp >= 18 && decision.targetTemp <= 23, '冬季目标温度应在 18–23°C 范围', decision);
    check(decision.reason.trim().length > 0, '冬季温控应返回中文原因', decision);
  });
  const transition = await evaluateSeason('transition', { indoorTemp: 24, outdoorTemp: 22, humidity: 55 }, (decision) => {
    const safeMode = ['vent', 'fan', 'off', 'idle'].some((mode) => decision.mode.includes(mode));
    check(
      decision.power === false || safeMode || /通风|换气|舒适|无需/.test(decision.reason),
      '春秋舒适天气应通风或保持停机，而非强冷强热',
      decision,
    );
    check(decision.reason.trim().length > 0, '春秋温控应返回中文原因', decision);
  });

  const homeScene = await triggerScene(adminToken, 'home', {
    season: 'summer', indoorTemp: 31, outdoorTemp: 35, humidity: 72,
  });
  check(sceneAccepted(homeScene.json), '回家场景应被受理', homeScene.json);
  markAllDevicesTouched();
  const acAfterScene = await getDeviceFromSnapshot(adminToken, acDeviceId);
  check(String(stateOf(acAfterScene).mode || '').toLowerCase() === 'cool', '回家场景必须经动态温控返回制冷模式', stateOf(acAfterScene));
  const executionId = pick(homeScene.json, ['executionId', 'execution_id']);
  if (executionId) {
    const execution = await request('GET', `/api/scene-executions/${encodeURIComponent(String(executionId))}`, { token: adminToken });
    if (execution.ok) {
      const status = String(pick(execution.json, ['status']) || '').toUpperCase();
      check(status !== 'FAILED' && status !== 'PARTIAL', '回家场景执行状态不应失败', execution.json);
    }
  }
  for (const [key, value] of Object.entries(acBaseState)) {
    const cap = capByKey(acDevice, key);
    if (cap && isWritableCapability(cap)) {
      await restoreCapability(acDeviceId, key, value);
    }
  }
  ok(`夏(${summer.targetTemp}°C) / 冬(${winter.targetTemp}°C) / 春秋(${transition.mode || '停机'}) 与回家场景通过`);

  logStep('动态类型 humidifier 注册、落家具与控制');
  const dynamicType = makeHumidifierType();
  const dynamicTypeCode = dynamicType.code;
  let typeBasePath = '/api/furniture-types';
  let typeResponse = await request('POST', typeBasePath, { token: adminToken, body: dynamicType });
  if (typeResponse.status === 404 || typeResponse.status === 405) {
    typeBasePath = '/api/device-types';
    typeResponse = await request('POST', typeBasePath, { token: adminToken, body: dynamicType });
  }
  checkStatus(typeResponse, [200, 201], '注册动态设备类型失败');
  ownedTypes.set(dynamicTypeCode, typeBasePath);

  const typesResponse = await request('GET', typeBasePath, { token: adminToken });
  checkOk(typesResponse, '读取动态设备类型列表失败');
  const typeList = Array.isArray(typesResponse.json) ? typesResponse.json : extractArray(typesResponse.json, ['types', 'furnitureTypes', 'deviceTypes', 'items']);
  check(Array.isArray(typeList), '设备类型列表应为数组', typesResponse.json);
  const registeredType = typeList.find((item) => String(pick(item, ['code', 'typeCode', 'type_code', 'deviceType', 'id']) || '') === dynamicTypeCode) || (String(pick(typeResponse.json, ['code']) || '') === dynamicTypeCode ? typeResponse.json : null);
  check(registeredType, `类型列表未包含新注册的 ${dynamicTypeCode}`, typeList);
  check(capabilitiesOf(registeredType).some((cap) => capabilityKeyOf(cap) === 'targetHumidity'), '动态类型应保留 targetHumidity 能力定义', registeredType);

  const humidifierFurnitureId = `e2e-humidifier-${SUFFIX}`;
  const humidifierDeviceId = `dev-e2e-humidifier-${SUFFIX}`;
  const humidifierFurniture = {
    id: humidifierFurnitureId,
    name: `加湿器-${SUFFIX}`,
    category: dynamicTypeCode,
    roomId: livingRoomId,
    deviceId: humidifierDeviceId,
    position: [-0.8, 0, -0.8],
    rotationY: 0,
    dimensions: [0.36, 0.42, 0.36],
  };
  ownedFurnitureIds.add(humidifierFurnitureId);
  let furnitureResponse = await request('POST', '/api/furniture', {
    token: adminToken,
    body: { ...humidifierFurniture, deviceType: dynamicTypeCode, typeCode: dynamicTypeCode },
  });
  if (furnitureResponse.status === 404 || furnitureResponse.status === 405) {
    const currentPlan = await getFloorplan(adminToken);
    currentPlan.furniture = [...(currentPlan.furniture || []), humidifierFurniture];
    furnitureResponse = await request('PUT', '/api/floorplan', { token: adminToken, body: currentPlan });
  }
  checkOk(furnitureResponse, '动态类型家具落图失败');
  const returnedFurniture = extractObject(furnitureResponse.json, ['furniture', 'item', 'data', 'result']);
  const returnedDeviceId = pick(returnedFurniture, ['deviceId', 'device_id']);
  const effectiveHumidifierDeviceId = typeof returnedDeviceId === 'string' && returnedDeviceId.trim()
    ? returnedDeviceId
    : humidifierDeviceId;

  let dynamicDevice = (await getSnapshot(adminToken)).devices.find((device) => (
    deviceIdOf(device) === effectiveHumidifierDeviceId
    || String(pick(device, ['deviceType']) || '') === dynamicTypeCode
    || String(pick(device, ['name']) || '') === humidifierFurniture.name
  ));
  const detectedDeviceId = dynamicDevice ? deviceIdOf(dynamicDevice) : null;
  if (detectedDeviceId) {
    ownedDeviceIds.add(detectedDeviceId);
  }
  const dynamicDeviceDto = {
    deviceId: humidifierDeviceId,
    name: humidifierFurniture.name,
    deviceType: dynamicTypeCode,
    roomId: livingRoomId,
    online: true,
    stateVersion: 1,
    updatedAt: new Date().toISOString(),
    state: deepClone(dynamicType.defaultState),
    capabilities: deepClone(dynamicType.capabilities),
    manualOverrides: [],
  };
  let operatingDeviceId = detectedDeviceId || effectiveHumidifierDeviceId;
  if (!dynamicDevice) {
    const upsert = await request('PUT', `/api/devices/${encodeURIComponent(operatingDeviceId)}`, {
      token: adminToken,
      body: { ...dynamicDeviceDto, deviceId: operatingDeviceId },
    });
    checkStatus(upsert, [200, 201], '动态类型设备落库失败');
    ownedDeviceIds.add(operatingDeviceId);
    dynamicDevice = await getDeviceFromSnapshot(adminToken, operatingDeviceId);
  }
  const powerCommand = await sendCommand(adminToken, operatingDeviceId, 'power', true, nextRequestId('humidifier'));
  checkCommandAccepted(powerCommand, '动态类型 humidifier 电源控制失败');
  const humidityCommand = await sendCommand(adminToken, operatingDeviceId, 'targetHumidity', 58, nextRequestId('humidifier'));
  checkCommandAccepted(humidityCommand, '动态类型 humidifier 目标湿度控制失败');
  const humidifierAfter = await getDeviceFromSnapshot(adminToken, operatingDeviceId);
  check(stateOf(humidifierAfter).power === true && valuesEqual(stateOf(humidifierAfter).targetHumidity, 58), '动态 humidifier 状态未按命令更新', stateOf(humidifierAfter));
  ok(`已注册 ${dynamicTypeCode}、落家具并控制 power/targetHumidity`);

  logStep('20 条 JSON 与 20 条 CSV 家具导入导出');
  const jsonBatch = makeFurnitureBatch('json', livingRoomId);
  const bedroomRoomId = rooms.some((room) => String(pick(room, ['id']) || '') === 'room-bedroom')
    ? 'room-bedroom'
    : livingRoomId;
  const csvBatch = makeFurnitureBatch('csv', bedroomRoomId, bedroomRoomId === 'room-bedroom');
  for (const item of [...jsonBatch, ...csvBatch]) ownedFurnitureIds.add(item.id);

  let jsonImported = await request('POST', '/api/furniture/import?format=json', { token: adminToken, body: jsonBatch });
  if (jsonImported.status === 400 || jsonImported.status === 422) {
    jsonImported = await request('POST', '/api/furniture/import?format=json', { token: adminToken, body: { furniture: jsonBatch } });
  }
  if (jsonImported.status === 400 || jsonImported.status === 422) {
    jsonImported = await request('POST', '/api/furniture/import?format=json', { token: adminToken, body: { items: jsonBatch } });
  }
  checkOk(jsonImported, 'JSON 批量导入 20 件家具失败');
  let afterJsonPlan = await getFloorplan(adminToken);
  for (const expected of jsonBatch) {
    const found = (afterJsonPlan.furniture || []).find((item) => String(pick(item, ['id']) || '') === expected.id);
    check(found, `JSON 导入后缺少家具 ${expected.id}`, afterJsonPlan.furniture);
    const position = pick(found, ['position', 'pos']);
    check(Array.isArray(position) && position.every((value, index) => valuesEqual(value, expected.position[index])), `JSON 导入坐标持久化不一致：${expected.id}`, position);
  }

  const csvExportBefore = await request('GET', '/api/furniture/export?format=csv', {
    token: adminToken,
    accept: 'text/csv, text/plain;q=0.9, */*;q=0.1',
  });
  let csvHeader;
  if (csvExportBefore.ok && csvExportBefore.text.trim()) {
    csvHeader = normalizeCsvHeader(csvExportBefore.text);
  } else {
    csvHeader = ['id', 'name', 'category', 'roomId', 'deviceId', 'x', 'y', 'z', 'rotationY', 'width', 'height', 'depth', 'notes'];
  }
  if (!csvHeader.some((column) => column.toLowerCase().replace(/^\uFEFF/, '') === 'id')) {
    csvHeader = ['id', 'name', 'category', 'roomId', 'deviceId', 'x', 'y', 'z', 'rotationY', 'width', 'height', 'depth', 'notes'];
  }
  const csvText = [
    csvHeader.map(csvEscape).join(','),
    ...csvBatch.map((item) => csvHeader.map((column) => csvEscape(csvCellForHeader(column, item))).join(',')),
  ].join('\n');
  const csvImported = await request('POST', '/api/furniture/import?format=csv', {
    token: adminToken,
    rawBody: csvText,
    contentType: 'text/csv',
  });
  checkOk(csvImported, 'CSV 批量导入 20 件家具失败');
  const afterCsvPlan = await getFloorplan(adminToken);
  for (const expected of csvBatch) {
    const found = (afterCsvPlan.furniture || []).find((item) => String(pick(item, ['id']) || '') === expected.id);
    check(found, `CSV 导入后缺少家具 ${expected.id}`, afterCsvPlan.furniture);
    const position = pick(found, ['position', 'pos']);
    check(Array.isArray(position) && position.every((value, index) => valuesEqual(value, expected.position[index])), `CSV 导入坐标持久化不一致：${expected.id}`, position);
  }

  const jsonExport = await request('GET', '/api/furniture/export?format=json', { token: adminToken });
  checkOk(jsonExport, 'JSON 导出家具失败');
  const exportedJsonItems = Array.isArray(jsonExport.json)
    ? jsonExport.json
    : extractArray(jsonExport.json, ['furniture', 'items', 'data']);
  check(Array.isArray(exportedJsonItems), 'JSON 导出响应应为家具数组或含 furniture 的对象', jsonExport.json);
  const exportedJsonIds = new Set(exportedJsonItems.map((item) => String(pick(item, ['id']) || '')));
  for (const item of [...jsonBatch, ...csvBatch]) {
    check(exportedJsonIds.has(item.id), `JSON 导出缺少家具 ${item.id}`, [...exportedJsonIds]);
  }

  const csvExport = await request('GET', '/api/furniture/export?format=csv', {
    token: adminToken,
    accept: 'text/csv, text/plain;q=0.9, */*;q=0.1',
  });
  checkOk(csvExport, 'CSV 导出家具失败');
  check(csvExport.text.split(/\r?\n/).filter((line) => line.trim()).length >= 41, 'CSV 导出应包含表头及至少 40 条导入记录', csvExport.text.slice(0, 500));
  for (const item of [...jsonBatch, ...csvBatch]) {
    check(csvExport.text.includes(item.id), `CSV 导出缺少家具 ${item.id}`);
  }
  ok('20 条 JSON + 20 条 CSV 导入成功，坐标持久化，JSON/CSV 导出完整');

  logStep('访客权限矩阵');
  const guestPlan = await request('GET', '/api/floorplan', { token: guestToken });
  checkOk(guestPlan, 'guest 应可查看户型');
  const guestSnap = await getSnapshot(guestToken);
  check(guestSnap.devices.length > 0, 'guest 应可查看设备快照', guestSnap.raw);

  const guestLightOriginal = stateOf(await getDeviceFromSnapshot(guestToken, livingLightId)).power;
  const guestLightOn = await sendCommand(guestToken, livingLightId, 'power', !guestLightOriginal, nextRequestId('guest-ok'));
  checkCommandAccepted(guestLightOn, 'guest 应可控制客厅灯');
  const guestCurtainOriginal = stateOf(await getDeviceFromSnapshot(guestToken, curtainDeviceId)).openness;
  const guestCurtainValue = valuesEqual(guestCurtainOriginal, 50) ? 70 : 50;
  const guestCurtain = await sendCommand(guestToken, curtainDeviceId, 'openness', guestCurtainValue, nextRequestId('guest-curtain'));
  checkCommandAccepted(guestCurtain, 'guest 应可控制客厅窗帘');

  const guestDeniedNonLiving = await sendCommand(guestToken, nonLivingLightId, 'power', !stateOf(await getDeviceFromSnapshot(adminToken, nonLivingLightId)).power, nextRequestId('guest-deny-device'));
  checkStatus(guestDeniedNonLiving, 403, 'guest 控制非客厅灯应返回 403');
  const guestDeniedPlan = await request('PUT', '/api/floorplan', { token: guestToken, body: initialFloorplan });
  checkStatus(guestDeniedPlan, 403, 'guest 编辑户型应返回 403');
  const guestDeniedFault = await request('POST', `/api/devices/${encodeURIComponent(livingLightId)}/fault`, {
    token: guestToken,
    body: { mode: 'none', failCount: 0 },
  });
  checkStatus(guestDeniedFault, 403, 'guest 注入故障应返回 403');
  const guestDeniedConfig = await request('PUT', '/api/configs', { token: guestToken, body: { awaySuppressLighting: true } });
  checkStatus(guestDeniedConfig, [403], 'guest 修改策略配置应返回 403');
  const guestDeniedScene = await requestFirst('POST', ['/api/scenes/away/trigger', '/api/scenes/away/activate'], {
    token: guestToken,
    body: {},
  });
  checkStatus(guestDeniedScene, 403, 'guest 触发敏感离家场景应返回 403');
  const guestDeniedType = await requestFirst('POST', ['/api/furniture-types', '/api/device-types'], {
    token: guestToken,
    body: { ...makeHumidifierType(), code: `guest-denied-${SUFFIX}` },
  });
  checkStatus(guestDeniedType, 403, 'guest 注册设备类型应返回 403');

  await sendCommand(guestToken, livingLightId, 'power', guestLightOriginal, nextRequestId('guest-restore'));
  await sendCommand(guestToken, curtainDeviceId, 'openness', guestCurtainOriginal, nextRequestId('guest-restore'));
  ok('guest 可读、可控制客厅灯/窗帘；越权编辑/故障/配置/敏感场景均返回 403');

  logStep('环境读数、策略评估、手动接管与离家抑制');
  const envBefore = await request('GET', '/api/env/latest', { token: adminToken });
  let baselineReading = null;
  if (envBefore.ok) {
    baselineReading = unwrapEnvReading(envBefore.json, livingRoomId);
    const input = envInputFrom(baselineReading, livingRoomId);
    if (input) envBaseline.set(livingRoomId, input);
  }

  const darkReading = { temperature: 24, humidity: 72, illuminance: 5, presence: true, occupancy: true, sensorOnline: true, sensorStatus: 'online' };
  touchedEnvRooms.add(livingRoomId);
  const putEnv = await request('PUT', `/api/env/${encodeURIComponent(livingRoomId)}`, {
    token: adminToken,
    body: darkReading,
  });
  checkOk(putEnv, '更新房间环境读数失败');
  const envLatest = await request('GET', '/api/env/latest', { token: adminToken });
  checkOk(envLatest, '读取最新环境读数失败');
  const latestForRoom = unwrapEnvReading(envLatest.json, livingRoomId);
  check(latestForRoom, '最新环境接口未返回目标房间读数', envLatest.json);
  check(
    valuesEqual(pick(latestForRoom, ['illuminance', 'light', 'lux']), darkReading.illuminance)
      && valuesEqual(pick(latestForRoom, ['humidity']), darkReading.humidity),
    '环境读数 PUT/GET 不一致',
    latestForRoom,
  );

  const evaluation = await request('POST', '/api/env/evaluate', {
    token: adminToken,
    body: { roomId: livingRoomId, ...darkReading, season: 'summer', indoorTemp: 24, outdoorTemp: 30 },
  });
  checkOk(evaluation, '环境策略评估失败');
  check(evaluation.json !== undefined, '环境策略评估应返回 JSON 数据', evaluation.text);

  const brightnessCap = capByKey(livingLight, 'brightness');
  const brightnessOriginal = stateOf(baselineDevices.get(livingLightId)).brightness;
  const brightnessTarget = brightnessOriginal >= 60 ? 55 : 65;
  const overrideCommand = await sendCommand(adminToken, livingLightId, 'brightness', brightnessTarget, nextRequestId('override'));
  const overrideBody = checkCommandAccepted(overrideCommand, '手动亮度控制失败');
  const lightAfterOverride = await getDeviceFromSnapshot(adminToken, livingLightId);
  const overrides = manualOverridesOf(lightAfterOverride).length > 0
    ? manualOverridesOf(lightAfterOverride)
    : (Array.isArray(pick(overrideBody, ['manualOverrides', 'manual_overrides'])) ? pick(overrideBody, ['manualOverrides', 'manual_overrides']) : []);
  const brightnessOverride = overrides.find((item) => {
    const key = pick(item, ['capabilityKey', 'capability', 'key']);
    return key === 'brightness' && pick(item, ['active']) !== false;
  });
  check(brightnessOverride, '手动控制成功后设备应记录 brightness 的 manualOverrides', { overrides, overrideBody });
  const expiresAt = Date.parse(String(pick(brightnessOverride, ['expiresAt', 'expires_at']) || ''));
  check(Number.isFinite(expiresAt) && expiresAt > Date.now() + 60_000 && expiresAt < Date.now() + 60 * 60_000, '手动接管过期时间应在未来 1–60 分钟内', brightnessOverride);

  const afterOverrideEval = await request('POST', '/api/env/evaluate', {
    token: adminToken,
    body: { roomId: livingRoomId, ...darkReading, season: 'summer', indoorTemp: 24, outdoorTemp: 30 },
  });
  checkOk(afterOverrideEval, '手动接管后的环境评估失败');
  const lightAfterEval = await getDeviceFromSnapshot(adminToken, livingLightId);
  check(valuesEqual(stateOf(lightAfterEval).brightness, brightnessTarget), '手动接管期间自动策略不应改写 brightness', stateOf(lightAfterEval));

  const configsBeforeRaw = await getConfigs(adminToken);
  const originalConfig = configObject(configsBeforeRaw);
  addCleanup('restore-configs', async () => {
    await putConfigs(adminToken, originalConfig, configsBeforeRaw);
  });
  const hotConfig = deepClone(originalConfig);
  let hotKey;
  if (typeof hotConfig.manualOverrideMinutes === 'number') {
    hotKey = 'manualOverrideMinutes';
    hotConfig[hotKey] = hotConfig[hotKey] >= 30 ? Math.max(1, hotConfig[hotKey] - 5) : hotConfig[hotKey] + 5;
  } else if (typeof hotConfig.illuminanceLow === 'number') {
    hotKey = 'illuminanceLow';
    hotConfig[hotKey] = hotConfig[hotKey] > 20 ? 10 : 20;
  } else {
    hotKey = 'manualOverrideMinutes';
    hotConfig[hotKey] = 31;
  }
  check(!valuesEqual(hotConfig[hotKey], originalConfig[hotKey]), '热配置变更值应与原值不同', { hotKey, original: originalConfig[hotKey], next: hotConfig[hotKey] });
  await putConfigs(adminToken, hotConfig, configsBeforeRaw);
  const configsAfter = configObject(await getConfigs(adminToken));
  check(valuesEqual(configsAfter[hotKey], hotConfig[hotKey]), `策略配置 ${hotKey} 热更新未持久化`, configsAfter);

  const awayConfig = { ...originalConfig, awaySuppressLighting: true, activeMode: 'away' };
  await putConfigs(adminToken, awayConfig, configsBeforeRaw);
  const awayScene = await triggerScene(adminToken, 'away', {});
  check(sceneAccepted(awayScene.json), '离家场景应被受理', awayScene.json);
  markAllDevicesTouched();
  const lightAway = await getDeviceFromSnapshot(adminToken, livingLightId);
  check(stateOf(lightAway).power === false, '离家场景应关闭客厅主灯', stateOf(lightAway));
  const darkAwayEval = await request('POST', '/api/env/evaluate', {
    token: adminToken,
    body: {
      roomId: livingRoomId,
      ...darkReading,
      occupancy: true,
      mode: 'away',
      householdMode: 'away',
    },
  });
  checkOk(darkAwayEval, '离家模式环境评估失败');
  const lightAfterAwayEval = await getDeviceFromSnapshot(adminToken, livingLightId);
  check(stateOf(lightAfterAwayEval).power === false, '离家模式下低照度评估不应重新开启客厅主灯', stateOf(lightAfterAwayEval));

  await putConfigs(adminToken, originalConfig, configsBeforeRaw);
  await removeCleanup('restore-configs');
  ok('环境读取/评估、manualOverrides 能力级接管、策略配置热更新与离家抑制通过');

  logStep('自然语言与危险操作二次确认');
  const acTargetBase = stateOf(await getDeviceFromSnapshot(adminToken, acDeviceId)).targetTemp;
  const nlTemperature = valuesEqual(acTargetBase, 25.5) ? 24.5 : 25.5;
  const nlResponse = await request('POST', '/api/nl/command', {
    token: adminToken,
    body: { text: `把客厅空调调到 ${nlTemperature} 度` },
  });
  checkOk(nlResponse, '自然语言空调指令失败');
  const nlBody = extractObject(nlResponse.json, ['data', 'result']);
  check(String(pick(nlBody, ['status']) || '') === 'executed', '自然语言命令应执行成功', nlResponse.json);
  check(String(pick(nlBody, ['summary']) || '').trim().length > 0 && String(pick(nlBody, ['explanation']) || '').trim().length > 0, '自然语言响应应含摘要与解释', nlBody);
  const acAfterNl = await getDeviceFromSnapshot(adminToken, acDeviceId);
  check(valuesEqual(stateOf(acAfterNl).targetTemp, nlTemperature), '自然语言目标温度未落到设备状态', stateOf(acAfterNl));

  const ambiguous = await request('POST', '/api/nl/command', { token: adminToken, body: { text: '开灯' } });
  checkOk(ambiguous, '自然语言歧义请求失败');
  const ambiguousBody = extractObject(ambiguous.json, ['data', 'result']);
  const ambiguityOptions = pick(ambiguousBody, ['ambiguityOptions', 'options']);
  check(String(pick(ambiguousBody, ['status']) || '') === 'ambiguous' && Array.isArray(ambiguityOptions) && ambiguityOptions.length >= 2, '“开灯”应返回房间歧义选项', ambiguous.json);

  const invalidNl = await request('POST', '/api/nl/command', { token: adminToken, body: { text: '把客厅空调调到 100 度' } });
  checkOk(invalidNl, '自然语言越界请求应返回可解析响应');
  const invalidNlBody = extractObject(invalidNl.json, ['data', 'result']);
  check(String(pick(invalidNlBody, ['status']) || '') === 'rejected', '自然语言越界温度应被拒绝', invalidNl.json);

  const lockBefore = stateOf(await getDeviceFromSnapshot(adminToken, lockDeviceId)).locked;
  if (lockBefore !== true) {
    const lockReset = await sendCommand(adminToken, lockDeviceId, 'locked', true, nextRequestId('lock-prep'));
    checkCommandAccepted(lockReset, '准备门锁上锁状态失败');
  }
  const unlockNl = await request('POST', '/api/nl/command', { token: adminToken, body: { text: '解锁入户门锁' } });
  checkOk(unlockNl, '自然语言解锁请求失败');
  const unlockBody = extractObject(unlockNl.json, ['data', 'result']);
  check(String(pick(unlockBody, ['status']) || '') === 'confirmation_required', '解锁门锁必须要求危险操作确认', unlockNl.json);
  const confirmation = extractObject(pick(unlockBody, ['confirmation']), []);
  const confirmationToken = pick(confirmation, ['confirmationToken', 'token']);
  check(typeof confirmationToken === 'string' && confirmationToken.length > 0, '危险操作确认缺少 confirmationToken', confirmation);
  const confirmationExpires = Date.parse(String(pick(confirmation, ['expiresAt', 'expires_at']) || ''));
  check(Number.isFinite(confirmationExpires) && confirmationExpires > Date.now() - 5_000 && confirmationExpires < Date.now() + 70_000, '危险确认有效期应约为 60 秒', confirmation);
  check(stateOf(await getDeviceFromSnapshot(adminToken, lockDeviceId)).locked === true, '未确认前门锁不应解锁', stateOf(await getDeviceFromSnapshot(adminToken, lockDeviceId)));

  const confirmed = await request('POST', `/api/confirmations/${encodeURIComponent(confirmationToken)}`, { token: adminToken });
  checkOk(confirmed, '危险操作确认失败');
  const confirmedBody = extractObject(confirmed.json, ['data', 'result']);
  check(String(pick(confirmedBody, ['status']) || '') === 'executed', '有效确认凭证应执行解锁', confirmed.json);
  check(stateOf(await getDeviceFromSnapshot(adminToken, lockDeviceId)).locked === false, '确认后门锁应处于解锁状态', stateOf(await getDeviceFromSnapshot(adminToken, lockDeviceId)));

  const replayed = await request('POST', `/api/confirmations/${encodeURIComponent(confirmationToken)}`, { token: adminToken });
  checkOk(replayed, '重放确认凭证应返回可解析响应');
  const replayedBody = extractObject(replayed.json, ['data', 'result']);
  check(String(pick(replayedBody, ['status']) || '') === 'rejected', '确认凭证只能使用一次，重放应拒绝', replayed.json);
  const lockRestore = await sendCommand(adminToken, lockDeviceId, 'locked', true, nextRequestId('lock-restore'));
  checkCommandAccepted(lockRestore, '恢复门锁上锁状态失败');
  ok('自然语言执行、歧义、越界拒绝，危险确认 60 秒且单次有效');

  logStep('智能管家习惯挖掘与采纳');
  const suggestionsBeforeResponse = await request('GET', '/api/butler/suggestions', { token: adminToken });
  checkOk(suggestionsBeforeResponse, '读取管家建议失败');
  const suggestionsBefore = extractArray(suggestionsBeforeResponse.json, ['suggestions', 'items', 'cards']) || [];
  const beforeSuggestionIds = new Set(suggestionsBefore.map((item) => String(pick(item, ['id']) || '')));
  const rulesBeforeAccept = await request('GET', '/api/automations', { token: adminToken });
  checkOk(rulesBeforeAccept, '读取自动化规则失败');
  const rulesBeforeAcceptList = extractArray(rulesBeforeAccept.json, ['automations', 'rules', 'items']) || [];
  const beforeRuleIds = new Set(rulesBeforeAcceptList.map((item) => String(pick(item, ['id', 'ruleId']) || '')));

  const mine = await request('POST', '/api/butler/mine', { token: adminToken, body: {} });
  checkOk(mine, 'POST /api/butler/mine 失败');
  const suggestionsAfterMineResponse = await request('GET', '/api/butler/suggestions', { token: adminToken });
  checkOk(suggestionsAfterMineResponse, '挖掘后读取管家建议失败');
  const suggestions = extractArray(suggestionsAfterMineResponse.json, ['suggestions', 'items', 'cards']);
  check(Array.isArray(suggestions) && suggestions.length > 0, '管家建议列表不应为空', suggestionsAfterMineResponse.json);
  const pendingSuggestions = suggestions.filter((item) => String(pick(item, ['status']) || 'pending') === 'pending');
  const acceptedSuggestions = suggestions.filter((item) => String(pick(item, ['status']) || '') === 'accepted');
  const chosenSuggestion =
    pendingSuggestions.find((item) => !beforeSuggestionIds.has(String(pick(item, ['id']) || '')))
    || pendingSuggestions[0]
    || acceptedSuggestions[0];
  check(
    chosenSuggestion,
    '没有可采纳的管家建议：demo 种子需提供至少 3 个过去日期且覆盖率 ≥70% 的习惯日志（日志时间不能落在未来）',
    suggestions,
  );
  const suggestionId = String(pick(chosenSuggestion, ['id']));
  const acceptedSuggestionResponse = await request('POST', `/api/butler/suggestions/${encodeURIComponent(suggestionId)}/action`, {
    token: adminToken,
    body: { action: 'accept' },
  });
  checkOk(acceptedSuggestionResponse, '采纳管家建议失败');
  const acceptedBody = extractObject(acceptedSuggestionResponse.json, ['suggestion', 'data', 'result']);
  const acceptedStatus = String(pick(acceptedBody, ['status']) || '');
  check(acceptedStatus === '' || acceptedStatus === 'accepted', '采纳后建议状态应为 accepted', acceptedBody);

  const suggestionsAfterResponse = await request('GET', '/api/butler/suggestions', { token: adminToken });
  checkOk(suggestionsAfterResponse, '采纳后读取建议失败');
  const suggestionsAfterAccept = extractArray(suggestionsAfterResponse.json, ['suggestions', 'items', 'cards']) || [];
  const persistedSuggestion = suggestionsAfterAccept.find((item) => String(pick(item, ['id']) || '') === suggestionId);
  check(persistedSuggestion && String(pick(persistedSuggestion, ['status']) || '') === 'accepted', '采纳状态应持久化', persistedSuggestion);

  const rulesAfterAccept = await request('GET', '/api/automations', { token: adminToken });
  checkOk(rulesAfterAccept, '采纳后读取自动化规则失败');
  const rulesAfterAcceptList = extractArray(rulesAfterAccept.json, ['automations', 'rules', 'items']) || [];
  const newRules = rulesAfterAcceptList.filter((item) => !beforeRuleIds.has(String(pick(item, ['id', 'ruleId']) || '')));
  const existingAcceptedRule = rulesBeforeAcceptList.find(
    (item) => String(pick(item, ['suggestionId', 'suggestion_id']) || '') === suggestionId,
  );
  const acceptedRuleId = pick(acceptedBody, ['ruleId', 'rule_id'])
    || pick(persistedSuggestion, ['ruleId', 'rule_id'])
    || (newRules.length > 0 ? pick(newRules[0], ['id', 'ruleId']) : null)
    || (existingAcceptedRule ? pick(existingAcceptedRule, ['id', 'ruleId']) : null);
  check(Boolean(acceptedRuleId), '采纳管家建议后应生成自动化规则', { acceptedBody, persistedSuggestion, newRules });
  for (const rule of newRules) {
    const id = String(pick(rule, ['id', 'ruleId']) || '');
    if (id) ownedRuleIds.add(id);
  }
  ownedRuleIds.add(String(acceptedRuleId));
  ok('mine 生成建议，accept 持久化状态并生成规则');

  logStep('自动化规则 CRUD 与热更新');
  const rulesForCreate = extractArray((await request('GET', '/api/automations', { token: adminToken })).json, ['automations', 'rules', 'items']) || [];
  const existingRule = rulesForCreate.find((item) => !ownedRuleIds.has(String(pick(item, ['id', 'ruleId']) || ''))) || rulesForCreate[0];
  let rulePayload;
  if (existingRule) {
    rulePayload = deepClone(existingRule);
    delete rulePayload.id;
    delete rulePayload.ruleId;
    delete rulePayload.createdAt;
    delete rulePayload.updatedAt;
    delete rulePayload.userId;
    delete rulePayload.source;
    delete rulePayload.suggestionId;
    rulePayload.name = `E2E热配置规则-${SUFFIX}`;
    rulePayload.description = '端到端自动化热配置验收，测试后删除';
    rulePayload.enabled = false;
    if (!rulePayload.deviceId && !Array.isArray(rulePayload.actions)) {
      rulePayload.deviceId = livingLightId;
      rulePayload.capabilityKey = 'power';
      rulePayload.value = false;
      rulePayload.triggerTime = '23:59';
    }
  } else {
    rulePayload = {
      name: `E2E热配置规则-${SUFFIX}`,
      description: '端到端自动化热配置验收，测试后删除',
      enabled: false,
      deviceId: livingLightId,
      capabilityKey: 'power',
      value: false,
      triggerTime: '23:59',
      daysOfWeek: '1,2,3,4,5,6,7',
      source: 'manual',
    };
  }
  let createRule = await request('POST', '/api/automations', { token: adminToken, body: rulePayload });
  if (createRule.status === 400 || createRule.status === 422) {
    const legacyPayload = {
      name: rulePayload.name || `E2E热配置规则-${SUFFIX}`,
      description: '端到端自动化热配置验收，测试后删除',
      enabled: false,
      trigger: 'manual',
      actions: [{ deviceId: livingLightId, capabilityKey: 'power', value: false, delayMs: 0 }],
    };
    createRule = await request('POST', '/api/automations', { token: adminToken, body: legacyPayload });
    if (createRule.ok) rulePayload = legacyPayload;
  }
  checkStatus(createRule, [200, 201], '创建自动化规则失败');
  const createdRuleBody = extractObject(createRule.json, ['rule', 'automation', 'data', 'result']);
  let createdRuleId = pick(createdRuleBody, ['id', 'ruleId', 'rule_id']);
  if (!createdRuleId) {
    const afterCreateRules = extractArray((await request('GET', '/api/automations', { token: adminToken })).json, ['automations', 'rules', 'items']) || [];
    const found = afterCreateRules.find((item) => String(pick(item, ['name']) || '') === rulePayload.name);
    createdRuleId = pick(found, ['id', 'ruleId', 'rule_id']);
  }
  check(typeof createdRuleId === 'string' || typeof createdRuleId === 'number', '创建规则响应缺少 id', createRule.json);
  createdRuleId = String(createdRuleId);
  ownedRuleIds.add(createdRuleId);

  const updatedRulePayload = {
    ...rulePayload,
    name: `E2E热配置规则-${SUFFIX}-已更新`,
    enabled: true,
  };
  const updateRule = await request('PUT', `/api/automations/${encodeURIComponent(createdRuleId)}`, {
    token: adminToken,
    body: updatedRulePayload,
  });
  checkOk(updateRule, '热更新自动化规则失败');
  const rulesAfterUpdate = extractArray((await request('GET', '/api/automations', { token: adminToken })).json, ['automations', 'rules', 'items']) || [];
  const updatedRule = rulesAfterUpdate.find((item) => String(pick(item, ['id', 'ruleId', 'rule_id']) || '') === createdRuleId);
  check(updatedRule, '更新后规则列表中找不到目标规则', rulesAfterUpdate);
  check(String(pick(updatedRule, ['name']) || '') === updatedRulePayload.name, '自动化规则名称未热更新', updatedRule);
  check(pick(updatedRule, ['enabled']) === true, '自动化规则 enabled 未热更新为 true', updatedRule);
  ok('自动化规则已创建、读取、热更新，临时规则已纳入清理');

  logStep('产品聚合、访客隐私与并发保护');
  const adminSummary = await request('GET', '/api/dashboard/summary', { token: adminToken });
  checkOk(adminSummary, 'GET /api/dashboard/summary 失败');
  const adminSummaryBody = extractObject(adminSummary.json, ['data', 'result']);
  check(isObject(adminSummaryBody) && Array.isArray(adminSummaryBody.rooms) && adminSummaryBody.rooms.length >= 3, '管理员总览应包含房间聚合', adminSummary.json);
  const adminActivity = await request('GET', '/api/activity?limit=20', { token: adminToken });
  checkOk(adminActivity, 'GET /api/activity 失败');
  const activityList = extractArray(adminActivity.json, ['activities', 'items', 'events', 'timeline', 'logs', 'data']);
  check(Array.isArray(activityList) && activityList.length > 0, '最近活动应包含真实操作记录', adminActivity.json);
  check(!/http_(?:get|post|put|patch|delete)/i.test(adminActivity.text), '活动时间线不应泄露原始 http_* 动作名', adminActivity.text);

  const guestVisiblePlan = await getFloorplan(guestToken);
  const guestRooms = Array.isArray(guestVisiblePlan.rooms) ? guestVisiblePlan.rooms : [];
  const guestFurniture = Array.isArray(guestVisiblePlan.furniture) ? guestVisiblePlan.furniture : [];
  check(guestRooms.length === 1 && String(pick(guestRooms[0], ['id']) || '') === livingRoomId, '访客户型应仅保留客厅', guestVisiblePlan.rooms);
  check(guestFurniture.every((item) => String(pick(item, ['roomId']) || '') === livingRoomId), '访客户型家具不应泄露其他房间', guestFurniture);

  const guestSummary = await request('GET', '/api/dashboard/summary', { token: guestToken });
  checkOk(guestSummary, '访客总览失败');
  check(!/主卧|书房|room-bedroom|room-study/.test(guestSummary.text), '访客总览不应泄露其他房间', guestSummary.text);

  const nonLivingId = deviceIdOf(nonLivingLight);
  check(Boolean(nonLivingId), '缺少用于访客隐私测试的非客厅灯具');
  const guestHistory = await request('GET', `/api/devices/${encodeURIComponent(nonLivingId)}/history?range=24h`, { token: guestToken });
  checkStatus(guestHistory, 403, '访客读取非客厅设备历史应返回 403');
  const guestStateLogs = await request('GET', `/api/devices/${encodeURIComponent(nonLivingId)}/state-logs`, { token: guestToken });
  checkStatus(guestStateLogs, 403, '访客读取非客厅设备状态日志应返回 403');
  const guestScenes = await request('GET', '/api/scenes', { token: guestToken });
  checkStatus(guestScenes, 403, '访客读取场景列表应返回 403');

  const currentPlan = await getFloorplan(adminToken);
  const originalVersion = num(pick(currentPlan, ['floorplanVersion', 'floorplan_version'])) ?? 0;
  const stalePlan = deepClone(currentPlan);
  stalePlan.floorplanVersion = originalVersion + 1;
  const staleSave = await request('PUT', '/api/floorplan', { token: adminToken, body: stalePlan });
  checkStatus(staleSave, 409, '携带过期 floorplanVersion 的保存应返回 409');
  const planAfterConflict = await getFloorplan(adminToken);
  check(num(pick(planAfterConflict, ['floorplanVersion', 'floorplan_version'])) === originalVersion, '冲突保存不应改写户型版本');
  ok('总览/活动可用，访客隐私裁剪与乐观锁 409 均生效');

  logStep('环境自主模拟开关、周期漂移与策略联动');
  const simRead = await request('GET', '/api/env/simulation', { token: adminToken });
  checkOk(simRead, 'GET /api/env/simulation 失败');
  const simBefore = extractObject(simRead.json, ['data', 'result']);
  check(pick(simBefore, ['enabled']) === false, '端到端测试前应已暂停自主环境模拟', simBefore);
  const guestSimRead = await request('GET', '/api/env/simulation', { token: guestToken });
  checkOk(guestSimRead, '访客读取模拟状态失败');
  const guestSimWrite = await request('PUT', '/api/env/simulation', { token: guestToken, body: { enabled: true, intervalSeconds: 5 } });
  checkStatus(guestSimWrite, 403, '访客修改环境模拟设置应返回 403');
  const invalidSimInterval = await request('PUT', '/api/env/simulation', { token: adminToken, body: { enabled: true, intervalSeconds: 4 } });
  checkStatus(invalidSimInterval, 400, '环境模拟间隔小于 5 秒应返回 400');

  touchedEnvRooms.add(livingRoomId);
  const simulationSeedReading = {
    temperature: 40, humidity: 20, illuminance: 0,
    occupancy: true, presence: true, sensorOnline: true, sensorStatus: 'online',
  };
  const seedSimEnv = await request('PUT', `/api/env/${encodeURIComponent(livingRoomId)}`, { token: adminToken, body: simulationSeedReading });
  checkOk(seedSimEnv, '写入环境模拟起始读数失败');
  const enabledSimulation = await request('PUT', '/api/env/simulation', {
    token: adminToken,
    body: { enabled: true, intervalSeconds: 5 },
  });
  checkOk(enabledSimulation, '开启自主环境模拟失败');
  const enabledSimBody = extractObject(enabledSimulation.json, ['data', 'result']);
  check(pick(enabledSimBody, ['enabled']) === true && num(pick(enabledSimBody, ['intervalSeconds'])) === 5, '开启模拟后状态应为 enabled=true/5s', enabledSimBody);

  const previousSimUpdatedAt = String(pick(simBefore, ['lastUpdatedAt', 'last_updated_at']) || '');
  let simUpdated = false;
  let simAfter = null;
  for (let attempt = 0; attempt < 24; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stateResponse = await request('GET', '/api/env/simulation', { token: adminToken });
    if (stateResponse.ok && isObject(stateResponse.json)) {
      simAfter = stateResponse.json;
      const updatedAt = String(pick(simAfter, ['lastUpdatedAt', 'last_updated_at']) || '');
      if (updatedAt && updatedAt !== previousSimUpdatedAt) {
        simUpdated = true;
        break;
      }
    }
  }
  check(simUpdated, '5 秒周期内环境模拟应产生 lastUpdatedAt 更新', simAfter);

  const envAfter = await request('GET', '/api/env/latest', { token: adminToken });
  checkOk(envAfter, '模拟后读取环境读数失败');
  const livingAfter = unwrapEnvReading(envAfter.json, livingRoomId);
  check(isObject(livingAfter), '模拟后未找到客厅读数', envAfter.json);
  check((num(pick(livingAfter, ['temperature'])) ?? 40) < 40, '环境模拟应平滑降低过高的温度', livingAfter);
  check((num(pick(livingAfter, ['humidity'])) ?? 20) > 20, '环境模拟应平滑提高过低的湿度', livingAfter);
  check((num(pick(livingAfter, ['illuminance', 'light', 'lux'])) ?? 0) > 0, '环境模拟应平滑提高光照', livingAfter);
  const stopSimulation = await request('PUT', '/api/env/simulation', { token: adminToken, body: { enabled: false, intervalSeconds: 5 } });
  checkOk(stopSimulation, '暂停环境模拟失败');
  ok('模拟器可开关、周期漂移温湿度/光照，策略与权限边界正确');

  logStep('Agent 工具调用、规则预览与确认执行');
  const agentNow = new Date();
  const agentMinute = (agentNow.getUTCHours() * 60 + agentNow.getUTCMinutes() + 37) % 1440;
  const agentTrigger = `${String(Math.floor(agentMinute / 60)).padStart(2, '0')}:${String(agentMinute % 60).padStart(2, '0')}`;
  const agentRulesBefore = extractArray((await request('GET', '/api/automations', { token: adminToken })).json, ['automations', 'rules', 'items']) || [];
  const agentCommand = await request('POST', '/api/agent/command', {
    token: adminToken,
    body: { text: `每天 ${agentTrigger} 关闭客厅主灯并拉开客厅纱帘`, sessionId: `agent-${SUFFIX}` },
  });
  checkOk(agentCommand, 'POST /api/agent/command 失败');
  const agentBody = extractObject(agentCommand.json, ['data', 'result']);
  check(String(pick(agentBody, ['status']) || '') === 'preview_required', 'Agent 应返回规则预览状态', agentBody);
  const agentPreview = pick(agentBody, ['preview']);
  check(isObject(agentPreview) && Boolean(pick(agentPreview, ['previewToken'])), 'Agent 预览应包含 previewToken', agentPreview);
  const previewActions = pick(pick(agentPreview, ['rule']), ['actions']);
  check(Array.isArray(previewActions) && previewActions.length === 2, 'Agent 应预览两个自动化动作', previewActions);
  const agentToolNames = (Array.isArray(pick(agentPreview, ['toolCalls'])) ? pick(agentPreview, ['toolCalls']) : []).map((call) => String(pick(call, ['name']) || ''));
  check(agentToolNames.includes('list_devices') && agentToolNames.includes('build_automation_preview'), 'Agent 应调用设备查询与规则预览工具', agentToolNames);
  const rulesAfterPreview = extractArray((await request('GET', '/api/automations', { token: adminToken })).json, ['automations', 'rules', 'items']) || [];
  check(rulesAfterPreview.length === agentRulesBefore.length, '确认前不得提前创建规则');

  const guestAgent = await request('POST', '/api/agent/command', {
    token: guestToken,
    body: { text: `每天 ${agentTrigger} 关闭客厅主灯`, sessionId: `agent-guest-${SUFFIX}` },
  });
  checkOk(guestAgent, '访客调用 Agent 应返回可解析响应');
  const guestAgentBody = extractObject(guestAgent.json, ['data', 'result']);
  check(String(pick(guestAgentBody, ['status']) || '') === 'rejected', '访客创建规则预览应被拒绝', guestAgentBody);

  const agentOverview = await request('POST', '/api/agent/command', {
    token: adminToken,
    body: { text: '家里现在怎么样', sessionId: `agent-overview-${SUFFIX}` },
  });
  checkOk(agentOverview, 'Agent 全屋总览查询失败');
  const agentOverviewBody = extractObject(agentOverview.json, ['data', 'result']);
  check(String(pick(agentOverviewBody, ['status']) || '') === 'answered', 'Agent 全屋总览应返回 answered', agentOverviewBody);
  const overviewTools = (Array.isArray(pick(agentOverviewBody, ['toolCalls'])) ? pick(agentOverviewBody, ['toolCalls']) : []).map((call) => String(pick(call, ['name']) || ''));
  check(overviewTools.includes('get_home_summary') && overviewTools.includes('get_environment'), 'Agent 全屋总览应调用汇总与环境工具', overviewTools);

  const agentDiagnosis = await request('POST', '/api/agent/command', {
    token: adminToken,
    body: { text: '客厅为什么这么热', sessionId: `agent-diag-${SUFFIX}` },
  });
  checkOk(agentDiagnosis, 'Agent 全屋诊断失败');
  const agentDiagnosisBody = extractObject(agentDiagnosis.json, ['data', 'result']);
  check(String(pick(agentDiagnosisBody, ['status']) || '') === 'answered' && String(pick(agentDiagnosisBody, ['explanation']) || '').length > 10, 'Agent 诊断应返回带证据的解释', agentDiagnosisBody);

  const agentScenes = await request('POST', '/api/agent/command', {
    token: adminToken,
    body: { text: '有哪些场景', sessionId: `agent-scenes-${SUFFIX}` },
  });
  checkOk(agentScenes, 'Agent 场景查询失败');
  const agentScenesBody = extractObject(agentScenes.json, ['data', 'result']);
  check(String(pick(agentScenesBody, ['status']) || '') === 'answered', 'Agent 场景查询应返回 answered', agentScenesBody);
  const sceneTools = (Array.isArray(pick(agentScenesBody, ['toolCalls'])) ? pick(agentScenesBody, ['toolCalls']) : []).map((call) => String(pick(call, ['name']) || ''));
  check(sceneTools.includes('list_scenes'), 'Agent 场景查询应调用场景工具', sceneTools);

  const guestAgentRules = await request('POST', '/api/agent/command', {
    token: guestToken,
    body: { text: '有哪些自动化规则', sessionId: `agent-guest-rules-${SUFFIX}` },
  });
  checkOk(guestAgentRules, '访客 Agent 规则查询应返回可解析响应');
  const guestAgentRulesBody = extractObject(guestAgentRules.json, ['data', 'result']);
  check(String(pick(guestAgentRulesBody, ['status']) || '') === 'rejected', '访客不能读取自动化规则', guestAgentRulesBody);

  const previewToken = String(pick(agentPreview, ['previewToken']));
  const agentConfirm = await request('POST', `/api/agent/previews/${encodeURIComponent(previewToken)}/confirm`, {
    token: adminToken,
    body: { sessionId: `agent-${SUFFIX}` },
  });
  checkOk(agentConfirm, '确认 Agent 规则预览失败');
  const agentConfirmBody = extractObject(agentConfirm.json, ['data', 'result']);
  check(String(pick(agentConfirmBody, ['status']) || '') === 'executed', '确认后应创建自动化规则', agentConfirmBody);
  const createdAgentRule = pick(agentConfirmBody, ['rule']);
  const agentRuleId = pick(createdAgentRule, ['id', 'ruleId']);
  check(Boolean(agentRuleId), '确认响应应返回新建规则', createdAgentRule);
  const createdActions = pick(createdAgentRule, ['actions']);
  check(Array.isArray(createdActions) && createdActions.length === 2, '确认后规则应保留两个动作', createdActions);
  ownedRuleIds.add(String(agentRuleId));
  const rulesAfterAgentConfirm = extractArray((await request('GET', '/api/automations', { token: adminToken })).json, ['automations', 'rules', 'items']) || [];
  check(rulesAfterAgentConfirm.length === agentRulesBefore.length + 1, '确认后规则列表应增加一条');
  const agentReplay = await request('POST', `/api/agent/previews/${encodeURIComponent(previewToken)}/confirm`, { token: adminToken });
  checkOk(agentReplay, 'Agent 预览重放应返回可解析响应');
  const agentReplayBody = extractObject(agentReplay.json, ['data', 'result']);
  check(String(pick(agentReplayBody, ['status']) || '') === 'rejected', 'Agent 预览令牌只能确认一次', agentReplayBody);
  ok('Agent 全屋工具、诊断、规则预览、权限与确认执行通过');

  console.log(`\n全部 ${completedSteps} 组端到端验收通过。`);
}

let failure = null;
try {
  await main();
} catch (error) {
  failure = error;
  console.error(`\n端到端验收失败：${error.message}`);
  if (error.stack) {
    const stackLine = error.stack.split('\n').find((line) => line.includes('scripts/e2e.mjs'));
    if (stackLine) console.error(stackLine.trim());
  }
} finally {
  await safeCleanup();
  if (!failure) {
    console.log('已清理本次测试创建的家具、动态类型/设备、规则，并恢复设备/配置/环境基线。');
  }
}

if (failure) process.exitCode = 1;
