import { create } from 'zustand';
import { apiClient } from '../services/apiClient';
import { toChineseErrorMessage } from '../utils/error';
import type {
  AutomationRule,
  EnvironmentEvaluation,
  EnvironmentReading,
  EnvironmentReadingInput,
  SceneDTO,
  SceneExecution,
  SceneTriggerResponse,
  StrategyConfig,
  WsEnvUpdatedMessage,
  WsSceneProgressMessage,
} from '../types/schema';

interface HomeManagementState {
  environment: EnvironmentReading[];
  evaluation: EnvironmentEvaluation | null;
  configs: StrategyConfig;
  scenes: SceneDTO[];
  automations: AutomationRule[];
  sceneProgressByExecution: Record<string, SceneExecution>;
  activeExecutionId: string | null;
  sceneNotice: string | null;
  loadingEnvironment: boolean;
  loadingConfigs: boolean;
  loadingScenes: boolean;
  loadingAutomations: boolean;
  error: string | null;

  loadEnvironment: () => Promise<void>;
  saveEnvironment: (roomId: string, input: EnvironmentReadingInput) => Promise<EnvironmentReading>;
  evaluateEnvironment: (payload?: Record<string, unknown>) => Promise<EnvironmentEvaluation>;
  loadConfigs: () => Promise<void>;
  saveConfigs: (config: StrategyConfig) => Promise<StrategyConfig>;
  loadScenes: () => Promise<void>;
  createScene: (scene: Omit<SceneDTO, 'sceneId'> & { sceneId?: string }) => Promise<SceneDTO>;
  updateScene: (sceneId: string, scene: Partial<SceneDTO>) => Promise<SceneDTO>;
  deleteScene: (sceneId: string) => Promise<void>;
  triggerScene: (
    sceneId: string,
    environment?: { season: string; indoorTemp?: number; outdoorTemp: number; humidity: number }
  ) => Promise<SceneTriggerResponse>;
  refreshSceneExecution: (executionId: string) => Promise<void>;
  loadAutomations: () => Promise<void>;
  createAutomation: (rule: Omit<AutomationRule, 'id'> & { id?: string }) => Promise<AutomationRule>;
  updateAutomation: (id: string, rule: Partial<AutomationRule>) => Promise<AutomationRule>;
  deleteAutomation: (id: string) => Promise<void>;
  ingestSceneProgress: (message: WsSceneProgressMessage) => void;
  ingestEnvUpdated: (message: WsEnvUpdatedMessage) => void;
}

const terminalSceneStatuses = new Set(['SUCCEEDED', 'FAILED', 'PARTIAL', 'COMPLETED', 'CANCELLED']);

