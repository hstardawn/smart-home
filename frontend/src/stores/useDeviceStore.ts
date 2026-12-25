import { create } from 'zustand';
import { ApiError, apiClient } from '../services/apiClient';
import { toChineseErrorMessage } from '../utils/error';
import type {
  CapabilityValue,
  DeviceCommandRequest,
  DeviceDTO,
  DeviceHistoryResponse,
  DeviceSnapshotResponse,
  WsStateDeltaMessage,
} from '../types/schema';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'syncing_snapshot' | 'connected';

export interface CommandTracker {
  requestId: string;
  deviceId: string;
  capabilityKey: string;
  value: CapabilityValue;
  status: 'loading' | 'success' | 'timeout_504' | 'error';
  message?: string;
  startedAt: string;
  finishedAt?: string;
}

interface DeviceStoreState {
  // Authoritative high-frequency device projection
  devicesById: Record<string, DeviceDTO>;
  deviceIds: string[];
  snapshotVersion: number;
  lastGlobalSyncAt: string | null;

  // WebSocket synchronization & monotonic version guard
  wsStatus: WsConnectionStatus;
  isSyncingSnapshot: boolean;
  bufferedDeltas: WsStateDeltaMessage[];
  droppedStaleCount: number;
  replayedDeltaCount: number;
  deviceRenderTick: number;

  // Command lifecycle tracking (requestId -> tracker)
  commandsByRequestId: Record<string, CommandTracker>;
  latestCommandByDevice: Record<string, string>;

  // 24h device history cache
  historyByDeviceId: Record<string, DeviceHistoryResponse>;
  historyLoadingByDevice: Record<string, boolean>;
  historyErrorByDevice: Record<string, string>;

  // Sync actions
  setWsStatus: (status: WsConnectionStatus) => void;
  beginSnapshotSync: () => void;
  commitSnapshot: (snapshot: DeviceSnapshotResponse) => void;
  ingestWsDelta: (delta: WsStateDeltaMessage) => 'buffered' | 'applied' | 'dropped_stale' | 'unknown_device';

