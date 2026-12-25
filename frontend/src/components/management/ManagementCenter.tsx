import {
  Alert,
  Button,
  Card,
  Checkbox,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Plus, RefreshCw, Save, Sparkles, Trash2 } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { useAuthStore, canManageSystem, canTriggerScene } from '../../stores/useAuthStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useDeviceTypeStore } from '../../stores/useDeviceTypeStore';
import {
  sceneProgressTerminal,
  useHomeManagementStore,
} from '../../stores/useHomeManagementStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useThemeStore } from '../../stores/useThemeStore';
import {
  defaultDimensionsForCategory,
  normalizeCapabilityList,
  type CapabilitySpec,
  type DeviceTypeDTO,
  type EnvironmentReading,
  type EnvironmentReadingInput,
  type EnvironmentSimulationInput,
  type HabitSuggestionCard,
  type SceneAction,
  type SceneDTO,
  type StrategyConfig,
} from '../../types/schema';
import { toChineseErrorMessage } from '../../utils/error';
import {
  SCENE_TEMPLATES,
  buildSceneActionsFromCurrentState,
  buildSceneTemplateActions,
  defaultCapabilityValue,
  formatSceneActionPreview,
  formatSceneExecutionStatusLabel,
  formatWorkspaceTimestamp,
  getSimulationStatusDisplay,
  type SceneActionRow,
  type SceneTemplateDefinition,
} from '../workspace/sceneUtils';

const ROOM_FALLBACK: Record<string, string> = {
  'room-living': '客厅',
  'room-bedroom': '主卧',
  'room-study': '书房',
};

const HUMIDIFIER_TEMPLATE: DeviceTypeDTO = {
  code: 'humidifier',
  name: '智能加湿器',
  category: 'humidifier',
  icon: 'humidifier',
  modelKey: 'humidifier',
  defaultDimensions: [0.36, 0.42, 0.36],
  capabilities: [
    { key: 'power', label: '电源开关', type: 'boolean', writable: true },
    { key: 'targetHumidity', label: '目标湿度', type: 'range', min: 30, max: 80, step: 5, unit: '%', writable: true },
    {
      key: 'mode',
      label: '加湿模式',
      type: 'enum',
      writable: true,
      options: [
        { value: 'auto', label: '自动' },
        { value: 'continuous', label: '连续' },
        { value: 'sleep', label: '睡眠' },
      ],
    },
    { key: 'hysteresis', label: '回差', type: 'range', min: 1, max: 10, step: 1, unit: '%', writable: true },
    {
      key: 'waterLevel',
      label: '水位',
      type: 'readonly',
      writable: false,
      unit: '%',
    },
  ],
  defaultState: { power: false, targetHumidity: 50, mode: 'auto', hysteresis: 3, waterLevel: 80 },
  description: '支持按目标湿度自动启停的加湿设备',
};

function roomLabel(roomId: string, rooms: Array<{ id: string; name: string }>): string {
  return rooms.find((room) => room.id === roomId)?.name ?? ROOM_FALLBACK[roomId] ?? roomId;
}

export type ActionRowDraft = SceneActionRow;

interface SceneEditorSeed {
  sceneId?: string;
  name: string;
  description?: string;
  rows: ActionRowDraft[];
}

function toActionRows(actions: SceneAction[]): ActionRowDraft[] {
  return actions.flatMap((action) => {
    if (action.capabilityKey) {
      return [{
        deviceId: action.deviceId,
        capabilityKey: action.capabilityKey,
        value: action.value ?? true,
        delayMs: action.delayMs ?? 0,
        selected: true,
      }];
    }
    const entries = Object.entries(action.patch ?? {});
    if (entries.length === 0) return [];
    return entries.map(([key, value]) => ({
      deviceId: action.deviceId,
      capabilityKey: key,
      value,
      delayMs: action.delayMs ?? 0,
      selected: true,
    }));
  });
}

function toSceneActions(rows: ActionRowDraft[]): SceneAction[] {
  return rows
    .filter((row) => row.selected !== false && row.deviceId && row.capabilityKey)
    .map((row) => ({
      deviceId: row.deviceId,
      capabilityKey: row.capabilityKey,
      value: row.value,
      patch: { [row.capabilityKey]: row.value },
      delayMs: Math.max(0, Math.round(row.delayMs || 0)),
    }));
}

function toEnvironmentDraft(reading: EnvironmentReading): EnvironmentReadingInput {
  return {
    temperature: Number(reading.temperature.toFixed(1)),
    humidity: Number(reading.humidity.toFixed(1)),
    illuminance: Math.round(reading.illuminance),
    occupancy: reading.occupancy,
    sensorOnline: reading.sensorOnline,
  };
}

function sameEnvironmentDraft(a: EnvironmentReadingInput | undefined, b: EnvironmentReadingInput): boolean {
  return Boolean(
    a &&
    a.temperature === b.temperature &&
    a.humidity === b.humidity &&
    a.illuminance === b.illuminance &&
    a.occupancy === b.occupancy &&
    a.sensorOnline === b.sensorOnline
  );
}

