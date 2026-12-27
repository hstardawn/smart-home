import type { AgentToolCall } from '../../types/schema';

const TOOL_LABELS: Record<string, string> = {
  get_home_summary: '汇总全屋',
  get_strategy_config: '读取策略配置',
  list_devices: '查询设备',
  build_automation_preview: '校验并生成规则预览',
};

export function formatAgentToolName(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

export function formatAgentToolCall(call: AgentToolCall): string {
  const label = formatAgentToolName(call.name);
  return call.summary ? `${label} · ${call.summary}` : label;
}
