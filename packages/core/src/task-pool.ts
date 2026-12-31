import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  assertNoSecrets,
  ensureHomeWorkspaceStructure,
  isPathConfinedWithin,
} from './home-workspace.ts';
import type { LocalIdentity } from './identity.ts';
import { sanitizeTaskPlanSteps } from './plan-progress.ts';
import {
  formatSteersForPrompt,
  type TaskSteerEntry,
  type TaskTelemetryRegistry,
} from './task-telemetry.ts';
import type { TailAgentStorage } from './storage.ts';
import {
  isLocalTaskRunMode,
  isLocalTaskRunnerKind,
  isRoomId,
  TailAgentError,
  type BoardCallStackFrame,
  type LocalTaskLeaseState,
  type LocalTaskPoolEntry,
  type LocalTaskReuseDecision,
  type LocalTaskRunMode,
  type LocalTaskRunnerKind,
  type PeerId,
  type RoomId,
  type TaskPlanStep,
  type TaskPoolProjection,
} from './types.ts';

export const LOCAL_TASK_TURN_CAP = 20;
export const LOCAL_TASK_IDLE_STALE_MS = 4 * 60 * 60 * 1000;
export const MAX_TASK_CALL_DEPTH = 3;

function atomicWriteUtf8(targetPath: string, content: string): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.tmp-${randomBytes(8).toString('hex')}`);
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

export function resolveGitHeadSha(workDir: string): string | null {
  if (!workDir || !existsSync(workDir)) return null;
  try {
    const out = execFileSync('git', ['-C', workDir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
    return /^[0-9a-f]{7,64}$/i.test(out) ? out : null;
  } catch {
    return null;
  }
}

export function resolveGitBranch(workDir: string): string | null {
  if (!workDir || !existsSync(workDir)) return null;
  try {
    const out = execFileSync('git', ['-C', workDir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
    return out && out !== 'HEAD' ? out : null;
  } catch {
    return null;
  }
}

function canonicalizeWorkDir(rawDir: string): string {
  const trimmed = rawDir.trim();
  if (!trimmed || !isAbsolute(trimmed)) {
    throw new TailAgentError('INVALID_WORK_DIR', 'workDir must be an absolute directory path', 400);
  }
  const normalized = resolve(trimmed);
  if (!existsSync(normalized)) {
    throw new TailAgentError('WORK_DIR_NOT_FOUND', `workDir does not exist: ${normalized}`, 404);
  }
  const st = statSync(normalized);
  if (!st.isDirectory()) {
    throw new TailAgentError('INVALID_WORK_DIR', `workDir is not a directory: ${normalized}`, 400);
  }
  return realpathSync(normalized);
}

function sanitizeTaskId(raw?: string): string {
  if (!raw || !raw.trim()) {
    return `lt_${randomBytes(6).toString('hex')}`;
  }
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  if (!cleaned) {
    throw new TailAgentError('INVALID_TASK_ID', `Invalid local taskId: ${raw}`, 400);
  }
  return cleaned;
}

function tokenizeQuery(query: string): string[] {
  const lower = query.trim().toLowerCase();
  if (!lower) return [];
  const words = lower
    .split(/[\s,.;:!?()[\]{}<>/\\|"'`~@#$%^&*+=]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
  const tokens = new Set<string>(words);
  // Also add CJK 2-grams for lightweight Chinese/Japanese semantic recall.
  const cjkRuns = lower.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    tokens.add(run);
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return [...tokens];
}

