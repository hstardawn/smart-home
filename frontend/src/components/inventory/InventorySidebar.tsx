import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Armchair,
  BedDouble,
  Blinds,
  Box,
  Download,
  Lamp,
  Lightbulb,
  Lock,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  Snowflake,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { z } from 'zod';
import { useDeviceStore } from '../../stores/useDeviceStore';
import { useFloorplanStore } from '../../stores/useFloorplanStore';
import { useThemeStore } from '../../stores/useThemeStore';
import {
  FurnitureCategorySchema,
  FurnitureItemSchema,
  type DeviceDTO,
  type FurnitureCategory,
  type FurnitureItem,
} from '../../types/schema';

const CATEGORY_LABELS: Record<FurnitureCategory, string> = {
  light: '照明灯具',
  curtain: '电动窗帘',
  ac: '空调温控',
  sensor: '环境传感',
  lock: '智能门锁',
  sofa: '客厅沙发',
  table: '桌几书台',
  bed: '卧室床具',
  cabinet: '储物柜体',
  appliance: '生活家电',
  other: '其他物品',
};

const ImportArraySchema = z.array(FurnitureItemSchema);

function toCsv(items: FurnitureItem[]): string {
  const header = 'id,name,category,roomId,deviceId,x,y,z,rotationY,width,height,depth,notes';
  const rows = items.map((f) =>
    [
      f.id,
      `"${f.name.replaceAll('"', '""')}"`,
      f.category,
      f.roomId,
      f.deviceId ?? '',
      f.position[0],
      f.position[1],
      f.position[2],
      f.rotationY,
      f.dimensions[0],
      f.dimensions[1],
      f.dimensions[2],
      `"${(f.notes ?? '').replaceAll('"', '""')}"`,
    ].join(',')
  );
  return [header, ...rows].join('\n');
}

function parseCsv(text: string): FurnitureItem[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) throw new Error('CSV 内容为空或缺少数据行');

  const parsed: unknown[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(',').map((c) => c.replace(/^"|"$/g, '').trim());
    if (cols.length < 12) continue;
    parsed.push({
      id: cols[0] || `furn-csv-${Date.now()}-${i}`,
      name: cols[1] || `导入物品 ${i}`,
      category: FurnitureCategorySchema.safeParse(cols[2]).success ? cols[2] : 'other',
      roomId: cols[3] || 'room-living',
      deviceId: cols[4] ? cols[4] : null,
      position: [Number(cols[5]), Number(cols[6]), Number(cols[7])],
      rotationY: Number(cols[8]),
      dimensions: [Number(cols[9]) || 0.8, Number(cols[10]) || 0.8, Number(cols[11]) || 0.8],
      notes: cols[12] || undefined,
    });
  }
  return ImportArraySchema.parse(parsed);
}

function downloadBlob(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function renderCategoryIcon(category: FurnitureCategory, isLightOn: boolean) {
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
    default:
      return <Box size={16} />;
  }
}

