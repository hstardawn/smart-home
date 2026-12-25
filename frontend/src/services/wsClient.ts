import { subscribeMockWs } from '../mocks/mockBackendTransport';
import { apiClient, USE_MOCK_BACKEND } from './apiClient';
import { getAuthToken } from './authSession';
import { useDeviceStore } from '../stores/useDeviceStore';
import { useHomeManagementStore } from '../stores/useHomeManagementStore';
import {
  normalizeEnvironmentReading,
  WsEnvUpdatedMessageSchema,
  WsSceneProgressMessageSchema,
  WsStateDeltaMessageSchema,
  type WsEnvUpdatedMessage,
} from '../types/schema';

export function buildWsUrl(baseUrl: string, token: string | null | undefined): string {
  if (!token) return baseUrl;
  if (/[?&]token=/.test(baseUrl)) return baseUrl;
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Handles all server-pushed event types without letting unknown or malformed
 * events crash either the device projection or the UI stores.
 */
export function handleInboundWsMessage(input: unknown): boolean {
  let payload = input;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return false;
    }
  }
  const outer = asRecord(payload);
  if (!outer || typeof outer.type !== 'string') return false;
  const inner = asRecord(outer.payload ?? outer.data);
  const record = inner ? { ...inner, type: outer.type } : outer;

  if (record.type === 'device_state_delta') {
    const parsed = WsStateDeltaMessageSchema.safeParse(record);
    if (!parsed.success) return false;
    useDeviceStore.getState().ingestWsDelta(parsed.data);
    return true;
  }

  if (record.type === 'scene_progress') {
    const candidate = {
      ...record,
      executionId: String(record.executionId ?? record.execution_id ?? ''),
      sceneId: String(record.sceneId ?? record.scene_id ?? ''),
    };
    const parsed = WsSceneProgressMessageSchema.safeParse(candidate);
    if (!parsed.success) return false;
    useHomeManagementStore.getState().ingestSceneProgress(parsed.data);
    return true;
  }

  if (record.type === 'env_updated') {
    const envRecord = {
      ...record,
      readings: record.readings ?? record.environment,
    };
    const parsed = WsEnvUpdatedMessageSchema.safeParse(envRecord);
    if (parsed.success) {
      useHomeManagementStore.getState().ingestEnvUpdated(parsed.data);
      return true;
    }
    const roomId = record.roomId ?? record.room_id;
    if (typeof roomId === 'string') {
      try {
        const reading = normalizeEnvironmentReading({
          ...record,
          roomId,
          sensorOnline: record.sensorOnline ?? record.online ?? true,
        });
        const message: WsEnvUpdatedMessage = { type: 'env_updated', roomId, reading };
        useHomeManagementStore.getState().ingestEnvUpdated(message);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  // Forward-compatible: unknown event types are intentionally ignored.
  return false;
}

/**
 * WebSocket `/ws/state` client with:
 * 1. `?token=` authentication
 * 2. Exponential backoff auto-reconnect
 * 3. Full snapshot fetch on initial connect & every reconnect
 * 4. Snapshot-window delta buffering + monotonic `stateVersion` replay
 */
class DeviceStateWsClient {
  private socket: WebSocket | null = null;
  private mockUnsub: (() => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private manuallyStopped = false;

  start(): void {
    this.stop();
    this.manuallyStopped = false;
    if (USE_MOCK_BACKEND) {
      void this.connectMock();
    } else {
      this.connectLive();
    }
  }

  stop(): void {
    this.manuallyStopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.mockUnsub) {
      this.mockUnsub();
      this.mockUnsub = null;
    }
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      socket.close();
    }
    useDeviceStore.getState().setWsStatus('disconnected');
  }

  async simulateReconnectCycle(): Promise<void> {
    if (USE_MOCK_BACKEND) {
      useDeviceStore.getState().setWsStatus('disconnected');
      await new Promise((r) => setTimeout(r, 280));
      await this.performSnapshotSync();
      return;
    }
    this.socket?.close();
  }

  private async connectMock(): Promise<void> {
    useDeviceStore.getState().setWsStatus('connecting');
    if (this.mockUnsub) this.mockUnsub();
    this.mockUnsub = subscribeMockWs((message) => {
      handleInboundWsMessage(message);
    });
    await this.performSnapshotSync();
  }

  private connectLive(): void {
    if (this.manuallyStopped) return;
    const token = getAuthToken();
    if (!token) {
      useDeviceStore.getState().setWsStatus('disconnected');
      return;
    }
    useDeviceStore.getState().setWsStatus('connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const baseUrl = import.meta.env.VITE_WS_URL ?? `${protocol}//${window.location.host}/ws/state`;
    const wsUrl = buildWsUrl(baseUrl, token);

    try {
      const ws = new WebSocket(wsUrl);
      this.socket = ws;

      ws.onopen = () => {
        this.reconnectAttempt = 0;
        void this.performSnapshotSync();
      };

      ws.onmessage = (event) => {
        handleInboundWsMessage(event.data);
      };

      ws.onerror = () => {
        ws.close();
      };

      ws.onclose = () => {
        if (this.socket !== ws) return;
        this.socket = null;
        useDeviceStore.getState().setWsStatus('disconnected');
        if (!this.manuallyStopped) this.scheduleReconnect();
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  async performSnapshotSync(): Promise<void> {
    const store = useDeviceStore.getState();
    store.beginSnapshotSync();
    try {
      const snapshot = await apiClient.getDeviceSnapshot();
      useDeviceStore.getState().commitSnapshot(snapshot);
    } catch {
      useDeviceStore.getState().setWsStatus('disconnected');
      if (!this.manuallyStopped && !USE_MOCK_BACKEND && getAuthToken()) {
        this.scheduleReconnect();
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.manuallyStopped || !getAuthToken()) return;
    const backoffMs = Math.min(10_000, 800 * Math.pow(1.7, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.connectLive();
    }, backoffMs);
  }
}

export const deviceWsClient = new DeviceStateWsClient();
