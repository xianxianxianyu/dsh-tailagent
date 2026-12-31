import { Context, Service } from '@deepseek-ai/cordis';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import Schema from '@deepseek-ai/schemastery';
import {
  DEFAULT_GC_INTERVAL_MS,
  DshHandRunner,
  isNodePermissionPreset,
  TailAgentNode,
  type Logger,
  type NodePermissionPreset,
} from '@tailagent/core';
import { mountTailAgentApiRoutes, type RoomContextController } from './api-routes.ts';
import { createCordisDshHandExecutor } from './dsh-hand-adapter.ts';
import {
  DEFAULT_DSH_SIDEBAR_WORKSPACE_TITLE,
  DshSidebarWorkspaceSync,
  type DshWorkspaceLike,
  type DshWorkspaceRegistryLike,
} from './dsh-sidebar-sync.ts';
import { classifySessionResumeError } from './session-errors.ts';
import {
  isTailAgentWakeSessionId,
  registerMouthTools,
  registerTailAgentTools,
  WAKE_SESSION_PREFIX,
} from './tools.ts';
import {
  buildMouthEpochSystemPrompt,
  DEFAULT_AGENT_PRESET,
  DEFAULT_WAKE_EPOCH_IDLE_ROTATE_MS,
  DEFAULT_WAKE_EPOCH_TOKEN_BUDGET,
  DEFAULT_WAKE_HANDLE_IDLE_DISPOSE_MS,
  DEFAULT_WAKE_IDLE_TIMEOUT_MS,
  DEFAULT_WAKE_TIMEOUT_MS,
  DshAgentWakeBridge,
  evaluateExtraDirsFileAutoApproval,
  formatWakePrompt,
  resolveMouthWorkspaceLayout,
  type ForkRoomToLocalResult,
} from './wake.ts';
import { mountTailAgentWebUi } from './web-ui.ts';

export {
  buildMouthEpochSystemPrompt,
  classifySessionResumeError,
  createCordisDshHandExecutor,
  DEFAULT_DSH_SIDEBAR_WORKSPACE_TITLE,
  DEFAULT_WAKE_EPOCH_IDLE_ROTATE_MS,
  DEFAULT_WAKE_EPOCH_TOKEN_BUDGET,
  DEFAULT_WAKE_HANDLE_IDLE_DISPOSE_MS,
  DEFAULT_WAKE_IDLE_TIMEOUT_MS,
  DEFAULT_WAKE_TIMEOUT_MS,
  DshAgentWakeBridge,
  DshSidebarWorkspaceSync,
  evaluateExtraDirsFileAutoApproval,
  formatWakePrompt,
  isTailAgentWakeSessionId,
  mountTailAgentApiRoutes,
  registerMouthTools,
  registerTailAgentTools,
  resolveMouthWorkspaceLayout,
  WAKE_SESSION_PREFIX,
  type DshWorkspaceLike,
  type DshWorkspaceRegistryLike,
  type ForkRoomToLocalResult,
};

declare const __TAILAGENT_PLUGIN_VERSION__: string | undefined;

declare module '@deepseek-ai/cordis' {
  interface Context {
    tailagent: TailAgentService;
  }
}

export const name = 'tailagent';

export interface Config {
  dataDir?: string;
  homeWorkspacePath?: string;
  displayName?: string;
  agentHandle?: string;
  peerHost: string;
  peerPort: number;
  enableMdns: boolean;
  enableTailnet: boolean;
  tailnetAutoMatchSameAccount: boolean;
  defaultMaxHops: number;
  pairingCodeTtlMs: number;
  uiPath: string;
  agentPreset: string;
  mouthProvider?: string;
  mouthModel?: string;
  mouthPreset?: string;
  defaultWorkspaceRoot?: string;
  permissionPreset: NodePermissionPreset;
  brainModel: string;
  handModel: string;
  agyBin?: string;
  brainAutoDispatch: boolean;
  gcIntervalMs: number;
  maxAttachmentBytes?: number;
  wakeIdleTimeoutMs: number;
  wakeTimeoutMs: number;
  wakeHandleIdleDisposeMs: number;
  wakeEpochIdleRotateMs: number;
  wakeEpochTokenBudget: number;
  tailscaleBin?: string;
}