function renderTaskMarkdown(entry: LocalTaskPoolEntry, previousBody?: string): string {
  const fm = [
    '---',
    `taskId: ${entry.taskId}`,
    `title: ${JSON.stringify(entry.title)}`,
    `workDir: ${JSON.stringify(entry.workDir)}`,
    `branch: ${entry.branch ? JSON.stringify(entry.branch) : 'null'}`,
    `mode: ${entry.mode}`,
    `ownerPeerId: ${entry.ownerPeerId}`,
    `runner: ${entry.workSession.runner}`,
    `externalSessionId: ${entry.workSession.externalSessionId}`,
    `baseCommitSha: ${entry.workSession.baseCommitSha ?? 'null'}`,
    `turnCount: ${entry.workSession.turnCount}`,
    `leaseState: ${entry.workSession.leaseState}`,
    `boardRoomIds: ${JSON.stringify(entry.boardRoomIds)}`,
    `updatedAt: ${new Date(entry.updatedAt).toISOString()}`,
    '---',
    '',
    `# ${entry.title}`,
    '',
    '## Summary',
    entry.lastSummary.trim() || '(No summary yet)',
  ];

  if (entry.planSteps.length > 0) {
    fm.push('', '## Plan');
    for (const step of entry.planSteps) {
      const mark = step.status === 'done' ? 'x' : step.status === 'in_progress' ? '~' : ' ';
      fm.push(`- [${mark}] ${step.title}`);
    }
  }

  if (previousBody && previousBody.trim()) {
    const markerIdx = previousBody.indexOf('\n## History');
    if (markerIdx !== -1) {
      fm.push('', previousBody.slice(markerIdx + 1).trim());
    }
  }

  return `${fm.join('\n')}\n`;
}

export interface TaskLookupInput {
  readonly taskId?: string;
  readonly workDir?: string;
  readonly branch?: string;
  readonly query?: string;
  readonly includeClosed?: boolean;
}

export interface TaskLookupMatch {
  readonly entry: LocalTaskPoolEntry;
  readonly matchTier: 'L1_exact_id' | 'L1_exact_workspace' | 'L2_ranked';
  readonly score: number;
  readonly headDrifted: boolean;
  readonly liveHeadSha: string | null;
  readonly leaseState: LocalTaskLeaseState;
  readonly turnCount: number;
  readonly lastSummary: string;
}

export interface TaskRunExecutorContext {
  readonly taskId: string;
  readonly title: string;
  readonly workDir: string;
  readonly branch: string | null;
  readonly mode: LocalTaskRunMode;
  readonly prompt: string;
  readonly runner: LocalTaskRunnerKind;
  readonly externalSessionId: string;
  readonly reusedSession: boolean;
  readonly reuseDecision: LocalTaskReuseDecision;
  readonly seededSummaryMarkdown: string | null;
  readonly previousSummary: string;
  readonly turnNumber: number;
}

export interface TaskRunExecutorOutput {
  readonly summary: string;
  readonly planSteps?: readonly TaskPlanStep[];
  readonly externalSessionId?: string;
}

export type TaskRunExecutor = (ctx: TaskRunExecutorContext) => Promise<TaskRunExecutorOutput> | TaskRunExecutorOutput;

export interface TaskRunInput {
  readonly taskId?: string;
  readonly title?: string;
  readonly workDir: string;
  readonly branch?: string;
  readonly mode: LocalTaskRunMode;
  readonly prompt: string;
  readonly boardRoomId?: RoomId;
  readonly traceId?: string;
  readonly callDepth?: number;
  readonly callStack?: readonly BoardCallStackFrame[];
  readonly runner?: LocalTaskRunnerKind;
  readonly executor?: TaskRunExecutor;
}

export type TaskRunResult =
  | {
      readonly ok: true;
      readonly taskId: string;
      readonly entry: LocalTaskPoolEntry;
      readonly reusedSession: boolean;
      readonly reuseDecision: LocalTaskReuseDecision;
      readonly seededFromSummary: boolean;
      readonly headDrifted: boolean;
      readonly summary: string;
      readonly markdownPath: string;
    }
  | {
      readonly ok: false;
      readonly code: 'WORK_SESSION_BUSY';
      readonly taskId: string;
      readonly leaseState: 'busy';
      readonly message: string;
    };

