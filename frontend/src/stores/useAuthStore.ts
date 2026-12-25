import { create } from 'zustand';
import { apiClient, USE_MOCK_BACKEND } from '../services/apiClient';
import {
  clearAuthToken,
  clearExplicitLoggedOutMarker,
  getAuthToken,
  isExplicitlyLoggedOut,
  registerUnauthorizedHandler,
  setAuthToken,
} from '../services/authSession';
import type { AuthUser, DeviceDTO, UserRole } from '../types/schema';

export type Permission =
  | 'edit_floorplan'
  | 'manage_system'
  | 'control_device'
  | 'use_assistant'
  | 'trigger_scene'
  | 'trigger_sensitive_scene'
  | 'view_management';

export function can(user: AuthUser | null, permission: Permission): boolean {
  if (!user) return false;
  const role = user.role;
  switch (permission) {
    case 'edit_floorplan':
    case 'manage_system':
      return role === 'admin';
    case 'control_device':
    case 'use_assistant':
    case 'trigger_scene':
    case 'trigger_sensitive_scene':
      return role === 'admin' || role === 'member';
    case 'view_management':
      return role === 'admin' || role === 'member';
  }
}

export function canEditFloorplan(user: AuthUser | null): boolean {
  return can(user, 'edit_floorplan');
}

export function canManageSystem(user: AuthUser | null): boolean {
  return can(user, 'manage_system');
}

export function canUseAssistant(user: AuthUser | null): boolean {
  return can(user, 'use_assistant');
}

export function canTriggerScene(user: AuthUser | null): boolean {
  return can(user, 'trigger_scene');
}

export function canControlDevice(
  user: AuthUser | null,
  device: Pick<DeviceDTO, 'deviceId' | 'roomId' | 'name' | 'capabilities'>,
  furnitureCategory?: string
): boolean {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'member') return true;
  if (user.role !== 'guest') return false;

  const allowedRooms = user.allowedRooms ?? [];
  if (allowedRooms.length > 0 && !allowedRooms.includes(device.roomId)) return false;
  const isLivingRoom = device.roomId === 'room-living' || /客厅|living/i.test(device.roomId);
  if (!isLivingRoom) return false;

  const caps = new Set(device.capabilities.map((cap) => cap.key));
  const category = (furnitureCategory ?? '').toLowerCase();
  if (category && !category.includes('light') && !category.includes('curtain')) return false;
  const isCurtain = category.includes('curtain') || caps.has('openness') || /窗帘|纱帘|curtain/i.test(device.name);
  const isLight = category.includes('light') || caps.has('brightness') || /灯|照明|light/i.test(device.name);
  return isCurtain || isLight;
}

export function roleLabel(role: UserRole): string {
  if (role === 'admin') return '管理员';
  if (role === 'member') return '家庭成员';
  return '访客';
}

interface AuthState {
  user: AuthUser | null;
  token: string | null;
  initialized: boolean;
  loading: boolean;
  error: string | null;
  sessionNotice: string | null;

  initialize: () => Promise<void>;
  login: (username: string, password: string) => Promise<boolean>;
  logout: () => void;
  clearError: () => void;
  setSessionNotice: (message: string | null) => void;
}

let initializePromise: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: getAuthToken(),
  initialized: false,
  loading: false,
  error: null,
  sessionNotice: null,

  async initialize() {
    if (get().initialized) return;
    if (initializePromise) return initializePromise;

    initializePromise = (async () => {
      set({ loading: true, error: null });
      const token = getAuthToken();
      if (token) {
        try {
          const user = await apiClient.getCurrentUser();
          set({ user, token, initialized: true, loading: false });
          return;
        } catch {
          clearAuthToken();
        }
      }

      if (USE_MOCK_BACKEND && !isExplicitlyLoggedOut()) {
        try {
          const result = await apiClient.login('admin', 'admin123');
          setAuthToken(result.token);
          set({ user: result.user, token: result.token, initialized: true, loading: false });
          return;
        } catch {
          // Fall through to the login screen when the demo login is unavailable.
        }
      }

      set({ user: null, token: null, initialized: true, loading: false });
    })().finally(() => {
      initializePromise = null;
    });

    return initializePromise;
  },

  async login(username, password) {
    set({ loading: true, error: null, sessionNotice: null });
    try {
      const result = await apiClient.login(username.trim(), password);
      clearExplicitLoggedOutMarker();
      setAuthToken(result.token);
      set({ user: result.user, token: result.token, loading: false, error: null });
      return true;
    } catch (err) {
      clearAuthToken();
      set({
        loading: false,
        error: err instanceof Error ? err.message : '登录失败，请检查账号和密码',
      });
      return false;
    }
  },

  logout() {
    clearAuthToken({ markLoggedOut: true });
    set({ user: null, token: null, error: null, sessionNotice: '已退出登录' });
  },

  clearError() {
    set({ error: null });
  },

  setSessionNotice(message) {
    set({ sessionNotice: message });
  },
}));

registerUnauthorizedHandler(() => {
  useAuthStore.setState({
    user: null,
    token: null,
    initialized: true,
    loading: false,
    sessionNotice: '登录已过期，请重新登录',
  });
});
