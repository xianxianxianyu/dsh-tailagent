import { useState } from 'react';
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { AgentToolApprovalDecision } from '../../shared/api.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import type { NeedsYouItem } from '../studio/needs-you.ts';

interface NeedsYouCardProps {
  readonly items: readonly NeedsYouItem[];
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onDecideToolApproval: (
    roomId: string,
    agentMemberId: string,
    approvalId: string,
    decision: AgentToolApprovalDecision,
  ) => Promise<void>;
  readonly onDecideWakeApproval: (approvalId: string, decision: 'approve' | 'deny') => Promise<void>;
  readonly onJumpToMessage: (roomId: string, seq: number) => void;
  readonly onSelectPlanTask: (roomId: string, taskId: string) => void;
  readonly onOpenTaskInspector: (item: Extract<NeedsYouItem, { readonly kind: 'task_stale' | 'task_blocked' }>) => void;
  readonly onOpenWatchAlert?: (item: Extract<NeedsYouItem, { readonly kind: 'watch_alert' }>) => void;
}

function itemKindLabel(
  item: NeedsYouItem,
  t: (key: TailAgentLocaleKey) => string,
): string {
  switch (item.kind) {
    case 'approval':
    case 'wake_approval':
      return t('needsYou.kindApproval');
    case 'plan_confirm':
      return t('needsYou.kindPlan');
    case 'ui_card':
      return t('needsYou.kindCard');
    case 'task_stale':
      return t('needsYou.kindStale');
    case 'task_blocked':
      return t('needsYou.kindBlocked');
    case 'watch_alert':
      return t('needsYou.kindWatch');
  }
}

function itemToneClass(item: NeedsYouItem): string {
  switch (item.kind) {
    case 'approval':
    case 'wake_approval':
      return 'ta-tone-amber';
    case 'plan_confirm':
    case 'ui_card':
      return 'ta-tone-blue';
    case 'task_stale':
      return 'ta-tone-amber';
    case 'task_blocked':
      return 'ta-tone-red';
    case 'watch_alert':
      return item.severity === 'error' ? 'ta-tone-red' : 'ta-tone-amber';
  }
}

/**
 * Sticky right-rail Needs You attention queue.
 * Zero-Noise Invariant: renders literally nothing (`null`, 0px) when `items.length === 0`.
 */
export function NeedsYouCard({
  items,
  t,
  onDecideToolApproval,
  onDecideWakeApproval,
  onJumpToMessage,
  onSelectPlanTask,
  onOpenTaskInspector,
  onOpenWatchAlert,
}: NeedsYouCardProps) {
  const [busyIds, setBusyIds] = useState<Readonly<Record<string, boolean>>>({});

  if (items.length === 0) return null;

  const runDecision = async (id: string, fn: () => Promise<void>) => {
    setBusyIds((prev) => ({ ...prev, [id]: true }));
    try {
      await fn();
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  return (
    <section
      className="ta-needs-you-card"
      data-testid="ta-needs-you-card"
      aria-label={t('needsYou.title')}
    >
      <div className="ta-needs-you-head">
        <span className="ta-needs-you-title">
          <span className="ta-needs-you-dot" aria-hidden="true" />
          <span>{t('needsYou.title')}</span>
        </span>
        <span className="ta-needs-you-count" data-testid="ta-needs-you-count">
          {items.length}
        </span>
      </div>

      <ul className="ta-needs-you-list">
        {items.map((item) => {
          const isBusy = Boolean(busyIds[item.id]);
          const toneClass = itemToneClass(item);

          if (item.kind === 'approval') {
            return (
              <li key={item.id} className="ta-ny-row ta-ny-row-static" data-testid={`ta-ny-item-${item.kind}`}>
                <div className="ta-ny-row-top">
                  <span className={`ta-ny-kind-pill ${toneClass}`}>{itemKindLabel(item, t)}</span>
                  <span className="ta-ny-sub">{item.subtitle}</span>
                </div>
                <div className="ta-ny-title ta-mono" title={item.title}>{item.title}</div>
                <div className="ta-ny-actions">
                  <button
                    type="button"
                    className="ta-ny-btn ta-ny-btn-approve"
                    data-testid={`ta-ny-approve-${item.approvalId}`}
                    disabled={isBusy}
                    onClick={() =>
                      void runDecision(item.id, () =>
                        onDecideToolApproval(item.roomId, item.agentMemberId, item.approvalId, 'allow'),
                      )
                    }
                  >
                    {t('needsYou.approve')}
                  </button>
                  <button
                    type="button"
                    className="ta-ny-btn ta-ny-btn-deny"
                    data-testid={`ta-ny-deny-${item.approvalId}`}
                    disabled={isBusy}
                    onClick={() =>
                      void runDecision(item.id, () =>
                        onDecideToolApproval(item.roomId, item.agentMemberId, item.approvalId, 'deny'),
                      )
                    }
                  >
                    {t('needsYou.deny')}
                  </button>
                </div>
              </li>
            );
          }

          if (item.kind === 'wake_approval') {
            return (
              <li key={item.id} className="ta-ny-row ta-ny-row-static" data-testid="ta-ny-item-approval">
                <div className="ta-ny-row-top">
                  <span className={`ta-ny-kind-pill ${toneClass}`}>{itemKindLabel(item, t)}</span>
                  <span className="ta-ny-sub">{item.roomName}</span>
                </div>
                <div className="ta-ny-title" title={item.title}>{item.title}</div>
                <div className="ta-ny-actions">
                  <button
                    type="button"
                    className="ta-ny-btn ta-ny-btn-approve"
                    disabled={isBusy}
                    onClick={() => void runDecision(item.id, () => onDecideWakeApproval(item.approvalId, 'approve'))}
                  >
                    {t('needsYou.approve')}
                  </button>
                  <button
                    type="button"
                    className="ta-ny-btn ta-ny-btn-deny"
                    disabled={isBusy}
                    onClick={() => void runDecision(item.id, () => onDecideWakeApproval(item.approvalId, 'deny'))}
                  >
                    {t('needsYou.deny')}
                  </button>
                </div>
              </li>
            );
          }

          const handleActivate = () => {
            if (item.kind === 'ui_card') {
              onJumpToMessage(item.roomId, item.messageSeq);
            } else if (item.kind === 'plan_confirm') {
              onSelectPlanTask(item.roomId, item.taskId);
            } else if (item.kind === 'watch_alert') {
              onOpenWatchAlert?.(item);
            } else {
              onOpenTaskInspector(item);
            }
          };

          return (
            <li key={item.id} className="ta-ny-row-wrap">
              <button
                type="button"
                className="ta-ny-row ta-ny-row-clickable"
                data-testid={`ta-ny-item-${item.kind}`}
                onClick={handleActivate}
              >
                <div className="ta-ny-row-main">
                  <div className="ta-ny-row-top">
                    <span className={`ta-ny-kind-pill ${toneClass}`}>{itemKindLabel(item, t)}</span>
                    <span className="ta-ny-sub">{item.subtitle}</span>
                  </div>
                  <div className="ta-ny-title" title={item.title}>{item.title}</div>
                </div>
                <span className="ta-ny-chevron" aria-hidden="true">
                  <IconChevronRightOutlineRegular size={13} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
