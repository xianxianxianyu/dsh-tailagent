import type { HomeWorkspaceStatus, Logger, TailAgentNode } from '@tailagent/core';

export const DEFAULT_DSH_SIDEBAR_WORKSPACE_TITLE = 'TailAgent';

export interface DshWorkspaceLike {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly sessionIds: readonly string[];
  attachSession?: (sessionId: string) => Promise<void>;
}

export interface DshWorkspaceRegistryLike {
  create(path: string, title?: string): Promise<DshWorkspaceLike>;
  get(id: string): DshWorkspaceLike | undefined;
  delete(id: string): Promise<boolean>;
  resolveByPath?: (path: string) => Promise<DshWorkspaceLike | undefined>;
  list?: () => readonly DshWorkspaceLike[];
}

export class DshSidebarWorkspaceSync {
  private readonly node: TailAgentNode;
  private readonly getRegistry: () => DshWorkspaceRegistryLike | undefined;
  private readonly logger?: Logger;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    node: TailAgentNode,
    getRegistry: () => DshWorkspaceRegistryLike | undefined,
    logger?: Logger,
  ) {
    this.node = node;
    this.getRegistry = getRegistry;
    if (logger) {
      this.logger = logger;
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async maybeDeleteEmptyOldWorkspace(
    registry: DshWorkspaceRegistryLike,
    oldWorkspaceId: string | null,
    keepWorkspaceId: string | null,
  ): Promise<boolean> {
    if (!oldWorkspaceId || oldWorkspaceId === keepWorkspaceId) {
      return false;
    }
    try {
      const oldWs = registry.get(oldWorkspaceId);
      if (oldWs && Array.isArray(oldWs.sessionIds) && oldWs.sessionIds.length === 0) {
        return await registry.delete(oldWorkspaceId);
      }
    } catch (err) {
      this.logger?.warn('TailAgent failed to inspect or remove previous empty DSH sidebar workspace', {
        oldWorkspaceId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return false;
  }

  /**
   * Startup sync:
   * - If syncHomeWorkspaceToDshSidebar is true AND we have not already auto-registered
   *   this exact canonical path, register it in DSH workspaceRegistry with title "TailAgent".
   * - If we already auto-registered this canonical path before, do NOT force re-create
   *   so manual deletion from DSH's left sidebar is respected across restarts.
   */
  syncOnStartup(): Promise<HomeWorkspaceStatus> {
    return this.enqueue(async () => {
      const registry = this.getRegistry();
      if (!registry || typeof registry.create !== 'function') {
        return this.node.getHomeWorkspaceStatus();
      }
      if (!this.node.isSyncHomeWorkspaceToDshSidebarEnabled()) {
        return this.node.getHomeWorkspaceStatus();
      }

      const canonicalHomePath = this.node.getHomeWorkspacePath();
      const currentReg = this.node.getDshSidebarRegistration();

      if (currentReg.registeredPath === canonicalHomePath) {
        // Already auto-registered for this canonical path before.
        // If the user manually deleted it from DSH's sidebar, keep registeredPath intact
        // so restart does not re-add it, and clear stale workspaceId if missing.
        if (currentReg.workspaceId && typeof registry.get === 'function') {
          const existing = registry.get(currentReg.workspaceId);
          if (!existing) {
            return this.node.setDshSidebarRegistration({
              registeredPath: canonicalHomePath,
              workspaceId: null,
            });
          }
        }
        return this.node.getHomeWorkspaceStatus();
      }

      const ws = await registry.create(canonicalHomePath, DEFAULT_DSH_SIDEBAR_WORKSPACE_TITLE);
      return this.node.setDshSidebarRegistration({
        registeredPath: canonicalHomePath,
        workspaceId: ws.id,
      });
    });
  }

  /**
   * Home Workspace path switch / reset:
   * - When sync is enabled, registers the new canonical directory with title "TailAgent".
   * - Removes the previous TailAgent-registered sidebar workspace ONLY if it holds 0 sessions.
   */
  onHomeWorkspaceChanged(newCanonicalPath: string): Promise<HomeWorkspaceStatus> {
    return this.enqueue(async () => {
      if (!this.node.isSyncHomeWorkspaceToDshSidebarEnabled()) {
        return this.node.getHomeWorkspaceStatus();
      }
      const registry = this.getRegistry();
      if (!registry || typeof registry.create !== 'function') {
        return this.node.getHomeWorkspaceStatus();
      }

      const prevReg = this.node.getDshSidebarRegistration();
      const newWs = await registry.create(newCanonicalPath, DEFAULT_DSH_SIDEBAR_WORKSPACE_TITLE);
      await this.maybeDeleteEmptyOldWorkspace(registry, prevReg.workspaceId, newWs.id);

      return this.node.setDshSidebarRegistration({
        registeredPath: newCanonicalPath,
        workspaceId: newWs.id,
      });
    });
  }

  /**
   * Explicit Settings toggle:
   * - Toggling ON persists true and immediately calls workspaceRegistry.create(canonicalHomePath, 'TailAgent')
   *   even if the user previously deleted it from the sidebar.
   * - Toggling OFF persists false and removes the previous TailAgent-created sidebar entry
   *   ONLY if it has 0 user sessions (never removes a workspace containing user chats).
   */
  onSyncPolicyChanged(enabled: boolean): Promise<HomeWorkspaceStatus> {
    return this.enqueue(async () => {
      this.node.setSyncHomeWorkspaceToDshSidebar(enabled);
      const registry = this.getRegistry();
      if (!registry || typeof registry.create !== 'function') {
        return this.node.getHomeWorkspaceStatus();
      }

      const canonicalHomePath = this.node.getHomeWorkspacePath();
      const prevReg = this.node.getDshSidebarRegistration();

      if (enabled) {
        const ws = await registry.create(canonicalHomePath, DEFAULT_DSH_SIDEBAR_WORKSPACE_TITLE);
        return this.node.setDshSidebarRegistration({
          registeredPath: canonicalHomePath,
          workspaceId: ws.id,
        });
      }

      const removed = await this.maybeDeleteEmptyOldWorkspace(registry, prevReg.workspaceId, null);
      if (removed) {
        return this.node.setDshSidebarRegistration({
          registeredPath: null,
          workspaceId: null,
        });
      }
      return this.node.getHomeWorkspaceStatus();
    });
  }
}
