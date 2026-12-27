import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Bot, Loader2, Mic, ShieldAlert, Sparkles } from 'lucide-react';
import { apiClient } from '../../services/apiClient';
import { useAuthStore } from '../../stores/useAuthStore';
import { useHomeManagementStore } from '../../stores/useHomeManagementStore';
import { useThemeStore } from '../../stores/useThemeStore';
import type {
  AgentCommandResponse,
  HabitSuggestionCard,
  HighRiskConfirmationPayload,
  NlCommandResponse,
} from '../../types/schema';
import { toChineseErrorMessage } from '../../utils/error';
import { formatAgentToolCall } from './agentPreview';
import {
  extractSpeechTranscript,
  resolveSpeechRecognitionCtor,
  speechErrorMessage,
  type SpeechRecognitionLike,
} from './speechRecognition';

interface AgentExchange {
  id: string;
  userText: string;
  response: AgentCommandResponse;
}

interface VoiceNotice {
  text: string;
  tone: 'info' | 'error';
}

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
  const [mode, setMode] = useState<'device' | 'agent'>('device');
  const [submitting, setSubmitting] = useState(false);
  const [nlResult, setNlResult] = useState<NlCommandResponse | null>(null);
  const [agentHistory, setAgentHistory] = useState<AgentExchange[]>([]);
  const [previewBusyId, setPreviewBusyId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<HighRiskConfirmationPayload | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<HabitSuggestionCard[]>([]);
  const [suggestionNotice, setSuggestionNotice] = useState<string | null>(null);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);
  const [mining, setMining] = useState(false);
  const [suggestionActionBusy, setSuggestionActionBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<VoiceNotice | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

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
    setAgentHistory([]);
  }, [user?.username]);

  useEffect(() => () => {
    recognitionRef.current?.abort();
    recognitionRef.current = null;
  }, []);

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

  const appendAgentExchange = (userText: string, response: AgentCommandResponse) => {
    const id = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setAgentHistory((previous) => [...previous.slice(-7), { id, userText, response }]);
  };

  const updateAgentExchange = (exchangeId: string, response: AgentCommandResponse) => {
    setAgentHistory((previous) => previous.map((item) => (
      item.id === exchangeId ? { ...item, response } : item
    )));
  };

  const runAgentCommand = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (controlsFrozen) {
      appendAgentExchange(trimmed, {
        requestId: `edit-frozen-${Date.now()}`,
        sessionId,
        status: 'rejected',
        summary: '编辑模式中，退出后控制',
        explanation: '请切回「查看与控制」后再使用 Agent。',
      });
      return;
    }
    setSubmitting(true);
    setSuggestionError(null);
    try {
      const resp = await apiClient.submitAgentCommand(trimmed, sessionId);
      appendAgentExchange(trimmed, resp);
      if (resp.status === 'executed' || resp.status === 'preview_required' || resp.status === 'answered') {
        setInputText('');
      }
    } catch (err) {
      appendAgentExchange(trimmed, {
        requestId: `agent-err-${Date.now()}`,
        sessionId,
        status: 'rejected',
        summary: 'Agent 调用失败',
        explanation: toChineseErrorMessage(err, '网络连接异常，请稍后再试'),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const toggleVoiceInput = () => {
    if (controlsFrozen) {
      setVoiceNotice({ text: '编辑模式中，退出后使用语音', tone: 'error' });
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const Recognition = resolveSpeechRecognitionCtor();
    if (!Recognition) {
      setVoiceNotice({ text: '当前浏览器不支持语音识别，请使用 Chrome 或 Edge', tone: 'error' });
      return;
    }
    setVoiceNotice(null);
    const recognition = new Recognition();
    recognition.lang = 'zh-CN';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      setListening(true);
      setVoiceNotice({ text: '正在聆听，请说话...', tone: 'info' });
    };
    recognition.onresult = (event) => {
      const transcript = extractSpeechTranscript(event);
      if (transcript) setInputText(transcript);
      const last = event.results[event.results.length - 1];
      if (last?.isFinal) {
        setVoiceNotice({ text: '语音已识别，可编辑后发送', tone: 'info' });
      }
    };
    recognition.onerror = (event) => {
      setListening(false);
      setVoiceNotice({ text: speechErrorMessage(event.error), tone: 'error' });
    };
    recognition.onend = () => {
      setListening(false);
      setVoiceNotice((current) => (current?.text === '正在聆听，请说话...' ? null : current));
      if (recognitionRef.current === recognition) recognitionRef.current = null;
    };
    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      setListening(false);
      recognitionRef.current = null;
      setVoiceNotice({ text: '语音识别未能启动，请稍后重试', tone: 'error' });
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (controlsFrozen) {
      setSuggestionNotice('编辑模式中，退出后控制');
      return;
    }
    recognitionRef.current?.stop();
    setVoiceNotice(null);
    if (mode === 'agent') {
      void runAgentCommand(inputText);
    } else {
      void runNlCommand(inputText);
    }
  };

  const handleConfirmAgentPreview = async (exchangeId: string) => {
    const exchange = agentHistory.find((item) => item.id === exchangeId);
    const preview = exchange?.response.preview;
    if (!preview || controlsFrozen) return;
    setPreviewBusyId(exchangeId);
    try {
      const resp = await apiClient.confirmAgentPreview(preview.previewToken, sessionId);
      updateAgentExchange(exchangeId, resp);
      if (resp.status === 'executed') {
        setInputText('');
        void useHomeManagementStore.getState().loadAutomations();
      }
    } catch (err) {
      updateAgentExchange(exchangeId, {
        requestId: `agent-confirm-err-${Date.now()}`,
        sessionId,
        status: 'rejected',
        summary: '规则确认失败',
        explanation: toChineseErrorMessage(err, '确认规则预览失败，请重新生成'),
      });
    } finally {
      setPreviewBusyId(null);
    }
  };

  const cancelAgentPreview = (exchangeId: string) => {
    setAgentHistory((previous) => previous.map((item) => {
      if (item.id !== exchangeId) return item;
      const next = { ...item.response };
      delete next.preview;
      next.status = 'answered';
      next.summary = '已取消规则预览';
      next.explanation = '未创建任何规则。';
      return { ...item, response: next };
    }));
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
      <div className="assistant-mode-tabs" role="tablist" aria-label="助手模式">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'device'}
          className={`assistant-mode-tab ${mode === 'device' ? 'active' : ''}`}
          onClick={() => setMode('device')}
        >
          设备控制
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'agent'}
          className={`assistant-mode-tab ${mode === 'agent' ? 'active' : ''}`}
          onClick={() => setMode('agent')}
        >
          <Bot size={13} />
          Agent
        </button>
      </div>

      <form className="nl-bar" onSubmit={handleSubmit}>
        <input
          type="text"
          placeholder={mode === 'agent' ? '每天 22:30 关闭客厅主灯，帮我生成规则...' : '把客厅空调调到 26 度...'}
          value={inputText}
          onChange={(e) => {
            setInputText(e.target.value);
            setVoiceNotice((current) => (current?.tone === 'info' ? null : current));
          }}
          disabled={submitting || controlsFrozen}
          title={controlsFrozen ? '编辑模式中，退出后控制' : undefined}
          aria-label={mode === 'agent' ? 'Agent 自然语言与规则指令' : '自然语言家居控制指令'}
        />
        <button
          type="button"
          className={`nl-mic-btn ${listening ? 'listening' : ''}`}
          disabled={submitting || controlsFrozen}
          onClick={toggleVoiceInput}
          title={controlsFrozen ? '编辑模式中，退出后控制' : listening ? '停止语音识别' : '语音转文字'}
          aria-label={listening ? '停止语音识别' : '语音转文字'}
          aria-pressed={listening}
        >
          <Mic size={15} />
        </button>
        <button
          type="submit"
          className="nl-send-btn"
          disabled={submitting || controlsFrozen || !inputText.trim()}
          title={controlsFrozen ? '编辑模式中，退出后控制' : mode === 'agent' ? '发送给 Agent' : '发送指令'}
          aria-label={mode === 'agent' ? '发送给 Agent' : '发送指令'}
        >
          {submitting ? <Loader2 size={15} className="spin" /> : <ArrowUp size={15} />}
        </button>
      </form>

      {voiceNotice && (
        <div className={`voice-feedback ${voiceNotice.tone === 'error' ? 'error' : 'info'}`} role="status">
          {voiceNotice.text}
        </div>
      )}

      {mode === 'device' && nlResult && (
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

      {mode === 'agent' && agentHistory.length > 0 && (
        <div className="agent-conversation" aria-live="polite">
          {agentHistory.map((exchange) => {
            const response = exchange.response;
            const preview = response.preview;
            const previewBusy = previewBusyId === exchange.id;
            return (
              <div key={exchange.id} className="agent-exchange">
                <div className="agent-user-line">
                  <span className="agent-avatar user-avatar" aria-hidden="true">我</span>
                  <span className="agent-user-text">{exchange.userText}</span>
                </div>
                <div className="agent-assistant-line">
                  <span className="agent-avatar assistant-avatar" aria-hidden="true">
                    <Bot size={13} />
                  </span>
                  <div className="agent-assistant-content">
                    {response.status === 'preview_required' && preview ? (
                      <div className="agent-rule-preview">
                        <div className="agent-rule-head">
                          <Bot size={16} />
                          <h4>{preview.title}</h4>
                        </div>
                        <p className="agent-rule-summary">{preview.summary}</p>
                        <ul className="agent-rule-lines">
                          {preview.lines.map((line, index) => (
                            <li key={`${index}-${line}`}>{line}</li>
                          ))}
                        </ul>
                        {preview.warnings && preview.warnings.length > 0 && (
                          <div className="agent-rule-warnings">
                            {preview.warnings.map((warning) => <span key={warning}>{warning}</span>)}
                          </div>
                        )}
                        {preview.toolCalls && preview.toolCalls.length > 0 && (
                          <details className="agent-tool-details">
                            <summary>已调用 {preview.toolCalls.length} 个工具</summary>
                            <ul>
                              {preview.toolCalls.map((call, index) => (
                                <li key={`${index}-${call.name}`}>{formatAgentToolCall(call)}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                        <div className="agent-rule-actions">
                          <button
                            type="button"
                            className="btn-text-subtle"
                            disabled={previewBusy}
                            onClick={() => cancelAgentPreview(exchange.id)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="btn-solid-dark"
                            disabled={previewBusy || controlsFrozen || user?.role !== 'admin'}
                            title={user?.role !== 'admin' ? '仅管理员可创建自动化规则' : undefined}
                            onClick={() => void handleConfirmAgentPreview(exchange.id)}
                          >
                            {previewBusy ? '创建中...' : '确认创建规则'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="nl-feedback-card">
                        <div className="nl-feedback-summary">{response.summary}</div>
                        <div className="nl-feedback-detail">{response.explanation}</div>
                        {response.toolCalls && response.toolCalls.length > 0 && (
                          <details className="agent-tool-details">
                            <summary>已调用 {response.toolCalls.length} 个工具</summary>
                            <ul>
                              {response.toolCalls.map((call, index) => (
                                <li key={`${index}-${call.name}`}>{formatAgentToolCall(call)}</li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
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
