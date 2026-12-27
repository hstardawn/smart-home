import {
  AuthUserSchema,
  DeviceSnapshotResponseSchema,
  FurnitureItemSchema,
  normalizeAutomationRule,
  normalizeActivityList,
  normalizeDashboardSummary,
  normalizeDeviceType,
  normalizeEnvironmentEvaluation,
  normalizeEnvironmentReading,
  normalizeEnvironmentSimulation,
  EnvironmentSimulationInputSchema,
  normalizeHabitSuggestion,
  normalizeScene,
  normalizeStrategyConfig,
  sanitizeFloorplanPayload,
  SceneExecutionSchema,
  SceneTriggerResponseSchema,
  StrategyConfigSchema,
  type AgentCommandResponse,
  type AuthLoginResponse,
  type AuthUser,
  type ActivityItem,
  type AutomationRule,
  type DashboardSummary,
  type DeviceCommandRequest,
  type DeviceCommandResponse,
  type DeviceDTO,
  type DeviceHistoryResponse,
  type DeviceSnapshotResponse,
  type DeviceTypeDTO,
  type EnvironmentEvaluation,
  type EnvironmentReading,
  type EnvironmentReadingInput,
  type EnvironmentSimulation,
  type EnvironmentSimulationInput,
  type FloorplanDTO,
  type FurnitureItem,
  type HabitMiningResponse,
  type HabitSuggestionCard,
  type NlCommandResponse,
  type SceneDTO,
  type SceneExecution,
  type SceneTriggerResponse,
  type StrategyConfig,
} from '../types/schema';
import { mockBackendTransport } from '../mocks/mockBackendTransport';
import { getAuthToken, notifyUnauthorized } from './authSession';
import { toChineseErrorMessage } from '../utils/error';

export const USE_MOCK_BACKEND = import.meta.env.VITE_USE_MOCK === 'true';
const API_BASE = import.meta.env.VITE_API_BASE ?? '';

export class ApiError extends Error {
  status: number;
  detail?: string;

  constructor(message: string, status: number, detail?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

function authHeaders(extra?: HeadersInit): HeadersInit {
  const headers: Record<string, string> = {};
  if (extra) {
    if (extra instanceof Headers) {
      extra.forEach((value, key) => {
        headers[key] = value;
      });
    } else if (Array.isArray(extra)) {
      for (const [key, value] of extra) headers[key] = value;
    } else {
      Object.assign(headers, extra);
    }
  }
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function responseErrorText(text: string, status: number): string {
  const trimmed = text.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const detail = parsed.error ?? parsed.message ?? parsed.detail;
      if (typeof detail === 'string' && detail.trim()) {
        const translated = toChineseErrorMessage(detail, '');
        if (translated) return translated;
      }
    } catch {
      const translated = toChineseErrorMessage(trimmed, '');
      if (translated) return translated;
    }
  }
  if (status === 401) return '登录已过期，请重新登录';
  if (status === 403) return '当前账号无权执行此操作';
  if (status === 404) return '请求的资源不存在';
  if (status === 409) return '数据已发生变化，请刷新后重试';
  if (status === 504) return '请求超时，请稍后重试';
  if (status >= 500) return '服务暂时不可用，请稍后重试';
  return `请求失败（HTTP ${status}）`;
}

export function isNativeFetch(fetchImpl: typeof fetch | undefined = typeof fetch === 'function' ? fetch : undefined): boolean {
  if (typeof fetchImpl !== 'function') return false;
  try {
    return Function.prototype.toString.call(fetchImpl).includes('[native code]');
  } catch {
    return false;
  }
}

function isSameOriginUrl(url: string): boolean {
  if (typeof window === 'undefined' || !window.location) return true;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

function canUseXhrTransport(url: string): boolean {
  return typeof XMLHttpRequest !== 'undefined' && isSameOriginUrl(url);
}

export function shouldUseXhrTransport(
  url: string,
  fetchImpl: typeof fetch | undefined = typeof fetch === 'function' ? fetch : undefined,
  hasXhr: boolean = typeof XMLHttpRequest !== 'undefined'
): boolean {
  return hasXhr && isSameOriginUrl(url) && !isNativeFetch(fetchImpl);
}

function headersToRecord(headers?: HeadersInit): Record<string, string> {
  const record: Record<string, string> = {};
  if (!headers) return record;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      record[key] = value;
    });
    return record;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) record[key] = value;
    return record;
  }
  return { ...headers };
}

