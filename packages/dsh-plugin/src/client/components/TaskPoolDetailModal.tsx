import { Fragment, useEffect, useState, type ReactNode } from 'react';
import {
  IconCheckCircleFillRegular,
  IconCheckOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconWarningOutlineRegular,
  writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type {
  LocalTaskLeaseState,
  LocalTaskPoolEntry,
  ReadBoardMessagesResult,
  Room,
  TaskInspectResult,
  TaskPoolProjection,
} from '../../shared/api.ts';
import { computeTaskPlanProgress } from '../../shared/plan-progress.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import { avatarBackground, avatarInitials, formatShortTime, formatTemplate } from '../utils.ts';

export type TaskPoolInspectTarget =
  | { readonly kind: 'local'; readonly entry: LocalTaskPoolEntry; readonly initialBoardId?: string }
  | { readonly kind: 'remote'; readonly projection: TaskPoolProjection; readonly initialBoardId?: string }
  | { readonly kind: 'board'; readonly boardId: string };

interface TaskPoolDetailModalProps {
  readonly target: TaskPoolInspectTarget | null;
  readonly ephemeralBoards: readonly Room[];
  readonly taskInspectCache: Readonly<Record<string, TaskInspectResult>>;
  readonly boardTranscriptCache: Readonly<Record<string, ReadBoardMessagesResult>>;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onClose: () => void;
  readonly onInspectTask: (taskId: string) => Promise<TaskInspectResult>;
  readonly onInspectBoard: (roomId: string) => Promise<ReadBoardMessagesResult>;
  readonly onForceCloseBoard: (roomId: string, summary?: string) => Promise<void>;
}

function middleTruncate(text: string, maxLen = 36): string {
  if (text.length <= maxLen) return text;
  const keep = Math.max(4, Math.floor((maxLen - 3) / 2));
  if (keep * 2 + 3 >= text.length) return text;
  return `${text.slice(0, keep)}...${text.slice(-keep)}`;
}

function pathBasename(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, '');
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  return idx >= 0 ? cleaned.slice(idx + 1) || cleaned : cleaned;
}

function formatTtlCompact(expiresAt: number | null | undefined, isOpen: boolean, t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string): string {
  if (!isOpen) return t('swarm.ttlArchived');
  if (!expiresAt) return '—';
  const remainingMs = expiresAt - Date.now();
  if (remainingMs <= 0) return t('swarm.ttlExpired');
  const totalMins = Math.ceil(remainingMs / 60_000);
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  const time = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
  return formatTemplate(t('swarm.ttlRemaining'), { time });
}

function parseLeadingRoute(content: string): { readonly targetHandle: string | null; readonly body: string } {
  const match = /^@([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})[\s,，:：]+([\s\S]+)$/.exec(content.trim());
  if (!match?.[1] || !match[2]) {
    return { targetHandle: null, body: content };
  }
  return { targetHandle: match[1], body: match[2].trim() };
}

/**
 * Lightly highlights backticked spans and technical code tokens (identifiers, error codes, filenames)
 * inside flat timeline prose without heavy markdown parsing overhead.
 */
function renderInlineProse(text: string): ReactNode {
  const pattern = /(`[^`]+`|\b(?:ERR_[A-Z0-9_]+|WORK_SESSION_BUSY|LocalTaskPoolManager|callDepth\s*>=\s*\d+|[a-z0-9_-]+\.(?:ts|tsx|mjs|js|json|md))\b)/g;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let idx = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<Fragment key={`t-${idx++}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const raw = match[0];
    const clean = raw.startsWith('`') && raw.endsWith('`') ? raw.slice(1, -1) : raw;
    parts.push(<code key={`c-${idx++}`} className="ta-ins-inline-code">{clean}</code>);
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < text.length) {
    parts.push(<Fragment key={`t-${idx++}`}>{text.slice(lastIndex)}</Fragment>);
  }
  return parts;
}

