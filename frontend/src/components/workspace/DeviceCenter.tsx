import React, { useMemo, useState } from 'react';
import {
  Blinds,
  Box,
  Droplets,
  Lightbulb,
  Lock,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Thermometer,
  WifiOff,
  Zap,
} from 'lucide-react';
import { canControlDevice, useAuthStore } from '../../stores/useAuthStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { useThemeStore } from '../../stores/useThemeStore';
import type { CapabilitySpec, DeviceDTO, FurnitureItem } from '../../types/schema';
import {
  describeDeviceState,
  deviceCategoryLabel,
  deviceRoomName,
  formatUpdatedAt,
  inferDeviceCategory,
  isDeviceActive,
} from './deviceHelpers';

type OnlineFilter = 'all' | 'online' | 'offline';

interface DeviceEntry {
  device: DeviceDTO;
  furniture?: FurnitureItem;
  category: string;
  roomName: string;
  active: boolean;
  powerKey: string | null;
  allowed: boolean;
}

function CategoryIcon({ category }: { category: string }) {
  if (category === 'light') return <Lightbulb size={18} aria-hidden />;
  if (category === 'ac') return <Thermometer size={18} aria-hidden />;
  if (category === 'curtain') return <Blinds size={18} aria-hidden />;
  if (category === 'lock') return <Lock size={18} aria-hidden />;
  if (category === 'humidifier') return <Droplets size={18} aria-hidden />;
  if (category === 'appliance') return <Zap size={18} aria-hidden />;
  return <Box size={18} aria-hidden />;
}

function primaryPowerKey(device: DeviceDTO): string | null {
  const spec = device.capabilities.find(
    (capability): capability is Extract<CapabilitySpec, { type: 'boolean' }> =>
      capability.type === 'boolean' && capability.writable && capability.key === 'power'
  );
  return spec?.key ?? null;
}

function QuickPowerSwitch({
  checked,
  disabled,
  disabledReason,
  busy,
  label,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  disabledReason?: string;
  busy: boolean;
  label: string;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`v2-quick-switch ${checked ? 'on' : ''}`}
      disabled={disabled}
      title={disabled ? disabledReason ?? label : label}
      onClick={onChange}
    >
      <span className="v2-quick-switch-track">
        <span className="v2-quick-switch-knob" />
      </span>
      <span className="v2-quick-switch-label">
        {busy ? '发送中' : checked ? '已开启' : '已关闭'}
      </span>
    </button>
  );
}