const ActionRowsEditor: React.FC<{
  rows: ActionRowDraft[];
  onChange: (rows: ActionRowDraft[]) => void;
  disabled?: boolean;
}> = ({ rows, onChange, disabled = false }) => {
  const devicesById = useDeviceStore((state) => state.devicesById);
  const deviceIds = useDeviceStore((state) => state.deviceIds);
  const orderedIds = Array.from(new Set([...deviceIds, ...Object.keys(devicesById)]));
  const devices = orderedIds.map((id) => devicesById[id]).filter(Boolean);

  const updateRow = (index: number, patch: Partial<ActionRowDraft>) => {
    onChange(rows.map((row, idx) => (idx === index ? { ...row, ...patch } : row)));
  };

  const addRow = () => {
    const firstDevice = devices[0];
    const firstCap = firstDevice?.capabilities.find((cap) => cap.writable);
    onChange([
      ...rows,
      {
        deviceId: firstDevice?.deviceId ?? '',
        capabilityKey: firstCap?.key ?? '',
        value: firstCap ? defaultCapabilityValue(firstCap) : true,
        delayMs: rows.length * 100,
        selected: true,
      },
    ]);
  };

  return (
    <div className="management-action-list">
      {rows.map((row, index) => {
        const device = devicesById[row.deviceId];
        const capabilities = device?.capabilities.filter((cap) => cap.writable) ?? [];
        const capability = capabilities.find((cap) => cap.key === row.capabilityKey);
        return (
          <div className={`management-action-row ${row.selected === false ? 'is-skipped' : ''}`} key={`${row.deviceId}-${row.capabilityKey}-${index}`}>
            <Checkbox
              checked={row.selected !== false}
              disabled={disabled}
              aria-label="选择该动作"
              onChange={(event) => updateRow(index, { selected: event.target.checked })}
            />
            <Select
              value={row.deviceId || undefined}
              disabled={disabled}
              placeholder="设备"
              style={{ width: 150 }}
              options={devices.map((item) => ({ value: item.deviceId, label: item.name }))}
              onChange={(deviceId) => {
                const nextDevice = devicesById[deviceId];
                const nextCap = nextDevice?.capabilities.find((cap) => cap.writable);
                updateRow(index, {
                  deviceId,
                  capabilityKey: nextCap?.key ?? '',
                  value: nextCap ? defaultCapabilityValue(nextCap) : true,
                });
              }}
            />
            <Select
              value={row.capabilityKey || undefined}
              disabled={disabled}
              placeholder="能力"
              style={{ width: 132 }}
              options={capabilities.map((cap) => ({ value: cap.key, label: cap.label }))}
              onChange={(capabilityKey) => {
                const nextCap = capabilities.find((cap) => cap.key === capabilityKey);
                updateRow(index, {
                  capabilityKey,
                  value: nextCap ? defaultCapabilityValue(nextCap) : row.value,
                });
              }}
            />
            {capability?.type === 'boolean' ? (
              <Select
                value={Boolean(row.value)}
                disabled={disabled}
                style={{ width: 86 }}
                options={
                  capability.key === 'locked'
                    ? [{ value: true, label: '上锁' }, { value: false, label: '解锁' }]
                    : [{ value: true, label: '开启' }, { value: false, label: '关闭' }]
                }
                onChange={(value) => updateRow(index, { value })}
              />
            ) : capability?.type === 'enum' ? (
              <Select
                value={String(row.value)}
                disabled={disabled}
                style={{ width: 110 }}
                options={capability.options}
                onChange={(value) => updateRow(index, { value })}
              />
            ) : capability?.type === 'range' ? (
              <InputNumber
                value={Number(row.value)}
                min={capability.min}
                max={capability.max}
                step={capability.step}
                disabled={disabled}
                style={{ width: 100 }}
                onChange={(value) => updateRow(index, { value: Number(value ?? capability.min) })}
              />
            ) : (
              <Input
                value={String(row.value ?? '')}
                disabled={disabled}
                style={{ width: 110 }}
                onChange={(event) => updateRow(index, { value: event.target.value })}
              />
            )}
            <InputNumber
              value={row.delayMs}
              min={0}
              max={600_000}
              step={100}
              disabled={disabled}
              addonAfter="ms"
              style={{ width: 118 }}
              onChange={(value) => updateRow(index, { delayMs: Number(value ?? 0) })}
            />
            <Button
              type="text"
              danger
              disabled={disabled}
              icon={<Trash2 size={14} />}
              onClick={() => onChange(rows.filter((_, idx) => idx !== index))}
            />
          </div>
        );
      })}
      <Button type="dashed" icon={<Plus size={14} />} disabled={disabled} onClick={addRow}>
        添加动作
      </Button>
    </div>
  );
};

