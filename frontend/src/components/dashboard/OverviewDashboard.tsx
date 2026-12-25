import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BellRing,
  Blinds,
  Box,
  CloudSun,
  Droplets,
  Footprints,
  Home,
  Lightbulb,
  Lock,
  Moon,
  RefreshCw,
  Sparkles,
  Sun,
  Thermometer,
  Wifi,
  Zap,
} from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { canTriggerScene, useAuthStore } from '../../stores/useAuthStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import {
  sceneProgressTerminal,
  useHomeManagementStore,
} from '../../stores/useHomeManagementStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { useThemeStore } from '../../stores/useThemeStore';
import type { ActivityItem, DashboardSummary, DeviceDTO, SceneDTO } from '../../types/schema';
import { toChineseErrorMessage } from '../../utils/error';
import {
  buildEnergyComfortSuggestions,
  deriveActivityTimeline,
  deriveDashboardSnapshot,
  mergeDashboardSummary,
  type EnergyComfortSuggestion,
} from './dashboardModel';
import {
  deviceCategoryLabel,
  inferDeviceCategory,
  isDeviceActive,
} from '../workspace/deviceHelpers';
import { orderedScenes } from '../workspace/sceneUtils';

const VIEW_LABELS = {
  overview: '全屋总览',
  spatial: '3D 空间',
  devices: '设备中心',
  insights: '自动化与洞察',
} as const;

