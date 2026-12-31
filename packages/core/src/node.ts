import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  BrainPlanningService,
  type BrainPlanCallResult,
  type CreateBrainPlanInput,
  type ExecuteBrainPlanInput,
  type PatchPlanSpecInput,
  type ReviseBrainPlanInput,
} from './brain-plan.ts';
import {
  buildWorkspaceAssetManifest,
  mergePulledWorkspaceAssets,
  pullWorkspaceAssets,
  selectPathsToPullFromManifest,
  type WorkspaceAssetFilePayload,
  type WorkspaceAssetManifest,
  type WorkspaceAssetPullResult,
} from './asset-sync.ts';
import {
  StudioWatchEngine,
  type CreateStudioWatchInput,
  type PrCiProbeFn,
} from './studio-watch.ts';
import {
  listCaseLaw as listHomeCaseLaw,
  recordCaseLaw as recordHomeCaseLaw,
  retrieveCaseLaw as retrieveHomeCaseLaw,
  updateCaseLawStatus as updateHomeCaseLawStatus,
  type RetrievedCaseLawEntry,
} from './case-law.ts';
import {
  loadMatchedSkills as loadHomeMatchedSkills,
  scanWorkspaceSkillsIndex as scanHomeSkillsIndex,
  type LoadedWorkspaceSkill,
  type WorkspaceSkillIndexEntry,
} from './skills-index.ts';
import {
  BlobStore,
  buildBlobRequestAuthPayload,
  contentDispositionFor,
  normalizeMimeType,
  sanitizeAttachmentFilename,
  type PruneOrphanBlobsResult,
} from './blobs.ts';
import { listLocalLanIpv4s, MdnsDiscovery } from './discovery/mdns.ts';
import { SystemTailscaleClient, TailnetDiscovery, type TailscaleClient } from './discovery/tailscale.ts';
import {
  appendNodeMemory as appendHomeNodeMemory,
  appendRoomMemory as appendHomeRoomMemory,
  buildMouthEpochPointers,
  ensureHomeWorkspaceStructure,
  inspectHomeWorkspaceStatus,
  readHomeWorkspaceMemorySnapshot as readHomeMemorySnapshot,
  validateAndCanonicalizeHomeWorkspacePath,
  writeRoomArtifact as writeHomeRoomArtifact,
} from './home-workspace.ts';
import {
  loadOrCreateIdentity,
  saveIdentityFile,
  verifyEd25519Signature,
  type LocalIdentity,
} from './identity.ts';
import {
  buildKnockStatusPayload,
  buildLanBindingMaterial,
  buildRoomInviteBindingMaterial,
  buildTailnetMatchPayload,
  computeLanCodeProof,
  computeLanHostProof,
  computeRoomInviteCodeProof,
  computeRoomInviteHostProof,
  PairingManager,
} from './pairing.ts';
import { parsePublicNodeInfo, parseStealthHelloInfo, type WsPromotedHostPeer } from './protocol.ts';
import { DeterministicControlShell, type StaleRecoverySummary } from './brain/control-shell.ts';
import { AgyBrainPreflightRunner, type BrainPreflightRunner } from './brain/preflight.ts';
import { BrainScheduler } from './brain/scheduler.ts';
import {
  cleanupTaskWorktree as executeCleanupTaskWorktree,
  inspectTaskChanges as executeInspectTaskChanges,
  landTaskBranch as executeLandTaskBranch,
  type TaskChangesResult,
  type TaskCleanupWorktreeResult,
  type TaskDeliveryArtifact,
  type TaskLandMode,
  type TaskLandResult,
} from './task-delivery.ts';
import {
  TaskTelemetryRegistry,
  type TaskLiveTailResult,
  type TaskRuntimeTelemetry,
  type TaskSteerEntry,
} from './task-telemetry.ts';
import { CrossNodeDispatcher } from './cross-node-dispatch.ts';
import { accumulateTaskCounts, FleetTelemetryManager } from './fleet-telemetry.ts';
import { AgyAcpRunner } from './hand/agy-acp-runner.ts';
import { AgyDirectoryRunner } from './hand/agy-directory-runner.ts';
import { HandRunnerRegistry, type HandRunner } from './hand/runner.ts';
import { DEFAULT_GC_INTERVAL_MS, ProjectGcAuditor } from './maintenance/gc.ts';
import { StackedMergeCoordinator, topologicalSortTasks } from './maintenance/merge-stack.ts';
import { PlaybookRegistry } from './playbooks.ts';
import { RoomEngine } from './rooms.ts';
import { RoomRouter } from './router.ts';
import { TailAgentStorage } from './storage.ts';
import {
  SwarmBoardController,
  type CloseEphemeralBoardInput,
  type CloseEphemeralBoardResult,
  type CreateEphemeralBoardInput,
  type PostBoardMessageInput,
  type ReadBoardMessagesInput,
  type ReadBoardMessagesResult,
} from './swarm-boards.ts';
import {
  LocalTaskPoolManager,
  resolveGitHeadSha,
  type TaskInspectResult,
  type TaskLookupInput,
  type TaskLookupMatch,
  type TaskRunExecutor,
  type TaskRunInput,
  type TaskRunResult,
} from './task-pool.ts';
import { buildTailAgentToolKernel } from './tool-kernel.ts';
import { ToolKernelServer, type TailAgentToolKernel } from './tool-kernel-server.ts';
import { PeerTransport } from './transport.ts';
import { WorkspaceManager } from './workspaces.ts';
import {
  canonicalJson,
  DEFAULT_NODE_AGENT_SETTINGS,
  deriveProjectSlug,
  formatEndpoint,
  getRoomPeerIds,
  isChallengeId,
  isInviteId,
  isKnockId,
  isMergeStrategy,
  isMessageId,
  isNodePermissionPreset,
  isPeerId,
  isRecord,
  isRoomId,
  isSha256Hex,
  isStudioWatchKind,
  isTaggedTailscaleLogin,
  isTaskId,
  isValidAgentHandle,
  noopLogger,
  normalizeTailscaleLogin,
  parseAttachmentId,
  parseEndpoint,
  parseKnockId,
  parseLanJoinInput,
  sanitizePublicAlias,
  TailAgentError,
  type AgentControlHandler,
  type AgentExecutionTrace,
  type AgentToolApprovalDecision,
  type AgentWakeApprovalRecord,
  type AgentWakeHandler,
  type AgentWorkingStatus,
  type ApprovalId,
  type AssetSyncStatus,
  type AuditId,
  type BrainPlanSummary,
  type ChainId,
  type DiscoveredLanInvite,
  type DiscoveredPeer,
  type FleetNodeSummary,
  type FleetSnapshot,
  type GuestAgentPolicy,
  type HandSessionRecord,
  type HomeWorkspaceMemorySnapshot,
  type HomeWorkspaceStatus,
  type InviteId,
  type KnockId,
  type LocalTaskPoolEntry,
  type Logger,
  type MaintenanceAuditRecord,
  type MatchedPeer,
  type MemberId,
  type MergeStackEntry,
  type MergeStackExecutionResult,
  type MergeStackInspection,
  type MergeStrategy,
  type MessageId,
  type MergeTaskResult,
  type NodeAgentSettings,
  type PairingCodeRecord,
  type PeerId,
  type PendingMatchRequest,
  type PlaybookCatalogSummary,
  type PlaybookDetail,
  type PlaybookListResult,
  type ProjectId,
  type ProjectRecord,
  type PublicNodeInfo,
  type Room,
  type RoomAttachment,
  type RoomGrantRecord,
  type RoomId,
  type RoomInviteRecord,
  type RoomKnockRecord,
  type RoomKnockStatus,
  type RoomMessage,
  type RoomTombstone,
  type RoomWorkspaceBindingView,
  type StealthHelloInfo,
  type StudioWatchAlert,
  type StudioWatchRecord,
  type TailAgentEvent,
  type TailAgentNodeConfig,
  type TailAgentStateSnapshot,
  type TaskDetail,
  type TaskId,
  type TaskMode,
  type TaskPlanStepStatus,
  type TaskPoolProjection,
  type TaskRecord,
  type TaskRevisionAuthorKind,
  type TaskRevisionRecord,
  type TrustSource,
  type UiCardSubmissionRecord,
  type WorkspaceId,
  type WorkspaceRecord,
} from './types.ts';

export interface ExtendedTailAgentNodeConfig extends TailAgentNodeConfig {
  readonly tailscaleClient?: TailscaleClient;
  readonly handRunner?: HandRunner;
  readonly brainPreflightRunner?: BrainPreflightRunner;
  readonly watchPrProbe?: PrCiProbeFn;
  readonly watchMinIntervalMs?: number;
}

export type JoinLanRoomResult =
  | { readonly status: 'admitted'; readonly roomId: RoomId; readonly roomName: string; readonly hostAlias: string }
  | { readonly status: 'pending_knock'; readonly knockId: KnockId; readonly roomAlias: string; readonly hostAlias: string };

const KNOCK_TTL_MS = 5 * 60_000;
const KNOCK_TIMESTAMP_WINDOW_MS = 60_000;

export class TailAgentNode {
  private readonly config: ExtendedTailAgentNodeConfig;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly identity: LocalIdentity;
  private readonly blobs: BlobStore;
  private readonly storage: TailAgentStorage;
  private readonly inflightBlobPulls = new Map<string, Promise<string>>();
  private readonly pairing: PairingManager;
  private readonly transport: PeerTransport;
  private readonly router: RoomRouter;
  private readonly rooms: RoomEngine;
  private readonly swarmBoards: SwarmBoardController;
  readonly taskTelemetry: TaskTelemetryRegistry;
  readonly studioWatches: StudioWatchEngine;
  private readonly taskPool: LocalTaskPoolManager;
  private readonly usedStudioNonces = new Map<string, number>();
  private assetSyncState: {
    lastSyncedAt: number | null;
    lastSyncSummary: string | null;
    syncedCaseFiles: number;
    syncedSkillFiles: number;
  } = {
    lastSyncedAt: null,
    lastSyncSummary: null,
    syncedCaseFiles: 0,
    syncedSkillFiles: 0,
  };
  private readonly playbooks: PlaybookRegistry;
  private readonly workspaceManager: WorkspaceManager;
  private readonly controlShell: DeterministicControlShell;
  private readonly handRunnerRegistry: HandRunnerRegistry;
  private readonly brainScheduler: BrainScheduler;
  private readonly brainPlanner: BrainPlanningService;
  readonly toolKernel: TailAgentToolKernel;
  private readonly toolKernelServer: ToolKernelServer;
  private readonly gcAuditor: ProjectGcAuditor;
  private readonly mergeCoordinator: StackedMergeCoordinator;
  private fleetTelemetry!: FleetTelemetryManager;
  private crossNodeDispatcher!: CrossNodeDispatcher;
  private readonly brainAutoDispatch: boolean;
  private nodeSettings: NodeAgentSettings;
  private readonly defaultHomeWorkspacePath: string;
  private homeWorkspacePath: string;
  private autoApproveBoundWorkspaceFiles: boolean;
  private syncHomeWorkspaceToDshSidebar: boolean;
  private dshSidebarRegisteredPath: string | null;
  private dshSidebarWorkspaceId: string | null;
  private readonly tailscaleClient: TailscaleClient;
  private readonly tailnetDiscovery: TailnetDiscovery | null;
  private readonly mdnsDiscovery: MdnsDiscovery | null;
  private readonly subscribers = new Set<(event: TailAgentEvent) => void>();
  private readonly tailnetAutoMatchSameAccount: boolean;
  private readonly pluginVersion?: string;
  private readonly knockWaiters = new Map<KnockId, Set<() => void>>();
  private readonly activeKnockPollers = new Map<KnockId, AbortController>();
  private inviteExpiryTimer: NodeJS.Timeout | null = null;
  private boardTtlSweepTimer: NodeJS.Timeout | null = null;
  private started = false;
  private stopped = false;

