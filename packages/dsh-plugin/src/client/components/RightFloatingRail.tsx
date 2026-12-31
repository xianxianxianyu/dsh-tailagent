import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IconCheckCircleFillRegular,
  IconChevronDownOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconFullscreenOutlineRegular,
  IconPlusOutlineRegular,
  IconSettingsOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type {
  AgentStatusEvent,
  AgentToolApprovalDecision,
  HandSessionRecord,
  LocalTaskPoolEntry,
  PlaybookListResult,
  Room,
  RoomWorkspaceBindingView,
  TailAgentStateSnapshot,
  TaskDetail,
  TaskPlanStep,
  TaskPlanStepStatus,
  TaskPoolProjection,
  TaskRecord,
  TaskRevisionRecord,
  TaskRuntimeTelemetry,
} from '../../shared/api.ts';
import { computeTaskPlanProgress } from '../../shared/plan-progress.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import {
  DEFAULT_NEEDS_YOU_STALE_MS,
  formatSilentDurationCompact,
  type NeedsYouItem,
} from '../studio/needs-you.ts';
import {
  avatarBackground,
  avatarInitials,
  formatTemplate,
  isRoomGuestOnSelf,
  memberDisplayName,
} from '../utils.ts';
import { MembersPopover } from './MembersPopover.tsx';
import { NeedsYouCard } from './NeedsYouCard.tsx';
import type { TaskPoolInspectTarget } from './TaskPoolDetailModal.tsx';
import { TaskSpecPanel } from './TaskSpecPanel.tsx';

interface RightFloatingRailProps {
  readonly open: boolean;
  readonly expanded: boolean;
  readonly room: Room | null;
  readonly settingsAlertCount: number;
  readonly snapshot: TailAgentStateSnapshot | null;
  readonly roomWorkspaces: readonly RoomWorkspaceBindingView[];
  readonly handSessions: readonly HandSessionRecord[];
  readonly workingAgents: readonly AgentStatusEvent[];
  readonly tasks: readonly TaskRecord[];
  readonly localTaskPool: readonly LocalTaskPoolEntry[];
  readonly remoteTaskProjections: readonly TaskPoolProjection[];
  readonly taskTelemetryById: Readonly<Record<string, TaskRuntimeTelemetry>>;
  readonly needsYouItems: readonly NeedsYouItem[];
  readonly selectedTaskId: string | null;
  readonly taskDetailById: Readonly<Record<string, TaskDetail>>;
  readonly playbooks: PlaybookListResult | null;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onToggleExpand: () => void;
  readonly onCloseNarrow: () => void;
  readonly onOpenCommandPalette: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenInvite: (tab?: 'tailnet' | 'lan') => void;
  readonly onMention: (handle: string) => void;
  readonly onRequestDismatch: (peerId: string, name: string) => void;
  readonly onKickGuest: (roomId: string, peerId: string) => void;
  readonly onPromoteGuest: (roomId: string, peerId: string) => void;
  readonly onSelectTask: (taskId: string | null) => void;
  readonly onInspectTaskPool: (target: TaskPoolInspectTarget) => void;
  readonly onLoadTaskDetail: (taskId: string) => Promise<TaskDetail>;
  readonly onCreateTask: (input: {
    readonly roomId: string;
    readonly title: string;
    readonly playbookName: string;
    readonly specMarkdown: string;
    readonly workspaceId?: string | null;
    readonly selectOnCreate?: boolean;
  }) => Promise<TaskDetail>;
  readonly onReviseTask: (input: {
    readonly taskId: string;
    readonly expectedRev: number;
    readonly specMarkdown: string;
    readonly title?: string;
    readonly playbookName?: string;
    readonly workspaceId?: string | null;
    readonly changeNote?: string | null;
  }) => Promise<{ readonly task: TaskRecord; readonly revision: TaskRevisionRecord }>;
  readonly onRequestMouthIterate: (taskId: string, instruction: string) => Promise<void>;
  readonly onConfirmTask: (taskId: string, expectedRev: number) => Promise<TaskRecord>;
  readonly onCancelTask: (taskId: string) => Promise<TaskRecord>;
  readonly onStopTask: (taskId: string) => Promise<TaskRecord>;
  readonly onUpdatePlanStep: (input: {
    readonly taskId: string;
    readonly stepId: string;
    readonly status?: TaskPlanStepStatus;
    readonly title?: string;
    readonly evidence?: string | null;
    readonly durationMs?: number | null;
  }) => Promise<TaskRecord>;
  readonly onAddPlanStep: (input: {
    readonly taskId: string;
    readonly title: string;
    readonly status?: TaskPlanStepStatus;
    readonly evidence?: string;
    readonly addedDynamically?: boolean;
  }) => Promise<TaskRecord>;
  readonly onTriggerBlindReview?: (parentTaskId: string, targetPeerId?: string) => Promise<void>;
  readonly onDecideToolApproval?: (
    roomId: string,
    agentMemberId: string,
    approvalId: string,
    decision: AgentToolApprovalDecision,
  ) => Promise<void>;
  readonly onDecideWakeApproval?: (approvalId: string, decision: 'approve' | 'deny') => Promise<void>;
  readonly onJumpToMessage?: (roomId: string, seq: number) => void;
  readonly onSelectPlanTask?: (roomId: string, taskId: string) => void;
  readonly onOpenNeedsYouTask?: (item: Extract<NeedsYouItem, { readonly kind: 'task_stale' | 'task_blocked' }>) => void;
  readonly onOpenWatchAlert?: (item: Extract<NeedsYouItem, { readonly kind: 'watch_alert' }>) => void;
  readonly onExecuteTaskMerge?: (taskId: string) => Promise<void>;
}

