export function toChineseErrorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (!error) return fallback;
  if (typeof error === 'string') return translateMessage(error) || fallback;
  if (error instanceof Error) {
    const translated = translateMessage(error.message);
    return translated || fallback;
  }
  return fallback;
}

function translateMessage(message: string): string {
  const trimmed = message.trim();
  if (!trimmed) return '';
  if (/[\u4e00-\u9fff]/.test(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network request failed')) {
    return '无法连接服务，请检查网络或确认后端已启动';
  }
  if (lower.includes('abort') || lower.includes('timeout') || lower.includes('timed out')) {
    return '请求超时，请检查网络后重试';
  }
  if (lower.includes('unauthorized') || lower.includes('invalid token')) {
    return '登录已过期，请重新登录';
  }
  if (lower.includes('forbidden') || lower.includes('permission')) {
    return '当前账号无权执行此操作';
  }
  if (lower.includes('not found')) return '请求的资源不存在';
  if (lower.includes('conflict')) return '数据已发生变化，请刷新后重试';
  if (lower.includes('internal server')) return '服务暂时不可用，请稍后重试';
  return '';
}
