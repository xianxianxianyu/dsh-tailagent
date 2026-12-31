import { randomBytes } from 'node:crypto';
import type { AgyTokenUsage } from './hand/agy-protocol.ts';
import type { HandEvent } from './hand/runner.ts';
import type { PeerId } from './types.ts';

export const LIVE_TAIL_MAX_LINES = 200;
export const LIVE_TAIL_MAX_LINE_CHARS = 500;
export const DEFAULT_TASK_STALE_THRESHOLD_MS = 15 * 60 * 1000;
export const MAX_STEER_HISTORY = 24;

export type TaskLiveTailStream = 'stdout' | 'stderr' | 'tool' | 'steer' | 'system';

export interface TaskLiveTailLine {
  readonly seq: number;
  readonly ts: number;
  readonly stream: TaskLiveTailStream;
  readonly text: string;
}

export interface TaskLiveTailResult {
  readonly taskId: string;
  readonly lines: readonly TaskLiveTailLine[];
  readonly totalLines: number;
  readonly maxLines: number;
  readonly truncated: boolean;
}

export interface TaskUsageMetrics {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly thinkingTokens: number;
  readonly cacheReadTokens: number;
  readonly totalTokens: number;
  readonly cacheHitRatePct: number | null;
}

export interface TaskVerificationEvidence {
  readonly command: string;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
  readonly ok: boolean;
  readonly snippet: string;
  readonly capturedAt: number;
}

export interface TaskSteerEntry {
  readonly steerId: string;
  readonly taskId: string;
  readonly message: string;
  readonly authorHandle: string;
  readonly createdAt: number;
  readonly deliveredAt: number | null;
}

export interface TaskRuntimeTelemetry {
  readonly taskId: string;
  readonly currentActivity: string | null;
  readonly startedAt: number;
  readonly lastActivityAt: number;
  readonly elapsedMs: number;
  readonly silentMs: number;
  readonly isStale: boolean;
  readonly staleThresholdMs: number;
  readonly running: boolean;
  readonly model: string | null;
  readonly peerId: PeerId;
  readonly peerName: string;
  readonly usage: TaskUsageMetrics;
  readonly liveTailCount: number;
  readonly pendingSteers: readonly TaskSteerEntry[];
  readonly recentSteers: readonly TaskSteerEntry[];
  readonly latestVerification: TaskVerificationEvidence | null;
}

export interface TaskProjectionTelemetry {
  readonly currentActivity: string | null;
  readonly startedAt: number;
  readonly lastActivityAt: number;
  readonly elapsedMs: number;
  readonly isStale: boolean;
  readonly model: string | null;
  readonly usage: TaskUsageMetrics;
}

interface MutableTaskTelemetryState {
  readonly taskId: string;
  currentActivity: string | null;
  startedAt: number;
  lastActivityAt: number;
  finishedAt: number | null;
  running: boolean;
  model: string | null;
  peerId: PeerId;
  peerName: string;
  staleThresholdMs: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  tailSeq: number;
  tailLines: TaskLiveTailLine[];
  tailOverflowed: boolean;
  pendingSteers: TaskSteerEntry[];
  recentSteers: TaskSteerEntry[];
  pendingCommandByStep: Map<number, { readonly command: string; readonly startedAt: number }>;
  latestVerification: TaskVerificationEvidence | null;
}

const VERIFICATION_COMMAND_RE =
  /\b(pnpm|npm|yarn|bun|vitest|jest|mocha|pytest|cargo\s+test|go\s+test|node\s+--test|tsc|typecheck|eslint|ruff|mypy|pytest|make\s+test|phpunit|rspec)\b/i;

export function computeCacheHitRatePct(inputTokens: number, cacheReadTokens: number): number | null {
  const safeInput = Number.isFinite(inputTokens) && inputTokens > 0 ? Math.floor(inputTokens) : 0;
  const safeCache = Number.isFinite(cacheReadTokens) && cacheReadTokens > 0 ? Math.floor(cacheReadTokens) : 0;
  const denom = safeInput + safeCache;
  if (denom <= 0) return null;
  return Math.round((safeCache / denom) * 1000) / 10;
}

