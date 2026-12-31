import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { listCaseLaw } from './case-law.ts';
import type { TailAgentStorage } from './storage.ts';
import {
  isRoomId,
  isStudioWatchKind,
  TailAgentError,
  type RoomId,
  type StudioWatchAlert,
  type StudioWatchKind,
  type StudioWatchRecord,
  type WorkspaceRecord,
} from './types.ts';

const execFileAsync = promisify(execFile);

export const DEFAULT_WATCH_MIN_INTERVAL_MS = 60_000;
export const DEFAULT_PR_CI_MAX_ATTEMPTS = 2;
const MAX_WATCH_ALERTS = 40;
const STALE_WORKTREE_MS = 7 * 24 * 60 * 60 * 1000;

export type PrCiProbeState = 'pending' | 'pass' | 'fail' | 'merged' | 'error';

export interface PrCiProbeResult {
  readonly state: PrCiProbeState;
  readonly summary: string;
  readonly url?: string;
}

export type PrCiProbeFn = (input: {
  readonly prRef: string;
  readonly workDir?: string | null;
}) => Promise<PrCiProbeResult>;

export interface CreateStudioWatchInput {
  readonly kind: StudioWatchKind;
  readonly name: string;
  readonly roomId?: RoomId | null;
  readonly taskId?: string | null;
  readonly workDir?: string | null;
  readonly prRef?: string | null;
  readonly intervalMs?: number;
  readonly preset?: 'workspace_hygiene' | null;
  readonly autoFixPrompt?: string | null;
  readonly maxAttempts?: number;
}

export interface StudioWatchEngineDeps {
  readonly storage: TailAgentStorage;
  readonly getHomeWorkspacePath: () => string;
  readonly listWorkspaces: () => readonly WorkspaceRecord[];
  readonly now?: () => number;
  readonly minIntervalMs?: number;
  readonly prProbe?: PrCiProbeFn;
  readonly onWatchesUpdated?: (
    watches: readonly StudioWatchRecord[],
    alerts: readonly StudioWatchAlert[],
  ) => void;
  readonly onAutoFix?: (input: {
    readonly watch: StudioWatchRecord;
    readonly summary: string;
    readonly attempt: number;
  }) => Promise<void> | void;
  readonly onRoomNotice?: (input: {
    readonly roomId: RoomId;
    readonly content: string;
  }) => Promise<unknown> | void;
}

async function defaultPrCiProbe(input: {
  readonly prRef: string;
  readonly workDir?: string | null;
}): Promise<PrCiProbeResult> {
  const args = ['pr', 'view', input.prRef, '--json', 'state,statusCheckRollup,url,title'];
  try {
    const res = await execFileAsync('gh', args, {
      ...(input.workDir ? { cwd: input.workDir } : {}),
      timeout: 20_000,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    });
    const parsed = JSON.parse(res.stdout) as {
      readonly state?: string;
      readonly url?: string;
      readonly title?: string;
      readonly statusCheckRollup?: readonly { readonly conclusion?: string; readonly status?: string; readonly name?: string }[];
    };
    const prState = String(parsed.state ?? '').toUpperCase();
    if (prState === 'MERGED') {
      return {
        state: 'merged',
        summary: `PR ${input.prRef} merged${parsed.title ? `: ${parsed.title}` : ''}`,
        ...(parsed.url ? { url: parsed.url } : {}),
      };
    }
    const checks = Array.isArray(parsed.statusCheckRollup) ? parsed.statusCheckRollup : [];
    const failed = checks.filter((c) => {
      const concl = String(c.conclusion ?? '').toUpperCase();
      return concl === 'FAILURE' || concl === 'TIMED_OUT' || concl === 'CANCELLED' || concl === 'ERROR';
    });
    if (failed.length > 0) {
      const names = failed.map((c) => c.name || 'check').slice(0, 3).join(', ');
      return {
        state: 'fail',
        summary: `CI failed (${failed.length}): ${names}`,
        ...(parsed.url ? { url: parsed.url } : {}),
      };
    }
    const pending = checks.filter((c) => {
      const status = String(c.status ?? '').toUpperCase();
      const concl = String(c.conclusion ?? '').toUpperCase();
      return status !== 'COMPLETED' && !concl;
    });
    if (checks.length > 0 && pending.length === 0) {
      return {
        state: 'pass',
        summary: `All ${checks.length} CI checks passed on ${input.prRef}`,
        ...(parsed.url ? { url: parsed.url } : {}),
      };
    }
    return {
      state: 'pending',
      summary: checks.length > 0 ? `Waiting on ${pending.length}/${checks.length} CI checks` : `Watching ${input.prRef}`,
      ...(parsed.url ? { url: parsed.url } : {}),
    };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { readonly stderr?: string };
    if (e.code === 'ENOENT') {
      return { state: 'error', summary: 'GitHub CLI ("gh") not found on PATH' };
    }
    return {
      state: 'error',
      summary: (e.stderr || e.message || String(err)).trim().slice(0, 180),
    };
  }
}

