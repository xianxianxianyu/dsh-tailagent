import { useEffect, useRef, useState } from 'react';
import {
  Button,
  IconBranchOutlineRegular,
  IconCloseOutlineRegular,
  IconRefreshOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import {
  DEFAULT_WAKE_EPOCH_TOKEN_BUDGET,
  formatRoomWakeSessionId,
  type Room,
  type RoomWakeEpochRecord,
} from '../../shared/api.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import { formatShortTime, formatTemplate } from '../utils.ts';

interface LocalContextPopoverProps {
  readonly open: boolean;
  readonly room: Room;
  readonly context: RoomWakeEpochRecord | null;
  readonly anchorRef: { readonly current: HTMLElement | null };
  readonly canCycleGuestPolicy?: boolean;
  readonly guestPolicyLabel?: string;
  readonly canCloseRoom?: boolean;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onClose: () => void;
  readonly onResetContext: (roomId: string) => Promise<void>;
  readonly onForkToLocal: (roomId: string) => Promise<void>;
  readonly onCycleGuestPolicy?: () => void;
  readonly onOpenCloseRoom?: () => void;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    const k = tokens / 1000;
    return k >= 100 ? `${Math.round(k)}k` : `${k.toFixed(k >= 10 ? 0 : 1)}k`;
  }
  return String(Math.max(0, Math.round(tokens)));
}

function rotationReasonLabel(
  reason: string,
  t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string,
): string {
  switch (reason) {
    case 'manual_reset':
      return t('context.reason.manual_reset');
    case 'idle_rotate':
      return t('context.reason.idle_rotate');
    case 'token_budget':
      return t('context.reason.token_budget');
    case 'lock_conflict_heal':
      return t('context.reason.lock_conflict_heal');
    default:
      return reason;
  }
}

export function LocalContextPopover({
  open,
  room,
  context,
  anchorRef,
  canCycleGuestPolicy = false,
  guestPolicyLabel,
  canCloseRoom = false,
  t,
  onClose,
  onResetContext,
  onForkToLocal,
  onCycleGuestPolicy,
  onOpenCloseRoom,
}: LocalContextPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [busyAction, setBusyAction] = useState<'reset' | 'fork' | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, anchorRef, onClose]);

  if (!open) return null;

  const epoch = context?.epoch ?? 1;
  const sessionId = context?.sessionId ?? formatRoomWakeSessionId(room.roomId, epoch);
  const surfaceTokens = context?.surfaceTokens ?? 0;
  const budget = DEFAULT_WAKE_EPOCH_TOKEN_BUDGET;
  const ratio = budget > 0 ? Math.min(1, Math.max(0, surfaceTokens / budget)) : 0;
  const percent = Math.round(ratio * 100);
  const barTone = percent >= 95 ? ' ta-danger' : percent >= 80 ? ' ta-warn' : '';
  const lastWakeLabel = context?.lastWakeAt ? formatShortTime(context.lastWakeAt) : t('context.neverWoken');

  const handleReset = async () => {
    if (busyAction !== null) return;
    setBusyAction('reset');
    try {
      await onResetContext(room.roomId);
      onClose();
    } catch {
      // Toast surfaced by parent handler.
    } finally {
      setBusyAction(null);
    }
  };

  const handleFork = async () => {
    if (busyAction !== null) return;
    setBusyAction('fork');
    try {
      await onForkToLocal(room.roomId);
      onClose();
    } catch {
      // Toast surfaced by parent handler.
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      ref={panelRef}
      className="ta-context-popover"
      role="dialog"
      aria-label={t('context.popoverAria')}
      data-testid="ta-context-popover"
    >
      <div className="ta-context-popover-head">
        <span className="ta-context-popover-title">{t('context.title')}</span>
        <span className="ta-context-head-right">
          <span className="ta-context-epoch-tag" data-testid="ta-context-epoch-badge">
            e{epoch}
          </span>
          <button
            type="button"
            className="ta-icon-btn"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            <IconCloseOutlineRegular size={13} />
          </button>
        </span>
      </div>

      <div className="ta-context-popover-body">
        <div className="ta-context-isolation-row">
          <span className="ta-context-isolation-dot" aria-hidden="true" />
          <span className="ta-context-isolation-text">{t('context.isolationStatus')}</span>
        </div>

        <div className="ta-context-meter-block">
          <div className="ta-context-meter-head">
            <span>{t('context.watermarkLabel')}</span>
            <span className="ta-context-meter-value">
              {formatCompactTokens(surfaceTokens)} / {formatCompactTokens(budget)}
            </span>
          </div>
          <div className="ta-context-meter-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <span className={`ta-context-meter-fill${barTone}`} style={{ width: `${percent}%` }} />
          </div>
          <div className="ta-context-meta-row">
            <span>{formatTemplate(t('context.lastWake'), { time: lastWakeLabel })}</span>
            {epoch > 1 && context?.rotationReason && (
              <span className="ta-context-reason-tag">{rotationReasonLabel(context.rotationReason, t)}</span>
            )}
          </div>
          <div className="ta-context-session-id" title={sessionId}>
            {sessionId}
          </div>
        </div>

        <div className="ta-context-actions">
          <Button
            variant="outline"
            size="sm"
            data-testid="ta-context-reset-btn"
            icon={<IconRefreshOutlineRegular size={13} />}
            disabled={busyAction !== null}
            onClick={() => void handleReset()}
          >
            {busyAction === 'reset' ? t('context.resetting') : t('context.resetBtn')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            data-testid="ta-context-fork-btn"
            icon={<IconBranchOutlineRegular size={13} />}
            disabled={busyAction !== null}
            onClick={() => void handleFork()}
          >
            {busyAction === 'fork' ? t('context.forking') : t('context.forkBtn')}
          </Button>
        </div>

        <p className="ta-context-hint">{t('context.hint')}</p>

        {(canCycleGuestPolicy || canCloseRoom) && (
          <div className="ta-context-room-ops">
            {canCycleGuestPolicy && onCycleGuestPolicy && guestPolicyLabel && (
              <button
                type="button"
                className="ta-context-op-row"
                data-testid="ta-guest-policy-select"
                onClick={onCycleGuestPolicy}
              >
                <span>{t('modal.inviteLan.policyLabel')}</span>
                <span className="ta-context-op-value">{guestPolicyLabel}</span>
              </button>
            )}
            {canCloseRoom && onOpenCloseRoom && (
              <button
                type="button"
                className="ta-context-op-row ta-danger"
                data-testid="ta-close-room-btn"
                onClick={() => {
                  onClose();
                  onOpenCloseRoom();
                }}
              >
                <span>{t('room.closeRoom')}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
