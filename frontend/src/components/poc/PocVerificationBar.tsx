import { Button, InputNumber, Modal, Popover, Segmented, Space } from 'antd';
import React, { useEffect, useRef, useState } from 'react';
import {
  Footprints,
  Home,
  LogOut,
  Moon,
  Settings,
  Sparkles,
  Sun,
  UserRound,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  mockBackendTransport,
  setMockForceTimeout504,
} from '../../mocks/mockBackendTransport';
import { apiClient, USE_MOCK_BACKEND } from '../../services/apiClient';
import { deviceWsClient } from '../../services/wsClient';
import {
  canEditFloorplan,
  canManageSystem,
  canTriggerScene,
  roleLabel,
  useAuthStore,
} from '../../stores/useAuthStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import {
  sceneProgressTerminal,
  useHomeManagementStore,
} from '../../stores/useHomeManagementStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { useThemeStore } from '../../stores/useThemeStore';
import { toChineseErrorMessage } from '../../utils/error';
import { LoginForm } from '../auth/LoginForm';
import { orderedScenes } from '../workspace/sceneUtils';

const SCENE_ICONS: Record<string, LucideIcon> = {
  home: Sun,
  away: Footprints,
  sleep: Moon,
};

function debugQueryEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('debug') === '1';
}

