import { create } from 'zustand';
import { apiClient } from '../services/apiClient';
import { toChineseErrorMessage } from '../utils/error';
import type { DeviceTypeDTO } from '../types/schema';

interface DeviceTypeState {
  types: DeviceTypeDTO[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  loadTypes: (force?: boolean) => Promise<void>;
  createType: (dto: DeviceTypeDTO) => Promise<DeviceTypeDTO>;
  updateType: (code: string, dto: DeviceTypeDTO) => Promise<DeviceTypeDTO>;
  deleteType: (code: string) => Promise<void>;
  getByCode: (code: string) => DeviceTypeDTO | undefined;
  getByCategory: (category: string) => DeviceTypeDTO[];
}

let loadPromise: Promise<void> | null = null;

export const useDeviceTypeStore = create<DeviceTypeState>((set, get) => ({
  types: [],
  loading: false,
  loaded: false,
  error: null,

  async loadTypes(force = false) {
    if (!force && (get().loaded || loadPromise)) {
      if (loadPromise) return loadPromise;
      return;
    }
    if (loadPromise) return loadPromise;
    set({ loading: true, error: null });
    loadPromise = apiClient
      .listFurnitureTypes()
      .then((types) => {
        set({ types, loaded: true, loading: false, error: null });
      })
      .catch((err) => {
        set({ loading: false, error: toChineseErrorMessage(err, '加载设备类型失败') });
      })
      .finally(() => {
        loadPromise = null;
      });
    return loadPromise;
  },

  async createType(dto) {
    try {
      const created = await apiClient.createFurnitureType(dto);
      set((state) => ({ types: [...state.types.filter((item) => item.code !== created.code), created], error: null }));
      return created;
    } catch (err) {
      const message = toChineseErrorMessage(err, '新增设备类型失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async updateType(code, dto) {
    try {
      const updated = await apiClient.updateFurnitureType(code, dto);
      set((state) => ({
        types: state.types.map((item) => (item.code === code ? updated : item)),
        error: null,
      }));
      return updated;
    } catch (err) {
      const message = toChineseErrorMessage(err, '更新设备类型失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async deleteType(code) {
    try {
      await apiClient.deleteFurnitureType(code);
      set((state) => ({ types: state.types.filter((item) => item.code !== code), error: null }));
    } catch (err) {
      const message = toChineseErrorMessage(err, '删除设备类型失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  getByCode(code) {
    return get().types.find((item) => item.code === code);
  },

  getByCategory(category) {
    return get().types.filter((item) => item.category === category);
  },
}));
