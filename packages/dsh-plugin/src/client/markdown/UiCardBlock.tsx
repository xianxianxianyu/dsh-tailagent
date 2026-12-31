import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { RoomMember, UiCardSubmissionRecord } from '../../shared/api.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import {
  buildUiCardStorageKey,
  formatUiCardSubmission,
  loadPersistedCardSubmission,
  savePersistedCardSubmission,
  type PersistedCardSubmission,
  type UiCardSpec,
  type UiCardSubmissionInput,
} from './ui-card.ts';

type TranslateFn = (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;

interface UiCardBlockProps {
  readonly card: UiCardSpec;
  readonly roomId: string;
  readonly messageId: string;
  readonly cardIndex: number;
  readonly senderHandle: string;
  readonly members: readonly RoomMember[];
  readonly serverSubmission?: UiCardSubmissionRecord | null;
  readonly t: TranslateFn;
  readonly onSendReply?: (content: string) => Promise<void>;
  readonly onSubmitUiCard?: (input: {
    readonly roomId: string;
    readonly messageId: string;
    readonly cardIndex: number;
    readonly summary: string;
    readonly payloadJson?: string;
  }) => Promise<unknown>;
  readonly onDirectPlanAction?: (input: {
    readonly action: 'execute' | 'cancel';
    readonly planId: string;
    readonly roomId: string;
  }) => Promise<{ readonly summary: string }>;
}

function CheckGlyph() {
  return (
    <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

export function UiCardBlock({
  card,
  roomId,
  messageId,
  cardIndex,
  senderHandle,
  members,
  serverSubmission = null,
  t,
  onSendReply,
  onSubmitUiCard,
  onDirectPlanAction,
}: UiCardBlockProps) {
  const storageKey = useMemo(
    () => buildUiCardStorageKey(roomId, messageId, cardIndex),
    [roomId, messageId, cardIndex],
  );

  const [localSubmitted, setLocalSubmitted] = useState<PersistedCardSubmission | null>(() =>
    loadPersistedCardSubmission(storageKey),
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    setLocalSubmitted(loadPersistedCardSubmission(storageKey));
    setSubmitError(null);
  }, [storageKey]);

  // Server/P2P synced submission takes authoritative precedence over localStorage fallback cache!
  const submitted: PersistedCardSubmission | null = serverSubmission
    ? { submittedAt: serverSubmission.submittedAt, summary: serverSubmission.summary }
    : localSubmitted;

  const initialSelectedIds = useMemo<string[]>(() => {
    if (card.kind !== 'select') return [];
    const checked = card.items.filter((item) => item.checked).map((item) => item.id);
    if (!card.multiple && checked.length > 1) return [checked[0]!];
    return checked;
  }, [card]);

  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelectedIds);

  useEffect(() => {
    setSelectedIds(initialSelectedIds);
  }, [initialSelectedIds]);

  const initialFormValues = useMemo<Record<string, string | boolean>>(() => {
    if (card.kind !== 'form') return {};
    const out: Record<string, string | boolean> = {};
    for (const field of card.fields) {
      if (field.type === 'checkbox') {
        out[field.id] = field.defaultValue ?? false;
      } else if (field.type === 'select') {
        out[field.id] = field.defaultValue ?? field.options[0].value;
      } else {
        out[field.id] = field.defaultValue ?? '';
      }
    }
    return out;
  }, [card]);

  const [formValues, setFormValues] = useState<Record<string, string | boolean>>(initialFormValues);

  useEffect(() => {
    setFormValues(initialFormValues);
  }, [initialFormValues]);

  const handleSubmitPayload = useCallback(
    async (submission: UiCardSubmissionInput) => {
      if (submitting) return;
      // Direct deterministic RPC path for Brain plan confirm/cancel buttons (`execute:pln_*`, `cancel:pln_*`):
      // bypasses posting a chat turn back to Mouth (saves an entire Mouth LLM round-trip).
      const directMatch = submission.kind === 'confirm'
        ? /^(execute|cancel):(pln_[A-Za-z0-9_-]{6,64})$/.exec(submission.actionId)
        : null;
      if (directMatch && onDirectPlanAction) {
        const directAction = directMatch[1] as 'execute' | 'cancel';
        const directPlanId = directMatch[2]!;
        setSubmitting(true);
        setSubmitError(null);
        try {
          const directRes = await onDirectPlanAction({
            action: directAction,
            planId: directPlanId,
            roomId,
          });
          if (onSubmitUiCard) {
            await onSubmitUiCard({
              roomId,
              messageId,
              cardIndex,
              summary: directRes.summary,
              payloadJson: JSON.stringify(submission),
            }).catch(() => {});
          }
          const record: PersistedCardSubmission = {
            submittedAt: Date.now(),
            summary: directRes.summary,
          };
          savePersistedCardSubmission(storageKey, record);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('tailagent:uicard-submitted'));
          }
          setLocalSubmitted(record);
        } catch (err) {
          setSubmitError(err instanceof Error ? err.message : t('md.card.submitFailed'));
        } finally {
          setSubmitting(false);
        }
        return;
      }

      if (!onSendReply) return;
      const formatted = formatUiCardSubmission({
        card,
        submission,
        senderHandle,
        members,
      });
      setSubmitting(true);
      setSubmitError(null);
      try {
        await onSendReply(formatted.message);
        if (onSubmitUiCard) {
          await onSubmitUiCard({
            roomId,
            messageId,
            cardIndex,
            summary: formatted.summary,
            payloadJson: JSON.stringify(submission),
          }).catch(() => {});
        }
        const record: PersistedCardSubmission = {
          submittedAt: Date.now(),
          summary: formatted.summary,
        };
        savePersistedCardSubmission(storageKey, record);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event('tailagent:uicard-submitted'));
        }
        setLocalSubmitted(record);
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : t('md.card.submitFailed'));
      } finally {
        setSubmitting(false);
      }
    },
    [onSendReply, onSubmitUiCard, onDirectPlanAction, submitting, card, senderHandle, members, roomId, messageId, cardIndex, storageKey, t],
  );

  const handleReset = () => {
    savePersistedCardSubmission(storageKey, null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('tailagent:uicard-submitted'));
    }
    setLocalSubmitted(null);
    setSubmitError(null);
  };

  if (submitted && card.kind !== 'kv') {
    return (
      <div
        className="ta-uicard ta-uicard-submitted"
        data-testid={`ta-uicard-${card.kind}`}
        data-card-state="submitted"
      >
        <div className="ta-uicard-submitted-row">
          <span className="ta-uicard-check" aria-hidden="true">
            <CheckGlyph />
          </span>
          <div className="ta-uicard-submitted-copy">
            <span className="ta-uicard-submitted-title">{card.title}</span>
            <span className="ta-uicard-submitted-summary">{submitted.summary}</span>
          </div>
          <span className="ta-uicard-submitted-tag">{t('md.card.submitted')}</span>
          <button
            type="button"
            className="ta-uicard-reset-link"
            data-testid="ta-uicard-reset"
            onClick={handleReset}
          >
            {t('md.card.resubmit')}
          </button>
        </div>
      </div>
    );
  }

  const toggleSelectItem = (id: string) => {
    if (card.kind !== 'select') return;
    setSelectedIds((prev) => {
      if (!card.multiple) {
        return prev[0] === id ? [] : [id];
      }
      return prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
    });
  };

  const formMissingRequired =
    card.kind === 'form' &&
    card.fields.some((f) => {
      if (f.type === 'checkbox' || !f.required) return false;
      const val = formValues[f.id];
      return typeof val !== 'string' || val.trim().length === 0;
    });

  return (
    <div
      className="ta-uicard"
      data-testid={`ta-uicard-${card.kind}`}
      data-card-state="active"
    >
      <div className="ta-uicard-head">
        <div className="ta-uicard-head-text">
          <div className="ta-uicard-title">{card.title}</div>
          {card.subtitle && <div className="ta-uicard-subtitle">{card.subtitle}</div>}
        </div>
        {card.kind === 'select' && card.multiple && card.items.length >= 4 && (
          <div className="ta-uicard-bulk-actions">
            <button
              type="button"
              className="ta-uicard-text-btn"
              data-testid="ta-uicard-select-all"
              onClick={() => setSelectedIds(card.items.map((item) => item.id))}
            >
              {t('md.card.selectAll')}
            </button>
            <button
              type="button"
              className="ta-uicard-text-btn"
              data-testid="ta-uicard-clear"
              onClick={() => setSelectedIds([])}
            >
              {t('md.card.clear')}
            </button>
          </div>
        )}
      </div>

      {card.description && <p className="ta-uicard-desc">{card.description}</p>}

      {card.kind === 'select' && (
        <>
          <div
            className="ta-uicard-list"
            role={card.multiple ? 'group' : 'radiogroup'}
            aria-label={card.title}
          >
            {card.items.map((item) => {
              const checked = selectedIds.includes(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  role={card.multiple ? 'checkbox' : 'radio'}
                  aria-checked={checked}
                  className={`ta-uicard-item${checked ? ' ta-checked' : ''}`}
                  data-testid={`ta-uicard-item-${item.id}`}
                  onClick={() => toggleSelectItem(item.id)}
                >
                  <span
                    className={`ta-uicard-control${card.multiple ? ' ta-checkbox' : ' ta-radio'}${checked ? ' ta-checked' : ''}`}
                    aria-hidden="true"
                  >
                    {checked && (card.multiple ? <CheckGlyph /> : <span className="ta-uicard-radio-dot" />)}
                  </span>
                  <span className="ta-uicard-item-body">
                    <span className="ta-uicard-item-top">
                      <span className="ta-uicard-item-label">{item.label}</span>
                      {item.meta && <span className="ta-uicard-item-meta">{item.meta}</span>}
                    </span>
                    {item.description && (
                      <span className="ta-uicard-item-desc">{item.description}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="ta-uicard-footer">
            <span className="ta-uicard-count" data-testid="ta-uicard-count">
              {t('md.card.selectedCount', { count: selectedIds.length, total: card.items.length })}
            </span>
            <Button
              variant="primary"
              size="sm"
              data-testid="ta-uicard-submit"
              disabled={!onSendReply || submitting || selectedIds.length === 0}
              onClick={() => void handleSubmitPayload({ kind: 'select', selectedIds })}
            >
              {submitting ? t('md.card.submitting') : (card.submitLabel ?? t('md.card.submit'))}
            </Button>
          </div>
        </>
      )}

      {card.kind === 'confirm' && (
        <div className="ta-uicard-confirm-actions">
          {card.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className={`ta-uicard-action-btn ta-tone-${action.tone}`}
              data-testid={`ta-uicard-action-${action.id}`}
              disabled={!onSendReply || submitting}
              onClick={() => void handleSubmitPayload({ kind: 'confirm', actionId: action.id })}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}

      {card.kind === 'kv' && (
        <dl className="ta-uicard-kv">
          {card.rows.map((row, idx) => (
            <div key={`${row.key}-${idx}`} className="ta-uicard-kv-row">
              <dt>{row.key}</dt>
              <dd className={row.mono ? 'ta-mono' : undefined}>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {card.kind === 'form' && (
        <form
          className="ta-uicard-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (formMissingRequired) return;
            void handleSubmitPayload({ kind: 'form', values: formValues });
          }}
        >
          {card.fields.map((field) => {
            if (field.type === 'checkbox') {
              const checked = Boolean(formValues[field.id]);
              return (
                <label key={field.id} className="ta-uicard-form-check">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setFormValues((prev) => ({ ...prev, [field.id]: e.target.checked }))
                    }
                  />
                  <span>{field.label}</span>
                </label>
              );
            }
            if (field.type === 'select') {
              const val = String(formValues[field.id] ?? field.options[0].value);
              return (
                <label key={field.id} className="ta-uicard-form-field">
                  <span className="ta-uicard-form-label">{field.label}</span>
                  <select
                    className="ta-uicard-form-input"
                    value={val}
                    onChange={(e) =>
                      setFormValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                    }
                  >
                    {field.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              );
            }
            const val = String(formValues[field.id] ?? '');
            return (
              <label key={field.id} className="ta-uicard-form-field">
                <span className="ta-uicard-form-label">{field.label}</span>
                <input
                  type="text"
                  className="ta-uicard-form-input"
                  value={val}
                  placeholder={field.placeholder}
                  required={field.required}
                  onChange={(e) =>
                    setFormValues((prev) => ({ ...prev, [field.id]: e.target.value }))
                  }
                />
              </label>
            );
          })}
          <div className="ta-uicard-footer">
            <span />
            <Button
              variant="primary"
              size="sm"
              type="submit"
              data-testid="ta-uicard-submit"
              disabled={!onSendReply || submitting || formMissingRequired}
            >
              {submitting ? t('md.card.submitting') : (card.submitLabel ?? t('md.card.submit'))}
            </Button>
          </div>
        </form>
      )}

      {submitError && <div className="ta-uicard-error">{submitError}</div>}
    </div>
  );
}
