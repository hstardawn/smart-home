import {
  DeviceSnapshotResponseSchema,
  sanitizeFloorplanPayload,
  type DeviceCommandRequest,
  type DeviceCommandResponse,
  type DeviceDTO,
  type DeviceHistoryResponse,
  type DeviceSnapshotResponse,
  type FloorplanDTO,
  type HabitSuggestionCard,
  type NlCommandResponse,
} from '../types/schema';
import { mockBackendTransport } from '../mocks/mockBackendTransport';

export const USE_MOCK_BACKEND = import.meta.env.VITE_USE_MOCK !== 'false';
const API_BASE = import.meta.env.VITE_API_BASE ?? '';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 8000): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${url}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => res.statusText);
      throw new ApiError(text || `HTTP ${res.status}`, res.status);
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('请求超时 (504 Gateway Timeout)', 504);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export const apiClient = {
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

  async getDeviceSnapshot(): Promise<DeviceSnapshotResponse> {
    const raw = USE_MOCK_BACKEND
      ? await mockBackendTransport.getDeviceSnapshot()
      : await fetchJson<unknown>('/api/devices/snapshot');
    return DeviceSnapshotResponseSchema.parse(raw);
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

  async submitNlCommand(text: string): Promise<NlCommandResponse> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.submitNlCommand(text);
    return fetchJson<NlCommandResponse>('/api/nl/command', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  },

  async confirmHighRiskAction(confirmationToken: string): Promise<NlCommandResponse> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.confirmHighRiskAction(confirmationToken);
    return fetchJson<NlCommandResponse>(`/api/confirmations/${encodeURIComponent(confirmationToken)}`, {
      method: 'POST',
    });
  },

  async listButlerSuggestions(): Promise<HabitSuggestionCard[]> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.listButlerSuggestions();
    return fetchJson<HabitSuggestionCard[]>('/api/butler/suggestions');
  },

  async actOnButlerSuggestion(id: string, action: 'accept' | 'dismiss'): Promise<HabitSuggestionCard> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.actOnButlerSuggestion(id, action);
    return fetchJson<HabitSuggestionCard>(`/api/butler/suggestions/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
  },

  /**
   * Triggers an authoritative server-side scene preset ('home' | 'away' | 'sleep').
   * Frontend never computes target device values or climate policies locally.
   */
  async activateScene(sceneId: string): Promise<{ sceneId: string; accepted: boolean }> {
    if (USE_MOCK_BACKEND) return mockBackendTransport.activateScene(sceneId);
    return fetchJson<{ sceneId: string; accepted: boolean }>(
      `/api/scenes/${encodeURIComponent(sceneId)}/activate`,
      { method: 'POST' }
    );
  },
};
