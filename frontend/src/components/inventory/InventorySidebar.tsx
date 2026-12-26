import { Input, InputNumber, Modal, Select } from 'antd';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Armchair,
  BedDouble,
  Blinds,
  Box,
  Download,
  Droplets,
  Lamp,
  Lightbulb,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Snowflake,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { degreesToCanonicalRad, formatOrientationDegrees } from '../../adapters/home3dAdapter';
import { useAuthStore, canControlDevice, canEditFloorplan } from '../../stores/useAuthStore';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useDeviceTypeStore } from '../../stores/useDeviceTypeStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useThemeStore } from '../../stores/useThemeStore';
import {
  buildInitialStateFromCapabilities,
  FurnitureItemSchema,
  type DeviceDTO,
  type DeviceTypeDTO,
  type FurnitureItem,
} from '../../types/schema';
import { toChineseErrorMessage } from '../../utils/error';
import { parseFurnitureCsv } from '../../utils/furnitureCsv';
import { findOpenFurniturePosition } from '../../utils/spatial';

const KNOWN_CATEGORY_LABELS: Record<string, string> = {
  light: '照明灯具',
  curtain: '电动窗帘',
  ac: '空调温控',
  sensor: '环境传感',
  lock: '智能门锁',
  sofa: '沙发座椅',
  table: '桌几书台',
  bed: '床具',
  cabinet: '储物柜体',
  appliance: '生活家电',
  humidifier: '加湿设备',
  other: '其他物品',
};

function downloadBlob(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function renderCategoryIcon(category: string, isLightOn: boolean) {
  switch (category) {
    case 'light':
      return isLightOn ? <Lightbulb size={17} /> : <Lamp size={17} />;
    case 'ac':
      return <Snowflake size={17} />;
    case 'curtain':
      return <Blinds size={17} />;
    case 'lock':
      return <Lock size={16} />;
    case 'sofa':
      return <Armchair size={17} />;
    case 'bed':
      return <BedDouble size={17} />;
    case 'table':
      return <Table2 size={17} />;
    case 'humidifier':
      return <Droplets size={17} />;
    default:
      return <Box size={16} />;
  }
}

function parseJsonFurniture(content: string): FurnitureItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('JSON 文件格式无效');
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).furniture)
      ? ((parsed as Record<string, unknown>).furniture as unknown[])
      : null;
  if (!list) throw new Error('JSON 需要是家具数组或包含 furniture 的户型对象');
  return list.map((item) => FurnitureItemSchema.parse(item));
}

interface EditDraft {
  name: string;
  roomId: string;
  position: [number, number, number];
  rotationDeg: number;
  dimensions: [number, number, number];
}

