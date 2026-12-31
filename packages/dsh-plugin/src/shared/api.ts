import type {
  AgentExecutionTrace,
  AgentStatusEvent,
  AgentToolApprovalDecision,
  AgentToolApprovalPayload,
  AgentTraceStatus,
  AgentTraceStep,
  AgentTraceStepKind,
  AgentTraceStepStatus,
  AgentWakeApprovalRecord,
  AgentWorkingStatus,
  AssetSyncStatus,
  BrainPlanSummary,
  CaseLawRecord,
  CaseLawStatus,
  ContextOrchestrationSummary,
  DiscoveredLanInvite,
  DiscoveredPeer,
  DismatchTombstone,
  FleetNodeSummary,
  FleetSnapshot,
  FleetTaskCounts,
  FleetTelemetryHandSessionSummary,
  FleetTelemetryProjectSummary,
  FleetTelemetrySnapshot,
  FleetTelemetryTaskSummary,
  FleetTelemetryWorkspaceSummary,
  GcAuditItem,
  GcWorktreeBucket,
  GuestAgentPolicy,
  HandSessionRecord,
  HandSessionRole,
  HandSessionStatus,
  HomeWorkspaceMemorySnapshot,
  HomeWorkspaceStatus,
  LocalTaskLeaseState,
  LocalTaskPoolEntry,
  LocalTaskReuseDecision,
  LocalTaskRunMode,
  LocalTaskRunnerKind,
  LocalTaskWorkSession,
  BoardCallStackFrame,
  BoardState,
  ReadBoardMessagesResult,
  RoomKind,
  TaskInspectResult,
  TaskPoolProjection,
  MaintenanceAuditKind,
  MaintenanceAuditRecord,
  MaintenanceAuditStatus,
  MatchedPeer,
  MergeReadinessStatus,
  MergeStackEntry,
  MergeStackExecutionResult,
  MergeStackInspection,
  MergeStrategy,
  MergeTaskResult,
  NodeAgentSettings,
  NodePermissionPreset,
  PairingCodeRecord,
  PendingMatchRequest,
  PlaybookCatalogSummary,
  PlaybookClassification,
  PlaybookDetail,
  PlaybookListResult,
  PlaybookMutationMode,
  PlaybookSessionPolicy,
  PlaybookSummary,
  PlaybookWorkspacePolicy,
  ProjectRecord,
  PublicNodeInfo,
  Room,
  RoomAttachment,
  RoomAttachmentKind,
  RoomGrantRecord,
  RoomInviteRecord,
  RoomKnockRecord,
  RoomMember,
  RoomMessage,
  RoomTombstone,
  RoomWakeEpochRecord,
  RoomWakeRotationReason,
  RoomWorkspaceBinding,
  RoomWorkspaceBindingView,
  StudioWatchAlert,
  StudioWatchKind,
  StudioWatchRecord,
  StudioWatchStatus,
  TailAgentEvent,
  TailAgentStateSnapshot,
  TaskChangesResult,
  TaskCleanupWorktreeResult,
  TaskDeliveryArtifact,
  TaskDetail,
  TaskFileChange,
  TaskFileChangeStatus,
  TaskLandMode,
  TaskLandResult,
  TaskLiveTailLine,
  TaskLiveTailResult,
  TaskLiveTailStream,
  TaskMode,
  TaskPlanProgress,
  TaskPlanStep,
  TaskPlanStepStatus,
  TaskProjectionTelemetry,
  TaskRecord,
  TaskReviewVerdict,
  TaskRevisionAuthorKind,
  TaskRevisionRecord,
  TaskRuntimeTelemetry,
  TaskStatus,
  TaskSteerEntry,
  TaskUsageMetrics,
  TaskVerificationEvidence,
  UiCardSubmissionRecord,
  WorkspaceKind,
  WorkspaceRecord,
  WorkspaceStatus,
} from '@tailagent/core';