const EnvironmentTab: React.FC<{ admin: boolean }> = ({ admin }) => {
  const rooms = useFloorplanStore((state) => state.rooms);
  const environment = useHomeManagementStore((state) => state.environment);
  const evaluation = useHomeManagementStore((state) => state.evaluation);
  const simulation = useHomeManagementStore((state) => state.environmentSimulation);
  const loading = useHomeManagementStore((state) => state.loadingEnvironment);
  const loadingSimulation = useHomeManagementStore((state) => state.loadingEnvironmentSimulation);
  const savingSimulation = useHomeManagementStore((state) => state.savingEnvironmentSimulation);
  const saveEnvironment = useHomeManagementStore((state) => state.saveEnvironment);
  const evaluateEnvironment = useHomeManagementStore((state) => state.evaluateEnvironment);
  const loadEnvironmentSimulation = useHomeManagementStore((state) => state.loadEnvironmentSimulation);
  const saveEnvironmentSimulation = useHomeManagementStore((state) => state.saveEnvironmentSimulation);
  const [drafts, setDrafts] = useState<Record<string, EnvironmentReadingInput>>({});
  const [dirtyRooms, setDirtyRooms] = useState<Record<string, boolean>>({});
  const dirtyRoomsRef = useRef<Record<string, boolean>>({});
  const [simulationDraft, setSimulationDraft] = useState<EnvironmentSimulationInput>({ enabled: false, intervalSeconds: 30 });
  const [simulationDirty, setSimulationDirty] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [landingSeason, setLandingSeason] = useState('summer');

  useEffect(() => {
    setDrafts((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const reading of environment) {
        const incoming = toEnvironmentDraft(reading);
        if (!dirtyRoomsRef.current[reading.roomId] && !sameEnvironmentDraft(previous[reading.roomId], incoming)) {
          next[reading.roomId] = incoming;
          changed = true;
        }
      }
      const liveRoomIds = new Set(environment.map((reading) => reading.roomId));
      for (const roomId of Object.keys(previous ?? {})) {
        if (!liveRoomIds.has(roomId) && !dirtyRoomsRef.current[roomId]) {
          delete next[roomId];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [environment]);

  useEffect(() => {
    if (!simulation || simulationDirty) return;
    setSimulationDraft({ enabled: simulation.enabled, intervalSeconds: simulation.intervalSeconds });
  }, [simulation, simulationDirty]);

  const markRoomDirty = (roomId: string, dirty: boolean) => {
    const next = { ...dirtyRoomsRef.current, [roomId]: dirty };
    if (!dirty) delete next[roomId];
    dirtyRoomsRef.current = next;
    setDirtyRooms(next);
  };

  const updateDraft = (roomId: string, patch: Partial<EnvironmentReadingInput>) => {
    markRoomDirty(roomId, true);
    setDrafts((previous) => ({
      ...previous,
      [roomId]: {
        ...(previous[roomId] ?? {
          temperature: 24,
          humidity: 50,
          illuminance: 300,
          occupancy: false,
          sensorOnline: true,
        }),
        ...patch,
      },
    }));
  };

  const refreshDraft = (roomId: string) => {
    const reading = environment.find((item) => item.roomId === roomId);
    if (!reading) return;
    setDrafts((previous) => ({ ...previous, [roomId]: toEnvironmentDraft(reading) }));
    markRoomDirty(roomId, false);
  };

  const handleSave = async (roomId: string) => {
    const draft = drafts[roomId];
    if (!draft) return;
    try {
      const saved = await saveEnvironment(roomId, draft);
      setDrafts((previous) => ({ ...previous, [roomId]: toEnvironmentDraft(saved) }));
      markRoomDirty(roomId, false);
      setFeedback(`已保存 ${roomLabel(roomId, rooms)} 环境读数并广播 env_updated`);
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '保存环境失败'));
    }
  };

  const handleEvaluate = async () => {
    try {
      const living = environment.find((item) => item.roomId === 'room-living') ?? environment[0];
      const result = await evaluateEnvironment({
        season: landingSeason,
        indoorTemp: living?.temperature,
        outdoorTemp: landingSeason === 'winter' ? 3 : landingSeason === 'summer' ? 32 : 22,
        humidity: living?.humidity ?? 55,
      });
      setFeedback(result.summary ?? '策略评估完成');
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '策略评估失败'));
    }
  };

  const handleSaveSimulation = async () => {
    const intervalSeconds = Math.round(Number(simulationDraft.intervalSeconds));
    if (!Number.isFinite(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 300) {
      setFeedback('自主环境模拟间隔必须在 5 到 300 秒之间');
      return;
    }
    try {
      const saved = await saveEnvironmentSimulation({
        enabled: simulationDraft.enabled,
        intervalSeconds,
      });
      setSimulationDraft({ enabled: saved.enabled, intervalSeconds: saved.intervalSeconds });
      setSimulationDirty(false);
      setFeedback(
        saved.enabled
          ? `自主环境模拟已开启，每 ${saved.intervalSeconds} 秒更新一次环境并评估策略`
          : '自主环境模拟已停止，环境读数保持当前值'
      );
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '保存自主环境模拟设置失败'));
    }
  };

  const simulationStatus = getSimulationStatusDisplay(simulation);

  return (
    <div className="management-tab">
      {feedback && <Alert type="info" showIcon message={feedback} closable onClose={() => setFeedback(null)} />}
      {!admin && <Alert type="warning" showIcon message="当前角色只读，环境模拟与保存仅管理员可操作" />}

      <Card
        size="small"
        className="management-simulation-card"
        title="自主环境模拟"
        extra={
          <Space size={6}>
            <Tag color={simulationStatus.color}>{simulationStatus.label}</Tag>
            <Button
              size="small"
              type="text"
              icon={<RefreshCw size={12} />}
              loading={loadingSimulation}
              onClick={() => void loadEnvironmentSimulation()}
            >
              刷新状态
            </Button>
          </Space>
        }
      >
        <div className="management-simulation-grid">
          <label className="management-inline-switch">
            <span>开启自主环境模拟</span>
            <Switch
              disabled={!admin}
              checked={simulationDraft.enabled}
              onChange={(enabled) => {
                setSimulationDraft((previous) => ({ ...previous, enabled }));
                setSimulationDirty(true);
              }}
            />
          </label>
          <label>
            更新间隔（5–300 秒）
            <InputNumber
              disabled={!admin}
              value={simulationDraft.intervalSeconds}
              min={5}
              max={300}
              step={5}
              onChange={(value) => {
                setSimulationDraft((previous) => ({ ...previous, intervalSeconds: Number(value ?? 30) }));
                setSimulationDirty(true);
              }}
            />
          </label>
          <Button
            type="primary"
            icon={<Save size={14} />}
            disabled={!admin}
            loading={savingSimulation}
            onClick={() => void handleSaveSimulation()}
          >
            保存模拟设置
          </Button>
        </div>
        <div className="management-simulation-meta">
          <span>运行状态：<strong>{simulationStatus.label}</strong></span>
          <span>最近更新时间：{formatWorkspaceTimestamp(simulation?.lastUpdatedAt)}</span>
          {simulationDirty && <Tag color="gold">有未保存修改</Tag>}
        </div>
        <p className="management-summary">{simulationStatus.description}</p>
      </Card>

      <div className="management-toolbar">
        <Space wrap>
          <span>回家温控评估季节</span>
          <Select
            value={landingSeason}
            style={{ width: 110 }}
            options={[
              { value: 'summer', label: '夏季' },
              { value: 'winter', label: '冬季' },
              { value: 'transition', label: '春秋' },
            ]}
            onChange={setLandingSeason}
          />
        </Space>
        <Button type="primary" icon={<Play size={14} />} loading={loading} onClick={() => void handleEvaluate()}>
          触发策略评估
        </Button>
      </div>

      <div className="management-environment-grid">
        {rooms.map((room) => {
          const reading = environment.find((item) => item.roomId === room.id);
          const draft = drafts[room.id] ?? (reading ? toEnvironmentDraft(reading) : null);
          if (!draft) return null;
          const isDirty = Boolean(dirtyRooms[room.id]);
          return (
            <Card
              key={room.id}
              size="small"
              title={room.name}
              className={`management-env-card ${isDirty ? 'has-unsaved' : ''}`}
              extra={
                <Space size={4}>
                  {isDirty && <Tag color="gold">未保存</Tag>}
                  <Button
                    size="small"
                    type="text"
                    icon={<RefreshCw size={12} />}
                    disabled={!reading}
                    onClick={() => refreshDraft(room.id)}
                  >
                    刷新草稿
                  </Button>
                </Space>
              }
            >
              <div className="management-field-grid">
                <label>温度 (°C)<InputNumber disabled={!admin} value={draft.temperature} min={-20} max={55} step={0.5} onChange={(v) => updateDraft(room.id, { temperature: Number(v ?? 24) })} /></label>
                <label>湿度 (%)<InputNumber disabled={!admin} value={draft.humidity} min={0} max={100} onChange={(v) => updateDraft(room.id, { humidity: Number(v ?? 50) })} /></label>
                <label>光照 (lx)<InputNumber disabled={!admin} value={draft.illuminance} min={0} max={5000} step={10} onChange={(v) => updateDraft(room.id, { illuminance: Number(v ?? 0) })} /></label>
                <label className="management-inline-switch">有人<Switch disabled={!admin} checked={draft.occupancy} onChange={(occupancy) => updateDraft(room.id, { occupancy })} /></label>
                <label className="management-inline-switch">传感器在线<Switch disabled={!admin} checked={draft.sensorOnline} onChange={(sensorOnline) => updateDraft(room.id, { sensorOnline })} /></label>
              </div>
              <div className="management-reading-meta">最新读数：{formatWorkspaceTimestamp(reading?.updatedAt)}</div>
              <Button type="primary" size="small" icon={<Save size={13} />} disabled={!admin} onClick={() => void handleSave(room.id)}>
                保存并广播
              </Button>
            </Card>
          );
        })}
      </div>

      {evaluation && (
        <Card size="small" title="策略解释与触发评估" className="management-evaluation-card">
          <p className="management-summary">{evaluation.summary}</p>
          {evaluation.triggered.length > 0 ? (
            <div className="management-evaluation-list">
              {evaluation.triggered.map((item, idx) => (
                <div key={`${item.id ?? 'rule'}-${idx}`} className="management-evaluation-item">
                  <Tag color={item.status === 'alert' ? 'red' : item.status === 'triggered' ? 'blue' : 'default'}>
                    {item.action ?? item.name ?? '策略'}
                  </Tag>
                  <span>{item.reason}</span>
                </div>
              ))}
            </div>
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未触发策略" />
          )}
        </Card>
      )}
    </div>
  );
};

