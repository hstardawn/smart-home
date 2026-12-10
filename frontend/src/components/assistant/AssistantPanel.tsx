import React, { useEffect, useState } from 'react';
import { ArrowUp, ShieldAlert, Sparkles } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import type {
  HabitSuggestionCard,
  HighRiskConfirmationPayload,
  NlCommandResponse,
} from '../../types/schema';

export const AssistantPanel: React.FC = () => {
  const [inputText, setInputText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [nlResult, setNlResult] = useState<NlCommandResponse | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<HighRiskConfirmationPayload | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<HabitSuggestionCard[]>([]);
  const [suggestionNotice, setSuggestionNotice] = useState<string | null>(null);

  useEffect(() => {
    void apiClient.listButlerSuggestions().then(setSuggestions).catch(() => {});
  }, []);

  useEffect(() => {
    if (!pendingConfirm) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmBusy) {
        setPendingConfirm(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [pendingConfirm, confirmBusy]);

  const runNlCommand = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setSubmitting(true);
    try {
      const resp = await apiClient.submitNlCommand(trimmed);
      setNlResult(resp);
      if (resp.status === 'confirmation_required' && resp.confirmation) {
        setPendingConfirm(resp.confirmation);
      } else if (resp.status === 'executed') {
        setInputText('');
      }
    } catch (err) {
      setNlResult({
        requestId: `err-${Date.now()}`,
        status: 'rejected',
        summary: '未能完成指令',
        explanation: err instanceof Error ? err.message : '网络连接异常，请稍后再试',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runNlCommand(inputText);
  };

  const handleConfirmHighRisk = async () => {
    if (!pendingConfirm) return;
    setConfirmBusy(true);
    try {
      const resp = await apiClient.confirmHighRiskAction(pendingConfirm.confirmationToken);
      setNlResult(resp);
      setPendingConfirm(null);
      setInputText('');
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleSuggestionAction = async (card: HabitSuggestionCard, action: 'accept' | 'dismiss') => {
    try {
      const updated = await apiClient.actOnButlerSuggestion(card.id, action);
      setSuggestions((prev) => prev.map((c) => (c.id === card.id ? updated : c)));
      setSuggestionNotice(action === 'accept' ? `已采纳「${card.title}」` : '已忽略该条建议');
      window.setTimeout(() => setSuggestionNotice(null), 2600);
    } catch {
      // Keep authoritative backend state
    }
  };

  // Display only ONE high-craft pending habit suggestion card at a time (zero stacked clutter)
  const activeSuggestion = suggestions.find((s) => s.status === 'pending') ?? null;

  return (
    <section className="surface-card butler-shell-card" aria-label="智能管家与自然语言控制">
      {/* Clean Single-Line Natural Language Input */}
      <form className="nl-bar" onSubmit={handleSubmit}>
        <input
          type="text"
          placeholder="把客厅空调调到 26 度..."
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          disabled={submitting}
          aria-label="自然语言家居控制指令"
        />
        <button
          type="submit"
          className="nl-send-btn"
          disabled={submitting || !inputText.trim()}
          title="发送指令"
          aria-label="发送指令"
        >
          <ArrowUp size={15} />
        </button>
      </form>

      {/* NL Execution / Explanation / Disambiguation Feedback */}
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
                  onClick={() => void runNlCommand(opt.commandText)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Single High-Craft Habit Suggestion Card */}
      {activeSuggestion ? (
        <div className="habit-suggestion-box">
          <div className="habit-head">
            <Sparkles size={15} />
            <h4>{activeSuggestion.title}</h4>
          </div>
          <p className="habit-copy">{activeSuggestion.description}</p>
          <div className="habit-actions">
            <button
              type="button"
              className="btn-solid-dark"
              onClick={() => void handleSuggestionAction(activeSuggestion, 'accept')}
            >
              采纳
            </button>
            <button
              type="button"
              className="btn-text-subtle"
              onClick={() => void handleSuggestionAction(activeSuggestion, 'dismiss')}
            >
              忽略
            </button>
          </div>
        </div>
      ) : (
        suggestionNotice && <div className="io-feedback">{suggestionNotice}</div>
      )}

      {/* Secondary Confirmation Dialog for High-Risk Actions (e.g., Door Unlock) */}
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
                disabled={confirmBusy}
                onClick={() => void handleConfirmHighRisk()}
              >
                {confirmBusy ? '确认中...' : '确认解锁'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