function parseXhrHeaders(raw: string): Headers {
  const headers = new Headers();
  raw
    .trim()
    .split(/[\r\n]+/)
    .forEach((line) => {
      const separator = line.indexOf(':');
      if (separator <= 0) return;
      headers.append(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
    });
  return headers;
}

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function xhrResponse(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const signal = init.signal;

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onAbort = () => {
      finish(() => {
        xhr.abort();
        reject(createAbortError());
      });
    };

    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    try {
      xhr.open(init.method ?? 'GET', url, true);
      xhr.responseType = 'text';
      xhr.timeout = timeoutMs;
      for (const [key, value] of Object.entries(headersToRecord(init.headers))) {
        xhr.setRequestHeader(key, value);
      }
      xhr.onload = () => {
        if (xhr.status === 0) {
          finish(() => reject(new TypeError('Network request failed')));
          return;
        }
        try {
          const body = xhr.status === 204 || xhr.status === 205 ? null : xhr.responseText;
          const response = new Response(body, {
            status: xhr.status,
            statusText: xhr.statusText,
            headers: parseXhrHeaders(xhr.getAllResponseHeaders()),
          });
          finish(() => resolve(response));
        } catch (err) {
          finish(() => reject(err));
        }
      };
      xhr.onerror = () => finish(() => reject(new TypeError('Network request failed')));
      xhr.ontimeout = () => finish(() => reject(createAbortError()));
      xhr.onabort = () => finish(() => reject(createAbortError()));
      signal?.addEventListener('abort', onAbort, { once: true });

      const body = init.body;
      if (
        typeof body === 'string' ||
        body instanceof FormData ||
        body instanceof URLSearchParams ||
        body instanceof Blob
      ) {
        xhr.send(body);
      } else {
        xhr.send(null);
      }
    } catch (err) {
      finish(() => reject(err));
    }
  });
}

async function fetchResponse(url: string, init: RequestInit | undefined, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const targetUrl = `${API_BASE}${url}`;
  const requestInit: RequestInit = {
    ...init,
    headers: authHeaders(init?.headers),
    signal: controller.signal,
  };
  try {
    let response: Response;
    if (shouldUseXhrTransport(targetUrl)) {
      response = await xhrResponse(targetUrl, requestInit, timeoutMs);
    } else {
      try {
        response = await fetch(targetUrl, requestInit);
      } catch (err) {
        const method = (requestInit.method ?? 'GET').toUpperCase();
        const safeToRetry = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
        if (
          (err instanceof DOMException && err.name === 'AbortError') ||
          controller.signal.aborted ||
          !canUseXhrTransport(targetUrl) ||
          !safeToRetry
        ) {
          throw err;
        }
        // Only replay idempotent requests after a native fetch network failure.
        response = await xhrResponse(targetUrl, requestInit, timeoutMs);
      }
    }
    if (!response.ok) {
      const text = await response.text().catch(() => response.statusText);
      const message = responseErrorText(text, response.status);
      if (response.status === 401 && !url.startsWith('/api/auth/login')) {
        notifyUnauthorized();
      }
      throw new ApiError(message, response.status, text);
    }
    return response;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('请求超时，请检查网络后重试 (504)', 504);
    }
    throw new ApiError(toChineseErrorMessage(err, '无法连接服务，请检查网络或确认后端已启动'), 0);
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 8000): Promise<T> {
  const mergedHeaders = authHeaders(init?.headers);
  const finalHeaders: Record<string, string> = {};
  if (init?.body !== undefined && !(init.body instanceof FormData) && !hasHeader(mergedHeaders, 'content-type')) {
    finalHeaders['Content-Type'] = 'application/json';
  }
  for (const [key, value] of Object.entries(mergedHeaders as Record<string, string>)) {
    if (value !== '') finalHeaders[key] = value;
  }
  const response = await fetchResponse(url, { ...init, headers: finalHeaders }, timeoutMs);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError('服务端响应格式异常，请稍后重试', 500);
  }
}