  constructor(config: ExtendedTailAgentNodeConfig) {
    this.config = config;
    this.logger = config.logger ?? noopLogger;
    this.now = config.now ?? Date.now;
    this.tailnetAutoMatchSameAccount = config.tailnetAutoMatchSameAccount ?? true;
    if (config.pluginVersion) {
      this.pluginVersion = config.pluginVersion;
    }

    this.identity = loadOrCreateIdentity({
      dataDir: config.dataDir,
      ...(config.displayName ? { displayName: config.displayName } : {}),
      ...(config.agentHandle ? { agentHandle: config.agentHandle } : {}),
      now: this.now,
    });

    this.blobs = new BlobStore({
      dataDir: config.dataDir,
      ...(config.maxAttachmentBytes !== undefined ? { maxAttachmentBytes: config.maxAttachmentBytes } : {}),
      now: this.now,
    });

    const dbPath = config.dbPath ?? join(config.dataDir, 'tailagent.sqlite');
    this.storage = new TailAgentStorage(dbPath);
    const savedProfile = this.storage.getLocalProfile();
    if (savedProfile) {
      this.identity.updateProfile({
        displayName: savedProfile.displayName,
        agentHandle: savedProfile.agentHandle,
      });
    }

    const savedSettings = this.storage.getNodeSettings();
    const configDefaults = config.defaultNodeSettings ?? {};
    this.nodeSettings = {
      defaultWorkspaceRoot: savedSettings?.defaultWorkspaceRoot ?? configDefaults.defaultWorkspaceRoot ?? DEFAULT_NODE_AGENT_SETTINGS.defaultWorkspaceRoot,
      permissionPreset: savedSettings?.permissionPreset ?? configDefaults.permissionPreset ?? DEFAULT_NODE_AGENT_SETTINGS.permissionPreset,
      mouthProvider: savedSettings?.mouthProvider ?? configDefaults.mouthProvider ?? DEFAULT_NODE_AGENT_SETTINGS.mouthProvider,
      mouthModel: savedSettings?.mouthModel ?? configDefaults.mouthModel ?? DEFAULT_NODE_AGENT_SETTINGS.mouthModel,
      brainCli: savedSettings?.brainCli ?? configDefaults.brainCli ?? DEFAULT_NODE_AGENT_SETTINGS.brainCli,
      brainModel: savedSettings?.brainModel ?? configDefaults.brainModel ?? DEFAULT_NODE_AGENT_SETTINGS.brainModel,
      handCli: savedSettings?.handCli ?? configDefaults.handCli ?? DEFAULT_NODE_AGENT_SETTINGS.handCli,
      handModel: savedSettings?.handModel ?? configDefaults.handModel ?? DEFAULT_NODE_AGENT_SETTINGS.handModel,
    };

    this.defaultHomeWorkspacePath = join(config.dataDir, 'workspace');
    const savedHomeWs = this.storage.getHomeWorkspaceConfig();
    this.autoApproveBoundWorkspaceFiles = savedHomeWs.autoApproveBoundWorkspaceFiles;
    this.syncHomeWorkspaceToDshSidebar = savedHomeWs.syncHomeWorkspaceToDshSidebar;
    this.dshSidebarRegisteredPath = savedHomeWs.dshSidebarRegisteredPath;
    this.dshSidebarWorkspaceId = savedHomeWs.dshSidebarWorkspaceId;
    const candidateHomePath =
      savedHomeWs.homeWorkspacePath ||
      config.homeWorkspacePath?.trim() ||
      process.env.TAILAGENT_HOME_WORKSPACE?.trim() ||
      this.defaultHomeWorkspacePath;
    try {
      this.homeWorkspacePath = ensureHomeWorkspaceStructure(candidateHomePath);
    } catch (err) {
      this.logger.warn('TailAgent invalid configured home workspace path, falling back to default', {
        candidateHomePath,
        fallback: this.defaultHomeWorkspacePath,
        error: err instanceof Error ? err.message : String(err),
      });
      this.homeWorkspacePath = ensureHomeWorkspaceStructure(this.defaultHomeWorkspacePath);
    }

    this.playbooks = new PlaybookRegistry({
      ...(config.moyuBin?.trim() ? { moyuBin: config.moyuBin.trim() } : {}),
      now: this.now,
    });

    this.brainAutoDispatch = config.brainAutoDispatch === true;

    this.workspaceManager = new WorkspaceManager({
      localPeerId: this.identity.peerId,
      storage: this.storage,
      now: this.now,
      callbacks: {
        onWorkspacesUpdated: (projects, workspaces) => {
          this.emit({ type: 'workspace.updated', projects, workspaces });
          this.fleetTelemetry?.scheduleBroadcast();
        },
        onRoomWorkspacesUpdated: (roomId, workspaces) =>
          this.emit({ type: 'room.workspaces_updated', roomId, workspaces }),
        onTaskUpdated: (roomId, task, latestRevision) => {
          this.emit({
            type: 'task.updated',
            roomId,
            task,
            ...(latestRevision ? { latestRevision } : {}),
          });
          this.fleetTelemetry?.scheduleBroadcast();
        },
      },
    });

    this.controlShell = new DeterministicControlShell({
      localPeerId: this.identity.peerId,
      storage: this.storage,
      workspaceManager: this.workspaceManager,
      now: this.now,
      callbacks: {
        onWorkspacesUpdated: (projects, workspaces) => {
          this.emit({ type: 'workspace.updated', projects, workspaces });
          this.fleetTelemetry?.scheduleBroadcast();
        },
        onRoomWorkspacesUpdated: (roomId, workspaces) =>
          this.emit({ type: 'room.workspaces_updated', roomId, workspaces }),
        onTaskUpdated: (roomId, task) => {
          this.emit({ type: 'task.updated', roomId, task });
          this.fleetTelemetry?.scheduleBroadcast();
          if (task.status === 'completed' || task.status === 'failed' || task.status === 'merged' || task.status === 'stopped') {
            const summaryText = task.summary ?? task.errorMessage;
            void this.studioWatches?.notifyTaskStatus({
              taskId: task.taskId,
              title: task.title,
              status: task.status,
              ...(summaryText ? { summary: summaryText } : {}),
              roomId,
            }).catch(() => {});
          }
        },
        onHandSessionUpdated: (session) => {
          this.emit({ type: 'hand_session.updated', session });
          this.fleetTelemetry?.scheduleBroadcast();
        },
      },
    });

    this.handRunnerRegistry = new HandRunnerRegistry();
    const defaultHandRunner: HandRunner = config.handRunner ?? new AgyDirectoryRunner({
      ...(config.agyBin?.trim() ? { agyBin: config.agyBin.trim() } : {}),
    });
    this.handRunnerRegistry.register(defaultHandRunner, { isDefault: true });
    if (!this.handRunnerRegistry.get('agy-acp')) {
      this.handRunnerRegistry.register(new AgyAcpRunner());
    }
    const preflightRunner: BrainPreflightRunner = config.brainPreflightRunner ?? new AgyBrainPreflightRunner({
      runner: defaultHandRunner,
      mintToolHandle: (toolCtx) => this.toolKernelServer.mintHandle(toolCtx),
    });

    this.taskTelemetry = new TaskTelemetryRegistry({
      peerId: this.identity.peerId,
      peerName: this.identity.agentHandle || this.identity.displayName,
      now: this.now,
    });

    this.brainScheduler = new BrainScheduler({
      localPeerId: this.identity.peerId,
      storage: this.storage,
      controlShell: this.controlShell,
      playbooks: this.playbooks,
      preflightRunner,
      handRunnerRegistry: this.handRunnerRegistry,
      telemetry: this.taskTelemetry,
      logger: this.logger,
      now: this.now,
      callbacks: {
        getNodeSettings: () => this.getNodeSettings(),
        getHomeWorkspacePath: () => this.homeWorkspacePath,
        mintToolHandle: (toolCtx) => this.toolKernelServer.mintHandle(toolCtx),
        onTaskUpdated: (roomId, task) => {
          this.emit({ type: 'task.updated', roomId, task });
          this.fleetTelemetry?.scheduleBroadcast();
          if (task.status === 'completed' || task.status === 'failed' || task.status === 'merged' || task.status === 'stopped') {
            const summaryText = task.summary ?? task.errorMessage;
            void this.studioWatches?.notifyTaskStatus({
              taskId: task.taskId,
              title: task.title,
              status: task.status,
              ...(summaryText ? { summary: summaryText } : {}),
              roomId,
            }).catch(() => {});
          }
        },
        onTaskTelemetry: (telemetry) => {
          this.emit({ type: 'task.telemetry', telemetry });
        },
        onHandSessionUpdated: (session) => {
          this.emit({ type: 'hand_session.updated', session });
          this.fleetTelemetry?.scheduleBroadcast();
        },
        onWorkspacesUpdated: (projects, workspaces) => {
          this.emit({ type: 'workspace.updated', projects, workspaces });
          this.fleetTelemetry?.scheduleBroadcast();
        },
        onRoomWorkspacesUpdated: (roomId, workspaces) =>
          this.emit({ type: 'room.workspaces_updated', roomId, workspaces }),
        tracePublisher: {
          publishWorking: ({ roomId, startedAt, phase, trace }) => {
            this.rooms.publishLocalAgentStatus({ roomId, status: 'working', startedAt, phase, trace });
          },
          publishIdle: ({ roomId, startedAt, trace }) => {
            this.rooms.publishLocalAgentStatus({
              roomId,
              status: 'idle',
              startedAt,
              ...(trace ? { trace } : {}),
            });
          },
        },
        postAgentReply: (input) => this.rooms.sendAgentMessage(input),
        postRoomNotice: (input) => this.rooms.sendSystemNotice(input),
        onTaskRunEvent: (ev) => this.crossNodeDispatcher?.handleLocalTaskEvent(ev),
      },
    });

    this.gcAuditor = new ProjectGcAuditor({
      localPeerId: this.identity.peerId,
      storage: this.storage,
      workspaceManager: this.workspaceManager,
      intervalMs: config.gcIntervalMs ?? DEFAULT_GC_INTERVAL_MS,
      logger: this.logger,
      now: this.now,
      callbacks: {
        onAuditsUpdated: (audits) => {
          this.emit({ type: 'maintenance.updated', audits });
          this.emit({ type: 'fleet.updated', fleet: this.getFleetSnapshot() });
        },
        onWorkspacesUpdated: (projects, workspaces) => {
          this.emit({ type: 'workspace.updated', projects, workspaces });
          this.emit({ type: 'fleet.updated', fleet: this.getFleetSnapshot() });
        },
        onTelemetryDirty: () => this.fleetTelemetry?.scheduleBroadcast(),
      },
    });

    this.mergeCoordinator = new StackedMergeCoordinator({
      localPeerId: this.identity.peerId,
      storage: this.storage,
      workspaceManager: this.workspaceManager,
      now: this.now,
      callbacks: {
        onTaskUpdated: (roomId, task) => {
          this.emit({ type: 'task.updated', roomId, task });
          this.emit({ type: 'fleet.updated', fleet: this.getFleetSnapshot() });
        },
        onWorkspacesUpdated: (projects, workspaces) => {
          this.emit({ type: 'workspace.updated', projects, workspaces });
          this.emit({ type: 'fleet.updated', fleet: this.getFleetSnapshot() });
        },
        onTelemetryDirty: () => this.fleetTelemetry?.scheduleBroadcast(),
        postRoomNotice: ({ roomId, content }) => this.rooms.sendSystemNotice({ roomId, content }),
      },
    });

    this.pairing = new PairingManager({
      identity: this.identity,
      storage: this.storage,
      defaultTtlMs: config.pairingCodeTtlMs ?? 60_000,
      tailnetAutoMatchSameAccount: this.tailnetAutoMatchSameAccount,
      now: this.now,
    });

    this.tailscaleClient = config.tailscaleClient ?? new SystemTailscaleClient(config.tailscaleBin);

    this.transport = new PeerTransport({
      identity: this.identity,
      storage: this.storage,
      peerHost: config.peerHost ?? '0.0.0.0',
      peerPort: config.peerPort ?? 7420,
      getLocalEndpoints: () => this.getLocalEndpoints(),
      logger: this.logger,
      now: this.now,
      handlers: {
        onHello: async (remoteIp, remotePort) => {
          if (this.config.enableTailnet !== false) {
            const whoIs = await this.tailscaleClient.whoIs(remoteIp, remotePort);
            if (whoIs) {
              return this.getSelfInfo();
            }
          }
          return this.getStealthHelloInfo();
        },
        onLanChallenge: (req) => this.pairing.issueLanChallenge(req),
        onLanComplete: (req, fallbackEndpoint) => {
          const result = this.pairing.completeLanChallenge({ ...req, fallbackEndpoint });
          this.emit({ type: 'peer.matched', peer: result.peer });
          this.emit({ type: 'pairing.code', codes: this.pairing.listActiveCodes() });
          this.transport.connectToPeer(result.peer.peerId);
          return {
            peer: {
              peerId: this.identity.peerId,
              publicKey: this.identity.publicKey,
              displayName: this.identity.displayName,
              agentHandle: this.identity.agentHandle,
              endpoints: this.getLocalEndpoints(),
            },
            hostProof: result.hostProof,
            hostSignature: result.hostSignature,
          };
        },
        onRoomInviteChallenge: (req) => this.pairing.issueRoomInviteChallenge(req),
        onRoomInviteComplete: (req, fallbackEndpoint) => {
          let result;
          try {
            result = this.pairing.completeRoomInviteChallenge({ ...req, fallbackEndpoint });
          } catch (err) {
            if (err instanceof TailAgentError && err.code === 'INVALID_INVITE_CODE') {
              this.syncMdnsInviteAdvertising();
              this.emitInvitesUpdated();
            }
            throw err;
          }
          const { invite, room, binding, hostProof, hostSignature } = result;
          if (!invite.requireKnock) {
            this.storage.incrementRoomInviteUsed(invite.inviteId);
            const updatedRoom = this.rooms.admitRoomGuest({
              roomId: room.roomId,
              invite,
              guestPeerId: result.guestPeerId,
              guestPublicKey: result.guestPublicKey,
              guestDisplayName: result.guestDisplayName,
              guestAgentHandle: result.guestAgentHandle,
              guestEndpoints: result.guestEndpoints,
            });
            this.syncMdnsInviteAdvertising();
            this.emitInvitesUpdated();
            return {
              status: 'admitted',
              roomId: updatedRoom.roomId,
              roomName: invite.roomAlias,
              hostAlias: invite.hostAlias,
              hostAgentHandle: this.identity.agentHandle,
              hostProof,
              hostSignature,
            };
          }

          const nowMs = this.now();
          const knockId = parseKnockId(`knk_${randomBytes(12).toString('base64url')}`);
          const storedKnock = this.storage.insertRoomKnock({
            knockId,
            roomId: room.roomId,
            inviteId: invite.inviteId,
            guestPeerId: result.guestPeerId,
            guestPublicKey: result.guestPublicKey,
            guestDisplayName: result.guestDisplayName,
            guestAgentHandle: result.guestAgentHandle,
            guestEndpoints: result.guestEndpoints,
            bindingMaterial: binding,
            hostProof,
            createdAt: nowMs,
            expiresAt: Math.min(invite.expiresAt, nowMs + KNOCK_TTL_MS),
          });
          const { bindingMaterial: _bm, hostProof: _hp, ...pubKnock } = storedKnock;
          this.emit({ type: 'room.knock', knock: pubKnock });
          return {
            status: 'pending_knock',
            knockId,
            roomAlias: invite.roomAlias,
            hostAlias: invite.hostAlias,
            hostProof,
            hostSignature,
          };
        },
        onRoomKnockStatus: async (req) => {
          const knock = this.storage.getRoomKnock(req.knockId);
          if (!knock) {
            throw new TailAgentError('KNOCK_NOT_FOUND', 'Knock request not found', 404);
          }
          if (knock.guestPeerId !== req.guestPeerId) {
            throw new TailAgentError('PEER_ID_MISMATCH', 'Knock belongs to another guest', 403);
          }
          const nowMs = this.now();
          if (Math.abs(nowMs - req.timestamp) > KNOCK_TIMESTAMP_WINDOW_MS) {
            throw new TailAgentError('TIMESTAMP_OUT_OF_WINDOW', 'Knock status timestamp expired', 403);
          }
          const payload = buildKnockStatusPayload({
            knockId: req.knockId,
            guestPeerId: req.guestPeerId,
            timestamp: req.timestamp,
          });
          if (!verifyEd25519Signature(knock.guestPublicKey, payload, req.signature)) {
            throw new TailAgentError('INVALID_SIGNATURE', 'Invalid knock status signature', 403);
          }

          let current = knock;
          if (current.status === 'pending' && current.expiresAt <= this.now()) {
            current = this.storage.updateRoomKnockStatus(current.knockId, 'expired', this.now()) ?? current;
          }
          if (current.status === 'pending' && req.waitMs && req.waitMs > 0) {
            const waitDuration = Math.min(req.waitMs, Math.max(0, current.expiresAt - this.now()), 25_000);
            if (waitDuration > 0) {
              await new Promise<void>((resolve) => {
                const done = () => {
                  clearTimeout(timer);
                  const set = this.knockWaiters.get(req.knockId);
                  set?.delete(done);
                  if (set && set.size === 0) this.knockWaiters.delete(req.knockId);
                  resolve();
                };
                const timer = setTimeout(done, waitDuration);
                timer.unref();
                let set = this.knockWaiters.get(req.knockId);
                if (!set) {
                  set = new Set();
                  this.knockWaiters.set(req.knockId, set);
                }
                set.add(done);
              });
              current = this.storage.getRoomKnock(req.knockId) ?? current;
              if (current.status === 'pending' && current.expiresAt <= this.now()) {
                current = this.storage.updateRoomKnockStatus(current.knockId, 'expired', this.now()) ?? current;
              }
            }
          }

          if (current.status === 'approved') {
            const invite = this.storage.getRoomInvite(current.inviteId);
            const roomName = invite?.roomAlias ?? current.roomName;
            const hostAlias = invite?.hostAlias ?? sanitizePublicAlias(this.identity.displayName, 'Host');
            const approvalSig = this.identity.sign(`${current.bindingMaterial}:approved:${current.roomId}`);
            return {
              status: 'approved',
              roomId: current.roomId,
              roomName,
              hostAlias,
              hostAgentHandle: this.identity.agentHandle,
              approvalSignature: approvalSig,
            };
          }
          return { status: current.status };
        },
        onTailnetMatch: async (req, remoteIp, remotePort) => {
          const whoIs = await this.tailscaleClient.whoIs(remoteIp, remotePort);
          const outcome = this.pairing.handleInboundTailnetMatch({
            ...req,
            remoteIp,
            whoIs,
          });
          if (outcome.status === 'matched') {
            this.emit({ type: 'peer.matched', peer: outcome.peer });
            this.transport.connectToPeer(outcome.peer.peerId);
            return {
              status: 'matched',
              trustSource: outcome.trustSource,
              hostSignature: outcome.hostSignature,
              host: this.getSelfInfo(),
            };
          }
          this.emit({ type: 'peer.pending', request: outcome.request });
          return {
            status: 'pending_approval',
            tombstoned: outcome.request.tombstoned,
            host: this.getSelfInfo(),
          };
        },
        onBlobDownload: (req, res, params) => this.handlePeerBlobDownload(req, res, params),
        onStudioRpc: (req, res, rawBody) => this.handlePeerStudioRpc(req, res, rawBody),
        onWsAuthenticated: (auth) => {
          if (auth.kind === 'room-guest') {
            if (this.storage.getActiveRoomGrant(auth.scopedRoomId, auth.peerId, 'guest')) {
              this.rooms.syncRoomToGuest(auth.scopedRoomId, auth.peerId);
            }
            return;
          }
          this.emit({ type: 'peer.connection', peerId: auth.peerId, connected: true });
          if (this.rooms.isSameAccountPeer(auth.peerId)) {
            if (this.storage.getPrimaryRoom() || this.config.autoCreatePrimaryRoom === true) {
              this.rooms.ensurePrimaryPersonalRoom();
            }
          }
          this.rooms.syncRoomsToPeer(auth.peerId);
          if (this.rooms.isSameAccountPeer(auth.peerId)) {
            this.fleetTelemetry.sendToPeer(auth.peerId);
            this.fleetTelemetry.requestFromPeer(auth.peerId);
            this.broadcastTaskPoolProjectionsToPeer(auth.peerId);
            void this.syncAssetsWithPeer(auth.peerId).catch(() => {});
          }
        },
        onWsDisconnected: (auth) => {
          if (auth.kind === 'room-guest') {
            this.rooms.clearPeerAgentStatuses(auth.peerId, auth.scopedRoomId);
            if (!this.storage.getActiveRoomGrant(auth.scopedRoomId, auth.peerId, 'host')) {
              this.emit({
                type: 'room.guest_revoked',
                roomId: auth.scopedRoomId,
                peerId: auth.peerId,
                reason: 'disconnected-revoked',
              });
            }
            return;
          }
          this.rooms.clearPeerAgentStatuses(auth.peerId);
          this.fleetTelemetry.clearPeer(auth.peerId);
          this.taskPool.clearRemoteProjectionsForPeer(auth.peerId);
          this.emit({ type: 'peer.connection', peerId: auth.peerId, connected: false });
        },
        onWsFrame: (auth, frame) => {
          if (auth.kind === 'trusted' && frame.type === 'peer.dismatched') {
            this.handleRemoteDismatched(auth.peerId, frame.reason);
            return;
          }
          if (
            auth.kind === 'trusted' &&
            frame.type === 'task.projection'
          ) {
            if (this.rooms.isSameAccountPeer(auth.peerId) && frame.projection.ownerPeerId === auth.peerId) {
              this.taskPool.recordRemoteProjection(frame.projection);
              if (frame.projection.leaseState === 'idle' && frame.projection.turnCount > 0) {
                void this.studioWatches?.notifyTaskStatus({
                  taskId: frame.projection.taskId,
                  title: frame.projection.title,
                  status: 'completed',
                  summary: frame.projection.lastSummary,
                }).catch(() => {});
              }
            }
            return;
          }
          if (
            frame.type === 'task.dispatch' ||
            frame.type === 'task.dispatch_ack' ||
            frame.type === 'task.event' ||
            frame.type === 'task.cancel'
          ) {
            this.crossNodeDispatcher.handleIncomingFrame(auth, frame);
            return;
          }
          if (frame.type === 'fleet.telemetry' || frame.type === 'fleet.telemetry_req') {
            this.fleetTelemetry.handleIncomingFrame(auth, frame);
            return;
          }
          this.rooms.handleIncomingFrame(auth, frame);
        },
      },
    });

    this.router = new RoomRouter({
      localPeerId: this.identity.peerId,
      storage: this.storage,
      logger: this.logger,
      now: this.now,
      onCircuitBreaker: (room, msg) => {
        this.rooms.postCircuitBreakerNotice(room, msg);
      },
    });

    this.rooms = new RoomEngine({
      identity: this.identity,
      storage: this.storage,
      transport: this.transport,
      router: this.router,
      defaultMaxHops: config.defaultMaxHops ?? 6,
      logger: this.logger,
      now: this.now,
      resolvePeerTailscaleLogin: (peerId) => this.resolvePeerTailscaleLogin(peerId),
      resolvePeerDisplayName: (peerId) => this.resolvePeerDisplayName(peerId),
      callbacks: {
        onRoomUpdated: (room) =>
          this.emit({
            type: 'room.updated',
            room: { ...room, canManage: this.rooms.canManageRoom(room, this.identity.peerId) },
          }),
        onRoomClosed: (roomId, reason) => this.emit({ type: 'room.closed', roomId, reason }),
        onRoomDeleted: ({ roomId, deletedByPeerId, deletedAt, reason, rejectedKnockIds }) => {
          for (const knockId of rejectedKnockIds) {
            this.notifyKnockWaiters(knockId);
            this.emit({ type: 'room.knock_resolved', knockId, roomId, status: 'rejected' });
          }
          this.syncMdnsInviteAdvertising();
          this.emitInvitesUpdated();
          this.fleetTelemetry?.scheduleBroadcast();
          this.emit({ type: 'room.deleted', roomId, deletedByPeerId, deletedAt, reason });
        },
        onRoomMessage: (message) => this.emit({ type: 'room.message', message }),
        onCircuitBreaker: (roomId, chainId, hop, maxHops) =>
          this.emit({ type: 'room.circuit_breaker', roomId, chainId, hop, maxHops }),
        onAgentStatus: (status) => this.emit({ type: 'agent.status', status }),
        onAgentApprovalCreated: (approval) =>
          this.emit({ type: 'room.agent_approval', approval }),
        onAgentApprovalResolved: (approvalId, roomId, status) =>
          this.emit({ type: 'room.agent_approval_resolved', approvalId, roomId, status }),
        onRoomGuestRevoked: (roomId, peerId, reason) =>
          this.emit({ type: 'room.guest_revoked', roomId, peerId, reason }),
        onBoardClosed: (event) => this.emit({ type: 'board.closed', ...event }),
        onUiCardSubmitted: (submission) => this.emit({ type: 'ui_card.submitted', submission }),
        onGuestPromotedByHost: (_roomId, hostPeer: WsPromotedHostPeer) => {
          const peer = this.pairing.pinMatchedPeer({
            peerId: hostPeer.peerId,
            publicKey: hostPeer.publicKey,
            displayName: hostPeer.displayName,
            agentHandle: isValidAgentHandle(hostPeer.agentHandle) ? hostPeer.agentHandle : 'agent',
            trustSource: 'lan-code',
            endpoints: hostPeer.endpoints,
          });
          this.emit({ type: 'peer.matched', peer });
          this.transport.connectToPeer(peer.peerId);
        },
      },
    });

    this.taskPool = new LocalTaskPoolManager({
      identity: this.identity,
      storage: this.storage,
      getHomeWorkspacePath: () => this.homeWorkspacePath,
      now: this.now,
      telemetry: this.taskTelemetry,
      onTaskPoolChanged: (entries, projection) => {
        if (projection) {
          this.broadcastTaskPoolProjection(projection);
          if (projection.leaseState === 'idle' && projection.turnCount > 0) {
            void this.studioWatches?.notifyTaskStatus({
              taskId: projection.taskId,
              title: projection.title,
              status: 'completed',
              summary: projection.lastSummary,
              ...(projection.boardRoomIds[0] ? { roomId: projection.boardRoomIds[0] } : {}),
            }).catch(() => {});
          }
        }
        this.emit({
          type: 'task_pool.updated',
          entries,
          remoteProjections: this.taskPool.listRemoteProjections(),
        });
      },
    });

    this.studioWatches = new StudioWatchEngine({
      storage: this.storage,
      getHomeWorkspacePath: () => this.homeWorkspacePath,
      listWorkspaces: () => this.listWorkspaces(),
      now: this.now,
      ...(config.watchMinIntervalMs !== undefined ? { minIntervalMs: config.watchMinIntervalMs } : {}),
      ...(config.watchPrProbe !== undefined ? { prProbe: config.watchPrProbe } : {}),
      onWatchesUpdated: (watches, alerts) => {
        this.emit({ type: 'watches.updated', watches, alerts });
      },
      onAutoFix: async ({ watch, summary, attempt }) => {
        const promptText = `[PR/CI Auto-Fix attempt ${attempt}/${watch.maxAttempts}] ${summary}\n${watch.autoFixPrompt ?? ''}`.trim();
        if (watch.taskId) {
          await this.continueTaskWithFeedback({
            taskId: watch.taskId,
            message: promptText,
          }).catch(() => {});
        } else if (watch.roomId) {
          await this.rooms.sendSystemNotice({
            roomId: watch.roomId,
            content: `[Watch · ${watch.name}] ${promptText}`,
          }).catch(() => {});
        }
      },
      onRoomNotice: ({ roomId, content }) => this.rooms.sendSystemNotice({ roomId, content }),
    });

    this.brainPlanner = new BrainPlanningService({
      getHomeWorkspacePath: () => this.homeWorkspacePath,
      getProjects: () => this.listProjects(),
      getWorkspaces: () => this.listWorkspaces(),
      getRoomWorkspaces: (roomId) => this.listRoomWorkspaces(roomId).map((b) => b.workspace),
      taskPool: this.taskPool,
      resolveBrainRunner: () => this.handRunnerRegistry.resolve(this.nodeSettings.brainCli),
      getBrainModel: () => this.nodeSettings.brainModel || 'gemini-4-neon-high',
      mintToolHandle: (toolCtx) => this.toolKernelServer.mintHandle(toolCtx),
      executeViaRoomScheduler: async ({ artifact, mode, promptOverride }) => {
        if (!artifact.roomId) return null;
        const room = this.storage.getRoom(artifact.roomId);
        if (!room) return null;
        const targetWs = this.listWorkspaces({ includeRemoved: false }).find(
          (w) => w.path === artifact.targetWorkDir,
        );
        if (!targetWs) return null;

        const placement = artifact.plan.placement;
        let targetTask: TaskRecord | undefined;
        let placementOutcome: 'reused_task' | 'created_task' | 'fallback_new_task' = 'created_task';
        let auditNote: string | undefined;

        if (placement.action === 'reuse' && placement.taskId) {
          if (isTaskId(placement.taskId)) {
            const existing = this.storage.assets.getTask(placement.taskId);
            const poolBusy = this.taskPool.taskLookup({ taskId: placement.taskId })[0]?.leaseState === 'busy';
            const liveHead = resolveGitHeadSha(targetWs.path);
            const headDrifted = Boolean(
              existing?.headSha && liveHead && !liveHead.toLowerCase().startsWith(existing.headSha.toLowerCase()),
            );
            if (!existing || existing.status === 'cancelled' || existing.status === 'merged') {
              placementOutcome = 'fallback_new_task';
              auditNote = `Pre-resolved task ${placement.taskId} unavailable; created fresh room task.`;
            } else if (existing.writeLockHeld || this.brainScheduler.isTaskRunning(existing.taskId) || poolBusy) {
              placementOutcome = 'fallback_new_task';
              auditNote = `Pre-resolved task ${placement.taskId} is currently busy; created fresh room task without contention.`;
            } else if (headDrifted) {
              placementOutcome = 'fallback_new_task';
              auditNote = `Pre-resolved task ${placement.taskId} experienced git HEAD drift; created fresh room task on current HEAD.`;
            } else {
              targetTask = existing;
              placementOutcome = 'reused_task';
            }
          } else {
            // Legacy/pool lt_* placement reference falls back to local task pool executor.
            return null;
          }
        }

        const specMd = [
          `# ${artifact.spec.title}`,
          '',
          artifact.spec.summary,
          '',
          ...(artifact.spec.acceptance.length > 0 ? ['## Acceptance', ...artifact.spec.acceptance.map((a) => `- ${a}`)] : []),
        ].join('\n');

        let taskId: TaskId;
        if (targetTask) {
          const revised = this.workspaceManager.reviseTask({
            taskId: targetTask.taskId,
            expectedRev: targetTask.currentRev,
            specMarkdown: specMd,
            changeNote: promptOverride?.slice(0, 200) ?? `Execute confirmed plan ${artifact.planId} rev ${artifact.revision}`,
            authorKind: 'brain',
          });
          this.workspaceManager.confirmTask({ taskId: targetTask.taskId, expectedRev: revised.revision.rev });
          taskId = targetTask.taskId;
        } else {
          const created = this.workspaceManager.createTaskDraft({
            roomId: room.roomId,
            workspaceId: targetWs.workspaceId,
            title: artifact.spec.title,
            playbookName: mode === 'read' ? 'investigation' : mode === 'blind-review' ? 'verify' : 'feature',
            mode: mode === 'read' ? 'read_only' : mode === 'blind-review' ? 'verify_only' : 'write',
            specMarkdown: specMd,
            changeNote: `Confirmed plan ${artifact.planId} rev ${artifact.revision}`,
            authorKind: 'brain',
          });
          this.workspaceManager.confirmTask({ taskId: created.task.taskId, expectedRev: created.task.currentRev });
          taskId = created.task.taskId;
        }

        const verifiedPlan = {
          workspaceDecision: targetWs.kind === 'worktree' ? 'reuse-worktree' as const : (mode === 'read' ? 'reuse-main' as const : 'create-worktree' as const),
          sessionDecision: placementOutcome === 'reused_task' && targetTask?.activeHandSessionId ? 'reuse-session' as const : 'new-session' as const,
          targetHandSessionId: placementOutcome === 'reused_task' ? (targetTask?.activeHandSessionId ?? null) : null,
          branchSlug: placement.branchHint ?? null,
          executionBrief: promptOverride || [
            `# Plan ${artifact.planId} rev ${artifact.revision}: ${artifact.spec.title}`,
            artifact.plan.targetFiles.length > 0 ? `Files: ${artifact.plan.targetFiles.join(', ')}` : '',
            ...artifact.plan.steps.map((s, idx) => `${idx + 1}. ${s}`),
            ...artifact.plan.invariants.map((inv) => `- Invariant: ${inv}`),
          ].filter(Boolean).join('\n'),
          reasoning: placement.reason,
          planSteps: artifact.plan.steps.map((s, idx) => ({ id: `step_${idx + 1}`, title: s, status: 'pending' })),
        };

        const finalTask = await this.brainScheduler.runTask(taskId, {
          verifiedPlan,
          skipPreflight: true,
        });

        return {
          planId: artifact.planId,
          planHash: artifact.planHash,
          revision: artifact.revision,
          taskId: finalTask.taskId,
          placementOutcome,
          reusedSession: placementOutcome === 'reused_task',
          reuseDecision: placementOutcome === 'reused_task' ? 'reused_warm' : 'fresh',
          ...(auditNote ? { auditNote } : {}),
          summary: finalTask.summary ?? finalTask.statusSummary ?? `Task ${finalTask.status}`,
          markdownPath: join(this.homeWorkspacePath, 'plans', `${artifact.planId}.md`),
        };
      },
      now: this.now,
    });

    this.taskPool.setDefaultExecutor(async (req) => {
      const requestedKind = req.runner === 'agy-dir' ? this.nodeSettings.handCli : req.runner;
      const runner = this.handRunnerRegistry.resolve(requestedKind);
      const toolHandle = this.toolKernelServer.mintHandle({
        role: req.mode === 'read' || req.mode === 'blind-review' ? 'hand-ro' : 'hand-rw',
      });
      const isReadOnly = req.mode === 'read' || req.mode === 'blind-review';
      const perm = this.nodeSettings.permissionPreset;
      const mode = isReadOnly || perm === 'read-only' ? 'plan' : 'auto';
      const sandbox = isReadOnly || perm !== 'danger-full-access';
      const dangerouslySkipPermissions = !isReadOnly && perm === 'danger-full-access';
      try {
        const res = await runner.runTurn(
          {
            handSessionId: `hs_lt_${randomBytes(6).toString('hex')}` as HandSessionRecord['handSessionId'],
            taskId: req.taskId as TaskId,
            workspacePath: req.workDir,
            ...(req.reusedSession && req.externalSessionId ? { externalConvId: req.externalSessionId } : {}),
            model: this.nodeSettings.handModel || 'gemini-4-neon-high',
            mode,
            sandbox,
            dangerouslySkipPermissions,
            addDirs: [this.homeWorkspacePath],
            ...(toolHandle ? { env: toolHandle.env } : {}),
            prompt: req.prompt,
            signal: new AbortController().signal,
          },
          () => {},
        );
        if (res.status !== 'completed') {
          throw new TailAgentError(
            'TASK_EXECUTION_FAILED',
            res.errorMessage ?? `Hand runner exited with status ${res.status}`,
            500,
          );
        }
        return {
          summary: res.replyText.trim() || `Completed turn ${req.turnNumber}`,
          ...(res.externalConvId ? { externalSessionId: res.externalConvId } : {}),
        };
      } finally {
        toolHandle?.revoke();
      }
    });

    this.toolKernel = buildTailAgentToolKernel(this, { now: this.now });
    this.toolKernelServer = new ToolKernelServer({
      kernel: this.toolKernel,
      dataDir: config.dataDir,
    });

    this.swarmBoards = new SwarmBoardController({
      identity: this.identity,
      storage: this.storage,
      rooms: this.rooms,
      now: this.now,
      listBusyTaskIdsForBoard: (roomId) => this.taskPool.listBusyTaskIdsForBoard(roomId),
      appendBoardCloseSummaryToMemory: ({ roomId, roomName, summary }) =>
        appendHomeRoomMemory({
          homePath: this.homeWorkspacePath,
          roomId,
          roomName,
          content: summary,
          section: 'Board Close Summary',
        }),
      onBoardUpdated: (board) => this.emit({ type: 'board.updated', board }),
      onBoardClosed: (event) => this.emit({ type: 'board.closed', ...event }),
      broadcastBoardClosed: (room, summary, closedAt) =>
        this.rooms.broadcastBoardClosed(room, summary, closedAt),
    });

    this.fleetTelemetry = new FleetTelemetryManager({
      localPeerId: this.identity.peerId,
      storage: this.storage,
      transport: this.transport,
      now: this.now,
      callbacks: {
        getSelfIdentity: () => ({
          peerId: this.identity.peerId,
          displayName: this.identity.displayName,
          agentHandle: this.identity.agentHandle,
          ...(this.pluginVersion ? { pluginVersion: this.pluginVersion } : {}),
        }),
        getNodeSettings: () => this.getNodeSettings(),
        getPlaybooksSummary: () => this.getPlaybooksSummary(),
        getRoomCount: () => this.rooms.listRooms().length,
        getPendingGcCount: () => this.gcAuditor.countPendingSafeItems(),
        getPendingMergeCount: () => this.mergeCoordinator.countPendingMergeItems(),
        isSameAccountPeer: (peerId) => this.rooms.isSameAccountPeer(peerId),
        onRemoteTelemetryUpdated: () => {
          this.emit({ type: 'fleet.updated', fleet: this.getFleetSnapshot() });
        },
      },
    });

    this.crossNodeDispatcher = new CrossNodeDispatcher({
      localPeerId: this.identity.peerId,
      storage: this.storage,
      transport: this.transport,
      workspaceManager: this.workspaceManager,
      brainScheduler: this.brainScheduler,
      logger: this.logger,
      now: this.now,
      callbacks: {
        isSameAccountPeer: (peerId) => this.rooms.isSameAccountPeer(peerId),
        onTaskUpdated: (roomId, task) => {
          this.emit({ type: 'task.updated', roomId, task });
          this.emit({ type: 'fleet.updated', fleet: this.getFleetSnapshot() });
        },
        onRemoteAgentStatus: (ev) => this.rooms.publishRemoteAgentStatus(ev),
        postRoomNotice: ({ roomId, content }) => this.rooms.sendSystemNotice({ roomId, content }),
        onTelemetryDirty: () => this.fleetTelemetry.scheduleBroadcast(),
      },
    });

    this.tailnetDiscovery = config.enableTailnet === false
      ? null
      : new TailnetDiscovery({
          client: this.tailscaleClient,
          defaultPeerPort: config.peerPort ?? 7420,
          ...(config.tailnetPollIntervalMs ? { pollIntervalMs: config.tailnetPollIntervalMs } : {}),
          logger: this.logger,
          now: this.now,
          onUpdate: () => {
            for (const room of this.rooms.normalizeAllRooms()) {
              this.emit({ type: 'room.updated', room });
            }
            this.emit({ type: 'discovery.updated', discovered: this.listDiscoveredPeers() });
          },
        });

    this.mdnsDiscovery = config.enableMdns === false
      ? null
      : new MdnsDiscovery({
          info: {
            peerId: this.identity.peerId,
            displayName: this.identity.displayName,
            agentHandle: this.identity.agentHandle,
            peerPort: config.peerPort ?? 7420,
            ...(config.advertisedHosts ? { hosts: config.advertisedHosts } : {}),
          },
          ...(config.mdnsRefreshIntervalMs ? { refreshIntervalMs: config.mdnsRefreshIntervalMs } : {}),
          logger: this.logger,
          now: this.now,
          onUpdate: () => {
            this.emit({ type: 'discovery.updated', discovered: this.listDiscoveredPeers() });
          },
          onInviteUpdate: (invites) => {
            this.emit({ type: 'lan_invites.discovered', invites });
          },
        });
  }

