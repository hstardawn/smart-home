import { Drawer } from 'antd';
import React, { useEffect } from 'react';
import { Menu, SlidersHorizontal } from 'lucide-react';
import { AssistantPanel } from '../assistant/AssistantPanel';
import { DeviceControlPanel } from '../control/DeviceControlPanel';
import { InventorySidebar } from '../inventory/InventorySidebar';
import { Home3DViewport } from '../scene/Home3DViewport';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { useCompactWorkspace } from '../layout/useCompactWorkspace';

export const SpatialWorkspace: React.FC<{ canAssistant: boolean }> = ({ canAssistant }) => {
  const compact = useCompactWorkspace();
  const inventoryOpen = useNavigationStore((state) => state.spatialInventoryOpen);
  const inspectorOpen = useNavigationStore((state) => state.spatialInspectorOpen);
  const setInventoryOpen = useNavigationStore((state) => state.setSpatialInventoryOpen);
  const setInspectorOpen = useNavigationStore((state) => state.setSpatialInspectorOpen);

  useEffect(() => {
    if (!compact) {
      setInventoryOpen(false);
      setInspectorOpen(false);
    }
  }, [compact, setInventoryOpen, setInspectorOpen]);

  const panelWidth = 'min(368px, calc(100vw - 48px))';

  return (
    <div className={`home-workspace spatial-workspace ${compact ? 'is-compact' : ''}`}>
      {!compact && <InventorySidebar />}

      <section className="center-stage" aria-label="3D 居家空间视图">
        {compact && (
          <div className="v2-spatial-toolbar" role="toolbar" aria-label="空间面板">
            <button
              type="button"
              className="v2-floating-btn"
              aria-haspopup="dialog"
              onClick={() => setInventoryOpen(true)}
            >
              <Menu size={16} aria-hidden />
              设备列表
            </button>
            <button
              type="button"
              className="v2-floating-btn"
              aria-haspopup="dialog"
              onClick={() => setInspectorOpen(true)}
            >
              <SlidersHorizontal size={16} aria-hidden />
              控制面板
            </button>
          </div>
        )}
        <Home3DViewport />
      </section>

      {!compact && (
        <aside className={`right-column ${canAssistant ? '' : 'single-card'}`}>
          <DeviceControlPanel />
          {canAssistant && <AssistantPanel />}
        </aside>
      )}

      {compact && (
        <>
          <Drawer
            open={inventoryOpen}
            placement="left"
            width={panelWidth}
            title="全屋设备"
            onClose={() => setInventoryOpen(false)}
            rootClassName="v2-panel-drawer"
            destroyOnHidden
          >
            <InventorySidebar />
          </Drawer>
          <Drawer
            open={inspectorOpen}
            placement="right"
            width={panelWidth}
            title="设备控制"
            onClose={() => setInspectorOpen(false)}
            rootClassName="v2-panel-drawer"
            destroyOnHidden
          >
            <div className={`right-column v2-drawer-column ${canAssistant ? '' : 'single-card'}`}>
              <DeviceControlPanel />
              {canAssistant && <AssistantPanel />}
            </div>
          </Drawer>
        </>
      )}
    </div>
  );
};
