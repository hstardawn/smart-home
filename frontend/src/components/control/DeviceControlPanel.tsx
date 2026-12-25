import { Switch } from 'antd';
import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import {
  degreesToCanonicalRad,
  formatOrientationDegrees,
  roundMeters,
} from '../../adapters/home3dAdapter';
import { useAuthStore, canControlDevice, canEditFloorplan } from '../../stores/useAuthStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useThemeStore } from '../../stores/useThemeStore';
import type { DeviceHistoryResponse, FurnitureItem } from '../../types/schema';
import { toChineseErrorMessage } from '../../utils/error';
import { DynamicCapabilityForm } from './DynamicCapabilityForm';

/**
 * Unblocks typing negative signs (`-`) and decimals (`1.`) without mid-keystroke NaN jumps,
 * and records only ONE atomic Undo entry on blur or Enter.
 */
const CommitNumberInput: React.FC<{
  value: number;
  step?: number;
  min?: number;
  max?: number;
  ariaLabel?: string;
  onCommit: (next: number) => void;
}> = ({ value, step = 0.1, min, max, ariaLabel, onCommit }) => {
  const [draft, setDraft] = useState<string>(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  const commit = () => {
    setFocused(false);
    const parsed = Number(draft.trim());
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    let clamped = parsed;
    if (min !== undefined) clamped = Math.max(min, clamped);
    if (max !== undefined) clamped = Math.min(max, clamped);
    setDraft(String(clamped));
    if (clamped !== value) {
      onCommit(clamped);
    }
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={ariaLabel}
      data-step={step}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          (e.target as HTMLInputElement).blur();
        } else if (e.key === 'Escape') {
          setDraft(String(value));
          setFocused(false);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
};

/**
 * Build a smooth cubic-bezier SVG path (`M x0,y0 C ...`) with zero grid clutter.
 */
function buildSmoothSvgCurve(
  values: number[],
  width: number,
  height: number,
  padY = 8
): { linePath: string; areaPath: string } {
  if (values.length === 0) return { linePath: '', areaPath: '' };
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(1, maxVal - minVal);

  const pts = values.map((v, idx) => {
    const x = (idx / Math.max(1, values.length - 1)) * width;
    const y = height - padY - ((v - minVal) / span) * (height - padY * 2);
    return [x, y] as const;
  });

  if (pts.length === 1) {
    const p = `M0,${pts[0][1].toFixed(1)} L${width},${pts[0][1].toFixed(1)}`;
    return { linePath: p, areaPath: `${p} L${width},${height} L0,${height} Z` };
  }

  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const cx = ((x0 + x1) * 0.5).toFixed(1);
    d += ` C${cx},${y0.toFixed(1)} ${cx},${y1.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }

  const areaPath = `${d} L${width},${height} L0,${height} Z`;
  return { linePath: d, areaPath };
}

const SmoothTrendChart: React.FC<{
  history?: DeviceHistoryResponse;
  loading?: boolean;
  strokeColor: string;
  gradId: string;
}> = ({ history, loading, strokeColor, gradId }) => {
  const sampledValues = useMemo(() => {
    if (!history || history.points.length === 0) return [];
    return history.points
      .filter((_, idx) => idx % 2 === 0 || idx === history.points.length - 1)
      .map((p) => p.value);
  }, [history]);

  if (loading && !history) {
    return <div className="empty-placeholder">正在同步 24 小时趋势...</div>;
  }
  if (!history || sampledValues.length === 0) {
    return null;
  }

  const width = 264;
  const height = 60;
  const { linePath, areaPath } = buildSmoothSvgCurve(sampledValues, width, height);

  return (
    <div className="trend-block">
      <div className="trend-header">
        <span>{history.metricLabel}</span>
      </div>
      <div className="trend-svg-wrap">
        <svg viewBox={`0 0 ${width} ${height}`} className="trend-svg" aria-label={history.metricLabel}>
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
              <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={areaPath} fill={`url(#${gradId})`} />
          <path
            d={linePath}
            fill="none"
            stroke={strokeColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </div>
  );
};

export const DeviceControlPanel: React.FC = () => {
  const workspaceMode = useThemeStore((s) => s.workspaceMode);
  const user = useAuthStore((s) => s.user);
  const controlsFrozen = workspaceMode === 'edit_floorplan';
  const editable = workspaceMode === 'edit_floorplan' && canEditFloorplan(user);

  const rooms = useFloorplanStore((s) => s.rooms);
  const walls = useFloorplanStore((s) => s.walls);
  const furniture = useFloorplanStore((s) => s.furniture);
  const selectedFurnitureId = useFloorplanStore((s) => s.selectedFurnitureId);
  const selectedWallId = useFloorplanStore((s) => s.selectedWallId);
  const updateFurnitureRemote = useFloorplanStore((s) => s.updateFurnitureRemote);
  const deleteFurnitureRemote = useFloorplanStore((s) => s.deleteFurnitureRemote);
  const updateWall = useFloorplanStore((s) => s.updateWall);
  const deleteWall = useFloorplanStore((s) => s.deleteWall);

  const selectedItem = furniture.find((f) => f.id === selectedFurnitureId) ?? null;
  const selectedWall = editable ? walls.find((w) => w.id === selectedWallId) ?? null : null;

  const deviceId = selectedItem?.deviceId ?? null;

  const device = useDeviceStore((s) => (deviceId ? s.devicesById[deviceId] : undefined));
  const latestReqId = useDeviceStore((s) => (deviceId ? s.latestCommandByDevice[deviceId] : undefined));
  const latestCommand = useDeviceStore((s) =>
    latestReqId ? s.commandsByRequestId[latestReqId] : undefined
  );
  const history = useDeviceStore((s) => (deviceId ? s.historyByDeviceId[deviceId] : undefined));
  const historyLoading = useDeviceStore((s) =>
    deviceId ? s.historyLoadingByDevice[deviceId] : false
  );
  const historyError = useDeviceStore((s) => (deviceId ? s.historyErrorByDevice[deviceId] : ''));

  const sendCommand = useDeviceStore((s) => s.sendCommand);
  const retryCommand = useDeviceStore((s) => s.retryCommand);
  const upsertDevice = useDeviceStore((s) => s.upsertDevice);
  const loadDeviceHistory = useDeviceStore((s) => s.loadDeviceHistory);

  const [nameDraft, setNameDraft] = useState('');
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    setNameDraft(selectedItem?.name ?? '');
    setEditError(null);
  }, [selectedItem?.id, selectedItem?.name]);

  const applyFurnitureUpdate = async (id: string, patch: Partial<Omit<FurnitureItem, 'id'>>) => {
    setEditError(null);
    try {
      await updateFurnitureRemote(id, patch);
    } catch (err) {
      setEditError(toChineseErrorMessage(err, '保存家具修改失败'));
    }
  };

  const deviceLoaded = Boolean(device);
  useEffect(() => {
    if (deviceId && deviceLoaded) {
      void loadDeviceHistory(deviceId);
    }
  }, [deviceId, deviceLoaded, loadDeviceHistory]);

  // 1. Wall Inspector Card when a wall is selected in `编辑平面图` mode
  if (selectedWall) {
    const wallLength = roundMeters(
      Math.hypot(
        selectedWall.end[0] - selectedWall.start[0],
        selectedWall.end[1] - selectedWall.start[1]
      )
    );

    return (
      <section className="surface-card inspector-card">
        <div className="inspector-header">
          <div>
            <h1 className="inspector-title">室内墙体</h1>
            <p className="inspector-subtitle">当前长度 {wallLength.toFixed(2)} m · 可修改参数或移除</p>
          </div>
        </div>

        <div className="edit-mode-coords">
          <div className="edit-mode-coords-label">墙体尺寸与端点（回车或失焦保存，支持 ⌘Z 撤销）</div>
          <div className="edit-coords-grid-2">
            <div className="edit-coord-field">
              <label>墙高 (m)</label>
              <CommitNumberInput
                value={selectedWall.height}
                min={0.5}
                max={5}
                onCommit={(height) => updateWall(selectedWall.id, { height })}
              />
            </div>
            <div className="edit-coord-field">
              <label>墙厚 (m)</label>
              <CommitNumberInput
                value={selectedWall.thickness}
                min={0.06}
                max={0.8}
                step={0.02}
                onCommit={(thickness) => updateWall(selectedWall.id, { thickness })}
              />
            </div>
            <div className="edit-coord-field">
              <label>起点 X (m)</label>
              <CommitNumberInput
                value={selectedWall.start[0]}
                onCommit={(x) => updateWall(selectedWall.id, { start: [x, selectedWall.start[1]] })}
              />
            </div>
            <div className="edit-coord-field">
              <label>起点 Z (m)</label>
              <CommitNumberInput
                value={selectedWall.start[1]}
                onCommit={(z) => updateWall(selectedWall.id, { start: [selectedWall.start[0], z] })}
              />
            </div>
            <div className="edit-coord-field">
              <label>终点 X (m)</label>
              <CommitNumberInput
                value={selectedWall.end[0]}
                onCommit={(x) => updateWall(selectedWall.id, { end: [x, selectedWall.end[1]] })}
              />
            </div>
            <div className="edit-coord-field">
              <label>终点 Z (m)</label>
              <CommitNumberInput
                value={selectedWall.end[1]}
                onCommit={(z) => updateWall(selectedWall.id, { end: [selectedWall.end[0], z] })}
              />
            </div>
          </div>
        </div>

        <button
          type="button"
          className="btn-delete-entity"
          onClick={() => deleteWall(selectedWall.id)}
        >
          <Trash2 size={14} />
          <span>删除该段墙体（可按 ⌘Z 撤销）</span>
        </button>
      </section>
    );
  }

  // 2. Empty Selection State
  if (!selectedItem) {
    return (
      <section className="surface-card inspector-card">
        <div className="empty-placeholder">
          {editable
            ? '点选任意家具或墙体，即可在此调整尺寸、位置或移除'
            : '在左侧列表或 3D 房间中点选一处设备，即可在此查看与调节'}
        </div>
      </section>
    );
  }

  const roomName =
    selectedItem.category === 'lock'
      ? '玄关'
      : rooms.find((r) => r.id === selectedItem.roomId)?.name ?? '全屋';

  const subtitleCategory = device ? device.deviceType : '室内家具';
  const accentTone: 'amber' | 'blue' = selectedItem.category === 'ac' ? 'blue' : 'amber';
  const strokeColor = accentTone === 'blue' ? '#3b82f6' : '#e59a3c';

  const primaryBooleanSpec = device?.capabilities.find(
    (c) => c.type === 'boolean' && (c.key === 'power' || c.key === 'locked')
  );
  const primaryChecked = primaryBooleanSpec ? Boolean(device?.state[primaryBooleanSpec.key]) : false;
  const deviceAllowed = device ? canControlDevice(user, device, selectedItem.category) : true;

  const commitRename = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === selectedItem.name) {
      setNameDraft(selectedItem.name);
      return;
    }
    setEditError(null);
    try {
      await updateFurnitureRemote(selectedItem.id, { name: trimmed });
      if (device) await upsertDevice({ ...device, name: trimmed });
    } catch (err) {
      setNameDraft(selectedItem.name);
      setEditError(toChineseErrorMessage(err, '保存名称失败'));
    }
  };

  return (
    <section className="surface-card inspector-card">
      {/* Header: Large Device Title + Room/Category Subtitle + Primary Toggle */}
      <div className="inspector-header">
        <div>
          <h1 className="inspector-title">{selectedItem.name}</h1>
          <p className="inspector-subtitle">
            {roomName} · {subtitleCategory}
            {device && !device.online ? ' · 离线' : ''}
          </p>
        </div>

        {device && primaryBooleanSpec && (
          <Switch
            aria-label={primaryBooleanSpec.label}
            checked={primaryChecked}
            disabled={controlsFrozen || !device.online || !deviceAllowed}
            loading={latestCommand?.status === 'loading'}
            title={controlsFrozen ? '编辑模式中，退出后控制' : undefined}
            style={{ backgroundColor: primaryChecked ? strokeColor : undefined }}
            onChange={(checked) => void sendCommand(device.deviceId, primaryBooleanSpec.key, checked)}
          />
        )}
      </div>

      {controlsFrozen && (
        <div className="cmd-inline-alert error" role="status">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertCircle size={14} />
            编辑模式中，退出后控制
          </span>
        </div>
      )}

      {device && !deviceAllowed && (
        <div className="cmd-inline-alert error">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertCircle size={14} />
            当前访客账号仅可操作客厅灯与窗帘，此设备为只读查看
          </span>
        </div>
      )}

      {/* Transient Command Pending / 504 Timeout Retry Alert */}
      {latestCommand && latestCommand.status === 'loading' && (
        <div className="cmd-inline-alert loading">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Loader2 size={14} className="spin" />
            正在同步设备状态...
          </span>
        </div>
      )}

      {latestCommand &&
        (latestCommand.status === 'error' || latestCommand.status === 'timeout_504') && (
          <div className="cmd-inline-alert error">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <AlertCircle size={14} />
              {latestCommand.message ?? '设备响应超时'}
            </span>
            <button
              type="button"
              className="retry-pill-btn"
              disabled={controlsFrozen}
              title={controlsFrozen ? '编辑模式中，退出后控制' : undefined}
              onClick={() => void retryCommand(latestCommand.requestId)}
            >
              <RefreshCw size={12} />
              重试
            </button>
          </div>
        )}

      {/* Dynamic Capabilities + 24h Smooth Curve */}
      {device ? (
        <>
          <DynamicCapabilityForm
            deviceId={device.deviceId}
            capabilities={device.capabilities}
            state={device.state}
            manualOverrides={device.manualOverrides}
            headerBooleanKey={primaryBooleanSpec?.key ?? null}
            accentTone={accentTone}
            disabled={controlsFrozen || !device.online || !deviceAllowed || latestCommand?.status === 'loading'}
            onCommit={(capabilityKey, value) => void sendCommand(device.deviceId, capabilityKey, value)}
          />

          {workspaceMode === 'control' && historyError && (
            <div className="cmd-inline-alert error">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <AlertCircle size={14} />
                {historyError}
              </span>
              <button type="button" className="retry-pill-btn" onClick={() => void loadDeviceHistory(device.deviceId)}>
                <RefreshCw size={12} />
                重试
              </button>
            </div>
          )}

          {workspaceMode === 'control' && (
            <SmoothTrendChart
              history={history}
              loading={historyLoading}
              strokeColor={strokeColor}
              gradId={`trend-${device.deviceId}`}
            />
          )}
        </>
      ) : (
        !editable && (
          <div className="empty-placeholder" style={{ padding: '8px 0' }}>
            {canEditFloorplan(user)
              ? '此家具为静态陈设，切换到顶部「编辑平面图」可调整名称、位置与尺寸。'
              : '此家具为静态陈设，仅管理员可编辑空间参数。'}
          </div>
        )
      )}

      {/* Full Property & Spatial Editor — admin only in `编辑平面图` mode */}
      {editable && (
        <div className="edit-mode-coords">
          {editError && <div className="io-feedback error">{editError}</div>}
          <div className="edit-mode-coords-label">名称、房间与空间参数（支持 ⌘Z 撤销）</div>

          <div className="edit-coords-grid-2">
            <div className="edit-coord-field">
              <label>名称</label>
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={() => void commitRename()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
              />
            </div>
            <div className="edit-coord-field">
              <label>所属房间</label>
              <select
                className="edit-coord-select"
                value={selectedItem.roomId}
                onChange={(e) => {
                  const nextRoomId = e.target.value;
                  setEditError(null);
                  void updateFurnitureRemote(selectedItem.id, { roomId: nextRoomId })
                    .then(async () => {
                      if (device) await upsertDevice({ ...device, roomId: nextRoomId });
                    })
                    .catch((err) => setEditError(toChineseErrorMessage(err, '保存房间失败')));
                }}
              >
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="edit-coords-grid">
            <div className="edit-coord-field">
              <label>横向 X (m)</label>
              <CommitNumberInput
                value={selectedItem.position[0]}
                min={-4.8}
                max={4.8}
                onCommit={(x) => void applyFurnitureUpdate(selectedItem.id, {
                  position: [x, selectedItem.position[1], selectedItem.position[2]],
                })}
              />
            </div>
            <div className="edit-coord-field">
              <label>高度 Y (m)</label>
              <CommitNumberInput
                value={selectedItem.position[1]}
                min={0}
                max={3.2}
                onCommit={(y) => void applyFurnitureUpdate(selectedItem.id, {
                  position: [selectedItem.position[0], y, selectedItem.position[2]],
                })}
              />
            </div>
            <div className="edit-coord-field">
              <label>纵向 Z (m)</label>
              <CommitNumberInput
                value={selectedItem.position[2]}
                min={-3.4}
                max={3.4}
                onCommit={(z) => void applyFurnitureUpdate(selectedItem.id, {
                  position: [selectedItem.position[0], selectedItem.position[1], z],
                })}
              />
            </div>
          </div>

          <div className="edit-coords-grid">
            <div className="edit-coord-field">
              <label>宽 (m)</label>
              <CommitNumberInput
                value={selectedItem.dimensions[0]}
                min={0.15}
                max={6}
                onCommit={(w) => void applyFurnitureUpdate(selectedItem.id, {
                  dimensions: [w, selectedItem.dimensions[1], selectedItem.dimensions[2]],
                })}
              />
            </div>
            <div className="edit-coord-field">
              <label>高 (m)</label>
              <CommitNumberInput
                value={selectedItem.dimensions[1]}
                min={0.05}
                max={6}
                onCommit={(h) => void applyFurnitureUpdate(selectedItem.id, {
                  dimensions: [selectedItem.dimensions[0], h, selectedItem.dimensions[2]],
                })}
              />
            </div>
            <div className="edit-coord-field">
              <label>深 (m)</label>
              <CommitNumberInput
                value={selectedItem.dimensions[2]}
                min={0.1}
                max={6}
                onCommit={(d) => void applyFurnitureUpdate(selectedItem.id, {
                  dimensions: [selectedItem.dimensions[0], selectedItem.dimensions[1], d],
                })}
              />
            </div>
            <div className="edit-coord-field">
              <label>朝向 (°)</label>
              <CommitNumberInput
                value={formatOrientationDegrees(selectedItem.rotationY)}
                step={15}
                onCommit={(deg) => void applyFurnitureUpdate(selectedItem.id, {
                  rotationY: degreesToCanonicalRad(deg),
                })}
              />
            </div>
          </div>

          <button
            type="button"
            className="btn-delete-entity"
            onClick={() => {
              setEditError(null);
              void deleteFurnitureRemote(selectedItem.id).catch((err) => setEditError(toChineseErrorMessage(err, '移除失败')));
            }}
          >
            <Trash2 size={13} />
            <span>移除该项（可撤销）</span>
          </button>
        </div>
      )}
    </section>
  );
};
