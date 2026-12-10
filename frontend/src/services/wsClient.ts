import { subscribeMockWs } from '../mocks/mockBackendTransport';
import { apiClient, USE_MOCK_BACKEND } from './apiClient';
import { useDeviceStore } from '../stores/useDeviceStore';
import { WsStateDeltaMessageSchema } from '../types/schema';

/**
 * WebSocket `/ws/state` client with:
 * 1. Exponential backoff auto-reconnect
 * 2. Full snapshot fetch on initial connect & every reconnect
 * 3. Snapshot-window delta buffering + monotonic `stateVersion` replay
 *    (guarantees stale snapshots never overwrite newer live events)
 */
class DeviceStateWsClient {
  private socket: WebSocket | null = null;
  private mockUnsub: (() => void) | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private manuallyStopped = false;

  start(): void {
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
      this.socket.close();
      this.socket = null;
    }
    useDeviceStore.getState().setWsStatus('disconnected');
  }

  /**
   * Simulate a network drop + reconnect cycle (for PoC / QA verification).
   */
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
    const store = useDeviceStore.getState();
    store.setWsStatus('connecting');
    if (this.mockUnsub) this.mockUnsub();
    this.mockUnsub = subscribeMockWs((delta) => {
      useDeviceStore.getState().ingestWsDelta(delta);
    });
    await this.performSnapshotSync();
  }

  private connectLive(): void {
    if (this.manuallyStopped) return;
    const store = useDeviceStore.getState();
    store.setWsStatus('connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = import.meta.env.VITE_WS_URL ?? `${protocol}//${window.location.host}/ws/state`;

    try {
      const ws = new WebSocket(wsUrl);
      this.socket = ws;

      ws.onopen = () => {
        this.reconnectAttempt = 0;
        void this.performSnapshotSync();
      };

      ws.onmessage = (event) => {
        try {
          const parsed = WsStateDeltaMessageSchema.safeParse(JSON.parse(String(event.data)));
          if (parsed.success) {
            useDeviceStore.getState().ingestWsDelta(parsed.data);
          }
        } catch {
          // Ignore malformed non-JSON heartbeat frames
        }
      };

      ws.onerror = () => {
        ws.close();
      };

      ws.onclose = () => {
        this.socket = null;
        useDeviceStore.getState().setWsStatus('disconnected');
        if (!this.manuallyStopped) {
          this.scheduleReconnect();
        }
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private async performSnapshotSync(): Promise<void> {
    const store = useDeviceStore.getState();
    // Enter buffering mode BEFORE requesting snapshot so deltas arriving in-flight are buffered
    store.beginSnapshotSync();
    try {
      const snapshot = await apiClient.getDeviceSnapshot();
      useDeviceStore.getState().commitSnapshot(snapshot);
    } catch {
      useDeviceStore.getState().setWsStatus('disconnected');
      if (!this.manuallyStopped && !USE_MOCK_BACKEND) {
        this.scheduleReconnect();
      }
    }
  }

  private scheduleReconnect(): void {
    const backoffMs = Math.min(10_000, 800 * Math.pow(1.7, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.connectLive();
    }, backoffMs);
  }
}

export const deviceWsClient = new DeviceStateWsClient();