export const Config: Schema<Config> = Schema.object({
  dataDir: Schema.string().description('Data directory for Ed25519 identity and SQLite room storage (defaults to $DSH_HOME/tailagent).'),
  homeWorkspacePath: Schema.string().description('Optional custom loadable TailAgent Home Workspace directory (defaults to <dataDir>/workspace).'),
  displayName: Schema.string().description('Human-readable display name advertised to peers.'),
  agentHandle: Schema.string().description('Agent @mention handle (lowercase letters, numbers, -, _).'),
  peerHost: Schema.string().default('0.0.0.0').description('Bind address for the dedicated authenticated peer port.'),
  peerPort: Schema.number().default(7420).description('TCP port for peer pairing and WebSocket messaging (0 = OS-assigned).'),
  enableMdns: Schema.boolean().default(true).description('Enable pure-JS mDNS discovery (_tailagent._tcp.local).'),
  enableTailnet: Schema.boolean().default(true).description('Enable Tailnet peer discovery and WhoIs verification.'),
  tailnetAutoMatchSameAccount: Schema.boolean().default(true).description('Automatically match non-tombstoned same-account Tailnet peers.'),
  defaultMaxHops: Schema.number().default(6).description('Default A2A hop circuit-breaker limit for new rooms.'),
  pairingCodeTtlMs: Schema.number().default(60_000).description('TTL for single-use 6-digit LAN pairing codes.'),
  uiPath: Schema.string().default('/tailagent').description('Path mounted on the dsh local web server.'),
  agentPreset: Schema.string().default(DEFAULT_AGENT_PRESET).description('Coding agent preset mounted for room wake sessions.'),
  mouthProvider: Schema.string().description('Optional fast LLM provider override for Mouth room wake sessions (does not modify global agentDefaultModel).'),
  mouthModel: Schema.string().description('Optional fast LLM model ID override for Mouth room wake sessions (e.g. deepseek-flash or deepseek-chat).'),
  mouthPreset: Schema.string().description('Optional lightweight agent preset override for Mouth room wake sessions.'),
  defaultWorkspaceRoot: Schema.string().description('Optional default local directory for registering Git projects.'),
  permissionPreset: Schema.union(['read-only', 'workspace-write', 'danger-full-access']).default('workspace-write').description('Node-level default execution permission preset.'),
  brainModel: Schema.string().default('gemini-4-neon-high').description('Default Brain CLI model preference.'),
  handModel: Schema.string().default('gemini-4-neon-high').description('Default Hand CLI model preference.'),
  agyBin: Schema.string().description('Optional explicit path to the agy CLI binary used for Brain preflight and Hand execution.'),
  brainAutoDispatch: Schema.boolean().default(true).description('Automatically dispatch confirmed tasks through the Brain scheduler and HandRunner.'),
  gcIntervalMs: Schema.number().default(DEFAULT_GC_INTERVAL_MS).description('Interval in ms for scheduled read-only Project GC safety audits (0 disables timer).'),
  maxAttachmentBytes: Schema.number().description('Maximum size in bytes for room file attachments (defaults to 50 MiB).'),
  wakeIdleTimeoutMs: Schema.number().default(DEFAULT_WAKE_IDLE_TIMEOUT_MS).description('Inactivity watchdog timeout between agent steps/tools/chunks (ms).'),
  wakeTimeoutMs: Schema.number().default(DEFAULT_WAKE_TIMEOUT_MS).description('Hard maximum wall-clock ceiling for an in-process agent turn (ms).'),
  wakeHandleIdleDisposeMs: Schema.number().default(DEFAULT_WAKE_HANDLE_IDLE_DISPOSE_MS).description('Dispose cached idle room wake handles after this delay (ms; 0 disables).'),
  wakeEpochIdleRotateMs: Schema.number().default(DEFAULT_WAKE_EPOCH_IDLE_ROTATE_MS).description('Rotate room wake session epoch after this idle gap (ms; 0 disables).'),
  wakeEpochTokenBudget: Schema.number().default(DEFAULT_WAKE_EPOCH_TOKEN_BUDGET).description('Rotate room wake session epoch when surface tokens exceed this budget (0 disables).'),
  tailscaleBin: Schema.string().description('Optional explicit path to the tailscale CLI binary.'),
});

function createCordisLogger(ctx: Context): Logger {
  const logger = ctx.logger('tailagent');
  return {
    debug: (msg, meta) => logger.debug(meta ? `${msg} ${JSON.stringify(meta)}` : msg),
    info: (msg, meta) => logger.info(meta ? `${msg} ${JSON.stringify(meta)}` : msg),
    warn: (msg, meta) => logger.warn(meta ? `${msg} ${JSON.stringify(meta)}` : msg),
    error: (msg, meta) => logger.error(meta ? `${msg} ${JSON.stringify(meta)}` : msg),
  };
}

export class TailAgentService extends Service {
  static Config = Config;

  readonly node: TailAgentNode;
  private readonly pluginConfig: Config;

