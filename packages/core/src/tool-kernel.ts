import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  BrainPlanArtifact,
  BrainPlanExecutionResult,
  BrainPlanSpec,
  CaseLawRecord,
  CaseLawStatus,
  ContextPointer,
  FleetSnapshot,
  HandSessionRecord,
  HomeWorkspaceMemorySnapshot,
  LocalTaskPoolEntry,
  LocalTaskRunMode,
  LocalTaskRunnerKind,
  PlaybookDetail,
  PlaybookListResult,
  ProjectRecord,
  Room,
  RoomId,
  RoomMessage,
  RoomWorkspaceBindingView,
  StudioWatchKind,
  StudioWatchRecord,
  TaskDetail,
  TaskId,
  TaskMode,
  TaskPlanStepStatus,
  TaskRecord,
  WorkspaceId,
  WorkspaceRecord,
} from './types.ts';
import {
  isLocalTaskRunMode,
  isLocalTaskRunnerKind,
  isRecord,
  isRoomId,
  isStudioWatchKind,
  isTaskId,
  isTaskMode,
  isTaskPlanStepStatus,
  isWorkspaceId,
  TailAgentError,
} from './types.ts';
import { isPlanId, type BrainPlanCallResult, type CreateBrainPlanInput, type ExecuteBrainPlanInput, type PatchPlanSpecInput, type ReviseBrainPlanInput } from './brain-plan.ts';
import { isCaseLawStatus, type RetrievedCaseLawEntry } from './case-law.ts';
import { isContextPointerKind } from './context-envelope.ts';
import { isPathConfinedWithin } from './home-workspace.ts';
import { stripPlanMarkerLines } from './plan-progress.ts';
import { scanWorkspaceSkillsIndex } from './skills-index.ts';
import type { ReadBoardMessagesResult } from './swarm-boards.ts';
import { TailAgentToolKernel, type TailAgentToolDefinition } from './tool-kernel-server.ts';
import type { TaskChangesResult } from './task-delivery.ts';
import type { TaskLiveTailResult } from './task-telemetry.ts';
import type { TaskInspectResult, TaskLookupMatch, TaskRunResult } from './task-pool.ts';

export interface TailAgentToolKernelHost {
  getHomeWorkspacePath(): string;
  listProjects(): readonly ProjectRecord[];
  listWorkspaces(options?: { readonly includeRemoved?: boolean }): readonly WorkspaceRecord[];
  listRoomWorkspaces(roomId: RoomId): readonly RoomWorkspaceBindingView[];
  bindWorkspaceToRoom(input: {
    readonly roomId: RoomId;
    readonly workspaceId?: WorkspaceId;
    readonly path?: string;
    readonly isDefault?: boolean;
  }): Promise<readonly RoomWorkspaceBindingView[]>;
  listRoomTasks(roomId: RoomId): readonly TaskRecord[];
  listAllTasks(): readonly TaskRecord[];
  getTaskDetail(taskId: TaskId): TaskDetail;
  taskLookup(input: {
    readonly taskId?: string;
    readonly workDir?: string;
    readonly branch?: string;
    readonly query?: string;
    readonly includeClosed?: boolean;
  }): readonly TaskLookupMatch[];
  taskInspect(input: { readonly taskId: string }): TaskInspectResult;
  taskRun(input: {
    readonly taskId?: string;
    readonly title?: string;
    readonly workDir: string;
    readonly branch?: string;
    readonly mode: LocalTaskRunMode;
    readonly prompt: string;
    readonly boardRoomId?: RoomId;
    readonly runner?: LocalTaskRunnerKind;
  }): Promise<TaskRunResult>;
  createTaskDraft(input: {
    readonly roomId: RoomId;
    readonly title: string;
    readonly playbookName: string;
    readonly specMarkdown: string;
    readonly workspaceId?: WorkspaceId;
    readonly mode?: TaskMode;
    readonly changeNote?: string;
    readonly authorKind?: 'human' | 'mouth' | 'brain';
  }): TaskDetail;
  reviseTask(input: {
    readonly taskId: TaskId;
    readonly expectedRev: number;
    readonly specMarkdown: string;
    readonly title?: string;
    readonly playbookName?: string;
    readonly workspaceId?: WorkspaceId;
    readonly mode?: TaskMode;
    readonly changeNote?: string;
    readonly authorKind?: 'human' | 'mouth' | 'brain';
  }): { readonly task: TaskRecord; readonly revision: { readonly rev: number } };
  confirmTask(input: { readonly taskId: TaskId; readonly expectedRev: number }): TaskRecord;
  cancelTask(input: { readonly taskId: TaskId }): TaskRecord;
  stopTask(taskId: TaskId): Promise<TaskRecord>;
  getTaskChanges(input: {
    readonly taskId: string;
    readonly maxFileDiffBytes?: number;
    readonly maxTotalDiffBytes?: number;
  }): Promise<TaskChangesResult>;
  getTaskLiveTail(input: {
    readonly taskId: string;
    readonly sinceSeq?: number;
    readonly limit?: number;
  }): Promise<TaskLiveTailResult>;
  steerTask(input: { readonly taskId: string; readonly message: string }): Promise<unknown>;
  updateTaskProgressFromHand(input: {
    readonly taskId: TaskId;
    readonly action: 'set_status' | 'update_step' | 'add_step';
    readonly summary?: string;
    readonly stepId?: string;
    readonly title?: string;
    readonly status?: TaskPlanStepStatus;
    readonly evidence?: string;
  }): { readonly ok: true; readonly rev: number; readonly stepsDone: number; readonly stepsTotal: number };
  listHandSessions(workspaceId?: WorkspaceId): readonly HandSessionRecord[];
  listPlaybooks(options?: { readonly query?: string; readonly refresh?: boolean }): Promise<PlaybookListResult>;
  getPlaybook(name: string, options?: { readonly refresh?: boolean }): Promise<PlaybookDetail>;
  listCaseLaw(input?: { readonly scope?: string; readonly status?: CaseLawStatus }): readonly CaseLawRecord[];
  retrieveCaseLaw(input: {
    readonly repoSlug?: string;
    readonly query: string;
    readonly limit?: number;
    readonly incrementHits?: boolean;
    readonly dedupKey?: string;
  }): readonly RetrievedCaseLawEntry[];
  recordCaseLaw(input: {
    readonly scope?: string;
    readonly trigger: string;
    readonly wrongMove: string;
    readonly ruling: string;
    readonly evidence: string;
    readonly id?: string;
  }): CaseLawRecord;
  updateCaseLawStatus(input: { readonly id: string; readonly status: CaseLawStatus }): CaseLawRecord;
  readHomeWorkspaceMemorySnapshot(roomId: RoomId): HomeWorkspaceMemorySnapshot;
  appendNodeMemory(input: { readonly content: string; readonly section?: string }): { readonly path: string; readonly sizeBytes: number };
  appendRoomMemory(input: { readonly roomId: RoomId; readonly content: string; readonly section?: string }): { readonly path: string; readonly sizeBytes: number };
  writeRoomArtifact(input: { readonly roomId: RoomId; readonly filename: string; readonly content: string }): { readonly path: string; readonly relativePath: string; readonly sizeBytes: number };
  createBrainPlan(input: CreateBrainPlanInput): Promise<BrainPlanCallResult>;
  patchBrainPlanSpec(input: PatchPlanSpecInput): BrainPlanCallResult;
  reviseBrainPlan(input: ReviseBrainPlanInput): Promise<BrainPlanCallResult>;
  getBrainPlan(planId: string): BrainPlanArtifact | null;
  executeBrainPlan(input: ExecuteBrainPlanInput): Promise<BrainPlanExecutionResult>;
  listRooms(): readonly Room[];
  getRoomMessages(roomId: RoomId, options?: { readonly afterSeq?: number; readonly limit?: number }): readonly RoomMessage[];
  createEphemeralBoard(input: {
    readonly members: readonly string[];
    readonly topic: string;
    readonly taskRef?: string;
    readonly traceId?: string;
    readonly callDepth?: number;
    readonly ttlMs?: number;
  }): Room;
  postBoardMessage(input: { readonly roomId: RoomId; readonly to?: string; readonly content: string }): Promise<RoomMessage>;
  readBoardMessages(input: { readonly roomId: RoomId; readonly sinceSeq?: number; readonly limit?: number }): ReadBoardMessagesResult;
  closeEphemeralBoard(input: { readonly roomId: RoomId; readonly summary?: string }): Promise<unknown>;
  getFleetSnapshot(): FleetSnapshot;
  listStudioWatches(): readonly StudioWatchRecord[];
  createStudioWatch(input: {
    readonly kind: StudioWatchKind;
    readonly name: string;
    readonly intervalMs?: number;
    readonly roomId?: RoomId;
    readonly taskId?: string;
    readonly prRef?: string;
    readonly autoFixPrompt?: string;
    readonly maxAttempts?: number;
  }): StudioWatchRecord;
  toggleStudioWatch(watchId: string, paused?: boolean): StudioWatchRecord;
  deleteStudioWatch(watchId: string): { readonly ok: true; readonly watchId: string };
}

