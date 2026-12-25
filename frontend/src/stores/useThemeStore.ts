import { create } from 'zustand';

export type ThemeMode = 'day' | 'night';
export type WorkspaceMode = 'control' | 'edit_floorplan';
export type CameraProjectionMode = '3d' | '2d';

const THEME_STORAGE_KEY = 'lumina_theme_mode';

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'day';
  const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
  return saved === 'night' ? 'night' : 'day';
}

function applyDomTheme(mode: ThemeMode): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', mode);
    document.documentElement.classList.toggle('dark', mode === 'night');
  }
}

interface ThemeUiState {
  theme: ThemeMode;
  workspaceMode: WorkspaceMode;
  activeSceneId: string;
  cameraProjection: CameraProjectionMode;
  cameraResetTick: number;
  zoomImpulse: { tick: number; delta: number };
  devDrawerOpen: boolean;
  managementCenterOpen: boolean;

  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  setActiveSceneId: (sceneId: string) => void;
  setCameraProjection: (mode: CameraProjectionMode) => void;
  toggleCameraProjection: () => void;
  triggerCameraReset: () => void;
  stepCameraZoom: (delta: number) => void;
  setDevDrawerOpen: (open: boolean) => void;
  setManagementCenterOpen: (open: boolean) => void;
}

const initialTheme = readInitialTheme();
applyDomTheme(initialTheme);

export const useThemeStore = create<ThemeUiState>((set, get) => ({
  theme: initialTheme,
  workspaceMode: 'control',
  activeSceneId: 'home',
  cameraProjection: '3d',
  cameraResetTick: 0,
  zoomImpulse: { tick: 0, delta: 0 },
  devDrawerOpen: false,
  managementCenterOpen: false,

  setTheme(theme) {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
    applyDomTheme(theme);
    set({ theme });
  },

  toggleTheme() {
    const next: ThemeMode = get().theme === 'day' ? 'night' : 'day';
    get().setTheme(next);
  },

  setWorkspaceMode(mode) {
    set({ workspaceMode: mode });
  },

  setActiveSceneId(sceneId) {
    set({ activeSceneId: sceneId });
  },

  setCameraProjection(mode) {
    set({ cameraProjection: mode });
  },

  toggleCameraProjection() {
    set((s) => ({
      cameraProjection: s.cameraProjection === '3d' ? '2d' : '3d',
    }));
  },

  triggerCameraReset() {
    set((s) => ({
      cameraResetTick: s.cameraResetTick + 1,
    }));
  },

  stepCameraZoom(delta) {
    set((s) => ({
      zoomImpulse: { tick: s.zoomImpulse.tick + 1, delta },
    }));
  },

  setDevDrawerOpen(open) {
    set({ devDrawerOpen: open });
  },

  setManagementCenterOpen(open) {
    set({ managementCenterOpen: open });
  },
}));