const ConfigsTab: React.FC<{ admin: boolean }> = ({ admin }) => {
  const configs = useHomeManagementStore((state) => state.configs);
  const saveConfigs = useHomeManagementStore((state) => state.saveConfigs);
  const [draft, setDraft] = useState<StrategyConfig>(configs);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => setDraft(configs), [configs]);

  const fields: Array<{ key: keyof StrategyConfig; label: string; unit?: string; min?: number; max?: number; step?: number }> = [
    { key: 'summerTargetTemp', label: '夏季目标温度', unit: '°C', min: 20, max: 30, step: 0.5 },
    { key: 'winterTargetTemp', label: '冬季目标温度', unit: '°C', min: 16, max: 24, step: 0.5 },
    { key: 'transitionTargetTemp', label: '春秋目标温度', unit: '°C', min: 18, max: 28, step: 0.5 },
    { key: 'hysteresis', label: '温度滞回', unit: '°C', min: 0.5, max: 3, step: 0.5 },
    { key: 'minCompressorOnMinutes', label: '压缩机最小开机', unit: '分钟', min: 0, max: 60, step: 1 },
    { key: 'minCompressorOffMinutes', label: '压缩机最小停机', unit: '分钟', min: 0, max: 60, step: 1 },
    { key: 'humidityHigh', label: '高湿阈值', unit: '%', min: 40, max: 95, step: 1 },
    { key: 'illuminanceLow', label: '低照度阈值', unit: 'lx', min: 0, max: 1000, step: 10 },
    { key: 'unoccupiedOffMinutes', label: '无人关灯延迟', unit: '分钟', min: 1, max: 120, step: 1 },
    { key: 'manualOverrideMinutes', label: '手动接管时长', unit: '分钟', min: 1, max: 240, step: 1 },
  ];

  const commit = async () => {
    try {
      await saveConfigs(draft);
      setFeedback('策略阈值已保存并通过 PUT /api/configs 热生效');
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '保存策略阈值失败'));
    }
  };

  return (
    <div className="management-tab">
      {feedback && <Alert type="info" showIcon message={feedback} closable onClose={() => setFeedback(null)} />}
      {!admin && <Alert type="warning" showIcon message="当前角色只读，策略阈值仅管理员可修改" />}
      <div className="management-config-grid">
        {fields.map((field) => (
          <label key={field.key} className="management-config-field">
            <span>{field.label}{field.unit ? ` (${field.unit})` : ''}</span>
            <InputNumber
              disabled={!admin}
              value={typeof draft[field.key] === 'number' ? (draft[field.key] as number) : undefined}
              min={field.min}
              max={field.max}
              step={field.step}
              onChange={(value) => setDraft((prev) => ({ ...prev, [field.key]: Number(value ?? 0) }))}
            />
          </label>
        ))}
        <label className="management-config-field management-inline-switch">
          <span>离家模式抑制低照度补光</span>
          <Switch
            disabled={!admin}
            checked={draft.awaySuppressLighting !== false}
            onChange={(awaySuppressLighting) => setDraft((prev) => ({ ...prev, awaySuppressLighting }))}
          />
        </label>
      </div>
      <Button type="primary" icon={<Save size={14} />} disabled={!admin} onClick={() => void commit()}>
        保存并热生效
      </Button>
    </div>
  );
};