async function fetchText(url: string, init?: RequestInit, timeoutMs = 8000): Promise<string> {
  const response = await fetchResponse(url, init, timeoutMs);
  return response.text();
}

function hasHeader(headers: HeadersInit, name: string): boolean {
  if (headers instanceof Headers) return headers.has(name);
  const entries = Array.isArray(headers) ? headers : Object.entries(headers);
  return entries.some(([key]) => key.toLowerCase() === name.toLowerCase());
}

function parseAuthUser(raw: unknown): AuthUser {
  const envelope = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const candidate = envelope.user ?? envelope.data ?? raw;
  const record = candidate && typeof candidate === 'object' ? (candidate as Record<string, unknown>) : {};
  const displayName = record.displayName ?? record.display_name;
  const rooms = record.allowedRooms ?? record.allowed_rooms;
  return AuthUserSchema.parse({
    username: String(record.username ?? record.name ?? record.user ?? '').trim(),
    displayName: typeof displayName === 'string' && displayName.trim() ? displayName.trim() : undefined,
    role: typeof record.role === 'string' ? record.role.toLowerCase() : record.role,
    allowedRooms: Array.isArray(rooms) ? rooms.map(String) : undefined,
  });
}

function normalizeLoginResponse(raw: unknown): AuthLoginResponse {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const token = record.token ?? record.accessToken ?? record.access_token;
  if (typeof token !== 'string' || !token) throw new ApiError('登录响应缺少访问令牌', 500);
  return { token, user: parseAuthUser(record) };
}

function asArray(raw: unknown, keys: string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(record[key])) return record[key] as unknown[];
    }
  }
  return [];
}

function normalizeFurnitureItem(raw: unknown): FurnitureItem {
  const unwrapped =
    raw && typeof raw === 'object' && 'item' in (raw as Record<string, unknown>)
      ? (raw as Record<string, unknown>).item
      : raw;
  return FurnitureItemSchema.parse(unwrapped);
}

function normalizeDeviceTypeList(raw: unknown): DeviceTypeDTO[] {
  return asArray(raw, ['types', 'items', 'deviceTypes', 'furnitureTypes']).map(normalizeDeviceType);
}

function normalizeEnvironmentList(raw: unknown): EnvironmentReading[] {
  const list = asArray(raw, ['rooms', 'readings', 'environment', 'items']);
  return list.map(normalizeEnvironmentReading).filter((reading) => reading.roomId.length > 0);
}

function normalizeSuggestionList(raw: unknown): HabitSuggestionCard[] {
  return asArray(raw, ['suggestions', 'items', 'habits']).map(normalizeHabitSuggestion);
}

function buildQrUrl(path: string, params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, value);
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