export type {
  AgentExecutionTrace,
  AgentStatusEvent,
  AgentToolApprovalDecision,
  AgentToolApprovalPayload,
  AgentTraceStatus,
  AgentTraceStep,
  AgentTraceStepKind,
  AgentTraceStepStatus,
  AgentWakeApprovalRecord,
  AgentWorkingStatus,
  AssetSyncStatus,
  BrainPlanSummary,
  CaseLawRecord,
  CaseLawStatus,
  ContextOrchestrationSummary,
  DiscoveredLanInvite,
  DiscoveredPeer,
  DismatchTombstone,
  FleetNodeSummary,
  FleetSnapshot,
  FleetTaskCounts,
  FleetTelemetryHandSessionSummary,
  FleetTelemetryProjectSummary,
  FleetTelemetrySnapshot,
  FleetTelemetryTaskSummary,
  FleetTelemetryWorkspaceSummary,
  GcAuditItem,
  GcWorktreeBucket,
  GuestAgentPolicy,
  HandSessionRecord,
  HandSessionRole,
  HandSessionStatus,
  HomeWorkspaceMemorySnapshot,
  HomeWorkspaceStatus,
  LocalTaskLeaseState,
  LocalTaskPoolEntry,
  LocalTaskReuseDecision,
  LocalTaskRunMode,
  LocalTaskRunnerKind,
  LocalTaskWorkSession,
  BoardCallStackFrame,
  BoardState,
  ReadBoardMessagesResult,
  RoomKind,
  TaskInspectResult,
  TaskPoolProjection,
  MaintenanceAuditKind,
  MaintenanceAuditRecord,
  MaintenanceAuditStatus,
  MatchedPeer,
  MergeReadinessStatus,
  MergeStackEntry,
  MergeStackExecutionResult,
  MergeStackInspection,
  MergeStrategy,
  MergeTaskResult,
  NodeAgentSettings,
  NodePermissionPreset,
  PairingCodeRecord,
  PendingMatchRequest,
  PlaybookCatalogSummary,
  PlaybookClassification,
  PlaybookDetail,
  PlaybookListResult,
  PlaybookMutationMode,
  PlaybookSessionPolicy,
  PlaybookSummary,
  PlaybookWorkspacePolicy,
  ProjectRecord,
  PublicNodeInfo,
  Room,
  RoomAttachment,
  RoomAttachmentKind,
  RoomGrantRecord,
  RoomInviteRecord,
  RoomKnockRecord,
  RoomMember,
  RoomMessage,
  RoomTombstone,
  RoomWakeEpochRecord,
  RoomWakeRotationReason,
  RoomWorkspaceBinding,
  RoomWorkspaceBindingView,
  StudioWatchAlert,
  StudioWatchKind,
  StudioWatchRecord,
  StudioWatchStatus,
  TailAgentEvent,
  TailAgentStateSnapshot,
  TaskChangesResult,
  TaskCleanupWorktreeResult,
  TaskDeliveryArtifact,
  TaskDetail,
  TaskFileChange,
  TaskFileChangeStatus,
  TaskLandMode,
  TaskLandResult,
  TaskLiveTailLine,
  TaskLiveTailResult,
  TaskLiveTailStream,
  TaskMode,
  TaskPlanProgress,
  TaskPlanStep,
  TaskPlanStepStatus,
  TaskProjectionTelemetry,
  TaskRecord,
  TaskReviewVerdict,
  TaskRevisionAuthorKind,
  TaskRevisionRecord,
  TaskRuntimeTelemetry,
  TaskStatus,
  TaskSteerEntry,
  TaskUsageMetrics,
  TaskVerificationEvidence,
  UiCardSubmissionRecord,
  WorkspaceKind,
  WorkspaceRecord,
  WorkspaceStatus,
};

/** Mirrors `packages/core/src/types.ts` so the browser bundle stays free of `@tailagent/core` runtime imports. */
export function formatRoomWakeSessionId(roomId: string, epoch: number): string {
  const safeEpoch = Number.isInteger(epoch) && epoch >= 1 ? epoch : 1;
  return `tailagent-${roomId}-e${safeEpoch}`;
}