const SceneEditorModal: React.FC<{
  open: boolean;
  initialScene: SceneDTO | null;
  initialSeed?: SceneEditorSeed | null;
  onCancel: () => void;
  onSaved: (message: string) => void;
}> = ({ open, initialScene, initialSeed = null, onCancel, onSaved }) => {
  const createScene = useHomeManagementStore((state) => state.createScene);
  const updateScene = useHomeManagementStore((state) => state.updateScene);
  const devicesById = useDeviceStore((state) => state.devicesById);
  const [sceneId, setSceneId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rows, setRows] = useState<ActionRowDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (initialScene) {
      setSceneId(initialScene.sceneId);
      setName(initialScene.name);
      setDescription(initialScene.description ?? '');
      setRows(toActionRows(initialScene.actions));
    } else if (initialSeed) {
      setSceneId(initialSeed.sceneId ?? `scene-${Date.now().toString(36)}`);
      setName(initialSeed.name);
      setDescription(initialSeed.description ?? '');
      setRows(initialSeed.rows.map((row) => ({ ...row, selected: row.selected !== false })));
    } else {
      setSceneId(`scene-${Date.now().toString(36)}`);
      setName('');
      setDescription('');
      setRows([]);
    }
  }, [open, initialScene, initialSeed]);

  const selectedRows = rows.filter((row) => row.selected !== false);

  const save = async () => {
    if (!name.trim()) {
      setError('请输入场景名称');
      return;
    }
    if (selectedRows.length === 0) {
      setError('请至少勾选一个场景动作');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = {
        sceneId: sceneId.trim() || undefined,
        name: name.trim(),
        description: description.trim() || undefined,
        actions: toSceneActions(selectedRows),
      };
      if (initialScene) {
        await updateScene(initialScene.sceneId, payload);
        onSaved(`已更新场景「${payload.name}」`);
      } else {
        await createScene(payload);
        onSaved(`已创建场景「${payload.name}」`);
      }
    } catch (err) {
      setError(toChineseErrorMessage(err, '保存场景失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title={initialScene ? '编辑场景规则' : '新建场景规则'} onCancel={onCancel} onOk={() => void save()} confirmLoading={saving} okText="保存场景" cancelText="取消" cancelButtonProps={{ autoInsertSpace: false }} width={780} destroyOnHidden>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}
      <div className="management-modal-form">
        <label>场景 ID<Input value={sceneId} disabled={Boolean(initialScene)} onChange={(event) => setSceneId(event.target.value)} /></label>
        <label>名称<Input value={name} onChange={(event) => setName(event.target.value)} placeholder="如：观影模式" /></label>
        <label>说明<Input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="展示给家庭成员的场景说明" /></label>
        <div className="management-section-label">动作序列（支持勾选、删除与 delayMs 延时）</div>
        <ActionRowsEditor rows={rows} onChange={setRows} />
        <div className="management-action-preview" aria-label="保存前动作预览">
          <div className="management-preview-head">
            <span className="management-section-label">保存前动作预览</span>
            <Tag color={selectedRows.length > 0 ? 'blue' : 'default'}>已选 {selectedRows.length}/{rows.length}</Tag>
          </div>
          {selectedRows.length > 0 ? (
            <ul>
              {selectedRows.map((row, index) => (
                <li key={`${row.deviceId}-${row.capabilityKey}-${index}`}>
                  {formatSceneActionPreview(row, devicesById)}
                </li>
              ))}
            </ul>
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请至少勾选一个可执行动作" />
          )}
        </div>
      </div>
    </Modal>
  );
};

const ScenesTab: React.FC<{ admin: boolean; canTrigger: boolean }> = ({ admin, canTrigger }) => {
  const scenes = useHomeManagementStore((state) => state.scenes);
  const triggerScene = useHomeManagementStore((state) => state.triggerScene);
  const deleteScene = useHomeManagementStore((state) => state.deleteScene);
  const refreshSceneExecution = useHomeManagementStore((state) => state.refreshSceneExecution);
  const activeExecutionId = useHomeManagementStore((state) => state.activeExecutionId);
  const activeProgress = useHomeManagementStore((state) =>
    state.activeExecutionId ? state.sceneProgressByExecution[state.activeExecutionId] : undefined
  );
  const rooms = useFloorplanStore((state) => state.rooms);
  const devicesById = useDeviceStore((state) => state.devicesById);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingScene, setEditingScene] = useState<SceneDTO | null>(null);
  const [editorSeed, setEditorSeed] = useState<SceneEditorSeed | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingScene(null);
    setEditorSeed(null);
  };

  const openBlankEditor = () => {
    setEditingScene(null);
    setEditorSeed(null);
    setEditorOpen(true);
  };

  const openSceneEditor = (scene: SceneDTO) => {
    setEditingScene(scene);
    setEditorSeed(null);
    setEditorOpen(true);
  };

  const openCurrentState = () => {
    const rows = buildSceneActionsFromCurrentState(devicesById);
    if (rows.length === 0) {
      setFeedback('当前没有可写的设备能力，请先加载或配置设备');
      return;
    }
    setEditingScene(null);
    setEditorSeed({
      sceneId: `scene-current-${Date.now().toString(36)}`,
      name: '当前状态快照',
      description: '根据当前设备状态与可写能力生成，可按需勾选或删减动作',
      rows,
    });
    setEditorOpen(true);
  };

  const openTemplate = (template: SceneTemplateDefinition) => {
    const rows = buildSceneTemplateActions(template.id, devicesById);
    if (rows.length === 0) {
      setFeedback(`当前设备能力不足以生成「${template.name}」模板`);
      return;
    }
    setEditingScene(null);
    setEditorSeed({
      sceneId: `scene-${template.id}-${Date.now().toString(36)}`,
      name: template.name,
      description: template.description,
      rows,
    });
    setEditorOpen(true);
  };

  const handleTrigger = async (scene: SceneDTO) => {
    try {
      const result = await triggerScene(scene.sceneId);
      setFeedback(result.reason ?? `已触发场景「${scene.name}」`);
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '场景触发失败'));
    }
  };

  return (
    <div className="management-tab">
      {feedback && <Alert type="info" showIcon message={feedback} closable onClose={() => setFeedback(null)} />}
      <div className="management-toolbar">
        <span className="management-section-label">场景规则（{scenes.length}）</span>
        {admin && (
          <Button type="primary" icon={<Plus size={14} />} onClick={openBlankEditor}>
            新建场景
          </Button>
        )}
      </div>

      {admin && (
        <div className="management-template-bar">
          <span className="management-template-label">模板快捷入口</span>
          <Space wrap size={[6, 6]}>
            <Button icon={<Sparkles size={14} />} onClick={openCurrentState}>
              从当前状态生成
            </Button>
            {SCENE_TEMPLATES.map((template) => (
              <Button key={template.id} autoInsertSpace={false} onClick={() => openTemplate(template)} title={template.description}>
                {template.name}
              </Button>
            ))}
          </Space>
        </div>
      )}

      <div className="management-card-list">
        {scenes.map((scene) => (
          <Card key={scene.sceneId} size="small" title={`${scene.name} · ${scene.sceneId}`} extra={
            <Space>
              <Button size="small" autoInsertSpace={false} icon={<Play size={12} />} disabled={!canTrigger} loading={activeProgress?.sceneId === scene.sceneId && !sceneProgressTerminal(activeProgress.status)} onClick={() => void handleTrigger(scene)}>触发</Button>
              {admin && <Button size="small" autoInsertSpace={false} onClick={() => openSceneEditor(scene)}>编辑</Button>}
              {admin && (
                <Popconfirm title="删除该场景？" onConfirm={() => void deleteScene(scene.sceneId).then(() => setFeedback(`已删除场景「${scene.name}」`)).catch((err) => setFeedback(toChineseErrorMessage(err, '删除场景失败')))}>
                  <Button size="small" danger icon={<Trash2 size={12} />} />
                </Popconfirm>
              )}
            </Space>
          }>
            <p className="management-summary">{scene.description || '暂无说明'}</p>
            <div className="management-action-tags">
              <Tag>{scene.actions.length} 个动作</Tag>
              {scene.actions.map((action, idx) => (
                <Tag key={`${scene.sceneId}-${idx}`} color="blue">
                  {formatSceneActionPreview(action, devicesById)}
                </Tag>
              ))}
            </div>
          </Card>
        ))}
        {scenes.length === 0 && <Empty description="暂无场景规则" />}
      </div>

      {activeProgress && (
        <Card size="small" title={`场景执行进度 · ${activeProgress.sceneId}`} extra={
          <Button size="small" icon={<RefreshCw size={12} />} onClick={() => void refreshSceneExecution(activeExecutionId!)}>刷新进度</Button>
        }>
          <Progress percent={activeProgress.progress ?? 0} status={activeProgress.status === 'FAILED' ? 'exception' : sceneProgressTerminal(activeProgress.status) ? 'success' : 'active'} />
          <div className="management-progress-meta">
            <Tag color={activeProgress.status === 'FAILED' ? 'red' : sceneProgressTerminal(activeProgress.status) ? 'green' : 'processing'}>{formatSceneExecutionStatusLabel(activeProgress.status)}</Tag>
            <span>{activeProgress.currentAction ?? '等待动作队列'}</span>
            {activeProgress.totalActions !== undefined && <span>{activeProgress.currentActionIndex ?? 0}/{activeProgress.totalActions}</span>}
          </div>
          {(activeProgress.reason || activeProgress.explanation) && <Alert type="info" showIcon message={activeProgress.reason ?? activeProgress.explanation} />}
          {activeProgress.failures && activeProgress.failures.length > 0 && <Alert type="error" showIcon message={activeProgress.failures.join('；')} />}
          <div className="management-mini-room-note">所属房间：{rooms.length > 0 ? `共 ${rooms.length} 个房间` : '等待户型加载'} · {roomLabel('room-living', rooms)}</div>
        </Card>
      )}

      <SceneEditorModal
        open={editorOpen}
        initialScene={editingScene}
        initialSeed={editorSeed}
        onCancel={closeEditor}
        onSaved={(message) => { closeEditor(); setFeedback(message); }}
      />
    </div>
  );
};

