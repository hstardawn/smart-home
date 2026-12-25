import { create } from 'zustand';

export type WorkspaceView = 'overview' | 'spatial' | 'devices' | 'insights';

interface NavigationState {
  activeMode: WorkspaceView;
  deviceCategoryFilter: string;
  spatialInventoryOpen: boolean;
  spatialInspectorOpen: boolean;
  setActiveMode: (mode: WorkspaceView) => void;
  openDeviceCenter: (category?: string) => void;
  setDeviceCategoryFilter: (category: string) => void;
  setSpatialInventoryOpen: (open: boolean) => void;
  setSpatialInspectorOpen: (open: boolean) => void;
}

export const useNavigationStore = create<NavigationState>((set) => ({
  activeMode: 'overview',
  deviceCategoryFilter: 'all',
  spatialInventoryOpen: false,
  spatialInspectorOpen: false,

  setActiveMode(mode) {
    set({
      activeMode: mode,
      ...(mode === 'devices' ? { deviceCategoryFilter: 'all' } : {}),
      ...(mode === 'spatial' ? {} : { spatialInventoryOpen: false, spatialInspectorOpen: false }),
    });
  },

  openDeviceCenter(category = 'all') {
    set({
      activeMode: 'devices',
      deviceCategoryFilter: category,
      spatialInventoryOpen: false,
      spatialInspectorOpen: false,
    });
  },

  setDeviceCategoryFilter(category) {
    set({ deviceCategoryFilter: category });
  },

  setSpatialInventoryOpen(open) {
    set({ spatialInventoryOpen: open });
  },

  setSpatialInspectorOpen(open) {
    set({ spatialInspectorOpen: open });
  },
}));