export const PocVerificationBar: React.FC = () => {
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  const theme = useThemeStore((s) => s.theme);
  const toggleTheme = useThemeStore((s) => s.toggleTheme);
  const workspaceMode = useThemeStore((s) => s.workspaceMode);
  const setWorkspaceMode = useThemeStore((s) => s.setWorkspaceMode);
  const activeSceneId = useThemeStore((s) => s.activeSceneId);
  const setActiveSceneId = useThemeStore((s) => s.setActiveSceneId);
  const devDrawerOpen = useThemeStore((s) => s.devDrawerOpen);
  const setDevDrawerOpen = useThemeStore((s) => s.setDevDrawerOpen);
  const setManagementCenterOpen = useThemeStore((s) => s.setManagementCenterOpen);
  const activeMode = useNavigationStore((s) => s.activeMode);
  const setActiveMode = useNavigationStore((s) => s.setActiveMode);

  const syncStatus = useFloorplanStore((s) => s.syncStatus);
  const syncError = useFloorplanStore((s) => s.syncError);
  const stress50Active = useFloorplanStore((s) => s.stress50Active);
  const clearMemoryCacheAndReload = useFloorplanStore((s) => s.clearMemoryCacheAndReload);
  const toggleStress50 = useFloorplanStore((s) => s.toggleStress50);
  const setEditMode = useFloorplanStore((s) => s.setEditMode);
  const selectWall = useFloorplanStore((s) => s.selectWall);

  const wsStatus = useDeviceStore((s) => s.wsStatus);
  const droppedStaleCount = useDeviceStore((s) => s.droppedStaleCount);
  const replayedDeltaCount = useDeviceStore((s) => s.replayedDeltaCount);

  const scenes = useHomeManagementStore((s) => s.scenes);
  const triggerScene = useHomeManagementStore((s) => s.triggerScene);
  const sceneNotice = useHomeManagementStore((s) => s.sceneNotice);
  const activeExecutionId = useHomeManagementStore((s) => s.activeExecutionId);
  const activeProgress = useHomeManagementStore((s) =>
    s.activeExecutionId ? s.sceneProgressByExecution[s.activeExecutionId] : undefined
  );

  const canEdit = canEditFloorplan(user);
  const canTrigger = canTriggerScene(user);
  const canManage = canManageSystem(user);
  const controlsFrozen = workspaceMode === 'edit_floorplan';
  const debugEnabled = canManage && debugQueryEnabled();
  const quickScenes = React.useMemo(() => orderedScenes(scenes), [scenes]);

  const [season, setSeason] = useState('summer');
  const [indoorTemp, setIndoor] = useState<number | null>(null);
  const [outdoorTemp, setOutdoor] = useState(32);
  const [humidity, setHumidity] = useState(55);
  const [pendingScene, setPendingScene] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [armed504, setArmed504] = useState(false);
  const [switchAccountOpen, setSwitchAccountOpen] = useState(false);
  const [dismissedExecutionId, setDismissedExecutionId] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const flash = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3600);
  };

  useEffect(() => {
    if (!canEdit && workspaceMode !== 'control') {
      setWorkspaceMode('control');
      setEditMode('select');
      selectWall(null);
    }
  }, [canEdit, workspaceMode, setWorkspaceMode, setEditMode, selectWall]);

  useEffect(() => {
    if (!devDrawerOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) setDevDrawerOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [devDrawerOpen, setDevDrawerOpen]);

  useEffect(() => {
    if (!activeExecutionId) return;
    setDismissedExecutionId((current) => (current === activeExecutionId ? current : null));
  }, [activeExecutionId]);

  const handleSwitchMode = (mode: 'control' | 'edit_floorplan') => {
    if (mode === 'edit_floorplan' && !canEdit) {
      flash('当前账号无户型编辑权限');
      return;
    }
    if (mode === 'edit_floorplan') setActiveMode('spatial');
    setWorkspaceMode(mode);
    if (mode === 'control') {
      setEditMode('select');
      selectWall(null);
    }
  };

  const handleActivateScene = async (sceneId: string, label: string) => {
    if (controlsFrozen) {
      flash('编辑模式中，退出后控制');
      return;
    }
    if (!canTrigger) {
      flash('当前账号无场景触发权限');
      return;
    }
    setPendingScene(sceneId);
    try {
      const result = await triggerScene(
        sceneId,
        sceneId === 'home' ? { season, indoorTemp: indoorTemp ?? undefined, outdoorTemp, humidity } : undefined
      );
      if (!result.accepted) {
        flash('场景未受理');
        return;
      }
      setActiveSceneId(sceneId);
      flash(result.reason ?? result.explanation ?? `已触发「${label}」场景`);
    } catch (err) {
      flash(toChineseErrorMessage(err, '场景切换失败，请稍后重试'));
    } finally {
      setPendingScene(null);
    }
  };

  const injectLiveTimeout = async () => {
    const floorplan = useFloorplanStore.getState();
    const devices = useDeviceStore.getState();
    const selected = floorplan.furniture.find((item) => item.id === floorplan.selectedFurnitureId);
    const deviceId =
      (selected?.deviceId && devices.devicesById[selected.deviceId] ? selected.deviceId : null)
      ?? devices.deviceIds.find((id) => devices.devicesById[id]?.online)
      ?? 'dev-light-living';
    try {
      await apiClient.injectDeviceFault(deviceId, 'timeout', 2);
      setDevDrawerOpen(false);
      flash(`已为「${devices.devicesById[deviceId]?.name ?? deviceId}」注入超时，下一次控制将提示 504`);
    } catch (error) {
      flash(toChineseErrorMessage(error, '故障注入失败'));
    }
  };

  const isSynced = wsStatus === 'connected' && syncStatus !== 'error';
  const syncReloaded = syncError?.includes('已载入最新版本') ?? false;
  const progressVisible = activeProgress && dismissedExecutionId !== activeProgress.executionId;
  const userInitial = (user?.displayName ?? user?.username ?? '?').slice(0, 1).toUpperCase();
  const activeSceneLabel = quickScenes.find((scene) => scene.sceneId === activeProgress?.sceneId)?.name ?? activeProgress?.sceneId;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand-link">
          <div className="brand-icon-box" aria-hidden="true"><Home size={16} /></div>
          <span className="brand-title">LuminaHome 灵境智居</span>
        </div>

        {activeMode === 'spatial' && (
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
            {canEdit && (
              <button
                type="button"
                role="tab"
                aria-selected={workspaceMode === 'edit_floorplan'}
                className={`seg-pill-btn ${workspaceMode === 'edit_floorplan' ? 'active' : ''}`}
                onClick={() => handleSwitchMode('edit_floorplan')}
              >
                编辑平面图
              </button>
            )}
          </div>
        )}
      </div>

      {canTrigger && quickScenes.length > 0 && (
        <nav className="segmented-capsule topbar-scenes" aria-label="快捷场景切换">
          {controlsFrozen && (
            <span className="topbar-freeze-hint" role="status">编辑模式中，退出后控制</span>
          )}
          {quickScenes.map((scene) => {
            const id = scene.sceneId;
            const label = scene.name || scene.sceneId;
            const Icon = SCENE_ICONS[id] ?? Sparkles;
            const isActive = activeSceneId === id;
            const isRunning = pendingScene === id || (activeProgress?.sceneId === id && !sceneProgressTerminal(activeProgress.status));
            return (
              <button
                key={id}
                disabled={controlsFrozen || pendingScene !== null}
                type="button"
                className={`seg-pill-btn ${isActive ? 'scene-active' : ''}`}
                title={controlsFrozen ? '编辑模式中，退出后控制' : scene.description}
                onClick={() => void handleActivateScene(id, label)}
              >
                <Icon size={14} />
                <span>{isRunning ? '执行中' : label}</span>
              </button>
            );
          })}
        </nav>
      )}

      <div className="topbar-right" ref={popoverRef}>
        {canTrigger && (
          <Popover
            trigger="click"
            title="回家场景 · 动态温控环境"
            content={
              <Space direction="vertical">
                <Segmented
                  value={season}
                  onChange={(value) => setSeason(String(value))}
                  options={[
                    { label: '夏季', value: 'summer' },
                    { label: '冬季', value: 'winter' },
                    { label: '春秋', value: 'transition' },
                  ]}
                />
                <label>室内温度 <InputNumber min={-20} max={55} value={indoorTemp} placeholder="设备读数" onChange={setIndoor} /> °C</label>
                <label>室外温度 <InputNumber min={-60} max={60} value={outdoorTemp} onChange={(v) => setOutdoor(v ?? 32)} /> °C</label>
                <label>室内湿度 <InputNumber min={0} max={100} value={humidity} onChange={(v) => setHumidity(v ?? 55)} /> %</label>
              </Space>
            }
          >
            <Button type="text">温控环境</Button>
          </Popover>
        )}

        {canManage && (
          <button
            type="button"
            className="topbar-manage-btn"
            onClick={() => setManagementCenterOpen(true)}
            title="环境、策略、场景、设备类型与自动化管理中心"
          >
            <Settings size={14} />
            <span>管理中心</span>
          </button>
        )}

        <div className="sync-indicator" title={syncError ?? '空间与设备状态同步指示'}>
          <span className={`sync-dot ${isSynced ? '' : 'warn'}`} />
          <span>{syncStatus === 'error' ? (syncReloaded ? '已重载' : '保存失败') : syncStatus === 'saving' ? '保存中' : isSynced ? '已同步' : '重连中'}</span>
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
          title={`${user?.displayName ?? user?.username ?? '用户'} · ${roleLabel(user?.role ?? 'guest')}`}
          aria-expanded={devDrawerOpen}
        >
          {userInitial}
        </button>

        {devDrawerOpen && (
          <div
            className="dev-popover account-popover"
            role="dialog"
            aria-label={debugEnabled ? '账号与联调工具' : '账号'}
          >
            <div className="account-popover-head">
              <div className="account-avatar"><UserRound size={16} /></div>
              <div>
                <strong>{user?.displayName ?? user?.username}</strong>
                <span>{roleLabel(user?.role ?? 'guest')} · {USE_MOCK_BACKEND ? 'Mock 模式' : '实时后端'}</span>
              </div>
            </div>

            <div className="account-actions">
              <button
                type="button"
                className="dev-action-btn"
                onClick={() => {
                  setDevDrawerOpen(false);
                  setSwitchAccountOpen(true);
                }}
              >
                切换账号
              </button>
              <button
                type="button"
                className="dev-action-btn danger"
                onClick={() => {
                  setDevDrawerOpen(false);
                  logout();
                }}
              >
                <LogOut size={13} />
                退出登录
              </button>
            </div>

            {debugEnabled && (
              <>
                <div className="dev-popover-title">
                  <span>联调与验收工具</span>
                  <span>{USE_MOCK_BACKEND ? '离线联调' : '实时后端'}</span>
                </div>
                <div className="dev-grid">
                  <button type="button" className="dev-action-btn" onClick={async () => { await clearMemoryCacheAndReload(); flash('已清空本地缓存并从服务端恢复户型'); }}>
                    清缓存恢复
                  </button>
                  <button type="button" className="dev-action-btn" onClick={async () => { await deviceWsClient.simulateReconnectCycle(); flash('已完成断线重连与快照缓冲重放'); }}>
                    模拟断线重连
                  </button>
                  {!USE_MOCK_BACKEND && (
                    <button type="button" className="dev-action-btn" onClick={() => void injectLiveTimeout()}>
                      模拟下次 504 超时
                    </button>
                  )}
                  {USE_MOCK_BACKEND && (
                    <>
                      <button type="button" className="dev-action-btn" onClick={() => { mockBackendTransport.simulateBackendLightToggle('dev-light-living'); flash('已模拟服务端推送客厅主灯状态变更'); }}>
                        模拟后端控灯
                      </button>
                      <button type="button" className="dev-action-btn" onClick={() => { mockBackendTransport.simulateStaleWsDelta('dev-light-living'); flash('已注入旧版本增量消息并安全丢弃'); }}>
                        注入过期消息
                      </button>
                      <button type="button" className="dev-action-btn" onClick={() => { mockBackendTransport.simulateUnknownWsEvent(); flash('已注入未知 WS 事件，设备状态不受影响'); }}>
                        未知 WS 事件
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
              </>
            )}
          </div>
        )}
      </div>

      {progressVisible && activeProgress && (
        <div className="scene-progress-strip" role="status" aria-live="polite">
          <div className="scene-progress-head">
            <strong>{activeSceneLabel} · {activeProgress.status}</strong>
            <span>{activeProgress.progress ?? 0}%</span>
            {sceneProgressTerminal(activeProgress.status) && (
              <button type="button" onClick={() => setDismissedExecutionId(activeProgress.executionId)} aria-label="关闭场景进度">×</button>
            )}
          </div>
          <div className="scene-progress-bar"><span style={{ width: `${activeProgress.progress ?? 0}%` }} /></div>
          {(activeProgress.reason || activeProgress.explanation || sceneNotice) && (
            <div className="scene-progress-reason">
              {activeProgress.reason ?? activeProgress.explanation ?? sceneNotice}
            </div>
          )}
          {activeProgress.currentAction && <div className="scene-progress-action">{activeProgress.currentAction}</div>}
        </div>
      )}

      {toast && <div className="gentle-toast">{toast}</div>}

      <Modal
        open={switchAccountOpen}
        title="切换演示账号"
        footer={null}
        onCancel={() => setSwitchAccountOpen(false)}
        width={460}
        destroyOnHidden
      >
        <LoginForm compact onSuccess={() => setSwitchAccountOpen(false)} onCancel={() => setSwitchAccountOpen(false)} />
      </Modal>
    </header>
  );
};