const TypesTab: React.FC<{ admin: boolean }> = ({ admin }) => {
  const types = useDeviceTypeStore((state) => state.types);
  const createType = useDeviceTypeStore((state) => state.createType);
  const updateType = useDeviceTypeStore((state) => state.updateType);
  const deleteType = useDeviceTypeStore((state) => state.deleteType);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('other');
  const [dimensions, setDimensions] = useState<[number, number, number]>([1, 0.6, 0.8]);
  const [capabilitiesText, setCapabilitiesText] = useState('[]');
  const [modalError, setModalError] = useState<string | null>(null);

  const openEditor = (type?: DeviceTypeDTO) => {
    setModalError(null);
    setEditingCode(type?.code ?? null);
    setCode(type?.code ?? '');
    setName(type?.name ?? '');
    setCategory(type?.category ?? 'other');
    setDimensions(type ? [...type.defaultDimensions] as [number, number, number] : defaultDimensionsForCategory('other'));
    setCapabilitiesText(JSON.stringify(type?.capabilities ?? [
      { key: 'power', label: '电源开关', type: 'boolean', writable: true },
    ], null, 2));
    setModalOpen(true);
  };

  const saveType = async () => {
    if (!code.trim() || !name.trim()) {
      setModalError('类型编码与名称不能为空');
      return;
    }
    let capabilities: CapabilitySpec[];
    try {
      const parsed = JSON.parse(capabilitiesText);
      capabilities = normalizeCapabilityList(parsed);
      if (capabilities.length === 0) throw new Error('至少需要一个能力');
    } catch (err) {
      setModalError(`能力 JSON 无效：${err instanceof Error ? err.message : '格式错误'}`);
      return;
    }
    const dto: DeviceTypeDTO = {
      code: code.trim(),
      name: name.trim(),
      category: category.trim() || 'other',
      defaultDimensions: dimensions,
      capabilities,
    };
    try {
      if (editingCode) {
        await updateType(editingCode, dto);
        setFeedback(`已更新设备类型「${dto.name}」`);
      } else {
        await createType(dto);
        setFeedback(`已注册设备类型「${dto.name}」，家具库与添加表单可立即使用`);
      }
      setModalOpen(false);
    } catch (err) {
      setModalError(toChineseErrorMessage(err, '保存设备类型失败'));
    }
  };

  const registerHumidifier = async () => {
    try {
      await createType(HUMIDIFIER_TEMPLATE);
      setFeedback('已注册 humidifier 模板，无需刷新代码即可在家庭库存中添加并控制');
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '注册加湿器模板失败'));
    }
  };

  const columns: ColumnsType<DeviceTypeDTO> = [
    { title: '编码', dataIndex: 'code', width: 140 },
    { title: '名称', dataIndex: 'name', width: 140 },
    { title: '类别', dataIndex: 'category', width: 110, render: (value: string) => <Tag>{value}</Tag> },
    { title: '默认尺寸 (m)', key: 'dimensions', width: 150, render: (_, record) => record.defaultDimensions.join(' × ') },
    {
      title: '能力',
      key: 'capabilities',
      render: (_, record) => (
        <div className="management-action-tags">
          {record.capabilities.map((cap) => <Tag key={cap.key} color={cap.writable ? 'blue' : 'default'}>{cap.label} · {cap.type}</Tag>)}
        </div>
      ),
    },
    ...(admin ? [{
      title: '操作',
      key: 'actions',
      width: 150,
      render: (_: unknown, record: DeviceTypeDTO) => (
        <Space>
          <Button size="small" onClick={() => openEditor(record)}>编辑</Button>
          <Popconfirm title="删除该设备类型？" onConfirm={() => void deleteType(record.code).then(() => setFeedback(`已删除「${record.name}」`)).catch((err) => setFeedback(toChineseErrorMessage(err, '删除类型失败')))}>
            <Button size="small" danger icon={<Trash2 size={12} />} />
          </Popconfirm>
        </Space>
      ),
    }] as ColumnsType<DeviceTypeDTO> : []),
  ];

  return (
    <div className="management-tab">
      {feedback && <Alert type="info" showIcon message={feedback} closable onClose={() => setFeedback(null)} />}
      {!admin && <Alert type="warning" showIcon message="当前角色只读，设备类型注册与编辑仅管理员可操作" />}
      <div className="management-toolbar">
        <span className="management-section-label">动态设备类型（{types.length}）</span>
        <Space wrap>
          <Button icon={<Sparkles size={14} />} disabled={!admin || types.some((item) => item.code === 'humidifier')} onClick={() => void registerHumidifier()}>
            {types.some((item) => item.code === 'humidifier') ? 'humidifier 已注册' : '注册 humidifier 模板'}
          </Button>
          <Button type="primary" icon={<Plus size={14} />} disabled={!admin} onClick={() => openEditor()}>
            新增类型
          </Button>
        </Space>
      </div>
      <Table size="small" rowKey="code" pagination={{ pageSize: 8 }} columns={columns} dataSource={types} scroll={{ x: 760 }} />

      <Modal open={modalOpen} title={editingCode ? '编辑设备类型' : '新增设备类型'} onCancel={() => setModalOpen(false)} onOk={() => void saveType()} okText="保存类型" cancelText="取消" width={680} destroyOnHidden>
        {modalError && <Alert type="error" showIcon message={modalError} style={{ marginBottom: 12 }} />}
        <div className="management-modal-form">
          <div className="management-field-grid two">
            <label>类型编码<Input value={code} disabled={Boolean(editingCode)} onChange={(event) => setCode(event.target.value)} placeholder="如 humidifier" /></label>
            <label>名称<Input value={name} onChange={(event) => setName(event.target.value)} placeholder="如 智能加湿器" /></label>
            <label>类别<Input value={category} onChange={(event) => setCategory(event.target.value)} placeholder="可自定义，如 humidifier" /></label>
            <label>默认尺寸 (宽 / 高 / 深 m)
              <Space>
                {[0, 1, 2].map((idx) => (
                  <InputNumber
                    key={idx}
                    min={0.05}
                    step={0.05}
                    value={dimensions[idx]}
                    onChange={(value) => setDimensions((prev) => prev.map((v, i) => (i === idx ? Number(value ?? v) : v)) as [number, number, number])}
                  />
                ))}
              </Space>
            </label>
          </div>
          <label>能力 schema JSON
            <Input.TextArea rows={10} value={capabilitiesText} onChange={(event) => setCapabilitiesText(event.target.value)} />
          </label>
        </div>
      </Modal>
    </div>
  );
};