export function buildTaskUsageMetrics(raw?: Partial<Omit<TaskUsageMetrics, 'cacheHitRatePct'>>): TaskUsageMetrics {
  const inputTokens = Math.max(0, Math.floor(raw?.inputTokens ?? 0));
  const outputTokens = Math.max(0, Math.floor(raw?.outputTokens ?? 0));
  const thinkingTokens = Math.max(0, Math.floor(raw?.thinkingTokens ?? 0));
  const cacheReadTokens = Math.max(0, Math.floor(raw?.cacheReadTokens ?? 0));
  const computedTotal = inputTokens + outputTokens + thinkingTokens + cacheReadTokens;
  const totalTokens = Math.max(computedTotal, Math.floor(raw?.totalTokens ?? 0));
  return {
    inputTokens,
    outputTokens,
    thinkingTokens,
    cacheReadTokens,
    totalTokens,
    cacheHitRatePct: computeCacheHitRatePct(inputTokens, cacheReadTokens),
  };
}

function clipTailLine(raw: string): string {
  const cleaned = raw.replace(/\r$/, '');
  if (cleaned.length <= LIVE_TAIL_MAX_LINE_CHARS) return cleaned;
  return `${cleaned.slice(0, LIVE_TAIL_MAX_LINE_CHARS - 1)}…`;
}

function compactActivityLabel(toolName: string, detail?: string): string {
  const cleanTool = toolName.trim() || 'tool';
  if (!detail?.trim()) return cleanTool;
  const oneLine = detail.replace(/\s+/g, ' ').trim();
  const clipped = oneLine.length > 64 ? `${oneLine.slice(0, 63)}…` : oneLine;
  if (/^(run_command|bash|shell|exec|terminal)$/i.test(cleanTool)) {
    return clipped;
  }
  return `${cleanTool}: ${clipped}`;
}

function isVerificationCommand(toolName: string, detail?: string): boolean {
  if (!detail?.trim()) return false;
  if (/^(run_command|bash|shell|exec|terminal|test)$/i.test(toolName.trim())) {
    return VERIFICATION_COMMAND_RE.test(detail);
  }
  return VERIFICATION_COMMAND_RE.test(detail);
}

export class TaskTelemetryRegistry {
  private readonly states = new Map<string, MutableTaskTelemetryState>();
  private readonly defaultPeerId: PeerId;
  private readonly defaultPeerName: string;
  private readonly defaultStaleThresholdMs: number;
  private readonly now: () => number;

  constructor(options: {
    readonly peerId: PeerId;
    readonly peerName: string;
    readonly staleThresholdMs?: number;
    readonly now?: () => number;
  }) {
    this.defaultPeerId = options.peerId;
    this.defaultPeerName = options.peerName;
    this.defaultStaleThresholdMs = options.staleThresholdMs ?? DEFAULT_TASK_STALE_THRESHOLD_MS;
    this.now = options.now ?? Date.now;
  }

  private ensureState(
    taskId: string,
    defaults?: {
      readonly model?: string | null;
      readonly peerId?: PeerId;
      readonly peerName?: string;
      readonly startedAt?: number;
      readonly running?: boolean;
    },
  ): MutableTaskTelemetryState {
    const cleanId = taskId.trim();
    let state = this.states.get(cleanId);
    if (!state) {
      const ts = defaults?.startedAt ?? this.now();
      state = {
        taskId: cleanId,
        currentActivity: null,
        startedAt: ts,
        lastActivityAt: ts,
        finishedAt: defaults?.running === false ? ts : null,
        running: defaults?.running ?? false,
        model: defaults?.model ?? null,
        peerId: defaults?.peerId ?? this.defaultPeerId,
        peerName: defaults?.peerName ?? this.defaultPeerName,
        staleThresholdMs: this.defaultStaleThresholdMs,
        inputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        tailSeq: 0,
        tailLines: [],
        tailOverflowed: false,
        pendingSteers: [],
        recentSteers: [],
        pendingCommandByStep: new Map(),
        latestVerification: null,
      };
      this.states.set(cleanId, state);
    } else {
      if (defaults?.model !== undefined && defaults.model !== null) state.model = defaults.model;
      if (defaults?.peerId !== undefined) state.peerId = defaults.peerId;
      if (defaults?.peerName !== undefined) state.peerName = defaults.peerName;
    }
    return state;
  }

