import { useRef, useState } from 'react';
import {
  IconCloseOutlineRegular,
  IconFullscreenOutlineRegular,
  IconLinkOutlineRegular,
  IconPlusOutlineRegular,
  IconSettingsOutlineRegular,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type {
  AgentStatusEvent,
  AgentToolApprovalDecision,
  HandSessionRecord,
  PlaybookListResult,
  Room,
  RoomWorkspaceBindingView,
  TailAgentStateSnapshot,
  TaskDetail,
  TaskPlanStepStatus,
  TaskRecord,
  TaskRevisionRecord,
} from '../../shared/api.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import { avatarBackground, avatarInitials, isRoomGuestOnSelf, memberDisplayName } from '../utils.ts';
import { MembersPopover } from './MembersPopover.tsx';
import { TaskSpecPanel } from './TaskSpecPanel.tsx';

interface RightFloatingRailProps {
  readonly open: boolean;
  readonly expanded: boolean;
  readonly room: Room | null;
  readonly rooms: readonly Room[];
  readonly selectedRoomId: string | null;
  readonly unreadByRoom: Readonly<Record<string, number>>;
  readonly settingsAlertCount: number;
  readonly snapshot: TailAgentStateSnapshot | null;
  readonly roomWorkspaces: readonly RoomWorkspaceBindingView[];
  readonly handSessions: readonly HandSessionRecord[];
  readonly workingAgents: readonly AgentStatusEvent[];
  readonly tasks: readonly TaskRecord[];
  readonly selectedTaskId: string | null;
  readonly taskDetailById: Readonly<Record<string, TaskDetail>>;
  readonly playbooks: PlaybookListResult | null;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onToggleExpand: () => void;
  readonly onCloseNarrow: () => void;
  readonly onOpenSettings: () => void;
  readonly onSelectRoom: (roomId: string) => void;
  readonly onOpenCreateRoom: () => void;
  readonly onOpenJoinLanRoom: () => void;
  readonly onOpenInvite: (tab?: 'tailnet' | 'lan') => void;
  readonly onMention: (handle: string) => void;
  readonly onRequestDismatch: (peerId: string, name: string) => void;
  readonly onKickGuest: (roomId: string, peerId: string) => void;
  readonly onPromoteGuest: (roomId: string, peerId: string) => void;
  readonly onSelectTask: (taskId: string | null) => void;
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
  readonly onExecuteTaskMerge?: (taskId: string) => Promise<void>;
}

const MAX_VISIBLE_AVATARS = 5;

export function RightFloatingRail({
  open,
  expanded,
  room,
  rooms,
  selectedRoomId,
  unreadByRoom,
  settingsAlertCount,
  snapshot,
  roomWorkspaces,
  handSessions,
  workingAgents,
  tasks,
  selectedTaskId,
  taskDetailById,
  playbooks,
  t,
  onToggleExpand,
  onCloseNarrow,
  onOpenSettings,
  onSelectRoom,
  onOpenCreateRoom,
  onOpenJoinLanRoom,
  onOpenInvite,
  onMention,
  onRequestDismatch,
  onKickGuest,
  onPromoteGuest,
  onSelectTask,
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
  onExecuteTaskMerge,
}: RightFloatingRailProps) {
  const [membersOpen, setMembersOpen] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const membersAnchorRef = useRef<HTMLDivElement>(null);

  const isGuest = room ? isRoomGuestOnSelf(room, snapshot) : false;
  const isOwner = Boolean(room && snapshot && room.ownerPeerId === snapshot.self.peerId);
  const isClosed = Boolean(room && room.closedAt !== null);
  const activeInvite = room ? (snapshot?.roomInvites?.find((inv) => inv.roomId === room.roomId) ?? null) : null;

  const hasSelectedTask = Boolean(room && selectedTaskId && tasks.some((item) => item.taskId === selectedTaskId));
  const detailActive = Boolean(room && (hasSelectedTask || creatingTask));

  const visibleMembers = room ? room.members.slice(0, MAX_VISIBLE_AVATARS) : [];
  const overflowCount = room ? Math.max(0, room.members.length - visibleMembers.length) : 0;

  return (
    <aside
      className={`ta-right-float${open ? ' ta-open' : ''}${detailActive ? ' ta-detail-open' : ''}${expanded && detailActive ? ' ta-right-expanded' : ''}`}
      data-testid="ta-right-drawer"
      aria-label={t('room.floatingTagsToggle')}
    >
      {/* Row 1: Floating + Invite & Member Avatars capsule + quiet Settings trigger */}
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
                    return (
                      <span
                        key={member.memberId}
                        className={`ta-float-avatar${member.kind === 'agent' ? ' ta-agent' : ''}`}
                        style={{ background: avatarBackground(member.memberId) }}
                        title={`${displayName} (@${member.handle})`}
                        aria-hidden="true"
                      >
                        {avatarInitials(displayName)}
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

      {/* Row 2: Compact Floating Rooms Card (hidden when a Task Detail / Create form is open) */}
      {!detailActive && (
        <section
          className="ta-float-rooms-card"
          data-testid="ta-floating-rooms-card"
          aria-label={t('sidebar.rooms')}
        >
          <div className="ta-float-rooms-head">
            <span>{t('sidebar.rooms')}</span>
            <div className="ta-float-rooms-actions">
              <Tooltip label={t('sidebar.joinLanRoom')} side="bottom">
                <button
                  type="button"
                  className="ta-icon-btn"
                  data-testid="ta-join-lan-room-btn"
                  aria-label={t('sidebar.joinLanRoom')}
                  onClick={onOpenJoinLanRoom}
                >
                  <IconLinkOutlineRegular size={12} />
                </button>
              </Tooltip>
              <Tooltip label={t('sidebar.createRoom')} side="bottom">
                <button
                  type="button"
                  className="ta-icon-btn"
                  data-testid="ta-create-room-btn"
                  aria-label={t('sidebar.createRoom')}
                  onClick={onOpenCreateRoom}
                >
                  <IconPlusOutlineRegular size={13} />
                </button>
              </Tooltip>
            </div>
          </div>

          <div className="ta-float-rooms-list">
            {rooms.length === 0 ? (
              <div className="ta-empty-hint">{t('sidebar.noRooms')}</div>
            ) : (
              rooms.map((item) => {
                const unread = unreadByRoom[item.roomId] ?? 0;
                const isRoomOwner = Boolean(snapshot && item.ownerPeerId === snapshot.self.peerId);
                const active = item.roomId === selectedRoomId;
                const isGuestRoom = !isRoomOwner && Boolean(
                  snapshot?.roomGuests?.some((g) => g.roomId === item.roomId && g.role === 'host'),
                );
                const hasPending = Boolean(
                  snapshot?.pendingKnocks?.some((k) => k.roomId === item.roomId) ||
                  snapshot?.pendingAgentApprovals?.some((a) => a.roomId === item.roomId),
                );
                return (
                  <button
                    key={item.roomId}
                    type="button"
                    data-testid={`ta-room-${item.roomId}`}
                    className={`ta-room-row${active ? ' ta-active' : ''}`}
                    onClick={() => {
                      onSelectRoom(item.roomId);
                      onCloseNarrow();
                    }}
                  >
                    <span className="ta-room-hash" aria-hidden="true">#</span>
                    <span className="ta-room-name">{item.name}</span>
                    {item.closedAt !== null && <Tag tone="neutral">{t('sidebar.closedBadge')}</Tag>}
                    {isGuestRoom && item.closedAt === null && <Tag tone="warning">{t('sidebar.guestBadge')}</Tag>}
                    {hasPending && <span className="ta-room-pending-dot" />}
                    {item.circuitBrokenChainId && (
                      <span className="ta-room-breaker-dot" title={t('room.circuitBroken')} />
                    )}
                    {unread > 0 && <span className="ta-room-unread">{unread > 99 ? '99+' : unread}</span>}
                  </button>
                );
              })
            )}
          </div>
        </section>
      )}

      {/* Row 3+: Floating Task Progress Tag Stack (or elevated floating detail card) */}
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
          <TaskSpecPanel
            floatingMode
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
