import React, { useEffect } from 'react';
import { AssistantPanel } from './components/assistant/AssistantPanel';
import { DeviceControlPanel } from './components/control/DeviceControlPanel';
import { InventorySidebar } from './components/inventory/InventorySidebar';
import { PocVerificationBar } from './components/poc/PocVerificationBar';
import { Home3DViewport } from './components/scene/Home3DViewport';
import { deviceWsClient } from './services/wsClient';
import { useFloorplanStore } from './stores/useFloorplanStore';

export const App: React.FC = () => {
  const loadFloorplan = useFloorplanStore((s) => s.loadFloorplan);

  useEffect(() => {
    void loadFloorplan();
    deviceWsClient.start();
    return () => {
      deviceWsClient.stop();
    };
  }, [loadFloorplan]);

  return (
    <div className="app-shell">
      <PocVerificationBar />
      <main className="home-workspace">
        <InventorySidebar />
        <section className="center-stage" aria-label="3D 居家空间视图">
          <Home3DViewport />
        </section>
        <aside className="right-column">
          <DeviceControlPanel />
          <AssistantPanel />
        </aside>
      </main>
    </div>
  );
};

export default App;