export const InventorySidebar: React.FC = () => {
  const workspaceMode = useThemeStore((s) => s.workspaceMode);

  const rooms = useFloorplanStore((s) => s.rooms);
  const furniture = useFloorplanStore((s) => s.furniture);
  const selectedFurnitureId = useFloorplanStore((s) => s.selectedFurnitureId);
  const selectFurniture = useFloorplanStore((s) => s.selectFurniture);
  const addFurniture = useFloorplanStore((s) => s.addFurniture);
  const deleteFurniture = useFloorplanStore((s) => s.deleteFurniture);
  const importFurnitureBatch = useFloorplanStore((s) => s.importFurnitureBatch);
  const resetToDefaultFloorplan = useFloorplanStore((s) => s.resetToDefaultFloorplan);

  const devicesById = useDeviceStore((s) => s.devicesById);
  const upsertDevice = useDeviceStore((s) => s.upsertDevice);
  const sendCommand = useDeviceStore((s) => s.sendCommand);

  const [roomFilter, setRoomFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [keyword, setKeyword] = useState<string>('');
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [showMoreMenu, setShowMoreMenu] = useState<boolean>(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState<FurnitureCategory>('light');
  const [newRoomId, setNewRoomId] = useState('room-living');
  const [bindSmartDevice, setBindSmartDevice] = useState(true);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showMoreMenu) return;
    const onOutside = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [showMoreMenu]);

  const filteredItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return furniture.filter((item) => {
      if (roomFilter !== 'all' && item.roomId !== roomFilter) return false;
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (q && !item.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [furniture, roomFilter, categoryFilter, keyword]);

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;

    const idSuffix = Date.now().toString(36);
    const isSmart = bindSmartDevice && ['light', 'curtain', 'ac', 'lock', 'sensor'].includes(newCategory);
    const deviceId = isSmart ? `dev-${newCategory}-${idSuffix}` : null;

    if (deviceId) {
      await upsertDevice({
        deviceId,
        name: trimmed,
        deviceType: CATEGORY_LABELS[newCategory],
        roomId: newRoomId,
        online: true,
        stateVersion: 1,
        updatedAt: new Date().toISOString(),
        state:
          newCategory === 'light'
            ? { power: true, brightness: 75, colorTemp: 4000 }
            : newCategory === 'curtain'
              ? { openness: 50 }
              : newCategory === 'ac'
                ? { power: true, targetTemp: 26, mode: 'cool' }
                : newCategory === 'lock'
                  ? { locked: true }
                  : { status: '正常' },
        capabilities:
          newCategory === 'light'
            ? [
                { key: 'power', label: '电源开关', type: 'boolean', writable: true },
                { key: 'brightness', label: '亮度', type: 'range', min: 1, max: 100, step: 1, unit: '%', writable: true },
                { key: 'colorTemp', label: '色温', type: 'range', min: 2700, max: 6500, step: 100, unit: 'K', writable: true },
              ]
            : newCategory === 'curtain'
              ? [{ key: 'openness', label: '开合幅度', type: 'range', min: 0, max: 100, step: 5, unit: '%', writable: true }]
              : newCategory === 'ac'
                ? [
                    { key: 'power', label: '电源开关', type: 'boolean', writable: true },
                    { key: 'targetTemp', label: '目标温度', type: 'range', min: 16, max: 30, step: 0.5, unit: '°C', writable: true },
                    {
                      key: 'mode',
                      label: '运行模式',
                      type: 'enum',
                      writable: true,
                      options: [
                        { value: 'cool', label: '制冷' },
                        { value: 'heat', label: '制热' },
                        { value: 'dry', label: '除湿' },
                        { value: 'fan', label: '送风' },
                      ],
                    },
                  ]
                : newCategory === 'lock'
                  ? [{ key: 'locked', label: '门锁上锁', type: 'boolean', writable: true }]
                  : [{ key: 'status', label: '状态', type: 'readonly', writable: false }],
        manualOverrides: [],
      });
    }

    const defaultDims: [number, number, number] =
      newCategory === 'light'
        ? [0.64, 0.22, 0.64]
        : newCategory === 'curtain'
          ? [2.6, 2.3, 0.14]
          : newCategory === 'ac'
            ? [1.0, 0.3, 0.24]
            : [1.1, 0.72, 0.72];

    const defaultY = newCategory === 'light' ? 2.25 : newCategory === 'ac' ? 2.0 : 0;
    const defaultX = newRoomId === 'room-living' ? -1.4 : 2.5;
    const defaultZ = newRoomId === 'room-study' ? -1.8 : 0.8;

    addFurniture({
      name: trimmed,
      category: newCategory,
      roomId: newRoomId,
      deviceId,
      position: [defaultX, defaultY, defaultZ],
      rotationY: 0,
      dimensions: defaultDims,
    });

    setNewName('');
    setShowAddForm(false);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      const imported = file.name.endsWith('.csv')
        ? parseCsv(content)
        : ImportArraySchema.parse(JSON.parse(content));
      importFurnitureBatch(imported);
      setImportFeedback(`已导入 ${imported.length} 件设备与家具`);
      window.setTimeout(() => setImportFeedback(null), 3200);
    } catch (err) {
      setImportFeedback(`导入未通过校验：${err instanceof Error ? err.message : '格式错误'}`);
    } finally {
      e.target.value = '';
      setShowMoreMenu(false);
    }
  };

  const renderRightStatus = (item: FurnitureItem, device?: DeviceDTO) => {
    if (!device) return null;

    if (item.category === 'light') {
      const isOn = Boolean(device.state.power);
      return (
        <>
          {isOn && <span className="row-metric amber">{device.state.brightness}%</span>}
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
        </>
      );
    }

    if (item.category === 'ac') {
      const isOn = Boolean(device.state.power);
      return (
        <>
          {isOn && <span className="row-metric blue">{device.state.targetTemp}°C</span>}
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
        </>
      );
    }

    if (item.category === 'curtain') {
      const pct = Number(device.state.openness ?? 0);
      return <span className="row-metric">{pct === 0 ? '已闭合' : `开启 ${pct}%`}</span>;
    }

    if (item.category === 'lock') {
      return <span className="row-metric">{device.state.locked ? '已上锁' : '已解锁'}</span>;
    }

    return null;
  };

  return (
    <aside className="surface-card sidebar-card">
      {/* Header: Title + Add + More Menu (tucking away Import/Export & Category filter) */}
      <div className="sidebar-head">
        <h2>全屋设备</h2>
        <div className="sidebar-head-actions" ref={moreRef}>
          <button
            type="button"
            className={`ghost-icon-btn ${showAddForm ? 'active' : ''}`}
            onClick={() => setShowAddForm((v) => !v)}
            title="添加设备或家具"
            aria-label="添加设备或家具"
          >
            <Plus size={17} />
          </button>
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
                {(Object.keys(CATEGORY_LABELS) as FurnitureCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>

              <div className="more-menu-divider" />

              <button
                type="button"
                className="more-menu-item"
                onClick={() => {
                  downloadBlob('lumina-home-items.json', JSON.stringify(furniture, null, 2), 'application/json');
                  setShowMoreMenu(false);
                }}
              >
                <Download size={14} />
                <span>导出 JSON 清单</span>
              </button>
              <button
                type="button"
                className="more-menu-item"
                onClick={() => {
                  downloadBlob('lumina-home-items.csv', toCsv(furniture), 'text/csv;charset=utf-8');
                  setShowMoreMenu(false);
                }}
              >
                <Download size={14} />
                <span>导出 CSV 表格</span>
              </button>
              <button
                type="button"
                className="more-menu-item"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} />
                <span>导入 JSON / CSV</span>
              </button>

              <div className="more-menu-divider" />

              <button
                type="button"
                className="more-menu-item"
                onClick={() => {
                  resetToDefaultFloorplan();
                  setShowMoreMenu(false);
                  setImportFeedback('已恢复默认户型（可按 ⌘Z 撤销）');
                  window.setTimeout(() => setImportFeedback(null), 2800);
                }}
              >
                <RotateCcw size={14} />
                <span>恢复初始默认户型</span>
              </button>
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

      {/* Inline Add Sheet */}
      {showAddForm && (
        <form className="add-item-sheet" onSubmit={handleCreateItem}>
          <input
            className="sheet-input"
            type="text"
            placeholder="设备或家具名称（如：落地阅读灯）"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            required
          />
          <div className="sheet-row-2">
            <select
              className="sheet-select"
              value={newRoomId}
              onChange={(e) => setNewRoomId(e.target.value)}
            >
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <select
              className="sheet-select"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as FurnitureCategory)}
            >
              {(Object.keys(CATEGORY_LABELS) as FurnitureCategory[]).map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
          </div>
          <label className="sheet-check">
            <input
              type="checkbox"
              checked={bindSmartDevice}
              onChange={(e) => setBindSmartDevice(e.target.checked)}
            />
            <span>关联智能设备控制能力</span>
          </label>
          <div className="sheet-actions">
            <button type="button" className="btn-text-subtle" onClick={() => setShowAddForm(false)}>
              取消
            </button>
            <button type="submit" className="btn-solid-dark">
              添加
            </button>
          </div>
        </form>
      )}

      {/* Clean Search Input */}
      <div className="soft-search">
        <Search size={14} />
        <input
          type="text"
          placeholder="搜索设备或家具..."
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </div>

      {/* Horizontal Room Tabs (全部 / 客厅 / 主卧 / 书房) */}
      <div className="room-tabs-row" role="tablist" aria-label="房间筛选">
        <button
          type="button"
          role="tab"
          aria-selected={roomFilter === 'all'}
          className={`room-tab-btn ${roomFilter === 'all' ? 'active' : ''}`}
          onClick={() => setRoomFilter('all')}
        >
          全部
        </button>
        {rooms.map((room) => (
          <button
            key={room.id}
            type="button"
            role="tab"
            aria-selected={roomFilter === room.id}
            className={`room-tab-btn ${roomFilter === room.id ? 'active' : ''}`}
            onClick={() => setRoomFilter(room.id)}
          >
            {room.name}
          </button>
        ))}
      </div>

      {categoryFilter !== 'all' && (
        <button
          type="button"
          className="active-filter-chip"
          onClick={() => setCategoryFilter('all')}
          title="点击清除类别筛选"
        >
          <span>筛选：{CATEGORY_LABELS[categoryFilter as FurnitureCategory]}</span>
          <X size={12} />
        </button>
      )}

      {importFeedback && <div className="io-feedback">{importFeedback}</div>}

      {/* Breathing Device & Furniture Rows */}
      <div className="device-rows">
        {filteredItems.map((item) => {
          const device = item.deviceId ? devicesById[item.deviceId] : undefined;
          const roomName =
            item.category === 'lock'
              ? '玄关'
              : rooms.find((r) => r.id === item.roomId)?.name ?? '全屋';
          const isSelected = item.id === selectedFurnitureId;

          const isLightOn = item.category === 'light' && Boolean(device?.state.power);
          const isAcOn = item.category === 'ac' && Boolean(device?.state.power);

          const iconToneClass = isLightOn ? 'active-amber' : isAcOn ? 'active-blue' : '';
          const selectedToneClass = isSelected
            ? isLightOn
              ? 'warm-selected'
              : isAcOn
                ? 'cool-selected'
                : ''
            : '';

          return (
            <div
              key={item.id}
              className={`device-row ${isSelected ? 'selected' : ''} ${selectedToneClass}`}
              onClick={() => selectFurniture(item.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') selectFurniture(item.id);
              }}
            >
              <div className="device-row-left">
                <div className={`device-row-icon ${iconToneClass}`}>
                  {renderCategoryIcon(item.category, isLightOn)}
                </div>
                <div className="device-row-titles">
                  <div className="device-row-name">{item.name}</div>
                  <div className="device-row-room">{roomName}</div>
                </div>
              </div>

              <div className="device-row-right">
                {renderRightStatus(item, device)}
                {workspaceMode === 'edit_floorplan' && (
                  <button
                    type="button"
                    className="ghost-icon-btn"
                    title="移除该项"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteFurniture(item.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {filteredItems.length === 0 && (
          <div className="empty-placeholder">暂无匹配的设备或家具</div>
        )}
      </div>
    </aside>
  );
};