  startTask(input: {
    readonly taskId: string;
    readonly model?: string | null;
    readonly peerId?: PeerId;
    readonly peerName?: string;
    readonly activity?: string | null;
    readonly startedAt?: number;
  }): TaskRuntimeTelemetry {
    const ts = input.startedAt ?? this.now();
    const state = this.ensureState(input.taskId, {
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.peerId !== undefined ? { peerId: input.peerId } : {}),
      ...(input.peerName !== undefined ? { peerName: input.peerName } : {}),
      startedAt: ts,
      running: true,
    });
    state.running = true;
    state.finishedAt = null;
    if (input.startedAt !== undefined || state.startedAt === 0) {
      state.startedAt = ts;
    }
    state.lastActivityAt = ts;
    if (input.activity !== undefined) {
      state.currentActivity = input.activity;
    }
    if (input.model !== undefined && input.model !== null) {
      state.model = input.model;
    }
    this.appendTailLine(
      input.taskId,
      'system',
      input.activity ? `[start] ${input.activity}` : '[start] Task execution started',
      ts,
    );
    return this.snapshotState(state, ts);
  }

  finishTask(
    taskId: string,
    options?: { readonly status?: string; readonly summary?: string; readonly finishedAt?: number },
  ): TaskRuntimeTelemetry {
    const ts = options?.finishedAt ?? this.now();
    const state = this.ensureState(taskId, { running: false });
    state.running = false;
    state.finishedAt = ts;
    state.lastActivityAt = ts;
    state.pendingCommandByStep.clear();
    if (options?.status) {
      state.currentActivity = options.status;
    }
    const line = options?.summary
      ? `[done:${options.status ?? 'completed'}] ${options.summary.replace(/\s+/g, ' ').trim().slice(0, 220)}`
      : `[done:${options?.status ?? 'completed'}]`;
    this.appendTailLine(taskId, 'system', line, ts);
    return this.snapshotState(state, ts);
  }

  recordActivity(
    taskId: string,
    activity: string,
    options?: {
      readonly stream?: TaskLiveTailStream;
      readonly tailText?: string;
      readonly ts?: number;
      readonly model?: string | null;
    },
  ): TaskRuntimeTelemetry {
    const ts = options?.ts ?? this.now();
    const state = this.ensureState(taskId, {
      ...(options?.model !== undefined ? { model: options.model } : {}),
    });
    state.currentActivity = activity.trim() || state.currentActivity;
    state.lastActivityAt = ts;
    if (options?.model) state.model = options.model;
    const text = options?.tailText ?? activity;
    if (text.trim()) {
      this.appendTailLine(taskId, options?.stream ?? 'system', text, ts);
    }
    return this.snapshotState(state, ts);
  }

  appendTailLine(
    taskId: string,
    stream: TaskLiveTailStream,
    rawText: string,
    ts?: number,
  ): readonly TaskLiveTailLine[] {
    const state = this.ensureState(taskId);
    const stamp = ts ?? this.now();
    const splitLines = rawText.split(/\r?\n/);
    const added: TaskLiveTailLine[] = [];
    for (const part of splitLines) {
      const clipped = clipTailLine(part);
      if (!clipped.trim()) continue;
      state.tailSeq += 1;
      const line: TaskLiveTailLine = {
        seq: state.tailSeq,
        ts: stamp,
        stream,
        text: clipped,
      };
      state.tailLines.push(line);
      added.push(line);
    }
    if (state.tailLines.length > LIVE_TAIL_MAX_LINES) {
      state.tailOverflowed = true;
      state.tailLines = state.tailLines.slice(state.tailLines.length - LIVE_TAIL_MAX_LINES);
    }
    return added;
  }

  recordUsage(
    taskId: string,
    usage: Partial<AgyTokenUsage>,
    mode: 'accumulate' | 'snapshot' = 'accumulate',
  ): TaskUsageMetrics {
    const state = this.ensureState(taskId);
    const inTok = Math.max(0, Math.floor(usage.inputTokens ?? 0));
    const outTok = Math.max(0, Math.floor(usage.outputTokens ?? 0));
    const thinkTok = Math.max(0, Math.floor(usage.thinkingTokens ?? 0));
    const cacheTok = Math.max(0, Math.floor(usage.cacheReadTokens ?? 0));
    const totTok = Math.max(0, Math.floor(usage.totalTokens ?? 0));

    if (mode === 'snapshot') {
      state.inputTokens = Math.max(state.inputTokens, inTok);
      state.outputTokens = Math.max(state.outputTokens, outTok);
      state.thinkingTokens = Math.max(state.thinkingTokens, thinkTok);
      state.cacheReadTokens = Math.max(state.cacheReadTokens, cacheTok);
      state.totalTokens = Math.max(
        state.totalTokens,
        totTok,
        state.inputTokens + state.outputTokens + state.thinkingTokens + state.cacheReadTokens,
      );
    } else {
      state.inputTokens += inTok;
      state.outputTokens += outTok;
      state.thinkingTokens += thinkTok;
      state.cacheReadTokens += cacheTok;
      state.totalTokens += totTok > 0 ? totTok : inTok + outTok + thinkTok + cacheTok;
    }

    return buildTaskUsageMetrics({
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      thinkingTokens: state.thinkingTokens,
      cacheReadTokens: state.cacheReadTokens,
      totalTokens: state.totalTokens,
    });
  }

  recordVerification(taskId: string, evidence: TaskVerificationEvidence): void {
    const state = this.ensureState(taskId);
    state.latestVerification = {
      ...evidence,
      snippet: evidence.snippet.slice(0, 4000),
    };
  }

  recordHandEvent(
    taskId: string,
    event: HandEvent,
    context?: { readonly model?: string | null; readonly ts?: number },
  ): TaskRuntimeTelemetry {
    const ts = context?.ts ?? this.now();
    const state = this.ensureState(taskId, {
      ...(context?.model !== undefined ? { model: context.model } : {}),
      running: true,
    });
    state.lastActivityAt = ts;

    switch (event.kind) {
      case 'init': {
        if (event.model) state.model = event.model;
        state.currentActivity = `Initialized (${event.model ?? state.model ?? 'agent'})`;
        this.appendTailLine(
          taskId,
          'system',
          `[init] session=${event.externalConvId || 'local'}${event.model ? ` model=${event.model}` : ''}`,
          ts,
        );
        break;
      }
      case 'thinking': {
        if (!state.currentActivity) {
          state.currentActivity = 'Thinking…';
        }
        if (event.usage) {
          this.recordUsage(taskId, event.usage, 'accumulate');
        }
        break;
      }
      case 'tool_call': {
        const label = compactActivityLabel(event.toolName, event.detail);
        state.currentActivity = label;
        this.appendTailLine(
          taskId,
          'tool',
          `$ ${event.detail ? `${event.toolName} ${event.detail}` : event.toolName}`,
          ts,
        );
        if (isVerificationCommand(event.toolName, event.detail)) {
          state.pendingCommandByStep.set(event.stepIndex, {
            command: event.detail!.trim(),
            startedAt: ts,
          });
        }
        break;
      }
      case 'tool_result': {
        const pendingCmd = state.pendingCommandByStep.get(event.stepIndex);
        if (pendingCmd) {
          state.pendingCommandByStep.delete(event.stepIndex);
          const durationMs = event.durationMs ?? Math.max(0, ts - pendingCmd.startedAt);
          const snippet = (event.output ?? event.errorMessage ?? '').trim().slice(0, 4000);
          state.latestVerification = {
            command: pendingCmd.command,
            exitCode: event.ok ? 0 : 1,
            durationMs,
            ok: event.ok,
            snippet,
            capturedAt: ts,
          };
        }
        const statusWord = event.ok ? 'ok' : (event.permissionDenied ? 'denied' : 'err');
        const durationPart = event.durationMs !== undefined ? ` (${Math.round(event.durationMs)}ms)` : '';
        const preview = (event.errorMessage ?? event.output ?? '').replace(/\s+/g, ' ').trim().slice(0, 260);
        this.appendTailLine(
          taskId,
          event.ok ? 'stdout' : 'stderr',
          `[${event.toolName}:${statusWord}${durationPart}]${preview ? ` ${preview}` : ''}`,
          ts,
        );
        break;
      }
      case 'text_delta': {
        if (event.text.trim()) {
          this.appendTailLine(taskId, 'stdout', event.text, ts);
        }
        break;
      }
      case 'notice': {
        state.currentActivity = event.detail ? `${event.title}: ${event.detail}`.slice(0, 80) : event.title;
        this.appendTailLine(
          taskId,
          event.isError ? 'stderr' : 'system',
          `[notice] ${event.title}${event.detail ? `: ${event.detail}` : ''}`,
          ts,
        );
        break;
      }
      case 'result': {
        if (event.usage) {
          this.recordUsage(taskId, event.usage, 'snapshot');
        }
        const line = event.status === 'SUCCESS'
          ? `[result:ok] ${event.response.replace(/\s+/g, ' ').trim().slice(0, 220)}`
          : `[result:error] ${(event.error ?? 'failed').replace(/\s+/g, ' ').trim().slice(0, 220)}`;
        this.appendTailLine(taskId, event.status === 'SUCCESS' ? 'system' : 'stderr', line, ts);
        break;
      }
    }

    return this.snapshotState(state, ts);
  }

  enqueueSteer(input: {
    readonly taskId: string;
    readonly message: string;
    readonly authorHandle: string;
    readonly ts?: number;
  }): TaskSteerEntry {
    const cleanMessage = input.message.trim();
    const ts = input.ts ?? this.now();
    const state = this.ensureState(input.taskId);
    const entry: TaskSteerEntry = {
      steerId: `str_${randomBytes(6).toString('hex')}`,
      taskId: state.taskId,
      message: cleanMessage,
      authorHandle: input.authorHandle.trim() || 'owner',
      createdAt: ts,
      deliveredAt: null,
    };
    state.pendingSteers.push(entry);
    state.recentSteers.push(entry);
    if (state.recentSteers.length > MAX_STEER_HISTORY) {
      state.recentSteers = state.recentSteers.slice(state.recentSteers.length - MAX_STEER_HISTORY);
    }
    this.appendTailLine(
      state.taskId,
      'steer',
      `[soft-steer @${entry.authorHandle}] ${cleanMessage}`,
      ts,
    );
    return entry;
  }

  drainPendingSteers(taskId: string, deliveredAt?: number): readonly TaskSteerEntry[] {
    const state = this.states.get(taskId.trim());
    if (!state || state.pendingSteers.length === 0) return [];
    const ts = deliveredAt ?? this.now();
    const delivered = state.pendingSteers.map((item) => ({
      ...item,
      deliveredAt: ts,
    }));
    const deliveredById = new Map(delivered.map((d) => [d.steerId, d]));
    state.recentSteers = state.recentSteers.map((item) => deliveredById.get(item.steerId) ?? item);
    state.pendingSteers = [];
    return delivered;
  }

  getLiveTail(
    taskId: string,
    options?: { readonly sinceSeq?: number; readonly limit?: number },
  ): TaskLiveTailResult {
    const cleanId = taskId.trim();
    const state = this.states.get(cleanId);
    if (!state) {
      return {
        taskId: cleanId,
        lines: [],
        totalLines: 0,
        maxLines: LIVE_TAIL_MAX_LINES,
        truncated: false,
      };
    }
    const sinceSeq = options?.sinceSeq ?? 0;
    const filtered = sinceSeq > 0
      ? state.tailLines.filter((l) => l.seq > sinceSeq)
      : state.tailLines;
    const limit = options?.limit !== undefined && options.limit > 0
      ? Math.min(LIVE_TAIL_MAX_LINES, Math.floor(options.limit))
      : LIVE_TAIL_MAX_LINES;
    const sliced = filtered.length > limit
      ? filtered.slice(filtered.length - limit)
      : filtered;
    return {
      taskId: cleanId,
      lines: sliced,
      totalLines: state.tailSeq,
      maxLines: LIVE_TAIL_MAX_LINES,
      truncated: state.tailOverflowed || filtered.length > limit,
    };
  }

  getTelemetry(taskId: string, nowMs?: number): TaskRuntimeTelemetry | undefined {
    const state = this.states.get(taskId.trim());
    if (!state) return undefined;
    return this.snapshotState(state, nowMs ?? this.now());
  }

  toProjectionTelemetry(taskId: string, nowMs?: number): TaskProjectionTelemetry | undefined {
    const tel = this.getTelemetry(taskId, nowMs);
    if (!tel) return undefined;
    return {
      currentActivity: tel.currentActivity,
      startedAt: tel.startedAt,
      lastActivityAt: tel.lastActivityAt,
      elapsedMs: tel.elapsedMs,
      isStale: tel.isStale,
      model: tel.model,
      usage: tel.usage,
    };
  }

  listTelemetryMap(nowMs?: number): Record<string, TaskRuntimeTelemetry> {
    const ts = nowMs ?? this.now();
    const out: Record<string, TaskRuntimeTelemetry> = {};
    for (const [taskId, state] of this.states) {
      out[taskId] = this.snapshotState(state, ts);
    }
    return out;
  }

  private snapshotState(state: MutableTaskTelemetryState, nowMs: number): TaskRuntimeTelemetry {
    const endRef = state.running ? nowMs : (state.finishedAt ?? state.lastActivityAt);
    const elapsedMs = Math.max(0, endRef - state.startedAt);
    const silentMs = Math.max(0, nowMs - state.lastActivityAt);
    const isStale = state.running && silentMs >= state.staleThresholdMs;
    return {
      taskId: state.taskId,
      currentActivity: state.currentActivity,
      startedAt: state.startedAt,
      lastActivityAt: state.lastActivityAt,
      elapsedMs,
      silentMs,
      isStale,
      staleThresholdMs: state.staleThresholdMs,
      running: state.running,
      model: state.model,
      peerId: state.peerId,
      peerName: state.peerName,
      usage: buildTaskUsageMetrics({
        inputTokens: state.inputTokens,
        outputTokens: state.outputTokens,
        thinkingTokens: state.thinkingTokens,
        cacheReadTokens: state.cacheReadTokens,
        totalTokens: state.totalTokens,
      }),
      liveTailCount: state.tailLines.length,
      pendingSteers: [...state.pendingSteers],
      recentSteers: [...state.recentSteers],
      latestVerification: state.latestVerification,
    };
  }
}

export function formatSteersForPrompt(steers: readonly TaskSteerEntry[]): string {
  if (steers.length === 0) return '';
  const lines = [
    '## Soft Steer Notes (Mid-Flight Guidance)',
    ...steers.map((s) => `- [@${s.authorHandle}] ${s.message}`),
  ];
  return lines.join('\n');
}