  // Control & CRUD actions
  sendCommand: (
    deviceId: string,
    capabilityKey: string,
    value: CapabilityValue,
    options?: { requestId?: string }
  ) => Promise<void>;
  retryCommand: (requestId: string) => Promise<void>;
  upsertDevice: (device: DeviceDTO) => Promise<void>;
  removeDevice: (deviceId: string) => Promise<void>;
  loadDeviceHistory: (deviceId: string) => Promise<void>;
}

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `cmd-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function applyDeltaToDeviceMap(
  devicesById: Record<string, DeviceDTO>,
  delta: WsStateDeltaMessage
): { nextMap: Record<string, DeviceDTO>; applied: boolean; stale: boolean; unknown: boolean } {
  const existing = devicesById[delta.deviceId];
  if (!existing) {
    return { nextMap: devicesById, applied: false, stale: false, unknown: true };
  }
  if (delta.stateVersion <= existing.stateVersion) {
    return { nextMap: devicesById, applied: false, stale: true, unknown: false };
  }
  const updated: DeviceDTO = {
    ...existing,
    stateVersion: delta.stateVersion,
    updatedAt: delta.updatedAt,
    online: delta.online ?? existing.online,
    state: {
      ...existing.state,
      ...delta.patch,
    },
    manualOverrides: delta.manualOverrides ?? existing.manualOverrides,
  };
  return {
    nextMap: { ...devicesById, [delta.deviceId]: updated },
    applied: true,
    stale: false,
    unknown: false,
  };
}

export const useDeviceStore = create<DeviceStoreState>((set, get) => ({
  devicesById: {},
  deviceIds: [],
  snapshotVersion: 0,
  lastGlobalSyncAt: null,

  wsStatus: 'disconnected',
  isSyncingSnapshot: false,
  bufferedDeltas: [],
  droppedStaleCount: 0,
  replayedDeltaCount: 0,
  deviceRenderTick: 0,

  commandsByRequestId: {},
  latestCommandByDevice: {},

  historyByDeviceId: {},
  historyLoadingByDevice: {},
  historyErrorByDevice: {},

  setWsStatus(status) {
    set({ wsStatus: status });
  },

  beginSnapshotSync() {
    set({
      wsStatus: 'syncing_snapshot',
      isSyncingSnapshot: true,
      bufferedDeltas: [],
    });
  },

  commitSnapshot(snapshot) {
    const state = get();
    let devicesById: Record<string, DeviceDTO> = {};
    const deviceIds: string[] = [];

    for (const dev of snapshot.devices) {
      // Never let a stale snapshot overwrite a higher local version of the same device
      const existing = state.devicesById[dev.deviceId];
      if (existing && existing.stateVersion > dev.stateVersion) {
        devicesById[dev.deviceId] = existing;
      } else {
        devicesById[dev.deviceId] = dev;
      }
      deviceIds.push(dev.deviceId);
    }

    // Replay buffered WS deltas received during snapshot fetch in monotonic version order
    const sortedBuffer = [...state.bufferedDeltas].sort((a, b) => a.stateVersion - b.stateVersion);
    let replayed = 0;
    let dropped = 0;

    for (const delta of sortedBuffer) {
      if (delta.stateVersion <= snapshot.snapshotVersion) {
        dropped += 1;
        continue;
      }
      const res = applyDeltaToDeviceMap(devicesById, delta);
      if (res.applied) {
        devicesById = res.nextMap;
        replayed += 1;
      } else if (res.stale) {
        dropped += 1;
      }
    }

    set((s) => ({
      devicesById,
      deviceIds,
      snapshotVersion: Math.max(s.snapshotVersion, snapshot.snapshotVersion),
      lastGlobalSyncAt: snapshot.generatedAt,
      isSyncingSnapshot: false,
      bufferedDeltas: [],
      wsStatus: 'connected',
      replayedDeltaCount: s.replayedDeltaCount + replayed,
      droppedStaleCount: s.droppedStaleCount + dropped,
      deviceRenderTick: s.deviceRenderTick + 1,
    }));
  },

  ingestWsDelta(delta) {
    const state = get();
    if (state.isSyncingSnapshot) {
      set({ bufferedDeltas: [...state.bufferedDeltas, delta] });
      return 'buffered';
    }

    const res = applyDeltaToDeviceMap(state.devicesById, delta);
    if (res.unknown) return 'unknown_device';
    if (res.stale) {
      set((s) => ({ droppedStaleCount: s.droppedStaleCount + 1 }));
      return 'dropped_stale';
    }

    set((s) => ({
      devicesById: res.nextMap,
      deviceRenderTick: s.deviceRenderTick + 1,
    }));
    return 'applied';
  },

  async sendCommand(deviceId, capabilityKey, value, options) {
    const requestId = options?.requestId ?? createRequestId();
    const previous = get().commandsByRequestId[requestId];
    const startedAt = previous?.startedAt ?? new Date().toISOString();
    const tracker: CommandTracker = {
      requestId,
      deviceId,
      capabilityKey,
      value,
      status: 'loading',
      startedAt,
    };

    set((s) => ({
      commandsByRequestId: { ...s.commandsByRequestId, [requestId]: tracker },
      latestCommandByDevice: { ...s.latestCommandByDevice, [deviceId]: requestId },
    }));

    const payload: DeviceCommandRequest = {
      requestId,
      deviceId,
      capabilityKey,
      value,
    };

    try {
      const resp = await apiClient.sendDeviceCommand(payload);
      if (!resp.accepted) {
        set((s) => ({
          commandsByRequestId: {
            ...s.commandsByRequestId,
            [requestId]: {
              ...tracker,
              status: 'error',
              message: toChineseErrorMessage(resp.error, '服务端拒绝执行指令'),
              finishedAt: new Date().toISOString(),
            },
          },
        }));
        return;
      }

      set((s) => {
        const existing = s.devicesById[deviceId];
        let nextDevices = s.devicesById;
        if (existing && resp.state && (resp.stateVersion ?? 0) >= existing.stateVersion) {
          nextDevices = {
            ...s.devicesById,
            [deviceId]: {
              ...existing,
              state: resp.state,
              stateVersion: resp.stateVersion ?? existing.stateVersion,
              updatedAt: resp.updatedAt ?? new Date().toISOString(),
              manualOverrides: resp.manualOverrides ?? existing.manualOverrides,
            },
          };
        }
        return {
          devicesById: nextDevices,
          deviceRenderTick: s.deviceRenderTick + 1,
          commandsByRequestId: {
            ...s.commandsByRequestId,
            [requestId]: {
              ...tracker,
              status: 'success',
              message: `执行成功 (${requestId})`,
              finishedAt: new Date().toISOString(),
            },
          },
        };
      });
    } catch (err) {
      const isTimeout504 =
        (err instanceof ApiError && err.status === 504) ||
        (typeof err === 'object' && err !== null && 'status' in err && (err as { status?: number }).status === 504);

      set((s) => ({
        commandsByRequestId: {
          ...s.commandsByRequestId,
          [requestId]: {
            ...tracker,
            status: isTimeout504 ? 'timeout_504' : 'error',
            message: toChineseErrorMessage(err, '指令下发失败，请稍后重试'),
            finishedAt: new Date().toISOString(),
          },
        },
      }));
    }
  },

  async retryCommand(requestId) {
    const prev = get().commandsByRequestId[requestId];
    if (!prev) return;
    // Reuse the original requestId so an ambiguous timeout remains idempotent server-side.
    await get().sendCommand(prev.deviceId, prev.capabilityKey, prev.value, { requestId });
  },

  async upsertDevice(device) {
    const saved = await apiClient.upsertDevice(device);
    set((s) => ({
      devicesById: { ...s.devicesById, [saved.deviceId]: saved },
      deviceIds: s.deviceIds.includes(saved.deviceId) ? s.deviceIds : [...s.deviceIds, saved.deviceId],
      deviceRenderTick: s.deviceRenderTick + 1,
    }));
  },

  async removeDevice(deviceId) {
    await apiClient.deleteDevice(deviceId);
    set((s) => {
      const next = { ...s.devicesById };
      delete next[deviceId];
      return {
        devicesById: next,
        deviceIds: s.deviceIds.filter((id) => id !== deviceId),
        deviceRenderTick: s.deviceRenderTick + 1,
      };
    });
  },

  async loadDeviceHistory(deviceId) {
    set((s) => ({
      historyLoadingByDevice: { ...s.historyLoadingByDevice, [deviceId]: true },
      historyErrorByDevice: { ...s.historyErrorByDevice, [deviceId]: '' },
    }));
    try {
      const history = await apiClient.getDeviceHistory(deviceId);
      set((s) => ({
        historyByDeviceId: { ...s.historyByDeviceId, [deviceId]: history },
        historyLoadingByDevice: { ...s.historyLoadingByDevice, [deviceId]: false },
        historyErrorByDevice: { ...s.historyErrorByDevice, [deviceId]: '' },
      }));
    } catch (err) {
      set((s) => ({
        historyLoadingByDevice: { ...s.historyLoadingByDevice, [deviceId]: false },
        historyErrorByDevice: {
          ...s.historyErrorByDevice,
          [deviceId]: toChineseErrorMessage(err, '加载设备历史曲线失败'),
        },
      }));
    }
  },
}));