function asStr(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function asNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  return Math.max(min, Math.min(max, Math.floor(asNum(v, fallback))));
}

function cleanSum(raw: string | null | undefined, maxLen = 160): string {
  if (!raw) return '';
  const stripped = stripPlanMarkerLines(raw).replace(/\s+/g, ' ').trim();
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 1)}…` : stripped;
}

function pageText(text: string, offsetRaw: unknown, limitRaw: unknown, defaultLimit = 3200): {
  readonly totalChars: number;
  readonly offset: number;
  readonly text: string;
  readonly nextOffset?: number;
} {
  const totalChars = text.length;
  const offset = clampInt(offsetRaw, 0, Math.max(0, totalChars), 0);
  const limit = clampInt(limitRaw, 200, 3600, defaultLimit);
  const slice = text.slice(offset, offset + limit);
  const next = offset + slice.length;
  return {
    totalChars,
    offset,
    text: slice,
    ...(next < totalChars ? { nextOffset: next } : {}),
  };
}

function compactRoomTask(t: TaskRecord, nowMs: number) {
  return {
    id: t.taskId,
    title: t.title.slice(0, 80),
    st: t.status,
    mode: t.mode,
    pb: t.playbookName,
    rev: t.currentRev,
    ...(t.activeHandSessionId ? { hsId: t.activeHandSessionId } : {}),
    ...(t.statusSummary ? { act: cleanSum(t.statusSummary, 100) } : {}),
    ...(t.writeLockHeld ? { lock: true } : {}),
    ageS: Math.max(0, Math.round((nowMs - t.updatedAt) / 1000)),
  };
}

function compactPoolEntry(e: LocalTaskPoolEntry, nowMs: number) {
  return {
    id: e.taskId,
    title: e.title.slice(0, 80),
    st: e.workSession.leaseState,
    mode: e.mode,
    ...(e.branch ? { br: e.branch } : {}),
    turns: e.workSession.turnCount,
    ...(e.lastSummary ? { act: cleanSum(e.lastSummary, 100) } : {}),
    ageS: Math.max(0, Math.round((nowMs - e.updatedAt) / 1000)),
  };
}

function requireRoomId(raw: unknown, fallback?: RoomId): RoomId {
  if (isRoomId(raw)) return raw;
  if (fallback) return fallback;
  throw new TailAgentError('INVALID_ROOM_ID', `Valid roomId required: ${String(raw)}`, 400);
}

export function buildTailAgentToolKernel(
  host: TailAgentToolKernelHost,
  options?: { readonly now?: () => number },
): TailAgentToolKernel {
  const now = options?.now ?? Date.now;
  const kernel = new TailAgentToolKernel();

  const defs: TailAgentToolDefinition[] = [
    {
      name: 'ta_workspace',
      description: 'List/inspect/bind git workspaces & worktrees.',
      roles: ['mouth', 'brain-ro', 'hand-ro', 'hand-rw'],
      parameters: {
        action: { type: 'string', enum: ['list', 'status', 'bind', 'worktree_info'], description: 'Operation.' },
        roomId: { type: 'string', description: 'Optional room ID.' },
        workspaceId: { type: 'string', description: 'Workspace ID.' },
        path: { type: 'string', description: 'Absolute dir path for bind.' },
      },
      required: ['action'],
      maxBytes: 2048,
      async execute(args, ctx) {
        const action = asStr(args.action) || 'list';
        const roomId = isRoomId(args.roomId) ? args.roomId : ctx.roomId;
        const projects = new Map(host.listProjects().map((p) => [p.projectId, p.name]));
        const projectWs = (ws: WorkspaceRecord, def = false) => ({
          id: ws.workspaceId,
          proj: projects.get(ws.projectId) ?? ws.projectId,
          kind: ws.kind,
          br: ws.branch ?? 'detached',
          dirty: ws.dirtyCount,
          ...(ws.taskId ? { taskId: ws.taskId } : {}),
          ...(def ? { def: true } : {}),
        });

        if (action === 'bind') {
          if (ctx.role !== 'mouth') {
            throw new TailAgentError('TOOL_FORBIDDEN', 'Only mouth may bind workspaces', 403);
          }
          const targetRoom = requireRoomId(args.roomId, ctx.roomId);
          const wsId = isWorkspaceId(args.workspaceId) ? args.workspaceId : undefined;
          const wsPath = asStr(args.path) || undefined;
          const bound = await host.bindWorkspaceToRoom({
            roomId: targetRoom,
            ...(wsId ? { workspaceId: wsId } : {}),
            ...(wsPath ? { path: wsPath } : {}),
          });
          return { roomId: targetRoom, ws: bound.map((b) => projectWs(b.workspace, b.isDefault)) };
        }

        if (action === 'worktree_info' || action === 'status') {
          const wsId = asStr(args.workspaceId);
          const all = host.listWorkspaces({ includeRemoved: false });
          const matched = wsId ? all.filter((w) => w.workspaceId === wsId) : all;
          return {
            ws: matched.slice(0, 20).map((w) => ({
              ...projectWs(w),
              path: w.path,
              base: w.baseBranch,
            })),
          };
        }

        if (roomId) {
          const bound = host.listRoomWorkspaces(roomId);
          return {
            roomId,
            ws: bound.map((b) => projectWs(b.workspace, b.isDefault)),
          };
        }
        return {
          ws: host.listWorkspaces({ includeRemoved: false }).slice(0, 24).map((w) => projectWs(w)),
        };
      },
    },

    {
      name: 'ta_task',
      description: 'Unified tasks (tsk_* & lt_*): list/get/diff/tail/draft/revise/steer/cancel/approve/run.',
      roles: ['mouth', 'brain-ro', 'hand-ro'],
      parameters: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'diff', 'tail', 'draft', 'revise', 'steer', 'cancel', 'approve', 'run'],
          description: 'Operation.',
        },
        taskId: { type: 'string', description: 'Task ID (tsk_* or lt_*).' },
        roomId: { type: 'string', description: 'Room ID.' },
        status: { type: 'string', description: 'Optional status filter.' },
        query: { type: 'string', description: 'Optional search query.' },
        workDir: { type: 'string', description: 'Optional absolute workDir.' },
        branch: { type: 'string', description: 'Optional git branch.' },
        title: { type: 'string', description: 'Task title (draft/run).' },
        playbook: { type: 'string', description: 'Playbook slug (draft).' },
        spec: { type: 'string', description: 'Spec markdown (draft/revise).' },
        expectedRev: { type: 'integer', description: 'Expected rev (revise/approve).' },
        mode: { type: 'string', description: 'Task mode.' },
        msg: { type: 'string', description: 'Steer message or prompt.' },
        cursor: { type: 'integer', description: 'Offset or sinceSeq.' },
        limit: { type: 'integer', description: 'Page size (default 12).' },
      },
      required: ['action'],
      maxBytes: 8192,
      async execute(args, ctx) {
        const action = asStr(args.action) || 'list';
        const roomId = isRoomId(args.roomId) ? args.roomId : ctx.roomId;
        const taskIdRaw = asStr(args.taskId);
        const nowMs = now();

        if (action === 'list') {
          const statusFilter = asStr(args.status).toLowerCase();
          const query = asStr(args.query).toLowerCase();
          const limit = clampInt(args.limit, 1, 30, 12);
          const roomTasks = (roomId ? host.listRoomTasks(roomId) : host.listAllTasks()).map((t) => compactRoomTask(t, nowMs));
          const poolMatches = host.taskLookup({
            ...(args.workDir ? { workDir: asStr(args.workDir) } : {}),
            ...(args.branch ? { branch: asStr(args.branch) } : {}),
            ...(query ? { query } : {}),
            includeClosed: false,
          }).map((m) => compactPoolEntry(m.entry, nowMs));
          const seen = new Set<string>(roomTasks.map((t) => t.id));
          let items = [...roomTasks, ...poolMatches.filter((p) => !seen.has(p.id))];
          if (statusFilter) {
            items = items.filter((i) => i.st.toLowerCase() === statusFilter);
          }
          if (query) {
            items = items.filter((i) => `${i.id} ${i.title} ${i.act ?? ''}`.toLowerCase().includes(query));
          }
          const offset = clampInt(args.cursor, 0, items.length, 0);
          const page = items.slice(offset, offset + limit);
          return {
            items: page,
            ...(offset + page.length < items.length ? { next: offset + page.length } : {}),
          };
        }

        if (action === 'get') {
          if (!taskIdRaw) throw new TailAgentError('INVALID_TASK_ID', 'taskId required', 400);
          if (isTaskId(taskIdRaw)) {
            const detail = host.getTaskDetail(taskIdRaw);
            const t = detail.task;
            return {
              id: t.taskId,
              roomId: t.roomId,
              title: t.title,
              st: t.status,
              mode: t.mode,
              pb: t.playbookName,
              rev: t.currentRev,
              ...(t.activeHandSessionId ? { hsId: t.activeHandSessionId } : {}),
              ...(t.statusSummary ? { act: cleanSum(t.statusSummary, 160) } : {}),
              ...(t.summary ? { sum: cleanSum(t.summary, 400) } : {}),
              ...(t.errorMessage ? { err: cleanSum(t.errorMessage, 240) } : {}),
              steps: t.planSteps.slice(0, 12).map((s) => ({ id: s.id, t: s.title.slice(0, 80), st: s.status })),
              spec: detail.revisions.at(-1)?.specMarkdown.slice(0, 1000) ?? '',
            };
          }
          const insp = host.taskInspect({ taskId: taskIdRaw });
          return {
            id: insp.entry.taskId,
            title: insp.entry.title,
            st: insp.entry.workSession.leaseState,
            mode: insp.entry.mode,
            br: insp.entry.branch,
            drift: insp.headDrifted,
            turns: insp.entry.workSession.turnCount,
            sum: cleanSum(insp.entry.lastSummary, 400),
          };
        }

        if (action === 'diff') {
          if (!taskIdRaw) throw new TailAgentError('INVALID_TASK_ID', 'taskId required', 400);
          const changes = await host.getTaskChanges({
            taskId: taskIdRaw,
            maxFileDiffBytes: 2400,
            maxTotalDiffBytes: 5600,
          });
          return {
            stat: `${changes.files.length} files (+${changes.totalAdditions}/-${changes.totalDeletions})`,
            br: changes.branch,
            files: changes.files.slice(0, 20).map((f) => ({
              p: f.path,
              st: f.status,
              add: f.additions,
              del: f.deletions,
              ...(f.diff ? { hunk: f.diff.slice(0, 600) } : {}),
            })),
            trunc: changes.files.length > 20 || changes.truncated,
          };
        }

        if (action === 'tail') {
          if (!taskIdRaw) throw new TailAgentError('INVALID_TASK_ID', 'taskId required', 400);
          const tail = await host.getTaskLiveTail({
            taskId: taskIdRaw,
            sinceSeq: clampInt(args.cursor, 0, 1_000_000, 0),
            limit: clampInt(args.limit, 1, 50, 20),
          });
          return {
            lines: tail.lines.map((l) => `[${l.seq}:${l.stream}] ${l.text.slice(0, 160)}`),
            total: tail.totalLines,
            trunc: tail.truncated,
          };
        }

        if (ctx.role !== 'mouth') {
          throw new TailAgentError('TOOL_FORBIDDEN', `ta_task(${action}) requires mouth role`, 403);
        }

        if (action === 'draft') {
          const targetRoom = requireRoomId(args.roomId, ctx.roomId);
          const wsId = isWorkspaceId(args.workspaceId) ? args.workspaceId : undefined;
          const modeVal = isTaskMode(args.mode) ? args.mode : undefined;
          const created = host.createTaskDraft({
            roomId: targetRoom,
            title: asStr(args.title),
            playbookName: asStr(args.playbook) || 'investigation',
            specMarkdown: asStr(args.spec),
            ...(wsId ? { workspaceId: wsId } : {}),
            ...(modeVal ? { mode: modeVal } : {}),
            authorKind: 'mouth',
          });
          return { id: created.task.taskId, rev: created.task.currentRev, st: created.task.status };
        }

        if (action === 'revise') {
          if (!isTaskId(taskIdRaw)) throw new TailAgentError('INVALID_TASK_ID', 'tsk_* taskId required', 400);
          const res = host.reviseTask({
            taskId: taskIdRaw,
            expectedRev: clampInt(args.expectedRev, 1, 100_000, 1),
            specMarkdown: asStr(args.spec),
            ...(asStr(args.title) ? { title: asStr(args.title) } : {}),
            ...(asStr(args.playbook) ? { playbookName: asStr(args.playbook) } : {}),
            ...(isTaskMode(args.mode) ? { mode: args.mode } : {}),
            authorKind: 'mouth',
          });
          return { id: res.task.taskId, rev: res.revision.rev, st: res.task.status };
        }

        if (action === 'steer') {
          if (!taskIdRaw) throw new TailAgentError('INVALID_TASK_ID', 'taskId required', 400);
          const msg = asStr(args.msg);
          await host.steerTask({ taskId: taskIdRaw, message: msg });
          return { ok: true, id: taskIdRaw };
        }

        if (action === 'cancel') {
          if (!isTaskId(taskIdRaw)) throw new TailAgentError('INVALID_TASK_ID', 'tsk_* taskId required', 400);
          const t = host.cancelTask({ taskId: taskIdRaw });
          return { ok: true, id: t.taskId, st: t.status };
        }

        if (action === 'approve') {
          if (!isTaskId(taskIdRaw)) throw new TailAgentError('INVALID_TASK_ID', 'tsk_* taskId required', 400);
          const detail = host.getTaskDetail(taskIdRaw);
          const rev = args.expectedRev !== undefined ? clampInt(args.expectedRev, 1, 100_000, detail.task.currentRev) : detail.task.currentRev;
          const t = host.confirmTask({ taskId: taskIdRaw, expectedRev: rev });
          return { ok: true, id: t.taskId, st: t.status, rev: t.confirmedRev };
        }

        if (action === 'run') {
          const workDir = asStr(args.workDir);
          const modeRaw = asStr(args.mode) || 'read';
          if (!isLocalTaskRunMode(modeRaw)) {
            throw new TailAgentError('INVALID_TASK_MODE', `Invalid mode: ${modeRaw}`, 400);
          }
          const res = await host.taskRun({
            ...(taskIdRaw ? { taskId: taskIdRaw } : {}),
            ...(asStr(args.title) ? { title: asStr(args.title) } : {}),
            workDir,
            ...(asStr(args.branch) ? { branch: asStr(args.branch) } : {}),
            mode: modeRaw,
            prompt: asStr(args.msg),
            ...(roomId ? { boardRoomId: roomId } : {}),
          });
          if (!res.ok) {
            return { ok: false, code: res.code, id: res.taskId, msg: res.message };
          }
          return {
            ok: true,
            id: res.taskId,
            reused: res.reusedSession,
            dec: res.reuseDecision,
            sum: cleanSum(res.summary, 280),
          };
        }

        throw new TailAgentError('INVALID_ACTION', `Unknown ta_task action: ${action}`, 400);
      },
    },

    {
      name: 'ta_session',
      description: 'List or inspect worker Hand sessions (clean stripped summaries).',
      roles: ['mouth', 'brain-ro'],
      parameters: {
        action: { type: 'string', enum: ['list', 'inspect'], description: 'Operation.' },
        workspaceId: { type: 'string', description: 'Optional workspace filter.' },
        taskId: { type: 'string', description: 'Optional taskId filter.' },
        sessionId: { type: 'string', description: 'Session ID for inspect.' },
        status: { type: 'string', description: 'Optional status filter.' },
        limit: { type: 'integer', description: 'Max sessions (default 12).' },
      },
      required: ['action'],
      maxBytes: 2048,
      execute(args) {
        const action = asStr(args.action) || 'list';
        const wsId = isWorkspaceId(args.workspaceId) ? args.workspaceId : undefined;
        const taskFilter = asStr(args.taskId);
        const stFilter = asStr(args.status).toLowerCase();
        const nowMs = now();
        let list = [...host.listHandSessions(wsId)];
        if (action === 'inspect') {
          const sid = asStr(args.sessionId);
          list = list.filter((s) => s.handSessionId === sid);
        }
        if (taskFilter) list = list.filter((s) => s.taskId === taskFilter);
        if (stFilter) list = list.filter((s) => s.status.toLowerCase() === stFilter);
        const limit = clampInt(args.limit, 1, 24, 12);
        return {
          sessions: list.slice(0, limit).map((s) => ({
            id: s.handSessionId,
            wsId: s.workspaceId,
            ...(s.taskId ? { taskId: s.taskId } : {}),
            role: s.role,
            st: s.status,
            turns: s.turnCount,
            hbAgeS: Math.max(0, Math.round((nowMs - s.lastHeartbeatAt) / 1000)),
            ...(s.lastSummary ? { sum: cleanSum(s.lastSummary, 160) } : {}),
          })),
        };
      },
    },

    {
      name: 'ta_catalog',
      description: 'List or page full playbooks/skills on demand (no silent truncation).',
      roles: ['mouth', 'brain-ro', 'hand-ro', 'hand-rw'],
      parameters: {
        action: { type: 'string', enum: ['list', 'read'], description: 'Operation.' },
        kind: { type: 'string', enum: ['playbook', 'skill'], description: 'Catalog kind.' },
        query: { type: 'string', description: 'Optional filter for list.' },
        slug: { type: 'string', description: 'Playbook or skill slug for read.' },
        offset: { type: 'integer', description: 'Char offset for paging.' },
        limitChars: { type: 'integer', description: 'Chars per page (max 3600).' },
      },
      required: ['action', 'kind'],
      maxBytes: 4096,
      async execute(args, ctx) {
        const action = asStr(args.action) || 'list';
        const kind = asStr(args.kind) === 'skill' ? 'skill' : 'playbook';
        const query = asStr(args.query).toLowerCase();

        if (kind === 'skill') {
          const home = host.getHomeWorkspacePath();
          const idx = scanWorkspaceSkillsIndex(home);
          if (action === 'list') {
            const filtered = query
              ? idx.filter((s) => `${s.slug} ${s.description}`.toLowerCase().includes(query))
              : idx;
            return {
              kind: 'skill',
              items: filtered.slice(0, 32).map((s) => ({ slug: s.slug, sum: s.description.slice(0, 100) })),
            };
          }
          const slug = asStr(args.slug).toLowerCase();
          const match = idx.find((s) => s.slug.toLowerCase() === slug || s.name.toLowerCase() === slug);
          if (!match) throw new TailAgentError('SKILL_NOT_FOUND', `Skill not found: ${slug}`, 404);
          if (!isPathConfinedWithin(join(home, 'skills'), match.filePath) || !existsSync(match.filePath)) {
            throw new TailAgentError('SKILL_NOT_FOUND', `Skill file unavailable: ${slug}`, 404);
          }
          const body = readFileSync(match.filePath, 'utf8');
          return { kind: 'skill', slug: match.slug, ...pageText(body, args.offset, args.limitChars) };
        }

        if (action === 'list') {
          const res = await host.listPlaybooks(query ? { query } : undefined);
          return {
            kind: 'playbook',
            items: res.playbooks.slice(0, 32).map((p) => ({
              slug: p.name,
              cat: p.category,
              mode: p.classification.mutationMode,
              wsPol: p.classification.workspacePolicy,
              sum: p.summary.slice(0, 80),
            })),
          };
        }

        if (ctx.role === 'mouth' && asStr(args.slug) === '') {
          throw new TailAgentError('INVALID_SLUG', 'slug required', 400);
        }
        const detail = await host.getPlaybook(asStr(args.slug));
        return {
          kind: 'playbook',
          slug: detail.name,
          mode: detail.classification.mutationMode,
          wsPol: detail.classification.workspacePolicy,
          ...pageText(detail.markdown, args.offset, args.limitChars),
        };
      },
    },

    {
      name: 'ta_caselaw',
      description: 'Query/list/record/update scoped Case Law rulings (deduped hit count).',
      roles: ['mouth', 'brain-ro', 'hand-ro', 'hand-rw'],
      parameters: {
        action: { type: 'string', enum: ['query', 'list', 'record', 'set_status'], description: 'Operation.' },
        scope: { type: 'string', description: 'global or repoSlug.' },
        q: { type: 'string', description: 'Search query.' },
        id: { type: 'string', description: 'Case ID (CL-001).' },
        status: { type: 'string', enum: ['active', 'promoted', 'archived'], description: 'New status.' },
        trigger: { type: 'string', description: 'Trigger condition.' },
        wrongMove: { type: 'string', description: 'Failure to avoid.' },
        ruling: { type: 'string', description: 'Required action.' },
        evidence: { type: 'string', description: 'Commit/test/incident ref.' },
      },
      required: ['action'],
      maxBytes: 2048,
      execute(args, ctx) {
        const action = asStr(args.action) || 'list';
        const scope = asStr(args.scope) || undefined;
        if (action === 'query') {
          const hits = host.retrieveCaseLaw({
            ...(scope ? { repoSlug: scope } : {}),
            query: asStr(args.q),
            limit: 5,
            incrementHits: ctx.role !== 'mouth',
            ...(ctx.taskId ? { dedupKey: ctx.taskId } : ctx.planId ? { dedupKey: ctx.planId } : {}),
          });
          return {
            cases: hits.map(({ record: c }) => ({
              id: c.id,
              scope: c.scope,
              hits: c.hits,
              ...(c.promotionCandidate ? { promo: true } : {}),
              trig: c.trigger.slice(0, 120),
              ruling: c.ruling.slice(0, 160),
            })),
          };
        }
        if (action === 'list') {
          const st = isCaseLawStatus(args.status) ? args.status : undefined;
          const items = host.listCaseLaw({ ...(scope ? { scope } : {}), ...(st ? { status: st } : {}) });
          return {
            cases: items.slice(0, 16).map((c) => ({
              id: c.id,
              scope: c.scope,
              st: c.status,
              hits: c.hits,
              ...(c.promotionCandidate ? { promo: true } : {}),
              trig: c.trigger.slice(0, 90),
              ruling: c.ruling.slice(0, 110),
            })),
          };
        }
        if (action === 'record') {
          const rec = host.recordCaseLaw({
            ...(scope ? { scope } : {}),
            trigger: asStr(args.trigger),
            wrongMove: asStr(args.wrongMove),
            ruling: asStr(args.ruling),
            evidence: asStr(args.evidence),
            ...(asStr(args.id) ? { id: asStr(args.id) } : {}),
          });
          return { id: rec.id, scope: rec.scope, st: rec.status, hits: rec.hits };
        }
        if (action === 'set_status') {
          if (!isCaseLawStatus(args.status)) {
            throw new TailAgentError('INVALID_CASE_LAW_STATUS', 'Valid status required', 400);
          }
          const updated = host.updateCaseLawStatus({ id: asStr(args.id), status: args.status });
          return { id: updated.id, st: updated.status, hits: updated.hits };
        }
        throw new TailAgentError('INVALID_ACTION', `Unknown ta_caselaw action: ${action}`, 400);
      },
    },

    {
      name: 'ta_memory',
      description: 'Read/save durable node or room memory & write room artifacts.',
      roles: ['mouth', 'brain-ro'],
      parameters: {
        action: { type: 'string', enum: ['read', 'save', 'artifact_write'], description: 'Operation.' },
        scope: { type: 'string', enum: ['room', 'node'], description: 'Target scope.' },
        roomId: { type: 'string', description: 'Room ID.' },
        content: { type: 'string', description: 'Content to save/write.' },
        section: { type: 'string', description: 'Optional heading for save.' },
        filename: { type: 'string', description: 'Relative artifact path.' },
        offset: { type: 'integer', description: 'Char offset for read.' },
        limitChars: { type: 'integer', description: 'Max chars for read.' },
      },
      required: ['action'],
      maxBytes: 3072,
      execute(args, ctx) {
        const action = asStr(args.action) || 'read';
        const roomId = isRoomId(args.roomId) ? args.roomId : ctx.roomId;
        if (action === 'read') {
          const targetRoom = requireRoomId(roomId);
          const snap = host.readHomeWorkspaceMemorySnapshot(targetRoom);
          return pageText(snap.renderedMarkdown, args.offset, args.limitChars, 2400);
        }
        if (ctx.role !== 'mouth') {
          throw new TailAgentError('TOOL_FORBIDDEN', 'Only mouth may write memory/artifacts', 403);
        }
        if (action === 'save') {
          const scope = asStr(args.scope) === 'node' ? 'node' : 'room';
          const content = asStr(args.content);
          const section = asStr(args.section) || undefined;
          const res = scope === 'node'
            ? host.appendNodeMemory({ content, ...(section ? { section } : {}) })
            : host.appendRoomMemory({ roomId: requireRoomId(roomId), content, ...(section ? { section } : {}) });
          return { ok: true, path: res.path, bytes: res.sizeBytes };
        }
        if (action === 'artifact_write') {
          const res = host.writeRoomArtifact({
            roomId: requireRoomId(roomId),
            filename: asStr(args.filename),
            content: typeof args.content === 'string' ? args.content : '',
          });
          return { ok: true, path: res.relativePath, bytes: res.sizeBytes };
        }
        throw new TailAgentError('INVALID_ACTION', `Unknown ta_memory action: ${action}`, 400);
      },
    },

    {
      name: 'ta_brain_plan',
      description: 'Create/spec_patch/revise/get dual-section SHA-256 protected Brain plans.',
      roles: ['mouth'],
      parameters: {
        action: { type: 'string', enum: ['create', 'spec_patch', 'revise', 'get'], description: 'Operation.' },
        roomId: { type: 'string', description: 'Room ID.' },
        planId: { type: 'string', description: 'Plan ID (pln_*).' },
        verbatimUserMessages: { type: 'array', items: { type: 'string' }, description: 'Exact user messages.' },
        targetWorkDir: { type: 'string', description: 'Bound git repo path.' },
        targetRepo: { type: 'string', description: 'Optional repo slug.' },
        mouthChecklist: { type: 'array', items: { type: 'string' }, description: 'Optional checklist.' },
        requestedSkills: { type: 'array', items: { type: 'string' }, description: 'Optional skill slugs.' },
        contextPointers: { type: 'array', items: { type: 'object' }, description: 'Optional path pointers.' },
        specPatch: { type: 'object', description: 'User-facing spec fields only.' },
        revisionRequest: { type: 'string', description: 'Constraint change for Brain revise.' },
      },
      required: ['action'],
      maxBytes: 3072,
      async execute(args, ctx) {
        const action = asStr(args.action);
        const roomId = isRoomId(args.roomId) ? args.roomId : ctx.roomId;
        const compactPlan = (res: BrainPlanCallResult) => ({
          planId: res.artifact.planId,
          rev: res.artifact.revision,
          hash10: res.artifact.planHash.slice(0, 10),
          place: {
            act: res.artifact.plan.placement.action,
            ...(res.artifact.plan.placement.taskId ? { taskId: res.artifact.plan.placement.taskId } : {}),
            reason: res.artifact.plan.placement.reason.slice(0, 120),
          },
          cardMd: res.formattedMarkdown,
        });

        if (action === 'get') {
          const pid = asStr(args.planId);
          if (!isPlanId(pid)) throw new TailAgentError('INVALID_PLAN_ID', 'Valid planId required', 400);
          const a = host.getBrainPlan(pid);
          if (!a) throw new TailAgentError('PLAN_NOT_FOUND', `Plan not found: ${pid}`, 404);
          return {
            planId: a.planId,
            rev: a.revision,
            st: a.status,
            hash10: a.planHash.slice(0, 10),
            place: { act: a.plan.placement.action, ...(a.plan.placement.taskId ? { taskId: a.plan.placement.taskId } : {}) },
            title: a.spec.title,
          };
        }

        if (action === 'create') {
          const verbatim = Array.isArray(args.verbatimUserMessages)
            ? args.verbatimUserMessages.filter((x): x is string => typeof x === 'string')
            : [];
          const pointers: ContextPointer[] = [];
          if (Array.isArray(args.contextPointers)) {
            for (const p of args.contextPointers) {
              if (isRecord(p) && isContextPointerKind(p.kind) && typeof p.path === 'string') {
                pointers.push({ kind: p.kind, path: p.path, ...(typeof p.note === 'string' ? { note: p.note } : {}) });
              }
            }
          }
          const res = await host.createBrainPlan({
            ...(roomId ? { roomId } : {}),
            envelope: {
              verbatimUserMessages: verbatim,
              targetWorkDir: asStr(args.targetWorkDir),
              ...(asStr(args.targetRepo) ? { targetRepo: asStr(args.targetRepo) } : {}),
              ...(Array.isArray(args.mouthChecklist) ? { mouthChecklist: args.mouthChecklist.filter((x): x is string => typeof x === 'string') } : {}),
              ...(Array.isArray(args.requestedSkills) ? { requestedSkills: args.requestedSkills.filter((x): x is string => typeof x === 'string') } : {}),
              ...(pointers.length > 0 ? { contextPointers: pointers } : {}),
            },
          });
          return compactPlan(res);
        }

        if (action === 'spec_patch') {
          const pid = asStr(args.planId);
          if (!isPlanId(pid)) throw new TailAgentError('INVALID_PLAN_ID', 'Valid planId required', 400);
          const patch = isRecord(args.specPatch) ? (args.specPatch as Partial<BrainPlanSpec>) : {};
          return compactPlan(host.patchBrainPlanSpec({ planId: pid, specPatch: patch }));
        }

        if (action === 'revise') {
          const pid = asStr(args.planId);
          if (!isPlanId(pid)) throw new TailAgentError('INVALID_PLAN_ID', 'Valid planId required', 400);
          const res = await host.reviseBrainPlan({
            planId: pid,
            revisionRequest: asStr(args.revisionRequest),
            ...(Array.isArray(args.verbatimUserMessages)
              ? { additionalVerbatimMessages: args.verbatimUserMessages.filter((x): x is string => typeof x === 'string') }
              : {}),
          });
          return compactPlan(res);
        }

        throw new TailAgentError('INVALID_ACTION', `Unknown ta_brain_plan action: ${action}`, 400);
      },
    },

    {
      name: 'ta_plan_execute',
      description: 'Execute a confirmed Brain plan deterministically (verifies planHash).',
      roles: ['mouth'],
      parameters: {
        planId: { type: 'string', description: 'Plan ID (pln_*).' },
        mode: { type: 'string', enum: ['read', 'write', 'blind-review'], description: 'Optional mode override.' },
        runner: { type: 'string', enum: ['auto', 'agy-dir', 'agy-acp', 'dsh'], description: 'Optional runner.' },
        roomId: { type: 'string', description: 'Optional board roomId.' },
      },
      required: ['planId'],
      maxBytes: 1024,
      async execute(args) {
        const pid = asStr(args.planId);
        if (!isPlanId(pid)) throw new TailAgentError('INVALID_PLAN_ID', 'Valid planId required', 400);
        const modeVal = isLocalTaskRunMode(args.mode) ? args.mode : undefined;
        const runnerVal = isLocalTaskRunnerKind(args.runner) ? args.runner : undefined;
        const res = await host.executeBrainPlan({
          planId: pid,
          ...(modeVal ? { mode: modeVal } : {}),
          ...(runnerVal ? { runner: runnerVal } : {}),
          ...(isRoomId(args.roomId) ? { boardRoomId: args.roomId } : {}),
        });
        return {
          planId: res.planId,
          taskId: res.taskId,
          outcome: res.placementOutcome,
          reused: res.reusedSession,
          ...(res.auditNote ? { note: res.auditNote.slice(0, 140) } : {}),
          sum: cleanSum(res.summary, 220),
        };
      },
    },

    {
      name: 'ta_room',
      description: 'Read room history/list or manage background swarm boards.',
      roles: ['mouth'],
      parameters: {
        action: { type: 'string', enum: ['list', 'read', 'board_create', 'board_post', 'board_read', 'board_close'], description: 'Operation.' },
        roomId: { type: 'string', description: 'Room or board ID.' },
        sinceSeq: { type: 'integer', description: 'Messages after seq.' },
        limit: { type: 'integer', description: 'Max messages (default 15).' },
        members: { type: 'array', items: { type: 'string' }, description: 'Peer handles for board_create.' },
        topic: { type: 'string', description: 'Board topic.' },
        to: { type: 'string', description: 'Target handle or all.' },
        content: { type: 'string', description: 'Message content or close summary.' },
        callDepth: { type: 'integer', description: 'Swarm call depth (<3).' },
      },
      required: ['action'],
      maxBytes: 3072,
      async execute(args, ctx) {
        const action = asStr(args.action) || 'read';
        const roomId = isRoomId(args.roomId) ? args.roomId : ctx.roomId;
        if (action === 'list') {
          return {
            rooms: host.listRooms().slice(0, 20).map((r) => ({
              id: r.roomId,
              name: r.name,
              kind: r.roomKind,
              seq: r.nextSeq - 1,
            })),
          };
        }
        if (action === 'read') {
          const target = requireRoomId(roomId);
          const sinceSeq = clampInt(args.sinceSeq, 0, 1_000_000, 0);
          const limit = clampInt(args.limit, 1, 30, 15);
          const msgs = host.getRoomMessages(target, { afterSeq: sinceSeq, limit });
          return {
            msgs: msgs.map((m) => ({
              seq: m.seq,
              who: `${m.senderKind}:${m.senderHandle}`,
              txt: m.content.slice(0, 220),
              ...(m.attachments?.length ? { att: m.attachments.length } : {}),
            })),
            ...(msgs.length > 0 ? { nextSeq: msgs.at(-1)!.seq } : {}),
          };
        }
        if (action === 'board_create') {
          const members = Array.isArray(args.members) ? args.members.filter((m): m is string => typeof m === 'string') : [];
          const board = host.createEphemeralBoard({
            members,
            topic: asStr(args.topic),
            ...(typeof args.callDepth === 'number' ? { callDepth: args.callDepth } : {}),
          });
          return { boardId: board.roomId, topic: board.name, state: board.boardState };
        }
        if (action === 'board_post') {
          const msg = await host.postBoardMessage({
            roomId: requireRoomId(roomId),
            ...(asStr(args.to) ? { to: asStr(args.to) } : {}),
            content: asStr(args.content),
          });
          return { ok: true, seq: msg.seq };
        }
        if (action === 'board_read') {
          const res = host.readBoardMessages({
            roomId: requireRoomId(roomId),
            ...(typeof args.sinceSeq === 'number' ? { sinceSeq: args.sinceSeq } : {}),
            limit: clampInt(args.limit, 1, 30, 15),
          });
          return {
            msgs: res.messages.map((m) => ({ seq: m.seq, who: m.senderHandle, txt: m.content.slice(0, 200) })),
            nextSeq: res.nextSeq,
          };
        }
        if (action === 'board_close') {
          await host.closeEphemeralBoard({
            roomId: requireRoomId(roomId),
            ...(asStr(args.content) ? { summary: asStr(args.content) } : {}),
          });
          return { ok: true };
        }
        throw new TailAgentError('INVALID_ACTION', `Unknown ta_room action: ${action}`, 400);
      },
    },

    {
      name: 'ta_fleet_watch',
      description: 'Read fleet status or manage PR/task watches.',
      roles: ['mouth'],
      parameters: {
        action: { type: 'string', enum: ['fleet', 'watch_list', 'watch_create', 'watch_pause', 'watch_delete'], description: 'Operation.' },
        watchId: { type: 'string', description: 'Watch ID.' },
        kind: { type: 'string', enum: ['pr_ci', 'task_finish', 'schedule'], description: 'Watch kind.' },
        name: { type: 'string', description: 'Watch name.' },
        target: { type: 'string', description: 'PR ref or task ID.' },
        paused: { type: 'boolean', description: 'Pause toggle.' },
      },
      required: ['action'],
      maxBytes: 2048,
      execute(args, ctx) {
        const action = asStr(args.action) || 'fleet';
        if (action === 'fleet') {
          const snap = host.getFleetSnapshot();
          return {
            nodes: snap.nodes.slice(0, 12).map((n) => ({
              id: n.peerId.slice(0, 12),
              name: n.displayName,
              on: n.online,
              run: n.taskCounts.running,
              gc: n.pendingGcCount ?? 0,
            })),
          };
        }
        if (action === 'watch_list') {
          return {
            watches: host.listStudioWatches().slice(0, 20).map((w) => ({
              id: w.watchId,
              kind: w.kind,
              name: w.name,
              st: w.status,
              paused: w.status === 'paused',
            })),
          };
        }
        if (action === 'watch_create') {
          const kind: StudioWatchKind = isStudioWatchKind(args.kind) ? args.kind : 'task_finish';
          const target = asStr(args.target);
          const w = host.createStudioWatch({
            kind,
            name: asStr(args.name),
            ...(kind === 'task_finish' && target ? { taskId: target } : {}),
            ...(kind === 'pr_ci' && target ? { prRef: target } : {}),
            ...(ctx.roomId ? { roomId: ctx.roomId } : {}),
          });
          return { id: w.watchId, st: w.status };
        }
        if (action === 'watch_pause') {
          const w = host.toggleStudioWatch(asStr(args.watchId), args.paused !== false);
          return { id: w.watchId, paused: w.status === 'paused' };
        }
        if (action === 'watch_delete') {
          return host.deleteStudioWatch(asStr(args.watchId));
        }
        throw new TailAgentError('INVALID_ACTION', `Unknown ta_fleet_watch action: ${action}`, 400);
      },
    },

    {
      name: 'ta_hand_progress',
      description: 'Hand-only structured progress & plan step reporter.',
      roles: ['hand-ro', 'hand-rw'],
      parameters: {
        action: { type: 'string', enum: ['set_status', 'update_step', 'add_step'], description: 'Progress operation.' },
        taskId: { type: 'string', description: 'Optional taskId override.' },
        summary: { type: 'string', description: 'Short status summary.' },
        stepId: { type: 'string', description: 'Plan step ID.' },
        title: { type: 'string', description: 'Step title (add_step).' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'blocked', 'skipped'], description: 'Step status.' },
        evidence: { type: 'string', description: 'Concise proof.' },
      },
      required: ['action'],
      maxBytes: 512,
      execute(args, ctx) {
        const rawTid = asStr(args.taskId) || ctx.taskId;
        if (!isTaskId(rawTid)) {
          throw new TailAgentError('INVALID_TASK_ID', 'Valid tsk_* taskId required', 400);
        }
        const action = asStr(args.action);
        if (action !== 'set_status' && action !== 'update_step' && action !== 'add_step') {
          throw new TailAgentError('INVALID_ACTION', `Unknown ta_hand_progress action: ${action}`, 400);
        }
        const stVal = isTaskPlanStepStatus(args.status) ? args.status : undefined;
        return host.updateTaskProgressFromHand({
          taskId: rawTid,
          action,
          ...(asStr(args.summary) ? { summary: asStr(args.summary) } : {}),
          ...(asStr(args.stepId) ? { stepId: asStr(args.stepId) } : {}),
          ...(asStr(args.title) ? { title: asStr(args.title) } : {}),
          ...(stVal ? { status: stVal } : {}),
          ...(asStr(args.evidence) ? { evidence: asStr(args.evidence) } : {}),
        });
      },
    },
  ];

  for (const def of defs) {
    kernel.register(def);
  }
  return kernel;
}