export const apiClient = {
  async login(username: string, password: string): Promise<AuthLoginResponse> {
    if (USE_MOCK_BACKEND) return normalizeLoginResponse(await mockBackendTransport.login(username, password));
    const raw = await fetchJson<unknown>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    return normalizeLoginResponse(raw);
  },

  async getCurrentUser(): Promise<AuthUser> {
    if (USE_MOCK_BACKEND) return parseAuthUser(await mockBackendTransport.getMe(getAuthToken()));
    return parseAuthUser(await fetchJson<unknown>('/api/auth/me'));
  },

  async getDashboardSummary(): Promise<DashboardSummary> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.getDashboardSummary()
      : await fetchJson<unknown>('/api/dashboard/summary');
    return normalizeDashboardSummary(raw);
  },

  async listActivity(limit = 12): Promise<ActivityItem[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.listActivity(safeLimit)
      : await fetchJson<unknown>(`/api/activity?limit=${safeLimit}`);
    return normalizeActivityList(raw).slice(0, safeLimit);
  },

  async getFloorplan(): Promise<FloorplanDTO> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.getFloorplan()
      : await fetchJson<unknown>('/api/floorplan');
    return sanitizeFloorplanPayload(raw);
  },

  async putFloorplan(plan: FloorplanDTO): Promise<FloorplanDTO> {
    const cleanPayload = sanitizeFloorplanPayload(plan);
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.putFloorplan(cleanPayload)
      : await fetchJson<unknown>('/api/floorplan', {
          method: 'PUT',
          body: JSON.stringify(cleanPayload),
        });
    return sanitizeFloorplanPayload(raw);
  },

  async listFurniture(): Promise<FurnitureItem[]> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.listFurniture()
      : await fetchJson<unknown>('/api/furniture');
    return asArray(raw, ['furniture', 'items']).map(normalizeFurnitureItem);
  },

  async createFurniture(item: FurnitureItem): Promise<FurnitureItem> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.createFurniture(item)
      : await fetchJson<unknown>('/api/furniture', {
          method: 'POST',
          body: JSON.stringify(item),
        });
    return normalizeFurnitureItem(raw);
  },

  async updateFurniture(id: string, patch: Partial<FurnitureItem>): Promise<FurnitureItem> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.updateFurniture(id, patch)
      : await fetchJson<unknown>(`/api/furniture/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify({ ...patch, id }),
        });
    return normalizeFurnitureItem(raw);
  },

  async deleteFurniture(id: string): Promise<void> {
    if (USE_MOCK_BACKEND) {
      await mockBackendTransport.deleteFurniture(id);
      return;
    }
    await fetchJson<void>(`/api/furniture/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async importFurniture(content: string, format: 'json' | 'csv'): Promise<FloorplanDTO> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.importFurniture(content, format);
    const raw = await fetchJson<unknown>('/api/furniture/import', {
      method: 'POST',
      body: JSON.stringify({ format, content }),
    }, 15_000);
    if (raw && typeof raw === 'object' && 'rooms' in (raw as Record<string, unknown>)) {
      return sanitizeFloorplanPayload(raw);
    }
    return this.getFloorplan();
  },

  async exportFurniture(format: 'json' | 'csv'): Promise<string> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.exportFurniture(format);
    return fetchText(buildQrUrl('/api/furniture/export', { format }));
  },

  async listFurnitureTypes(): Promise<DeviceTypeDTO[]> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.listFurnitureTypes()
      : await fetchJson<unknown>('/api/furniture-types');
    return normalizeDeviceTypeList(raw);
  },

  async createFurnitureType(dto: DeviceTypeDTO): Promise<DeviceTypeDTO> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.createFurnitureType(dto)
      : await fetchJson<unknown>('/api/furniture-types', {
          method: 'POST',
          body: JSON.stringify(dto),
        });
    return normalizeDeviceType(raw);
  },

  async updateFurnitureType(code: string, dto: DeviceTypeDTO): Promise<DeviceTypeDTO> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.updateFurnitureType(code, dto)
      : await fetchJson<unknown>(`/api/furniture-types/${encodeURIComponent(code)}`, {
          method: 'PUT',
          body: JSON.stringify(dto),
        });
    return normalizeDeviceType(raw);
  },

  async deleteFurnitureType(code: string): Promise<void> {
    if (USE_MOCK_BACKEND) {
      await mockBackendTransport.deleteFurnitureType(code);
      return;
    }
    await fetchJson<void>(`/api/furniture-types/${encodeURIComponent(code)}`, { method: 'DELETE' });
  },

  async listDeviceTypes(): Promise<DeviceTypeDTO[]> {
    return this.listFurnitureTypes();
  },

  async createDeviceType(dto: DeviceTypeDTO): Promise<DeviceTypeDTO> {
    return this.createFurnitureType(dto);
  },

  async updateDeviceType(code: string, dto: DeviceTypeDTO): Promise<DeviceTypeDTO> {
    return this.updateFurnitureType(code, dto);
  },

  async deleteDeviceType(code: string): Promise<void> {
    return this.deleteFurnitureType(code);
  },

  async getDeviceSnapshot(): Promise<DeviceSnapshotResponse> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.getDeviceSnapshot()
      : await fetchJson<unknown>('/api/devices/snapshot');
    return DeviceSnapshotResponseSchema.parse(raw);
  },

  async injectDeviceFault(deviceId: string, mode: 'timeout' | 'offline' | 'none' = 'timeout', failCount = 2): Promise<void> {
    if (USE_MOCK_BACKEND) return;
    await fetchJson<unknown>(`/api/devices/${encodeURIComponent(deviceId)}/fault`, {
      method: 'POST',
      body: JSON.stringify({ mode, failCount }),
    });
  },

  async upsertDevice(device: DeviceDTO): Promise<DeviceDTO> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.upsertDevice(device);
    return fetchJson<DeviceDTO>(`/api/devices/${encodeURIComponent(device.deviceId)}`, {
      method: 'PUT',
      body: JSON.stringify(device),
    });
  },

  async deleteDevice(deviceId: string): Promise<void> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.deleteDevice(deviceId);
    await fetchJson<void>(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: 'DELETE',
    });
  },

  async sendDeviceCommand(req: DeviceCommandRequest): Promise<DeviceCommandResponse> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.sendDeviceCommand(req);
    return fetchJson<DeviceCommandResponse>(
      `/api/devices/${encodeURIComponent(req.deviceId)}/command`,
      {
        method: 'POST',
        body: JSON.stringify(req),
      },
      10_000
    );
  },

  async getDeviceHistory(deviceId: string): Promise<DeviceHistoryResponse> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.getDeviceHistory(deviceId);
    return fetchJson<DeviceHistoryResponse>(
      `/api/devices/${encodeURIComponent(deviceId)}/history?range=24h`
    );
  },

  async listScenes(): Promise<SceneDTO[]> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.listScenes()
      : await fetchJson<unknown>('/api/scenes');
    return asArray(raw, ['scenes', 'items']).map(normalizeScene);
  },

  async createScene(scene: Omit<SceneDTO, 'sceneId'> & { sceneId?: string }): Promise<SceneDTO> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.createScene(scene)
      : await fetchJson<unknown>('/api/scenes', {
          method: 'POST',
          body: JSON.stringify(scene),
        });
    return normalizeScene(raw);
  },

  async updateScene(sceneId: string, scene: Partial<SceneDTO>): Promise<SceneDTO> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.updateScene(sceneId, scene)
      : await fetchJson<unknown>(`/api/scenes/${encodeURIComponent(sceneId)}`, {
          method: 'PUT',
          body: JSON.stringify({ ...scene, sceneId }),
        });
    return normalizeScene(raw);
  },

  async deleteScene(sceneId: string): Promise<void> {
    if (USE_MOCK_BACKEND) {
      await mockBackendTransport.deleteScene(sceneId);
      return;
    }
    await fetchJson<void>(`/api/scenes/${encodeURIComponent(sceneId)}`, { method: 'DELETE' });
  },

  async triggerScene(
    sceneId: string,
    environment?: { season: string; indoorTemp?: number; outdoorTemp: number; humidity: number }
  ): Promise<SceneTriggerResponse> {
    if (USE_MOCK_BACKEND) {
      const raw = await mockBackendTransport.triggerScene(sceneId, environment);
      return SceneTriggerResponseSchema.parse(raw);
    }
    try {
      const raw = await fetchJson<unknown>(
        `/api/scenes/${encodeURIComponent(sceneId)}/trigger`,
        environment ? { method: 'POST', body: JSON.stringify(environment) } : { method: 'POST' },
        12_000
      );
      const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      return SceneTriggerResponseSchema.parse({
        ...record,
        sceneId,
        executionId: record.executionId ?? record.execution_id ?? `scene-${sceneId}-${Date.now()}`,
        status: record.status ?? (record.accepted === false ? 'FAILED' : 'RUNNING'),
        accepted: record.accepted !== false,
      });
    } catch (err) {
      if (!(err instanceof ApiError) || (err.status !== 404 && err.status !== 405)) throw err;
      const raw = await fetchJson<Record<string, unknown>>(
        `/api/scenes/${encodeURIComponent(sceneId)}/activate`,
        { method: 'POST', body: JSON.stringify(environment) }
      );
      return SceneTriggerResponseSchema.parse({
        ...raw,
        sceneId,
        executionId: raw.executionId ?? `scene-${sceneId}-${Date.now()}`,
        status: raw.accepted === false ? 'FAILED' : 'SUCCEEDED',
        accepted: raw.accepted !== false,
        progress: raw.accepted === false ? 0 : 100,
      });
    }
  },

  async activateScene(
    sceneId: string,
    environment?: { season: string; indoorTemp?: number; outdoorTemp: number; humidity: number }
  ): Promise<SceneTriggerResponse> {
    return this.triggerScene(sceneId, environment);
  },

  async getSceneExecution(executionId: string): Promise<SceneExecution> {
    if (USE_MOCK_BACKEND) return SceneExecutionSchema.parse(await mockBackendTransport.getSceneExecution(executionId));
    const raw = await fetchJson<unknown>(`/api/scene-executions/${encodeURIComponent(executionId)}`);
    return SceneExecutionSchema.parse(raw);
  },

  async getLatestEnvironment(): Promise<EnvironmentReading[]> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.getLatestEnvironment()
      : await fetchJson<unknown>('/api/env/latest');
    return normalizeEnvironmentList(raw);
  },

  async updateEnvironment(roomId: string, input: EnvironmentReadingInput): Promise<EnvironmentReading> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.updateEnvironment(roomId, input)
      : await fetchJson<unknown>(`/api/env/${encodeURIComponent(roomId)}`, {
          method: 'PUT',
          body: JSON.stringify(input),
        });
    return normalizeEnvironmentReading(raw);
  },

  async evaluateEnvironment(payload?: Record<string, unknown>): Promise<EnvironmentEvaluation> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.evaluateEnvironment(payload)
      : await fetchJson<unknown>('/api/env/evaluate', {
          method: 'POST',
          body: JSON.stringify(payload ?? {}),
        });
    return normalizeEnvironmentEvaluation(raw);
  },

  async getEnvironmentSimulation(): Promise<EnvironmentSimulation> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.getEnvironmentSimulation()
      : await fetchJson<unknown>('/api/env/simulation');
    return normalizeEnvironmentSimulation(raw);
  },

  async updateEnvironmentSimulation(input: EnvironmentSimulationInput): Promise<EnvironmentSimulation> {
    const intervalSeconds = Math.round(Number(input.intervalSeconds));
    if (!Number.isFinite(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 300) {
      throw new ApiError('环境模拟间隔必须在 5 到 300 秒之间', 400);
    }
    const clean = EnvironmentSimulationInputSchema.parse({ enabled: Boolean(input.enabled), intervalSeconds });
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.updateEnvironmentSimulation(clean)
      : await fetchJson<unknown>('/api/env/simulation', {
          method: 'PUT',
          body: JSON.stringify(clean),
        });
    return normalizeEnvironmentSimulation(raw);
  },

  async getStrategyConfigs(): Promise<StrategyConfig> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.getConfigs()
      : await fetchJson<unknown>('/api/configs');
    return normalizeStrategyConfig(raw);
  },

  async updateStrategyConfigs(config: StrategyConfig): Promise<StrategyConfig> {
    const clean = StrategyConfigSchema.parse(config);
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.putConfigs(clean)
      : await fetchJson<unknown>('/api/configs', {
          method: 'PUT',
          body: JSON.stringify(clean),
        });
    return normalizeStrategyConfig(raw);
  },

  async listAutomations(): Promise<AutomationRule[]> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.listAutomations()
      : await fetchJson<unknown>('/api/automations');
    return asArray(raw, ['automations', 'rules', 'items']).map(normalizeAutomationRule);
  },

  async createAutomation(rule: Omit<AutomationRule, 'id'> & { id?: string }): Promise<AutomationRule> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.createAutomation(rule)
      : await fetchJson<unknown>('/api/automations', {
          method: 'POST',
          body: JSON.stringify(rule),
        });
    return normalizeAutomationRule(raw);
  },

  async updateAutomation(id: string, rule: Partial<AutomationRule>): Promise<AutomationRule> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.updateAutomation(id, rule)
      : await fetchJson<unknown>(`/api/automations/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify({ ...rule, id }),
        });
    return normalizeAutomationRule(raw);
  },

  async deleteAutomation(id: string): Promise<void> {
    if (USE_MOCK_BACKEND) {
      await mockBackendTransport.deleteAutomation(id);
      return;
    }
    await fetchJson<void>(`/api/automations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async submitNlCommand(text: string, sessionId?: string): Promise<NlCommandResponse> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.submitNlCommand(text, sessionId);
    return fetchJson<NlCommandResponse>('/api/nl/command', {
      method: 'POST',
      body: JSON.stringify({ text, sessionId }),
    });
  },

  async submitAgentCommand(text: string, sessionId?: string): Promise<AgentCommandResponse> {
    if (USE_MOCK_BACKEND) {
      return {
        requestId: `agent-mock-${Date.now()}`,
        sessionId,
        status: 'clarification_required',
        summary: 'Mock 模式未启用 Agent',
        explanation: '请连接真实后端，或关闭 VITE_USE_MOCK 后再使用 Agent。',
      };
    }
    return fetchJson<AgentCommandResponse>('/api/agent/command', {
      method: 'POST',
      body: JSON.stringify({ text, sessionId }),
    });
  },

  async confirmAgentPreview(previewToken: string, sessionId?: string): Promise<AgentCommandResponse> {
    if (USE_MOCK_BACKEND) {
      return {
        requestId: `agent-confirm-mock-${Date.now()}`,
        sessionId,
        status: 'rejected',
        summary: 'Mock 模式未启用 Agent',
        explanation: '请连接真实后端后再确认规则预览。',
      };
    }
    return fetchJson<AgentCommandResponse>(`/api/agent/previews/${encodeURIComponent(previewToken)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    });
  },

  async confirmHighRiskAction(confirmationToken: string, sessionId?: string): Promise<NlCommandResponse> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.confirmHighRiskAction(confirmationToken, sessionId);
    return fetchJson<NlCommandResponse>(`/api/confirmations/${encodeURIComponent(confirmationToken)}`, {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    });
  },

  async listButlerSuggestions(): Promise<HabitSuggestionCard[]> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.listButlerSuggestions()
      : await fetchJson<unknown>('/api/butler/suggestions');
    return normalizeSuggestionList(raw);
  },

  async actOnButlerSuggestion(
    id: string,
    action: 'accept' | 'dismiss',
    sessionId?: string
  ): Promise<HabitSuggestionCard> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.actOnButlerSuggestion(id, action, sessionId)
      : await fetchJson<unknown>(`/api/butler/suggestions/${encodeURIComponent(id)}/action`, {
          method: 'POST',
          body: JSON.stringify({ action, sessionId }),
        });
    return normalizeHabitSuggestion(raw);
  },

  async mineHabits(sessionId?: string): Promise<HabitMiningResponse> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.mineHabits(sessionId)
      : await fetchJson<unknown>('/api/butler/mine', {
          method: 'POST',
          body: JSON.stringify({ sessionId }),
        });
    const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    return {
      suggestions: normalizeSuggestionList(raw),
      minedCount: typeof record.minedCount === 'number' ? record.minedCount : undefined,
      message: typeof record.message === 'string' ? record.message : undefined,
    };
  },
};
