import { useState } from 'react';
import type { TailAgentLocaleKey } from '../locales.ts';

export interface RecordCaseLawDraft {
  readonly scope: string;
  readonly trigger: string;
  readonly wrongMove: string;
  readonly ruling: string;
  readonly evidence: string;
}

interface RecordCaseLawPopoverProps {
  readonly initialDraft: RecordCaseLawDraft;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onCancel: () => void;
  readonly onSubmit: (draft: RecordCaseLawDraft) => Promise<void>;
}

export function RecordCaseLawPopover({
  initialDraft,
  t,
  onCancel,
  onSubmit,
}: RecordCaseLawPopoverProps) {
  const [scope, setScope] = useState(initialDraft.scope);
  const [trigger, setTrigger] = useState(initialDraft.trigger);
  const [wrongMove, setWrongMove] = useState(initialDraft.wrongMove);
  const [ruling, setRuling] = useState(initialDraft.ruling);
  const [evidence, setEvidence] = useState(initialDraft.evidence);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSave = Boolean(trigger.trim() && wrongMove.trim() && ruling.trim() && evidence.trim());

  const handleSave = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        scope: scope.trim() || 'global',
        trigger: trigger.trim(),
        wrongMove: wrongMove.trim(),
        ruling: ruling.trim(),
        evidence: evidence.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="ta-caselaw-popover"
      data-testid="ta-record-caselaw-popover"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ta-caselaw-pop-head">
        <span className="ta-caselaw-pop-title">{t('caseLaw.popoverTitle')}</span>
        <div className="ta-caselaw-scope-inline">
          <label className="ta-caselaw-field-lbl" htmlFor="ta-cl-scope">{t('caseLaw.scopeLabel')}</label>
          <input
            id="ta-cl-scope"
            type="text"
            className="ta-caselaw-scope-input ta-mono"
            data-testid="ta-caselaw-scope-input"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          />
        </div>
      </div>

      <div className="ta-caselaw-fields">
        <label className="ta-caselaw-field">
          <span className="ta-caselaw-field-lbl">{t('settings.ctxOrchFieldTrigger')}</span>
          <input
            type="text"
            className="ta-caselaw-input"
            data-testid="ta-caselaw-trigger-input"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
          />
        </label>
        <label className="ta-caselaw-field">
          <span className="ta-caselaw-field-lbl">{t('settings.ctxOrchFieldWrongMove')}</span>
          <input
            type="text"
            className="ta-caselaw-input"
            data-testid="ta-caselaw-wrongmove-input"
            value={wrongMove}
            onChange={(e) => setWrongMove(e.target.value)}
          />
        </label>
        <label className="ta-caselaw-field">
          <span className="ta-caselaw-field-lbl">{t('settings.ctxOrchFieldRuling')}</span>
          <input
            type="text"
            className="ta-caselaw-input"
            data-testid="ta-caselaw-ruling-input"
            value={ruling}
            onChange={(e) => setRuling(e.target.value)}
          />
        </label>
        <label className="ta-caselaw-field">
          <span className="ta-caselaw-field-lbl">{t('settings.ctxOrchFieldEvidence')}</span>
          <input
            type="text"
            className="ta-caselaw-input ta-mono"
            data-testid="ta-caselaw-evidence-input"
            value={evidence}
            onChange={(e) => setEvidence(e.target.value)}
          />
        </label>
      </div>

      {error && <div className="ta-ins-action-msg ta-err">{error}</div>}

      <div className="ta-caselaw-pop-actions">
        <button
          type="button"
          className="ta-ins-btn-primary"
          data-testid="ta-caselaw-save-btn"
          disabled={!canSave || saving}
          onClick={() => void handleSave()}
        >
          {t('caseLaw.saveBtn')}
        </button>
        <button
          type="button"
          className="ta-ins-btn-secondary"
          data-testid="ta-caselaw-cancel-btn"
          onClick={onCancel}
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
