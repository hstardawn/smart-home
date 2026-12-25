import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUp, Loader2, ShieldAlert, Sparkles } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { useAuthStore } from '../../stores/useAuthStore';
import { useHomeManagementStore } from '../../stores/useHomeManagementStore';
import { useThemeStore } from '../../stores/useThemeStore';
import type {
  HabitSuggestionCard,
  HighRiskConfirmationPayload,
  NlCommandResponse,
} from '../../types/schema';
import { toChineseErrorMessage } from '../../utils/error';

function readSessionId(username: string): string {
  const key = `lumina_nl_session_${username || 'anonymous'}`;
  try {
    const existing = typeof window !== 'undefined' ? window.sessionStorage.getItem(key) : null;
    if (existing) return existing;
    const created = `nl-${username || 'user'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    if (typeof window !== 'undefined') window.sessionStorage.setItem(key, created);
    return created;
  } catch {
    return `nl-${username || 'user'}-${Date.now().toString(36)}`;
  }
}

export const AssistantPanel: React.FC = () => {
  const user = useAuthStore((state) => state.user);
  const controlsFrozen = useThemeStore((state) => state.workspaceMode === 'edit_floorplan');
  const sessionId = useMemo(() => readSessionId(user?.username ?? 'guest'), [user?.username]);

  const [inputText, setInputText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [nlResult, setNlResult] = useState<NlCommandResponse | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<HighRiskConfirmationPayload | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<HabitSuggestionCard[]>([]);
  const [suggestionNotice, setSuggestionNotice] = useState<string | null>(null);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);
  const [mining, setMining] = useState(false);
  const [suggestionActionBusy, setSuggestionActionBusy] = useState(false);

  const refreshSuggestions = useCallback(async () => {
    try {
      setSuggestions(await apiClient.listButlerSuggestions());
    } catch (err) {
      setSuggestionError(toChineseErrorMessage(err, '加载习惯建议失败'));
    }
  }, []);

  useEffect(() => {
    void refreshSuggestions();
  }, [refreshSuggestions]);

  useEffect(() => {
    if (!pendingConfirm) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmBusy) setPendingConfirm(null);
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [pendingConfirm, confirmBusy]);

  const runNlCommand = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (controlsFrozen) {
      setNlResult({
        requestId: `edit-frozen-${Date.now()}`,
        sessionId,
        status: 'rejected',
        summary: '编辑模式中，退出后控制',
        explanation: '请切回「查看与控制」后再使用自然语言控制设备。',
      });
      return;
    }
    setSubmitting(true);
    setSuggestionError(null);
    try {
      const resp = await apiClient.submitNlCommand(trimmed, sessionId);
      setNlResult(resp);
      if (resp.status === 'confirmation_required' && resp.confirmation) {
        setPendingConfirm(resp.confirmation);
      } else if (resp.status === 'executed') {
        setInputText('');
      }
    } catch (err) {
      setNlResult({
        requestId: `err-${Date.now()}`,
        sessionId,
        status: 'rejected',
        summary: '未能完成指令',
        explanation: toChineseErrorMessage(err, '网络连接异常，请稍后再试'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (controlsFrozen) {
      setSuggestionNotice('编辑模式中，退出后控制');
      return;
    }
    void runNlCommand(inputText);
  };

  const handleConfirmHighRisk = async () => {
    if (!pendingConfirm) return;
    if (controlsFrozen) return;
    setConfirmBusy(true);
    try {
      const resp = await apiClient.confirmHighRiskAction(pendingConfirm.confirmationToken, sessionId);
      setNlResult(resp);
      setPendingConfirm(null);
      setInputText('');
    } catch (err) {
      setNlResult({
        requestId: `confirm-err-${Date.now()}`,
        sessionId,
        status: 'rejected',
        summary: '安全确认失败',
        explanation: toChineseErrorMessage(err, '确认凭证校验失败，请重新发起指令'),
      });
      setPendingConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleSuggestionAction = async (card: HabitSuggestionCard, action: 'accept' | 'dismiss') => {
    setSuggestionActionBusy(true);
    setSuggestionError(null);
    try {
      await useHomeManagementStore.getState().actOnSuggestion(card.id, action, sessionId);
      await refreshSuggestions();
      setSuggestionNotice(action === 'accept' ? `已采纳「${card.title}」，自动化规则已刷新` : '已忽略该条建议');
      window.setTimeout(() => setSuggestionNotice(null), 3200);
    } catch (err) {
      setSuggestionError(toChineseErrorMessage(err, '处理习惯建议失败'));
    } finally {
      setSuggestionActionBusy(false);
    }
  };

  const handleMineHabits = async () => {
    setMining(true);
    setSuggestionError(null);
    try {
      const result = await useHomeManagementStore.getState().mineHabits(sessionId);
      setSuggestions(result.suggestions);
      setSuggestionNotice(result.message ?? `习惯挖掘完成，共 ${result.suggestions.length} 条建议`);
      window.setTimeout(() => setSuggestionNotice(null), 3600);
    } catch (err) {
      setSuggestionError(toChineseErrorMessage(err, '挖掘习惯失败'));
    } finally {
      setMining(false);
    }
  };

  const activeSuggestion = suggestions.find((s) => s.status === 'pending') ?? null;
  const pendingCount = suggestions.filter((s) => s.status === 'pending').length;

  return (
    <section className="surface-card butler-shell-card" aria-label="智能管家与自然语言控制">
      {controlsFrozen && (
        <div className="io-feedback v2-edit-freeze-notice" role="status">
          编辑模式中，退出后控制
        </div>
      )}
      <form className="nl-bar" onSubmit={handleSubmit}>
        <input
          type="text"
          placeholder="把客厅空调调到 26 度..."
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          disabled={submitting || controlsFrozen}
          title={controlsFrozen ? '编辑模式中，退出后控制' : undefined}
          aria-label="自然语言家居控制指令"
        />
        <button
          type="submit"
          className="nl-send-btn"
          disabled={submitting || controlsFrozen || !inputText.trim()}
          title={controlsFrozen ? '编辑模式中，退出后控制' : '发送指令'}
          aria-label="发送指令"
        >
          {submitting ? <Loader2 size={15} className="spin" /> : <ArrowUp size={15} />}
        </button>
      </form>

      {nlResult && (
        <div className="nl-feedback-card">
          <div className="nl-feedback-summary">{nlResult.summary}</div>
          <div className="nl-feedback-detail">{nlResult.explanation}</div>
          {nlResult.ambiguityOptions && nlResult.ambiguityOptions.length > 0 && (
            <div className="nl-disambig-list">
              {nlResult.ambiguityOptions.map((opt) => (
                <button
                  key={opt.optionId}
                  type="button"
                  className="nl-disambig-chip"
                  title={opt.description}
                  disabled={controlsFrozen}
                  onClick={() => void runNlCommand(opt.commandText)}
                >
                  {opt.label}
                  <small>{opt.description}</small>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="butler-toolbar">
        <span className="butler-toolbar-title">
          <Sparkles size={14} />
          习惯建议{pendingCount > 0 ? ` · ${pendingCount}` : ''}
        </span>
        <button
          type="button"
          className="btn-text-subtle"
          disabled={mining}
          onClick={() => void handleMineHabits()}
        >
          {mining ? '挖掘中...' : '挖掘习惯'}
        </button>
      </div>

      {suggestionError && <div className="io-feedback error">{suggestionError}</div>}
      {suggestionNotice && <div className="io-feedback">{suggestionNotice}</div>}

      {activeSuggestion ? (
        <div className="habit-suggestion-box">
          <div className="habit-head">
            <Sparkles size={15} />
            <h4>{activeSuggestion.title}</h4>
          </div>
          <p className="habit-copy">{activeSuggestion.description}</p>
          <div className="habit-meta-row">
            <span>覆盖率 {Math.round((activeSuggestion.coverage ?? activeSuggestion.confidence) * 100)}%</span>
            {activeSuggestion.hitDays !== undefined && activeSuggestion.observationDays !== undefined && (
              <span>命中 {activeSuggestion.hitDays}/{activeSuggestion.observationDays} 天</span>
            )}
            <span>置信度 {Math.round(activeSuggestion.confidence * 100)}%</span>
          </div>
          <p className="habit-rationale">理由：{activeSuggestion.rationale}</p>
          <div className="habit-actions">
            <button
              type="button"
              className="btn-solid-dark"
              disabled={suggestionActionBusy}
              onClick={() => void handleSuggestionAction(activeSuggestion, 'accept')}
            >
              采纳
            </button>
            <button
              type="button"
              className="btn-text-subtle"
              disabled={suggestionActionBusy}
              onClick={() => void handleSuggestionAction(activeSuggestion, 'dismiss')}
            >
              忽略
            </button>
          </div>
        </div>
      ) : (
        !suggestionNotice && <div className="empty-placeholder">暂无待处理习惯建议，可点击“挖掘习惯”重新分析</div>
      )}

      {pendingConfirm && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="high-risk-dialog-title"
          onClick={() => {
            if (!confirmBusy) setPendingConfirm(null);
          }}
        >
          <div className="confirm-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-dialog-head">
              <div className="confirm-icon-badge" aria-hidden="true">
                <ShieldAlert size={19} />
              </div>
              <h4 id="high-risk-dialog-title">{pendingConfirm.title}</h4>
            </div>
            <p className="confirm-dialog-desc">{pendingConfirm.description}</p>
            <div className="confirm-target-box">
              <span>操作对象：{pendingConfirm.affectedDevices.join('、')}</span>
              <span>安全验证：需您本人二次确认后方可执行</span>
              <span>有效期至：{new Date(pendingConfirm.expiresAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>
            </div>
            <div className="confirm-dialog-actions">
              <button
                type="button"
                className="btn-text-subtle"
                disabled={confirmBusy}
                onClick={() => setPendingConfirm(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-danger-pill"
                disabled={confirmBusy || controlsFrozen}
                title={controlsFrozen ? '编辑模式中，退出后控制' : undefined}
                onClick={() => void handleConfirmHighRisk()}
              >
                {confirmBusy ? '确认中...' : '确认执行'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
