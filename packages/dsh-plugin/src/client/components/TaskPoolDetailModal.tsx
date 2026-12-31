import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  FenceCodeBlock,
  IconCheckCircleFillRegular,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconWarningOutlineRegular,
  writeClipboard,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type {
  LocalTaskLeaseState,
  LocalTaskPoolEntry,
  MergeStrategy,
  ReadBoardMessagesResult,
  Room,
  TaskChangesResult,
  TaskCleanupWorktreeResult,
  TaskInspectResult,
  TaskLandMode,
  TaskLandResult,
  TaskLiveTailResult,
  TaskPoolProjection,
  TaskRecord,
  TaskRuntimeTelemetry,
  TaskSteerEntry,
  TaskUsageMetrics,
} from '../../shared/api.ts';
import { computeTaskPlanProgress } from '../../shared/plan-progress.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import { SandboxedArtifactFrame } from '../markdown/SandboxedArtifactFrame.tsx';
import { RecordCaseLawPopover, type RecordCaseLawDraft } from './RecordCaseLawPopover.tsx';
import { avatarBackground, avatarInitials, formatShortTime, formatTemplate } from '../utils.ts';

export type TaskPoolInspectTarget =
  | { readonly kind: 'local'; readonly entry: LocalTaskPoolEntry; readonly initialBoardId?: string; readonly initialTab?: 'progress' | 'changes' }
  | { readonly kind: 'remote'; readonly projection: TaskPoolProjection; readonly initialBoardId?: string; readonly initialTab?: 'progress' | 'changes' }
  | { readonly kind: 'room_task'; readonly task: TaskRecord; readonly workDirLabel?: string; readonly branch?: string | null; readonly initialTab?: 'progress' | 'changes' }
  | { readonly kind: 'board'; readonly boardId: string };

interface TaskPoolDetailModalProps {
  readonly target: TaskPoolInspectTarget | null;
  readonly ephemeralBoards: readonly Room[];
  readonly taskInspectCache: Readonly<Record<string, TaskInspectResult>>;
  readonly taskChangesCache: Readonly<Record<string, TaskChangesResult>>;
  readonly taskLiveTailCache: Readonly<Record<string, TaskLiveTailResult>>;
  readonly taskTelemetryById: Readonly<Record<string, TaskRuntimeTelemetry>>;
  readonly boardTranscriptCache: Readonly<Record<string, ReadBoardMessagesResult>>;
  readonly selfPeerId: string | null;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onClose: () => void;
  readonly onInspectTask: (taskId: string) => Promise<TaskInspectResult>;
  readonly onLoadTaskChanges: (input: { readonly taskId: string; readonly peerId?: string }) => Promise<TaskChangesResult>;
  readonly onLoadTaskLiveTail: (input: { readonly taskId: string; readonly peerId?: string }) => Promise<TaskLiveTailResult>;
  readonly onContinueWithFeedback: (input: {
    readonly taskId: string;
    readonly message: string;
    readonly filePath?: string;
    readonly lineRef?: string;
    readonly peerId?: string;
  }) => Promise<unknown>;
  readonly onLandTask: (input: {
    readonly taskId: string;
    readonly mode: TaskLandMode;
    readonly confirmed: boolean;
    readonly strategy?: MergeStrategy;
    readonly baseBranch?: string | null;
    readonly peerId?: string;
  }) => Promise<TaskLandResult>;
  readonly onCleanupWorktree: (input: {
    readonly taskId: string;
    readonly force?: boolean;
    readonly peerId?: string;
  }) => Promise<TaskCleanupWorktreeResult>;
  readonly onSteerTask: (input: {
    readonly taskId: string;
    readonly message: string;
    readonly peerId?: string;
  }) => Promise<{ readonly ok: true; readonly steer: TaskSteerEntry; readonly telemetry: TaskRuntimeTelemetry }>;
  readonly onStopTask?: (taskId: string) => Promise<unknown>;
  readonly onRecordCaseLaw?: (draft: RecordCaseLawDraft) => Promise<void>;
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

function formatElapsedCompact(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const secs = Math.floor(safe / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSec = secs % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

function formatTokensCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.max(0, Math.floor(n)));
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

function stripFileDiffPreamble(rawDiff: string): string {
  const lines = rawDiff.split('\n');
  const hunkIdx = lines.findIndex((line) => line.startsWith('@@'));
  return hunkIdx > 0 ? lines.slice(hunkIdx).join('\n') : rawDiff;
}

function fileStatusCode(status: string): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'untracked':
      return '?';
    default:
      return 'M';
  }
}