function leaseLabel(
  state: LocalTaskLeaseState,
  t: (key: TailAgentLocaleKey) => string,
): string {
  switch (state) {
    case 'busy':
      return t('swarm.leaseBusy');
    case 'stale':
      return t('swarm.leaseStale');
    case 'closed':
      return t('swarm.leaseClosed');
    default:
      return t('swarm.leaseIdle');
  }
}

export function TaskPoolDetailModal({
  target,
  ephemeralBoards,
  taskInspectCache,
  boardTranscriptCache,
  t,
  onClose,
  onInspectTask,
  onInspectBoard,
  onForceCloseBoard,
}: TaskPoolDetailModalProps) {
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);
  const [closingBoard, setClosingBoard] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const boardIds: readonly string[] = !target
    ? []
    : target.kind === 'board'
      ? [target.boardId]
      : target.kind === 'local'
        ? target.entry.boardRoomIds
        : target.projection.boardRoomIds;

  const targetKey = !target
    ? null
    : target.kind === 'local'
      ? `local:${target.entry.taskId}`
      : target.kind === 'remote'
        ? `remote:${target.projection.taskId}`
        : `board:${target.boardId}`;

  useEffect(() => {
    if (!target) {
      setActiveBoardId(null);
      return;
    }
    if (target.kind === 'local') {
      void onInspectTask(target.entry.taskId).catch(() => {});
    }
    const nextBoardId =
      target.kind === 'board'
        ? target.boardId
        : (target.initialBoardId && boardIds.includes(target.initialBoardId)
            ? target.initialBoardId
            : (boardIds[0] ?? null));
    setActiveBoardId(nextBoardId);
  }, [targetKey]);

  useEffect(() => {
    if (!activeBoardId) return;
    void onInspectBoard(activeBoardId).catch(() => {});
  }, [activeBoardId, onInspectBoard]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  if (!target) return null;

  const localInspect = target.kind === 'local' ? taskInspectCache[target.entry.taskId] : undefined;
  const localEntry = target.kind === 'local' ? (localInspect?.entry ?? target.entry) : null;
  const remoteProj = target.kind === 'remote' ? target.projection : null;
  const boardTranscript = activeBoardId ? boardTranscriptCache[activeBoardId] : undefined;
  const boardMeta = activeBoardId ? ephemeralBoards.find((b) => b.roomId === activeBoardId) : undefined;

  const sheetTitle = target.kind === 'board'
    ? (boardTranscript?.topic || boardMeta?.name || t('swarm.boardViewerTitle'))
    : target.kind === 'local'
      ? localEntry!.title
      : remoteProj!.title;

  const nodeLabel = localEntry
    ? (localEntry.ownerHandle || 'local')
    : remoteProj
      ? (remoteProj.ownerHandle || remoteProj.ownerDisplayName)
      : (boardMeta?.members.find((m) => m.kind === 'agent' && m.peerId === (boardMeta.initiatorPeerId ?? boardMeta.ownerPeerId))?.handle ?? 'swarm');

  const taskIdDisplay = localEntry
    ? localEntry.taskId
    : remoteProj
      ? remoteProj.taskId
      : (boardTranscript?.parentTaskRef || activeBoardId || '');

  const leaseState: LocalTaskLeaseState = localEntry
    ? localEntry.workSession.leaseState
    : remoteProj
      ? remoteProj.leaseState
      : (boardMeta?.closedAt ? 'closed' : 'idle');

  const leaseDotTone =
    leaseState === 'busy'
      ? 'ta-dot-blue'
      : leaseState === 'stale'
        ? 'ta-dot-amber'
        : 'ta-dot-green';

  const boardState = boardTranscript?.boardState ?? boardMeta?.boardState ?? (boardMeta?.closedAt ? 'archived' : 'open');
  const isBoardOpen = Boolean(activeBoardId && (boardState === 'open' || boardState === 'draining'));

  const planSteps = localEntry ? localEntry.planSteps : (remoteProj ? remoteProj.planSteps : []);
  const planProgress = planSteps.length > 0 ? computeTaskPlanProgress(planSteps) : null;
  const summaryText = localEntry ? localEntry.lastSummary : (remoteProj ? remoteProj.lastSummary : '');
  const turnCount = localEntry ? localEntry.workSession.turnCount : (remoteProj ? remoteProj.turnCount : 0);
  const mode = localEntry ? localEntry.mode : (remoteProj ? remoteProj.mode : null);
  const branch = localEntry ? localEntry.branch : (remoteProj ? remoteProj.branch : null);
  const fullWorkDir = localEntry ? localEntry.workDir : (remoteProj ? remoteProj.projectLabel : null);
  const repoBasename = fullWorkDir ? pathBasename(fullWorkDir) : null;
  const baseSha = localEntry?.workSession.baseCommitSha ?? null;
  const headDrifted = Boolean(localInspect?.headDrifted);
  const callDepth = boardTranscript?.callDepth ?? boardMeta?.callDepth ?? 0;
  const traceId = boardTranscript?.traceId ?? boardMeta?.traceId ?? null;
  const expiresAt = boardTranscript?.expiresAt ?? boardMeta?.expiresAt ?? null;
  const boardMessages = boardTranscript?.messages ?? [];

  const handleCopy = (key: string, value: string) => {
    void writeClipboard(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1400);
  };

  const handleForceClose = async () => {
    if (!activeBoardId || closingBoard) return;
    setClosingBoard(true);
    try {
      await onForceCloseBoard(activeBoardId, 'Force-closed from Swarm Inspector');
      await onInspectBoard(activeBoardId).catch(() => {});
    } finally {
      setClosingBoard(false);
    }
  };

  return (
    <div
      className="ta-ins-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={sheetTitle}
      data-testid="ta-task-pool-detail-modal"
      onClick={onClose}
    >
      <div
        className="ta-ins-sheet"
        data-testid="ta-inspector-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Clean Single Top Header Bar (zero bottom footer bar) */}
        <header className="ta-ins-header">
          <div className="ta-ins-header-left">
            <div className="ta-ins-breadcrumb">
              <span className="ta-ins-crumb-node">{nodeLabel}</span>
              {taskIdDisplay && (
                <>
                  <span className="ta-ins-crumb-sep" aria-hidden="true">/</span>
                  <span className="ta-ins-crumb-id ta-mono">{taskIdDisplay}</span>
                </>
              )}
              <span className="ta-ins-crumb-sep" aria-hidden="true">·</span>
              <span className="ta-ins-status-inline">
                <span className={`ta-ins-dot ${leaseDotTone}`} aria-hidden="true" />
                <span>{leaseLabel(leaseState, t)}</span>
              </span>
            </div>
            <h2 className="ta-ins-title">{sheetTitle}</h2>
          </div>

          <button
            type="button"
            className="ta-ins-close-btn"
            data-testid="ta-inspector-close-btn"
            aria-label={t('common.close')}
            onClick={onClose}
          >
            <IconCloseOutlineRegular size={16} />
          </button>
        </header>

        {/* Two-Column Split Body: 65% Reading Stage | 1px Hairline | 35% Properties Sidebar */}
        <div className="ta-ins-body">
          {/* LEFT: Main Reading Stage (ZERO nested cards!) */}
          <div className="ta-ins-main" data-testid="ta-inspector-main">
            {(localEntry || remoteProj) && (
              <section className="ta-ins-overview">
                {summaryText && (
                  <p className="ta-ins-summary">{summaryText}</p>
                )}

                {planProgress && planProgress.total > 0 && (
                  <div className="ta-ins-plan">
                    <div className="ta-ins-plan-bar-row">
                      <div className="ta-ins-progress-track">
                        <span
                          className="ta-ins-progress-fill"
                          style={{ width: `${planProgress.percent ?? 0}%` }}
                        />
                      </div>
                      <span className="ta-ins-plan-count">
                        {formatTemplate(t('swarm.progressDone'), {
                          done: planProgress.doneCount,
                          total: planProgress.total,
                        })}
                      </span>
                    </div>

                    <ul className="ta-ins-checklist">
                      {planSteps.map((step) => (
                        <li key={step.id} className={`ta-ins-check-row ta-step-${step.status}`}>
                          <span className="ta-ins-check-glyph" aria-hidden="true">
                            {step.status === 'done'
                              ? <IconCheckCircleFillRegular size={14} />
                              : step.status === 'blocked'
                                ? <IconWarningOutlineRegular size={13} />
                                : <span className={`ta-ins-step-dot ta-${step.status}`} />}
                          </span>
                          <span className="ta-ins-check-text">{step.title}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {(localEntry || remoteProj) && (
              <div className="ta-ins-divider" role="separator" />
            )}

            {/* Flat Agent Collaboration Timeline (Linear / GitHub PR / Slack-Thread style) */}
            <section className="ta-ins-board-section" data-testid="ta-swarm-board-viewer">
              <div className="ta-ins-board-head">
                <h3 className="ta-ins-section-heading">{t('swarm.boardViewerTitle')}</h3>
                {activeBoardId && (
                  <span className="ta-ins-board-meta">
                    {formatTemplate(t('swarm.boardMetaInline'), {
                      count: boardMessages.length,
                      depth: callDepth,
                      state: boardState,
                    })}
                  </span>
                )}
              </div>

              {boardIds.length > 1 && (
                <div className="ta-ins-board-tabs">
                  {boardIds.map((bid) => {
                    const meta = ephemeralBoards.find((b) => b.roomId === bid);
                    return (
                      <button
                        key={bid}
                        type="button"
                        className={`ta-ins-board-tab${bid === activeBoardId ? ' ta-active' : ''}`}
                        onClick={() => setActiveBoardId(bid)}
                      >
                        {meta?.name ?? bid.slice(0, 14)}
                      </button>
                    );
                  })}
                </div>
              )}

              {boardTranscript?.closeSummary && (
                <div className="ta-ins-archive-note">
                  <span className="ta-ins-archive-label">{t('swarm.boardArchiveSummary')}</span>
                  <span>{boardTranscript.closeSummary}</span>
                </div>
              )}

              {!activeBoardId ? (
                <p className="ta-ins-quiet-empty">{t('swarm.noBoardHint')}</p>
              ) : !boardTranscript ? (
                <p className="ta-ins-quiet-empty">{t('common.loading')}</p>
              ) : boardMessages.length === 0 ? (
                <p className="ta-ins-quiet-empty">{t('swarm.boardEmpty')}</p>
              ) : (
                <div className="ta-ins-timeline" data-testid="ta-swarm-board-messages">
                  {boardMessages.map((msg, index) => {
                    const isLast = index === boardMessages.length - 1;
                    const parsed = parseLeadingRoute(msg.content);
                    return (
                      <article key={msg.messageId} className="ta-ins-tl-item">
                        <div className="ta-ins-tl-rail">
                          <span
                            className="ta-ins-tl-avatar"
                            style={{ background: avatarBackground(msg.senderMemberId) }}
                            aria-hidden="true"
                          >
                            {avatarInitials(msg.senderHandle)}
                          </span>
                          {!isLast && <span className="ta-ins-tl-line" aria-hidden="true" />}
                        </div>
                        <div className={`ta-ins-tl-content${isLast ? ' ta-is-last' : ''}`}>
                          <div className="ta-ins-tl-head">
                            <span className="ta-ins-tl-who">
                              <span className="ta-ins-tl-sender">@{msg.senderHandle}</span>
                              {parsed.targetHandle && (
                                <span className="ta-ins-tl-route">
                                  <span aria-hidden="true">→</span> @{parsed.targetHandle}
                                </span>
                              )}
                            </span>
                            <span className="ta-ins-tl-time">
                              #{msg.seq} · {formatShortTime(msg.createdAt)}
                            </span>
                          </div>
                          <div className="ta-ins-tl-prose">
                            {renderInlineProse(parsed.body)}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* RIGHT: Linear Properties Sidebar (276px, tinted surface, ZERO nested cards) */}
          <aside className="ta-ins-rail" data-testid="ta-swarm-binding-card">
            {(localEntry || remoteProj) && (
              <>
                <div className="ta-ins-rail-section">
                  <div className="ta-ins-rail-label">{t('swarm.lineageTitle')}</div>
                  <ol className="ta-ins-lineage">
                    {/* Node 1: Task */}
                    <li className="ta-ins-lin-node">
                      <span className="ta-ins-lin-track" aria-hidden="true">
                        <span className="ta-ins-lin-dot ta-dot-primary" />
                        <span className="ta-ins-lin-bar" />
                      </span>
                      <div className="ta-ins-lin-body">
                        <div className="ta-ins-lin-head">
                          <span className="ta-ins-lin-kind">Task</span>
                          {mode && <span className="ta-ins-lin-tag ta-mono">{mode}</span>}
                        </div>
                        <div className="ta-ins-lin-val-row">
                          <span className="ta-ins-lin-val ta-mono" title={taskIdDisplay}>
                            {middleTruncate(taskIdDisplay, 24)}
                          </span>
                          <button
                            type="button"
                            className="ta-ins-copy-btn"
                            aria-label={t('common.copy')}
                            onClick={() => handleCopy('taskId', taskIdDisplay)}
                          >
                            {copiedKey === 'taskId'
                              ? <IconCheckOutlineRegular size={12} />
                              : <IconCopyOutlineRegular size={12} />}
                          </button>
                        </div>
                      </div>
                    </li>

                    {/* Node 2: Workspace */}
                    <li className="ta-ins-lin-node">
                      <span className="ta-ins-lin-track" aria-hidden="true">
                        <span className="ta-ins-lin-dot" />
                        {localEntry && <span className="ta-ins-lin-bar" />}
                      </span>
                      <div className="ta-ins-lin-body">
                        <div className="ta-ins-lin-head">
                          <span className="ta-ins-lin-kind">Workspace</span>
                          {(branch || baseSha) && (
                            <span className="ta-ins-lin-meta ta-mono">
                              {branch ?? 'detached'}
                              {baseSha ? ` · @${baseSha.slice(0, 7)}` : ''}
                            </span>
                          )}
                        </div>
                        {repoBasename && (
                          <div className="ta-ins-lin-val-row">
                            <span className="ta-ins-lin-repo">{repoBasename}</span>
                            {fullWorkDir && (
                              <button
                                type="button"
                                className="ta-ins-copy-btn"
                                aria-label={t('common.copy')}
                                onClick={() => handleCopy('workDir', fullWorkDir)}
                              >
                                {copiedKey === 'workDir'
                                  ? <IconCheckOutlineRegular size={12} />
                                  : <IconCopyOutlineRegular size={12} />}
                              </button>
                            )}
                          </div>
                        )}
                        {fullWorkDir && fullWorkDir !== repoBasename && (
                          <div className="ta-ins-lin-subpath ta-mono" title={fullWorkDir}>
                            {middleTruncate(fullWorkDir, 32)}
                          </div>
                        )}
                      </div>
                    </li>

                    {/* Node 3: WorkSession */}
                    {localEntry && (
                      <li className="ta-ins-lin-node ta-is-last">
                        <span className="ta-ins-lin-track" aria-hidden="true">
                          <span className={`ta-ins-lin-dot ${headDrifted ? 'ta-dot-amber' : 'ta-dot-green'}`} />
                        </span>
                        <div className="ta-ins-lin-body">
                          <div className="ta-ins-lin-head">
                            <span className="ta-ins-lin-kind">WorkSession</span>
                            <span className="ta-ins-lin-tag ta-mono">{localEntry.workSession.runner}</span>
                          </div>
                          <div className="ta-ins-lin-val-row">
                            <span
                              className="ta-ins-lin-val ta-mono"
                              title={localEntry.workSession.externalSessionId}
                            >
                              {middleTruncate(localEntry.workSession.externalSessionId, 24)}
                            </span>
                            <button
                              type="button"
                              className="ta-ins-copy-btn"
                              aria-label={t('common.copy')}
                              onClick={() => handleCopy('workSession', localEntry.workSession.externalSessionId)}
                            >
                              {copiedKey === 'workSession'
                                ? <IconCheckOutlineRegular size={12} />
                                : <IconCopyOutlineRegular size={12} />}
                            </button>
                          </div>
                          <div className="ta-ins-lin-sub">
                            {mode === 'blind-review'
                              ? formatTemplate(t('swarm.blindFreshMeta'), { count: turnCount })
                              : formatTemplate(t('swarm.warmReuseMeta'), { count: turnCount })}
                          </div>
                          <div className={`ta-ins-lin-health${headDrifted ? ' ta-warn' : ''}`}>
                            {headDrifted ? t('swarm.headDriftedNote') : t('swarm.headCleanNote')}
                          </div>
                        </div>
                      </li>
                    )}
                  </ol>
                </div>

                <div className="ta-ins-rail-divider" role="separator" />
              </>
            )}

            {/* Section 2: Runtime Properties (clean Linear 2-col key-value rows) */}
            <div className="ta-ins-rail-section">
              <div className="ta-ins-rail-label">{t('swarm.runtimeTitle')}</div>
              <dl className="ta-ins-props">
                <div className="ta-ins-prop-row">
                  <dt>{t('swarm.propNode')}</dt>
                  <dd className="ta-mono">{nodeLabel}</dd>
                </div>
                <div className="ta-ins-prop-row">
                  <dt>{t('swarm.propLease')}</dt>
                  <dd className="ta-ins-prop-status">
                    <span className={`ta-ins-dot ${leaseDotTone}`} aria-hidden="true" />
                    <span>{leaseLabel(leaseState, t)}</span>
                  </dd>
                </div>
                {activeBoardId && (
                  <>
                    <div className="ta-ins-prop-row">
                      <dt>{t('swarm.propDepth')}</dt>
                      <dd className="ta-mono">depth {callDepth} / 3</dd>
                    </div>
                    {traceId && (
                      <div className="ta-ins-prop-row">
                        <dt>{t('swarm.propTrace')}</dt>
                        <dd className="ta-ins-prop-copyable">
                          <span className="ta-mono" title={traceId}>{middleTruncate(traceId, 18)}</span>
                          <button
                            type="button"
                            className="ta-ins-copy-btn ta-always-soft"
                            aria-label={t('common.copy')}
                            onClick={() => handleCopy('traceId', traceId)}
                          >
                            {copiedKey === 'traceId'
                              ? <IconCheckOutlineRegular size={11} />
                              : <IconCopyOutlineRegular size={11} />}
                          </button>
                        </dd>
                      </div>
                    )}
                    <div className="ta-ins-prop-row">
                      <dt>{t('swarm.propTtl')}</dt>
                      <dd>{formatTtlCompact(expiresAt, isBoardOpen, t)}</dd>
                    </div>
                  </>
                )}
              </dl>
            </div>

            {/* Bottom subtle danger action tucked cleanly at rail bottom (never above messages!) */}
            {isBoardOpen && (
              <div className="ta-ins-rail-footer">
                <button
                  type="button"
                  className="ta-ins-force-close-btn"
                  data-testid="ta-board-force-close-btn"
                  disabled={closingBoard}
                  onClick={() => void handleForceClose()}
                >
                  {t('swarm.forceCloseBoardFull')}
                </button>
                <p className="ta-ins-force-close-hint">{t('swarm.forceCloseHint')}</p>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
