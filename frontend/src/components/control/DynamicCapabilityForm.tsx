import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import type { CapabilitySpec, CapabilityValue, ManualOverrideInfo } from '../../types/schema';

interface DynamicCapabilityFormProps {
  deviceId: string;
  capabilities: CapabilitySpec[];
  state: Record<string, CapabilityValue>;
  manualOverrides: ManualOverrideInfo[];
  /** Key of primary boolean capability already rendered in card header (e.g., 'power' or 'locked') */
  headerBooleanKey?: string | null;
  accentTone?: 'amber' | 'blue';
  disabled?: boolean;
  onCommit: (capabilityKey: string, value: CapabilityValue) => void;
}

function formatRemainingMinutes(expiresAtIso: string, nowMs: number): string | null {
  const diffSec = Math.floor((new Date(expiresAtIso).getTime() - nowMs) / 1000);
  if (diffSec <= 0) return null;
  const mins = Math.ceil(diffSec / 60);
  return `${mins} 分钟`;
}

function formatExpiryClock(expiresAtIso: string): string {
  const date = new Date(expiresAtIso);
  if (Number.isNaN(date.getTime())) return expiresAtIso;
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatRangeValueLabel(
  spec: Extract<CapabilitySpec, { type: 'range' }>,
  val: number
): string {
  if (spec.key === 'colorTemp' || spec.unit === 'K') {
    const prefix = val <= 3300 ? '暖黄' : val <= 4600 ? '暖白' : '日光';
    return `${prefix} · ${val}K`;
  }
  return `${val}${spec.unit ?? ''}`;
}

interface RangeControlProps {
  spec: Extract<CapabilitySpec, { type: 'range' }>;
  serverValue: number;
  accentTone: 'amber' | 'blue';
  disabled: boolean;
  onCommit: (val: number) => void;
}

/**
 * Wide, pillowy pill slider + click-to-edit numeric box.
 * Strictly emits command ONLY on `onChangeCommitted` (pointerUp / touchEnd / keyUp / blur / Enter).
 */
const PillRangeCapabilityControl: React.FC<RangeControlProps> = ({
  spec,
  serverValue,
  accentTone,
  disabled,
  onCommit,
}) => {
  const [draft, setDraft] = useState<number>(serverValue);
  const [isDragging, setIsDragging] = useState(false);
  const [editingNumber, setEditingNumber] = useState(false);

  useEffect(() => {
    if (!isDragging && !editingNumber) {
      setDraft(serverValue);
    }
  }, [serverValue, isDragging, editingNumber]);

  const commitDraft = (nextVal: number) => {
    const safeVal = Number.isFinite(nextVal) ? nextVal : serverValue;
    const clamped = Math.max(spec.min, Math.min(spec.max, safeVal));
    setDraft(clamped);
    setIsDragging(false);
    setEditingNumber(false);
    if (clamped !== serverValue) {
      onCommit(clamped);
    }
  };

  const isKelvin = spec.key === 'colorTemp' || spec.unit === 'K';
  const ratio = Math.max(0, Math.min(100, ((draft - spec.min) / Math.max(1, spec.max - spec.min)) * 100));

  return (
    <div className="slider-group">
      <div className="slider-label-row">
        <span className="slider-name">{spec.label}</span>
        {editingNumber ? (
          <input
            type="number"
            className="slider-value-input"
            min={spec.min}
            max={spec.max}
            step={spec.step}
            value={draft}
            disabled={disabled}
            autoFocus
            onChange={(e) => setDraft(Number(e.target.value))}
            onBlur={() => commitDraft(draft)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitDraft(draft);
              if (e.key === 'Escape') {
                setDraft(serverValue);
                setEditingNumber(false);
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="slider-value-btn"
            disabled={disabled}
            onClick={() => setEditingNumber(true)}
            title="点击精确输入数值"
          >
            {formatRangeValueLabel(spec, draft)}
          </button>
        )}
      </div>

      <div className={`pill-track-shell ${isKelvin ? 'kelvin-gradient' : ''}`}>
        {!isKelvin && (
          <div
            className={`pill-track-fill ${accentTone}`}
            style={{ width: `${ratio}%` }}
          />
        )}
        <input
          type="range"
          className={`smooth-range ${accentTone === 'blue' ? 'tone-blue' : ''}`}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={draft}
          disabled={disabled}
          aria-label={spec.label}
          onPointerDown={() => setIsDragging(true)}
          onChange={(e) => setDraft(Number(e.target.value))}
          onPointerUp={(e) => commitDraft(Number((e.target as HTMLInputElement).value))}
          onTouchEnd={() => commitDraft(draft)}
          onKeyUp={(e) => {
            if (e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End') {
              commitDraft(draft);
            }
          }}
        />
      </div>
    </div>
  );
};

/**
 * Configuration-driven dynamic form:
 * Automatically renders boolean / range / enum / readonly controls from backend `capabilities` metadata.
 */
export const DynamicCapabilityForm: React.FC<DynamicCapabilityFormProps> = ({
  deviceId,
  capabilities,
  state,
  manualOverrides,
  headerBooleanKey = null,
  accentTone = 'amber',
  disabled = false,
  onCommit,
}) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const activeOverrides = manualOverrides.filter(
    (m) => m.active && new Date(m.expiresAt).getTime() > nowMs
  );

  useEffect(() => {
    if (activeOverrides.length === 0) return;
    const timer = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [activeOverrides.length]);

  const visibleSpecs = capabilities.filter((c) => c.key !== headerBooleanKey);

  return (
    <div className="dynamic-form-stack" data-device-id={deviceId}>
      {visibleSpecs.map((spec) => {
        const value = state[spec.key];
        const isDisabled = disabled || !spec.writable;

        if (spec.type === 'boolean') {
          const checked = Boolean(value);
          return (
            <div key={spec.key} className="secondary-cap-row">
              <span className="slider-name">{spec.label}</span>
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                disabled={isDisabled}
                className={`main-power-switch ${checked ? `on-${accentTone}` : ''}`}
                onClick={() => onCommit(spec.key, !checked)}
              >
                <span className="main-power-knob" />
              </button>
            </div>
          );
        }

        if (spec.type === 'range') {
          return (
            <PillRangeCapabilityControl
              key={spec.key}
              spec={spec}
              serverValue={Number(value ?? spec.min)}
              accentTone={accentTone}
              disabled={isDisabled}
              onCommit={(val) => onCommit(spec.key, val)}
            />
          );
        }

        if (spec.type === 'enum') {
          return (
            <div key={spec.key} className="slider-group">
              <span className="slider-name">{spec.label}</span>
              <div className="enum-capsule-row">
                {spec.options.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={isDisabled}
                    className={`enum-opt-btn ${String(value) === opt.value ? 'active' : ''}`}
                    onClick={() => onCommit(spec.key, opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          );
        }

        if (spec.type === 'readonly') {
          return (
            <div key={spec.key} className="secondary-cap-row">
              <span className="slider-name">{spec.label}</span>
              <span className="readonly-value-text">
                {value !== undefined ? String(value) : '--'} {spec.unit ?? ''}
              </span>
            </div>
          );
        }

        return null;
      })}

      {activeOverrides.length > 0 && (
        <div className="override-soft-notice-list">
          {activeOverrides.map((override) => {
            const capability = capabilities.find((cap) => cap.key === override.capabilityKey);
            const remaining = formatRemainingMinutes(override.expiresAt, nowMs);
            return (
              <div key={`${override.capabilityKey}-${override.expiresAt}`} className="override-soft-notice">
                <Clock size={14} />
                <span>
                  {capability?.label ?? override.capabilityKey} 手动接管中
                  {remaining ? `（剩余 ${remaining}，${formatExpiryClock(override.expiresAt)} 到期）` : `（${formatExpiryClock(override.expiresAt)} 到期）`}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