export function TaskPoolDetailModal({
  target,
  ephemeralBoards,
  taskInspectCache,
  taskChangesCache,
  taskLiveTailCache,
  taskTelemetryById,
  boardTranscriptCache,
  selfPeerId,
  t,
  onClose,
  onInspectTask,
  onLoadTaskChanges,
  onLoadTaskLiveTail,
  onContinueWithFeedback,
  onLandTask,
  onCleanupWorktree,
  onSteerTask,
  onStopTask,
  onRecordCaseLaw,
  onInspectBoard,
  onForceCloseBoard,
}: TaskPoolDetailModalProps) {
  const [activeTab, setActiveTab] = useState<'progress' | 'changes'>('progress');
  const [userPickedTab, setUserPickedTab] = useState(false);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);
  const [closingBoard, setClosingBoard] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [caseLawTargetId, setCaseLawTargetId] = useState<string | null>(null);

  // Changes & Artifacts state
  const [loadingChanges, setLoadingChanges] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [expandedFiles, setExpandedFiles] = useState<Readonly<Record<string, boolean>>>({});
  const [verifySnippetOpen, setVerifySnippetOpen] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ readonly src: string; readonly name: string } | null>(null);

  // Live Tail + Soft Steer state
  const [liveTailOpen, setLiveTailOpen] = useState(false);
  const [tailPaused, setTailPaused] = useState(false);
  const tailScrollRef = useRef<HTMLDivElement>(null);
  const [steerInput, setSteerInput] = useState('');
  const [sendingSteer, setSendingSteer] = useState(false);
  const [stoppingTask, setStoppingTask] = useState(false);

  // Grounded Bottom Action Inline Drawers (ZERO nested modals!)
  const [activeActionDrawer, setActiveActionDrawer] = useState<'none' | 'feedback' | 'land' | 'cleanup'>('none');
  const [feedbackText, setFeedbackText] = useState('');
  const [feedbackFile, setFeedbackFile] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [landMode, setLandMode] = useState<TaskLandMode>('merge');
  const [cleanupForce, setCleanupForce] = useState(false);

  const markdownLabels = useMemo<MarkdownLabels>(
    () => ({
      code: {
        copyLabel: t('common.copy'),
        copiedLabel: t('common.copied'),
        toolbarLabels: {
          codeLabel: t('msg.codeTitle'),
          wrapLabel: t('msg.codeWrap'),
          unwrapLabel: t('msg.codeUnwrap'),
        },
      },
      footnotes: t('msg.footnotes'),
    }),
    [t],
  );

  const taskId: string | null = !target
    ? null
    : target.kind === 'local'
      ? target.entry.taskId
      : target.kind === 'remote'
        ? target.projection.taskId
        : target.kind === 'room_task'
          ? target.task.taskId
          : null;

  const targetPeerId: string | undefined = !target
    ? undefined
    : target.kind === 'remote'
      ? target.projection.ownerPeerId
      : target.kind === 'room_task' && target.task.targetPeerId && target.task.targetPeerId !== selfPeerId
        ? target.task.targetPeerId
        : undefined;

  const boardIds: readonly string[] = !target
    ? []
    : target.kind === 'board'
      ? [target.boardId]
      : target.kind === 'local'
        ? target.entry.boardRoomIds
        : target.kind === 'remote'
          ? target.projection.boardRoomIds
          : [];

  const targetKey = !target
    ? null
    : target.kind === 'local'
      ? `local:${target.entry.taskId}`
      : target.kind === 'remote'
        ? `remote:${target.projection.taskId}`
        : target.kind === 'room_task'
          ? `room_task:${target.task.taskId}`
          : `board:${target.boardId}`;

  const cachedChanges = taskId ? taskChangesCache[taskId] : undefined;
  const cachedLiveTail = taskId ? taskLiveTailCache[taskId] : undefined;

  // Reset per-target modal state when switching targets
  useEffect(() => {
    if (!target) {
      setActiveBoardId(null);
      setActiveActionDrawer('none');
      setLightboxImage(null);
      return;
    }
    const explicitTab = target.kind !== 'board' ? target.initialTab : undefined;
    setActiveTab(explicitTab ?? 'progress');
    setUserPickedTab(Boolean(explicitTab));
    setActiveActionDrawer('none');
    setActionError(null);
    setActionSuccess(null);
    setFeedbackText('');
    setFeedbackFile(null);
    setCleanupForce(false);
    setChangesError(null);
    setVerifySnippetOpen(false);
    setLightboxImage(null);
    setTailPaused(false);

    if (target.kind === 'local') {
      void onInspectTask(target.entry.taskId).catch(() => {});
    }
    const nextBoardId =
      target.kind === 'board'
        ? target.boardId
        : (target.kind === 'local' || target.kind === 'remote') && target.initialBoardId && boardIds.includes(target.initialBoardId)
          ? target.initialBoardId
          : (boardIds[0] ?? null);
    setActiveBoardId(nextBoardId);

    if (taskId) {
      setLoadingChanges(true);
      void onLoadTaskChanges({ taskId, ...(targetPeerId ? { peerId: targetPeerId } : {}) })
        .then((res) => {
          setChangesError(null);
          // Auto-expand the first changed file so diff is immediately scannable
          if (res.files.length > 0) {
            setExpandedFiles({ [res.files[0]!.path]: true });
          } else {
            setExpandedFiles({});
          }
        })
        .catch((err) => {
          setChangesError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => setLoadingChanges(false));

      void onLoadTaskLiveTail({ taskId, ...(targetPeerId ? { peerId: targetPeerId } : {}) }).catch(() => {});
    }
  }, [targetKey]);

  // Auto-select Changes & Artifacts when task is completed/review-ready and has file changes
  useEffect(() => {
    if (!target || target.kind === 'board' || userPickedTab || !cachedChanges) return;
    const isCompletedOrReviewReady =
      target.kind === 'room_task'
        ? (target.task.status === 'completed' || target.task.status === 'ready_to_merge' || target.task.status === 'verifying')
        : target.kind === 'local'
          ? (target.entry.workSession.leaseState === 'idle' && target.entry.workSession.turnCount > 0)
          : (target.projection.leaseState === 'idle' && target.projection.turnCount > 0);
    if (isCompletedOrReviewReady && cachedChanges.files.length > 0) {
      setActiveTab('changes');
    }
  }, [target, userPickedTab, cachedChanges]);

  // Poll Live Tail while open and task is running
  const isRunningTask = !target
    ? false
    : target.kind === 'local'
      ? target.entry.workSession.leaseState === 'busy'
      : target.kind === 'remote'
        ? target.projection.leaseState === 'busy'
        : target.kind === 'room_task'
          ? (target.task.status === 'running' || target.task.status === 'dispatching' || target.task.status === 'awaiting_approval')
          : false;

  useEffect(() => {
    if (!taskId || !liveTailOpen) return;
    void onLoadTaskLiveTail({ taskId, ...(targetPeerId ? { peerId: targetPeerId } : {}) }).catch(() => {});
    if (!isRunningTask) return;
    const timer = window.setInterval(() => {
      void onLoadTaskLiveTail({ taskId, ...(targetPeerId ? { peerId: targetPeerId } : {}) }).catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, [taskId, targetPeerId, liveTailOpen, isRunningTask, onLoadTaskLiveTail]);

  // Auto-scroll Live Tail when not paused
  useEffect(() => {
    if (!liveTailOpen || tailPaused) return;
    const el = tailScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [liveTailOpen, tailPaused, cachedLiveTail?.lines.length]);

  useEffect(() => {
    if (!activeBoardId) return;
    void onInspectBoard(activeBoardId).catch(() => {});
  }, [activeBoardId, onInspectBoard]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (lightboxImage) {
          setLightboxImage(null);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [target, onClose, lightboxImage]);

  if (!target) return null;

  const localInspect = target.kind === 'local' ? taskInspectCache[target.entry.taskId] : undefined;
  const localEntry = target.kind === 'local' ? (localInspect?.entry ?? target.entry) : null;
  const remoteProj = target.kind === 'remote' ? target.projection : null;
  const roomTask = target.kind === 'room_task' ? target.task : null;
  const boardTranscript = activeBoardId ? boardTranscriptCache[activeBoardId] : undefined;
  const boardMeta = activeBoardId ? ephemeralBoards.find((b) => b.roomId === activeBoardId) : undefined;
  const telemetry = taskId ? taskTelemetryById[taskId] : undefined;
  const remoteTel = remoteProj?.telemetry;

  const sheetTitle = target.kind === 'board'
    ? (boardTranscript?.topic || boardMeta?.name || t('swarm.boardViewerTitle'))
    : localEntry
      ? localEntry.title
      : remoteProj
        ? remoteProj.title
        : roomTask!.title;

  const nodeLabel = localEntry
    ? (localEntry.ownerHandle || 'local')
    : remoteProj
      ? (remoteProj.ownerHandle || remoteProj.ownerDisplayName)
      : roomTask
        ? (telemetry?.peerName || 'local')
        : (boardMeta?.members.find((m) => m.kind === 'agent' && m.peerId === (boardMeta.initiatorPeerId ?? boardMeta.ownerPeerId))?.handle ?? 'swarm');

  const taskIdDisplay = localEntry
    ? localEntry.taskId
    : remoteProj
      ? remoteProj.taskId
      : roomTask
        ? roomTask.taskId
        : (boardTranscript?.parentTaskRef || activeBoardId || '');

  const leaseState: LocalTaskLeaseState = localEntry
    ? localEntry.workSession.leaseState
    : remoteProj
      ? remoteProj.leaseState
      : roomTask
        ? (roomTask.status === 'running' || roomTask.status === 'dispatching' ? 'busy' : roomTask.status === 'cancelled' || roomTask.status === 'merged' ? 'closed' : 'idle')
        : (boardMeta?.closedAt ? 'closed' : 'idle');

  const isStale = Boolean(telemetry?.isStale || remoteTel?.isStale || leaseState === 'stale');
  const leaseDotTone = isStale
    ? 'ta-dot-amber'
    : leaseState === 'busy'
      ? 'ta-dot-blue'
      : 'ta-dot-green';

  const boardState = boardTranscript?.boardState ?? boardMeta?.boardState ?? (boardMeta?.closedAt ? 'archived' : 'open');
  const isBoardOpen = Boolean(activeBoardId && (boardState === 'open' || boardState === 'draining'));

  const planSteps = localEntry ? localEntry.planSteps : remoteProj ? remoteProj.planSteps : roomTask ? roomTask.planSteps : [];
  const planProgress = planSteps.length > 0 ? computeTaskPlanProgress(planSteps) : null;
  const summaryText = localEntry
    ? localEntry.lastSummary
    : remoteProj
      ? remoteProj.lastSummary
      : roomTask
        ? (roomTask.summary || roomTask.statusSummary || '')
        : '';
  const turnCount = localEntry ? localEntry.workSession.turnCount : remoteProj ? remoteProj.turnCount : roomTask ? roomTask.currentRev : 0;
  const mode = localEntry ? localEntry.mode : remoteProj ? remoteProj.mode : roomTask ? roomTask.mode : null;
  const branch = cachedChanges?.branch ?? (localEntry ? localEntry.branch : remoteProj ? remoteProj.branch : target.kind === 'room_task' ? (target.branch ?? null) : null);
  const fullWorkDir = localEntry ? localEntry.workDir : remoteProj ? remoteProj.projectLabel : target.kind === 'room_task' ? (target.workDirLabel ?? null) : null;
  const repoBasename = fullWorkDir ? pathBasename(fullWorkDir) : (cachedChanges?.workDirLabel ?? null);
  const baseSha = cachedChanges?.headSha ?? localEntry?.workSession.baseCommitSha ?? roomTask?.headSha ?? null;
  const headDrifted = Boolean(localInspect?.headDrifted);
  const callDepth = boardTranscript?.callDepth ?? boardMeta?.callDepth ?? 0;
  const traceId = boardTranscript?.traceId ?? boardMeta?.traceId ?? null;
  const expiresAt = boardTranscript?.expiresAt ?? boardMeta?.expiresAt ?? null;
  const boardMessages = boardTranscript?.messages ?? [];

  // Runtime & Cache Health metrics
  const elapsedMs = telemetry?.elapsedMs ?? remoteTel?.elapsedMs ?? (
    localEntry ? Math.max(0, Date.now() - localEntry.createdAt)
      : roomTask ? Math.max(0, (roomTask.updatedAt || Date.now()) - roomTask.createdAt)
        : 0
  );
  const modelName = telemetry?.model ?? remoteTel?.model ?? null;
  const usage: TaskUsageMetrics | null = telemetry?.usage ?? remoteTel?.usage ?? null;
  const recentSteers = telemetry?.recentSteers ?? [];
  const liveTailLines = cachedLiveTail?.lines ?? [];
  const hasWorkbench = target.kind !== 'board' && Boolean(taskId);
  const fileCount = cachedChanges?.files.length ?? 0;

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

  const handleSendSteer = async () => {
    if (!taskId || !steerInput.trim() || sendingSteer) return;
    setSendingSteer(true);
    setActionError(null);
    try {
      await onSteerTask({
        taskId,
        message: steerInput.trim(),
        ...(targetPeerId ? { peerId: targetPeerId } : {}),
      });
      setSteerInput('');
      setLiveTailOpen(true);
      await onLoadTaskLiveTail({ taskId, ...(targetPeerId ? { peerId: targetPeerId } : {}) }).catch(() => {});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingSteer(false);
    }
  };

  const handleStopRunningTask = async () => {
    if (!taskId || !onStopTask || stoppingTask) return;
    setStoppingTask(true);
    setActionError(null);
    try {
      await onStopTask(taskId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setStoppingTask(false);
    }
  };

  const handleSubmitFeedback = async () => {
    if (!taskId || !feedbackText.trim() || actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await onContinueWithFeedback({
        taskId,
        message: feedbackText.trim(),
        ...(feedbackFile ? { filePath: feedbackFile } : {}),
        ...(targetPeerId ? { peerId: targetPeerId } : {}),
      });
      setFeedbackText('');
      setFeedbackFile(null);
      setActiveActionDrawer('none');
      setActionSuccess(t('studio.toastFeedbackSent'));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmLand = async () => {
    if (!taskId || actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await onLandTask({
        taskId,
        mode: landMode,
        confirmed: true,
        baseBranch: cachedChanges?.baseBranch ?? 'main',
        ...(targetPeerId ? { peerId: targetPeerId } : {}),
      });
      setActiveActionDrawer('none');
      setActionSuccess(res.message);
      await onLoadTaskChanges({ taskId, ...(targetPeerId ? { peerId: targetPeerId } : {}) }).catch(() => {});
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmCleanup = async () => {
    if (!taskId || actionBusy) return;
    setActionBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await onCleanupWorktree({
        taskId,
        force: cleanupForce,
        ...(targetPeerId ? { peerId: targetPeerId } : {}),
      });
      setActiveActionDrawer('none');
      setActionSuccess(t('studio.toastCleanedUp'));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setActionBusy(false);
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
        {/* Single Clean Top Header Bar */}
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

        {/* Two-Column Split Body: 65% Stage | 1px Hairline | 276px Properties Sidebar */}
        <div className="ta-ins-body">
          {/* LEFT: Main Reading / Workbench Stage */}
          <div className="ta-ins-main-col">
            {hasWorkbench && (
              <div className="ta-ins-segbar" role="tablist" data-testid="ta-inspector-tabs">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'progress'}
                  className={`ta-ins-segtab${activeTab === 'progress' ? ' ta-active' : ''}`}
                  data-testid="ta-inspector-tab-progress"
                  onClick={() => {
                    setUserPickedTab(true);
                    setActiveTab('progress');
                  }}
                >
                  {t('studio.tabProgress')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'changes'}
                  className={`ta-ins-segtab${activeTab === 'changes' ? ' ta-active' : ''}`}
                  data-testid="ta-inspector-tab-changes"
                  onClick={() => {
                    setUserPickedTab(true);
                    setActiveTab('changes');
                  }}
                >
                  <span>{t('studio.tabChanges')}</span>
                  {fileCount > 0 && <span className="ta-ins-segcount">{fileCount}</span>}
                </button>
              </div>
            )}

            <div className="ta-ins-main" data-testid="ta-inspector-main">
              {activeTab === 'progress' || !hasWorkbench ? (
                <>
                  {(localEntry || remoteProj || roomTask) && (
                    <section className="ta-ins-overview">
                      {summaryText && <p className="ta-ins-summary">{summaryText}</p>}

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

                  {(localEntry || remoteProj || roomTask) && (
                    <div className="ta-ins-divider" role="separator" />
                  )}

                  {/* Flat Agent Collaboration Timeline */}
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
                                    {onRecordCaseLaw && (
                                      <button
                                        type="button"
                                        className="ta-msg-caselaw-btn ta-ins-tl-caselaw-btn"
                                        onClick={() =>
                                          setCaseLawTargetId((prev) => (prev === msg.messageId ? null : msg.messageId))
                                        }
                                      >
                                        {t('caseLaw.recordAction')}
                                      </button>
                                    )}
                                  </span>
                                </div>
                                <div className="ta-ins-tl-prose">
                                  {renderInlineProse(parsed.body)}
                                </div>
                                {caseLawTargetId === msg.messageId && onRecordCaseLaw && (
                                  <RecordCaseLawPopover
                                    initialDraft={{
                                      scope: repoBasename || 'global',
                                      trigger: parsed.body.replace(/\s+/g, ' ').trim().slice(0, 110),
                                      wrongMove: t('caseLaw.defaultWrongMove'),
                                      ruling: parsed.body.replace(/\s+/g, ' ').trim().slice(0, 160),
                                      evidence: `task:${taskIdDisplay}#${msg.seq} (@${msg.senderHandle})`,
                                    }}
                                    t={t}
                                    onCancel={() => setCaseLawTargetId(null)}
                                    onSubmit={async (draft) => {
                                      await onRecordCaseLaw(draft);
                                      setCaseLawTargetId(null);
                                    }}
                                  />
                                )}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </section>
                </>
              ) : (
                /* CHANGES & ARTIFACTS TAB */
                <section className="ta-ins-changes" data-testid="ta-inspector-changes-panel">
                  {/* Verification Evidence Pill Strip */}
                  {cachedChanges?.verification && (
                    <div className="ta-ins-verify-block" data-testid="ta-inspector-verification">
                      <button
                        type="button"
                        className={`ta-ins-verify-pill${cachedChanges.verification.ok ? ' ta-ok' : ' ta-fail'}`}
                        onClick={() => setVerifySnippetOpen((v) => !v)}
                      >
                        <span className={`ta-ins-dot ${cachedChanges.verification.ok ? 'ta-dot-green' : 'ta-dot-red'}`} />
                        <span className="ta-ins-verify-status">
                          {cachedChanges.verification.ok ? t('studio.verifyPass') : t('studio.verifyFail')}
                        </span>
                        <code className="ta-ins-verify-cmd ta-mono">{middleTruncate(cachedChanges.verification.command, 42)}</code>
                        {cachedChanges.verification.exitCode !== null && (
                          <span className="ta-ins-verify-meta ta-mono">
                            {formatTemplate(t('studio.verifyExit'), { code: cachedChanges.verification.exitCode })}
                          </span>
                        )}
                        {cachedChanges.verification.durationMs !== null && (
                          <span className="ta-ins-verify-meta ta-mono">
                            {formatElapsedCompact(cachedChanges.verification.durationMs)}
                          </span>
                        )}
                        <span className="ta-ins-verify-chevron" aria-hidden="true">
                          {verifySnippetOpen ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
                        </span>
                      </button>
                      {verifySnippetOpen && cachedChanges.verification.snippet && (
                        <pre className="ta-ins-verify-log ta-mono">{cachedChanges.verification.snippet}</pre>
                      )}
                    </div>
                  )}

                  {/* Diff Summary Bar */}
                  {loadingChanges && !cachedChanges ? (
                    <p className="ta-ins-quiet-empty">{t('studio.diffLoading')}</p>
                  ) : changesError && !cachedChanges ? (
                    <p className="ta-ins-quiet-empty">{changesError}</p>
                  ) : !cachedChanges || cachedChanges.files.length === 0 ? (
                    <p className="ta-ins-quiet-empty">{t('studio.diffEmpty')}</p>
                  ) : (
                    <div className="ta-ins-diff-section">
                      <div className="ta-ins-diff-summary-row">
                        <span className="ta-ins-diff-summary-text">
                          {formatTemplate(t('studio.diffSummary'), {
                            files: cachedChanges.totalFiles,
                            add: cachedChanges.totalAdditions,
                            del: cachedChanges.totalDeletions,
                          })}
                        </span>
                        {cachedChanges.branch && (
                          <span className="ta-ins-diff-branch ta-mono">
                            {cachedChanges.branch}
                            {cachedChanges.headSha ? ` @${cachedChanges.headSha}` : ''}
                          </span>
                        )}
                        {cachedChanges.truncated && (
                          <span className="ta-ins-diff-trunc-tag">{t('studio.diffTruncatedBadge')}</span>
                        )}
                      </div>

                      <div className="ta-ins-file-list" data-testid="ta-inspector-diff-files">
                        {cachedChanges.files.map((file) => {
                          const open = Boolean(expandedFiles[file.path]);
                          const code = fileStatusCode(file.status);
                          return (
                            <div key={file.path} className="ta-ins-file-item">
                              <div className="ta-ins-file-row">
                                <button
                                  type="button"
                                  className="ta-ins-file-toggle"
                                  aria-expanded={open}
                                  onClick={() =>
                                    setExpandedFiles((prev) => ({
                                      ...prev,
                                      [file.path]: !prev[file.path],
                                    }))
                                  }
                                >
                                  <span className="ta-ins-file-caret" aria-hidden="true">
                                    {open ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
                                  </span>
                                  <span className={`ta-ins-file-code ta-st-${file.status} ta-mono`}>{code}</span>
                                  <span className="ta-ins-file-path ta-mono" title={file.path}>
                                    {middleTruncate(file.path, 52)}
                                  </span>
                                  <span className="ta-ins-file-stats ta-mono">
                                    {file.additions > 0 && <span className="ta-diff-add">+{file.additions}</span>}
                                    {file.deletions > 0 && <span className="ta-diff-del">-{file.deletions}</span>}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  className="ta-ins-file-comment-btn"
                                  onClick={() => {
                                    setFeedbackFile(file.path);
                                    setActiveActionDrawer('feedback');
                                  }}
                                >
                                  {t('studio.diffCommentFile')}
                                </button>
                              </div>

                              {open && file.diff && (
                                <div className="ta-ins-file-diff-body" data-testid="ta-inspector-file-diff">
                                  <FenceCodeBlock
                                    lang="diff"
                                    code={stripFileDiffPreamble(file.diff)}
                                    streaming={false}
                                    labels={markdownLabels.code}
                                    diff
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Linked Workspace / CAS Artifacts */}
                  {cachedChanges && cachedChanges.artifacts.length > 0 && (
                    <div className="ta-ins-artifacts-section" data-testid="ta-inspector-artifacts">
                      <h3 className="ta-ins-section-heading">{t('studio.artifactsTitle')}</h3>
                      <div className="ta-ins-artifacts-list">
                        {cachedChanges.artifacts.map((art) => {
                          if (art.kind === 'html' && art.htmlContent) {
                            return (
                              <SandboxedArtifactFrame
                                key={art.id}
                                html={art.htmlContent}
                                title={art.name}
                                meta={art.relativePath ?? art.mimeType}
                                isSameAccountSender
                                markdownLabels={markdownLabels}
                                t={t}
                              />
                            );
                          }
                          if (art.kind === 'image' && (art.dataUrl || art.blobUrl)) {
                            const src = art.dataUrl ?? art.blobUrl!;
                            return (
                              <button
                                key={art.id}
                                type="button"
                                className="ta-ins-artifact-img-card"
                                onClick={() => setLightboxImage({ src, name: art.name })}
                              >
                                <img src={src} alt={art.name} className="ta-ins-artifact-thumb" />
                                <span className="ta-ins-artifact-name ta-mono">{middleTruncate(art.name, 26)}</span>
                              </button>
                            );
                          }
                          return null;
                        })}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Expandable Live Tail + Soft Steer Drawer (accessible across tabs!) */}
              {hasWorkbench && (
                <>
                  <div className="ta-ins-divider" role="separator" />
                  <section className="ta-ins-livetail-section" data-testid="ta-inspector-livetail">
                    <div className="ta-ins-livetail-head">
                      <button
                        type="button"
                        className="ta-ins-livetail-toggle"
                        data-testid="ta-livetail-toggle-btn"
                        aria-expanded={liveTailOpen}
                        onClick={() => setLiveTailOpen((v) => !v)}
                      >
                        {liveTailOpen ? <IconChevronDownOutlineRegular size={13} /> : <IconChevronRightOutlineRegular size={13} />}
                        <span className="ta-ins-section-heading">{t('studio.liveTailTitle')}</span>
                        <span className="ta-ins-board-meta">
                          {formatTemplate(t('studio.liveTailLines'), { count: liveTailLines.length })}
                        </span>
                      </button>

                      <div className="ta-ins-livetail-tools">
                        {liveTailOpen && tailPaused && (
                          <button
                            type="button"
                            className="ta-ins-text-btn"
                            onClick={() => {
                              setTailPaused(false);
                              const el = tailScrollRef.current;
                              if (el) el.scrollTop = el.scrollHeight;
                            }}
                          >
                            {t('studio.liveTailResume')}
                          </button>
                        )}
                        {liveTailOpen && liveTailLines.length > 0 && (
                          <button
                            type="button"
                            className="ta-ins-text-btn"
                            onClick={() =>
                              handleCopy(
                                'liveTail',
                                liveTailLines.map((l) => `[${formatShortTime(l.ts)}] ${l.text}`).join('\n'),
                              )
                            }
                          >
                            {copiedKey === 'liveTail' ? t('common.copied') : t('common.copy')}
                          </button>
                        )}
                      </div>
                    </div>

                    {liveTailOpen && (
                      <div
                        ref={tailScrollRef}
                        className="ta-ins-livetail-log ta-mono"
                        data-testid="ta-livetail-output"
                        onScroll={(e) => {
                          const el = e.currentTarget;
                          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
                          setTailPaused(!nearBottom);
                        }}
                      >
                        {liveTailLines.length === 0 ? (
                          <div className="ta-ins-livetail-empty">{t('studio.liveTailEmpty')}</div>
                        ) : (
                          liveTailLines.map((line) => (
                            <div key={line.seq} className={`ta-ins-tail-line ta-stream-${line.stream}`}>
                              <span className="ta-ins-tail-ts">{formatShortTime(line.ts)}</span>
                              <span className="ta-ins-tail-text">{line.text}</span>
                            </div>
                          ))
                        )}
                      </div>
                    )}

                    {/* Compact Soft Steer Inline Bar (visually distinct from Stop Task) */}
                    <div className="ta-ins-steer-bar" data-testid="ta-inspector-steer-bar">
                      <input
                        type="text"
                        className="ta-ins-steer-input"
                        data-testid="ta-steer-input"
                        value={steerInput}
                        placeholder={t('studio.steerPlaceholder')}
                        onChange={(e) => setSteerInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void handleSendSteer();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="ta-ins-steer-btn"
                        data-testid="ta-steer-send-btn"
                        disabled={sendingSteer || !steerInput.trim()}
                        onClick={() => void handleSendSteer()}
                      >
                        {t('studio.steerSend')}
                      </button>
                      {isRunningTask && onStopTask && (
                        <button
                          type="button"
                          className="ta-ins-stop-btn"
                          data-testid="ta-inspector-stop-btn"
                          disabled={stoppingTask}
                          onClick={() => void handleStopRunningTask()}
                        >
                          {t('studio.stopTask')}
                        </button>
                      )}
                    </div>

                    {recentSteers.length > 0 && (
                      <div className="ta-ins-steer-chips">
                        {recentSteers.slice(-3).map((st) => (
                          <div key={st.steerId} className="ta-ins-steer-chip">
                            <span className="ta-ins-steer-chip-tag">
                              {st.deliveredAt ? t('studio.steerDelivered') : t('studio.steerQueued')}
                            </span>
                            <span className="ta-ins-steer-chip-msg">{st.message}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>

            {/* Grounded Bottom Workbench Actions + Inline Confirmation Strip (ZERO nested modals!) */}
            {hasWorkbench && (
              <div className="ta-ins-workbench-footer" data-testid="ta-inspector-actions-footer">
                {actionError && <div className="ta-ins-action-msg ta-err">{actionError}</div>}
                {actionSuccess && <div className="ta-ins-action-msg ta-ok">{actionSuccess}</div>}

                {activeActionDrawer === 'feedback' && (
                  <div className="ta-ins-inline-drawer" data-testid="ta-inline-feedback-drawer">
                    {feedbackFile && (
                      <div className="ta-ins-drawer-ctx">
                        <span className="ta-mono">
                          {formatTemplate(t('studio.feedbackFileContext'), { file: middleTruncate(feedbackFile, 44) })}
                        </span>
                        <button type="button" className="ta-ins-text-btn" onClick={() => setFeedbackFile(null)}>
                          ×
                        </button>
                      </div>
                    )}
                    <div className="ta-ins-drawer-row">
                      <input
                        type="text"
                        className="ta-ins-steer-input"
                        data-testid="ta-feedback-input"
                        value={feedbackText}
                        placeholder={t('studio.feedbackPlaceholder')}
                        onChange={(e) => setFeedbackText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSubmitFeedback();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="ta-ins-btn-primary"
                        data-testid="ta-feedback-submit-btn"
                        disabled={actionBusy || !feedbackText.trim()}
                        onClick={() => void handleSubmitFeedback()}
                      >
                        {t('studio.feedbackSend')}
                      </button>
                      <button
                        type="button"
                        className="ta-ins-btn-secondary"
                        onClick={() => setActiveActionDrawer('none')}
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                )}

                {activeActionDrawer === 'land' && (
                  <div className="ta-ins-inline-drawer" data-testid="ta-inline-land-drawer">
                    <div className="ta-ins-drawer-row">
                      <div className="ta-ins-land-modes">
                        <button
                          type="button"
                          className={`ta-ins-mode-chip${landMode === 'merge' ? ' ta-active' : ''}`}
                          onClick={() => setLandMode('merge')}
                        >
                          {formatTemplate(t('studio.landMergeOption'), { branch: cachedChanges?.baseBranch ?? 'main' })}
                        </button>
                        <button
                          type="button"
                          className={`ta-ins-mode-chip${landMode === 'pr' ? ' ta-active' : ''}`}
                          onClick={() => setLandMode('pr')}
                        >
                          {t('studio.landPrOption')}
                        </button>
                      </div>
                      <button
                        type="button"
                        className="ta-ins-btn-primary"
                        data-testid="ta-land-confirm-btn"
                        disabled={actionBusy}
                        onClick={() => void handleConfirmLand()}
                      >
                        {formatTemplate(t('studio.landConfirmBtn'), {
                          action: landMode === 'merge' ? 'Merge' : 'PR',
                        })}
                      </button>
                      <button
                        type="button"
                        className="ta-ins-btn-secondary"
                        onClick={() => setActiveActionDrawer('none')}
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                )}

                {activeActionDrawer === 'cleanup' && (
                  <div className="ta-ins-inline-drawer" data-testid="ta-inline-cleanup-drawer">
                    <p className="ta-ins-drawer-note">
                      {cachedChanges && !cachedChanges.isLinkedWorktree
                        ? t('studio.cleanupNotLinkedHint')
                        : t('studio.cleanupConfirmHint')}
                    </p>
                    {cachedChanges?.isLinkedWorktree && cachedChanges.isDirty && (
                      <label className="ta-ins-drawer-check">
                        <input
                          type="checkbox"
                          checked={cleanupForce}
                          onChange={(e) => setCleanupForce(e.target.checked)}
                        />
                        <span>{t('studio.cleanupForceLabel')}</span>
                      </label>
                    )}
                    <div className="ta-ins-drawer-row">
                      <button
                        type="button"
                        className="ta-ins-btn-danger"
                        data-testid="ta-cleanup-confirm-btn"
                        disabled={
                          actionBusy ||
                          Boolean(cachedChanges && !cachedChanges.isLinkedWorktree) ||
                          Boolean(cachedChanges?.isDirty && !cleanupForce)
                        }
                        onClick={() => void handleConfirmCleanup()}
                      >
                        {t('studio.cleanupConfirmBtn')}
                      </button>
                      <button
                        type="button"
                        className="ta-ins-btn-secondary"
                        onClick={() => setActiveActionDrawer('none')}
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                )}

                <div className="ta-ins-actions-row">
                  <button
                    type="button"
                    className={`ta-ins-btn-secondary${activeActionDrawer === 'feedback' ? ' ta-active' : ''}`}
                    data-testid="ta-action-continue-btn"
                    onClick={() => {
                      setActionError(null);
                      setActiveActionDrawer((prev) => (prev === 'feedback' ? 'none' : 'feedback'));
                    }}
                  >
                    {t('studio.actionContinue')}
                  </button>
                  <button
                    type="button"
                    className={`ta-ins-btn-primary${activeActionDrawer === 'land' ? ' ta-active' : ''}`}
                    data-testid="ta-action-land-btn"
                    onClick={() => {
                      setActionError(null);
                      setActiveActionDrawer((prev) => (prev === 'land' ? 'none' : 'land'));
                    }}
                  >
                    {t('studio.actionLand')}
                  </button>
                  <button
                    type="button"
                    className={`ta-ins-btn-secondary ta-ins-btn-subtle-danger${activeActionDrawer === 'cleanup' ? ' ta-active' : ''}`}
                    data-testid="ta-action-cleanup-btn"
                    onClick={() => {
                      setActionError(null);
                      setActiveActionDrawer((prev) => (prev === 'cleanup' ? 'none' : 'cleanup'));
                    }}
                  >
                    {t('studio.actionCleanup')}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* RIGHT: Linear Properties Sidebar (276px, tinted surface, ZERO nested cards) */}
          <aside className="ta-ins-rail" data-testid="ta-swarm-binding-card">
            {(localEntry || remoteProj || roomTask) && (
              <>
                <div className="ta-ins-rail-section">
                  <div className="ta-ins-rail-label">{t('swarm.lineageTitle')}</div>
                  <ol className="ta-ins-lineage">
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

            {/* Section 2: Runtime & Cache Health (tabular-nums) */}
            {hasWorkbench && (
              <>
                <div className="ta-ins-rail-section" data-testid="ta-inspector-health-rail">
                  <div className="ta-ins-rail-label">{t('studio.healthTitle')}</div>
                  <dl className="ta-ins-props ta-tabular">
                    <div className="ta-ins-prop-row">
                      <dt>{t('studio.propElapsed')}</dt>
                      <dd className="ta-mono">{formatElapsedCompact(elapsedMs)}</dd>
                    </div>
                    <div className="ta-ins-prop-row ta-prop-stack">
                      <dt>{t('studio.propModelNode')}</dt>
                      <dd className="ta-mono" title={modelName ? `${modelName} · ${nodeLabel}` : nodeLabel}>
                        {middleTruncate(modelName ? `${modelName} · ${nodeLabel}` : nodeLabel, 34)}
                      </dd>
                    </div>
                    <div className="ta-ins-prop-row ta-prop-stack">
                      <dt>{t('studio.propTokensCache')}</dt>
                      <dd className="ta-mono">
                        {usage && (usage.inputTokens > 0 || usage.outputTokens > 0 || usage.cacheReadTokens > 0) ? (
                          <div className="ta-ins-cache-stat">
                            <span>
                              {formatTokensCompact(usage.inputTokens + usage.cacheReadTokens)} in · {formatTokensCompact(usage.outputTokens)} out
                            </span>
                            {usage.cacheHitRatePct !== null && (
                              <span className="ta-ins-cache-hit">
                                {formatTemplate(t('studio.cacheHitRate'), { pct: usage.cacheHitRatePct.toFixed(1) })}
                              </span>
                            )}
                          </div>
                        ) : (
                          '—'
                        )}
                      </dd>
                    </div>
                  </dl>
                  {usage && usage.cacheHitRatePct !== null && (
                    <div className="ta-ins-cache-bar-track" aria-hidden="true">
                      <span
                        className="ta-ins-cache-bar-fill"
                        style={{ width: `${Math.min(100, Math.max(0, usage.cacheHitRatePct))}%` }}
                      />
                    </div>
                  )}
                </div>

                <div className="ta-ins-rail-divider" role="separator" />
              </>
            )}

            {/* Section 3: Runtime Properties */}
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

      {/* Lightweight Image Lightbox */}
      {lightboxImage && (
        <div
          className="ta-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.name}
          onClick={(e) => {
            e.stopPropagation();
            setLightboxImage(null);
          }}
        >
          <div className="ta-lightbox-content" onClick={(e) => e.stopPropagation()}>
            <img src={lightboxImage.src} alt={lightboxImage.name} className="ta-lightbox-img" />
            <div className="ta-lightbox-caption ta-mono">{lightboxImage.name}</div>
          </div>
        </div>
      )}
    </div>
  );
}