function greetingForHour(hour: number): string {
  if (hour < 6) return '夜深了';
  if (hour < 12) return '早上好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

function formatMetric(value: number | undefined, unit: string): string {
  return value === undefined ? '--' : `${value.toFixed(1)}${unit}`;
}

function formatIlluminance(value: number | undefined): string {
  return value === undefined ? '--' : `${Math.round(value)}lx`;
}

function SceneIcon({ sceneId }: { sceneId: string }) {
  if (sceneId === 'home') return <Sun size={16} aria-hidden />;
  if (sceneId === 'away') return <Footprints size={16} aria-hidden />;
  if (sceneId === 'sleep') return <Moon size={16} aria-hidden />;
  return <Sparkles size={16} aria-hidden />;
}

function CategoryIcon({ category }: { category: string }) {
  if (category === 'light') return <Lightbulb size={16} aria-hidden />;
  if (category === 'ac') return <Thermometer size={16} aria-hidden />;
  if (category === 'curtain') return <Blinds size={16} aria-hidden />;
  if (category === 'lock') return <Lock size={16} aria-hidden />;
  if (category === 'humidifier') return <Droplets size={16} aria-hidden />;
  if (category === 'appliance') return <Zap size={16} aria-hidden />;
  return <Box size={16} aria-hidden />;
}

function ActivityIcon({ type }: { type: ActivityItem['type'] }) {
  if (type === 'scene') return <Sparkles size={15} aria-hidden />;
  if (type === 'environment') return <CloudSun size={15} aria-hidden />;
  if (type === 'automation') return <Zap size={15} aria-hidden />;
  if (type === 'alert') return <AlertTriangle size={15} aria-hidden />;
  if (type === 'device') return <Activity size={15} aria-hidden />;
  return <BellRing size={15} aria-hidden />;
}

function formatActivityTime(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '--';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function SuggestionLink({
  suggestion,
  onNavigate,
}: {
  suggestion: EnergyComfortSuggestion;
  onNavigate: (mode: 'devices' | 'insights' | 'spatial') => void;
}) {
  if (!suggestion.targetMode) return null;
  const label = suggestion.targetMode === 'devices'
    ? '查看设备'
    : suggestion.targetMode === 'insights'
      ? '查看自动化'
      : '查看空间';
  return (
    <button
      type="button"
      className="v2-text-link"
      onClick={() => onNavigate(suggestion.targetMode!)}
    >
      {label}
      <ArrowRight size={13} aria-hidden />
    </button>
  );
}

export const OverviewDashboard: React.FC = () => {
  const user = useAuthStore((state) => state.user);
  const rooms = useFloorplanStore((state) => state.rooms);
  const furniture = useFloorplanStore((state) => state.furniture);
  const selectFurniture = useFloorplanStore((state) => state.selectFurniture);
  const syncStatus = useFloorplanStore((state) => state.syncStatus);
  const syncError = useFloorplanStore((state) => state.syncError);
  const devicesById = useDeviceStore((state) => state.devicesById);
  const deviceIds = useDeviceStore((state) => state.deviceIds);
  const wsStatus = useDeviceStore((state) => state.wsStatus);
  const environment = useHomeManagementStore((state) => state.environment);
  const configs = useHomeManagementStore((state) => state.configs);
  const scenes = useHomeManagementStore((state) => state.scenes);
  const loadingScenes = useHomeManagementStore((state) => state.loadingScenes);
  const sceneProgressByExecution = useHomeManagementStore((state) => state.sceneProgressByExecution);
  const activeExecutionId = useHomeManagementStore((state) => state.activeExecutionId);
  const triggerScene = useHomeManagementStore((state) => state.triggerScene);
  const activeMode = useNavigationStore((state) => state.activeMode);
  const setActiveMode = useNavigationStore((state) => state.setActiveMode);
  const openDeviceCenter = useNavigationStore((state) => state.openDeviceCenter);
  const setSpatialInspectorOpen = useNavigationStore((state) => state.setSpatialInspectorOpen);
  const workspaceMode = useThemeStore((state) => state.workspaceMode);

  const [apiSummary, setApiSummary] = useState<DashboardSummary | null>(null);
  const [apiActivity, setApiActivity] = useState<ActivityItem[] | null>(null);
  const [apiConnected, setApiConnected] = useState<boolean | null>(null);
  const [loadingApi, setLoadingApi] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);
  const [pendingScene, setPendingScene] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const flash = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 3600);
  };

  useEffect(() => {
    let cancelled = false;
    setLoadingApi(true);
    void Promise.allSettled([apiClient.getDashboardSummary(), apiClient.listActivity(12)]).then(([summaryResult, activityResult]) => {
      if (cancelled) return;
      setApiSummary(summaryResult.status === 'fulfilled' ? summaryResult.value : null);
      setApiActivity(activityResult.status === 'fulfilled' ? activityResult.value : null);
      setApiConnected(summaryResult.status === 'fulfilled' || activityResult.status === 'fulfilled');
      setLoadingApi(false);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  const devices = useMemo(
    () => deviceIds.map((id) => devicesById[id]).filter((device): device is DeviceDTO => Boolean(device)),
    [deviceIds, devicesById]
  );

  const executions = useMemo(
    () => Object.values(sceneProgressByExecution),
    [sceneProgressByExecution]
  );

  const derived = useMemo(
    () => deriveDashboardSnapshot({ rooms, furniture, devices, environment, configs }),
    [rooms, furniture, devices, environment, configs]
  );

  const view = useMemo(
    () => mergeDashboardSummary(apiSummary, derived, rooms),
    [apiSummary, derived, rooms]
  );

  const fallbackActivity = useMemo(
    () => deriveActivityTimeline({ devices, environment, rooms, executions, scenes, limit: 12 }),
    [devices, environment, rooms, executions, scenes]
  );
  const activity = apiActivity ?? fallbackActivity;

  const quickScenes = useMemo(() => orderedScenes(scenes), [scenes]);
  const activeProgress = activeExecutionId ? sceneProgressByExecution[activeExecutionId] : undefined;
  const canTrigger = canTriggerScene(user);
  const controlsFrozen = workspaceMode === 'edit_floorplan';

  const suggestions = useMemo(
    () => buildEnergyComfortSuggestions({
      rooms,
      furniture,
      devices,
      environment,
      configs,
      averageTemperature: view.averageTemperature,
      scenes,
    }),
    [rooms, furniture, devices, environment, configs, view.averageTemperature, scenes]
  );

  const categoryEntries = useMemo(() => {
    const furnitureByDevice = new Map(
      furniture.filter((item) => item.deviceId).map((item) => [item.deviceId as string, item])
    );
    const counts = new Map<string, { category: string; count: number; active: number; online: number }>();
    for (const device of devices) {
      const category = inferDeviceCategory(device, furnitureByDevice.get(device.deviceId));
      const current = counts.get(category) ?? { category, count: 0, active: 0, online: 0 };
      current.count += 1;
      current.online += device.online ? 1 : 0;
      current.active += isDeviceActive(device) ? 1 : 0;
      counts.set(category, current);
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count);
  }, [devices, furniture]);

  const displayName = user?.displayName ?? user?.username ?? '住户';
  const greeting = greetingForHour(new Date().getHours());
  const modeLabel = VIEW_LABELS[activeMode];
  const workspaceModeLabel = workspaceMode === 'edit_floorplan' ? '编辑平面图' : '查看与控制';
  const isSynced = wsStatus === 'connected' && syncStatus !== 'error';
  const syncLabel = syncStatus === 'error'
    ? '保存失败'
    : syncStatus === 'saving' || syncStatus === 'loading'
      ? '同步中'
      : isSynced
        ? '已同步'
        : '重连中';
  const onlineRate = view.totalDevices > 0
    ? `${Math.round((view.onlineDevices / view.totalDevices) * 100)}%`
    : '--';
  const usingFallbackSummary = !loadingApi && apiSummary === null;

  const handleEnterRoom = (roomId: string) => {
    const roomFurniture = furniture.filter((item) => item.roomId === roomId);
    const target = roomFurniture.find((item) => item.deviceId) ?? roomFurniture[0];
    if (target) {
      selectFurniture(target.id);
      setSpatialInspectorOpen(Boolean(target.deviceId));
    }
    setActiveMode('spatial');
  };

  const handleActivateScene = async (scene: SceneDTO) => {
    if (controlsFrozen) {
      flash('编辑模式中，退出后控制');
      return;
    }
    if (!canTrigger) {
      flash('当前账号无场景触发权限');
      return;
    }
    setPendingScene(scene.sceneId);
    try {
      const result = await triggerScene(scene.sceneId);
      flash(
        result.accepted
          ? result.reason ?? result.explanation ?? `已触发「${scene.name}」场景`
          : '场景未受理'
      );
    } catch (err) {
      flash(toChineseErrorMessage(err, '场景切换失败，请稍后重试'));
    } finally {
      setPendingScene(null);
    }
  };

  const navigateSuggestion = (mode: 'devices' | 'insights' | 'spatial') => {
    if (mode === 'devices') openDeviceCenter('all');
    else setActiveMode(mode);
  };

  return (
    <section className="v2-scroll-page dashboard-page" aria-labelledby="overview-title">
      <header className="v2-page-header">
        <div>
          <p className="v2-eyebrow">全屋总览</p>
          <h1 id="overview-title">{greeting}，{displayName}</h1>
          <div className="v2-meta-row">
            <span className="v2-meta-pill">当前模式：{modeLabel} · {workspaceModeLabel}</span>
            <span className={`v2-meta-pill ${isSynced ? 'ok' : 'warn'}`} title={syncError ?? '空间与设备状态同步指示'}>
              <span className={`sync-dot ${isSynced ? '' : 'warn'}`} />
              {syncLabel}
            </span>
            <span className="v2-meta-pill">
              {loadingApi
                ? '正在同步摘要…'
                : apiSummary
                  ? '后端摘要已更新'
                  : apiConnected
                    ? '后端活动已更新，摘要为本地派生'
                    : '本地实时派生'}
            </span>
          </div>
        </div>
        <div className="v2-header-actions">
          <button
            type="button"
            className="v2-secondary-btn"
            onClick={() => setReloadToken((value) => value + 1)}
            disabled={loadingApi}
          >
            <RefreshCw size={15} className={loadingApi ? 'spin' : undefined} aria-hidden />
            刷新摘要
          </button>
          <button type="button" className="v2-primary-btn" onClick={() => setActiveMode('spatial')}>
            进入 3D 空间
            <ArrowRight size={15} aria-hidden />
          </button>
        </div>
      </header>

      {usingFallbackSummary && (
        <div className="v2-fallback-note" role="status">
          摘要接口暂不可用，当前使用设备、环境、场景与户型数据实时派生。
        </div>
      )}

      <section className="v2-kpi-grid" aria-label="全屋关键指标">
        <article className="v2-card v2-kpi-card">
          <div className="v2-kpi-icon"><Thermometer size={18} aria-hidden /></div>
          <div>
            <p className="v2-kpi-label">全屋平均温湿度</p>
            <div className="v2-kpi-dual">
              <strong>{formatMetric(view.averageTemperature, '°C')}</strong>
              <span><Droplets size={13} aria-hidden />{formatMetric(view.averageHumidity, '%')}</span>
            </div>
            <p className="v2-kpi-sub">基于在线传感器与设备读数</p>
          </div>
        </article>
        <article className="v2-card v2-kpi-card">
          <div className="v2-kpi-icon blue"><Wifi size={18} aria-hidden /></div>
          <div>
            <p className="v2-kpi-label">在线设备</p>
            <strong className="v2-kpi-value">{view.onlineDevices} / {view.totalDevices}</strong>
            <p className="v2-kpi-sub">在线率 {onlineRate}</p>
          </div>
        </article>
        <article className="v2-card v2-kpi-card">
          <div className="v2-kpi-icon amber"><Zap size={18} aria-hidden /></div>
          <div>
            <p className="v2-kpi-label">活跃设备</p>
            <strong className="v2-kpi-value">{view.activeDevices}</strong>
            <p className="v2-kpi-sub">当前开启或运行中</p>
          </div>
        </article>
        <article className={`v2-card v2-kpi-card ${view.offlineAlerts > 0 ? 'alert' : ''}`}>
          <div className="v2-kpi-icon danger"><BellRing size={18} aria-hidden /></div>
          <div>
            <p className="v2-kpi-label">离线告警</p>
            <strong className="v2-kpi-value">{view.offlineAlerts}</strong>
            <p className="v2-kpi-sub">{view.offlineDevices} 台设备离线</p>
          </div>
        </article>
      </section>

      <section className="v2-section" aria-labelledby="overview-rooms-title">
        <div className="v2-section-head">
          <div>
            <p className="v2-eyebrow">空间状态</p>
            <h2 id="overview-rooms-title">房间概览</h2>
          </div>
          <span className="v2-section-note">点击房间进入 3D 空间</span>
        </div>
        {view.rooms.length === 0 ? (
          <div className="v2-card empty-placeholder">暂无房间数据，请先加载或编辑户型。</div>
        ) : (
          <div className="v2-room-grid">
            {view.rooms.map((room) => {
              const occupancyLabel = room.occupancy === undefined ? '状态未知' : room.occupancy ? '有人' : '无人';
              return (
                <button
                  key={room.roomId}
                  type="button"
                  className={`v2-room-card ${room.alarmCount > 0 ? 'has-alarm' : ''}`}
                  onClick={() => handleEnterRoom(room.roomId)}
                  aria-label={`${room.name}：${occupancyLabel}，${room.alarmCount} 项报警，点击进入 3D 空间`}
                >
                  <span className="v2-room-head">
                    <span>
                      <strong>{room.name}</strong>
                      <small>{room.deviceCount} 台设备</small>
                    </span>
                    <span className={`v2-badge ${room.occupancy ? 'warm' : ''}`}>{occupancyLabel}</span>
                  </span>
                  <span className="v2-room-metrics">
                    <span><small>温度</small><b>{formatMetric(room.temperature, '°C')}</b></span>
                    <span><small>湿度</small><b>{room.humidity === undefined ? '--' : `${room.humidity.toFixed(1)}%`}</b></span>
                    <span><small>光照</small><b>{formatIlluminance(room.illuminance)}</b></span>
                    <span><small>在线</small><b>{room.onlineDeviceCount}/{room.deviceCount}</b></span>
                  </span>
                  <span className={`v2-room-alarm ${room.alarmCount > 0 ? 'active' : ''}`}>
                    {room.alarmCount > 0
                      ? `${room.alarmCount} 项报警 · ${room.alarms[0] ?? '请检查环境与设备'}`
                      : '无报警'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <div className="v2-two-col">
        <div className="v2-stack">
          <section className="v2-card" aria-labelledby="overview-scenes-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">快捷场景</p>
                <h2 id="overview-scenes-title">一键切换居家状态</h2>
              </div>
              {controlsFrozen && <span className="v2-freeze-hint">编辑模式中，退出后控制</span>}
            </div>
            {loadingScenes && quickScenes.length === 0 ? (
              <div className="empty-placeholder">正在加载场景…</div>
            ) : quickScenes.length === 0 ? (
              <div className="empty-placeholder">暂无可用场景</div>
            ) : (
              <div className="v2-scene-grid">
                {quickScenes.map((scene) => {
                  const isRunning = pendingScene === scene.sceneId
                    || (activeProgress?.sceneId === scene.sceneId && !sceneProgressTerminal(activeProgress.status));
                  const disabled = controlsFrozen || !canTrigger || pendingScene !== null;
                  return (
                    <button
                      key={scene.sceneId}
                      type="button"
                      className={`v2-scene-card ${isRunning ? 'running' : ''}`}
                      disabled={disabled}
                      title={controlsFrozen ? '编辑模式中，退出后控制' : !canTrigger ? '当前账号无场景触发权限' : scene.description}
                      onClick={() => void handleActivateScene(scene)}
                    >
                      <span className="v2-scene-icon"><SceneIcon sceneId={scene.sceneId} /></span>
                      <span className="v2-scene-copy">
                        <strong>{isRunning ? '执行中' : scene.name}</strong>
                        <small>{scene.description || `${scene.actions.length} 个动作`}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="v2-card" aria-labelledby="overview-categories-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">设备分类</p>
                <h2 id="overview-categories-title">设备摘要</h2>
              </div>
              <button type="button" className="v2-text-link" onClick={() => openDeviceCenter('all')}>
                查看全部 <ArrowRight size={13} aria-hidden />
              </button>
            </div>
            {categoryEntries.length === 0 ? (
              <div className="empty-placeholder">暂无设备数据</div>
            ) : (
              <div className="v2-category-grid">
                {categoryEntries.map((entry) => (
                  <button
                    key={entry.category}
                    type="button"
                    className="v2-category-card"
                    onClick={() => openDeviceCenter(entry.category)}
                  >
                    <span className="v2-category-icon"><CategoryIcon category={entry.category} /></span>
                    <span>
                      <strong>{deviceCategoryLabel(entry.category)}</strong>
                      <small>{entry.count} 台 · 在线 {entry.online} · 活跃 {entry.active}</small>
                    </span>
                    <ArrowRight size={14} aria-hidden />
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="v2-card" aria-labelledby="overview-suggestions-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">智能建议</p>
                <h2 id="overview-suggestions-title">节能与舒适建议</h2>
              </div>
            </div>
            <div className="v2-suggestion-list">
              {suggestions.map((suggestion) => (
                <article key={suggestion.id} className={`v2-suggestion-card ${suggestion.tone}`}>
                  <div className="v2-suggestion-head">
                    <span className="v2-suggestion-icon">
                      {suggestion.tone === 'alert'
                        ? <AlertTriangle size={15} aria-hidden />
                        : suggestion.tone === 'energy'
                          ? <Zap size={15} aria-hidden />
                          : <Home size={15} aria-hidden />}
                    </span>
                    <strong>{suggestion.title}</strong>
                  </div>
                  <p>{suggestion.detail}</p>
                  <SuggestionLink suggestion={suggestion} onNavigate={navigateSuggestion} />
                </article>
              ))}
            </div>
          </section>
        </div>

        <aside className="v2-card v2-activity-card" aria-labelledby="overview-activity-title">
          <div className="v2-card-head">
            <div>
              <p className="v2-eyebrow">时间线</p>
              <h2 id="overview-activity-title">最近活动</h2>
            </div>
            <span className="v2-section-note">最近 {activity.length} 条</span>
          </div>
          {activity.length === 0 ? (
            <div className="empty-placeholder">暂无活动记录</div>
          ) : (
            <ol className="v2-activity-list">
              {activity.map((item) => (
                <li key={item.id} className="v2-activity-item">
                  <span className={`v2-activity-icon ${item.type}`}><ActivityIcon type={item.type} /></span>
                  <span className="v2-activity-copy">
                    <strong>{item.title}</strong>
                    {item.description && <small>{item.description}</small>}
                    <time dateTime={item.timestamp}>{formatActivityTime(item.timestamp)}</time>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </aside>
      </div>

      {toast && <div className="gentle-toast" role="status">{toast}</div>}
    </section>
  );
};
