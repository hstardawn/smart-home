import { describe, expect, it } from 'vitest';
import { formatAgentToolCall, formatAgentToolName } from '../agentPreview';

describe('agent preview helpers', () => {
  it('maps known tool names to readable Chinese labels', () => {
    expect(formatAgentToolName('list_devices')).toBe('查询设备');
    expect(formatAgentToolName('build_automation_preview')).toBe('校验并生成规则预览');
    expect(formatAgentToolName('evaluate_temperature')).toBe('温控评估');
    expect(formatAgentToolName('custom_tool')).toBe('custom_tool');
  });

  it('formats tool summaries without trailing separators', () => {
    expect(formatAgentToolCall({ name: 'list_devices', summary: '已读取 6 台设备' })).toBe('查询设备 · 已读取 6 台设备');
    expect(formatAgentToolCall({ name: 'get_home_summary', summary: '' })).toBe('汇总全屋');
  });
});