export class StudioWatchEngine {
  private readonly deps: StudioWatchEngineDeps;
  private readonly now: () => number;
  private readonly minIntervalMs: number;
  private readonly prProbe: PrCiProbeFn;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly alerts: StudioWatchAlert[] = [];
  private disposed = false;

  constructor(deps: StudioWatchEngineDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.minIntervalMs = Math.max(100, deps.minIntervalMs ?? DEFAULT_WATCH_MIN_INTERVAL_MS);
    this.prProbe = deps.prProbe ?? defaultPrCiProbe;
  }

  start(): void {
    this.disposed = false;
    for (const watch of this.deps.storage.listStudioWatches()) {
      if (watch.status === 'active') {
        this.scheduleTimer(watch);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
  }

  activeTimerCount(): number {
    return this.timers.size;
  }

  listWatches(): StudioWatchRecord[] {
    return this.deps.storage.listStudioWatches();
  }

  listAlerts(options?: { readonly activeOnly?: boolean }): StudioWatchAlert[] {
    if (options?.activeOnly) {
      return this.alerts.filter((a) => a.resolvedAt === null);
    }
    return [...this.alerts];
  }

  resolveAlert(alertId: string): boolean {
    const idx = this.alerts.findIndex((a) => a.alertId === alertId);
    if (idx === -1) return false;
    const prev = this.alerts[idx]!;
    if (prev.resolvedAt !== null) return false;
    this.alerts[idx] = { ...prev, resolvedAt: this.now() };
    this.emitUpdated();
    return true;
  }

  private pushAlert(alert: Omit<StudioWatchAlert, 'alertId' | 'createdAt' | 'resolvedAt'>): StudioWatchAlert {
    const created: StudioWatchAlert = {
      alertId: `wal_${randomBytes(6).toString('hex')}`,
      createdAt: this.now(),
      resolvedAt: null,
      ...alert,
    };
    this.alerts.unshift(created);
    if (this.alerts.length > MAX_WATCH_ALERTS) {
      this.alerts.length = MAX_WATCH_ALERTS;
    }
    return created;
  }

  private emitUpdated(): void {
    this.deps.onWatchesUpdated?.(this.listWatches(), this.listAlerts({ activeOnly: true }));
  }

  private clearTimer(watchId: string): void {
    const existing = this.timers.get(watchId);
    if (existing) {
      clearInterval(existing);
      this.timers.delete(watchId);
    }
  }

  private scheduleTimer(watch: StudioWatchRecord): void {
    this.clearTimer(watch.watchId);
    if (this.disposed || watch.status !== 'active') return;
    if (watch.kind !== 'pr_ci' && watch.kind !== 'schedule') return;
    const interval = Math.max(this.minIntervalMs, watch.intervalMs);
    const timer = setInterval(() => {
      if (this.disposed) return;
      void this.runWatchNow(watch.watchId).catch(() => {});
    }, interval);
    timer.unref();
    this.timers.set(watch.watchId, timer);
  }

  createWatch(input: CreateStudioWatchInput): StudioWatchRecord {
    if (!isStudioWatchKind(input.kind)) {
      throw new TailAgentError('INVALID_WATCH_KIND', `Invalid watch kind: ${String(input.kind)}`, 400);
    }
    const name = input.name.trim().slice(0, 120);
    if (!name) {
      throw new TailAgentError('INVALID_WATCH_NAME', 'Watch name is required', 400);
    }
    if (input.roomId !== undefined && input.roomId !== null && !isRoomId(input.roomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', `Invalid roomId: ${String(input.roomId)}`, 400);
    }
    if (input.kind === 'pr_ci' && !input.prRef?.trim()) {
      throw new TailAgentError('INVALID_WATCH_PR_REF', 'pr_ci watch requires prRef (PR number, URL, or branch)', 400);
    }
    if (input.kind === 'task_finish' && !input.taskId?.trim()) {
      throw new TailAgentError('INVALID_WATCH_TASK_ID', 'task_finish watch requires taskId', 400);
    }

    const nowMs = this.now();
    const intervalMs = Math.max(
      this.minIntervalMs,
      Math.floor(input.intervalMs ?? (input.kind === 'schedule' ? 30 * 60_000 : 120_000)),
    );
    const maxAttempts = Math.min(
      5,
      Math.max(1, Math.floor(input.maxAttempts ?? DEFAULT_PR_CI_MAX_ATTEMPTS)),
    );

    const record: StudioWatchRecord = {
      watchId: `wtc_${randomBytes(6).toString('hex')}`,
      kind: input.kind,
      name,
      status: 'active',
      roomId: input.roomId ?? null,
      taskId: input.taskId?.trim() || null,
      workDir: input.workDir?.trim() || null,
      prRef: input.prRef?.trim() || null,
      intervalMs,
      preset: input.preset === 'workspace_hygiene' ? 'workspace_hygiene' : null,
      autoFixPrompt: input.autoFixPrompt?.trim() || null,
      maxAttempts,
      attempts: 0,
      lastCheckedAt: null,
      lastTriggeredAt: null,
      lastStatusText: input.kind === 'task_finish' ? `Waiting for ${input.taskId}` : 'Active',
      createdAt: nowMs,
      updatedAt: nowMs,
    };

    const saved = this.deps.storage.upsertStudioWatch(record);
    this.scheduleTimer(saved);
    this.emitUpdated();
    return saved;
  }

  toggleWatch(watchId: string, paused?: boolean): StudioWatchRecord {
    const existing = this.deps.storage.getStudioWatch(watchId.trim());
    if (!existing) {
      throw new TailAgentError('WATCH_NOT_FOUND', `Watch not found: ${watchId}`, 404);
    }
    const shouldPause = paused !== undefined ? paused : existing.status === 'active';
    const nextStatus = shouldPause ? 'paused' : 'active';
    const updated = this.deps.storage.upsertStudioWatch({
      ...existing,
      status: nextStatus,
      updatedAt: this.now(),
    });
    if (nextStatus === 'active') {
      this.scheduleTimer(updated);
    } else {
      this.clearTimer(updated.watchId);
    }
    this.emitUpdated();
    return updated;
  }

  deleteWatch(watchId: string): { readonly ok: true; readonly watchId: string } {
    const cleanId = watchId.trim();
    this.clearTimer(cleanId);
    const deleted = this.deps.storage.deleteStudioWatch(cleanId);
    if (!deleted) {
      throw new TailAgentError('WATCH_NOT_FOUND', `Watch not found: ${watchId}`, 404);
    }
    for (let i = 0; i < this.alerts.length; i += 1) {
      if (this.alerts[i]!.watchId === cleanId && this.alerts[i]!.resolvedAt === null) {
        this.alerts[i] = { ...this.alerts[i]!, resolvedAt: this.now() };
      }
    }
    this.emitUpdated();
    return { ok: true, watchId: cleanId };
  }

  async runWatchNow(watchId: string): Promise<{
    readonly watch: StudioWatchRecord;
    readonly alert?: StudioWatchAlert;
    readonly digest?: string;
  }> {
    const existing = this.deps.storage.getStudioWatch(watchId.trim());
    if (!existing) {
      throw new TailAgentError('WATCH_NOT_FOUND', `Watch not found: ${watchId}`, 404);
    }
    const nowMs = this.now();

    if (existing.kind === 'pr_ci') {
      const probe = await this.prProbe({ prRef: existing.prRef ?? '', workDir: existing.workDir });

      if (probe.state === 'pass' || probe.state === 'merged') {
        const updated = this.deps.storage.upsertStudioWatch({
          ...existing,
          status: 'completed',
          lastCheckedAt: nowMs,
          lastTriggeredAt: nowMs,
          lastStatusText: probe.summary,
          updatedAt: nowMs,
        });
        this.clearTimer(updated.watchId);
        if (updated.roomId) {
          await this.deps.onRoomNotice?.({
            roomId: updated.roomId,
            content: `[Watch · ${updated.name}] ${probe.summary}`,
          });
        }
        this.emitUpdated();
        return { watch: updated, digest: probe.summary };
      }

      if (probe.state === 'fail') {
        const hasAutoFix = Boolean(existing.autoFixPrompt);
        const canRetry = hasAutoFix && existing.attempts < existing.maxAttempts;
        const nextAttempts = canRetry ? existing.attempts + 1 : existing.attempts;
        const circuitBroken = hasAutoFix && !canRetry;
        const statusText = circuitBroken
          ? `${probe.summary} · auto-fix circuit breaker tripped (${existing.attempts}/${existing.maxAttempts})`
          : probe.summary;

        const updated = this.deps.storage.upsertStudioWatch({
          ...existing,
          status: circuitBroken ? 'error' : 'triggered',
          attempts: nextAttempts,
          lastCheckedAt: nowMs,
          lastTriggeredAt: nowMs,
          lastStatusText: statusText,
          updatedAt: nowMs,
        });

        if (circuitBroken) {
          this.clearTimer(updated.watchId);
        }

        const alert = this.pushAlert({
          watchId: updated.watchId,
          kind: 'pr_ci',
          severity: 'error',
          title: updated.name,
          detail: statusText,
          ...(updated.roomId ? { roomId: updated.roomId } : {}),
          ...(updated.taskId ? { taskId: updated.taskId } : {}),
        });

        if (canRetry) {
          await this.deps.onAutoFix?.({
            watch: updated,
            summary: probe.summary,
            attempt: nextAttempts,
          });
        }
        this.emitUpdated();
        return { watch: updated, alert, digest: statusText };
      }

      const updated = this.deps.storage.upsertStudioWatch({
        ...existing,
        status: probe.state === 'error' ? 'error' : existing.status,
        lastCheckedAt: nowMs,
        lastStatusText: probe.summary,
        updatedAt: nowMs,
      });
      this.emitUpdated();
      return { watch: updated, digest: probe.summary };
    }

    if (existing.kind === 'schedule') {
      if (existing.preset === 'workspace_hygiene') {
        const workspaces = this.deps.listWorkspaces();
        const dirtyLinked = workspaces.filter((w) => w.kind === 'worktree' && w.status !== 'removed' && w.isDirty);
        const staleLinked = workspaces.filter(
          (w) =>
            w.kind === 'worktree' &&
            w.status !== 'removed' &&
            nowMs - w.updatedAt >= STALE_WORKTREE_MS,
        );
        const promoCases = listCaseLaw({
          homePath: this.deps.getHomeWorkspacePath(),
          status: 'active',
        }).filter((c) => c.promotionCandidate);

        const parts: string[] = [];
        if (dirtyLinked.length > 0) parts.push(`${dirtyLinked.length} dirty worktree(s)`);
        if (staleLinked.length > 0) parts.push(`${staleLinked.length} stale worktree(s)`);
        if (promoCases.length > 0) parts.push(`${promoCases.length} promotion-candidate Case Law`);

        const digest = parts.length > 0
          ? `Hygiene digest: ${parts.join(' · ')}`
          : 'Workspace clean · 0 hygiene findings';

        const updated = this.deps.storage.upsertStudioWatch({
          ...existing,
          lastCheckedAt: nowMs,
          lastTriggeredAt: parts.length > 0 ? nowMs : existing.lastTriggeredAt,
          lastStatusText: digest,
          updatedAt: nowMs,
        });

        let alert: StudioWatchAlert | undefined;
        if (parts.length > 0) {
          alert = this.pushAlert({
            watchId: updated.watchId,
            kind: 'schedule',
            severity: 'warning',
            title: updated.name,
            detail: digest,
            ...(updated.roomId ? { roomId: updated.roomId } : {}),
          });
        }
        this.emitUpdated();
        return { watch: updated, ...(alert ? { alert } : {}), digest };
      }

      const digest = `Scheduled reminder fired: ${existing.name}`;
      const updated = this.deps.storage.upsertStudioWatch({
        ...existing,
        lastCheckedAt: nowMs,
        lastTriggeredAt: nowMs,
        lastStatusText: digest,
        updatedAt: nowMs,
      });
      const alert = this.pushAlert({
        watchId: updated.watchId,
        kind: 'schedule',
        severity: 'info',
        title: updated.name,
        detail: digest,
        ...(updated.roomId ? { roomId: updated.roomId } : {}),
      });
      this.emitUpdated();
      return { watch: updated, alert, digest };
    }

    // task_finish manual check just reports current state
    const updated = this.deps.storage.upsertStudioWatch({
      ...existing,
      lastCheckedAt: nowMs,
      updatedAt: nowMs,
    });
    this.emitUpdated();
    return { watch: updated, digest: updated.lastStatusText ?? 'Watching task' };
  }

  async notifyTaskStatus(input: {
    readonly taskId: string;
    readonly title: string;
    readonly status: 'completed' | 'failed' | 'merged' | 'stopped';
    readonly summary?: string;
    readonly roomId?: RoomId;
  }): Promise<readonly StudioWatchRecord[]> {
    const matching = this.deps.storage
      .listStudioWatches()
      .filter((w) => w.kind === 'task_finish' && w.status === 'active' && w.taskId === input.taskId);
    if (matching.length === 0) return [];

    const nowMs = this.now();
    const updatedWatches: StudioWatchRecord[] = [];
    for (const watch of matching) {
      const isFailure = input.status === 'failed';
      const detail = `${input.title} ${input.status}${input.summary ? ` — ${input.summary.slice(0, 140)}` : ''}`;
      const updated = this.deps.storage.upsertStudioWatch({
        ...watch,
        status: isFailure ? 'error' : 'completed',
        lastCheckedAt: nowMs,
        lastTriggeredAt: nowMs,
        lastStatusText: detail,
        updatedAt: nowMs,
      });
      updatedWatches.push(updated);
      this.pushAlert({
        watchId: updated.watchId,
        kind: 'task_finish',
        severity: isFailure ? 'error' : 'info',
        title: updated.name,
        detail,
        ...(updated.roomId ?? input.roomId ? { roomId: (updated.roomId ?? input.roomId)! } : {}),
        taskId: input.taskId,
      });
      const targetRoom = updated.roomId ?? input.roomId;
      if (targetRoom) {
        await this.deps.onRoomNotice?.({
          roomId: targetRoom,
          content: `[Watch · ${updated.name}] ${detail}`,
        });
      }
    }
    this.emitUpdated();
    return updatedWatches;
  }
}