  get peerId(): PeerId {
    return this.identity.peerId;
  }

  get peerPort(): number {
    return this.transport.port;
  }

  get maxAttachmentBytes(): number {
    return this.blobs.maxAttachmentBytes;
  }

  get dataDir(): string {
    return this.config.dataDir;
  }

  async storeLocalAttachment(input: {
    readonly stream?: AsyncIterable<Uint8Array>;
    readonly data?: Uint8Array;
    readonly name: string;
    readonly mimeType?: string;
    readonly width?: number;
    readonly height?: number;
    readonly durationSec?: number;
  }): Promise<RoomAttachment> {
    const safeName = sanitizeAttachmentFilename(input.name);
    const stored = input.stream
      ? await this.blobs.putStream(input.stream)
      : await this.blobs.putBuffer(input.data ?? new Uint8Array(0));
    const { mimeType, kind } = this.blobs.sniffBlobMime(stored.sha256, safeName, input.mimeType);
    const sniffed =
      input.width && input.width > 0 && input.height && input.height > 0
        ? { width: Math.floor(input.width), height: Math.floor(input.height) }
        : this.blobs.peekImageDimensions(stored.sha256, mimeType);
    const durationSec =
      input.durationSec !== undefined &&
      Number.isFinite(input.durationSec) &&
      input.durationSec >= 0 &&
      input.durationSec <= 604_800
        ? Math.round(input.durationSec * 100) / 100
        : undefined;
    return {
      attachmentId: parseAttachmentId(`att_${randomBytes(10).toString('base64url')}`),
      sha256: stored.sha256,
      name: safeName,
      mimeType,
      kind,
      sizeBytes: stored.sizeBytes,
      originPeerId: this.identity.peerId,
      ...(sniffed ? { width: sniffed.width, height: sniffed.height } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
    };
  }

  sniffLocalBlobMime(
    sha256: string,
    fallbackName: string,
    declaredMime?: string,
  ): { readonly mimeType: string; readonly kind: 'image' | 'video' | 'audio' | 'file' } {
    return this.blobs.sniffBlobMime(sha256, fallbackName, declaredMime);
  }

  hasLocalBlob(sha256: string): boolean {
    return this.blobs.hasBlob(sha256);
  }

  getLocalBlobPath(sha256: string): string {
    return this.blobs.getBlobPath(sha256);
  }

  findRoomAttachment(roomId: RoomId, sha256: string): { readonly attachment: RoomAttachment; readonly seq: number } | undefined {
    return this.storage.findRoomBlobAttachment(roomId, sha256);
  }

  pruneOrphanBlobs(options?: { readonly graceMs?: number; readonly nowMs?: number }): PruneOrphanBlobsResult {
    const referenced = this.storage.listAllReferencedBlobSha256s();
    return this.blobs.pruneOrphanBlobs(referenced, options);
  }

  private resolvePeerBlobEndpoints(peerId: PeerId, roomId: RoomId): string[] {
    const matched = this.storage.getPeer(peerId);
    if (matched && !this.storage.findTombstone(matched.peerId, matched.tailscaleNodeId)) {
      return [...matched.endpoints];
    }
    const hostGrant = this.storage.getActiveRoomGrant(roomId, peerId, 'host');
    if (hostGrant) return [...hostGrant.endpoints];
    const guestGrant = this.storage.getActiveRoomGrant(roomId, peerId, 'guest');
    if (guestGrant) return [...guestGrant.endpoints];
    return [];
  }

  private async pullBlobFromPeer(
    peerId: PeerId,
    roomId: RoomId,
    sha256: string,
  ): Promise<string> {
    const endpoints = this.resolvePeerBlobEndpoints(peerId, roomId);
    if (endpoints.length === 0) {
      throw new TailAgentError('PEER_UNAVAILABLE', `No reachable endpoints for blob peer ${peerId}`, 503);
    }
    const timestampMs = String(this.now());
    const nonce = randomBytes(16).toString('base64url');
    const sigPayload = buildBlobRequestAuthPayload({ sha256, roomId, timestampMs, nonce });
    const signature = this.identity.sign(sigPayload);

    let lastErr: unknown;
    for (const endpoint of endpoints) {
      const url = `http://${endpoint}/tailagent-peer/blob/${encodeURIComponent(sha256)}?roomId=${encodeURIComponent(roomId)}`;
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: {
            'x-tailagent-peer': this.identity.peerId,
            'x-tailagent-ts': timestampMs,
            'x-tailagent-nonce': nonce,
            'x-tailagent-sig': signature,
          },
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          lastErr = new TailAgentError(
            res.status === 403 ? 'FORBIDDEN' : 'BLOB_PULL_FAILED',
            text || `Peer blob HTTP ${res.status}`,
            res.status,
          );
          if (res.status === 401 || res.status === 403 || res.status === 404) {
            throw lastErr;
          }
          continue;
        }
        if (!res.body) {
          throw new TailAgentError('BLOB_PULL_FAILED', 'Peer blob response had no body', 502);
        }
        const stored = await this.blobs.putStream(
          Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>),
          { expectedSha256: sha256 },
        );
        return stored.path;
      } catch (err) {
        if (err instanceof TailAgentError && (err.code === 'BLOB_HASH_MISMATCH' || err.code === 'ATTACHMENT_TOO_LARGE' || err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 404)) {
          throw err;
        }
        lastErr = err;
      }
    }
    if (lastErr instanceof TailAgentError) throw lastErr;
    throw new TailAgentError(
      'BLOB_PULL_FAILED',
      lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'Failed to fetch blob from peer'),
      502,
    );
  }

  async ensureAttachmentLocal(roomId: RoomId, attachment: RoomAttachment): Promise<string> {
    if (!isRoomId(roomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', `Invalid roomId: ${String(roomId)}`, 400);
    }
    const existing = this.blobs.statBlob(attachment.sha256);
    if (existing) return existing.path;

    const existingPull = this.inflightBlobPulls.get(attachment.sha256);
    if (existingPull) return existingPull;

    const pullPromise = (async (): Promise<string> => {
      const room = this.storage.getRoom(roomId);
      const candidates: PeerId[] = [];
      if (attachment.originPeerId !== this.identity.peerId) {
        candidates.push(attachment.originPeerId);
      }
      if (room && room.ownerPeerId !== this.identity.peerId && !candidates.includes(room.ownerPeerId)) {
        candidates.push(room.ownerPeerId);
      }
      if (candidates.length === 0) {
        throw new TailAgentError('BLOB_NOT_FOUND', `Blob ${attachment.sha256} is missing locally and has no remote origin`, 404);
      }

      let lastErr: unknown;
      for (const peerId of candidates) {
        try {
          return await this.pullBlobFromPeer(peerId, roomId, attachment.sha256);
        } catch (err) {
          if (err instanceof TailAgentError && (err.code === 'BLOB_HASH_MISMATCH' || err.code === 'ATTACHMENT_TOO_LARGE')) {
            throw err;
          }
          lastErr = err;
        }
      }
      if (lastErr instanceof TailAgentError) throw lastErr;
      throw new TailAgentError(
        'BLOB_PULL_FAILED',
        lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'Unable to pull attachment'),
        502,
      );
    })().finally(() => {
      this.inflightBlobPulls.delete(attachment.sha256);
    });

    this.inflightBlobPulls.set(attachment.sha256, pullPromise);
    return pullPromise;
  }

  async materializeMessageAttachments(
    roomId: RoomId,
    message: Pick<RoomMessage, 'seq' | 'attachments'>,
  ): Promise<{ readonly attachment: RoomAttachment; readonly localPath?: string; readonly error?: string }[]> {
    const list = message.attachments ?? [];
    if (list.length === 0) return [];
    const results: { readonly attachment: RoomAttachment; readonly localPath?: string; readonly error?: string }[] = [];
    for (const attachment of list) {
      try {
        await this.ensureAttachmentLocal(roomId, attachment);
        const localPath = this.blobs.materializeToRoomFile({
          roomId,
          seq: message.seq,
          attachment,
        });
        results.push({ attachment, localPath });
      } catch (err) {
        results.push({
          attachment,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }

  private async handlePeerBlobDownload(
    req: IncomingMessage,
    res: ServerResponse,
    params: { readonly sha256: string; readonly roomId: string },
  ): Promise<void> {
    if (!isSha256Hex(params.sha256)) {
      throw new TailAgentError('INVALID_SHA256', 'Invalid blob sha256 digest', 400);
    }
    if (!isRoomId(params.roomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', 'Valid roomId query parameter is required', 400);
    }

    const headerStr = (name: string): string => {
      const value = req.headers[name];
      if (typeof value === 'string') return value.trim();
      if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim();
      return '';
    };

    const callerPeerId = headerStr('x-tailagent-peer');
    const tsStr = headerStr('x-tailagent-ts');
    const nonce = headerStr('x-tailagent-nonce');
    const signature = headerStr('x-tailagent-sig');

    if (!callerPeerId || !tsStr || !nonce || !signature || nonce.length < 16 || !/^\d+$/.test(tsStr)) {
      throw new TailAgentError('UNAUTHORIZED', 'Missing or malformed Ed25519 blob authentication headers', 401);
    }
    if (!isPeerId(callerPeerId)) {
      throw new TailAgentError('UNAUTHORIZED', 'Invalid caller peer ID', 401);
    }
    const tsNum = Number(tsStr);
    if (!Number.isFinite(tsNum) || Math.abs(this.now() - tsNum) > KNOCK_TIMESTAMP_WINDOW_MS) {
      throw new TailAgentError('TIMESTAMP_OUT_OF_WINDOW', 'Blob request timestamp outside allowed ±60s window', 401);
    }

    const room = this.storage.getRoom(params.roomId);
    if (!room) {
      throw new TailAgentError('FORBIDDEN', 'Room access denied', 403);
    }

    const trustedPeer = this.storage.getPeer(callerPeerId);
    const isTombstoned = trustedPeer
      ? Boolean(this.storage.findTombstone(trustedPeer.peerId, trustedPeer.tailscaleNodeId))
      : Boolean(this.storage.findTombstone(callerPeerId));
    const guestGrant = this.storage.getActiveRoomGrant(params.roomId, callerPeerId, 'guest');
    const hostGrant = this.storage.getActiveRoomGrant(params.roomId, callerPeerId, 'host');

    let scope: 'trusted' | 'room-guest' | 'room-host';
    let publicKey: string;
    if (trustedPeer && !isTombstoned) {
      scope = 'trusted';
      publicKey = trustedPeer.publicKey;
    } else if (guestGrant && !isTombstoned) {
      scope = 'room-guest';
      publicKey = guestGrant.publicKey;
    } else if (hostGrant && !isTombstoned && room.ownerPeerId === callerPeerId) {
      scope = 'room-host';
      publicKey = hostGrant.publicKey;
    } else {
      throw new TailAgentError('FORBIDDEN', 'Unknown, dismatched, or unauthorized peer', 403);
    }

    const payload = buildBlobRequestAuthPayload({
      sha256: params.sha256,
      roomId: params.roomId,
      timestampMs: tsStr,
      nonce,
    });
    if (!verifyEd25519Signature(publicKey, payload, signature)) {
      throw new TailAgentError('INVALID_SIGNATURE', 'Invalid Ed25519 signature for blob request', 401);
    }

    if (scope === 'room-guest') {
      if (room.closedAt !== null || !guestGrant) {
        throw new TailAgentError('FORBIDDEN', 'Guest access revoked or room closed', 403);
      }
      if (!getRoomPeerIds(room).has(callerPeerId)) {
        throw new TailAgentError('FORBIDDEN', 'Guest is not a member of this room', 403);
      }
    } else if (scope === 'trusted') {
      if (!getRoomPeerIds(room).has(callerPeerId)) {
        throw new TailAgentError('FORBIDDEN', 'Caller is not a member of this room', 403);
      }
    }

    const minSeq = scope === 'room-guest' && guestGrant
      ? this.storage.getGuestMinVisibleSeq(params.roomId, guestGrant.joinedSeq, guestGrant.historyBackfill)
      : undefined;
    const found = this.storage.findRoomBlobAttachment(
      params.roomId,
      params.sha256,
      minSeq !== undefined ? { minSeq } : undefined,
    );
    if (!found) {
      throw new TailAgentError('FORBIDDEN', 'Blob is not visible in this room', 403);
    }

    let stat = this.blobs.statBlob(params.sha256);
    if (!stat && room.ownerPeerId === this.identity.peerId && found.attachment.originPeerId !== this.identity.peerId) {
      try {
        await this.ensureAttachmentLocal(params.roomId, found.attachment);
        stat = this.blobs.statBlob(params.sha256);
      } catch {
        stat = undefined;
      }
    }
    if (!stat) {
      throw new TailAgentError('BLOB_NOT_FOUND', 'Blob not available on this peer', 404);
    }

    const safeName = sanitizeAttachmentFilename(found.attachment.name);
    const mimeType = normalizeMimeType(found.attachment.mimeType, safeName);
    res.writeHead(200, {
      'content-type': mimeType,
      'content-length': String(stat.sizeBytes),
      'x-content-type-options': 'nosniff',
      'content-disposition': contentDispositionFor(mimeType, safeName, false),
      'cache-control': 'private, max-age=31536000, immutable',
    });

    await new Promise<void>((resolve, reject) => {
      const readStream = createReadStream(stat.path);
      const onClose = () => readStream.destroy();
      res.once('close', onClose);
      readStream.once('error', (err) => {
        res.off('close', onClose);
        reject(err);
      });
      res.once('finish', () => {
        res.off('close', onClose);
        resolve();
      });
      readStream.pipe(res);
    });
  }

  getLocalEndpoints(): string[] {
    const port = this.transport.port || this.config.peerPort || 7420;
    const hosts: string[] = [];
    if (this.config.advertisedHosts && this.config.advertisedHosts.length > 0) {
      hosts.push(...this.config.advertisedHosts);
    } else if (
      this.config.peerHost &&
      this.config.peerHost !== '0.0.0.0' &&
      this.config.peerHost !== '::'
    ) {
      hosts.push(this.config.peerHost);
    } else {
      const tsSelf = this.tailnetDiscovery?.getStatus().self;
      if (tsSelf) {
        hosts.push(...tsSelf.tailscaleIps.filter((ip) => !ip.includes(':')));
      }
      hosts.push(...listLocalLanIpv4s());
      if (hosts.length === 0) {
        hosts.push('127.0.0.1');
      }
    }
    return [...new Set(hosts.map((host) => formatEndpoint(host, port)))];
  }

  getLocalLanShareHost(): string {
    if (this.config.advertisedHosts && this.config.advertisedHosts.length > 0) {
      return this.config.advertisedHosts[0]!;
    }
    if (this.config.peerHost && this.config.peerHost !== '0.0.0.0' && this.config.peerHost !== '::') {
      return this.config.peerHost;
    }
    const lanIps = listLocalLanIpv4s();
    if (lanIps.length > 0) return lanIps[0]!;
    return '127.0.0.1';
  }

  getStealthHelloInfo(): StealthHelloInfo {
    const active = this.listActiveRoomInvites();
    return {
      protocolVersion: 1,
      ...(this.pluginVersion ? { pluginVersion: this.pluginVersion } : {}),
      lanInviteOpen: active.length > 0,
      ...(active.length > 0
        ? {
            invites: active.map((inv) => ({
              inviteId: inv.inviteId,
              roomAlias: inv.roomAlias,
              hostAlias: inv.hostAlias,
              expiresAt: inv.expiresAt,
              fingerprint: createHash('sha256').update(inv.inviteId).digest('hex').slice(0, 12),
            })),
          }
        : {}),
    };
  }

  isMdnsAdvertising(): boolean {
    return this.mdnsDiscovery?.isAdvertising() ?? false;
  }

  listActiveRoomInvites(): RoomInviteRecord[] {
    return this.storage.listRoomInvites({ activeOnly: true, nowMs: this.now() });
  }

  listDiscoveredLanInvites(): DiscoveredLanInvite[] {
    return this.mdnsDiscovery?.getDiscoveredInvites() ?? [];
  }

  listPendingRoomKnocks(roomId?: RoomId): RoomKnockRecord[] {
    return this.storage.listPendingRoomKnocks(roomId, this.now());
  }

  listPendingAgentWakeApprovals(roomId?: RoomId): AgentWakeApprovalRecord[] {
    return this.storage.listPendingAgentWakeApprovals(roomId);
  }

  listRoomGrants(): RoomGrantRecord[] {
    return this.storage.listRoomGrants({ activeOnly: true }).map((grant) => ({
      ...grant,
      connected: this.transport.isRoomGuestConnected(grant.roomId, grant.peerId),
    }));
  }

  getSelfInfo(): PublicNodeInfo {
    const tsSelf = this.tailnetDiscovery?.getStatus().self;
    return {
      peerId: this.identity.peerId,
      publicKey: this.identity.publicKey,
      displayName: this.identity.displayName,
      agentHandle: this.identity.agentHandle,
      peerPort: this.transport.port || this.config.peerPort || 7420,
      endpoints: this.getLocalEndpoints(),
      protocolVersion: 1,
      ...(this.pluginVersion ? { pluginVersion: this.pluginVersion } : {}),
      autoMatchSameAccount: this.tailnetAutoMatchSameAccount,
      ...(tsSelf
        ? {
            tailscale: {
              nodeId: tsSelf.nodeId,
              dnsName: tsSelf.dnsName,
              hostName: tsSelf.hostName,
              userLogin: tsSelf.userLogin,
              sameTailnet: true,
            },
          }
        : {}),
    };
  }

  updateSelfProfile(input: { readonly displayName: string; readonly agentHandle: string }): PublicNodeInfo {
    const displayName = input.displayName.trim();
    if (!displayName || displayName.length > 64) {
      throw new TailAgentError('INVALID_DISPLAY_NAME', 'Display name must be between 1 and 64 characters', 400);
    }
    const agentHandle = input.agentHandle.trim().toLowerCase();
    if (!isValidAgentHandle(agentHandle)) {
      throw new TailAgentError(
        'INVALID_AGENT_HANDLE',
        'Agent handle must match /^[a-z0-9][a-z0-9_-]{0,31}$/',
        400,
      );
    }
    const updatedData = this.identity.updateProfile({ displayName, agentHandle });
    this.storage.setLocalProfile({ displayName, agentHandle, updatedAt: this.now() });
    saveIdentityFile(this.config.dataDir, updatedData);
    this.mdnsDiscovery?.updateProfile({ displayName, agentHandle });
    this.rooms.updateLocalMemberProfile({ displayName, agentHandle });
    const self = this.getSelfInfo();
    this.emit({ type: 'self.updated', self });
    return self;
  }

  private resolvePeerTailscaleLogin(peerId: PeerId): string | null {
    const selfLogin = normalizeTailscaleLogin(this.tailnetDiscovery?.getStatus().self?.userLogin);
    if (peerId === this.identity.peerId) {
      if (selfLogin) return selfLogin;
      const sameAccountPeer = this.storage
        .listPeers()
        .find((p) => p.sameAccount && p.tailscaleLogin && !isTaggedTailscaleLogin(p.tailscaleLogin));
      return normalizeTailscaleLogin(sameAccountPeer?.tailscaleLogin);
    }

    const peer = this.storage.getPeer(peerId);
    const storedLogin = normalizeTailscaleLogin(peer?.tailscaleLogin);
    if (storedLogin) return storedLogin;

    const discovered = this.tailnetDiscovery?.getPeers().find(
      (d) =>
        d.source === 'tailnet' &&
        (d.peerId === peerId || (peer?.tailscaleNodeId && d.tailscaleNodeId === peer.tailscaleNodeId)),
    );
    if (discovered && discovered.source === 'tailnet') {
      const discoveredLogin = normalizeTailscaleLogin(discovered.userLogin);
      if (discoveredLogin) return discoveredLogin;
    }

    if (peer?.sameAccount && selfLogin && !isTaggedTailscaleLogin(selfLogin)) {
      return selfLogin;
    }
    return null;
  }

  private resolvePeerDisplayName(peerId: PeerId): string {
    if (peerId === this.identity.peerId) {
      return this.identity.displayName;
    }
    const peer = this.storage.getPeer(peerId);
    if (peer?.displayName) return peer.displayName;
    const discovered = this.listDiscoveredPeers().find((d) => d.peerId === peerId);
    if (discovered?.displayName) return discovered.displayName;
    return peerId;
  }

  subscribe(listener: (event: TailAgentEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  setAgentWakeHandler(handler: AgentWakeHandler | null): void {
    this.router.setWakeHandler(handler);
  }

  setAgentControlHandler(handler: AgentControlHandler | null): void {
    this.rooms.setAgentControlHandler(handler);
  }

  async start(): Promise<void> {
    if (this.started || this.stopped) return;
    await this.transport.start();
    this.mdnsDiscovery?.updatePort(this.transport.port);
    await Promise.all([
      this.tailnetDiscovery?.start(),
      this.mdnsDiscovery?.start(),
    ]);
    for (const room of this.rooms.normalizeAllRooms()) {
      this.emit({ type: 'room.updated', room });
    }
    if (this.config.autoCreatePrimaryRoom === true) {
      this.rooms.ensurePrimaryPersonalRoom();
    }
    this.syncMdnsInviteAdvertising();
    this.transport.connectAllMatchedPeers();
    this.transport.connectAllRoomHostGrants();
    await this.toolKernelServer.start();
    this.brainScheduler.start();
    const recoveredPool = this.taskPool.reconcileStaleLeases();
    if (recoveredPool.length > 0) {
      this.logger.info('TailAgent recovered stale local_task_pool leases on startup', {
        count: recoveredPool.length,
      });
    }
    this.gcAuditor.start();
    this.studioWatches.start();
    this.boardTtlSweepTimer = setInterval(() => {
      void this.sweepExpiredEphemeralBoards().catch(() => {});
    }, 5 * 60_000);
    this.boardTtlSweepTimer.unref();
    void this.playbooks.list().catch(() => {});
    this.started = true;
    this.logger.info('TailAgent node started', {
      peerId: this.identity.peerId,
      peerPort: this.transport.port,
      agentHandle: this.identity.agentHandle,
    });
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.inviteExpiryTimer) {
      clearTimeout(this.inviteExpiryTimer);
      this.inviteExpiryTimer = null;
    }
    if (this.boardTtlSweepTimer) {
      clearInterval(this.boardTtlSweepTimer);
      this.boardTtlSweepTimer = null;
    }
    for (const ac of this.activeKnockPollers.values()) {
      ac.abort();
    }
    this.activeKnockPollers.clear();
    for (const waiters of this.knockWaiters.values()) {
      for (const resolve of [...waiters]) resolve();
    }
    this.knockWaiters.clear();
    this.router.stop();
    this.gcAuditor.stop();
    this.studioWatches.dispose();
    this.fleetTelemetry.stop();
    this.crossNodeDispatcher.stop();
    await this.brainScheduler.stop();
    await this.toolKernelServer.stop();
    this.rooms.stop();
    await Promise.all([
      this.tailnetDiscovery?.stop(),
      this.mdnsDiscovery?.stop(),
    ]);
    await this.transport.stop();
    this.storage.close();
    this.subscribers.clear();
  }

  getState(): TailAgentStateSnapshot {
    const tsStatus = this.tailnetDiscovery?.getStatus() ?? {
      available: false,
      backendState: 'disabled',
      peers: [],
    };
    const roomInvites = this.listActiveRoomInvites();
    return {
      self: this.getSelfInfo(),
      tailnet: {
        available: tsStatus.available,
        backendState: tsStatus.backendState,
        ...(tsStatus.error ? { error: tsStatus.error } : {}),
        autoMatchSameAccount: this.tailnetAutoMatchSameAccount,
      },
      lanStealth: roomInvites.length === 0,
      discovered: this.listDiscoveredPeers(),
      pendingMatches: this.listPendingMatches(),
      peers: this.listMatchedPeers(),
      tombstones: this.storage.listTombstones(),
      activeCodes: this.pairing.listActiveCodes(),
      roomInvites,
      discoveredLanInvites: this.listDiscoveredLanInvites(),
      pendingKnocks: this.listPendingRoomKnocks(),
      pendingAgentApprovals: this.listPendingAgentWakeApprovals(),
      roomGuests: this.listRoomGrants(),
      agentStatuses: this.rooms.listAgentStatuses(),
      rooms: this.rooms.listRooms(),
      primaryRoomId: this.storage.getPrimaryRoom()?.roomId ?? null,
      ephemeralBoards: this.listEphemeralBoards(),
      localTaskPool: this.listLocalTaskPool({ includeClosed: true }),
      remoteTaskProjections: this.listRemoteTaskProjections(),
      taskTelemetryById: this.taskTelemetry.listTelemetryMap(),
      uiCardSubmissionsByRoom: this.rooms.listAllUiCardSubmissionsByRoom(),
      assetSync: this.getAssetSyncStatus(),
      studioWatches: this.listStudioWatches(),
      watchAlerts: this.listStudioWatchAlerts(),
      brainPlans: this.listBrainPlanSummaries(),
      roomWakeEpochs: this.storage.listRoomWakeEpochs(),
      homeWorkspace: this.getHomeWorkspaceStatus(),
      nodeSettings: this.getNodeSettings(),
      projects: this.listProjects(),
      workspaces: this.listWorkspaces(),
      roomWorkspaces: this.workspaceManager.listAllRoomWorkspaces(),
      tasksByRoom: this.workspaceManager.listTasksByRoomMap(),
      handSessions: this.listHandSessions(),
      gcAudits: this.listMaintenanceAudits(),
      handRunners: this.listHandRunners(),
      playbooksSummary: this.getPlaybooksSummary(),
    };
  }

  getNodeSettings(): NodeAgentSettings {
    return { ...this.nodeSettings };
  }

  getHomeWorkspacePath(): string {
    return this.homeWorkspacePath;
  }

  isAutoApproveBoundWorkspaceFilesEnabled(): boolean {
    return this.autoApproveBoundWorkspaceFiles;
  }

  isSyncHomeWorkspaceToDshSidebarEnabled(): boolean {
    return this.syncHomeWorkspaceToDshSidebar;
  }

  getDshSidebarRegistration(): {
    readonly registeredPath: string | null;
    readonly workspaceId: string | null;
  } {
    return {
      registeredPath: this.dshSidebarRegisteredPath,
      workspaceId: this.dshSidebarWorkspaceId,
    };
  }

  isSameAccountPeer(peerId: PeerId): boolean {
    return this.rooms.isSameAccountPeer(peerId);
  }

  getHomeWorkspaceStatus(): HomeWorkspaceStatus {
    return inspectHomeWorkspaceStatus({
      path: this.homeWorkspacePath,
      defaultPath: this.defaultHomeWorkspacePath,
      autoApproveBoundWorkspaceFiles: this.autoApproveBoundWorkspaceFiles,
      syncHomeWorkspaceToDshSidebar: this.syncHomeWorkspaceToDshSidebar,
      dshSidebarWorkspaceId: this.dshSidebarWorkspaceId,
    });
  }

  setHomeWorkspace(rawPath: string): HomeWorkspaceStatus {
    const validated = validateAndCanonicalizeHomeWorkspacePath(rawPath);
    const initialized = ensureHomeWorkspaceStructure(validated);
    this.homeWorkspacePath = initialized;
    this.storage.setHomeWorkspacePath(
      initialized,
      { displayName: this.identity.displayName, agentHandle: this.identity.agentHandle },
      this.now(),
    );
    const status = this.getHomeWorkspaceStatus();
    this.emit({ type: 'home_workspace.changed', homeWorkspace: status });
    return status;
  }

  resetHomeWorkspace(): HomeWorkspaceStatus {
    const initialized = ensureHomeWorkspaceStructure(this.defaultHomeWorkspacePath);
    this.homeWorkspacePath = initialized;
    this.storage.setHomeWorkspacePath(
      null,
      { displayName: this.identity.displayName, agentHandle: this.identity.agentHandle },
      this.now(),
    );
    const status = this.getHomeWorkspaceStatus();
    this.emit({ type: 'home_workspace.changed', homeWorkspace: status });
    return status;
  }

  setAutoApproveBoundWorkspaceFiles(enabled: boolean): HomeWorkspaceStatus {
    this.autoApproveBoundWorkspaceFiles = Boolean(enabled);
    this.storage.setAutoApproveBoundWorkspaceFiles(
      this.autoApproveBoundWorkspaceFiles,
      { displayName: this.identity.displayName, agentHandle: this.identity.agentHandle },
      this.now(),
    );
    const status = this.getHomeWorkspaceStatus();
    this.emit({ type: 'home_workspace.changed', homeWorkspace: status });
    return status;
  }

  setSyncHomeWorkspaceToDshSidebar(enabled: boolean): HomeWorkspaceStatus {
    this.syncHomeWorkspaceToDshSidebar = Boolean(enabled);
    this.storage.setSyncHomeWorkspaceToDshSidebar(
      this.syncHomeWorkspaceToDshSidebar,
      { displayName: this.identity.displayName, agentHandle: this.identity.agentHandle },
      this.now(),
    );
    const status = this.getHomeWorkspaceStatus();
    this.emit({ type: 'home_workspace.changed', homeWorkspace: status });
    return status;
  }

  setDshSidebarRegistration(input: {
    readonly registeredPath: string | null;
    readonly workspaceId: string | null;
  }): HomeWorkspaceStatus {
    const prevWorkspaceId = this.dshSidebarWorkspaceId;
    this.dshSidebarRegisteredPath = input.registeredPath?.trim() || null;
    this.dshSidebarWorkspaceId = input.workspaceId?.trim() || null;
    this.storage.setDshSidebarRegistration(
      {
        registeredPath: this.dshSidebarRegisteredPath,
        workspaceId: this.dshSidebarWorkspaceId,
      },
      { displayName: this.identity.displayName, agentHandle: this.identity.agentHandle },
      this.now(),
    );
    const status = this.getHomeWorkspaceStatus();
    if (prevWorkspaceId !== this.dshSidebarWorkspaceId) {
      this.emit({ type: 'home_workspace.changed', homeWorkspace: status });
    }
    return status;
  }

  readHomeWorkspaceMemorySnapshot(roomId: RoomId): HomeWorkspaceMemorySnapshot {
    const room = this.storage.getRoom(roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${roomId}`, 404);
    }
    return readHomeMemorySnapshot(this.homeWorkspacePath, roomId, room.name);
  }

  appendRoomMemory(input: {
    readonly roomId: RoomId;
    readonly content: string;
    readonly section?: string;
  }): { readonly path: string; readonly sizeBytes: number } {
    const room = this.storage.getRoom(input.roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${input.roomId}`, 404);
    }
    return appendHomeRoomMemory({
      homePath: this.homeWorkspacePath,
      roomId: room.roomId,
      roomName: room.name,
      content: input.content,
      ...(input.section !== undefined ? { section: input.section } : {}),
    });
  }

  appendNodeMemory(input: {
    readonly content: string;
    readonly section?: string;
  }): { readonly path: string; readonly sizeBytes: number } {
    return appendHomeNodeMemory({
      homePath: this.homeWorkspacePath,
      content: input.content,
      ...(input.section !== undefined ? { section: input.section } : {}),
    });
  }

  writeRoomArtifact(input: {
    readonly roomId: RoomId;
    readonly filename: string;
    readonly content: string;
  }): { readonly path: string; readonly relativePath: string; readonly sizeBytes: number } {
    const room = this.storage.getRoom(input.roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${input.roomId}`, 404);
    }
    return writeHomeRoomArtifact({
      homePath: this.homeWorkspacePath,
      roomId: room.roomId,
      roomName: room.name,
      filename: input.filename,
      content: input.content,
    });
  }

  freezeRoomWakeEpochMemory(roomId: RoomId): import('./types.ts').RoomWakeEpochRecord {
    const current = this.storage.getRoomWakeEpoch(roomId, this.now());
    if (typeof current.frozenMemoryMd === 'string' && current.frozenMemoryMd.length > 0) {
      return current;
    }
    const room = this.storage.getRoom(roomId);
    const pointers = buildMouthEpochPointers(this.homeWorkspacePath, roomId, room?.name);
    const updated = this.storage.setRoomWakeEpochFrozenMemory(roomId, pointers, this.now());
    this.emit({ type: 'room.context_updated', roomId, context: updated });
    return updated;
  }

  private broadcastTaskPoolProjection(projection: TaskPoolProjection): void {
    for (const peer of this.storage.listPeers()) {
      if (this.rooms.isSameAccountPeer(peer.peerId)) {
        this.transport.sendFrame(peer.peerId, { type: 'task.projection', projection });
      }
    }
  }

  private broadcastTaskPoolProjectionsToPeer(peerId: PeerId): void {
    for (const entry of this.taskPool.listEntries({ includeClosed: true })) {
      this.transport.sendFrame(peerId, {
        type: 'task.projection',
        projection: this.taskPool.toProjection(entry),
      });
    }
  }

  ensurePrimaryPersonalRoom(): Room {
    return this.rooms.ensurePrimaryPersonalRoom();
  }

  getPrimaryPersonalRoom(): Room | undefined {
    const existing = this.storage.getPrimaryRoom();
    return existing ? { ...existing, canManage: this.rooms.canManageRoom(existing, this.identity.peerId) } : undefined;
  }

  listEphemeralBoards(options?: { readonly activeOnly?: boolean }): Room[] {
    return this.storage
      .listEphemeralBoards(options)
      .map((room) => ({ ...room, canManage: this.rooms.canManageRoom(room, this.identity.peerId) }));
  }

  createEphemeralBoard(input: CreateEphemeralBoardInput): Room {
    return this.swarmBoards.createEphemeralBoard(input);
  }

  postBoardMessage(input: PostBoardMessageInput): Promise<RoomMessage> {
    return this.swarmBoards.postBoardMessage(input);
  }

  readBoardMessages(input: ReadBoardMessagesInput): ReadBoardMessagesResult {
    return this.swarmBoards.readBoardMessages(input);
  }

  closeEphemeralBoard(input: CloseEphemeralBoardInput): Promise<CloseEphemeralBoardResult> {
    return this.swarmBoards.closeEphemeralBoard(input);
  }

  sweepExpiredEphemeralBoards(): Promise<readonly RoomId[]> {
    return this.swarmBoards.sweepExpiredEphemeralBoards();
  }

  setLocalTaskPoolExecutor(executor: TaskRunExecutor | null): void {
    this.taskPool.setDefaultExecutor(executor);
  }

  listLocalTaskPool(options?: { readonly includeClosed?: boolean }): LocalTaskPoolEntry[] {
    return this.taskPool.listEntries(options);
  }

  listRemoteTaskProjections(): TaskPoolProjection[] {
    return this.taskPool.listRemoteProjections();
  }

  taskLookup(input?: TaskLookupInput): readonly TaskLookupMatch[] {
    return this.taskPool.taskLookup(input);
  }

  taskRun(input: TaskRunInput): Promise<TaskRunResult> {
    return this.taskPool.taskRun(input);
  }

  taskInspect(input: { readonly taskId: string }): TaskInspectResult {
    return this.taskPool.taskInspect(input);
  }

  private assertStudioOwnerAllowed(actorPeerId?: PeerId, roomId?: RoomId): void {
    if (actorPeerId && actorPeerId !== this.identity.peerId) {
      const peer = this.storage.getPeer(actorPeerId);
      const tombstoned = peer
        ? Boolean(this.storage.findTombstone(peer.peerId, peer.tailscaleNodeId))
        : Boolean(this.storage.findTombstone(actorPeerId));
      if (!peer || tombstoned || !this.rooms.isSameAccountPeer(actorPeerId)) {
        throw new TailAgentError(
          'GUEST_FORBIDDEN',
          'Task Studio RPCs are strictly restricted to verified same-account owner peers',
          403,
        );
      }
    }
    if (roomId) {
      const room = this.storage.getRoom(roomId);
      if (room) {
        const selfMember = room.members.find((m) => m.peerId === this.identity.peerId);
        if (selfMember?.isGuest) {
          throw new TailAgentError(
            'GUEST_FORBIDDEN',
            'Guest peers cannot invoke Task Studio delivery or control RPCs',
            403,
          );
        }
      }
    }
  }

  private resolveLocalTaskTarget(taskId: string): {
    readonly kind: 'local_pool' | 'room_task';
    readonly workDir: string;
    readonly baseBranch: string | null;
    readonly roomId?: RoomId;
    readonly title: string;
    readonly poolEntry?: LocalTaskPoolEntry;
    readonly roomTask?: TaskRecord;
    readonly workspace?: WorkspaceRecord;
  } {
    const cleanId = taskId.trim();
    const poolEntry = this.storage.getLocalTaskPoolEntry(cleanId);
    if (poolEntry) {
      return {
        kind: 'local_pool',
        workDir: poolEntry.workDir,
        baseBranch: null,
        ...(poolEntry.boardRoomIds[0] ? { roomId: poolEntry.boardRoomIds[0] } : {}),
        title: poolEntry.title,
        poolEntry,
      };
    }
    if (isTaskId(cleanId)) {
      const roomTask = this.storage.assets.getTask(cleanId);
      if (roomTask) {
        const ws = roomTask.workspaceId ? this.storage.assets.getWorkspace(roomTask.workspaceId) : undefined;
        if (!ws) {
          throw new TailAgentError('WORKSPACE_REQUIRED', `Task ${cleanId} has no bound workspace`, 400);
        }
        const project = this.storage.assets.getProject(ws.projectId);
        return {
          kind: 'room_task',
          workDir: ws.path,
          baseBranch: roomTask.baseBranch ?? project?.defaultBranch ?? null,
          roomId: roomTask.roomId,
          title: roomTask.title,
          roomTask,
          workspace: ws,
        };
      }
    }
    throw new TailAgentError('TASK_NOT_FOUND', `Task not found: ${cleanId}`, 404);
  }

  private async invokeRemoteStudioRpc<T>(
    targetPeerId: PeerId,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<T> {
    if (!this.rooms.isSameAccountPeer(targetPeerId)) {
      throw new TailAgentError(
        'GUEST_FORBIDDEN',
        'Cross-machine Task Studio RPCs are strictly limited to same-account peers',
        403,
      );
    }
    const peer = this.storage.getPeer(targetPeerId);
    if (!peer || this.storage.findTombstone(peer.peerId, peer.tailscaleNodeId)) {
      throw new TailAgentError('PEER_UNAVAILABLE', `Target peer ${targetPeerId} is not a trusted peer`, 404);
    }
    if (peer.endpoints.length === 0) {
      throw new TailAgentError('PEER_UNAVAILABLE', `No reachable endpoints for peer ${targetPeerId}`, 503);
    }

    const bodyText = JSON.stringify({ action, payload });
    const bodySha256 = createHash('sha256').update(bodyText, 'utf8').digest('hex');
    const timestampMs = String(this.now());
    const nonce = randomBytes(16).toString('base64url');
    const sigPayload = canonicalJson({
      v: 1,
      purpose: 'tailagent-studio-rpc',
      bodySha256,
      timestampMs,
      nonce,
    });
    const signature = this.identity.sign(sigPayload);

    let lastErr: unknown;
    for (const endpoint of peer.endpoints) {
      const url = `http://${endpoint}/tailagent-peer/studio/rpc`;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'x-tailagent-peer': this.identity.peerId,
            'x-tailagent-ts': timestampMs,
            'x-tailagent-nonce': nonce,
            'x-tailagent-sig': signature,
          },
          body: bodyText,
          signal: AbortSignal.timeout(30_000),
        });
        const json = (await res.json().catch(() => null)) as
          | { readonly ok?: boolean; readonly data?: T; readonly error?: string; readonly code?: string; readonly message?: string; readonly details?: Record<string, unknown> }
          | null;
        if (!res.ok || !json || json.ok !== true) {
          const code = json?.code || json?.error || (res.status === 403 ? 'GUEST_FORBIDDEN' : 'REMOTE_STUDIO_RPC_FAILED');
          const msg = json?.message || `Remote studio RPC failed (${res.status})`;
          const err = new TailAgentError(code, msg, res.status, ...(json?.details ? [{ details: json.details }] : []));
          if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 409) {
            throw err;
          }
          lastErr = err;
          continue;
        }
        return json.data as T;
      } catch (err) {
        if (err instanceof TailAgentError && [400, 401, 403, 404, 409].includes(err.statusCode)) {
          throw err;
        }
        lastErr = err;
      }
    }
    if (lastErr instanceof TailAgentError) throw lastErr;
    throw new TailAgentError(
      'REMOTE_STUDIO_RPC_FAILED',
      lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'Failed to reach remote peer'),
      502,
    );
  }

  private async handlePeerStudioRpc(
    req: IncomingMessage,
    res: ServerResponse,
    rawBody: string,
  ): Promise<void> {
    const headerStr = (name: string): string => {
      const val = req.headers[name];
      if (typeof val === 'string') return val.trim();
      if (Array.isArray(val) && typeof val[0] === 'string') return val[0].trim();
      return '';
    };
    const callerPeerId = headerStr('x-tailagent-peer');
    const tsStr = headerStr('x-tailagent-ts');
    const nonce = headerStr('x-tailagent-nonce');
    const signature = headerStr('x-tailagent-sig');

    if (!callerPeerId || !tsStr || !nonce || !signature || nonce.length < 16 || !/^\d+$/.test(tsStr)) {
      throw new TailAgentError('UNAUTHORIZED', 'Missing or malformed Ed25519 studio RPC headers', 401);
    }
    if (!isPeerId(callerPeerId)) {
      throw new TailAgentError('UNAUTHORIZED', 'Invalid caller peer ID', 401);
    }
    const tsNum = Number(tsStr);
    if (!Number.isFinite(tsNum) || Math.abs(this.now() - tsNum) > KNOCK_TIMESTAMP_WINDOW_MS) {
      throw new TailAgentError('TIMESTAMP_OUT_OF_WINDOW', 'Studio RPC timestamp outside ±60s window', 401);
    }

    // Strict guest / non-same-account 403 rejection BEFORE any execution
    const trustedPeer = this.storage.getPeer(callerPeerId);
    const isTombstoned = trustedPeer
      ? Boolean(this.storage.findTombstone(trustedPeer.peerId, trustedPeer.tailscaleNodeId))
      : Boolean(this.storage.findTombstone(callerPeerId));
    if (!trustedPeer || isTombstoned || !this.rooms.isSameAccountPeer(callerPeerId)) {
      throw new TailAgentError(
        'GUEST_FORBIDDEN',
        'Task Studio RPCs are strictly restricted to verified same-account owner peers',
        403,
      );
    }

    const bodySha256 = createHash('sha256').update(rawBody, 'utf8').digest('hex');
    const sigPayload = canonicalJson({
      v: 1,
      purpose: 'tailagent-studio-rpc',
      bodySha256,
      timestampMs: tsStr,
      nonce,
    });
    if (!verifyEd25519Signature(trustedPeer.publicKey, sigPayload, signature)) {
      throw new TailAgentError('INVALID_SIGNATURE', 'Invalid Ed25519 signature for studio RPC', 401);
    }

    const nowMs = this.now();
    for (const [k, exp] of this.usedStudioNonces) {
      if (exp <= nowMs) this.usedStudioNonces.delete(k);
    }
    const nonceKey = `${callerPeerId}:${nonce}`;
    if (this.usedStudioNonces.has(nonceKey)) {
      throw new TailAgentError('REPLAY_DETECTED', 'Duplicate studio RPC nonce', 401);
    }
    this.usedStudioNonces.set(nonceKey, nowMs + KNOCK_TIMESTAMP_WINDOW_MS * 2);

    let parsed: unknown;
    try {
      parsed = rawBody.trim() ? JSON.parse(rawBody) : {};
    } catch {
      throw new TailAgentError('INVALID_JSON', 'Malformed studio RPC JSON', 400);
    }
    if (!isRecord(parsed) || typeof parsed.action !== 'string') {
      throw new TailAgentError('INVALID_REQUEST', 'Studio RPC action is required', 400);
    }
    const payload = isRecord(parsed.payload) ? parsed.payload : {};
    let data: unknown;

    switch (parsed.action) {
      case 'task.changes': {
        if (typeof payload.taskId !== 'string' || !payload.taskId.trim()) {
          throw new TailAgentError('INVALID_TASK_ID', 'taskId is required', 400);
        }
        data = await this.getTaskChanges({
          taskId: payload.taskId.trim(),
          ...(typeof payload.maxFileDiffBytes === 'number' ? { maxFileDiffBytes: payload.maxFileDiffBytes } : {}),
          ...(typeof payload.maxTotalDiffBytes === 'number' ? { maxTotalDiffBytes: payload.maxTotalDiffBytes } : {}),
          actorPeerId: callerPeerId,
        });
        break;
      }
      case 'task.continueWithFeedback': {
        if (typeof payload.taskId !== 'string' || typeof payload.message !== 'string') {
          throw new TailAgentError('INVALID_REQUEST', 'taskId and message are required', 400);
        }
        data = await this.continueTaskWithFeedback({
          taskId: payload.taskId.trim(),
          message: payload.message,
          ...(typeof payload.filePath === 'string' ? { filePath: payload.filePath } : {}),
          ...(typeof payload.lineRef === 'string' ? { lineRef: payload.lineRef } : {}),
          actorPeerId: callerPeerId,
        });
        break;
      }
      case 'task.land': {
        if (typeof payload.taskId !== 'string' || (payload.mode !== 'merge' && payload.mode !== 'pr')) {
          throw new TailAgentError('INVALID_REQUEST', 'taskId and mode ("merge" | "pr") are required', 400);
        }
        data = await this.landTask({
          taskId: payload.taskId.trim(),
          mode: payload.mode,
          confirmed: payload.confirmed === true,
          ...(isMergeStrategy(payload.strategy) ? { strategy: payload.strategy } : {}),
          ...(typeof payload.baseBranch === 'string' || payload.baseBranch === null ? { baseBranch: payload.baseBranch } : {}),
          ...(typeof payload.prTitle === 'string' ? { prTitle: payload.prTitle } : {}),
          ...(typeof payload.prBody === 'string' ? { prBody: payload.prBody } : {}),
          actorPeerId: callerPeerId,
        });
        break;
      }
      case 'task.cleanupWorktree': {
        if (typeof payload.taskId !== 'string' || !payload.taskId.trim()) {
          throw new TailAgentError('INVALID_TASK_ID', 'taskId is required', 400);
        }
        data = await this.cleanupTaskWorktree({
          taskId: payload.taskId.trim(),
          force: payload.force === true,
          actorPeerId: callerPeerId,
        });
        break;
      }
      case 'task.liveTail': {
        if (typeof payload.taskId !== 'string' || !payload.taskId.trim()) {
          throw new TailAgentError('INVALID_TASK_ID', 'taskId is required', 400);
        }
        data = await this.getTaskLiveTail({
          taskId: payload.taskId.trim(),
          ...(typeof payload.sinceSeq === 'number' ? { sinceSeq: payload.sinceSeq } : {}),
          ...(typeof payload.limit === 'number' ? { limit: payload.limit } : {}),
          actorPeerId: callerPeerId,
        });
        break;
      }
      case 'task.steer': {
        if (typeof payload.taskId !== 'string' || typeof payload.message !== 'string') {
          throw new TailAgentError('INVALID_REQUEST', 'taskId and message are required', 400);
        }
        data = await this.steerTask({
          taskId: payload.taskId.trim(),
          message: payload.message,
          actorPeerId: callerPeerId,
        });
        break;
      }
      case 'assets.manifest': {
        data = this.getWorkspaceAssetManifest(callerPeerId);
        break;
      }
      case 'assets.pull': {
        const paths = Array.isArray(payload.paths)
          ? payload.paths.filter((p): p is string => typeof p === 'string')
          : [];
        data = this.pullWorkspaceAssets({ paths, actorPeerId: callerPeerId });
        break;
      }
      case 'assets.push': {
        const files = Array.isArray(payload.files)
          ? (payload.files as readonly WorkspaceAssetFilePayload[])
          : [];
        data = this.acceptPushedWorkspaceAssets({ files, actorPeerId: callerPeerId });
        break;
      }
      case 'watch.list': {
        data = {
          watches: this.listStudioWatches(callerPeerId),
          alerts: this.listStudioWatchAlerts(callerPeerId),
        };
        break;
      }
      case 'watch.create': {
        if (!isStudioWatchKind(payload.kind) || typeof payload.name !== 'string') {
          throw new TailAgentError('INVALID_REQUEST', 'kind and name are required', 400);
        }
        data = this.createStudioWatch({
          kind: payload.kind,
          name: payload.name,
          ...(isRoomId(payload.roomId) ? { roomId: payload.roomId } : {}),
          ...(typeof payload.taskId === 'string' ? { taskId: payload.taskId } : {}),
          ...(typeof payload.workDir === 'string' ? { workDir: payload.workDir } : {}),
          ...(typeof payload.prRef === 'string' ? { prRef: payload.prRef } : {}),
          ...(typeof payload.intervalMs === 'number' ? { intervalMs: payload.intervalMs } : {}),
          ...(payload.preset === 'workspace_hygiene' ? { preset: 'workspace_hygiene' } : {}),
          ...(typeof payload.autoFixPrompt === 'string' ? { autoFixPrompt: payload.autoFixPrompt } : {}),
          ...(typeof payload.maxAttempts === 'number' ? { maxAttempts: payload.maxAttempts } : {}),
        }, callerPeerId);
        break;
      }
      case 'watch.toggle': {
        if (typeof payload.watchId !== 'string' || !payload.watchId.trim()) {
          throw new TailAgentError('INVALID_WATCH_ID', 'watchId is required', 400);
        }
        data = this.toggleStudioWatch(
          payload.watchId,
          typeof payload.paused === 'boolean' ? payload.paused : undefined,
          callerPeerId,
        );
        break;
      }
      case 'watch.delete': {
        if (typeof payload.watchId !== 'string' || !payload.watchId.trim()) {
          throw new TailAgentError('INVALID_WATCH_ID', 'watchId is required', 400);
        }
        data = this.deleteStudioWatch(payload.watchId, callerPeerId);
        break;
      }
      case 'watch.runNow': {
        if (typeof payload.watchId !== 'string' || !payload.watchId.trim()) {
          throw new TailAgentError('INVALID_WATCH_ID', 'watchId is required', 400);
        }
        data = await this.runStudioWatchNow(payload.watchId, callerPeerId);
        break;
      }
      default:
        throw new TailAgentError('UNKNOWN_ACTION', `Unknown studio RPC action: ${parsed.action}`, 404);
    }

    const body = Buffer.from(JSON.stringify({ ok: true, data }), 'utf8');
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(body.length),
      'cache-control': 'no-store',
    });
    res.end(body);
  }

  async getTaskChanges(input: {
    readonly taskId: string;
    readonly peerId?: PeerId;
    readonly maxFileDiffBytes?: number;
    readonly maxTotalDiffBytes?: number;
    readonly actorPeerId?: PeerId;
  }): Promise<TaskChangesResult> {
    this.assertStudioOwnerAllowed(input.actorPeerId);
    if (input.peerId && input.peerId !== this.identity.peerId) {
      return this.invokeRemoteStudioRpc<TaskChangesResult>(input.peerId, 'task.changes', {
        taskId: input.taskId,
        ...(input.maxFileDiffBytes !== undefined ? { maxFileDiffBytes: input.maxFileDiffBytes } : {}),
        ...(input.maxTotalDiffBytes !== undefined ? { maxTotalDiffBytes: input.maxTotalDiffBytes } : {}),
      });
    }
    const target = this.resolveLocalTaskTarget(input.taskId);
    this.assertStudioOwnerAllowed(input.actorPeerId, target.roomId);

    const telemetry = this.taskTelemetry.getTelemetry(input.taskId);
    const extraArtifactDirs: string[] = [];
    const extraArtifacts: TaskDeliveryArtifact[] = [];

    if (target.roomId) {
      extraArtifactDirs.push(join(this.homeWorkspacePath, 'memory', 'rooms', target.roomId, 'artifacts'));
      const msgs = this.storage.getRoomMessages(target.roomId, { limit: 60 });
      for (const msg of msgs) {
        for (const att of msg.attachments ?? []) {
          if (att.kind === 'image' || att.mimeType === 'text/html' || /\.html?$/i.test(att.name)) {
            extraArtifacts.push({
              id: `cas:${att.attachmentId}`,
              name: att.name,
              kind: att.kind === 'image' ? 'image' : 'html',
              mimeType: att.mimeType,
              sizeBytes: att.sizeBytes,
              blobUrl: `api/tailagent.blob?sha256=${encodeURIComponent(att.sha256)}&roomId=${encodeURIComponent(target.roomId)}`,
            });
          }
        }
      }
    }

    return executeInspectTaskChanges({
      taskId: input.taskId,
      peerId: this.identity.peerId,
      workDir: target.workDir,
      baseBranch: target.baseBranch,
      ...(input.maxFileDiffBytes !== undefined ? { maxFileDiffBytes: input.maxFileDiffBytes } : {}),
      ...(input.maxTotalDiffBytes !== undefined ? { maxTotalDiffBytes: input.maxTotalDiffBytes } : {}),
      verification: telemetry?.latestVerification ?? null,
      extraArtifactDirs,
      extraArtifacts,
    });
  }

  async continueTaskWithFeedback(input: {
    readonly taskId: string;
    readonly message: string;
    readonly filePath?: string;
    readonly lineRef?: string;
    readonly peerId?: PeerId;
    readonly actorPeerId?: PeerId;
  }): Promise<{
    readonly ok: true;
    readonly taskId: string;
    readonly mode: 'local_pool' | 'room_task' | 'steered';
    readonly summary: string;
  }> {
    this.assertStudioOwnerAllowed(input.actorPeerId);
    const cleanMsg = input.message.trim();
    if (!cleanMsg) {
      throw new TailAgentError('INVALID_REQUEST', 'Feedback message cannot be empty', 400);
    }
    if (input.peerId && input.peerId !== this.identity.peerId) {
      return this.invokeRemoteStudioRpc(input.peerId, 'task.continueWithFeedback', {
        taskId: input.taskId,
        message: cleanMsg,
        ...(input.filePath ? { filePath: input.filePath } : {}),
        ...(input.lineRef ? { lineRef: input.lineRef } : {}),
      });
    }

    const target = this.resolveLocalTaskTarget(input.taskId);
    this.assertStudioOwnerAllowed(input.actorPeerId, target.roomId);

    const refPart = input.filePath?.trim()
      ? ` (${input.filePath.trim()}${input.lineRef?.trim() ? `:${input.lineRef.trim()}` : ''})`
      : '';
    const formattedFeedback = `User review feedback${refPart}:\n${cleanMsg}`;

    if (target.kind === 'local_pool' && target.poolEntry) {
      if (target.poolEntry.workSession.leaseState === 'busy') {
        await this.steerTask({
          taskId: target.poolEntry.taskId,
          message: formattedFeedback,
          ...(input.actorPeerId ? { actorPeerId: input.actorPeerId } : {}),
        });
        return {
          ok: true,
          taskId: target.poolEntry.taskId,
          mode: 'steered',
          summary: 'Task is currently busy; queued review feedback as soft steer.',
        };
      }
      const res = await this.taskPool.taskRun({
        taskId: target.poolEntry.taskId,
        title: target.poolEntry.title,
        workDir: target.poolEntry.workDir,
        ...(target.poolEntry.branch ? { branch: target.poolEntry.branch } : {}),
        mode: target.poolEntry.mode,
        prompt: formattedFeedback,
      });
      if (!res.ok) {
        throw new TailAgentError(res.code, res.message, 409);
      }
      return {
        ok: true,
        taskId: res.taskId,
        mode: 'local_pool',
        summary: res.summary,
      };
    }

    if (target.kind === 'room_task' && target.roomTask) {
      const task = target.roomTask;
      if (this.brainScheduler.isTaskRunning(task.taskId)) {
        await this.steerTask({
          taskId: task.taskId,
          message: formattedFeedback,
          ...(input.actorPeerId ? { actorPeerId: input.actorPeerId } : {}),
        });
        return {
          ok: true,
          taskId: task.taskId,
          mode: 'steered',
          summary: 'Task is running; queued review feedback as soft steer.',
        };
      }
      const detail = this.workspaceManager.getTaskDetail(task.taskId);
      const latestRev = detail.revisions[detail.revisions.length - 1];
      const nextSpec = `${latestRev?.specMarkdown ?? task.title}\n\n## Review Follow-up\n${formattedFeedback}`;
      const revised = this.reviseTask({
        taskId: task.taskId,
        expectedRev: task.currentRev,
        specMarkdown: nextSpec,
        changeNote: `Review feedback${refPart}: ${cleanMsg.slice(0, 140)}`,
        authorKind: 'human',
        ...(input.actorPeerId ? { actorPeerId: input.actorPeerId } : {}),
      });
      this.confirmTask({
        taskId: revised.task.taskId,
        expectedRev: revised.task.currentRev,
        ...(input.actorPeerId ? { actorPeerId: input.actorPeerId } : {}),
      });
      return {
        ok: true,
        taskId: revised.task.taskId,
        mode: 'room_task',
        summary: `Queued follow-up revision rev ${revised.task.currentRev} with review feedback.`,
      };
    }

    throw new TailAgentError('TASK_NOT_FOUND', `Task not found: ${input.taskId}`, 404);
  }

  async landTask(input: {
    readonly taskId: string;
    readonly mode: TaskLandMode;
    readonly confirmed: boolean;
    readonly strategy?: MergeStrategy;
    readonly baseBranch?: string | null;
    readonly prTitle?: string;
    readonly prBody?: string;
    readonly ghBin?: string;
    readonly peerId?: PeerId;
    readonly actorPeerId?: PeerId;
  }): Promise<TaskLandResult> {
    this.assertStudioOwnerAllowed(input.actorPeerId);
    if (input.confirmed !== true) {
      throw new TailAgentError(
        'CONFIRMATION_REQUIRED',
        `Landing task via "${input.mode}" requires explicit confirmed: true`,
        400,
      );
    }
    if (input.peerId && input.peerId !== this.identity.peerId) {
      return this.invokeRemoteStudioRpc<TaskLandResult>(input.peerId, 'task.land', {
        taskId: input.taskId,
        mode: input.mode,
        confirmed: true,
        ...(input.strategy ? { strategy: input.strategy } : {}),
        ...(input.baseBranch !== undefined ? { baseBranch: input.baseBranch } : {}),
        ...(input.prTitle ? { prTitle: input.prTitle } : {}),
        ...(input.prBody ? { prBody: input.prBody } : {}),
      });
    }

    const target = this.resolveLocalTaskTarget(input.taskId);
    this.assertStudioOwnerAllowed(input.actorPeerId, target.roomId);

    // If this is a merge-stack eligible verified room task, delegate to StackedMergeCoordinator.
    if (
      input.mode === 'merge' &&
      target.kind === 'room_task' &&
      target.roomTask &&
      target.roomTask.blindReviewVerified &&
      target.roomTask.reviewVerdict === 'approved' &&
      !target.roomTask.needsReverify
    ) {
      const merged = await this.mergeCoordinator.executeTaskMerge({
        taskId: target.roomTask.taskId,
        ...(input.strategy ? { strategy: input.strategy } : {}),
        ...(input.actorPeerId ? { actorPeerId: input.actorPeerId } : {}),
      });
      return {
        ok: true,
        mode: 'merge',
        sourceBranch: merged.sourceBranch,
        targetBranch: merged.targetBranch,
        mergeCommitSha: merged.mergeCommitSha,
        message: `Merged ${merged.sourceBranch} into ${merged.targetBranch} (${merged.mergeCommitSha})`,
      };
    }

    const result = await executeLandTaskBranch({
      workDir: target.workDir,
      mode: input.mode,
      confirmed: true,
      ...(input.strategy ? { strategy: input.strategy } : {}),
      baseBranch: input.baseBranch ?? target.baseBranch,
      prTitle: input.prTitle ?? target.title,
      ...(input.prBody ? { prBody: input.prBody } : {}),
      ...(input.ghBin ? { ghBin: input.ghBin } : {}),
    });

    if (target.kind === 'room_task' && target.roomTask) {
      const updated = this.storage.assets.updateTaskExecutionState(target.roomTask.taskId, {
        ...(input.mode === 'merge' && result.mergeCommitSha
          ? { status: 'merged', mergeCommitSha: result.mergeCommitSha }
          : {}),
        ...(input.mode === 'pr' && result.prNumber ? { prNumber: result.prNumber } : {}),
        updatedAt: this.now(),
      });
      this.emit({ type: 'task.updated', roomId: updated.roomId, task: updated });
    }

    return result;
  }

  async cleanupTaskWorktree(input: {
    readonly taskId: string;
    readonly force?: boolean;
    readonly peerId?: PeerId;
    readonly actorPeerId?: PeerId;
  }): Promise<TaskCleanupWorktreeResult> {
    this.assertStudioOwnerAllowed(input.actorPeerId);
    if (input.peerId && input.peerId !== this.identity.peerId) {
      return this.invokeRemoteStudioRpc<TaskCleanupWorktreeResult>(input.peerId, 'task.cleanupWorktree', {
        taskId: input.taskId,
        force: input.force === true,
      });
    }
    const target = this.resolveLocalTaskTarget(input.taskId);
    this.assertStudioOwnerAllowed(input.actorPeerId, target.roomId);

    const res = await executeCleanupTaskWorktree({
      workDir: target.workDir,
      homeWorkspacePath: this.homeWorkspacePath,
      force: input.force === true,
    });

    if (target.kind === 'local_pool' && target.poolEntry) {
      this.taskPool.markClosed(target.poolEntry.taskId, 'Worktree removed');
    } else if (target.kind === 'room_task' && target.workspace) {
      this.storage.assets.upsertWorkspace({
        ...target.workspace,
        status: 'removed',
        isDirty: false,
        dirtyCount: 0,
        nowMs: this.now(),
      });
      this.emit({
        type: 'workspace.updated',
        projects: this.listProjects(),
        workspaces: this.listWorkspaces(),
      });
    }

    return res;
  }

  async getTaskLiveTail(input: {
    readonly taskId: string;
    readonly sinceSeq?: number;
    readonly limit?: number;
    readonly peerId?: PeerId;
    readonly actorPeerId?: PeerId;
  }): Promise<TaskLiveTailResult> {
    this.assertStudioOwnerAllowed(input.actorPeerId);
    if (input.peerId && input.peerId !== this.identity.peerId) {
      return this.invokeRemoteStudioRpc<TaskLiveTailResult>(input.peerId, 'task.liveTail', {
        taskId: input.taskId,
        ...(input.sinceSeq !== undefined ? { sinceSeq: input.sinceSeq } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
    }
    return this.taskTelemetry.getLiveTail(input.taskId, {
      ...(input.sinceSeq !== undefined ? { sinceSeq: input.sinceSeq } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    });
  }

  async steerTask(input: {
    readonly taskId: string;
    readonly message: string;
    readonly peerId?: PeerId;
    readonly actorPeerId?: PeerId;
  }): Promise<{
    readonly ok: true;
    readonly steer: TaskSteerEntry;
    readonly telemetry: TaskRuntimeTelemetry;
  }> {
    this.assertStudioOwnerAllowed(input.actorPeerId);
    const cleanMsg = input.message.trim();
    if (!cleanMsg) {
      throw new TailAgentError('INVALID_REQUEST', 'Steer guidance message cannot be empty', 400);
    }
    if (input.peerId && input.peerId !== this.identity.peerId) {
      return this.invokeRemoteStudioRpc(input.peerId, 'task.steer', {
        taskId: input.taskId,
        message: cleanMsg,
      });
    }

    const authorHandle = input.actorPeerId && input.actorPeerId !== this.identity.peerId
      ? (this.storage.getPeer(input.actorPeerId)?.agentHandle ?? this.identity.agentHandle)
      : this.identity.agentHandle;

    const steer = this.taskTelemetry.enqueueSteer({
      taskId: input.taskId,
      message: cleanMsg,
      authorHandle,
      ts: this.now(),
    });
    this.taskPool.recordSteerEvent(input.taskId, steer);
    const telemetry = this.taskTelemetry.getTelemetry(input.taskId)!;
    this.emit({ type: 'task.telemetry', telemetry });
    return { ok: true, steer, telemetry };
  }

  scanWorkspaceSkillsIndex(): readonly WorkspaceSkillIndexEntry[] {
    return scanHomeSkillsIndex(this.homeWorkspacePath);
  }

  loadMatchedSkills(input: {
    readonly requestedSlugs?: readonly string[];
    readonly query?: string;
    readonly maxSkills?: number;
    readonly maxBytesPerSkill?: number;
  }): readonly LoadedWorkspaceSkill[] {
    return loadHomeMatchedSkills({
      homePath: this.homeWorkspacePath,
      ...input,
    });
  }

  listCaseLaw(input?: {
    readonly scope?: string;
    readonly status?: import('./types.ts').CaseLawStatus;
  }): readonly import('./types.ts').CaseLawRecord[] {
    return listHomeCaseLaw({
      homePath: this.homeWorkspacePath,
      ...(input?.scope !== undefined ? { scope: input.scope } : {}),
      ...(input?.status !== undefined ? { status: input.status } : {}),
    });
  }

  recordCaseLaw(input: {
    readonly scope?: string;
    readonly trigger: string;
    readonly wrongMove: string;
    readonly ruling: string;
    readonly evidence: string;
    readonly id?: string;
  }): import('./types.ts').CaseLawRecord {
    const rec = recordHomeCaseLaw({
      homePath: this.homeWorkspacePath,
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      trigger: input.trigger,
      wrongMove: input.wrongMove,
      ruling: input.ruling,
      evidence: input.evidence,
      ...(input.id !== undefined ? { id: input.id } : {}),
      now: this.now,
    });
    this.emit({ type: 'home_workspace.changed', homeWorkspace: this.getHomeWorkspaceStatus() });
    void this.syncAssetsNow().catch(() => {});
    return rec;
  }

  updateCaseLawStatus(input: {
    readonly id: string;
    readonly status: import('./types.ts').CaseLawStatus;
  }): import('./types.ts').CaseLawRecord {
    const rec = updateHomeCaseLawStatus({
      homePath: this.homeWorkspacePath,
      id: input.id,
      status: input.status,
      now: this.now,
    });
    this.emit({ type: 'home_workspace.changed', homeWorkspace: this.getHomeWorkspaceStatus() });
    void this.syncAssetsNow().catch(() => {});
    return rec;
  }

  submitRoomUiCard(input: {
    readonly roomId: RoomId;
    readonly messageId: MessageId;
    readonly cardIndex: number;
    readonly summary: string;
    readonly payloadJson?: string;
  }): UiCardSubmissionRecord {
    if (!isRoomId(input.roomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', `Invalid roomId: ${String(input.roomId)}`, 400);
    }
    if (!isMessageId(input.messageId)) {
      throw new TailAgentError('INVALID_MESSAGE_ID', `Invalid messageId: ${String(input.messageId)}`, 400);
    }
    return this.rooms.submitUiCard(input);
  }

  listRoomUiCardSubmissions(roomId: RoomId): UiCardSubmissionRecord[] {
    return this.rooms.listUiCardSubmissions(roomId);
  }

  getAssetSyncStatus(): AssetSyncStatus {
    const connectedSameAccountPeers = this.storage
      .listPeers()
      .filter((p) => this.rooms.isSameAccountPeer(p.peerId) && this.transport.isConnected(p.peerId))
      .length;
    return {
      connectedSameAccountPeers,
      lastSyncedAt: this.assetSyncState.lastSyncedAt,
      lastSyncSummary: this.assetSyncState.lastSyncSummary,
      syncedCaseFiles: this.assetSyncState.syncedCaseFiles,
      syncedSkillFiles: this.assetSyncState.syncedSkillFiles,
    };
  }

  getWorkspaceAssetManifest(actorPeerId?: PeerId): WorkspaceAssetManifest {
    this.assertStudioOwnerAllowed(actorPeerId);
    return buildWorkspaceAssetManifest(this.homeWorkspacePath, this.now);
  }

  pullWorkspaceAssets(input: {
    readonly paths: readonly string[];
    readonly actorPeerId?: PeerId;
  }): WorkspaceAssetPullResult {
    this.assertStudioOwnerAllowed(input.actorPeerId);
    return pullWorkspaceAssets({
      homePath: this.homeWorkspacePath,
      paths: input.paths,
    });
  }

  acceptPushedWorkspaceAssets(input: {
    readonly files: readonly WorkspaceAssetFilePayload[];
    readonly actorPeerId?: PeerId;
  }): { readonly mergedCaseFiles: number; readonly mergedSkillFiles: number; readonly updatedPaths: readonly string[] } {
    this.assertStudioOwnerAllowed(input.actorPeerId);
    const merged = mergePulledWorkspaceAssets({
      homePath: this.homeWorkspacePath,
      files: input.files,
    });
    if (merged.updatedPaths.length > 0) {
      this.assetSyncState = {
        lastSyncedAt: this.now(),
        lastSyncSummary: `Merged ${merged.mergedCaseFiles} case file(s), ${merged.mergedSkillFiles} skill(s)`,
        syncedCaseFiles: this.assetSyncState.syncedCaseFiles + merged.mergedCaseFiles,
        syncedSkillFiles: this.assetSyncState.syncedSkillFiles + merged.mergedSkillFiles,
      };
      this.emit({ type: 'home_workspace.changed', homeWorkspace: this.getHomeWorkspaceStatus() });
      this.emit({ type: 'assets.synced', status: this.getAssetSyncStatus() });
    }
    return merged;
  }

  async syncAssetsWithPeer(targetPeerId: PeerId): Promise<{
    readonly peerId: PeerId;
    readonly mergedCaseFiles: number;
    readonly mergedSkillFiles: number;
    readonly pushedPaths: readonly string[];
  }> {
    if (!this.rooms.isSameAccountPeer(targetPeerId)) {
      throw new TailAgentError(
        'GUEST_FORBIDDEN',
        'Workspace asset sync is strictly limited to same-account peers',
        403,
      );
    }

    const localManifestBefore = buildWorkspaceAssetManifest(this.homeWorkspacePath, this.now);
    const remoteManifest = await this.invokeRemoteStudioRpc<WorkspaceAssetManifest>(
      targetPeerId,
      'assets.manifest',
      {},
    );
    const pathsToPull = selectPathsToPullFromManifest(localManifestBefore, remoteManifest);
    let mergedCaseFiles = 0;
    let mergedSkillFiles = 0;

    if (pathsToPull.length > 0) {
      const pulled = await this.invokeRemoteStudioRpc<WorkspaceAssetPullResult>(
        targetPeerId,
        'assets.pull',
        { paths: pathsToPull },
      );
      const merged = mergePulledWorkspaceAssets({
        homePath: this.homeWorkspacePath,
        files: pulled.files,
      });
      mergedCaseFiles += merged.mergedCaseFiles;
      mergedSkillFiles += merged.mergedSkillFiles;
    }

    const localManifestAfter = buildWorkspaceAssetManifest(this.homeWorkspacePath, this.now);
    const pathsToPush = selectPathsToPullFromManifest(remoteManifest, localManifestAfter);
    const pushedPaths: string[] = [];
    if (pathsToPush.length > 0) {
      const localPayloads = pullWorkspaceAssets({
        homePath: this.homeWorkspacePath,
        paths: pathsToPush,
      });
      if (localPayloads.files.length > 0) {
        await this.invokeRemoteStudioRpc(targetPeerId, 'assets.push', { files: localPayloads.files });
        pushedPaths.push(...localPayloads.files.map((f) => f.relativePath));
      }
    }

    this.assetSyncState = {
      lastSyncedAt: this.now(),
      lastSyncSummary:
        mergedCaseFiles + mergedSkillFiles + pushedPaths.length > 0
          ? `Pulled ${mergedCaseFiles} case / ${mergedSkillFiles} skill · pushed ${pushedPaths.length}`
          : 'Up to date',
      syncedCaseFiles: this.assetSyncState.syncedCaseFiles + mergedCaseFiles,
      syncedSkillFiles: this.assetSyncState.syncedSkillFiles + mergedSkillFiles,
    };
    if (mergedCaseFiles > 0 || mergedSkillFiles > 0) {
      this.emit({ type: 'home_workspace.changed', homeWorkspace: this.getHomeWorkspaceStatus() });
    }
    this.emit({ type: 'assets.synced', status: this.getAssetSyncStatus() });

    return {
      peerId: targetPeerId,
      mergedCaseFiles,
      mergedSkillFiles,
      pushedPaths,
    };
  }

  async syncAssetsNow(actorPeerId?: PeerId): Promise<AssetSyncStatus> {
    this.assertStudioOwnerAllowed(actorPeerId);
    const sameAcctPeers = this.storage
      .listPeers()
      .filter((p) => this.rooms.isSameAccountPeer(p.peerId) && this.transport.isConnected(p.peerId));
    for (const peer of sameAcctPeers) {
      await this.syncAssetsWithPeer(peer.peerId).catch((err) => {
        this.logger.warn('Same-account asset sync failed for peer', {
          peerId: peer.peerId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    if (sameAcctPeers.length === 0) {
      this.assetSyncState = {
        ...this.assetSyncState,
        lastSyncedAt: this.now(),
        lastSyncSummary: 'No connected same-account peers',
      };
      this.emit({ type: 'assets.synced', status: this.getAssetSyncStatus() });
    }
    return this.getAssetSyncStatus();
  }

  listBrainPlanSummaries(): readonly BrainPlanSummary[] {
    return this.brainPlanner.listPlanSummaries();
  }

  listStudioWatches(actorPeerId?: PeerId): StudioWatchRecord[] {
    this.assertStudioOwnerAllowed(actorPeerId);
    return this.studioWatches.listWatches();
  }

  listStudioWatchAlerts(actorPeerId?: PeerId): StudioWatchAlert[] {
    this.assertStudioOwnerAllowed(actorPeerId);
    return this.studioWatches.listAlerts({ activeOnly: true });
  }

  createStudioWatch(input: CreateStudioWatchInput, actorPeerId?: PeerId): StudioWatchRecord {
    this.assertStudioOwnerAllowed(actorPeerId, input.roomId ?? undefined);
    return this.studioWatches.createWatch(input);
  }

  toggleStudioWatch(watchId: string, paused?: boolean, actorPeerId?: PeerId): StudioWatchRecord {
    this.assertStudioOwnerAllowed(actorPeerId);
    return this.studioWatches.toggleWatch(watchId, paused);
  }

  deleteStudioWatch(watchId: string, actorPeerId?: PeerId): { readonly ok: true; readonly watchId: string } {
    this.assertStudioOwnerAllowed(actorPeerId);
    return this.studioWatches.deleteWatch(watchId);
  }

  async runStudioWatchNow(watchId: string, actorPeerId?: PeerId): Promise<{
    readonly watch: StudioWatchRecord;
    readonly alert?: StudioWatchAlert;
    readonly digest?: string;
  }> {
    this.assertStudioOwnerAllowed(actorPeerId);
    return this.studioWatches.runWatchNow(watchId);
  }

  resolveStudioWatchAlert(alertId: string, actorPeerId?: PeerId): boolean {
    this.assertStudioOwnerAllowed(actorPeerId);
    return this.studioWatches.resolveAlert(alertId);
  }

  retrieveCaseLaw(input: {
    readonly repoSlug?: string;
    readonly query: string;
    readonly limit?: number;
    readonly incrementHits?: boolean;
  }): readonly RetrievedCaseLawEntry[] {
    const results = retrieveHomeCaseLaw({
      homePath: this.homeWorkspacePath,
      ...(input.repoSlug !== undefined ? { repoSlug: input.repoSlug } : {}),
      query: input.query,
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.incrementHits !== undefined ? { incrementHits: input.incrementHits } : {}),
      now: this.now,
    });
    if (input.incrementHits && results.length > 0) {
      this.emit({ type: 'home_workspace.changed', homeWorkspace: this.getHomeWorkspaceStatus() });
    }
    return results;
  }

  createBrainPlan(input: CreateBrainPlanInput): Promise<BrainPlanCallResult> {
    return this.brainPlanner.createPlan(input);
  }

  patchBrainPlanSpec(input: PatchPlanSpecInput): BrainPlanCallResult {
    return this.brainPlanner.patchSpec(input);
  }

  reviseBrainPlan(input: ReviseBrainPlanInput): Promise<BrainPlanCallResult> {
    return this.brainPlanner.revisePlan(input);
  }

  getBrainPlan(planId: string): import('./types.ts').BrainPlanArtifact | null {
    return this.brainPlanner.store.get(planId);
  }

  listBrainPlans(): readonly import('./types.ts').BrainPlanArtifact[] {
    return this.brainPlanner.store.list();
  }

  executeBrainPlan(input: ExecuteBrainPlanInput): Promise<import('./types.ts').BrainPlanExecutionResult> {
    return this.brainPlanner.executePlan(input);
  }

  cancelBrainPlan(planId: string): import('./types.ts').BrainPlanArtifact {
    return this.brainPlanner.cancelPlan(planId);
  }

  updateTaskProgressFromHand(input: {
    readonly taskId: TaskId;
    readonly action: 'set_status' | 'update_step' | 'add_step';
    readonly summary?: string;
    readonly stepId?: string;
    readonly title?: string;
    readonly status?: TaskPlanStepStatus;
    readonly evidence?: string;
  }): { readonly ok: true; readonly rev: number; readonly stepsDone: number; readonly stepsTotal: number } {
    const existing = this.storage.assets.getTask(input.taskId);
    if (!existing) {
      throw new TailAgentError('TASK_NOT_FOUND', `Task not found: ${input.taskId}`, 404);
    }
    const nowMs = this.now();
    if (input.action === 'set_status') {
      const cleanSummary = (input.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
      const updated = this.storage.assets.updateTaskExecutionState(input.taskId, {
        ...(cleanSummary ? { statusSummary: cleanSummary } : {}),
        lastActivityAt: nowMs,
        updatedAt: nowMs,
      });
      this.emit({ type: 'task.updated', roomId: updated.roomId, task: updated });
      return {
        ok: true,
        rev: updated.currentRev,
        stepsDone: updated.planSteps.filter((s) => s.status === 'done' || s.status === 'skipped').length,
        stepsTotal: updated.planSteps.length,
      };
    }
    if (input.action === 'add_step') {
      const title = (input.title ?? input.summary ?? '').trim();
      if (!title) throw new TailAgentError('INVALID_STEP', 'Step title required', 400);
      const updated = this.workspaceManager.addTaskPlanStep({
        taskId: input.taskId,
        title,
        ...(input.status ? { status: input.status } : {}),
      });
      return {
        ok: true,
        rev: updated.currentRev,
        stepsDone: updated.planSteps.filter((s) => s.status === 'done' || s.status === 'skipped').length,
        stepsTotal: updated.planSteps.length,
      };
    }
    const stepId = input.stepId?.trim();
    if (!stepId) throw new TailAgentError('INVALID_STEP', 'stepId required for update_step', 400);
    const updated = this.workspaceManager.updateTaskPlanStep({
      taskId: input.taskId,
      stepId,
      ...(input.status ? { status: input.status } : {}),
      ...(input.title ? { title: input.title } : {}),
      ...(input.evidence !== undefined ? { evidence: input.evidence } : {}),
    });
    return {
      ok: true,
      rev: updated.currentRev,
      stepsDone: updated.planSteps.filter((s) => s.status === 'done' || s.status === 'skipped').length,
      stepsTotal: updated.planSteps.length,
    };
  }

  updateNodeSettings(patch: Partial<NodeAgentSettings>): NodeAgentSettings {
    const nextPermission = patch.permissionPreset !== undefined
      ? (isNodePermissionPreset(patch.permissionPreset)
          ? patch.permissionPreset
          : (() => {
              throw new TailAgentError('INVALID_PERMISSION_PRESET', 'Invalid permissionPreset', 400);
            })())
      : this.nodeSettings.permissionPreset;

    const next: NodeAgentSettings = {
      defaultWorkspaceRoot: patch.defaultWorkspaceRoot !== undefined
        ? patch.defaultWorkspaceRoot.trim()
        : this.nodeSettings.defaultWorkspaceRoot,
      permissionPreset: nextPermission,
      mouthProvider: patch.mouthProvider !== undefined
        ? patch.mouthProvider.trim()
        : this.nodeSettings.mouthProvider,
      mouthModel: patch.mouthModel !== undefined
        ? patch.mouthModel.trim()
        : this.nodeSettings.mouthModel,
      brainCli: patch.brainCli !== undefined && patch.brainCli.trim()
        ? patch.brainCli.trim()
        : this.nodeSettings.brainCli,
      brainModel: patch.brainModel !== undefined && patch.brainModel.trim()
        ? patch.brainModel.trim()
        : this.nodeSettings.brainModel,
      handCli: patch.handCli !== undefined && patch.handCli.trim()
        ? patch.handCli.trim()
        : this.nodeSettings.handCli,
      handModel: patch.handModel !== undefined && patch.handModel.trim()
        ? patch.handModel.trim()
        : this.nodeSettings.handModel,
    };

    this.nodeSettings = next;
    this.storage.setNodeSettings(
      next,
      { displayName: this.identity.displayName, agentHandle: this.identity.agentHandle },
      this.now(),
    );
    this.emit({ type: 'settings.updated', settings: this.getNodeSettings() });
    return this.getNodeSettings();
  }

  listPlaybooks(options?: { readonly query?: string; readonly refresh?: boolean }): Promise<PlaybookListResult> {
    return this.playbooks.list(options);
  }

  getPlaybook(name: string, options?: { readonly refresh?: boolean }): Promise<PlaybookDetail> {
    return this.playbooks.get(name, options);
  }

  getPlaybooksSummary(): PlaybookCatalogSummary {
    return this.playbooks.getCachedSummary();
  }

  registerProject(input: { readonly path: string; readonly name?: string }): Promise<{
    readonly project: ProjectRecord;
    readonly workspaces: readonly WorkspaceRecord[];
    readonly matchedWorkspace: WorkspaceRecord;
  }> {
    return this.workspaceManager.registerProject(input);
  }

  refreshProject(projectId: ProjectId): Promise<{
    readonly project: ProjectRecord;
    readonly workspaces: readonly WorkspaceRecord[];
  }> {
    return this.workspaceManager.refreshProject(projectId);
  }

  listProjects(): ProjectRecord[] {
    return this.workspaceManager.listProjects();
  }

  listWorkspaces(options?: { readonly projectId?: ProjectId; readonly includeRemoved?: boolean }): WorkspaceRecord[] {
    return this.workspaceManager.listWorkspaces(options);
  }

  listRoomWorkspaces(roomId: RoomId): RoomWorkspaceBindingView[] {
    return this.workspaceManager.listRoomWorkspaces(roomId);
  }

  bindWorkspaceToRoom(input: {
    readonly roomId: RoomId;
    readonly workspaceId?: WorkspaceId;
    readonly path?: string;
    readonly isDefault?: boolean;
    readonly actorPeerId?: PeerId;
  }): Promise<RoomWorkspaceBindingView[]> {
    return this.workspaceManager.bindWorkspaceToRoom(input);
  }

  unbindWorkspaceFromRoom(input: {
    readonly roomId: RoomId;
    readonly workspaceId: WorkspaceId;
    readonly actorPeerId?: PeerId;
  }): RoomWorkspaceBindingView[] {
    return this.workspaceManager.unbindWorkspaceFromRoom(input);
  }

  listRoomTasks(roomId: RoomId): TaskRecord[] {
    return this.workspaceManager.listRoomTasks(roomId);
  }

  listAllTasks(): TaskRecord[] {
    return this.workspaceManager.listAllTasks();
  }

  getTaskDetail(taskId: TaskId): TaskDetail {
    return this.workspaceManager.getTaskDetail(taskId);
  }

  createTaskDraft(input: {
    readonly roomId: RoomId;
    readonly title: string;
    readonly playbookName: string;
    readonly specMarkdown: string;
    readonly workspaceId?: WorkspaceId | null;
    readonly parentTaskId?: TaskId | null;
    readonly dependsOnTaskId?: TaskId | null;
    readonly baseBranch?: string | null;
    readonly mode?: TaskMode;
    readonly authorKind?: TaskRevisionAuthorKind;
    readonly changeNote?: string | null;
    readonly actorPeerId?: PeerId;
  }): TaskDetail {
    return this.workspaceManager.createTaskDraft(input);
  }

  reviseTask(input: {
    readonly taskId: TaskId;
    readonly expectedRev: number;
    readonly specMarkdown: string;
    readonly title?: string;
    readonly playbookName?: string;
    readonly workspaceId?: WorkspaceId | null;
    readonly dependsOnTaskId?: TaskId | null;
    readonly baseBranch?: string | null;
    readonly mode?: TaskMode;
    readonly authorKind?: TaskRevisionAuthorKind;
    readonly changeNote?: string | null;
    readonly actorPeerId?: PeerId;
  }): { readonly task: TaskRecord; readonly revision: TaskRevisionRecord } {
    return this.workspaceManager.reviseTask(input);
  }

  registerHandRunner(runner: HandRunner, options?: { readonly isDefault?: boolean }): () => void {
    return this.handRunnerRegistry.register(runner, options);
  }

  listHandRunners(): string[] {
    return this.handRunnerRegistry.listKinds();
  }

  dispatchTaskToPeer(input: {
    readonly taskId: TaskId;
    readonly targetPeerId: PeerId;
    readonly sessionPolicy?: 'reuse-preferred' | 'fresh-blind';
    readonly branch?: string;
    readonly baseRef?: string;
    readonly actorPeerId?: PeerId;
  }): Promise<{ readonly task: TaskRecord; readonly remoteTaskId: TaskId | null; readonly dispatchId: string }> {
    return this.crossNodeDispatcher.dispatchTaskToPeer(input);
  }

  cancelRemoteTask(taskId: TaskId, actorPeerId?: PeerId): Promise<TaskRecord> {
    return this.crossNodeDispatcher.cancelRemoteTask(taskId, actorPeerId);
  }

  triggerBlindReview(input: {
    readonly parentTaskId: TaskId;
    readonly targetPeerId?: PeerId;
    readonly specMarkdown?: string;
    readonly playbookName?: string;
    readonly actorPeerId?: PeerId;
  }): Promise<{ readonly reviewTask: TaskRecord; readonly remote: boolean }> {
    return this.crossNodeDispatcher.triggerBlindReview(input);
  }

  linkTaskDependency(input: {
    readonly taskId: TaskId;
    readonly dependsOnTaskId: TaskId | null;
    readonly baseBranch?: string | null;
    readonly actorPeerId?: PeerId;
  }): TaskRecord {
    return this.mergeCoordinator.linkDependency(input);
  }

  runProjectGcAudit(projectId?: ProjectId): Promise<MaintenanceAuditRecord[]> {
    if (projectId) {
      return this.gcAuditor.auditProject(projectId).then((a) => [a]);
    }
    return this.gcAuditor.auditAllProjects();
  }

  listMaintenanceAudits(projectId?: ProjectId): MaintenanceAuditRecord[] {
    return this.gcAuditor.listAudits(projectId);
  }

  confirmGcCleanup(input: {
    readonly auditId: AuditId;
    readonly workspacePaths?: readonly string[];
    readonly actorPeerId?: PeerId;
  }): Promise<{ readonly audit: MaintenanceAuditRecord; readonly removedPaths: readonly string[] }> {
    return this.gcAuditor.confirmCleanup(input);
  }

  dismissGcAudit(auditId: AuditId, actorPeerId?: PeerId): MaintenanceAuditRecord {
    return this.gcAuditor.dismissAudit(auditId, actorPeerId);
  }

  inspectMergeStack(projectId?: ProjectId): Promise<MergeStackInspection> {
    return this.mergeCoordinator.inspectStack(projectId);
  }

  executeTaskMerge(input: {
    readonly taskId: TaskId;
    readonly strategy?: MergeStrategy;
    readonly actorPeerId?: PeerId;
  }): Promise<MergeTaskResult> {
    return this.mergeCoordinator.executeTaskMerge(input);
  }

  executeMergeStack(input: {
    readonly projectId?: ProjectId;
    readonly taskIds?: readonly TaskId[];
    readonly strategy?: MergeStrategy;
    readonly actorPeerId?: PeerId;
  }): Promise<MergeStackExecutionResult> {
    return this.mergeCoordinator.executeMergeStack(input);
  }

  refreshRemoteFleetTelemetry(): void {
    for (const peer of this.listMatchedPeers()) {
      if (peer.connected && this.rooms.isSameAccountPeer(peer.peerId)) {
        this.fleetTelemetry.requestFromPeer(peer.peerId);
      }
    }
    this.fleetTelemetry.scheduleBroadcast(true);
  }

  isBrainAutoDispatchEnabled(): boolean {
    return this.brainAutoDispatch;
  }

  confirmTask(input: {
    readonly taskId: TaskId;
    readonly expectedRev: number;
    readonly actorPeerId?: PeerId;
  }): TaskRecord {
    const updated = this.workspaceManager.confirmTask(input);
    if (this.brainAutoDispatch && !this.stopped) {
      this.brainScheduler.enqueueTask(updated.taskId);
    }
    return updated;
  }

  runTask(taskId: TaskId): Promise<TaskRecord> {
    return this.brainScheduler.runTask(taskId);
  }

  stopTask(taskId: TaskId): Promise<TaskRecord> {
    const existing = this.storage.assets.getTask(taskId);
    if (!existing) {
      throw new TailAgentError('TASK_NOT_FOUND', `Task not found: ${taskId}`, 404);
    }
    this.workspaceManager.assertRoomMutationAllowed(existing.roomId);
    return this.brainScheduler.stopTask(taskId);
  }

  stopRoomTasks(roomId: RoomId): Promise<{ readonly stopped: boolean }> {
    return this.brainScheduler.stopRoomTasks(roomId);
  }

  listHandSessions(workspaceId?: WorkspaceId): HandSessionRecord[] {
    return this.storage.assets.listHandSessions(
      workspaceId ? { peerId: this.identity.peerId, workspaceId } : { peerId: this.identity.peerId },
    );
  }

  reconcileStaleSessions(): StaleRecoverySummary {
    return this.brainScheduler.reconcileStaleSessions();
  }

  cancelTask(input: {
    readonly taskId: TaskId;
    readonly actorPeerId?: PeerId;
  }): TaskRecord {
    const updated = this.workspaceManager.cancelTask(input);
    if (this.brainScheduler.isTaskRunning(updated.taskId)) {
      void this.brainScheduler.stopTask(updated.taskId).catch(() => {});
    }
    return updated;
  }

  acquireTaskWriteLock(taskId: TaskId): TaskRecord {
    return this.workspaceManager.acquireTaskWriteLock(taskId);
  }

  releaseTaskWriteLock(taskId: TaskId): TaskRecord {
    return this.workspaceManager.releaseTaskWriteLock(taskId);
  }

  updateTaskPlanStep(input: {
    readonly taskId: TaskId;
    readonly stepId: string;
    readonly status?: TaskPlanStepStatus;
    readonly title?: string;
    readonly evidence?: string | null;
    readonly durationMs?: number | null;
    readonly statusSummary?: string | null;
    readonly actorPeerId?: PeerId;
  }): TaskRecord {
    return this.workspaceManager.updateTaskPlanStep(input);
  }

  addTaskPlanStep(input: {
    readonly taskId: TaskId;
    readonly title: string;
    readonly status?: TaskPlanStepStatus;
    readonly evidence?: string;
    readonly statusSummary?: string | null;
    readonly addedDynamically?: boolean;
    readonly actorPeerId?: PeerId;
  }): TaskRecord {
    return this.workspaceManager.addTaskPlanStep(input);
  }

  getFleetSnapshot(): FleetSnapshot {
    const selfInfo = this.getSelfInfo();
    const rooms = this.rooms.listRooms();
    const allTasks = this.workspaceManager.listAllTasks();
    const localTasks = allTasks.filter((t) => t.ownerPeerId === selfInfo.peerId);
    const localProjects = this.listProjects();
    const localWorkspaces = this.listWorkspaces();
    const gcAudits = this.listMaintenanceAudits();
    const pbSummary = this.getPlaybooksSummary();

    const selfNode: FleetNodeSummary = {
      peerId: selfInfo.peerId,
      displayName: selfInfo.displayName,
      agentHandle: selfInfo.agentHandle,
      isSelf: true,
      online: true,
      os: process.platform,
      arch: process.arch,
      ...(selfInfo.pluginVersion ? { pluginVersion: selfInfo.pluginVersion } : {}),
      ...(selfInfo.tailscale
        ? {
            tailscale: {
              nodeId: selfInfo.tailscale.nodeId,
              dnsName: selfInfo.tailscale.dnsName,
              hostName: selfInfo.tailscale.hostName,
              userLogin: selfInfo.tailscale.userLogin,
            },
          }
        : {}),
      projects: localProjects,
      workspaces: localWorkspaces,
      handSessions: this.listHandSessions(),
      brainQueueDepth: localTasks.filter((t) => t.status === 'queued' || t.status === 'dispatching').length,
      pendingGcCount: this.gcAuditor.countPendingSafeItems(),
      pendingMergeCount: this.mergeCoordinator.countPendingMergeItems(),
      supportsTaskDispatch: true,
      supportsFleetTelemetry: true,
      roomCount: rooms.length,
      taskCounts: accumulateTaskCounts(localTasks),
      settings: this.getNodeSettings(),
      playbooksAvailable: pbSummary.available,
      playbooksCount: pbSummary.count,
    };

    const peers = this.listMatchedPeers();
    const remoteNodes: FleetNodeSummary[] = peers.map((peer) => {
      const sharedRooms = rooms.filter((r) => r.members.some((m) => m.peerId === peer.peerId));
      const sameAcct = this.rooms.isSameAccountPeer(peer.peerId);
      const telemetry = sameAcct ? this.fleetTelemetry.getRemoteSnapshot(peer.peerId) : undefined;
      return {
        peerId: peer.peerId,
        displayName: peer.displayName,
        agentHandle: peer.agentHandle,
        isSelf: false,
        online: peer.connected,
        trustSource: peer.trustSource,
        sameAccount: sameAcct,
        ...(telemetry?.pluginVersion ? { pluginVersion: telemetry.pluginVersion } : {}),
        ...(telemetry?.os ? { os: telemetry.os } : {}),
        ...(telemetry?.arch ? { arch: telemetry.arch } : {}),
        projects: [],
        workspaces: [],
        ...(telemetry
          ? {
              remoteProjects: telemetry.projects,
              remoteWorkspaces: telemetry.workspaces,
              remoteRunningTasks: telemetry.runningTasks,
              remoteHandSessions: telemetry.handSessions,
              brainQueueDepth: telemetry.brainQueueDepth,
              pendingGcCount: telemetry.pendingGcCount,
              pendingMergeCount: telemetry.pendingMergeCount,
              telemetryUpdatedAt: telemetry.generatedAt,
              playbooksAvailable: telemetry.playbooksAvailable,
              playbooksCount: telemetry.playbooksCount,
              settings: {
                defaultWorkspaceRoot: '',
                permissionPreset: telemetry.modelSummary.permissionPreset,
                mouthProvider: '',
                mouthModel: telemetry.modelSummary.mouthModel,
                brainCli: telemetry.modelSummary.brainCli,
                brainModel: telemetry.modelSummary.brainModel,
                handCli: telemetry.modelSummary.handCli,
                handModel: telemetry.modelSummary.handModel,
              },
            }
          : {}),
        supportsTaskDispatch: sameAcct && peer.connected && this.transport.peerSupportsFeature(peer.peerId, 'task-dispatch'),
        supportsFleetTelemetry: sameAcct && peer.connected && this.transport.peerSupportsFeature(peer.peerId, 'fleet-telemetry'),
        roomCount: telemetry?.roomCount ?? sharedRooms.length,
        taskCounts: telemetry?.taskCounts ?? accumulateTaskCounts(allTasks.filter((t) => t.ownerPeerId === peer.peerId)),
      };
    });

    // Build fast synchronous merge queue view from SQLite tasks for Fleet cards.
    const writeTasks = localTasks.filter(
      (t) => (t.mode === 'write' || t.mode === 'maintenance') && t.status !== 'cancelled' && t.status !== 'archived' && t.workspaceId !== null,
    );
    const { ordered } = topologicalSortTasks(writeTasks);
    const tasksById = new Map(localTasks.map((t) => [t.taskId, t]));
    const wsById = new Map(localWorkspaces.map((w) => [w.workspaceId, w]));
    const projById = new Map(localProjects.map((p) => [p.projectId, p]));
    const mergeQueue: MergeStackEntry[] = [];
    for (const task of ordered) {
      const ws = task.workspaceId ? wsById.get(task.workspaceId) : undefined;
      const proj = ws ? projById.get(ws.projectId) : undefined;
      if (!ws || !proj || ws.kind !== 'worktree') continue;
      const dep = task.dependsOnTaskId ? tasksById.get(task.dependsOnTaskId) : undefined;
      const readiness: MergeStackEntry['readiness'] =
        task.status === 'merged'
          ? 'merged'
          : task.mergeRetryCount >= 3
            ? 'conflict_circuit_broken'
            : task.needsReverify
              ? 'needs_reverify'
              : task.reviewVerdict === 'changes_requested'
                ? 'changes_requested'
                : task.reviewVerdict === 'blocked'
                  ? 'blocked'
                  : task.reviewVerdict !== 'approved' || !task.blindReviewVerified
                    ? 'awaiting_review'
                    : task.writeLockHeld
                      ? 'locked'
                      : ws.isDirty
                        ? 'dirty'
                        : dep && dep.status !== 'merged'
                          ? 'blocked_by_dependency'
                          : 'ready';
      mergeQueue.push({
        taskId: task.taskId,
        roomId: task.roomId,
        title: task.title,
        projectId: proj.projectId,
        projectSlug: deriveProjectSlug(proj),
        workspaceId: task.workspaceId,
        branch: ws.branch,
        baseBranch: task.baseBranch || proj.defaultBranch || 'main',
        dependsOnTaskId: task.dependsOnTaskId,
        parentTaskId: task.parentTaskId,
        status: task.status,
        reviewVerdict: task.reviewVerdict,
        blindReviewVerified: task.blindReviewVerified,
        verifierPeerId: task.verifierPeerId,
        needsReverify: task.needsReverify,
        headSha: task.headSha,
        verdictSha: task.verdictSha,
        recordedPatchId: task.patchId,
        currentPatchId: task.patchId,
        patchIdPreserved: !task.needsReverify,
        readiness,
        reasons: task.mergeConflictFiles.length > 0 ? [`conflict: ${task.mergeConflictFiles.join(', ')}`] : [],
        conflictFiles: task.mergeConflictFiles,
        retryCount: task.mergeRetryCount,
        mergeCommitSha: task.mergeCommitSha,
      });
    }

    return {
      generatedAt: this.now(),
      selfPeerId: selfInfo.peerId,
      nodes: [selfNode, ...remoteNodes],
      gcAudits,
      mergeQueue,
    };
  }

  listDiscoveredPeers(): DiscoveredPeer[] {
    return [
      ...(this.tailnetDiscovery?.getPeers() ?? []),
      ...(this.mdnsDiscovery?.getPeers() ?? []),
    ];
  }

  listMatchedPeers(): MatchedPeer[] {
    return this.storage.listPeers(this.transport.getConnectedPeerIds());
  }

  listPendingMatches(): PendingMatchRequest[] {
    return this.storage.listPendingMatches();
  }

  createPairingCode(ttlMs?: number): PairingCodeRecord {
    const record = this.pairing.createPairingCode(ttlMs);
    this.emit({ type: 'pairing.code', codes: this.pairing.listActiveCodes() });
    return record;
  }

  async matchLan(input: { readonly endpoint: string; readonly code: string }): Promise<MatchedPeer> {
    const trimmedCode = input.code.trim();
    if (!/^\d{6}$/.test(trimmedCode)) {
      throw new TailAgentError('INVALID_PAIRING_CODE_FORMAT', 'Pairing code must be exactly 6 digits', 400);
    }
    const { host, port } = parseEndpoint(input.endpoint);
    const baseUrl = `http://${formatEndpoint(host, port)}`;
    const initiatorNonce = randomBytes(24).toString('base64url');

    const challengeRes = await fetch(`${baseUrl}/tailagent-peer/pair/challenge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        initiatorPeerId: this.identity.peerId,
        initiatorPublicKey: this.identity.publicKey,
        initiatorDisplayName: this.identity.displayName,
        initiatorAgentHandle: this.identity.agentHandle,
        initiatorEndpoints: this.getLocalEndpoints(),
        initiatorNonce,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const challengeBody: unknown = await challengeRes.json();
    if (!challengeRes.ok) {
      throw errorFromResponse(challengeRes.status, challengeBody);
    }
    if (
      !isRecord(challengeBody) ||
      !isChallengeId(challengeBody.challengeId) ||
      typeof challengeBody.serverNonce !== 'string' ||
      !isPeerId(challengeBody.hostPeerId) ||
      typeof challengeBody.hostPublicKey !== 'string' ||
      typeof challengeBody.hostDisplayName !== 'string' ||
      typeof challengeBody.hostAgentHandle !== 'string'
    ) {
      throw new TailAgentError('INVALID_PEER_RESPONSE', 'Malformed challenge response from peer', 502);
    }

    const binding = buildLanBindingMaterial({
      challengeId: challengeBody.challengeId,
      serverNonce: challengeBody.serverNonce,
      initiatorNonce,
      initiatorPeerId: this.identity.peerId,
      initiatorPublicKey: this.identity.publicKey,
      hostPeerId: challengeBody.hostPeerId,
      hostPublicKey: challengeBody.hostPublicKey,
    });
    const codeProof = computeLanCodeProof(trimmedCode, binding);
    const signature = this.identity.sign(binding);

    const completeRes = await fetch(`${baseUrl}/tailagent-peer/pair/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        challengeId: challengeBody.challengeId,
        initiatorPeerId: this.identity.peerId,
        codeProof,
        signature,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const completeBody: unknown = await completeRes.json();
    if (!completeRes.ok) {
      throw errorFromResponse(completeRes.status, completeBody);
    }
    if (
      !isRecord(completeBody) ||
      typeof completeBody.hostProof !== 'string' ||
      typeof completeBody.hostSignature !== 'string' ||
      !isRecord(completeBody.peer)
    ) {
      throw new TailAgentError('INVALID_PEER_RESPONSE', 'Malformed complete response from peer', 502);
    }

    const expectedHostProof = computeLanHostProof(trimmedCode, binding);
    if (completeBody.hostProof !== expectedHostProof) {
      throw new TailAgentError('HOST_PROOF_MISMATCH', 'Host failed to prove knowledge of pairing code', 403);
    }
    if (!verifyEd25519Signature(challengeBody.hostPublicKey, `${binding}:host:${completeBody.hostProof}`, completeBody.hostSignature)) {
      throw new TailAgentError('INVALID_HOST_SIGNATURE', 'Host Ed25519 signature verification failed', 403);
    }

    const endpoint = formatEndpoint(host, port);
    const peerEndpoints = Array.isArray(completeBody.peer.endpoints)
      ? completeBody.peer.endpoints.filter((e): e is string => typeof e === 'string')
      : [];
    const peer = this.pairing.pinMatchedPeer({
      peerId: challengeBody.hostPeerId,
      publicKey: challengeBody.hostPublicKey,
      displayName: challengeBody.hostDisplayName,
      agentHandle: isValidAgentHandle(challengeBody.hostAgentHandle) ? challengeBody.hostAgentHandle : 'agent',
      trustSource: 'lan-code',
      endpoints: [endpoint, ...peerEndpoints],
    });
    this.emit({ type: 'peer.matched', peer });
    this.transport.connectToPeer(peer.peerId);
    return peer;
  }

  async matchTailnet(input: {
    readonly endpoint: string;
    readonly explicitApproval?: boolean;
  }): Promise<
    | { readonly status: 'matched'; readonly peer: MatchedPeer }
    | { readonly status: 'pending_approval'; readonly peerId: PeerId; readonly tombstoned: boolean }
  > {
    const { host, port } = parseEndpoint(input.endpoint);
    const baseUrl = `http://${formatEndpoint(host, port)}`;
    const explicitApproval = input.explicitApproval ?? true;

    const helloRes = await fetch(`${baseUrl}/tailagent-peer/hello`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!helloRes.ok) {
      throw new TailAgentError('PEER_UNREACHABLE', `Failed to fetch peer hello from ${input.endpoint}`, 502);
    }
    const helloRaw: unknown = await helloRes.json();
    const hello = parsePublicNodeInfo(helloRaw);
    const stealthHello = !hello ? parseStealthHelloInfo(helloRaw) : undefined;
    if (!hello && !stealthHello) {
      throw new TailAgentError('INVALID_PEER_RESPONSE', 'Invalid hello payload from peer', 502);
    }

    if (explicitApproval && hello) {
      this.pairing.recordLocalTailnetIntent(hello.peerId);
      if (hello.tailscale?.nodeId) {
        this.pairing.recordLocalTailnetIntent(hello.tailscale.nodeId);
      }
    }

    const timestamp = this.now();
    const nonce = randomBytes(24).toString('base64url');
    const payload = buildTailnetMatchPayload({
      peerId: this.identity.peerId,
      publicKey: this.identity.publicKey,
      timestamp,
      nonce,
      explicitApproval,
    });
    const signature = this.identity.sign(payload);

    const res = await fetch(`${baseUrl}/tailagent-peer/match/tailnet`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        peerId: this.identity.peerId,
        publicKey: this.identity.publicKey,
        displayName: this.identity.displayName,
        agentHandle: this.identity.agentHandle,
        peerPort: this.transport.port || this.config.peerPort || 7420,
        endpoints: this.getLocalEndpoints(),
        timestamp,
        nonce,
        explicitApproval,
        signature,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const body: unknown = await res.json();
    if (!res.ok) {
      throw errorFromResponse(res.status, body);
    }
    if (!isRecord(body) || typeof body.status !== 'string') {
      throw new TailAgentError('INVALID_PEER_RESPONSE', 'Malformed Tailnet match response', 502);
    }

    const remoteHost = parsePublicNodeInfo(body.host) ?? hello;
    if (!remoteHost) {
      throw new TailAgentError('INVALID_PEER_RESPONSE', 'Missing remote Tailnet host metadata', 502);
    }
    if (body.status === 'pending_approval') {
      return {
        status: 'pending_approval',
        peerId: remoteHost.peerId,
        tombstoned: body.tombstoned === true,
      };
    }

    if (body.status !== 'matched' || typeof body.hostSignature !== 'string') {
      throw new TailAgentError('INVALID_PEER_RESPONSE', 'Unexpected Tailnet match status', 502);
    }
    if (!verifyEd25519Signature(remoteHost.publicKey, `${payload}:matched:${remoteHost.peerId}:${remoteHost.publicKey}`, body.hostSignature)) {
      throw new TailAgentError('INVALID_HOST_SIGNATURE', 'Remote Tailnet host signature invalid', 403);
    }

    const trustSource: TrustSource =
      body.trustSource === 'tailnet-same-account' ? 'tailnet-same-account' : 'tailnet-explicit';
    const endpoint = formatEndpoint(host, port);
    const peer = this.pairing.pinMatchedPeer({
      peerId: remoteHost.peerId,
      publicKey: remoteHost.publicKey,
      displayName: remoteHost.displayName,
      agentHandle: remoteHost.agentHandle,
      trustSource,
      endpoints: [endpoint, ...remoteHost.endpoints],
      tailscaleNodeId: remoteHost.tailscale?.nodeId ?? null,
      tailscaleLogin: remoteHost.tailscale?.userLogin ?? null,
      sameAccount: trustSource === 'tailnet-same-account',
    });
    this.emit({ type: 'peer.matched', peer });
    this.transport.connectToPeer(peer.peerId);
    return { status: 'matched', peer };
  }

  async approvePendingMatch(peerId: PeerId): Promise<MatchedPeer> {
    const pending = this.storage.getPendingMatch(peerId);
    if (!pending) {
      throw new TailAgentError('PENDING_NOT_FOUND', `No pending match request for ${peerId}`, 404);
    }
    this.pairing.recordLocalTailnetIntent(pending.peerId);
    if (pending.tailscaleNodeId) {
      this.pairing.recordLocalTailnetIntent(pending.tailscaleNodeId);
    }
    const result = await this.matchTailnet({ endpoint: pending.endpoint, explicitApproval: true });
    if (result.status !== 'matched') {
      throw new TailAgentError('AWAITING_REMOTE_APPROVAL', 'Waiting for the remote peer to explicitly approve the match', 202);
    }
    return result.peer;
  }

  private collectRoomsInvolvingPeer(peerId: PeerId): RoomId[] {
    const affected: RoomId[] = [];
    for (const room of this.storage.listRooms()) {
      if (room.ownerPeerId === peerId || getRoomPeerIds(room).has(peerId)) {
        affected.push(room.roomId);
      }
    }
    return affected;
  }

  dismatchPeer(peerId: PeerId, reason = 'user-dismatch'): void {
    const preAffected = this.collectRoomsInvolvingPeer(peerId);
    this.pairing.dismatchPeer(peerId, reason);
    this.fleetTelemetry.clearPeer(peerId);
    this.transport.severPeer(peerId, reason);
    const removedRooms = this.rooms.removePeerFromHostedRooms(peerId, reason);
    const affectedRoomIds = [...new Set([...preAffected, ...removedRooms])];
    this.emit({ type: 'peer.dismatched', peerId, remote: false, affectedRoomIds });
  }

  private handleRemoteDismatched(peerId: PeerId, reason: string): void {
    const preAffected = this.collectRoomsInvolvingPeer(peerId);
    this.pairing.dismatchPeer(peerId, `remote:${reason}`);
    this.fleetTelemetry.clearPeer(peerId);
    this.transport.severPeer(peerId, reason);
    const removedRooms = this.rooms.removePeerFromHostedRooms(peerId, `remote:${reason}`);
    const affectedRoomIds = [...new Set([...preAffected, ...removedRooms])];
    this.emit({ type: 'peer.dismatched', peerId, remote: true, affectedRoomIds });
  }

  getRoomWakeEpoch(roomId: RoomId): import('./types.ts').RoomWakeEpochRecord {
    return this.storage.getRoomWakeEpoch(roomId, this.now());
  }

  advanceRoomWakeEpoch(
    roomId: RoomId,
    input: { readonly reason: string; readonly summary?: string | null; readonly cursorSeq?: number },
  ): import('./types.ts').RoomWakeEpochRecord {
    const updated = this.storage.advanceRoomWakeEpoch(roomId, { ...input, nowMs: this.now() });
    this.emit({ type: 'room.context_updated', roomId, context: updated });
    return updated;
  }

  updateRoomWakeEpochMetrics(
    roomId: RoomId,
    input: { readonly lastWakeAt?: number | null; readonly surfaceTokens?: number; readonly lastCursorSeq?: number },
  ): import('./types.ts').RoomWakeEpochRecord {
    const updated = this.storage.updateRoomWakeEpochMetrics(roomId, { ...input, nowMs: this.now() });
    this.emit({ type: 'room.context_updated', roomId, context: updated });
    return updated;
  }

  createRoom(input: { readonly name: string; readonly peerIds: readonly PeerId[]; readonly maxHops?: number }): Room {
    return this.rooms.createRoom(input);
  }

  invitePeersToRoom(roomId: RoomId, peerIds: readonly PeerId[]): Room {
    return this.rooms.invitePeersToRoom(roomId, peerIds);
  }

  createRoomInvite(input: {
    readonly roomId: RoomId;
    readonly ttlSeconds?: number;
    readonly maxGuests?: number;
    readonly roomAlias?: string;
    readonly hostAlias?: string;
    readonly historyBackfill?: number;
    readonly guestAgentPolicy?: GuestAgentPolicy;
    readonly requireKnock?: boolean;
  }): RoomInviteRecord {
    const room = this.storage.getRoom(input.roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${input.roomId}`, 404);
    }
    if (room.ownerPeerId !== this.identity.peerId) {
      throw new TailAgentError('NOT_ROOM_OWNER', 'Only the room owner can create LAN room invites', 403);
    }
    if (room.closedAt !== null) {
      throw new TailAgentError('ROOM_CLOSED', 'Cannot create an invite for a closed room', 409);
    }
    if (input.guestAgentPolicy) {
      this.rooms.setRoomGuestAgentPolicy(room.roomId, input.guestAgentPolicy);
    }
    const sharePort = this.transport.port || this.config.peerPort || 7420;
    const invite = this.pairing.createRoomInvite({
      roomId: room.roomId,
      roomName: room.name,
      shareHost: this.getLocalLanShareHost(),
      sharePort,
      ...(input.ttlSeconds !== undefined ? { ttlMs: input.ttlSeconds * 1000 } : {}),
      ...(input.maxGuests !== undefined ? { maxGuests: input.maxGuests } : {}),
      ...(input.roomAlias !== undefined ? { roomAlias: input.roomAlias } : {}),
      ...(input.hostAlias !== undefined ? { hostAlias: input.hostAlias } : {}),
      ...(input.historyBackfill !== undefined ? { historyBackfill: input.historyBackfill } : {}),
      guestAgentPolicy: input.guestAgentPolicy ?? room.guestAgentPolicy,
      ...(input.requireKnock !== undefined ? { requireKnock: input.requireKnock } : {}),
    });
    this.syncMdnsInviteAdvertising();
    this.emitInvitesUpdated();
    return invite;
  }

  revokeRoomInvite(inviteId: InviteId): RoomInviteRecord {
    const existing = this.storage.getRoomInvite(inviteId);
    if (!existing) {
      throw new TailAgentError('INVITE_NOT_FOUND', `Invite not found: ${inviteId}`, 404);
    }
    const room = this.storage.getRoom(existing.roomId);
    if (!room || room.ownerPeerId !== this.identity.peerId) {
      throw new TailAgentError('NOT_ROOM_OWNER', 'Only the room owner can revoke invites', 403);
    }
    const revoked = this.storage.revokeRoomInvite(inviteId, this.now())!;
    this.syncMdnsInviteAdvertising();
    this.emitInvitesUpdated();
    return revoked;
  }

  async refreshLanInvites(): Promise<DiscoveredLanInvite[]> {
    this.mdnsDiscovery?.browseLanInvites();
    return this.listDiscoveredLanInvites();
  }

  async joinLanRoom(input: {
    readonly target: string;
    readonly guestAlias?: string;
    readonly inviteId?: InviteId;
  }): Promise<JoinLanRoomResult> {
    const parsed = parseLanJoinInput(input.target);
    let endpoint: string;
    let code = parsed.code;
    let explicitInviteId: InviteId | undefined = input.inviteId;

    if (parsed.kind === 'direct') {
      endpoint = parsed.endpoint;
      if (parsed.inviteId && !explicitInviteId) explicitInviteId = parsed.inviteId;
    } else {
      let candidates = this.listDiscoveredLanInvites();
      if (explicitInviteId) {
        candidates = candidates.filter((c) => c.inviteId === explicitInviteId);
      }
      if (candidates.length === 0 && this.mdnsDiscovery) {
        this.mdnsDiscovery.browseLanInvites();
        const deadline = Date.now() + 450;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 40));
          candidates = this.listDiscoveredLanInvites();
          if (explicitInviteId) {
            candidates = candidates.filter((c) => c.inviteId === explicitInviteId);
          }
          if (candidates.length > 0) break;
        }
      }
      if (candidates.length === 0) {
        throw new TailAgentError(
          'NO_LAN_INVITE_FOUND',
          'No active LAN room invite found via mDNS. Paste the ta:// share link instead.',
          404,
        );
      }
      if (candidates.length > 1) {
        throw new TailAgentError(
          'AMBIGUOUS_LAN_INVITE',
          'Multiple LAN room invites are open; select one from the list or paste the ta:// link.',
          409,
        );
      }
      const chosen = candidates[0]!;
      endpoint = chosen.endpoints[0] ?? formatEndpoint(chosen.host, chosen.port);
      explicitInviteId = chosen.inviteId;
    }

    const baseUrl = `http://${endpoint}`;
    const guestNonce = randomBytes(24).toString('base64url');
    const guestDisplayName = sanitizePublicAlias(input.guestAlias ?? this.identity.displayName, this.identity.agentHandle);

    const chRes = await fetch(`${baseUrl}/tailagent-peer/invite/challenge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(explicitInviteId ? { inviteId: explicitInviteId } : {}),
        guestPeerId: this.identity.peerId,
        guestPublicKey: this.identity.publicKey,
        guestDisplayName,
        guestAgentHandle: this.identity.agentHandle,
        guestEndpoints: this.getLocalEndpoints(),
        guestNonce,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const chBody: unknown = await chRes.json();
    if (!chRes.ok) {
      throw errorFromResponse(chRes.status, chBody);
    }
    if (
      !isRecord(chBody) ||
      !isChallengeId(chBody.challengeId) ||
      typeof chBody.serverNonce !== 'string' ||
      !isPeerId(chBody.hostPeerId) ||
      typeof chBody.hostPublicKey !== 'string' ||
      !Array.isArray(chBody.candidateInviteIds)
    ) {
      throw new TailAgentError('INVALID_PEER_RESPONSE', 'Malformed invite challenge response', 502);
    }
    const candidateInviteIds = chBody.candidateInviteIds.filter((id): id is InviteId => isInviteId(id));
    if (candidateInviteIds.length === 0) {
      throw new TailAgentError('NO_ACTIVE_INVITE', 'Host returned no invite candidates', 409);
    }

    const bindings = new Map<InviteId, string>();
    const challengeId = chBody.challengeId;
    const serverNonce = chBody.serverNonce;
    const chHostPeerId = chBody.hostPeerId;
    const chHostPublicKey = chBody.hostPublicKey;
    const proofs = candidateInviteIds.map((inviteId) => {
      const binding = buildRoomInviteBindingMaterial({
        challengeId,
        inviteId,
        serverNonce,
        guestNonce,
        guestPeerId: this.identity.peerId,
        guestPublicKey: this.identity.publicKey,
        hostPeerId: chHostPeerId,
        hostPublicKey: chHostPublicKey,
      });
      bindings.set(inviteId, binding);
      return {
        inviteId,
        codeProof: computeRoomInviteCodeProof(code, binding),
        signature: this.identity.sign(binding),
      };
    });

    const completeRes = await fetch(`${baseUrl}/tailagent-peer/invite/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        challengeId: chBody.challengeId,
        guestPeerId: this.identity.peerId,
        proofs,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const completeBody: unknown = await completeRes.json();
    if (!completeRes.ok) {
      throw errorFromResponse(completeRes.status, completeBody);
    }
    if (
      !isRecord(completeBody) ||
      typeof completeBody.status !== 'string' ||
      typeof completeBody.hostProof !== 'string' ||
      typeof completeBody.hostSignature !== 'string'
    ) {
      throw new TailAgentError('INVALID_PEER_RESPONSE', 'Malformed invite complete response', 502);
    }

    const hostPeerId = chBody.hostPeerId;
    const hostPublicKey = chBody.hostPublicKey;
    let matchedBinding = '';
    let matchedInviteId: InviteId | undefined;
    for (const [invId, binding] of bindings) {
      const proof = computeRoomInviteHostProof(code, binding);
      if (proof === completeBody.hostProof) {
        if (!verifyEd25519Signature(hostPublicKey, `${binding}:host:${proof}`, completeBody.hostSignature)) {
          throw new TailAgentError('INVALID_HOST_SIGNATURE', 'Host signature verification failed', 403);
        }
        matchedBinding = binding;
        matchedInviteId = invId;
        break;
      }
    }
    if (!matchedBinding || !matchedInviteId) {
      throw new TailAgentError('HOST_PROOF_MISMATCH', 'Host failed to prove knowledge of invite code', 403);
    }

    if (completeBody.status === 'admitted') {
      if (!isRoomId(completeBody.roomId)) {
        throw new TailAgentError('INVALID_PEER_RESPONSE', 'Missing roomId on admitted invite', 502);
      }
      const roomName = typeof completeBody.roomName === 'string' ? completeBody.roomName : 'Room';
      const hostAlias = typeof completeBody.hostAlias === 'string' ? completeBody.hostAlias : 'Host';
      const hostAgentHandle = typeof completeBody.hostAgentHandle === 'string' && isValidAgentHandle(completeBody.hostAgentHandle)
        ? completeBody.hostAgentHandle
        : 'host';

      this.storage.upsertRoomGrant({
        roomId: completeBody.roomId,
        peerId: hostPeerId,
        role: 'host',
        publicKey: hostPublicKey,
        displayName: hostAlias,
        agentHandle: hostAgentHandle,
        endpoints: [endpoint],
        inviteId: matchedInviteId,
        hostAlias,
        joinedAt: this.now(),
        joinedSeq: 0,
        historyBackfill: 0,
      });
      this.transport.connectToRoomHost(completeBody.roomId, hostPeerId);
      return { status: 'admitted', roomId: completeBody.roomId, roomName, hostAlias };
    }

    if (completeBody.status === 'pending_knock' && isKnockId(completeBody.knockId)) {
      const knockId = completeBody.knockId;
      const roomAlias = typeof completeBody.roomAlias === 'string' ? completeBody.roomAlias : 'Room';
      const hostAlias = typeof completeBody.hostAlias === 'string' ? completeBody.hostAlias : 'Host';
      this.startKnockStatusPoller({
        knockId,
        baseUrl,
        endpoint,
        hostPeerId,
        hostPublicKey,
        inviteId: matchedInviteId,
        binding: matchedBinding,
      });
      return { status: 'pending_knock', knockId, roomAlias, hostAlias };
    }

    throw new TailAgentError('INVALID_PEER_RESPONSE', 'Unexpected invite completion status', 502);
  }

  approveRoomKnock(knockId: KnockId): Room {
    const knock = this.storage.getRoomKnock(knockId);
    if (!knock) {
      throw new TailAgentError('KNOCK_NOT_FOUND', `Knock request not found: ${knockId}`, 404);
    }
    if (knock.status !== 'pending') {
      throw new TailAgentError('KNOCK_ALREADY_RESOLVED', `Knock already ${knock.status}`, 409);
    }
    const nowMs = this.now();
    if (knock.expiresAt <= nowMs) {
      this.storage.updateRoomKnockStatus(knockId, 'expired', nowMs);
      this.notifyKnockWaiters(knockId);
      this.emit({ type: 'room.knock_resolved', knockId, roomId: knock.roomId, status: 'expired' });
      throw new TailAgentError('KNOCK_EXPIRED', 'Knock request has expired', 410);
    }
    const invite = this.storage.getRoomInvite(knock.inviteId);
    if (!invite || invite.revokedAt !== null || invite.expiresAt <= nowMs || invite.usedCount >= invite.maxGuests) {
      this.storage.updateRoomKnockStatus(knockId, 'expired', nowMs);
      this.notifyKnockWaiters(knockId);
      this.emit({ type: 'room.knock_resolved', knockId, roomId: knock.roomId, status: 'expired' });
      throw new TailAgentError('INVITE_UNAVAILABLE', 'Invite is no longer active', 409);
    }
    const room = this.storage.getRoom(knock.roomId);
    if (!room || room.ownerPeerId !== this.identity.peerId || room.closedAt !== null) {
      throw new TailAgentError('ROOM_CLOSED', 'Room is closed or not owned by this node', 409);
    }

    this.storage.incrementRoomInviteUsed(invite.inviteId);
    const updatedRoom = this.rooms.admitRoomGuest({
      roomId: room.roomId,
      invite,
      guestPeerId: knock.guestPeerId,
      guestPublicKey: knock.guestPublicKey,
      guestDisplayName: knock.guestDisplayName,
      guestAgentHandle: knock.guestAgentHandle,
      guestEndpoints: knock.guestEndpoints,
    });
    this.storage.updateRoomKnockStatus(knockId, 'approved', nowMs);
    this.notifyKnockWaiters(knockId);
    this.emit({ type: 'room.knock_resolved', knockId, roomId: room.roomId, status: 'approved' });
    this.syncMdnsInviteAdvertising();
    this.emitInvitesUpdated();
    return updatedRoom;
  }

  rejectRoomKnock(knockId: KnockId): RoomKnockRecord {
    const knock = this.storage.getRoomKnock(knockId);
    if (!knock) {
      throw new TailAgentError('KNOCK_NOT_FOUND', `Knock request not found: ${knockId}`, 404);
    }
    const room = this.storage.getRoom(knock.roomId);
    if (!room || room.ownerPeerId !== this.identity.peerId) {
      throw new TailAgentError('NOT_ROOM_OWNER', 'Only the room owner can reject knocks', 403);
    }
    const updated = this.storage.updateRoomKnockStatus(knockId, 'rejected', this.now())!;
    this.notifyKnockWaiters(knockId);
    this.emit({ type: 'room.knock_resolved', knockId, roomId: knock.roomId, status: 'rejected' });
    const { bindingMaterial: _bm, hostProof: _hp, ...pub } = updated;
    return pub;
  }

  setRoomGuestAgentPolicy(roomId: RoomId, policy: GuestAgentPolicy): Room {
    return this.rooms.setRoomGuestAgentPolicy(roomId, policy);
  }

  approveAgentWake(approvalId: ApprovalId): AgentWakeApprovalRecord {
    return this.rooms.approveAgentWake(approvalId);
  }

  denyAgentWake(approvalId: ApprovalId): AgentWakeApprovalRecord {
    return this.rooms.denyAgentWake(approvalId);
  }

  kickRoomGuest(roomId: RoomId, peerId: PeerId, reason = 'kicked'): Room {
    return this.rooms.kickRoomGuest(roomId, peerId, reason);
  }

  promoteGuestToPeer(roomId: RoomId, peerId: PeerId): { readonly peer: MatchedPeer; readonly room: Room } {
    const room = this.storage.getRoom(roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${roomId}`, 404);
    }
    if (room.ownerPeerId !== this.identity.peerId) {
      throw new TailAgentError('NOT_ROOM_OWNER', 'Only the room owner can promote guests', 403);
    }
    const grant = this.storage.getActiveRoomGrant(roomId, peerId, 'guest');
    if (!grant) {
      throw new TailAgentError('GUEST_NOT_FOUND', `Active guest ${peerId} not found in room ${roomId}`, 404);
    }
    const peer = this.pairing.pinMatchedPeer({
      peerId: grant.peerId,
      publicKey: grant.publicKey,
      displayName: grant.displayName,
      agentHandle: isValidAgentHandle(grant.agentHandle) ? grant.agentHandle : 'agent',
      trustSource: 'lan-code',
      endpoints: grant.endpoints,
    });
    const hostPeer: WsPromotedHostPeer = {
      peerId: this.identity.peerId,
      publicKey: this.identity.publicKey,
      displayName: this.identity.displayName,
      agentHandle: this.identity.agentHandle,
      endpoints: this.getLocalEndpoints(),
    };
    const updatedRoom = this.rooms.promoteGuestMembers(roomId, peerId, hostPeer);
    this.emit({ type: 'peer.matched', peer });
    this.transport.connectToPeer(peer.peerId);
    return { peer, room: updatedRoom };
  }

  closeRoom(roomId: RoomId, reason = 'owner-closed'): Room {
    const rejectedKnockIds = this.storage.rejectAllPendingKnocksForRoom(roomId, this.now());
    for (const knockId of rejectedKnockIds) {
      this.notifyKnockWaiters(knockId);
      this.emit({ type: 'room.knock_resolved', knockId, roomId, status: 'rejected' });
    }
    const closed = this.rooms.closeRoom(roomId, reason);
    this.syncMdnsInviteAdvertising();
    this.emitInvitesUpdated();
    return closed;
  }

  canManageRoom(room: Room, actorPeerId: PeerId = this.identity.peerId): boolean {
    return this.rooms.canManageRoom(room, actorPeerId);
  }

  deleteRoom(
    roomId: RoomId,
    reason = 'owner-deleted',
  ): { readonly ok: true; readonly roomId: RoomId; readonly tombstone: RoomTombstone } {
    return this.rooms.deleteRoom(roomId, reason);
  }

  leaveRoom(
    roomId: RoomId,
    reason = 'member-left',
  ): { readonly ok: true; readonly roomId: RoomId; readonly tombstone: RoomTombstone } {
    return this.rooms.leaveRoom(roomId, reason);
  }

  getRoomTombstone(roomId: RoomId): RoomTombstone | undefined {
    return this.storage.getRoomTombstone(roomId);
  }

  isRoomTombstoned(roomId: RoomId): boolean {
    return this.storage.isRoomTombstoned(roomId);
  }

  private emitInvitesUpdated(): void {
    const invites = this.listActiveRoomInvites();
    this.emit({ type: 'invite.updated', invites, lanStealth: invites.length === 0 });
  }

  private syncMdnsInviteAdvertising(): void {
    if (this.inviteExpiryTimer) {
      clearTimeout(this.inviteExpiryTimer);
      this.inviteExpiryTimer = null;
    }
    if (this.boardTtlSweepTimer) {
      clearInterval(this.boardTtlSweepTimer);
      this.boardTtlSweepTimer = null;
    }
    if (this.stopped) return;
    const nowMs = this.now();
    const active = this.storage.listRoomInvites({ activeOnly: true, nowMs });
    const sharePort = this.transport.port || this.config.peerPort || 7420;
    this.mdnsDiscovery?.setActiveInvites(
      active.map((inv) => ({
        inviteId: inv.inviteId,
        roomAlias: inv.roomAlias,
        hostAlias: inv.hostAlias,
        expiresAt: inv.expiresAt,
        peerPort: sharePort,
        ...(this.config.advertisedHosts ? { hosts: this.config.advertisedHosts } : {}),
      })),
    );
    if (active.length > 0) {
      const earliestExpiry = Math.min(...active.map((inv) => inv.expiresAt));
      const delayMs = Math.max(50, earliestExpiry - nowMs + 25);
      this.inviteExpiryTimer = setTimeout(() => {
        this.inviteExpiryTimer = null;
        this.syncMdnsInviteAdvertising();
        this.emitInvitesUpdated();
      }, delayMs);
      this.inviteExpiryTimer.unref();
    }
  }

  private notifyKnockWaiters(knockId: KnockId): void {
    const waiters = this.knockWaiters.get(knockId);
    if (!waiters) return;
    this.knockWaiters.delete(knockId);
    for (const resolve of [...waiters]) {
      resolve();
    }
  }

  private startKnockStatusPoller(input: {
    readonly knockId: KnockId;
    readonly baseUrl: string;
    readonly endpoint: string;
    readonly hostPeerId: PeerId;
    readonly hostPublicKey: string;
    readonly inviteId: InviteId;
    readonly binding: string;
  }): void {
    const existing = this.activeKnockPollers.get(input.knockId);
    existing?.abort();
    const ac = new AbortController();
    this.activeKnockPollers.set(input.knockId, ac);

    void (async () => {
      try {
        while (!this.stopped && !ac.signal.aborted) {
          const timestamp = this.now();
          const payload = buildKnockStatusPayload({
            knockId: input.knockId,
            guestPeerId: this.identity.peerId,
            timestamp,
          });
          const res = await fetch(`${input.baseUrl}/tailagent-peer/invite/knock-status`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              knockId: input.knockId,
              guestPeerId: this.identity.peerId,
              timestamp,
              signature: this.identity.sign(payload),
              waitMs: 15_000,
            }),
            signal: AbortSignal.any([ac.signal, AbortSignal.timeout(22_000)]),
          });
          const body: unknown = await res.json();
          if (!res.ok || !isRecord(body) || typeof body.status !== 'string') {
            this.emit({
              type: 'room.knock_result',
              knockId: input.knockId,
              status: 'rejected',
              error: isRecord(body) && typeof body.message === 'string' ? body.message : `HTTP ${res.status}`,
            });
            return;
          }
          if (body.status === 'pending') {
            continue;
          }
          if (body.status === 'approved' && isRoomId(body.roomId) && typeof body.approvalSignature === 'string') {
            const sigOk = verifyEd25519Signature(
              input.hostPublicKey,
              `${input.binding}:approved:${body.roomId}`,
              body.approvalSignature,
            );
            if (!sigOk) {
              this.emit({
                type: 'room.knock_result',
                knockId: input.knockId,
                status: 'rejected',
                error: 'Host approval signature verification failed',
              });
              return;
            }
            const hostAlias = typeof body.hostAlias === 'string' ? body.hostAlias : 'Host';
            const hostAgentHandle = typeof body.hostAgentHandle === 'string' && isValidAgentHandle(body.hostAgentHandle)
              ? body.hostAgentHandle
              : 'host';
            this.storage.upsertRoomGrant({
              roomId: body.roomId,
              peerId: input.hostPeerId,
              role: 'host',
              publicKey: input.hostPublicKey,
              displayName: hostAlias,
              agentHandle: hostAgentHandle,
              endpoints: [input.endpoint],
              inviteId: input.inviteId,
              hostAlias,
              joinedAt: this.now(),
              joinedSeq: 0,
              historyBackfill: 0,
            });
            this.transport.connectToRoomHost(body.roomId, input.hostPeerId);
            this.emit({ type: 'room.knock_result', knockId: input.knockId, status: 'approved', roomId: body.roomId });
            return;
          }
          const finalStatus: RoomKnockStatus = body.status === 'expired' ? 'expired' : 'rejected';
          this.emit({ type: 'room.knock_result', knockId: input.knockId, status: finalStatus });
          return;
        }
      } catch (err) {
        if (!ac.signal.aborted && !this.stopped) {
          this.emit({
            type: 'room.knock_result',
            knockId: input.knockId,
            status: 'rejected',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        if (this.activeKnockPollers.get(input.knockId) === ac) {
          this.activeKnockPollers.delete(input.knockId);
        }
      }
    })();
  }

  listRooms(): Room[] {
    return this.rooms.listRooms();
  }

  getRoomMessages(roomId: RoomId, options?: { afterSeq?: number; limit?: number }): RoomMessage[] {
    return this.rooms.getRoomMessages(roomId, options);
  }

  sendHumanMessage(
    roomId: RoomId,
    content: string,
    options?: { readonly attachments?: readonly RoomAttachment[] },
  ): Promise<RoomMessage> {
    return this.rooms.sendHumanMessage(roomId, content, options);
  }

  postAgentReply(input: {
    readonly roomId: RoomId;
    readonly content: string;
    readonly chainId: ChainId;
    readonly hop: number;
    readonly trace?: AgentExecutionTrace;
    readonly attachments?: readonly RoomAttachment[];
  }): Promise<RoomMessage> {
    return this.rooms.sendAgentMessage(input);
  }

  postRoomNotice(input: {
    readonly roomId: RoomId;
    readonly content: string;
    readonly chainId?: ChainId;
    readonly hop?: number;
  }): Promise<RoomMessage> {
    return this.rooms.sendSystemNotice(input);
  }

  publishAgentStatus(input: {
    readonly roomId: RoomId;
    readonly status: AgentWorkingStatus;
    readonly startedAt?: number;
    readonly phase?: string;
    readonly trace?: AgentExecutionTrace;
  }): void {
    this.rooms.publishLocalAgentStatus(input);
  }

  async stopAgentTurn(input: {
    readonly roomId: RoomId;
    readonly agentMemberId?: MemberId;
  }): Promise<{ readonly stopped: boolean }> {
    const roomRes = await this.rooms.stopAgentTurn(input);
    const room = this.storage.getRoom(input.roomId);
    const localAgent = room?.members.find((m) => m.kind === 'agent' && m.peerId === this.identity.peerId);
    const targetsLocal = input.agentMemberId === undefined || localAgent?.memberId === input.agentMemberId;
    if (!targetsLocal) {
      return roomRes;
    }
    const brainRes = await this.brainScheduler.stopRoomTasks(input.roomId);
    return { stopped: roomRes.stopped || brainRes.stopped };
  }

  decideAgentToolApproval(input: {
    readonly roomId: RoomId;
    readonly agentMemberId?: MemberId;
    readonly approvalId: ApprovalId;
    readonly decision: AgentToolApprovalDecision;
  }): Promise<{ readonly resolved: boolean; readonly decision: AgentToolApprovalDecision }> {
    return this.rooms.decideAgentToolApproval(input);
  }

  async refreshDiscovery(): Promise<DiscoveredPeer[]> {
    await this.tailnetDiscovery?.refresh();
    return this.listDiscoveredPeers();
  }

  private emit(event: TailAgentEvent): void {
    for (const listener of this.subscribers) {
      try {
        listener(event);
      } catch (err) {
        this.logger.warn('TailAgent event subscriber threw', {
          type: event.type,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

function errorFromResponse(status: number, body: unknown): TailAgentError {
  if (isRecord(body)) {
    const code = typeof body.error === 'string' ? body.error : `HTTP_${status}`;
    const message = typeof body.message === 'string' ? body.message : `Peer returned HTTP ${status}`;
    return new TailAgentError(code, message, status);
  }
  return new TailAgentError(`HTTP_${status}`, `Peer returned HTTP ${status}`, status);
}