const AutomationsTab: React.FC<{ admin: boolean; canUseAssistant: boolean }> = ({ admin, canUseAssistant }) => {
  const automations = useHomeManagementStore((state) => state.automations);
  const loadAutomations = useHomeManagementStore((state) => state.loadAutomations);
  const createAutomation = useHomeManagementStore((state) => state.createAutomation);
  const updateAutomation = useHomeManagementStore((state) => state.updateAutomation);
  const deleteAutomation = useHomeManagementStore((state) => state.deleteAutomation);
  const [suggestions, setSuggestions] = useState<HabitSuggestionCard[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [trigger, setTrigger] = useState('manual');
  const [rows, setRows] = useState<ActionRowDraft[]>([]);
  const [modalError, setModalError] = useState<string | null>(null);

  const refreshSuggestions = async () => {
    try {
      setSuggestions(await apiClient.listButlerSuggestions());
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '加载习惯建议失败'));
    }
  };

  useEffect(() => {
    void refreshSuggestions();
  }, []);

  const mine = async () => {
    try {
      const result = await apiClient.mineHabits();
      setSuggestions(result.suggestions);
      setFeedback(result.message ?? `习惯挖掘完成，共 ${result.suggestions.length} 条建议`);
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '挖掘习惯失败'));
    }
  };

  const act = async (card: HabitSuggestionCard, action: 'accept' | 'dismiss') => {
    try {
      await apiClient.actOnButlerSuggestion(card.id, action);
      await Promise.all([refreshSuggestions(), loadAutomations()]);
      setFeedback(action === 'accept' ? `已采纳「${card.title}」并刷新自动化规则` : '已忽略该建议');
    } catch (err) {
      setFeedback(toChineseErrorMessage(err, '处理习惯建议失败'));
    }
  };

  const openNew = () => {
    setModalError(null);
    setName('');
    setDescription('');
    setTrigger('environment');
    setRows([]);
    setModalOpen(true);
  };

  const saveRule = async () => {
    if (!name.trim()) {
      setModalError('请输入规则名称');
      return;
    }
    try {
      await createAutomation({
        name: name.trim(),
        description: description.trim() || undefined,
        enabled: true,
        trigger: trigger.trim() || 'manual',
        actions: toSceneActions(rows),
      });
      setModalOpen(false);
      setFeedback(`已创建自动化规则「${name.trim()}」`);
    } catch (err) {
      setModalError(toChineseErrorMessage(err, '创建自动化规则失败'));
    }
  };

  return (
    <div className="management-tab">
      {feedback && <Alert type="info" showIcon message={feedback} closable onClose={() => setFeedback(null)} />}
      <div className="management-toolbar">
        <span className="management-section-label">自动化规则（{automations.length}）</span>
        <Space wrap>
          <Button icon={<Sparkles size={14} />} disabled={!canUseAssistant} loading={false} onClick={() => void mine()}>
            挖掘习惯
          </Button>
          <Button type="primary" icon={<Plus size={14} />} disabled={!admin} onClick={openNew}>
            新建规则
          </Button>
        </Space>
      </div>

      <div className="management-card-list">
        {automations.map((rule) => (
          <Card key={rule.id} size="small" title={`${rule.name} · ${rule.id}`} extra={
            <Space>
              <Switch
                size="small"
                disabled={!admin}
                checked={rule.enabled}
                onChange={(enabled) => void updateAutomation(rule.id, { enabled }).then(() => setFeedback(`${enabled ? '已启用' : '已停用'}「${rule.name}」`)).catch((err) => setFeedback(toChineseErrorMessage(err, '更新规则失败')))}
              />
              {admin && (
                <Popconfirm title="删除该自动化规则？" onConfirm={() => void deleteAutomation(rule.id).then(() => setFeedback(`已删除「${rule.name}」`)).catch((err) => setFeedback(toChineseErrorMessage(err, '删除规则失败')))}>
                  <Button size="small" danger icon={<Trash2 size={12} />} />
                </Popconfirm>
              )}
            </Space>
          }>
            <p className="management-summary">{rule.description || '无说明'} · 触发器：{rule.trigger ?? 'manual'}</p>
            <Tag>{rule.actions.length} 个动作</Tag>
          </Card>
        ))}
        {automations.length === 0 && <Empty description="暂无自动化规则" />}
      </div>

      <div className="management-toolbar">
        <span className="management-section-label">习惯建议（{suggestions.filter((item) => item.status === 'pending').length} 条待处理）</span>
        <Button size="small" icon={<RefreshCw size={12} />} onClick={() => void refreshSuggestions()}>刷新建议</Button>
      </div>
      <div className="management-card-list">
        {suggestions.map((card) => (
          <Card key={card.id} size="small" title={card.title} extra={
            card.status === 'pending' ? (
              <Space>
                <Button size="small" type="primary" disabled={!canUseAssistant} onClick={() => void act(card, 'accept')}>采纳</Button>
                <Button size="small" disabled={!canUseAssistant} onClick={() => void act(card, 'dismiss')}>忽略</Button>
              </Space>
            ) : <Tag>{card.status === 'accepted' ? '已采纳' : '已忽略'}</Tag>
          }>
            <p className="management-summary">{card.description}</p>
            <p className="management-habit-rationale">{card.rationale}</p>
            <Space wrap>
              {card.coverage !== undefined && <Tag color="green">覆盖率 {Math.round(card.coverage * 100)}%</Tag>}
              {card.hitDays !== undefined && card.observationDays !== undefined && <Tag>命中 {card.hitDays}/{card.observationDays} 天</Tag>}
              <Tag color="gold">置信度 {Math.round(card.confidence * 100)}%</Tag>
            </Space>
          </Card>
        ))}
      </div>

      <Modal open={modalOpen} title="新建自动化规则" onCancel={() => setModalOpen(false)} onOk={() => void saveRule()} okText="保存规则" cancelText="取消" width={720} destroyOnHidden>
        {modalError && <Alert type="error" showIcon message={modalError} style={{ marginBottom: 12 }} />}
        <div className="management-modal-form">
          <label>规则名称<Input value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label>说明<Input value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          <label>触发条件<Input value={trigger} onChange={(event) => setTrigger(event.target.value)} placeholder="如 humidity_high / occupancy_timeout" /></label>
          <div className="management-section-label">执行动作</div>
          <ActionRowsEditor rows={rows} onChange={setRows} />
        </div>
      </Modal>
    </div>
  );
};