export const useHomeManagementStore = create<HomeManagementState>((set) => ({
  environment: [],
  evaluation: null,
  configs: {},
  scenes: [],
  automations: [],
  sceneProgressByExecution: {},
  activeExecutionId: null,
  sceneNotice: null,
  loadingEnvironment: false,
  loadingConfigs: false,
  loadingScenes: false,
  loadingAutomations: false,
  error: null,

  async loadEnvironment() {
    set({ loadingEnvironment: true, error: null });
    try {
      const environment = await apiClient.getLatestEnvironment();
      set({ environment, loadingEnvironment: false });
    } catch (err) {
      set({ loadingEnvironment: false, error: toChineseErrorMessage(err, '加载环境数据失败') });
    }
  },

  async saveEnvironment(roomId, input) {
    try {
      const saved = await apiClient.updateEnvironment(roomId, input);
      set((state) => {
        const exists = state.environment.some((item) => item.roomId === roomId);
        return {
          environment: exists
            ? state.environment.map((item) => (item.roomId === roomId ? saved : item))
            : [...state.environment, saved],
          error: null,
        };
      });
      return saved;
    } catch (err) {
      const message = toChineseErrorMessage(err, '保存房间环境失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async evaluateEnvironment(payload) {
    try {
      const evaluation = await apiClient.evaluateEnvironment(payload);
      set({ evaluation, error: null });
      return evaluation;
    } catch (err) {
      const message = toChineseErrorMessage(err, '环境策略评估失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async loadConfigs() {
    set({ loadingConfigs: true, error: null });
    try {
      const configs = await apiClient.getStrategyConfigs();
      set({ configs, loadingConfigs: false });
    } catch (err) {
      set({ loadingConfigs: false, error: toChineseErrorMessage(err, '加载策略阈值失败') });
    }
  },

  async saveConfigs(config) {
    try {
      const saved = await apiClient.updateStrategyConfigs(config);
      set({ configs: saved, error: null });
      return saved;
    } catch (err) {
      const message = toChineseErrorMessage(err, '保存策略阈值失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async loadScenes() {
    set({ loadingScenes: true, error: null });
    try {
      const scenes = await apiClient.listScenes();
      set({ scenes, loadingScenes: false });
    } catch (err) {
      set({ loadingScenes: false, error: toChineseErrorMessage(err, '加载场景规则失败') });
    }
  },

  async createScene(scene) {
    try {
      const created = await apiClient.createScene(scene);
      set((state) => ({ scenes: [...state.scenes.filter((item) => item.sceneId !== created.sceneId), created], error: null }));
      return created;
    } catch (err) {
      const message = toChineseErrorMessage(err, '新建场景失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async updateScene(sceneId, scene) {
    try {
      const updated = await apiClient.updateScene(sceneId, scene);
      set((state) => ({
        scenes: state.scenes.map((item) => (item.sceneId === sceneId ? updated : item)),
        error: null,
      }));
      return updated;
    } catch (err) {
      const message = toChineseErrorMessage(err, '更新场景失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async deleteScene(sceneId) {
    try {
      await apiClient.deleteScene(sceneId);
      set((state) => ({ scenes: state.scenes.filter((item) => item.sceneId !== sceneId), error: null }));
    } catch (err) {
      const message = toChineseErrorMessage(err, '删除场景失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async triggerScene(sceneId, environment) {
    try {
      const result = await apiClient.triggerScene(sceneId, environment);
      const progress: SceneExecution = {
        executionId: result.executionId,
        sceneId: result.sceneId,
        status: result.status,
        progress: result.progress ?? (terminalSceneStatuses.has(result.status.toUpperCase()) ? 100 : 0),
        totalActions: result.totalActions,
        currentActionIndex: result.currentActionIndex,
        currentAction: result.currentAction,
        reason: result.reason,
        explanation: result.explanation,
        failures: result.failures,
        startedAt: result.startedAt,
        finishedAt: result.finishedAt,
      };
      set((state) => ({
        sceneProgressByExecution: { ...state.sceneProgressByExecution, [progress.executionId]: progress },
        activeExecutionId: progress.executionId,
        sceneNotice: progress.reason ?? progress.explanation ?? `场景「${sceneId}」已开始执行`,
        error: null,
      }));
      return result;
    } catch (err) {
      const message = toChineseErrorMessage(err, '场景触发失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async refreshSceneExecution(executionId) {
    try {
      const execution = await apiClient.getSceneExecution(executionId);
      set((state) => ({
        sceneProgressByExecution: { ...state.sceneProgressByExecution, [executionId]: execution },
        activeExecutionId: executionId,
      }));
    } catch (err) {
      set({ error: toChineseErrorMessage(err, '刷新场景执行进度失败') });
    }
  },

  async loadAutomations() {
    set({ loadingAutomations: true, error: null });
    try {
      const automations = await apiClient.listAutomations();
      set({ automations, loadingAutomations: false });
    } catch (err) {
      set({ loadingAutomations: false, error: toChineseErrorMessage(err, '加载自动化规则失败') });
    }
  },

  async createAutomation(rule) {
    try {
      const created = await apiClient.createAutomation(rule);
      set((state) => ({ automations: [...state.automations, created], error: null }));
      return created;
    } catch (err) {
      const message = toChineseErrorMessage(err, '新建自动化规则失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async updateAutomation(id, rule) {
    try {
      const updated = await apiClient.updateAutomation(id, rule);
      set((state) => ({
        automations: state.automations.map((item) => (item.id === id ? updated : item)),
        error: null,
      }));
      return updated;
    } catch (err) {
      const message = toChineseErrorMessage(err, '更新自动化规则失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  async deleteAutomation(id) {
    try {
      await apiClient.deleteAutomation(id);
      set((state) => ({ automations: state.automations.filter((item) => item.id !== id), error: null }));
    } catch (err) {
      const message = toChineseErrorMessage(err, '删除自动化规则失败');
      set({ error: message });
      throw new Error(message);
    }
  },

  ingestSceneProgress(message) {
    set((state) => {
      const existing = state.sceneProgressByExecution[message.executionId];
      const next: SceneExecution = {
        executionId: message.executionId,
        sceneId: message.sceneId,
        status: message.status,
        progress: message.progress ?? existing?.progress,
        currentActionIndex: message.currentActionIndex ?? existing?.currentActionIndex,
        totalActions: message.totalActions ?? existing?.totalActions,
        currentAction: message.currentAction ?? existing?.currentAction,
        explanation: message.explanation ?? existing?.explanation,
        reason: message.reason ?? existing?.reason,
        failures: message.failures ?? existing?.failures,
        startedAt: existing?.startedAt,
        finishedAt: terminalSceneStatuses.has(message.status.toUpperCase())
          ? new Date().toISOString()
          : existing?.finishedAt,
      };
      return {
        sceneProgressByExecution: { ...state.sceneProgressByExecution, [message.executionId]: next },
        activeExecutionId: message.executionId,
        sceneNotice: next.reason ?? next.explanation ?? state.sceneNotice,
      };
    });
  },

  ingestEnvUpdated(message) {
    set((state) => {
      if (message.readings && message.readings.length > 0) {
        return { environment: message.readings };
      }
      if (message.reading) {
        const exists = state.environment.some((item) => item.roomId === message.reading!.roomId);
        return {
          environment: exists
            ? state.environment.map((item) => (item.roomId === message.reading!.roomId ? message.reading! : item))
            : [...state.environment, message.reading],
        };
      }
      return {};
    });
  },
}));

export function activeSceneProgress(): SceneExecution | null {
  const state = useHomeManagementStore.getState();
  return state.activeExecutionId ? state.sceneProgressByExecution[state.activeExecutionId] ?? null : null;
}

export function sceneProgressTerminal(status: string): boolean {
  return terminalSceneStatuses.has(status.toUpperCase());
}

