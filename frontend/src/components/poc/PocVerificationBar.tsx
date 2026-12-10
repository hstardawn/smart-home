import React, { useEffect, useRef, useState } from 'react';
import {
  Footprints,
  Home,
  Moon,
  Sun,
} from 'lucide-react';
import {
  mockBackendTransport,
  setMockForceTimeout504,
} from '../../mocks/mockBackendTransport';
import { apiClient, USE_MOCK_BACKEND } from '../../services/apiClient';
import { deviceWsClient } from '../../services/wsClient';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useThemeStore } from '../../stores/useThemeStore';

const QUICK_SCENES = [
  { id: 'home', label: '回家', Icon: Sun },
  { id: 'away', label: '离家', Icon: Footprints },
  { id: 'sleep', label: '睡眠', Icon: Moon },
] as const;

export const PocVerificationBar: React.FC = () => {
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const workspaceMode = useThemeStore((s) => s.workspaceMode);
  const setWorkspaceMode = useThemeStore((s) => s.setWorkspaceMode);
  const activeSceneId = useThemeStore((s) => s.activeSceneId);
  const setActiveSceneId = useThemeStore((s) => s.setActiveSceneId);
  const devDrawerOpen = useThemeStore((s) => s.devDrawerOpen);
  const setDevDrawerOpen = useThemeStore((s) => s.setDevDrawerOpen);

  const syncStatus = useFloorplanStore((s) => s.syncStatus);
  const stress50Active = useFloorplanStore((s) => s.stress50Active);
  const clearMemoryCacheAndReload = useFloorplanStore((s) => s.clearMemoryCacheAndReload);
  const toggleStress50 = useFloorplanStore((s) => s.toggleStress50);
  const setEditMode = useFloorplanStore((s) => s.setEditMode);
  const selectWall = useFloorplanStore((s) => s.selectWall);

  const wsStatus = useDeviceStore((s) => s.wsStatus);
  const droppedStaleCount = useDeviceStore((s) => s.droppedStaleCount);
  const replayedDeltaCount = useDeviceStore((s) => s.replayedDeltaCount);

  const [toast, setToast] = useState<string | null>(null);
  const [armed504, setArmed504] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  const flash = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2800);
  };

  useEffect(() => {
    if (!devDrawerOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setDevDrawerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [devDrawerOpen, setDevDrawerOpen]);

  const handleSwitchMode = (mode: 'control' | 'edit_floorplan') => {
    setWorkspaceMode(mode);
    if (mode === 'control') {
      setEditMode('select');
      selectWall(null);
    }
  };

  const handleActivateScene = async (sceneId: string, label: string) => {
    setActiveSceneId(sceneId);
    try {
      await apiClient.activateScene(sceneId);
      flash(`已切换至「${label}」场景`);
    } catch {
      flash(`场景切换失败，请稍后重试`);
    }
  };

  const isSynced = wsStatus === 'connected' && syncStatus !== 'error';

  return (
    <header className="topbar">
      {/* Left: Brand Identity + Workspace View/Edit Switch */}
      <div className="topbar-left">
        <div className="brand-link">
          <div className="brand-icon-box" aria-hidden="true">
            <Home size={16} />
          </div>
          <span className="brand-title">LuminaHome 灵境智居</span>
        </div>

        <div className="segmented-capsule" role="tablist" aria-label="工作模式切换">
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === 'control'}
            className={`seg-pill-btn ${workspaceMode === 'control' ? 'active' : ''}`}
            onClick={() => handleSwitchMode('control')}
          >
            查看与控制
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === 'edit_floorplan'}
            className={`seg-pill-btn ${workspaceMode === 'edit_floorplan' ? 'active' : ''}`}
            onClick={() => handleSwitchMode('edit_floorplan')}
          >
            编辑平面图
          </button>
        </div>
      </div>

      {/* Center: Quick Scene Switcher Capsule (回家 / 离家 / 睡眠) */}
      <nav className="segmented-capsule" aria-label="快捷场景切换">
        {QUICK_SCENES.map(({ id, label, Icon }) => {
          const isActive = activeSceneId === id;
          return (
            <button
              key={id}
              type="button"
              className={`seg-pill-btn ${isActive ? 'scene-active' : ''}`}
              onClick={() => void handleActivateScene(id, label)}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right: Sync Dot + Day/Night Theme Toggle + User Avatar (tucks away Dev/PoC drawer) */}
      <div className="topbar-right" ref={popoverRef}>
        <div className="sync-indicator" title="空间与设备状态同步指示">
          <span className={`sync-dot ${isSynced ? '' : 'warn'}`} />
          <span>{syncStatus === 'saving' ? '保存中' : isSynced ? '已同步' : '重连中'}</span>
        </div>

        <button
          type="button"
          className="circle-icon-btn theme-btn"
          onClick={toggleTheme}
          aria-label={theme === 'day' ? '切换至夜间模式' : '切换至日间模式'}
          title={theme === 'day' ? '切换至夜间模式' : '切换至日间模式'}
        >
          {theme === 'day' ? <Sun size={16} /> : <Moon size={16} />}
        </button>

        <button
          type="button"
          className="user-avatar-btn"
          onClick={() => setDevDrawerOpen(!devDrawerOpen)}
          title="家庭成员与开发者联调抽屉"
          aria-expanded={devDrawerOpen}
        >
          林
        </button>

        {/* Hidden Developer & PoC Verification Drawer (Never pollutes main interface) */}
        {devDrawerOpen && (
          <div className="dev-popover" role="dialog" aria-label="开发者联调工具">
            <div className="dev-popover-title">
              <span>联调与验收工具</span>
              <span>{USE_MOCK_BACKEND ? '离线联调' : '实时后端'}</span>
            </div>

            <div className="dev-grid">
              <button
                type="button"
                className="dev-action-btn"
                onClick={async () => {
                  await clearMemoryCacheAndReload();
                  flash('已清空本地缓存并从服务端恢复户型');
                }}
              >
                清缓存恢复
              </button>

              <button
                type="button"
                className="dev-action-btn"
                onClick={async () => {
                  await deviceWsClient.simulateReconnectCycle();
                  flash('已完成断线重连与快照缓冲重放');
                }}
              >
                模拟断线重连
              </button>

              {USE_MOCK_BACKEND && (
                <>
                  <button
                    type="button"
                    className="dev-action-btn"
                    onClick={() => {
                      mockBackendTransport.simulateBackendLightToggle('dev-light-living');
                      flash('已模拟服务端推送客厅主灯状态变更');
                    }}
                  >
                    模拟后端控灯
                  </button>

                  <button
                    type="button"
                    className="dev-action-btn"
                    onClick={() => {
                      mockBackendTransport.simulateStaleWsDelta('dev-light-living');
                      flash('已注入旧版本增量消息并安全丢弃');
                    }}
                  >
                    注入过期消息
                  </button>

                  <button
                    type="button"
                    className={`dev-action-btn ${armed504 ? 'active' : ''}`}
                    onClick={() => {
                      const next = !armed504;
                      setArmed504(next);
                      setMockForceTimeout504(next);
                      flash(next ? '下次设备控制将模拟 504 超时' : '已关闭 504 超时模拟');
                    }}
                  >
                    {armed504 ? '504模拟已开启' : '模拟 504 超时'}
                  </button>
                </>
              )}

              <button
                type="button"
                className={`dev-action-btn ${stress50Active ? 'active' : ''}`}
                onClick={() => {
                  toggleStress50();
                  flash(stress50Active ? '已恢复常规家庭家具' : '已开启 50 件家具性能场景');
                }}
              >
                {stress50Active ? '退出 50 件压测' : '50 件家具压测'}
              </button>
            </div>

            <div className="dev-stats-line">
              <span>过期丢弃: {droppedStaleCount}</span>
              <span>缓冲重放: {replayedDeltaCount}</span>
            </div>
          </div>
        )}
      </div>

      {toast && <div className="gentle-toast">{toast}</div>}
    </header>
  );
};
