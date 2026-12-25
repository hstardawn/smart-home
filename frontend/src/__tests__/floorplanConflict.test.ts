import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../services/apiClient';
import { useFloorplanStore } from '../stores/useFloorplanStore';
import { INITIAL_MOCK_FLOORPLAN } from '../mocks/mockBackendTransport';
import { sanitizeFloorplanPayload } from '../types/schema';

const basePlan = sanitizeFloorplanPayload(structuredClone(INITIAL_MOCK_FLOORPLAN));

describe('Floorplan conflict recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useFloorplanStore.setState({
      floorplanVersion: basePlan.floorplanVersion,
      rooms: structuredClone(basePlan.rooms),
      walls: structuredClone(basePlan.walls),
      furniture: structuredClone(basePlan.furniture),
      past: [],
      future: [],
      syncStatus: 'saved',
      syncError: null,
    });
  });

  it('reloads the latest floorplan and surfaces a conflict message on 409', async () => {
    useFloorplanStore.setState({
      floorplanVersion: 5,
      rooms: structuredClone(basePlan.rooms),
      walls: structuredClone(basePlan.walls),
      furniture: structuredClone(basePlan.furniture),
      syncStatus: 'saved',
      syncError: null,
    });
    vi.spyOn(apiClient, 'putFloorplan').mockRejectedValue(new ApiError('数据已发生变化，请刷新后重试', 409));
    const getSpy = vi.spyOn(apiClient, 'getFloorplan').mockResolvedValue({
      ...basePlan,
      floorplanVersion: 6,
    });

    await useFloorplanStore.getState().flushSaveNow();

    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(useFloorplanStore.getState().floorplanVersion).toBe(6);
    expect(useFloorplanStore.getState().syncStatus).toBe('error');
    expect(useFloorplanStore.getState().syncError).toContain('已载入最新版本');
  });
});