  constructor(ctx: Context, config: Config) {
    super(ctx, 'tailagent');
    this.pluginConfig = config;
    const dataDir = config.dataDir?.trim() || dshHomePath('tailagent');

    this.node = new TailAgentNode({
      dataDir,
      autoCreatePrimaryRoom: true,
      ...(config.homeWorkspacePath?.trim() ? { homeWorkspacePath: config.homeWorkspacePath.trim() } : {}),
      pluginVersion: typeof __TAILAGENT_PLUGIN_VERSION__ === 'string' ? __TAILAGENT_PLUGIN_VERSION__ : '0.8.4',
      ...(config.displayName?.trim() ? { displayName: config.displayName.trim() } : {}),
      ...(config.agentHandle?.trim() ? { agentHandle: config.agentHandle.trim() } : {}),
      peerHost: config.peerHost,
      peerPort: config.peerPort,
      enableMdns: config.enableMdns,
      enableTailnet: config.enableTailnet,
      tailnetAutoMatchSameAccount: config.tailnetAutoMatchSameAccount,
      defaultMaxHops: config.defaultMaxHops,
      pairingCodeTtlMs: config.pairingCodeTtlMs,
      ...(config.tailscaleBin?.trim() ? { tailscaleBin: config.tailscaleBin.trim() } : {}),
      ...(config.agyBin?.trim() ? { agyBin: config.agyBin.trim() } : {}),
      brainAutoDispatch: config.brainAutoDispatch !== false,
      gcIntervalMs: config.gcIntervalMs,
      ...(config.maxAttachmentBytes !== undefined ? { maxAttachmentBytes: config.maxAttachmentBytes } : {}),
      defaultNodeSettings: {
        ...(config.defaultWorkspaceRoot?.trim() ? { defaultWorkspaceRoot: config.defaultWorkspaceRoot.trim() } : {}),
        ...(isNodePermissionPreset(config.permissionPreset) ? { permissionPreset: config.permissionPreset } : {}),
        ...(config.mouthProvider?.trim() ? { mouthProvider: config.mouthProvider.trim() } : {}),
        ...(config.mouthModel?.trim() ? { mouthModel: config.mouthModel.trim() } : {}),
        ...(config.brainModel?.trim() ? { brainModel: config.brainModel.trim() } : {}),
        ...(config.handModel?.trim() ? { handModel: config.handModel.trim() } : {}),
      },
      logger: createCordisLogger(ctx),
    });
  }

