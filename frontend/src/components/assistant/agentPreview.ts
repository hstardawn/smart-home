import type { AgentToolCall } from '../../types/schema';

const TOOL_LABELS: Record<string, string> = {
  get_home_summary: '汇总全屋',
  get_strategy_config: '读取策略配置',
  list_rooms: '查询房间',
  list_furniture: '查询家具',
  list_devices: '查询设备',
  get_device_state: '读取设备状态',
  get_device_history: '读取设备历史',
  get_environment: '读取环境',
  list_scenes: '查询场景',
  list_automations: '查询自动化规则',
  list_habit_suggestions: '查询习惯建议',
  get_recent_activity: '读取最近活动',
  analyze_habits: '分析习惯',
  get_manual_overrides: '查询手动接管',
  evaluate_temperature: '温控评估',
  evaluate_environment: '环境评估',
  plan_scene: '规划场景',
  arbitrate_intents: '冲突仲裁',
  build_automation_preview: '校验并生成规则预览',
};

export function formatAgentToolName(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

export function formatAgentToolCall(call: AgentToolCall): string {
  const label = formatAgentToolName(call.name);
  return call.summary ? `${label} · ${call.summary}` : label;
}