export const InventorySidebar: React.FC = () => {
  const workspaceMode = useThemeStore((state) => state.workspaceMode);
  const user = useAuthStore((state) => state.user);
  const canEdit = canEditFloorplan(user);

  const rooms = useFloorplanStore((state) => state.rooms);
  const furniture = useFloorplanStore((state) => state.furniture);
  const selectedFurnitureId = useFloorplanStore((state) => state.selectedFurnitureId);
  const selectedRoomId = useFloorplanStore((state) => state.selectedRoomId);
  const selectFurniture = useFloorplanStore((state) => state.selectFurniture);
  const selectRoom = useFloorplanStore((state) => state.selectRoom);
  const deleteFurnitureRemote = useFloorplanStore((state) => state.deleteFurnitureRemote);
  const createFurnitureRemote = useFloorplanStore((state) => state.createFurnitureRemote);
  const updateFurnitureRemote = useFloorplanStore((state) => state.updateFurnitureRemote);
  const importFurnitureContent = useFloorplanStore((state) => state.importFurnitureContent);
  const exportFurnitureContent = useFloorplanStore((state) => state.exportFurnitureContent);
  const resetToDefaultFloorplan = useFloorplanStore((state) => state.resetToDefaultFloorplan);

  const devicesById = useDeviceStore((state) => state.devicesById);
  const upsertDevice = useDeviceStore((state) => state.upsertDevice);
  const removeDevice = useDeviceStore((state) => state.removeDevice);
  const sendCommand = useDeviceStore((state) => state.sendCommand);

  const types = useDeviceTypeStore((state) => state.types);
  const loadTypes = useDeviceTypeStore((state) => state.loadTypes);
  const typeLoading = useDeviceTypeStore((state) => state.loading);
  const typeError = useDeviceTypeStore((state) => state.error);

  const roomFilter = selectedRoomId ?? 'all';
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [keyword, setKeyword] = useState<string>('');
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [showMoreMenu, setShowMoreMenu] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editingItem, setEditingItem] = useState<FurnitureItem | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newTypeCode, setNewTypeCode] = useState('');
  const [newRoomId, setNewRoomId] = useState('room-living');
  const [bindSmartDevice, setBindSmartDevice] = useState(true);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadTypes();
  }, [loadTypes]);

  useEffect(() => {
    if (newTypeCode || types.length === 0) return;
    setNewTypeCode(types[0].code);
  }, [types, newTypeCode]);

  useEffect(() => {
    if (rooms.length > 0 && !rooms.some((room) => room.id === newRoomId)) {
      setNewRoomId(rooms[0].id);
    }
  }, [rooms, newRoomId]);

  useEffect(() => {
    if (!showMoreMenu) return;
    const onOutside = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setShowMoreMenu(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [showMoreMenu]);

  const selectedType = useMemo(
    () => types.find((type) => type.code === newTypeCode) ?? types[0] ?? null,
    [types, newTypeCode]
  );

  const categoryOptions = useMemo(() => {
    const set = new Set<string>();
    types.forEach((type) => set.add(type.category));
    furniture.forEach((item) => set.add(item.category));
    if (set.size === 0) Object.keys(KNOWN_CATEGORY_LABELS).forEach((key) => set.add(key));
    return Array.from(set).sort((a, b) => categoryLabel(a, types).localeCompare(categoryLabel(b, types), 'zh-CN'));
  }, [types, furniture]);

  const visibleRooms = useMemo(() => {
    if (user?.role !== 'guest') return rooms;
    const allowed = user.allowedRooms ?? [];
    return rooms.filter((room) => allowed.length === 0 ? room.id === 'room-living' : allowed.includes(room.id));
  }, [rooms, user]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return furniture.filter((item) => {
      if (user?.role === 'guest' && !visibleRooms.some((room) => room.id === item.roomId)) return false;
      if (roomFilter !== 'all' && item.roomId !== roomFilter) return false;
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (q && !`${item.name} ${categoryLabel(item.category, types)} ${item.notes ?? ''}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [furniture, roomFilter, categoryFilter, keyword, types, user, visibleRooms]);

  const showFeedback = (message: string, isError = false) => {
    setFeedback(message);
    setFeedbackError(isError);
    window.setTimeout(() => setFeedback(null), 4500);
  };

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || !selectedType) return;
    const trimmed = newName.trim();
    if (!trimmed) return;
    setBusy(true);
    const suffix = Date.now().toString(36);
    const writableCapabilities = selectedType.capabilities.filter((capability) => capability.writable);
    const shouldCreateDevice = bindSmartDevice && writableCapabilities.length > 0;
    const deviceId = shouldCreateDevice ? `dev-${selectedType.code.replace(/[^a-z0-9_-]/gi, '-')}-${suffix}` : null;
    const room = rooms.find((item) => item.id === newRoomId);
    const defaultX = room ? (room.bounds.minX + room.bounds.maxX) / 2 : 0;
    const defaultZ = room ? (room.bounds.minZ + room.bounds.maxZ) / 2 : 0;
    const defaultY = selectedType.category === 'light' ? 2.25 : selectedType.category === 'ac' ? 2.0 : 0;
    const seedItem: FurnitureItem = {
      id: `__new-${suffix}`,
      name: trimmed,
      category: selectedType.category,
      roomId: newRoomId,
      deviceId,
      position: [defaultX, defaultY, defaultZ],
      rotationY: 0,
      dimensions: [...selectedType.defaultDimensions] as [number, number, number],
      notes: selectedType.description,
    };
    const position = room
      ? findOpenFurniturePosition(seedItem, furniture, room.bounds)
      : seedItem.position;

    let createdItem: FurnitureItem | null = null;
    try {
      createdItem = await createFurnitureRemote({
        ...seedItem,
        position,
      });
      if (deviceId && shouldCreateDevice) {
        try {
          await upsertDevice({
            deviceId,
            name: trimmed,
            deviceType: selectedType.name,
            roomId: newRoomId,
            online: true,
            stateVersion: 1,
            updatedAt: new Date().toISOString(),
            state: buildInitialStateFromCapabilities(selectedType.capabilities, selectedType.defaultState),
            capabilities: selectedType.capabilities,
            manualOverrides: [],
          });
        } catch (err) {
          await deleteFurnitureRemote(createdItem.id);
          throw err;
        }
      }
      showFeedback(`已添加「${trimmed}」${deviceId ? `并绑定 ${selectedType.name}` : ''}`);
      setNewName('');
      setShowAddForm(false);
    } catch (err) {
      showFeedback(toChineseErrorMessage(err, '添加设备或家具失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const content = await file.text();
      const format: 'json' | 'csv' = file.name.toLowerCase().endsWith('.csv') || (!file.name.toLowerCase().endsWith('.json') && !content.trim().startsWith('[') && !content.trim().startsWith('{')) ? 'csv' : 'json';
      const parsed = format === 'csv' ? parseFurnitureCsv(content) : parseJsonFurniture(content);
      await importFurnitureContent(content, format);
      showFeedback(`已导入 ${parsed.length} 件家具，并已从服务端刷新恢复`);
    } catch (err) {
      showFeedback(`导入未通过校验：${toChineseErrorMessage(err, '文件格式错误')}`, true);
    } finally {
      e.target.value = '';
      setShowMoreMenu(false);
      setBusy(false);
    }
  };

  const handleExport = async (format: 'json' | 'csv') => {
    try {
      const content = await exportFurnitureContent(format);
      downloadBlob(
        `lumina-home-items.${format}`,
        content,
        format === 'json' ? 'application/json' : 'text/csv;charset=utf-8'
      );
      showFeedback(`已从服务端导出 ${format.toUpperCase()} 清单`);
    } catch (err) {
      showFeedback(toChineseErrorMessage(err, '导出失败'), true);
    } finally {
      setShowMoreMenu(false);
    }
  };

  const openEdit = (item: FurnitureItem) => {
    if (!canEdit) return;
    setEditingItem(item);
    setEditDraft({
      name: item.name,
      roomId: item.roomId,
      position: [...item.position] as [number, number, number],
      rotationDeg: formatOrientationDegrees(item.rotationY),
      dimensions: [...item.dimensions] as [number, number, number],
    });
    setEditError(null);
  };

  const saveEdit = async () => {
    if (!editingItem || !editDraft || !canEdit) return;
    if (!editDraft.name.trim()) {
      setEditError('名称不能为空');
      return;
    }
    setBusy(true);
    setEditError(null);
    try {
      const saved = await updateFurnitureRemote(editingItem.id, {
        name: editDraft.name.trim(),
        roomId: editDraft.roomId,
        position: editDraft.position,
        rotationY: degreesToCanonicalRad(editDraft.rotationDeg),
        dimensions: editDraft.dimensions,
      });
      const boundDeviceId = saved.deviceId;
      if (boundDeviceId) {
        const device = devicesById[boundDeviceId];
        if (device) {
          await upsertDevice({ ...device, name: saved.name, roomId: saved.roomId });
        }
      }
      showFeedback(`已保存「${saved.name}」的名称、房间与空间参数`);
      setEditingItem(null);
      setEditDraft(null);
    } catch (err) {
      setEditError(toChineseErrorMessage(err, '保存家具编辑失败'));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (item: FurnitureItem) => {
    if (!canEdit) return;
    try {
      await deleteFurnitureRemote(item.id);
      if (item.deviceId) {
        await removeDevice(item.deviceId).catch(() => {});
      }
      showFeedback(`已删除「${item.name}」`);
    } catch (err) {
      showFeedback(toChineseErrorMessage(err, '删除失败'), true);
    }
  };

  const renderRightStatus = (item: FurnitureItem, device?: DeviceDTO) => {
    if (!device) return null;
    const roleAllowed = canControlDevice(user, device, item.category);

    if (item.category === 'light' || device.capabilities.some((cap) => cap.key === 'brightness' && cap.writable)) {
      const isOn = Boolean(device.state.power);
      return (
        <>
          {isOn && <span className="row-metric amber">{String(device.state.brightness ?? '--')}%</span>}
          {roleAllowed && (
            <button
              type="button"
              className={`mini-switch ${isOn ? 'on' : ''}`}
              aria-label={`${isOn ? '关闭' : '开启'}${item.name}`}
              title={`${isOn ? '关闭' : '开启'}${item.name}`}
              onClick={(e) => {
                e.stopPropagation();
                void sendCommand(device.deviceId, 'power', !isOn);
              }}
            >
              <span className="mini-switch-knob" />
            </button>
          )}
        </>
      );
    }

    if (item.category === 'ac') {
      const isOn = Boolean(device.state.power);
      return (
        <>
          {isOn && <span className="row-metric blue">{String(device.state.targetTemp ?? '--')}°C</span>}
          {roleAllowed && (
            <button
              type="button"
              className={`mini-switch ${isOn ? 'on-blue' : ''}`}
              aria-label={`${isOn ? '关闭' : '开启'}${item.name}`}
              title={`${isOn ? '关闭' : '开启'}${item.name}`}
              onClick={(e) => {
                e.stopPropagation();
                void sendCommand(device.deviceId, 'power', !isOn);
              }}
            >
              <span className="mini-switch-knob" />
            </button>
          )}
        </>
      );
    }

    if (item.category === 'curtain' || device.capabilities.some((cap) => cap.key === 'openness')) {
      const pct = Number(device.state.openness ?? 0);
      return <span className="row-metric">{pct === 0 ? '已闭合' : `开启 ${pct}%`}</span>;
    }

    if (item.category === 'humidifier' || device.capabilities.some((cap) => cap.key === 'targetHumidity')) {
      return <span className="row-metric blue">湿度 {String(device.state.targetHumidity ?? '--')}%</span>;
    }

    if (item.category === 'lock') {
      return <span className="row-metric">{device.state.locked ? '已上锁' : '已解锁'}</span>;
    }
    return null;
  };

  return (
    <aside className="surface-card sidebar-card">
      <div className="sidebar-head">
        <h2>全屋设备</h2>
        <div className="sidebar-head-actions" ref={moreRef}>
          {canEdit && (
            <button
              type="button"
              className={`ghost-icon-btn ${showAddForm ? 'active' : ''}`}
              disabled={!canEdit}
              onClick={() => setShowAddForm((v) => !v)}
              title="添加设备或家具"
              aria-label="添加设备或家具"
            >
              <Plus size={17} />
            </button>
          )}
          <button
            type="button"
            className={`ghost-icon-btn ${showMoreMenu || categoryFilter !== 'all' ? 'active' : ''}`}
            onClick={() => setShowMoreMenu((v) => !v)}
            title="筛选与导入导出菜单"
            aria-label="更多选项"
          >
            <MoreHorizontal size={17} />
          </button>

          {showMoreMenu && (
            <div className="more-dropdown" role="menu">
              <div className="more-filter-label">按类别筛选</div>
              <select
                className="more-select"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                aria-label="按设备或家具类别筛选"
              >
                <option value="all">全部类别</option>
                {categoryOptions.map((category) => (
                  <option key={category} value={category}>
                    {categoryLabel(category, types)}
                  </option>
                ))}
              </select>

              {canEdit && (
                <>
                  <div className="more-menu-divider" />
                  <button type="button" className="more-menu-item" disabled={busy} onClick={() => void handleExport('json')}>
                    <Download size={14} />
                    <span>导出 JSON 清单</span>
                  </button>
                  <button type="button" className="more-menu-item" disabled={busy} onClick={() => void handleExport('csv')}>
                    <Download size={14} />
                    <span>导出 CSV 表格</span>
                  </button>
                  <button type="button" className="more-menu-item" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                    <Upload size={14} />
                    <span>{busy ? '处理中...' : '导入 JSON / CSV'}</span>
                  </button>
                  <div className="more-menu-divider" />
                  {workspaceMode === 'control' && (
                    <button
                      type="button"
                      className="more-menu-item"
                      onClick={() => {
                        resetToDefaultFloorplan();
                        setShowMoreMenu(false);
                        showFeedback('已恢复默认户型（可按 ⌘Z 撤销）');
                      }}
                    >
                      <RotateCcw size={14} />
                      <span>恢复初始默认户型</span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.csv"
            style={{ display: 'none' }}
            onChange={handleImportFile}
          />
        </div>
      </div>

      {showAddForm && canEdit && (
        <form className="add-item-sheet" onSubmit={handleCreateItem}>
          <input
            className="sheet-input"
            type="text"
            placeholder="设备或家具名称（如：客厅加湿器）"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            required
          />
          <div className="type-library-label">家具库 / 后端设备类型</div>
          <div className="type-library-strip" aria-label="家具库设备类型">
            {types.map((type) => (
              <button
                key={type.code}
                type="button"
                className={`type-library-chip ${selectedType?.code === type.code ? 'active' : ''}`}
                onClick={() => setNewTypeCode(type.code)}
                title={`${type.name} · ${type.category}`}
              >
                {renderCategoryIcon(type.category, false)}
                <span>{type.name}</span>
              </button>
            ))}
            {typeLoading && <span className="type-library-hint">加载中...</span>}
          </div>
          {typeError && <div className="io-feedback error">{typeError}</div>}
          {selectedType && (
            <div className="type-capability-preview">
              {selectedType.capabilities.map((capability) => (
                <span key={capability.key}>{capability.label}</span>
              ))}
            </div>
          )}
          <div className="sheet-row-2">
            <select className="sheet-select" value={newRoomId} onChange={(e) => setNewRoomId(e.target.value)}>
              {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
            </select>
            <select className="sheet-select" value={newTypeCode} onChange={(e) => setNewTypeCode(e.target.value)}>
              {types.map((type) => (
                <option key={type.code} value={type.code}>{type.name}</option>
              ))}
            </select>
          </div>
          <label className="sheet-check">
            <input type="checkbox" checked={bindSmartDevice} onChange={(e) => setBindSmartDevice(e.target.checked)} />
            <span>关联智能设备控制能力</span>
          </label>
          <div className="sheet-actions">
            <button type="button" className="btn-text-subtle" onClick={() => setShowAddForm(false)}>取消</button>
            <button type="submit" className="btn-solid-dark" disabled={busy || !selectedType}>{busy ? '添加中...' : '添加'}</button>
          </div>
        </form>
      )}

      <div className="soft-search">
        <Search size={14} />
        <Input
          variant="borderless"
          allowClear
          aria-label="搜索设备或家具"
          placeholder="搜索名称、类别或备注..."
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>

      <div className="room-tabs-row" role="tablist" aria-label="房间筛选">
        <button type="button" role="tab" aria-selected={roomFilter === 'all'} className={`room-tab-btn ${roomFilter === 'all' ? 'active' : ''}`} onClick={() => selectRoom(null)}>全部</button>
        {visibleRooms.map((room) => (
          <button
            key={room.id}
            type="button"
            role="tab"
            aria-selected={roomFilter === room.id}
            className={`room-tab-btn ${roomFilter === room.id ? 'active' : ''}`}
            onClick={() => selectRoom(room.id)}
          >
            {room.name}
          </button>
        ))}
      </div>

      {categoryFilter !== 'all' && (
        <button type="button" className="active-filter-chip" onClick={() => setCategoryFilter('all')} title="点击清除类别筛选">
          <span>筛选：{categoryLabel(categoryFilter, types)}</span>
          <X size={12} />
        </button>
      )}

      {feedback && <div className={`io-feedback ${feedbackError ? 'error' : ''}`}>{feedback}</div>}

      <div className="device-rows">
        {filteredItems.map((item) => {
          const device = item.deviceId ? devicesById[item.deviceId] : undefined;
          const roomName = rooms.find((r) => r.id === item.roomId)?.name ?? '未归属房间';
          const isSelected = item.id === selectedFurnitureId;
          const isLightOn = Boolean(device?.state.power) && (item.category === 'light' || Boolean(device?.capabilities.some((cap) => cap.key === 'brightness')));
          const tone = isLightOn ? 'warm-selected' : item.category === 'ac' && device?.state.power ? 'cool-selected' : '';
          return (
            <div
              key={item.id}
              className={`device-row ${isSelected ? 'selected' : ''} ${tone}`}
              onClick={() => selectFurniture(item.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') selectFurniture(item.id);
              }}
            >
              <div className="device-row-left">
                <div className={`device-row-icon ${isLightOn ? 'active-amber' : item.category === 'ac' && device?.state.power ? 'active-blue' : ''}`}>
                  {renderCategoryIcon(item.category, isLightOn)}
                </div>
                <div className="device-row-titles">
                  <div className="device-row-name">{item.name}</div>
                  <div className="device-row-room">{roomName} · {categoryLabel(item.category, types)}</div>
                </div>
              </div>

              <div className="device-row-right">
                {renderRightStatus(item, device)}
                {device && !canControlDevice(user, device, item.category) && (
                  <span className="row-permission-chip" title="当前角色仅可操作客厅灯和窗帘">只读</span>
                )}
                {canEdit && (
                  <div className="row-edit-actions">
                    <button
                      type="button"
                      className="ghost-icon-btn row-action-btn"
                      title="编辑名称、房间与空间参数"
                      onClick={(e) => { e.stopPropagation(); openEdit(item); }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="ghost-icon-btn row-action-btn"
                      title="删除该项"
                      onClick={(e) => { e.stopPropagation(); void handleDelete(item); }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {filteredItems.length === 0 && <div className="empty-placeholder">暂无匹配的设备或家具</div>}
      </div>

      <Modal
        open={Boolean(editingItem && editDraft)}
        title={editingItem ? `编辑「${editingItem.name}」` : '编辑家具'}
        onCancel={() => { setEditingItem(null); setEditDraft(null); setEditError(null); }}
        onOk={() => void saveEdit()}
        confirmLoading={busy}
        okText="保存修改"
        cancelText="取消"
        width={560}
        destroyOnHidden
      >
        {editError && <div className="io-feedback error" style={{ marginBottom: 12 }}>{editError}</div>}
        {editDraft && (
          <div className="inventory-edit-form">
            <label>名称<Input value={editDraft.name} onChange={(event) => setEditDraft({ ...editDraft, name: event.target.value })} /></label>
            <label>所属房间
              <Select
                value={editDraft.roomId}
                style={{ width: '100%' }}
                options={rooms.map((room) => ({ value: room.id, label: room.name }))}
                onChange={(roomId) => setEditDraft({ ...editDraft, roomId })}
              />
            </label>
            <div className="inventory-edit-grid">
              {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                <label key={axis}>位置 {axis} (m)
                  <InputNumber
                    value={editDraft.position[idx]}
                    step={0.1}
                    onChange={(value) => setEditDraft({
                      ...editDraft,
                      position: editDraft.position.map((v, i) => (i === idx ? Number(value ?? v) : v)) as [number, number, number],
                    })}
                  />
                </label>
              ))}
            </div>
            <label>朝向 (°)
              <InputNumber value={editDraft.rotationDeg} step={15} onChange={(value) => setEditDraft({ ...editDraft, rotationDeg: Number(value ?? 0) })} />
            </label>
            <div className="inventory-edit-grid">
              {(['宽', '高', '深'] as const).map((label, idx) => (
                <label key={label}>尺寸 {label} (m)
                  <InputNumber
                    min={0.05}
                    step={0.05}
                    value={editDraft.dimensions[idx]}
                    onChange={(value) => setEditDraft({
                      ...editDraft,
                      dimensions: editDraft.dimensions.map((v, i) => (i === idx ? Math.max(0.05, Number(value ?? v)) : v)) as [number, number, number],
                    })}
                  />
                </label>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </aside>
  );
};

function categoryLabel(category: string, types: DeviceTypeDTO[]): string {
  return KNOWN_CATEGORY_LABELS[category] ?? types.find((type) => type.category === category)?.name ?? category;
}