export const ManagementCenter: React.FC = () => {
  const open = useThemeStore((state) => state.managementCenterOpen);
  const setOpen = useThemeStore((state) => state.setManagementCenterOpen);
  const user = useAuthStore((state) => state.user);
  const admin = canManageSystem(user);
  const canTrigger = canTriggerScene(user);
  const loadEnvironment = useHomeManagementStore((state) => state.loadEnvironment);
  const loadEnvironmentSimulation = useHomeManagementStore((state) => state.loadEnvironmentSimulation);
  const loadConfigs = useHomeManagementStore((state) => state.loadConfigs);
  const loadScenes = useHomeManagementStore((state) => state.loadScenes);
  const loadAutomations = useHomeManagementStore((state) => state.loadAutomations);
  const error = useHomeManagementStore((state) => state.error);
  const configs = useHomeManagementStore((state) => state.configs);
  const scenes = useHomeManagementStore((state) => state.scenes);
  const types = useDeviceTypeStore((state) => state.types);
  const loadTypes = useDeviceTypeStore((state) => state.loadTypes);

  useEffect(() => {
    if (!open) return;
    void loadEnvironment();
    void loadEnvironmentSimulation();
    void loadConfigs();
    void loadScenes();
    void loadAutomations();
    void loadTypes();
  }, [open, loadEnvironment, loadEnvironmentSimulation, loadConfigs, loadScenes, loadAutomations, loadTypes]);

  const tabs = useMemo(() => [
    { key: 'environment', label: '环境模拟', children: <EnvironmentTab admin={admin} /> },
    { key: 'configs', label: '策略阈值', children: <ConfigsTab admin={admin} /> },
    { key: 'scenes', label: '场景规则', children: <ScenesTab admin={admin} canTrigger={canTrigger} /> },
    { key: 'types', label: '设备类型', children: <TypesTab admin={admin} /> },
    { key: 'automations', label: '自动化与习惯', children: <AutomationsTab admin={admin} canUseAssistant={Boolean(user && user.role !== 'guest')} /> },
  ], [admin, canTrigger, user]);

  const readyCount = [configs && Object.keys(configs).length > 0, scenes.length > 0, types.length > 0].filter(Boolean).length;

  return (
    <Drawer
      open={open}
      onClose={() => setOpen(false)}
      width={860}
      title={<div className="management-drawer-title"><span>管理中心</span><Tag color={admin ? 'blue' : 'default'}>{admin ? '可编辑' : '只读'}</Tag><span className="management-ready-count">{readyCount}/3 模块就绪</span></div>}
      className="management-drawer"
      destroyOnHidden={false}
    >
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}
      <Tabs items={tabs} destroyInactiveTabPane={false} />
    </Drawer>
  );
};