export const DeviceCenter: React.FC = () => {
  const user = useAuthStore((state) => state.user);
  const rooms = useFloorplanStore((state) => state.rooms);
  const furniture = useFloorplanStore((state) => state.furniture);
  const selectFurniture = useFloorplanStore((state) => state.selectFurniture);
  const devicesById = useDeviceStore((state) => state.devicesById);
  const deviceIds = useDeviceStore((state) => state.deviceIds);
  const latestCommandByDevice = useDeviceStore((state) => state.latestCommandByDevice);
  const commandsByRequestId = useDeviceStore((state) => state.commandsByRequestId);
  const sendCommand = useDeviceStore((state) => state.sendCommand);
  const workspaceMode = useThemeStore((state) => state.workspaceMode);
  const categoryFilter = useNavigationStore((state) => state.deviceCategoryFilter);
  const setCategoryFilter = useNavigationStore((state) => state.setDeviceCategoryFilter);
  const setActiveMode = useNavigationStore((state) => state.setActiveMode);
  const setSpatialInspectorOpen = useNavigationStore((state) => state.setSpatialInspectorOpen);
  const setSpatialInventoryOpen = useNavigationStore((state) => state.setSpatialInventoryOpen);

  const [roomFilter, setRoomFilter] = useState('all');
  const [onlineFilter, setOnlineFilter] = useState<OnlineFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [pendingDeviceId, setPendingDeviceId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const controlsFrozen = workspaceMode === 'edit_floorplan';

  const flash = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 3200);
  };

  const entries = useMemo<DeviceEntry[]>(() => {
    const furnitureByDevice = new Map(
      furniture.filter((item) => item.deviceId).map((item) => [item.deviceId as string, item])
    );
    return deviceIds
      .map((id) => devicesById[id])
      .filter((device): device is DeviceDTO => Boolean(device))
      .map((device) => {
        const item = furnitureByDevice.get(device.deviceId);
        const category = inferDeviceCategory(device, item);
        return {
          device,
          furniture: item,
          category,
          roomName: deviceRoomName(device.roomId, rooms, category),
          active: isDeviceActive(device),
          powerKey: primaryPowerKey(device),
          allowed: canControlDevice(user, device, category),
        };
      });
  }, [deviceIds, devicesById, furniture, rooms, user]);

  const categoryOptions = useMemo(
    () => Array.from(new Set(entries.map((entry) => entry.category))).sort((a, b) =>
      deviceCategoryLabel(a).localeCompare(deviceCategoryLabel(b), 'zh-CN')
    ),
    [entries]
  );

  const roomOptions = useMemo(() => {
    const ids = new Set(entries.map((entry) => entry.device.roomId));
    return Array.from(ids).map((roomId) => ({
      id: roomId,
      name: rooms.find((room) => room.id === roomId)?.name ?? roomId,
    }));
  }, [entries, rooms]);

  const summary = useMemo(
    () => ({
      total: entries.length,
      online: entries.filter((entry) => entry.device.online).length,
      active: entries.filter((entry) => entry.active).length,
      offline: entries.filter((entry) => !entry.device.online).length,
    }),
    [entries]
  );

  const filteredEntries = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return entries.filter((entry) => {
      if (roomFilter !== 'all' && entry.device.roomId !== roomFilter) return false;
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (onlineFilter === 'online' && !entry.device.online) return false;
      if (onlineFilter === 'offline' && entry.device.online) return false;
      if (!query) return true;
      return [
        entry.device.name,
        entry.device.deviceType,
        entry.device.deviceId,
        entry.roomName,
        deviceCategoryLabel(entry.category),
      ].some((value) => value.toLowerCase().includes(query));
    });
  }, [entries, roomFilter, categoryFilter, onlineFilter, keyword]);

  const hasFilters = roomFilter !== 'all'
    || categoryFilter !== 'all'
    || onlineFilter !== 'all'
    || keyword.trim().length > 0;

  const clearFilters = () => {
    setRoomFilter('all');
    setCategoryFilter('all');
    setOnlineFilter('all');
    setKeyword('');
  };

  const openControl = (entry: DeviceEntry) => {
    if (entry.furniture) {
      selectFurniture(entry.furniture.id);
      setSpatialInspectorOpen(true);
      setActiveMode('spatial');
      return;
    }
    setSpatialInventoryOpen(true);
    setSpatialInspectorOpen(true);
    setActiveMode('spatial');
    flash('该设备尚未绑定空间家具，已打开空间设备列表');
  };

  const handleQuickToggle = async (entry: DeviceEntry) => {
    if (controlsFrozen) {
      flash('编辑模式中，退出后控制');
      return;
    }
    if (!entry.powerKey || !entry.allowed || !entry.device.online) return;
    const nextValue = !Boolean(entry.device.state[entry.powerKey]);
    setPendingDeviceId(entry.device.deviceId);
    try {
      await sendCommand(entry.device.deviceId, entry.powerKey, nextValue);
      const deviceStore = useDeviceStore.getState();
      const requestId = deviceStore.latestCommandByDevice[entry.device.deviceId];
      const tracker = requestId ? deviceStore.commandsByRequestId[requestId] : undefined;
      if (tracker?.status === 'success') {
        flash(`已${nextValue ? '开启' : '关闭'}「${entry.device.name}」`);
      } else if (tracker?.message) {
        flash(tracker.message);
      }
    } finally {
      setPendingDeviceId(null);
    }
  };

  return (
    <section className="v2-scroll-page device-center-page" aria-labelledby="device-center-title">
      <header className="v2-page-header">
        <div>
          <p className="v2-eyebrow">设备中心</p>
          <h1 id="device-center-title">全部设备</h1>
          <p className="v2-page-description">按房间、类别与在线状态筛选设备，快速定位到 3D 空间或直接控制。</p>
        </div>
        <div className="v2-summary-pills" aria-label="设备状态摘要">
          <span>全部 <b>{summary.total}</b></span>
          <span className="ok">在线 <b>{summary.online}</b></span>
          <span className="active">活跃 <b>{summary.active}</b></span>
          <span className={summary.offline > 0 ? 'danger' : ''}>离线 <b>{summary.offline}</b></span>
        </div>
      </header>

      {controlsFrozen && (
        <div className="v2-freeze-banner" role="status">
          <Lock size={15} aria-hidden />
          编辑模式中，退出后控制
        </div>
      )}

      <div className="v2-card v2-filter-panel" role="search" aria-label="设备筛选">
        <div className="v2-search-field">
          <Search size={16} aria-hidden />
          <input
            type="search"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索设备名称、类型或房间"
            aria-label="搜索设备名称、类型或房间"
          />
        </div>
        <label className="v2-filter-field">
          <span>房间</span>
          <select value={roomFilter} onChange={(event) => setRoomFilter(event.target.value)} aria-label="按房间筛选">
            <option value="all">全部房间</option>
            {roomOptions.map((room) => (
              <option key={room.id} value={room.id}>{room.name}</option>
            ))}
          </select>
        </label>
        <label className="v2-filter-field">
          <span>类别</span>
          <select
            value={categoryFilter}
            onChange={(event) => setCategoryFilter(event.target.value)}
            aria-label="按设备类别筛选"
          >
            <option value="all">全部类别</option>
            {categoryOptions.map((category) => (
              <option key={category} value={category}>{deviceCategoryLabel(category)}</option>
            ))}
          </select>
        </label>
        <div className="v2-filter-field">
          <span>在线状态</span>
          <div className="v2-filter-chips" role="group" aria-label="按在线状态筛选">
            {([
              ['all', '全部'],
              ['online', '在线'],
              ['offline', '离线'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={onlineFilter === value ? 'active' : ''}
                aria-pressed={onlineFilter === value}
                onClick={() => setOnlineFilter(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {hasFilters && (
          <button type="button" className="v2-text-btn v2-clear-filters" onClick={clearFilters}>
            <RefreshCw size={14} aria-hidden />
            清除筛选
          </button>
        )}
      </div>

      <div className="v2-result-bar">
        <span>筛选结果 <strong>{filteredEntries.length}</strong> 台设备</span>
        {hasFilters && <span>已应用筛选条件</span>}
      </div>

      {entries.length === 0 ? (
        <div className="v2-card empty-placeholder">暂无设备数据，请等待同步或检查连接。</div>
      ) : filteredEntries.length === 0 ? (
        <div className="v2-card v2-empty-state">
          <WifiOff size={28} aria-hidden />
          <h2>没有符合筛选条件的设备</h2>
          <p>尝试更换房间、类别或关键字。</p>
          <button type="button" className="v2-secondary-btn" onClick={clearFilters}>清除筛选</button>
        </div>
      ) : (
        <div className="v2-device-grid">
          {filteredEntries.map((entry) => {
            const { device, category, roomName, allowed, powerKey } = entry;
            const latestRequestId = latestCommandByDevice[device.deviceId];
            const latestCommand = latestRequestId ? commandsByRequestId[latestRequestId] : undefined;
            const busy = pendingDeviceId === device.deviceId || latestCommand?.status === 'loading';
            const powerChecked = powerKey ? Boolean(device.state[powerKey]) : false;
            return (
              <article key={device.deviceId} className="v2-card v2-device-card">
                <button
                  type="button"
                  className="v2-device-main"
                  onClick={() => openControl(entry)}
                  aria-label={`定位并打开「${device.name}」控制`}
                >
                  <span className={`v2-device-icon ${entry.active ? 'active' : ''}`}>
                    <CategoryIcon category={category} />
                  </span>
                  <span className="v2-device-title">
                    <strong>{device.name}</strong>
                    <small>{device.deviceType} · {roomName}</small>
                  </span>
                  <span className="v2-device-badges">
                    <span className={`v2-badge ${device.online ? 'ok' : 'danger'}`}>{device.online ? '在线' : '离线'}</span>
                    {!allowed && <span className="v2-badge">只读</span>}
                  </span>
                </button>

                <div className="v2-device-state">
                  <span>关键状态</span>
                  <strong>{describeDeviceState(device)}</strong>
                </div>
                <div className="v2-device-meta">
                  <span>{deviceCategoryLabel(category)}</span>
                  <time dateTime={device.updatedAt}>更新于 {formatUpdatedAt(device.updatedAt)}</time>
                </div>

                <div className="v2-device-actions">
                  {powerKey ? (
                    <QuickPowerSwitch
                      checked={powerChecked}
                      disabled={controlsFrozen || !device.online || !allowed || Boolean(busy)}
                      disabledReason={controlsFrozen
                        ? '编辑模式中，退出后控制'
                        : !device.online
                          ? '设备离线，无法控制'
                          : !allowed
                            ? '当前账号无权控制该设备'
                            : busy
                              ? '指令执行中'
                              : undefined}
                      busy={Boolean(busy)}
                      label={`切换「${device.name}」电源`}
                      onChange={() => void handleQuickToggle(entry)}
                    />
                  ) : (
                    <span className="v2-device-readonly">状态设备</span>
                  )}
                  <button
                    type="button"
                    className="v2-secondary-btn v2-device-control-btn"
                    onClick={() => openControl(entry)}
                  >
                    <SlidersHorizontal size={14} aria-hidden />
                    定位控制
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {toast && <div className="gentle-toast" role="status">{toast}</div>}
    </section>
  );
};