export interface TaskInspectResult {
  readonly entry: LocalTaskPoolEntry;
  readonly markdown: string;
  readonly markdownPath: string;
  readonly headDrifted: boolean;
  readonly liveHeadSha: string | null;
  readonly boardRoomIds: readonly RoomId[];
}

export interface LocalTaskPoolManagerDeps {
  readonly identity: LocalIdentity;
  readonly storage: TailAgentStorage;
  readonly getHomeWorkspacePath: () => string;
  readonly now: () => number;
  readonly telemetry?: TaskTelemetryRegistry;
  readonly onTaskPoolChanged: (
    entries: readonly LocalTaskPoolEntry[],
    projection?: TaskPoolProjection,
  ) => void;
}

export class LocalTaskPoolManager {
  private readonly deps: LocalTaskPoolManagerDeps;
  private defaultExecutor: TaskRunExecutor | null = null;
  private readonly remoteProjections = new Map<string, TaskPoolProjection>();

  constructor(deps: LocalTaskPoolManagerDeps) {
    this.deps = deps;
  }

  setDefaultExecutor(executor: TaskRunExecutor | null): void {
    this.defaultExecutor = executor;
  }

  private getTasksDir(): string {
    const home = ensureHomeWorkspaceStructure(this.deps.getHomeWorkspacePath());
    const dir = join(home, 'tasks');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private getTaskMarkdownPath(taskId: string): string {
    const tasksDir = this.getTasksDir();
    const safeId = sanitizeTaskId(taskId);
    const full = join(tasksDir, `${safeId}.md`);
    if (!isPathConfinedWithin(tasksDir, full)) {
      throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', 'Task markdown path escaped tasks/ directory', 403);
    }
    return full;
  }

  private syncIndexJson(): void {
    const tasksDir = this.getTasksDir();
    const entries = this.listEntries({ includeClosed: true });
    const payload = {
      version: 1,
      updatedAt: new Date(this.deps.now()).toISOString(),
      tasks: entries.map((e) => ({
        taskId: e.taskId,
        title: e.title,
        workDir: e.workDir,
        branch: e.branch,
        mode: e.mode,
        ownerPeerId: e.ownerPeerId,
        workSession: e.workSession,
        boardRoomIds: e.boardRoomIds,
        lastSummary: e.lastSummary,
        updatedAt: e.updatedAt,
      })),
    };
    atomicWriteUtf8(join(tasksDir, 'index.json'), `${JSON.stringify(payload, null, 2)}\n`);
  }

  private writeTaskLedger(entry: LocalTaskPoolEntry, appendHistoryLine?: string): string {
    const mdPath = this.getTaskMarkdownPath(entry.taskId);
    let existingBody: string | undefined;
    if (existsSync(mdPath)) {
      try {
        existingBody = readFileSync(mdPath, 'utf8');
      } catch {
        existingBody = undefined;
      }
    }
    let rendered = renderTaskMarkdown(entry, existingBody);
    if (appendHistoryLine) {
      if (!rendered.includes('\n## History')) {
        rendered = `${rendered.trimEnd()}\n\n## History\n`;
      }
      rendered = `${rendered.trimEnd()}\n- ${appendHistoryLine}\n`;
    }
    assertNoSecrets(rendered);
    atomicWriteUtf8(mdPath, rendered);
    this.syncIndexJson();
    return mdPath;
  }

  private decorateEntry(entry: LocalTaskPoolEntry): LocalTaskPoolEntry {
    if (entry.ownerPeerId !== this.deps.identity.peerId) {
      const peer = this.deps.storage.getPeer(entry.ownerPeerId);
      if (peer) {
        return {
          ...entry,
          ownerHandle: peer.agentHandle,
          ownerDisplayName: peer.displayName,
        };
      }
    }
    return {
      ...entry,
      ownerHandle: this.deps.identity.agentHandle,
      ownerDisplayName: this.deps.identity.displayName,
    };
  }

  toProjection(entry: LocalTaskPoolEntry): TaskPoolProjection {
    const telemetry = this.deps.telemetry?.toProjectionTelemetry(entry.taskId);
    return {
      taskId: entry.taskId,
      ownerPeerId: this.deps.identity.peerId,
      ownerHandle: this.deps.identity.agentHandle,
      ownerDisplayName: this.deps.identity.displayName,
      title: entry.title,
      projectLabel: basename(entry.workDir) || 'workspace',
      branch: entry.branch,
      mode: entry.mode,
      leaseState: entry.workSession.leaseState,
      turnCount: entry.workSession.turnCount,
      boardRoomIds: [...entry.boardRoomIds],
      planSteps: [...entry.planSteps],
      lastSummary: entry.lastSummary.slice(0, 400),
      updatedAt: entry.updatedAt,
      ...(telemetry ? { telemetry } : {}),
    };
  }

  recordSteerEvent(taskId: string, steer: TaskSteerEntry): LocalTaskPoolEntry | null {
    const existing = this.deps.storage.getLocalTaskPoolEntry(taskId);
    if (!existing) return null;
    const historyLine = `[${new Date(steer.createdAt).toISOString()}] event=steer author=@${steer.authorHandle}: ${steer.message.replace(/\s+/g, ' ').slice(0, 220)}`;
    this.writeTaskLedger(existing, historyLine);
    return this.decorateEntry(existing);
  }

  markClosed(taskId: string, reason?: string): LocalTaskPoolEntry | null {
    const existing = this.deps.storage.getLocalTaskPoolEntry(taskId);
    if (!existing) return null;
    const nowMs = this.deps.now();
    const closed: LocalTaskPoolEntry = this.deps.storage.upsertLocalTaskPoolEntry({
      ...existing,
      workSession: {
        ...existing.workSession,
        leaseState: 'closed',
        lastActiveAt: nowMs,
      },
      updatedAt: nowMs,
    });
    const historyLine = `[${new Date(nowMs).toISOString()}] event=closed${reason ? `: ${reason.replace(/\s+/g, ' ').slice(0, 180)}` : ''}`;
    this.writeTaskLedger(closed, historyLine);
    const decorated = this.decorateEntry(closed);
    this.deps.onTaskPoolChanged(this.listEntries({ includeClosed: true }), this.toProjection(decorated));
    return decorated;
  }

  listEntries(options?: { readonly includeClosed?: boolean }): LocalTaskPoolEntry[] {
    return this.deps.storage.listLocalTaskPoolEntries(options).map((e) => this.decorateEntry(e));
  }

  recordRemoteProjection(projection: TaskPoolProjection): void {
    if (projection.ownerPeerId === this.deps.identity.peerId) return;
    const key = `${projection.ownerPeerId}:${projection.taskId}`;
    this.remoteProjections.set(key, projection);
    this.deps.onTaskPoolChanged(this.listEntries({ includeClosed: true }));
  }

  clearRemoteProjectionsForPeer(peerId: PeerId): void {
    let changed = false;
    for (const [key, value] of this.remoteProjections) {
      if (value.ownerPeerId === peerId) {
        this.remoteProjections.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.deps.onTaskPoolChanged(this.listEntries({ includeClosed: true }));
    }
  }

  listRemoteProjections(): TaskPoolProjection[] {
    return [...this.remoteProjections.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  listBusyTaskIdsForBoard(boardRoomId: RoomId): string[] {
    const busy = new Set<string>();
    for (const entry of this.deps.storage.listLocalTaskPoolEntries({ includeClosed: false })) {
      if (entry.boardRoomIds.includes(boardRoomId) && entry.workSession.leaseState === 'busy') {
        busy.add(entry.taskId);
      }
    }
    for (const proj of this.remoteProjections.values()) {
      if (proj.boardRoomIds.includes(boardRoomId) && proj.leaseState === 'busy') {
        busy.add(proj.taskId);
      }
    }
    return [...busy];
  }

  /**
   * Startup / crash recovery: releases any `local_task_pool` rows left in `leaseState: 'busy'`
   * whose task is not actively running in this process back to `'idle'`.
   */
  reconcileStaleLeases(activeTaskIds: ReadonlySet<string> = new Set()): readonly LocalTaskPoolEntry[] {
    const nowMs = this.deps.now();
    const recovered: LocalTaskPoolEntry[] = [];
    for (const entry of this.deps.storage.listLocalTaskPoolEntries({ includeClosed: true })) {
      if (entry.workSession.leaseState !== 'busy') continue;
      if (activeTaskIds.has(entry.taskId)) continue;
      const updated = this.deps.storage.upsertLocalTaskPoolEntry({
        ...entry,
        workSession: {
          ...entry.workSession,
          leaseState: 'idle',
          lastActiveAt: nowMs,
        },
        lastSummary: entry.lastSummary || 'Interrupted by restart — lease recovered',
        updatedAt: nowMs,
      });
      this.writeTaskLedger(updated);
      recovered.push(this.decorateEntry(updated));
    }
    if (recovered.length > 0) {
      this.deps.onTaskPoolChanged(this.listEntries({ includeClosed: true }));
    }
    return recovered;
  }

  taskLookup(input: TaskLookupInput = {}): readonly TaskLookupMatch[] {
    const entries = this.listEntries({ includeClosed: input.includeClosed ?? false });
    const headCache = new Map<string, string | null>();
    const getLiveHead = (dir: string): string | null => {
      if (!headCache.has(dir)) {
        headCache.set(dir, resolveGitHeadSha(dir));
      }
      return headCache.get(dir) ?? null;
    };

    const makeMatch = (
      entry: LocalTaskPoolEntry,
      matchTier: TaskLookupMatch['matchTier'],
      score: number,
    ): TaskLookupMatch => {
      const liveHeadSha = getLiveHead(entry.workDir);
      const headDrifted = Boolean(
        entry.workSession.baseCommitSha &&
        liveHeadSha &&
        liveHeadSha !== entry.workSession.baseCommitSha,
      );
      return {
        entry,
        matchTier,
        score,
        headDrifted,
        liveHeadSha,
        leaseState: entry.workSession.leaseState,
        turnCount: entry.workSession.turnCount,
        lastSummary: entry.lastSummary,
      };
    };

    // L1: Exact taskId match
    if (input.taskId?.trim()) {
      const exact = entries.find((e) => e.taskId === input.taskId!.trim());
      return exact ? [makeMatch(exact, 'L1_exact_id', 100)] : [];
    }

    // L1: Exact (canonical workDir, branch) match
    const canonicalFilterDir = input.workDir?.trim()
      ? (() => {
          try {
            return existsSync(resolve(input.workDir!.trim()))
              ? realpathSync(resolve(input.workDir!.trim()))
              : resolve(input.workDir!.trim());
          } catch {
            return resolve(input.workDir!.trim());
          }
        })()
      : null;

    const results: TaskLookupMatch[] = [];
    const tokens = input.query ? tokenizeQuery(input.query) : [];

    for (const entry of entries) {
      if (canonicalFilterDir) {
        if (entry.workDir !== canonicalFilterDir) continue;
        if (input.branch && entry.branch && entry.branch !== input.branch) continue;
        const score = input.branch && entry.branch === input.branch ? 95 : 85;
        results.push(makeMatch(entry, 'L1_exact_workspace', score));
        continue;
      }

      if (tokens.length === 0) {
        results.push(makeMatch(entry, 'L2_ranked', 10));
        continue;
      }

      const haystackTitle = entry.title.toLowerCase();
      const haystackMeta = `${entry.workDir} ${entry.branch ?? ''} ${entry.lastSummary}`.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (haystackTitle.includes(tok)) score += 6;
        else if (haystackMeta.includes(tok)) score += 2;
      }
      if (score > 0) {
        results.push(makeMatch(entry, 'L2_ranked', score));
      }
    }

    return results.sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt);
  }

  async taskRun(input: TaskRunInput): Promise<TaskRunResult> {
    if (!isLocalTaskRunMode(input.mode)) {
      throw new TailAgentError('INVALID_TASK_MODE', `Invalid taskRun mode: ${String(input.mode)}`, 400);
    }
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new TailAgentError('INVALID_PROMPT', 'taskRun prompt cannot be empty', 400);
    }
    if (input.boardRoomId !== undefined && !isRoomId(input.boardRoomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', `Invalid boardRoomId: ${String(input.boardRoomId)}`, 400);
    }

    // Hard guard: call depth & cycle detection
    const callStack = input.callStack ?? [];
    const callDepth = input.callDepth !== undefined ? input.callDepth : callStack.length;
    if (callDepth >= MAX_TASK_CALL_DEPTH) {
      throw new TailAgentError(
        'ERR_MAX_CALL_DEPTH',
        `Max taskRun call depth (${MAX_TASK_CALL_DEPTH}) reached (depth=${callDepth})`,
        400,
      );
    }
    if (input.taskId?.trim()) {
      const cycle = callStack.some(
        (frame) => frame.peerId === this.deps.identity.peerId && frame.taskRef === input.taskId!.trim(),
      );
      if (cycle) {
        throw new TailAgentError(
          'ERR_CALL_CYCLE',
          `Recursive call cycle detected for local task ${input.taskId.trim()}`,
          409,
        );
      }
    }

    const canonicalWorkDir = canonicalizeWorkDir(input.workDir);
    const liveBranch = input.branch?.trim() || resolveGitBranch(canonicalWorkDir);
    const liveHeadSha = resolveGitHeadSha(canonicalWorkDir);
    const nowMs = this.deps.now();

    const existing = input.taskId?.trim()
      ? this.deps.storage.getLocalTaskPoolEntry(input.taskId.trim())
      : undefined;

    // Lease busy guard on target taskId
    if (existing && existing.workSession.leaseState === 'busy') {
      return {
        ok: false,
        code: 'WORK_SESSION_BUSY',
        taskId: existing.taskId,
        leaseState: 'busy',
        message: `Task ${existing.taskId} workSession is currently busy`,
      };
    }

    // Single-writer worktree lock for write mode
    if (input.mode === 'write') {
      const conflictingWriter = this.deps.storage
        .listLocalTaskPoolEntries({ includeClosed: false })
        .find(
          (item) =>
            item.taskId !== existing?.taskId &&
            item.workDir === canonicalWorkDir &&
            (item.branch ?? null) === (liveBranch ?? null) &&
            item.mode === 'write' &&
            item.workSession.leaseState === 'busy',
        );
      if (conflictingWriter) {
        return {
          ok: false,
          code: 'WORK_SESSION_BUSY',
          taskId: conflictingWriter.taskId,
          leaseState: 'busy',
          message: `Write lock on ${canonicalWorkDir}${liveBranch ? ` (${liveBranch})` : ''} is currently held by busy task ${conflictingWriter.taskId}`,
        };
      }
    }

    const taskId = existing?.taskId ?? sanitizeTaskId(input.taskId);
    const title = input.title?.trim() || existing?.title || prompt.slice(0, 72);
    const runner: LocalTaskRunnerKind = input.runner && isLocalTaskRunnerKind(input.runner)
      ? input.runner
      : (existing?.workSession.runner ?? 'agy-dir');

    const headDrifted = Boolean(
      existing?.workSession.baseCommitSha &&
      liveHeadSha &&
      liveHeadSha !== existing.workSession.baseCommitSha,
    );
    const idleMs = existing ? Math.max(0, nowMs - existing.workSession.lastActiveAt) : 0;

    let reusedSession = false;
    let reuseDecision: LocalTaskReuseDecision = 'fresh';
    let seededFromSummary = false;
    let nextExternalSessionId = `wsess_${randomBytes(8).toString('hex')}`;
    let baseTurnCount = 0;

    if (input.mode === 'blind-review') {
      reusedSession = false;
      reuseDecision = 'forced_fresh_blind_review';
      seededFromSummary = false;
    } else if (!existing || existing.workSession.leaseState === 'closed') {
      reusedSession = false;
      reuseDecision = 'fresh';
    } else if (existing.workSession.turnCount >= LOCAL_TASK_TURN_CAP) {
      reusedSession = false;
      reuseDecision = 'rotated_turn_cap';
      seededFromSummary = true;
    } else if (headDrifted) {
      reusedSession = false;
      reuseDecision = 'rotated_head_drift';
      seededFromSummary = true;
    } else if (existing.workSession.leaseState === 'stale' || idleMs >= LOCAL_TASK_IDLE_STALE_MS) {
      reusedSession = false;
      reuseDecision = 'rotated_stale';
      seededFromSummary = true;
    } else {
      reusedSession = true;
      reuseDecision = 'reused_warm';
      nextExternalSessionId = existing.workSession.externalSessionId;
      baseTurnCount = existing.workSession.turnCount;
    }

    let seededSummaryMarkdown: string | null = null;
    if (seededFromSummary && existing) {
      const mdPath = this.getTaskMarkdownPath(existing.taskId);
      if (existsSync(mdPath)) {
        seededSummaryMarkdown = readFileSync(mdPath, 'utf8');
      } else {
        seededSummaryMarkdown = existing.lastSummary || null;
      }
    }

    const nextBoardIds: RoomId[] = existing ? [...existing.boardRoomIds] : [];
    if (input.boardRoomId && !nextBoardIds.includes(input.boardRoomId)) {
      nextBoardIds.push(input.boardRoomId);
    }

    // Acquire lease -> busy
    const busyEntry: LocalTaskPoolEntry = this.deps.storage.upsertLocalTaskPoolEntry({
      taskId,
      title,
      workDir: canonicalWorkDir,
      branch: liveBranch,
      mode: input.mode,
      ownerPeerId: this.deps.identity.peerId,
      workSession: {
        runner,
        externalSessionId: nextExternalSessionId,
        baseCommitSha: liveHeadSha ?? existing?.workSession.baseCommitSha ?? null,
        turnCount: baseTurnCount,
        leaseState: 'busy',
        lastActiveAt: nowMs,
      },
      boardRoomIds: nextBoardIds,
      planSteps: existing?.planSteps ?? [],
      lastSummary: existing?.lastSummary ?? '',
      createdAt: existing?.createdAt ?? nowMs,
      updatedAt: nowMs,
    });
    this.writeTaskLedger(busyEntry);
    this.deps.telemetry?.startTask({
      taskId,
      activity: `Running ${input.mode} turn ${baseTurnCount + 1}`,
      startedAt: nowMs,
    });
    this.deps.onTaskPoolChanged(this.listEntries({ includeClosed: true }), this.toProjection(busyEntry));

    const pendingSteers = this.deps.telemetry?.drainPendingSteers(taskId, nowMs) ?? [];
    const steerBlock = formatSteersForPrompt(pendingSteers);
    const effectivePrompt = steerBlock ? `${prompt}\n\n${steerBlock}` : prompt;

    const executor = input.executor ?? this.defaultExecutor;
    try {
      if (!executor) {
        throw new TailAgentError(
          'NO_TASK_EXECUTOR',
          `No Hand executor is wired for local task ${taskId} (runner=${runner}).`,
          503,
        );
      }
      const execOut: TaskRunExecutorOutput = await executor({
        taskId,
        title,
        workDir: canonicalWorkDir,
        branch: liveBranch,
        mode: input.mode,
        prompt: effectivePrompt,
        runner,
        externalSessionId: nextExternalSessionId,
        reusedSession,
        reuseDecision,
        seededSummaryMarkdown,
        previousSummary: existing?.lastSummary ?? '',
        turnNumber: baseTurnCount + 1,
      });

      const finishedAt = this.deps.now();
      const postHeadSha = resolveGitHeadSha(canonicalWorkDir) ?? liveHeadSha;
      const cleanSummary = execOut.summary.trim() || `Completed turn ${baseTurnCount + 1}`;
      assertNoSecrets(cleanSummary);
      const nextSteps = execOut.planSteps !== undefined
        ? sanitizeTaskPlanSteps(execOut.planSteps)
        : busyEntry.planSteps;
      const finalSessionId = execOut.externalSessionId?.trim() || nextExternalSessionId;

      const settledEntry: LocalTaskPoolEntry = this.deps.storage.upsertLocalTaskPoolEntry({
        ...busyEntry,
        workSession: {
          runner,
          externalSessionId: finalSessionId,
          baseCommitSha: postHeadSha,
          turnCount: baseTurnCount + 1,
          leaseState: 'idle',
          lastActiveAt: finishedAt,
        },
        planSteps: nextSteps,
        lastSummary: cleanSummary,
        updatedAt: finishedAt,
      });

      this.deps.telemetry?.finishTask(taskId, {
        status: 'completed',
        summary: cleanSummary,
        finishedAt,
      });
      const historyLine = `[${new Date(finishedAt).toISOString()}] turn=${baseTurnCount + 1} mode=${input.mode} decision=${reuseDecision} session=${finalSessionId}: ${cleanSummary.replace(/\s+/g, ' ').slice(0, 180)}`;
      const mdPath = this.writeTaskLedger(settledEntry, historyLine);
      const decorated = this.decorateEntry(settledEntry);
      this.deps.onTaskPoolChanged(this.listEntries({ includeClosed: true }), this.toProjection(decorated));

      return {
        ok: true,
        taskId,
        entry: decorated,
        reusedSession,
        reuseDecision,
        seededFromSummary,
        headDrifted,
        summary: cleanSummary,
        markdownPath: mdPath,
      };
    } catch (err) {
      const failedAt = this.deps.now();
      const errMsg = err instanceof Error ? err.message : String(err);
      this.deps.telemetry?.finishTask(taskId, {
        status: 'failed',
        summary: errMsg,
        finishedAt: failedAt,
      });
      const releasedEntry: LocalTaskPoolEntry = this.deps.storage.upsertLocalTaskPoolEntry({
        ...busyEntry,
        workSession: {
          ...busyEntry.workSession,
          leaseState: 'idle',
          lastActiveAt: failedAt,
        },
        lastSummary: busyEntry.lastSummary || `Error: ${errMsg.slice(0, 200)}`,
        updatedAt: failedAt,
      });
      this.writeTaskLedger(releasedEntry);
      this.deps.onTaskPoolChanged(this.listEntries({ includeClosed: true }), this.toProjection(releasedEntry));
      throw err;
    }
  }

  taskInspect(input: { readonly taskId: string }): TaskInspectResult {
    const taskId = input.taskId?.trim();
    if (!taskId) {
      throw new TailAgentError('INVALID_TASK_ID', 'taskId is required', 400);
    }
    const existing = this.deps.storage.getLocalTaskPoolEntry(taskId);
    if (!existing) {
      throw new TailAgentError('TASK_NOT_FOUND', `Local task pool entry not found: ${taskId}`, 404);
    }
    const entry = this.decorateEntry(existing);
    const mdPath = this.getTaskMarkdownPath(entry.taskId);
    const markdown = existsSync(mdPath) ? readFileSync(mdPath, 'utf8') : renderTaskMarkdown(entry);
    const liveHeadSha = resolveGitHeadSha(entry.workDir);
    const headDrifted = Boolean(
      entry.workSession.baseCommitSha &&
      liveHeadSha &&
      liveHeadSha !== entry.workSession.baseCommitSha,
    );
    return {
      entry,
      markdown,
      markdownPath: mdPath,
      headDrifted,
      liveHeadSha,
      boardRoomIds: entry.boardRoomIds,
    };
  }
}