const MAX_VISIBLE_AVATARS = 5;

interface AggregatedPoolCard {
  readonly key: string;
  readonly taskId: string;
  readonly nodeLabel: string;
  readonly title: string;
  readonly summary: string;
  readonly leaseState: 'idle' | 'busy' | 'stale' | 'closed';
  readonly boardRoomIds: readonly string[];
  readonly planSteps: readonly TaskPlanStep[];
  readonly updatedAt: number;
  readonly currentActivity: string | null;
  readonly startedAt: number;
  readonly lastActivityAt: number;
  readonly isStale: boolean;
  readonly target: TaskPoolInspectTarget;
}

export function RightFloatingRail({
  open,
  expanded,
  room,
  settingsAlertCount,
  snapshot,
  roomWorkspaces,
  handSessions,
  workingAgents,
  tasks,
  localTaskPool,
  remoteTaskProjections,
  taskTelemetryById,
  needsYouItems,
  selectedTaskId,
  taskDetailById,
  playbooks,
  t,
  onToggleExpand,
  onCloseNarrow,
  onOpenCommandPalette,
  onOpenSettings,
  onOpenInvite,
  onMention,
  onRequestDismatch,
  onKickGuest,
  onPromoteGuest,
  onSelectTask,
  onInspectTaskPool,
  onLoadTaskDetail,
  onCreateTask,
  onReviseTask,
  onRequestMouthIterate,
  onConfirmTask,
  onCancelTask,
  onStopTask,
  onUpdatePlanStep,
  onAddPlanStep,
  onTriggerBlindReview,
  onDecideToolApproval,
  onDecideWakeApproval,
  onJumpToMessage,
  onSelectPlanTask,
  onOpenNeedsYouTask,
  onOpenWatchAlert,
  onExecuteTaskMerge,
}: RightFloatingRailProps) {
  const [membersOpen, setMembersOpen] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const [completedPoolOpen, setCompletedPoolOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const membersAnchorRef = useRef<HTMLDivElement>(null);

  const isGuest = room ? isRoomGuestOnSelf(room, snapshot) : false;
  const isOwner = Boolean(room && snapshot && (room.ownerPeerId === snapshot.self.peerId || room.canManage));
  const isClosed = Boolean(room && room.closedAt !== null);
  const activeInvite = room ? (snapshot?.roomInvites?.find((inv) => inv.roomId === room.roomId) ?? null) : null;

  const hasSelectedTask = Boolean(room && selectedTaskId && tasks.some((item) => item.taskId === selectedTaskId));
  const detailActive = Boolean(room && (hasSelectedTask || creatingTask));

  // Online machine avatars: show device agent members (each machine has 1 agent member) so the capsule
  // cleanly reflects all local + synced same-account machines.
  const machineMembers = useMemo(() => {
    if (!room) return [];
    const agents = room.members.filter((m) => m.kind === 'agent');
    return agents.length > 0 ? agents : room.members;
  }, [room]);

  const visibleMembers = machineMembers.slice(0, MAX_VISIBLE_AVATARS);
  const overflowCount = Math.max(0, machineMembers.length - visibleMembers.length);

  const isMachineOnline = (peerId: string): boolean => {
    if (snapshot && peerId === snapshot.self.peerId) return true;
    return Boolean(snapshot?.peers.find((p) => p.peerId === peerId)?.connected);
  };

  // Aggregate Local Task Pool + cross-machine Task Pool projections into quiet floating cards.
  const aggregatedPoolCards = useMemo<readonly AggregatedPoolCard[]>(() => {
    const localCards: AggregatedPoolCard[] = localTaskPool.map((entry) => {
      const tel = taskTelemetryById[entry.taskId];
      const lastAct = Math.max(entry.workSession.lastActiveAt || 0, tel?.lastActivityAt || 0, entry.updatedAt || 0);
      const silentMs = Math.max(0, nowTick - lastAct);
      const isStale =
        entry.workSession.leaseState === 'stale' ||
        (entry.workSession.leaseState === 'busy' && (tel?.isStale || silentMs >= DEFAULT_NEEDS_YOU_STALE_MS));
      return {
        key: `local:${entry.taskId}`,
        taskId: entry.taskId,
        nodeLabel: entry.ownerHandle || snapshot?.self.agentHandle || 'local',
        title: entry.title,
        summary: entry.lastSummary,
        leaseState: entry.workSession.leaseState,
        boardRoomIds: entry.boardRoomIds,
        planSteps: entry.planSteps,
        updatedAt: entry.updatedAt,
        currentActivity: tel?.currentActivity ?? null,
        startedAt: tel?.startedAt ?? entry.createdAt,
        lastActivityAt: lastAct,
        isStale,
        target: { kind: 'local', entry },
      };
    });
    const remoteCards: AggregatedPoolCard[] = remoteTaskProjections.map((proj) => {
      const rTel = proj.telemetry;
      const lastAct = Math.max(rTel?.lastActivityAt || 0, proj.updatedAt || 0);
      const silentMs = Math.max(0, nowTick - lastAct);
      const isStale =
        proj.leaseState === 'stale' ||
        (proj.leaseState === 'busy' && (rTel?.isStale || silentMs >= DEFAULT_NEEDS_YOU_STALE_MS));
      return {
        key: `remote:${proj.ownerPeerId}:${proj.taskId}`,
        taskId: proj.taskId,
        nodeLabel: proj.ownerHandle || proj.ownerDisplayName,
        title: proj.title,
        summary: proj.lastSummary,
        leaseState: proj.leaseState,
        boardRoomIds: proj.boardRoomIds,
        planSteps: proj.planSteps,
        updatedAt: proj.updatedAt,
        currentActivity: rTel?.currentActivity ?? null,
        startedAt: rTel?.startedAt ?? proj.updatedAt,
        lastActivityAt: lastAct,
        isStale,
        target: { kind: 'remote', projection: proj },
      };
    });
    return [...localCards, ...remoteCards].sort((a, b) => {
      if (a.isStale && !b.isStale) return -1;
      if (b.isStale && !a.isStale) return 1;
      if (a.leaseState === 'busy' && b.leaseState !== 'busy') return -1;
      if (b.leaseState === 'busy' && a.leaseState !== 'busy') return 1;
      return b.updatedAt - a.updatedAt;
    });
  }, [localTaskPool, remoteTaskProjections, taskTelemetryById, snapshot?.self.agentHandle, nowTick]);

  const hasBusyPoolCard = useMemo(
    () => aggregatedPoolCards.some((c) => c.leaseState === 'busy' || c.leaseState === 'stale'),
    [aggregatedPoolCards],
  );

  useEffect(() => {
    if (!hasBusyPoolCard) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [hasBusyPoolCard]);

  const activePoolCards = useMemo(
    () => aggregatedPoolCards.filter((c) => c.leaseState !== 'closed'),
    [aggregatedPoolCards],
  );
  const completedPoolCards = useMemo(
    () => aggregatedPoolCards.filter((c) => c.leaseState === 'closed'),
    [aggregatedPoolCards],
  );

  const renderPoolCard = (card: AggregatedPoolCard) => {
    const progress = card.planSteps.length > 0 ? computeTaskPlanProgress(card.planSteps) : null;
    const dotClass =
      card.isStale
        ? 'ta-dot-amber'
        : card.leaseState === 'busy'
          ? 'ta-dot-blue'
          : 'ta-dot-green';
    const hasBoard = card.boardRoomIds.length > 0;
    const silentMs = Math.max(0, nowTick - card.lastActivityAt);
    const elapsedMs = Math.max(0, nowTick - card.startedAt);
    const heartbeatLine = card.isStale
      ? formatTemplate(t('studio.heartbeatStale'), { silent: formatSilentDurationCompact(silentMs) })
      : card.leaseState === 'busy' && card.currentActivity
        ? formatTemplate(t('studio.heartbeatRunning'), {
            activity: card.currentActivity,
            elapsed: formatSilentDurationCompact(elapsedMs),
          })
        : null;
    return (
      <div
        key={card.key}
        role="button"
        tabIndex={0}
        className="ta-pool-task-card"
        data-testid={`ta-pool-card-${card.key}`}
        onClick={() => onInspectTaskPool(card.target)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onInspectTaskPool(card.target);
          }
        }}
      >
        <div className="ta-pool-card-head">
          <span className="ta-pool-node-tag">
            <span className={`ta-pool-state-dot ${dotClass}`} aria-hidden="true" />
            <span>{card.nodeLabel}</span>
          </span>
          {hasBoard && (
            <button
              type="button"
              className="ta-pool-board-badge"
              data-testid={`ta-pool-board-btn-${card.key}`}
              onClick={(e) => {
                e.stopPropagation();
                onInspectTaskPool({
                  ...card.target,
                  initialBoardId: card.boardRoomIds[0]!,
                } as TaskPoolInspectTarget);
              }}
            >
              {t('swarm.boardBadge')}
            </button>
          )}
        </div>
        <div className="ta-pool-card-title">{card.title}</div>
        {heartbeatLine && (
          <div
            className={`ta-pool-heartbeat-line${card.isStale ? ' ta-stale' : ''}`}
            data-testid={`ta-pool-heartbeat-${card.taskId}`}
          >
            {heartbeatLine}
          </div>
        )}
        {!heartbeatLine && card.summary && (
          <div className="ta-pool-card-summary">{card.summary}</div>
        )}
        {progress && progress.total > 0 && (
          <div className="ta-pool-card-progress">
            <div className="ta-pool-progress-track">
              <span
                className="ta-pool-progress-fill"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
            <div className="ta-pool-steps-compact">
              {card.planSteps.slice(0, 3).map((step) => (
                <div key={step.id} className={`ta-pool-step-line ta-step-${step.status}`}>
                  <span className="ta-pool-step-glyph" aria-hidden="true">
                    {step.status === 'done'
                      ? <IconCheckCircleFillRegular size={11} />
                      : <span className={`ta-pool-step-dot ta-${step.status}`} />}
                  </span>
                  <span className="ta-pool-step-text">{step.title}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      className={`ta-right-float${open ? ' ta-open' : ''}${detailActive ? ' ta-detail-open' : ''}${expanded && detailActive ? ' ta-right-expanded' : ''}`}
      data-testid="ta-right-drawer"
      aria-label={t('room.floatingTagsToggle')}
    >
      {/* Row 1: Online Machine Avatars capsule + quiet Settings trigger (NO Room Switcher!) */}
      <div className="ta-float-row1" ref={membersAnchorRef}>
        {room ? (
          <div className="ta-float-members-tag" data-testid="ta-floating-members-tag">
            {isOwner && !isClosed && (
              <Tooltip label={t('room.inviteMembers')} side="bottom">
                <button
                  type="button"
                  className="ta-float-invite-btn"
                  data-testid="ta-invite-btn"
                  aria-label={t('room.inviteMembers')}
                  onClick={() => onOpenInvite(activeInvite ? 'lan' : 'tailnet')}
                >
                  <IconPlusOutlineRegular size={14} />
                </button>
              </Tooltip>
            )}
            <Tooltip label={t('room.membersToggle')} side="bottom">
              <button
                type="button"
                className={`ta-float-avatar-stack-btn${membersOpen ? ' ta-active' : ''}`}
                data-testid="ta-toggle-members-btn"
                aria-label={t('room.membersToggle')}
                aria-expanded={membersOpen}
                aria-haspopup="dialog"
                onClick={() => setMembersOpen((v) => !v)}
              >
                <span className="ta-float-avatar-stack">
                  {visibleMembers.map((member) => {
                    const displayName = memberDisplayName(member, member.handle);
                    const online = isMachineOnline(member.peerId);
                    return (
                      <span
                        key={member.memberId}
                        className={`ta-float-avatar${member.kind === 'agent' ? ' ta-agent' : ''}${online ? ' ta-online' : ''}`}
                        style={{ background: avatarBackground(member.memberId) }}
                        title={`${displayName} (@${member.handle})`}
                        aria-hidden="true"
                      >
                        {avatarInitials(displayName)}
                        {online && <span className="ta-avatar-online-dot" />}
                      </span>
                    );
                  })}
                  {overflowCount > 0 && (
                    <span className="ta-float-avatar ta-float-avatar-more">+{overflowCount}</span>
                  )}
                </span>
              </button>
            </Tooltip>
          </div>
        ) : (
          <span className="ta-float-row1-spacer" aria-hidden="true" />
        )}

        <div className="ta-float-row1-end">
          <Tooltip label={t('cmdk.triggerTooltip')} side="bottom">
            <button
              type="button"
              className="ta-floating-icon-btn ta-row1-cmdk-btn"
              data-testid="ta-open-cmdk-btn"
              aria-label={t('cmdk.title')}
              onClick={onOpenCommandPalette}
            >
              <span className="ta-cmdk-btn-label">⌘K</span>
            </button>
          </Tooltip>
          <Tooltip label={t('topnav.settings')} side="bottom">
            <button
              type="button"
              className="ta-floating-icon-btn ta-row1-settings-btn"
              data-testid="ta-open-settings-btn"
              aria-label={t('topnav.settings')}
              onClick={onOpenSettings}
            >
              <IconSettingsOutlineRegular size={16} />
              {settingsAlertCount > 0 && <span className="ta-floating-alert-dot" aria-hidden="true" />}
            </button>
          </Tooltip>
          <button
            type="button"
            className="ta-floating-icon-btn ta-right-narrow-close"
            aria-label={t('common.close')}
            onClick={onCloseNarrow}
          >
            <IconCloseOutlineRegular size={14} />
          </button>
        </div>

        {room && (
          <MembersPopover
            open={membersOpen}
            room={room}
            snapshot={snapshot}
            anchorRef={membersAnchorRef}
            t={t}
            onClose={() => setMembersOpen(false)}
            onMention={onMention}
            onRequestDismatch={onRequestDismatch}
            onKickGuest={onKickGuest}
            onPromoteGuest={onPromoteGuest}
          />
        )}
      </div>

      {/* Sticky Needs You Attention Queue (Zero-Noise: renders 0px when empty!) */}
      {!detailActive && needsYouItems.length > 0 && (
        <div className="ta-needs-you-sticky">
          <NeedsYouCard
            items={needsYouItems}
            t={t}
            onDecideToolApproval={async (roomId, agentMemberId, approvalId, decision) => {
              if (onDecideToolApproval) {
                await onDecideToolApproval(roomId, agentMemberId, approvalId, decision);
              }
            }}
            onDecideWakeApproval={async (approvalId, decision) => {
              if (onDecideWakeApproval) {
                await onDecideWakeApproval(approvalId, decision);
              }
            }}
            onJumpToMessage={(roomId, seq) => onJumpToMessage?.(roomId, seq)}
            onSelectPlanTask={(roomId, taskId) => onSelectPlanTask?.(roomId, taskId)}
            onOpenTaskInspector={(item) => onOpenNeedsYouTask?.(item)}
            onOpenWatchAlert={(item) => onOpenWatchAlert?.(item)}
          />
        </div>
      )}

      {/* Row 2+: ONLY Aggregated Task Progress Cards (Local Task Pool + Remote Projections + Room Tasks) */}
      {room && (
        <div
          className={`ta-float-tasks-scroll${detailActive ? ' ta-float-detail-card' : ''}`}
          data-testid="ta-floating-tags"
        >
          {detailActive && (
            <div className="ta-float-detail-controls">
              <Tooltip label={expanded ? t('room.collapseDrawer') : t('room.expandDrawer')} side="bottom">
                <button
                  type="button"
                  className={`ta-icon-btn${expanded ? ' ta-active' : ''}`}
                  data-testid="ta-drawer-expand-btn"
                  aria-label={expanded ? t('room.collapseDrawer') : t('room.expandDrawer')}
                  onClick={onToggleExpand}
                >
                  <IconFullscreenOutlineRegular size={13} />
                </button>
              </Tooltip>
            </div>
          )}

          {!detailActive && activePoolCards.length > 0 && (
            <div className="ta-pool-cards-stack" data-testid="ta-pool-cards-stack">
              {activePoolCards.map(renderPoolCard)}
            </div>
          )}

          {!detailActive && completedPoolCards.length > 0 && (
            <div className="ta-pool-completed-group">
              <button
                type="button"
                className="ta-pool-completed-pill"
                data-testid="ta-pool-completed-toggle"
                onClick={() => setCompletedPoolOpen((v) => !v)}
              >
                {completedPoolOpen ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
                <span>{formatTemplate(t('swarm.completedPool'), { count: completedPoolCards.length })}</span>
              </button>
              {completedPoolOpen && (
                <div className="ta-pool-cards-stack">
                  {completedPoolCards.map(renderPoolCard)}
                </div>
              )}
            </div>
          )}

          <TaskSpecPanel
            floatingMode
            hasPoolTasks={activePoolCards.length > 0 || completedPoolCards.length > 0}
            creatingExternal={creatingTask}
            onCreatingChange={setCreatingTask}
            room={room}
            tasks={tasks}
            selectedTaskId={selectedTaskId}
            taskDetailById={taskDetailById}
            roomWorkspaces={roomWorkspaces}
            handSessions={handSessions}
            workingAgents={workingAgents}
            playbooks={playbooks}
            isGuest={isGuest}
            t={t}
            onSelectTask={(taskId) => {
              if (taskId) setCreatingTask(false);
              onSelectTask(taskId);
            }}
            onLoadDetail={onLoadTaskDetail}
            onCreateTask={onCreateTask}
            onReviseTask={onReviseTask}
            onRequestMouthIterate={onRequestMouthIterate}
            onConfirmTask={onConfirmTask}
            onCancelTask={onCancelTask}
            onStopTask={onStopTask}
            onUpdatePlanStep={onUpdatePlanStep}
            onAddPlanStep={onAddPlanStep}
            {...(onTriggerBlindReview ? { onTriggerBlindReview } : {})}
            {...(onDecideToolApproval ? { onDecideToolApproval } : {})}
            {...(onExecuteTaskMerge ? { onExecuteTaskMerge } : {})}
          />
        </div>
      )}
    </aside>
  );
}
