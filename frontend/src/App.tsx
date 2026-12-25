import { ConfigProvider, Spin, theme } from 'antd';
import React, { useEffect } from 'react';
import { LoginPage } from './components/auth/LoginPage';
import { OverviewDashboard } from './components/dashboard/OverviewDashboard';
import { WorkspaceNavigation } from './components/layout/WorkspaceNavigation';
import { ManagementCenter } from './components/management/ManagementCenter';
import { PocVerificationBar } from './components/poc/PocVerificationBar';
import { DeviceCenter } from './components/workspace/DeviceCenter';
import { InsightsCenter } from './components/workspace/InsightsCenter';
import { SpatialWorkspace } from './components/workspace/SpatialWorkspace';
import { deviceWsClient } from './services/wsClient';
import { canManageSystem, canUseAssistant, useAuthStore } from './stores/useAuthStore';
import { useDeviceTypeStore } from './stores/useDeviceTypeStore';
import { useFloorplanStore } from './stores/useFloorplanStore';
import { useHomeManagementStore } from './stores/useHomeManagementStore';
import { useNavigationStore } from './stores/useNavigationStore';
import { useThemeStore } from './stores/useThemeStore';

export const App: React.FC = () => {
  const night = useThemeStore((s) => s.theme === 'night');
  const user = useAuthStore((s) => s.user);
  const initialized = useAuthStore((s) => s.initialized);
  const initializeAuth = useAuthStore((s) => s.initialize);
  const loadFloorplan = useFloorplanStore((s) => s.loadFloorplan);
  const loadTypes = useDeviceTypeStore((s) => s.loadTypes);
  const loadEnvironment = useHomeManagementStore((s) => s.loadEnvironment);
  const loadScenes = useHomeManagementStore((s) => s.loadScenes);
  const loadConfigs = useHomeManagementStore((s) => s.loadConfigs);
  const loadAutomations = useHomeManagementStore((s) => s.loadAutomations);
  const loadSuggestions = useHomeManagementStore((s) => s.loadSuggestions);
  const activeMode = useNavigationStore((s) => s.activeMode);

  useEffect(() => {
    void initializeAuth();
  }, [initializeAuth]);

  const canAssistant = canUseAssistant(user);
  const canManage = canManageSystem(user);

  useEffect(() => {
    if (!user) return;
    void loadTypes();
    void loadFloorplan();
    void loadEnvironment();
    void loadConfigs();
    if (canAssistant) {
      void loadScenes();
      void loadAutomations();
      void loadSuggestions();
    }
    deviceWsClient.start();
    return () => {
      deviceWsClient.stop();
    };
  }, [
    user?.username,
    user?.role,
    canAssistant,
    loadFloorplan,
    loadTypes,
    loadEnvironment,
    loadScenes,
    loadConfigs,
    loadAutomations,
    loadSuggestions,
  ]);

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
        <div className="app-shell workspace-v2-root">
          <PocVerificationBar />
          <div className="v2-workspace-body">
            <WorkspaceNavigation />
            <main className="v2-workspace-main" aria-label="LuminaHome 工作台">
              {activeMode === 'overview' && <OverviewDashboard />}
              {activeMode === 'spatial' && <SpatialWorkspace canAssistant={canAssistant} />}
              {activeMode === 'devices' && <DeviceCenter />}
              {activeMode === 'insights' && <InsightsCenter />}
            </main>
          </div>
          {canManage && <ManagementCenter />}
        </div>
      )}
    </ConfigProvider>
  );
};

export default App;