export const DEFAULT_WAKE_EPOCH_TOKEN_BUDGET = 120_000;

export interface ForkRoomToLocalResult {
  readonly sessionId: string;
  readonly cwd: string;
  readonly forkedFromEpoch: number;
  readonly messageCount: number;
}

/** Exact owner-authenticated routes registered via `@deepseek-ai/dsh-client-connection`. */
export const TAILAGENT_RPC_PATH = '/api/tailagent.rpc';
export const TAILAGENT_EVENTS_PATH = '/api/tailagent.events';
export const TAILAGENT_UPLOAD_PATH = '/api/tailagent.upload';
export const TAILAGENT_BLOB_PATH = '/api/tailagent.blob';

/** Document-relative forms so requests work under both `dsh web` and Desktop `dsh-app://`. */
export const TAILAGENT_RPC_ROUTE = TAILAGENT_RPC_PATH.slice(1);
export const TAILAGENT_EVENTS_ROUTE = TAILAGENT_EVENTS_PATH.slice(1);
export const TAILAGENT_UPLOAD_ROUTE = TAILAGENT_UPLOAD_PATH.slice(1);
export const TAILAGENT_BLOB_ROUTE = TAILAGENT_BLOB_PATH.slice(1);

export type TailnetMatchResponse =
  | { readonly status: 'matched'; readonly peer: MatchedPeer }
  | { readonly status: 'pending_approval'; readonly peerId: string; readonly tombstoned: boolean };

export type JoinLanRoomResponse =
  | { readonly status: 'admitted'; readonly roomId: string; readonly roomName: string; readonly hostAlias: string }
  | { readonly status: 'pending_knock'; readonly knockId: string; readonly roomAlias: string; readonly hostAlias: string };

