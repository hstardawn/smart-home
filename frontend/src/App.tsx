import { ConfigProvider, Spin, theme } from 'antd';
import React, { useEffect } from 'react';
import { AssistantPanel } from './components/assistant/AssistantPanel';
import { LoginPage } from './components/auth/LoginPage';
import { DeviceControlPanel } from './components/control/DeviceControlPanel';
import { InventorySidebar } from './components/inventory/InventorySidebar';
import { ManagementCenter } from './components/management/ManagementCenter';
import { PocVerificationBar } from './components/poc/PocVerificationBar';
import { Home3DViewport } from './components/scene/Home3DViewport';
import { deviceWsClient } from './services/wsClient';
import { canManageSystem, canUseAssistant, useAuthStore } from './stores/useAuthStore';
import { useDeviceTypeStore } from './stores/useDeviceTypeStore';
import { useFloorplanStore } from './stores/useFloorplanStore';
import { useThemeStore } from './stores/useThemeStore';

export const App: React.FC = () => {
  const night = useThemeStore((s) => s.theme === 'night');
  const user = useAuthStore((s) => s.user);
  const initialized = useAuthStore((s) => s.initialized);
  const initializeAuth = useAuthStore((s) => s.initialize);
  const loadFloorplan = useFloorplanStore((s) => s.loadFloorplan);
  const loadTypes = useDeviceTypeStore((s) => s.loadTypes);

  useEffect(() => {
    void initializeAuth();
  }, [initializeAuth]);

  useEffect(() => {
    if (!user) return;
    void loadTypes();
    void loadFloorplan();
    deviceWsClient.start();
    return () => {
      deviceWsClient.stop();
    };
  }, [user?.username, user?.role, loadFloorplan, loadTypes]);

  const canAssistant = canUseAssistant(user);
  const canManage = canManageSystem(user);

  return (
    <ConfigProvider
      theme={{
        algorithm: night ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: { colorPrimary: '#3978ce', borderRadius: 10 },
      }}
    >
      {!initialized ? (
        <div className="app-loading-screen">
          <Spin size="large" />
          <span>正在校验登录状态...</span>
        </div>
      ) : !user ? (
        <LoginPage />
      ) : (
        <div className="app-shell">
          <PocVerificationBar />
          <main className="home-workspace">
            <InventorySidebar />
            <section className="center-stage" aria-label="3D 居家空间视图">
              <Home3DViewport />
            </section>
            <aside className={`right-column ${canAssistant ? '' : 'single-card'}`}>
              <DeviceControlPanel />
              {canAssistant && <AssistantPanel />}
            </aside>
          </main>
          {canManage && <ManagementCenter />}
        </div>
      )}
    </ConfigProvider>
  );
};

export default App;
