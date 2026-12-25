import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Clock,
  Droplets,
  Lightbulb,
  Play,
  RefreshCw,
  Sparkles,
  Thermometer,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { canTriggerScene, canUseAssistant, useAuthStore } from '../../stores/useAuthStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import {
  sceneProgressTerminal,
  useHomeManagementStore,
} from '../../stores/useHomeManagementStore';
import { useThemeStore } from '../../stores/useThemeStore';
import type { SceneDTO, SceneExecution } from '../../types/schema';
import { toChineseErrorMessage } from '../../utils/error';
import { buildPolicyExplanations } from '../dashboard/dashboardModel';
import {
  formatSceneActionPreview,
  formatSceneExecutionStatusLabel,
  formatWorkspaceTimestamp,
  getSimulationStatusDisplay,
  orderedScenes,
} from './sceneUtils';

function sceneStatusLabel(status: string): string {
  return formatSceneExecutionStatusLabel(status);
}

function formatRoomMetric(value: number | undefined, unit: string, digits = 1): string {
  return value === undefined ? '--' : `${value.toFixed(digits)}${unit}`;
}

function formatExecutionTime(execution: SceneExecution): string {
  const value = execution.finishedAt ?? execution.startedAt;
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export const InsightsCenter: React.FC = () => {
  const user = useAuthStore((state) => state.user);
  const rooms = useFloorplanStore((state) => state.rooms);
  const devicesById = useDeviceStore((state) => state.devicesById);
  const environment = useHomeManagementStore((state) => state.environment);
  const evaluation = useHomeManagementStore((state) => state.evaluation);
  const environmentSimulation = useHomeManagementStore((state) => state.environmentSimulation);
  const loadEnvironmentSimulation = useHomeManagementStore((state) => state.loadEnvironmentSimulation);
  const configs = useHomeManagementStore((state) => state.configs);
  const scenes = useHomeManagementStore((state) => state.scenes);
  const automations = useHomeManagementStore((state) => state.automations);
  const suggestions = useHomeManagementStore((state) => state.suggestions);
  const sceneProgressByExecution = useHomeManagementStore((state) => state.sceneProgressByExecution);
  const activeExecutionId = useHomeManagementStore((state) => state.activeExecutionId);
  const loadingScenes = useHomeManagementStore((state) => state.loadingScenes);
  const loadingSuggestions = useHomeManagementStore((state) => state.loadingSuggestions);
  const miningHabits = useHomeManagementStore((state) => state.miningHabits);
  const triggerScene = useHomeManagementStore((state) => state.triggerScene);
  const evaluateEnvironment = useHomeManagementStore((state) => state.evaluateEnvironment);
  const actOnSuggestion = useHomeManagementStore((state) => state.actOnSuggestion);
  const mineHabits = useHomeManagementStore((state) => state.mineHabits);
  const workspaceMode = useThemeStore((state) => state.workspaceMode);

  const [pendingScene, setPendingScene] = useState<string | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [suggestionBusyId, setSuggestionBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    void loadEnvironmentSimulation();
  }, [loadEnvironmentSimulation]);

  const controlsFrozen = workspaceMode === 'edit_floorplan';
  const canTrigger = canTriggerScene(user);
  const canManageHabits = canUseAssistant(user);
  const sessionId = useMemo(() => `insights-${user?.username ?? 'guest'}`, [user?.username]);

  const flash = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 3600);
  };

  const quickScenes = useMemo(() => orderedScenes(scenes), [scenes]);
  const activeProgress = activeExecutionId ? sceneProgressByExecution[activeExecutionId] : undefined;
  const simulationStatus = getSimulationStatusDisplay(environmentSimulation);
  const executions = useMemo(
    () => Object.values(sceneProgressByExecution).sort((a, b) => {
      const timeA = new Date(a.finishedAt ?? a.startedAt ?? 0).getTime();
      const timeB = new Date(b.finishedAt ?? b.startedAt ?? 0).getTime();
      return timeB - timeA;
    }),
    [sceneProgressByExecution]
  );
  const policyLines = useMemo(
    () => buildPolicyExplanations({ environment, configs, evaluation, rooms }),
    [environment, configs, evaluation, rooms]
  );
  const pendingSuggestions = useMemo(
    () => suggestions.filter((suggestion) => suggestion.status === 'pending'),
    [suggestions]
  );
  const resolvedSuggestionCount = suggestions.length - pendingSuggestions.length;

  const thresholdItems = useMemo(() => {
    const items: Array<{ label: string; value: string }> = [];
    if (configs.summerTargetTemp !== undefined) items.push({ label: '夏季目标', value: `${configs.summerTargetTemp}°C` });
    if (configs.winterTargetTemp !== undefined) items.push({ label: '冬季目标', value: `${configs.winterTargetTemp}°C` });
    if (configs.transitionTargetTemp !== undefined) items.push({ label: '春秋目标', value: `${configs.transitionTargetTemp}°C` });
    if (configs.humidityHigh !== undefined) items.push({ label: '湿度上限', value: `${configs.humidityHigh}%` });
    if (configs.illuminanceLow !== undefined) items.push({ label: '光照下限', value: `${configs.illuminanceLow}lx` });
    if (configs.unoccupiedOffMinutes !== undefined) items.push({ label: '无人节能', value: `${configs.unoccupiedOffMinutes} 分钟` });
    if (configs.manualOverrideMinutes !== undefined) items.push({ label: '手动接管', value: `${configs.manualOverrideMinutes} 分钟` });
    return items;
  }, [configs]);

  const roomSnapshots = useMemo(() => {
    if (rooms.length > 0) {
      return rooms.map((room) => ({
        roomId: room.id,
        name: room.name,
        reading: environment.find((item) => item.roomId === room.id),
      }));
    }
    return environment.map((reading) => ({
      roomId: reading.roomId,
      name: reading.roomId,
      reading,
    }));
  }, [rooms, environment]);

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
      flash(toChineseErrorMessage(err, '场景触发失败'));
    } finally {
      setPendingScene(null);
    }
  };

  const handleEvaluate = async () => {
    setEvaluating(true);
    try {
      await evaluateEnvironment();
      flash('环境策略评估已刷新');
    } catch (err) {
      flash(toChineseErrorMessage(err, '环境策略评估失败'));
    } finally {
      setEvaluating(false);
    }
  };

  const handleSuggestionAction = async (id: string, action: 'accept' | 'dismiss', title: string) => {
    setSuggestionBusyId(id);
    try {
      await actOnSuggestion(id, action, sessionId);
      flash(action === 'accept' ? `已采纳「${title}」` : `已忽略「${title}」`);
    } catch (err) {
      flash(toChineseErrorMessage(err, '处理习惯建议失败'));
    } finally {
      setSuggestionBusyId(null);
    }
  };

  const handleMineHabits = async () => {
    try {
      const result = await mineHabits(sessionId);
      flash(result.message ?? `习惯挖掘完成，共 ${result.suggestions.length} 条建议`);
    } catch (err) {
      flash(toChineseErrorMessage(err, '挖掘习惯失败'));
    }
  };

  return (
    <section className="v2-scroll-page insights-page" aria-labelledby="insights-title">
      <header className="v2-page-header">
        <div>
          <p className="v2-eyebrow">自动化与洞察</p>
          <h1 id="insights-title">场景、策略与家庭习惯</h1>
          <p className="v2-page-description">查看场景执行进度、环境策略解释与习惯建议；高级阈值和规则编排仍由管理员在管理中心配置。</p>
        </div>
        <div className="v2-header-actions">
          <span className="v2-meta-pill">已启用自动化 {automations.filter((rule) => rule.enabled).length} 条</span>
          <span className={`v2-meta-pill ${environmentSimulation?.enabled ? 'ok' : ''}`}>自主环境模拟：{simulationStatus.label}</span>
        </div>
      </header>

      {controlsFrozen && (
        <div className="v2-freeze-banner" role="status">
          <AlertTriangle size={15} aria-hidden />
          编辑模式中，退出后控制
        </div>
      )}

      <div className="v2-two-col">
        <div className="v2-stack">
          <section className="v2-card" aria-labelledby="insights-scenes-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">场景卡片</p>
                <h2 id="insights-scenes-title">家庭场景</h2>
              </div>
              <span className="v2-section-note">{quickScenes.length} 个场景</span>
            </div>
            {loadingScenes && quickScenes.length === 0 ? (
              <div className="empty-placeholder">正在加载场景…</div>
            ) : quickScenes.length === 0 ? (
              <div className="empty-placeholder">暂无场景规则，管理员可在管理中心创建。</div>
            ) : (
              <div className="v2-scene-list">
                {quickScenes.map((scene) => {
                  const isRunning = pendingScene === scene.sceneId
                    || (activeProgress?.sceneId === scene.sceneId && !sceneProgressTerminal(activeProgress.status));
                  const disabled = controlsFrozen || !canTrigger || pendingScene !== null;
                  return (
                    <article key={scene.sceneId} className="v2-scene-row">
                      <span className="v2-scene-icon"><Sparkles size={16} aria-hidden /></span>
                      <div className="v2-scene-row-copy">
                        <strong>{scene.name}</strong>
                        <p>{scene.description || '暂无说明'}</p>
                        <small>{scene.actions.length} 个动作{scene.actions[0] ? ` · ${formatSceneActionPreview(scene.actions[0], devicesById)}` : ''}</small>
                      </div>
                      <button
                        type="button"
                        className="v2-primary-btn v2-scene-run-btn"
                        disabled={disabled}
                        title={controlsFrozen ? '编辑模式中，退出后控制' : !canTrigger ? '当前账号无场景触发权限' : `执行「${scene.name}」`}
                        onClick={() => void handleActivateScene(scene)}
                      >
                        {isRunning ? <RefreshCw size={14} className="spin" aria-hidden /> : <Play size={14} aria-hidden />}
                        {isRunning ? '执行中' : '执行场景'}
                      </button>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section className="v2-card" aria-labelledby="insights-progress-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">执行进度</p>
                <h2 id="insights-progress-title">最近执行</h2>
              </div>
              {activeProgress && (
                <span className={`v2-badge ${sceneProgressTerminal(activeProgress.status) ? '' : 'warm'}`}>
                  {sceneStatusLabel(activeProgress.status)}
                </span>
              )}
            </div>

            {activeProgress ? (
              <div className="v2-progress-card" role="status" aria-live="polite">
                <div className="v2-progress-head">
                  <strong>{quickScenes.find((scene) => scene.sceneId === activeProgress.sceneId)?.name ?? activeProgress.sceneId}</strong>
                  <span>{activeProgress.progress ?? 0}%</span>
                </div>
                <div className="v2-progress-track" aria-hidden="true">
                  <span style={{ width: `${Math.max(0, Math.min(100, activeProgress.progress ?? 0))}%` }} />
                </div>
                {activeProgress.currentAction && <p>当前动作：{activeProgress.currentAction}</p>}
                {(activeProgress.reason || activeProgress.explanation) && (
                  <p>{activeProgress.reason ?? activeProgress.explanation}</p>
                )}
                {activeProgress.failures && activeProgress.failures.length > 0 && (
                  <p className="v2-error-text">失败项：{activeProgress.failures.join('；')}</p>
                )}
              </div>
            ) : (
              <div className="empty-placeholder">暂无进行中的场景执行</div>
            )}

            {executions.length > 0 && (
              <ul className="v2-execution-list" aria-label="最近场景执行记录">
                {executions.slice(0, 6).map((execution) => (
                  <li key={execution.executionId}>
                    <span className="v2-execution-icon"><Activity size={14} aria-hidden /></span>
                    <span>
                      <strong>{quickScenes.find((scene) => scene.sceneId === execution.sceneId)?.name ?? execution.sceneId}</strong>
                      <small>{sceneStatusLabel(execution.status)} · {formatExecutionTime(execution)}</small>
                    </span>
                    <b>{execution.progress ?? 0}%</b>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="v2-card" aria-labelledby="insights-habits-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">习惯建议</p>
                <h2 id="insights-habits-title">待处理建议 {pendingSuggestions.length > 0 ? `· ${pendingSuggestions.length}` : ''}</h2>
              </div>
              <button
                type="button"
                className="v2-secondary-btn"
                disabled={miningHabits || !canManageHabits}
                title={!canManageHabits ? '当前访客账号仅可查看' : '重新分析家庭习惯'}
                onClick={() => void handleMineHabits()}
              >
                <Sparkles size={14} aria-hidden />
                {miningHabits ? '挖掘中…' : '挖掘习惯'}
              </button>
            </div>

            {!canManageHabits && (
              <div className="v2-inline-note">当前访客账号仅可查看习惯建议，采纳、忽略和挖掘需家庭成员或管理员操作。</div>
            )}

            {loadingSuggestions && suggestions.length === 0 ? (
              <div className="empty-placeholder">正在加载习惯建议…</div>
            ) : pendingSuggestions.length === 0 ? (
              <div className="empty-placeholder">
                暂无待处理习惯建议{resolvedSuggestionCount > 0 ? `，已处理 ${resolvedSuggestionCount} 条` : '，可点击“挖掘习惯”重新分析'}
              </div>
            ) : (
              <div className="v2-habit-list">
                {pendingSuggestions.map((suggestion) => {
                  const busy = suggestionBusyId === suggestion.id;
                  return (
                    <article key={suggestion.id} className="v2-habit-card">
                      <div className="v2-habit-head">
                        <span className="v2-habit-icon"><Sparkles size={15} aria-hidden /></span>
                        <div>
                          <strong>{suggestion.title}</strong>
                          <span>置信度 {Math.round(suggestion.confidence * 100)}%</span>
                        </div>
                      </div>
                      <p>{suggestion.description}</p>
                      <small>理由：{suggestion.rationale}</small>
                      <div className="v2-habit-actions">
                        <button
                          type="button"
                          className="v2-primary-btn"
                          disabled={busy || !canManageHabits}
                          onClick={() => void handleSuggestionAction(suggestion.id, 'accept', suggestion.title)}
                        >
                          <Check size={14} aria-hidden />
                          采纳
                        </button>
                        <button
                          type="button"
                          className="v2-secondary-btn"
                          disabled={busy || !canManageHabits}
                          onClick={() => void handleSuggestionAction(suggestion.id, 'dismiss', suggestion.title)}
                        >
                          <X size={14} aria-hidden />
                          忽略
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <div className="v2-stack">
          <section className="v2-card" aria-labelledby="insights-policy-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">环境策略</p>
                <h2 id="insights-policy-title">策略解释</h2>
              </div>
              <button
                type="button"
                className="v2-secondary-btn"
                disabled={evaluating}
                onClick={() => void handleEvaluate()}
              >
                <RefreshCw size={14} className={evaluating ? 'spin' : undefined} aria-hidden />
                {evaluating ? '评估中…' : '重新评估'}
              </button>
            </div>

            <div className="insights-simulation-facts" aria-label="自主环境模拟状态">
              <span><small>模拟状态</small><b>{simulationStatus.label} · 每 {environmentSimulation?.intervalSeconds ?? 15} 秒</b></span>
              <span><small>最近更新</small><b>{formatWorkspaceTimestamp(environmentSimulation?.lastUpdatedAt)}</b></span>
            </div>

            {thresholdItems.length > 0 && (
              <div className="v2-threshold-grid" aria-label="当前策略阈值">
                {thresholdItems.map((item) => (
                  <span key={item.label}><small>{item.label}</small><b>{item.value}</b></span>
                ))}
              </div>
            )}

            <ul className="v2-policy-list">
              {policyLines.map((line, index) => (
                <li key={`${line}-${index}`}>
                  <Zap size={14} aria-hidden />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="v2-card" aria-labelledby="insights-room-env-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">环境快照</p>
                <h2 id="insights-room-env-title">房间环境</h2>
              </div>
              <span className="v2-section-note">{roomSnapshots.length} 个房间</span>
            </div>
            {roomSnapshots.length === 0 ? (
              <div className="empty-placeholder">暂无房间环境数据</div>
            ) : (
              <div className="v2-room-snapshot-list">
                {roomSnapshots.map(({ roomId, name, reading }) => (
                  <article key={roomId} className="v2-room-snapshot">
                    <div className="v2-room-snapshot-head">
                      <strong>{name}</strong>
                      <span className={`v2-badge ${reading ? reading.sensorOnline ? 'ok' : 'danger' : ''}`}>
                        {reading ? reading.sensorOnline ? '在线' : '离线' : '暂无读数'}
                      </span>
                    </div>
                    <div className="v2-room-snapshot-metrics">
                      <span><Thermometer size={14} aria-hidden /><small>温度</small><b>{formatRoomMetric(reading?.temperature, '°C')}</b></span>
                      <span><Droplets size={14} aria-hidden /><small>湿度</small><b>{formatRoomMetric(reading?.humidity, '%')}</b></span>
                      <span><Lightbulb size={14} aria-hidden /><small>光照</small><b>{reading ? formatRoomMetric(reading.illuminance, 'lx', 0) : '--'}</b></span>
                      <span><Clock size={14} aria-hidden /><small>有人</small><b>{reading ? reading.occupancy ? '有人' : '无人' : '--'}</b></span>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="v2-card" aria-labelledby="insights-automations-title">
            <div className="v2-card-head">
              <div>
                <p className="v2-eyebrow">自动化规则</p>
                <h2 id="insights-automations-title">运行中的规则</h2>
              </div>
              <span className="v2-section-note">只读概览</span>
            </div>
            {automations.length === 0 ? (
              <div className="empty-placeholder">暂无自动化规则</div>
            ) : (
              <div className="v2-automation-list">
                {automations.map((rule) => (
                  <article key={rule.id} className="v2-automation-row">
                    <span className={`v2-automation-dot ${rule.enabled ? 'on' : ''}`} aria-hidden="true" />
                    <span>
                      <strong>{rule.name}</strong>
                      <small>{rule.description || '暂无说明'} · {rule.trigger ?? 'manual'}</small>
                    </span>
                    <span className={`v2-badge ${rule.enabled ? 'ok' : ''}`}>{rule.enabled ? '已启用' : '已停用'}</span>
                  </article>
                ))}
              </div>
            )}
            {!canManageHabits && (
              <div className="v2-inline-note"><WifiOff size={13} aria-hidden /> 仅家庭成员或管理员可修改自动化规则。</div>
            )}
          </section>
        </div>
      </div>

      {toast && <div className="gentle-toast" role="status">{toast}</div>}
    </section>
  );
};