  protected async [Service.init](): Promise<void> {
    await this.node.start();

    this.ctx.effect(() => async () => {
      await this.node.stop();
    }, 'tailagent: core node lifecycle');

    this.ctx.inject(['tools'], (toolsCtx) => {
      toolsCtx.effect(() => registerTailAgentTools(toolsCtx, this.node), 'tailagent: agent tools');
    });

    let activeWorkspaceRegistry: DshWorkspaceRegistryLike | undefined;
    const sidebarSync = new DshSidebarWorkspaceSync(
      this.node,
      () => activeWorkspaceRegistry,
      createCordisLogger(this.ctx),
    );

    this.ctx.inject(['workspaceRegistry'], (wsCtx) => {
      const reg = (wsCtx as unknown as { get(name: string): unknown }).get('workspaceRegistry') as
        | DshWorkspaceRegistryLike
        | undefined;
      activeWorkspaceRegistry = reg;
      void sidebarSync.syncOnStartup().catch((err) => {
        wsCtx.logger('tailagent').warn('Failed to sync TailAgent Home Workspace to DSH sidebar', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
      wsCtx.effect(() => () => {
        if (activeWorkspaceRegistry === reg) {
          activeWorkspaceRegistry = undefined;
        }
      }, 'tailagent: dsh sidebar workspace sync');
    });

    let activeWakeBridge: DshAgentWakeBridge | null = null;
    const roomContextController: RoomContextController = {
      resetRoomContext: async (roomId) => {
        if (activeWakeBridge) {
          return activeWakeBridge.resetRoomContext(roomId);
        }
        const room = this.node.listRooms().find((r) => r.roomId === roomId);
        if (!room) {
          throw new Error(`Room not found: ${roomId}`);
        }
        return this.node.advanceRoomWakeEpoch(roomId, {
          reason: 'manual_reset',
          summary: null,
          cursorSeq: Math.max(0, room.nextSeq - 1),
        });
      },
      forkRoomToLocal: async (roomId) => {
        if (!activeWakeBridge) {
          const { TailAgentError } = await import('@tailagent/core');
          throw new TailAgentError('DSH_AGENTS_UNAVAILABLE', 'DSH agent service is unavailable on this node', 503);
        }
        return activeWakeBridge.forkRoomToLocal(roomId);
      },
      setHomeWorkspace: async (input) => {
        const updated = input.resetDefault === true
          ? this.node.resetHomeWorkspace()
          : this.node.setHomeWorkspace(input.path ?? '');
        try {
          return await sidebarSync.onHomeWorkspaceChanged(updated.path);
        } catch (err) {
          this.ctx.logger('tailagent').warn('Failed to sync switched TailAgent Home Workspace to DSH sidebar', {
            path: updated.path,
            error: err instanceof Error ? err.message : String(err),
          });
          return this.node.getHomeWorkspaceStatus();
        }
      },
      updateHomeWorkspacePolicy: async (input) => {
        if (input.autoApproveBoundWorkspaceFiles !== undefined) {
          this.node.setAutoApproveBoundWorkspaceFiles(input.autoApproveBoundWorkspaceFiles);
        }
        if (input.syncHomeWorkspaceToDshSidebar !== undefined) {
          try {
            return await sidebarSync.onSyncPolicyChanged(input.syncHomeWorkspaceToDshSidebar);
          } catch (err) {
            this.ctx.logger('tailagent').warn('Failed to update DSH sidebar workspace sync policy', {
              enabled: input.syncHomeWorkspaceToDshSidebar,
              error: err instanceof Error ? err.message : String(err),
            });
            return this.node.getHomeWorkspaceStatus();
          }
        }
        return this.node.getHomeWorkspaceStatus();
      },
    };

    this.ctx.inject(['connection'], (connCtx) => {
      connCtx.effect(
        () => mountTailAgentApiRoutes(connCtx, this.node, roomContextController),
        'tailagent: connection API routes',
      );
    });

    this.ctx.inject(['webServer'], (webCtx) => {
      webCtx.effect(() => mountTailAgentWebUi(webCtx, this.node, this.pluginConfig.uiPath), 'tailagent: web UI');
    });

    this.node.setAgentControlHandler({
      stopRoomTurn: (roomId) => this.node.stopRoomTasks(roomId),
      decideToolApproval: async (_input) => ({ resolved: false, decision: _input.decision }),
    });

    this.ctx.inject(['agents', 'sessions'], (agentCtx) => {
      const bridge = new DshAgentWakeBridge(agentCtx, this.node, {
        agentPreset: this.pluginConfig.agentPreset,
        ...(this.pluginConfig.mouthProvider?.trim() ? { mouthProvider: this.pluginConfig.mouthProvider.trim() } : {}),
        ...(this.pluginConfig.mouthModel?.trim() ? { mouthModel: this.pluginConfig.mouthModel.trim() } : {}),
        ...(this.pluginConfig.mouthPreset?.trim() ? { mouthPreset: this.pluginConfig.mouthPreset.trim() } : {}),
        wakeIdleTimeoutMs: this.pluginConfig.wakeIdleTimeoutMs,
        wakeTimeoutMs: this.pluginConfig.wakeTimeoutMs,
        wakeHandleIdleDisposeMs: this.pluginConfig.wakeHandleIdleDisposeMs,
        wakeEpochIdleRotateMs: this.pluginConfig.wakeEpochIdleRotateMs,
        wakeEpochTokenBudget: this.pluginConfig.wakeEpochTokenBudget,
      });
      activeWakeBridge = bridge;
      this.node.setAgentWakeHandler((req) => bridge.handleWake(req));
      const dshHandRunner = new DshHandRunner({ executor: createCordisDshHandExecutor(agentCtx) });
      const unregisterDshHand = this.node.registerHandRunner(dshHandRunner);
      this.node.setAgentControlHandler({
        stopRoomTurn: async (roomId) => {
          const [mouthRes, brainRes] = await Promise.all([
            bridge.stopRoomTurn(roomId),
            this.node.stopRoomTasks(roomId),
          ]);
          return { stopped: mouthRes.stopped || brainRes.stopped };
        },
        decideToolApproval: (input) => bridge.decideToolApproval(input),
      });
      agentCtx.effect(() => async () => {
        if (activeWakeBridge === bridge) {
          activeWakeBridge = null;
        }
        unregisterDshHand();
        this.node.setAgentWakeHandler(null);
        this.node.setAgentControlHandler({
          stopRoomTurn: (roomId) => this.node.stopRoomTasks(roomId),
          decideToolApproval: async (input) => ({ resolved: false, decision: input.decision }),
        });
        await Promise.allSettled([bridge.dispose(), dshHandRunner.dispose()]);
      }, 'tailagent: agent wake bridge');
    });
  }
}

export default TailAgentService;
