import React from 'react';
import { Box, Cpu, LayoutDashboard, Sparkles } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useNavigationStore, type WorkspaceView } from '../../stores/useNavigationStore';

const NAV_ITEMS: Array<{
  id: WorkspaceView;
  label: string;
  hint: string;
  Icon: LucideIcon;
}> = [
  { id: 'overview', label: '全屋总览', hint: '全屋健康、房间与快捷场景', Icon: LayoutDashboard },
  { id: 'spatial', label: '3D 空间', hint: '查看户型并控制设备', Icon: Box },
  { id: 'devices', label: '设备中心', hint: '筛选、定位与控制全部设备', Icon: Cpu },
  { id: 'insights', label: '自动化与洞察', hint: '场景执行、策略与习惯建议', Icon: Sparkles },
];

export const WorkspaceNavigation: React.FC = () => {
  const activeMode = useNavigationStore((state) => state.activeMode);
  const setActiveMode = useNavigationStore((state) => state.setActiveMode);

  return (
    <aside className="v2-nav-rail">
      <nav aria-label="主导航">
        <div className="v2-nav-heading">智能家居工作台</div>
        {NAV_ITEMS.map(({ id, label, hint, Icon }) => (
          <button
            key={id}
            type="button"
            className={`v2-nav-item ${activeMode === id ? 'active' : ''}`}
            aria-current={activeMode === id ? 'page' : undefined}
            aria-label={label}
            title={`${label} · ${hint}`}
            onClick={() => setActiveMode(id)}
          >
            <Icon size={18} aria-hidden />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </aside>
  );
};