export interface TailAgentRpcMap {
  state: {
    input: Record<string, never>;
    output: TailAgentStateSnapshot;
  };
  refreshDiscovery: {
    input: Record<string, never>;
    output: { readonly discovered: readonly DiscoveredPeer[] };
  };
  createPairCode: {
    input: { readonly ttlSeconds?: number };
    output: PairingCodeRecord;
  };
  matchLan: {
    input: { readonly endpoint: string; readonly code: string };
    output: MatchedPeer;
  };
  matchTailnet: {
    input: { readonly endpoint: string; readonly explicitApproval?: boolean };
    output: TailnetMatchResponse;
  };
  approveMatch: {
    input: { readonly peerId: string };
    output: MatchedPeer;
  };
  dismatch: {
    input: { readonly peerId: string; readonly reason?: string };
    output: { readonly ok: true; readonly peerId: string };
  };
  createRoom: {
    input: {
      readonly name: string;
      readonly peerIds: readonly string[];
      readonly maxHops?: number;
      readonly workspaceIds?: readonly string[];
      readonly workspacePaths?: readonly string[];
    };
    output: Room;
  };
  inviteRoomPeers: {
    input: { readonly roomId: string; readonly peerIds: readonly string[] };
    output: Room;
  };
  roomMessages: {
    input: { readonly roomId: string; readonly afterSeq?: number; readonly limit?: number };
    output: readonly RoomMessage[];
  };
  sendMessage: {
    input: { readonly roomId: string; readonly content: string; readonly attachments?: readonly RoomAttachment[] };
    output: RoomMessage;
  };
  updateProfile: {
    input: { readonly displayName: string; readonly agentHandle: string };
    output: PublicNodeInfo;
  };
  createRoomInvite: {
    input: {
      readonly roomId: string;
      readonly ttlSeconds?: number;
      readonly maxGuests?: number;
      readonly roomAlias?: string;
      readonly hostAlias?: string;
      readonly historyBackfill?: number;
      readonly guestAgentPolicy?: GuestAgentPolicy;
      readonly requireKnock?: boolean;
    };
    output: RoomInviteRecord;
  };
  revokeRoomInvite: {
    input: { readonly inviteId: string };
    output: RoomInviteRecord;
  };
  refreshLanInvites: {
    input: Record<string, never>;
    output: { readonly invites: readonly DiscoveredLanInvite[] };
  };
  joinLanRoom: {
    input: { readonly target: string; readonly guestAlias?: string; readonly inviteId?: string };
    output: JoinLanRoomResponse;
  };
  approveRoomKnock: {
    input: { readonly knockId: string };
    output: Room;
  };
  rejectRoomKnock: {
    input: { readonly knockId: string };
    output: RoomKnockRecord;
  };
  setRoomGuestAgentPolicy: {
    input: { readonly roomId: string; readonly policy: GuestAgentPolicy };
    output: Room;
  };
  approveAgentWake: {
    input: { readonly approvalId: string };
    output: AgentWakeApprovalRecord;
  };
  denyAgentWake: {
    input: { readonly approvalId: string };
    output: AgentWakeApprovalRecord;
  };
  kickRoomGuest: {
    input: { readonly roomId: string; readonly peerId: string; readonly reason?: string };
    output: Room;
  };
  promoteGuestToPeer: {
    input: { readonly roomId: string; readonly peerId: string };
    output: { readonly peer: MatchedPeer; readonly room: Room };
  };
  closeRoom: {
    input: { readonly roomId: string; readonly reason?: string };
    output: Room;
  };
  deleteRoom: {
    input: { readonly roomId: string; readonly reason?: string };
    output: { readonly ok: true; readonly roomId: string; readonly tombstone: RoomTombstone };
  };
  leaveRoom: {
    input: { readonly roomId: string };
    output: { readonly ok: true; readonly roomId: string; readonly tombstone: RoomTombstone };
  };
  stopAgentTurn: {
    input: { readonly roomId: string; readonly agentMemberId?: string };
    output: { readonly ok: true; readonly stopped: boolean };
  };
  decideAgentToolApproval: {
    input: {
      readonly roomId: string;
      readonly agentMemberId?: string;
      readonly approvalId: string;
      readonly decision: AgentToolApprovalDecision;
    };
    output: { readonly ok: true; readonly resolved: boolean; readonly decision: AgentToolApprovalDecision };
  };
  playbookList: {
    input: { readonly query?: string; readonly refresh?: boolean };
    output: PlaybookListResult;
  };
  'playbook.list': {
    input: { readonly query?: string; readonly refresh?: boolean };
    output: PlaybookListResult;
  };
  playbookGet: {
    input: { readonly name: string; readonly refresh?: boolean };
    output: PlaybookDetail;
  };
  'playbook.get': {
    input: { readonly name: string; readonly refresh?: boolean };
    output: PlaybookDetail;
  };
  workspaceList: {
    input: { readonly roomId?: string };
    output: {
      readonly projects: readonly ProjectRecord[];
      readonly workspaces: readonly WorkspaceRecord[];
      readonly roomWorkspaces?: readonly RoomWorkspaceBindingView[];
    };
  };
  workspaceDiscover: {
    input: { readonly path: string; readonly name?: string };
    output: {
      readonly project: ProjectRecord;
      readonly workspaces: readonly WorkspaceRecord[];
      readonly matchedWorkspace: WorkspaceRecord;
    };
  };
  workspaceRefresh: {
    input: { readonly projectId: string };
    output: {
      readonly project: ProjectRecord;
      readonly workspaces: readonly WorkspaceRecord[];
    };
  };
  roomBindWorkspace: {
    input: {
      readonly roomId: string;
      readonly workspaceId?: string;
      readonly path?: string;
      readonly isDefault?: boolean;
    };
    output: readonly RoomWorkspaceBindingView[];
  };
  roomUnbindWorkspace: {
    input: { readonly roomId: string; readonly workspaceId: string };
    output: readonly RoomWorkspaceBindingView[];
  };
  taskList: {
    input: { readonly roomId?: string };
    output: readonly TaskRecord[];
  };
  taskDetail: {
    input: { readonly taskId: string };
    output: TaskDetail;
  };
  taskCreate: {
    input: {
      readonly roomId: string;
      readonly title: string;
      readonly playbookName: string;
      readonly specMarkdown: string;
      readonly workspaceId?: string | null;
      readonly parentTaskId?: string | null;
      readonly dependsOnTaskId?: string | null;
      readonly baseBranch?: string | null;
      readonly mode?: TaskMode;
      readonly changeNote?: string | null;
    };
    output: TaskDetail;
  };
  taskRevise: {
    input: {
      readonly taskId: string;
      readonly expectedRev: number;
      readonly specMarkdown: string;
      readonly title?: string;
      readonly playbookName?: string;
      readonly workspaceId?: string | null;
      readonly dependsOnTaskId?: string | null;
      readonly baseBranch?: string | null;
      readonly mode?: TaskMode;
      readonly changeNote?: string | null;
    };
    output: { readonly task: TaskRecord; readonly revision: TaskRevisionRecord };
  };
  taskRequestMouthIterate: {
    input: { readonly taskId: string; readonly instruction: string };
    output: RoomMessage;
  };
  taskConfirm: {
    input: { readonly taskId: string; readonly expectedRev: number };
    output: TaskRecord;
  };
  taskCancel: {
    input: { readonly taskId: string };
    output: TaskRecord;
  };
  taskStop: {
    input: { readonly taskId: string };
    output: TaskRecord;
  };
  taskPlanUpdateStep: {
    input: {
      readonly taskId: string;
      readonly stepId: string;
      readonly status?: TaskPlanStepStatus;
      readonly title?: string;
      readonly evidence?: string | null;
      readonly durationMs?: number | null;
      readonly statusSummary?: string | null;
    };
    output: TaskRecord;
  };
  'task.planUpdateStep': {
    input: {
      readonly taskId: string;
      readonly stepId: string;
      readonly status?: TaskPlanStepStatus;
      readonly title?: string;
      readonly evidence?: string | null;
      readonly durationMs?: number | null;
      readonly statusSummary?: string | null;
    };
    output: TaskRecord;
  };
  taskPlanAddStep: {
    input: {
      readonly taskId: string;
      readonly title: string;
      readonly status?: TaskPlanStepStatus;
      readonly evidence?: string;
      readonly statusSummary?: string | null;
      readonly addedDynamically?: boolean;
    };
    output: TaskRecord;
  };
  'task.planAddStep': {
    input: {
      readonly taskId: string;
      readonly title: string;
      readonly status?: TaskPlanStepStatus;
      readonly evidence?: string;
      readonly statusSummary?: string | null;
      readonly addedDynamically?: boolean;
    };
    output: TaskRecord;
  };
  nodeSettingsGet: {
    input: Record<string, never>;
    output: NodeAgentSettings;
  };
  nodeSettingsUpdate: {
    input: Partial<NodeAgentSettings>;
    output: NodeAgentSettings;
  };
  setHomeWorkspace: {
    input: { readonly path?: string; readonly resetDefault?: boolean };
    output: HomeWorkspaceStatus;
  };
  updateHomeWorkspacePolicy: {
    input: {
      readonly autoApproveBoundWorkspaceFiles?: boolean;
      readonly syncHomeWorkspaceToDshSidebar?: boolean;
    };
    output: HomeWorkspaceStatus;
  };
  fleetSnapshot: {
    input: Record<string, never>;
    output: FleetSnapshot;
  };
  taskDispatchRemote: {
    input: {
      readonly taskId: string;
      readonly targetPeerId: string;
      readonly sessionPolicy?: 'reuse-preferred' | 'fresh-blind';
      readonly branch?: string;
      readonly baseRef?: string;
    };
    output: { readonly task: TaskRecord; readonly remoteTaskId: string | null; readonly dispatchId: string };
  };
  taskBlindReview: {
    input: {
      readonly parentTaskId: string;
      readonly targetPeerId?: string;
      readonly specMarkdown?: string;
      readonly playbookName?: string;
    };
    output: { readonly reviewTask: TaskRecord; readonly remote: boolean };
  };
  taskLinkDependency: {
    input: {
      readonly taskId: string;
      readonly dependsOnTaskId: string | null;
      readonly baseBranch?: string | null;
    };
    output: TaskRecord;
  };
  gcAuditRun: {
    input: { readonly projectId?: string };
    output: readonly MaintenanceAuditRecord[];
  };
  gcAuditList: {
    input: { readonly projectId?: string };
    output: readonly MaintenanceAuditRecord[];
  };
  gcAuditConfirm: {
    input: { readonly auditId: string; readonly workspacePaths?: readonly string[] };
    output: { readonly audit: MaintenanceAuditRecord; readonly removedPaths: readonly string[] };
  };
  gcAuditDismiss: {
    input: { readonly auditId: string };
    output: MaintenanceAuditRecord;
  };
  mergeStackInspect: {
    input: { readonly projectId?: string };
    output: MergeStackInspection;
  };
  mergeTaskExecute: {
    input: { readonly taskId: string; readonly strategy?: MergeStrategy };
    output: MergeTaskResult;
  };
  mergeStackExecute: {
    input: {
      readonly projectId?: string;
      readonly taskIds?: readonly string[];
      readonly strategy?: MergeStrategy;
    };
    output: MergeStackExecutionResult;
  };
  handRunnersList: {
    input: Record<string, never>;
    output: readonly string[];
  };
  'tailagent.room.resetContext': {
    input: { readonly roomId: string };
    output: RoomWakeEpochRecord;
  };
  roomResetContext: {
    input: { readonly roomId: string };
    output: RoomWakeEpochRecord;
  };
  'tailagent.room.forkToLocal': {
    input: { readonly roomId: string };
    output: ForkRoomToLocalResult;
  };
  roomForkToLocal: {
    input: { readonly roomId: string };
    output: ForkRoomToLocalResult;
  };
  listEphemeralBoards: {
    input: { readonly activeOnly?: boolean };
    output: readonly Room[];
  };
  inspectEphemeralBoard: {
    input: { readonly roomId: string; readonly sinceSeq?: number; readonly limit?: number };
    output: ReadBoardMessagesResult;
  };
  forceCloseEphemeralBoard: {
    input: { readonly roomId: string; readonly summary?: string; readonly postToPrimary?: boolean };
    output: { readonly ok: true; readonly roomId: string; readonly board: Room; readonly summary: string; readonly closedAt: number };
  };
  listLocalTaskPool: {
    input: { readonly includeClosed?: boolean };
    output: {
      readonly entries: readonly LocalTaskPoolEntry[];
      readonly remoteProjections: readonly TaskPoolProjection[];
    };
  };
  inspectTaskPoolEntry: {
    input: { readonly taskId: string };
    output: TaskInspectResult;
  };
  'task.changes': {
    input: {
      readonly taskId: string;
      readonly peerId?: string;
      readonly maxFileDiffBytes?: number;
      readonly maxTotalDiffBytes?: number;
    };
    output: TaskChangesResult;
  };
  'task.continueWithFeedback': {
    input: {
      readonly taskId: string;
      readonly message: string;
      readonly filePath?: string;
      readonly lineRef?: string;
      readonly peerId?: string;
    };
    output: {
      readonly ok: true;
      readonly taskId: string;
      readonly mode: 'local_pool' | 'room_task' | 'steered';
      readonly summary: string;
    };
  };
  'task.land': {
    input: {
      readonly taskId: string;
      readonly mode: TaskLandMode;
      readonly confirmed: boolean;
      readonly strategy?: MergeStrategy;
      readonly baseBranch?: string | null;
      readonly prTitle?: string;
      readonly prBody?: string;
      readonly peerId?: string;
    };
    output: TaskLandResult;
  };
  'task.cleanupWorktree': {
    input: {
      readonly taskId: string;
      readonly force?: boolean;
      readonly peerId?: string;
    };
    output: TaskCleanupWorktreeResult;
  };
  'task.liveTail': {
    input: {
      readonly taskId: string;
      readonly sinceSeq?: number;
      readonly limit?: number;
      readonly peerId?: string;
    };
    output: TaskLiveTailResult;
  };
  'task.steer': {
    input: {
      readonly taskId: string;
      readonly message: string;
      readonly peerId?: string;
    };
    output: {
      readonly ok: true;
      readonly steer: TaskSteerEntry;
      readonly telemetry: TaskRuntimeTelemetry;
    };
  };
  'room.uiCardSubmit': {
    input: {
      readonly roomId: string;
      readonly messageId: string;
      readonly cardIndex: number;
      readonly summary: string;
      readonly payloadJson?: string;
    };
    output: UiCardSubmissionRecord;
  };
  'assets.syncNow': {
    input: Record<string, never>;
    output: AssetSyncStatus;
  };
  'caseLaw.record': {
    input: {
      readonly scope?: string;
      readonly trigger: string;
      readonly wrongMove: string;
      readonly ruling: string;
      readonly evidence: string;
    };
    output: CaseLawRecord;
  };
  'watch.list': {
    input: Record<string, never>;
    output: {
      readonly watches: readonly StudioWatchRecord[];
      readonly alerts: readonly StudioWatchAlert[];
    };
  };
  'watch.create': {
    input: {
      readonly kind: StudioWatchKind;
      readonly name: string;
      readonly roomId?: string | null;
      readonly taskId?: string | null;
      readonly workDir?: string | null;
      readonly prRef?: string | null;
      readonly intervalMs?: number;
      readonly preset?: 'workspace_hygiene' | null;
      readonly autoFixPrompt?: string | null;
      readonly maxAttempts?: number;
    };
    output: StudioWatchRecord;
  };
  'watch.toggle': {
    input: { readonly watchId: string; readonly paused?: boolean };
    output: StudioWatchRecord;
  };
  'watch.delete': {
    input: { readonly watchId: string };
    output: { readonly ok: true; readonly watchId: string };
  };
  'watch.runNow': {
    input: { readonly watchId: string };
    output: { readonly watch: StudioWatchRecord; readonly alert?: StudioWatchAlert; readonly digest?: string };
  };
  'watch.resolveAlert': {
    input: { readonly alertId: string };
    output: { readonly ok: boolean };
  };
  'plan.execute': {
    input: { readonly planId: string; readonly roomId?: string; readonly mode?: LocalTaskRunMode };
    output: {
      readonly planId: string;
      readonly taskId: string;
      readonly placementOutcome: 'reused_task' | 'created_task' | 'fallback_new_task';
      readonly reusedSession: boolean;
      readonly summary: string;
    };
  };
  'plan.cancel': {
    input: { readonly planId: string; readonly roomId?: string };
    output: { readonly ok: true; readonly planId: string; readonly status: 'cancelled' };
  };
}

export type TailAgentRpcAction = keyof TailAgentRpcMap;

export type TailAgentRpcEnvelope<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly details?: Record<string, unknown>;
      };
    };

/** Mirrors `packages/core/src/router.ts` so composer guardrails match server dispatch 100%. */
export const MENTION_PATTERN = /(?:^|[\s([【（,;:!?])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})(?![a-zA-Z0-9_@-])/g;

export function extractMentionHandles(content: string): string[] {
  const handles: string[] = [];
  const seen = new Set<string>();
  MENTION_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_PATTERN.exec(content)) !== null) {
    const raw = match[1]?.toLowerCase();
    if (raw && !seen.has(raw)) {
      seen.add(raw);
      handles.push(raw);
    }
  }
  return handles;
}
