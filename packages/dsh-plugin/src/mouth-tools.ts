import type { Context } from '@deepseek-ai/cordis';
import { HarnessError } from '@deepseek-ai/dsh-error';
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  isLocalTaskRunMode,
  isLocalTaskRunnerKind,
  isPeerId,
  isRecord,
  isRoomId,
  isTaskId,
  isTaskMode,
  isWorkspaceId,
  TailAgentError,
  type BoardCallStackFrame,
  type TailAgentNode,
} from '@tailagent/core';

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function toJsonValue(value: unknown): JsonValue {
  const serialized: unknown = JSON.parse(JSON.stringify(value));
  return serialized as JsonValue;
}

class MouthToolError extends HarnessError {
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, code, options);
  }
}

function rethrowMouthToolError(err: unknown): never {
  if (err instanceof TailAgentError) {
    throw new MouthToolError(err.code, err.message, { cause: err });
  }
  if (err instanceof HarnessError) {
    throw err;
  }
  throw new MouthToolError('TAILAGENT_ERROR', err instanceof Error ? err.message : String(err), {
    cause: err instanceof Error ? err : undefined,
  });
}

export function registerMouthTools(ctx: Context, node: TailAgentNode): () => void {
  const disposers = [
    ctx.tools.register(
      defineTool({
        name: 'tailagent_playbook_list',
        description: 'List local moyu playbooks with mutation mode, workspace policy (reuse-main / new-worktree / two-phase), and session policy. Zero-copy read from local moyu CLI.',
        host: 'independent',
        parameters: {
          query: { type: 'string', description: 'Optional case-insensitive filter across playbook name, title, category, or summary.' },
          refresh: { type: 'boolean', description: 'Set true to bypass the short TTL cache.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            return toJsonValue(
              await node.listPlaybooks({
                ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim() } : {}),
                ...(args.refresh === true ? { refresh: true } : {}),
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_playbook_get',
        description: 'Load full instructions and classification for a specific local moyu playbook by name.',
        host: 'independent',
        parameters: {
          name: { type: 'string', required: true, description: 'Playbook slug name, e.g. investigation, bug-fix, feature.' },
          refresh: { type: 'boolean', description: 'Set true to bypass the TTL cache.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            return toJsonValue(
              await node.getPlaybook(args.name, {
                ...(args.refresh === true ? { refresh: true } : {}),
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_workspace_list',
        description: 'List local registered Git projects and workspaces (main + worktrees), and optionally the workspaces bound to a specific Room.',
        host: 'independent',
        parameters: {
          roomId: { type: 'string', description: 'Optional Room ID to include room-bound workspaces.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (args.roomId !== undefined) {
              if (!isRoomId(args.roomId)) {
                throw new MouthToolError('INVALID_ROOM_ID', `Invalid roomId: ${args.roomId}`);
              }
              return toJsonValue({
                roomId: args.roomId,
                roomWorkspaces: node.listRoomWorkspaces(args.roomId),
                allWorkspaces: node.listWorkspaces(),
              });
            }
            return toJsonValue({
              projects: node.listProjects(),
              workspaces: node.listWorkspaces(),
            });
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_task_draft',
        description: 'Create a new Task Markdown draft (rev 1) in the Room Task Panel. Follow the two-stage rule: specify Goal, Playbook, Target Project/Workspace, Acceptance Criteria, and Constraints without fabricating code paths or symbols.',
        host: 'independent',
        parameters: {
          roomId: { type: 'string', required: true, description: 'Room ID where the Task Panel lives.' },
          title: { type: 'string', required: true, description: 'Concise task title (1-160 chars).' },
          playbookName: { type: 'string', required: true, description: 'Matched moyu playbook name (e.g. investigation, bug-fix, feature).' },
          specMarkdown: { type: 'string', required: true, description: 'Structured Task Markdown specification.' },
          workspaceId: { type: 'string', description: 'Optional target Workspace ID (defaults to room default workspace).' },
          mode: { type: 'string', enum: ['read_only', 'write', 'verify_only', 'maintenance'], description: 'Optional explicit task mode override.' },
          changeNote: { type: 'string', description: 'Optional short summary for rev 1.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isRoomId(args.roomId)) {
              throw new MouthToolError('INVALID_ROOM_ID', `Invalid roomId: ${args.roomId}`);
            }
            if (args.workspaceId !== undefined && !isWorkspaceId(args.workspaceId)) {
              throw new MouthToolError('INVALID_WORKSPACE_ID', `Invalid workspaceId: ${args.workspaceId}`);
            }
            if (args.mode !== undefined && !isTaskMode(args.mode)) {
              throw new MouthToolError('INVALID_TASK_MODE', `Invalid task mode: ${args.mode}`);
            }
            return toJsonValue(
              node.createTaskDraft({
                roomId: args.roomId,
                title: args.title,
                playbookName: args.playbookName,
                specMarkdown: args.specMarkdown,
                ...(args.workspaceId !== undefined ? { workspaceId: args.workspaceId } : {}),
                ...(args.mode !== undefined ? { mode: args.mode } : {}),
                ...(args.changeNote !== undefined ? { changeNote: args.changeNote } : {}),
                authorKind: 'mouth',
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_task_revise',
        description: 'Revise an existing Task Markdown draft using optimistic CAS locking (expectedRev) to create rev N+1 without overwriting concurrent human edits.',
        host: 'independent',
        parameters: {
          taskId: { type: 'string', required: true, description: 'Task ID to revise.' },
          expectedRev: { type: 'integer', required: true, description: 'Current revision number you read before revising.' },
          specMarkdown: { type: 'string', required: true, description: 'Updated complete Task Markdown specification.' },
          title: { type: 'string', description: 'Optional updated task title.' },
          playbookName: { type: 'string', description: 'Optional updated playbook name.' },
          workspaceId: { type: 'string', description: 'Optional updated target Workspace ID.' },
          mode: { type: 'string', enum: ['read_only', 'write', 'verify_only', 'maintenance'], description: 'Optional updated task mode.' },
          changeNote: { type: 'string', description: 'Concise summary of what changed in this revision.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isTaskId(args.taskId)) {
              throw new MouthToolError('INVALID_TASK_ID', `Invalid taskId: ${args.taskId}`);
            }
            if (args.workspaceId !== undefined && !isWorkspaceId(args.workspaceId)) {
              throw new MouthToolError('INVALID_WORKSPACE_ID', `Invalid workspaceId: ${args.workspaceId}`);
            }
            if (args.mode !== undefined && !isTaskMode(args.mode)) {
              throw new MouthToolError('INVALID_TASK_MODE', `Invalid task mode: ${args.mode}`);
            }
            return toJsonValue(
              node.reviseTask({
                taskId: args.taskId,
                expectedRev: args.expectedRev,
                specMarkdown: args.specMarkdown,
                ...(args.title !== undefined ? { title: args.title } : {}),
                ...(args.playbookName !== undefined ? { playbookName: args.playbookName } : {}),
                ...(args.workspaceId !== undefined ? { workspaceId: args.workspaceId } : {}),
                ...(args.mode !== undefined ? { mode: args.mode } : {}),
                ...(args.changeNote !== undefined ? { changeNote: args.changeNote } : {}),
                authorKind: 'mouth',
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_task_dispatch',
        description: 'Submit an explicitly human-confirmed task revision to the Brain execution queue. Rejects unconfirmed drafts with TASK_NOT_CONFIRMED.',
        host: 'independent',
        parameters: {
          taskId: { type: 'string', required: true, description: 'Task ID that the human has already confirmed in the Task Panel.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isTaskId(args.taskId)) {
              throw new MouthToolError('INVALID_TASK_ID', `Invalid taskId: ${args.taskId}`);
            }
            const detail = node.getTaskDetail(args.taskId);
            const task = detail.task;
            if (
              task.confirmedRev === null ||
              task.confirmedRev !== task.currentRev ||
              (task.status !== 'queued' && task.status !== 'dispatching' && task.status !== 'running')
            ) {
              throw new TailAgentError(
                'TASK_NOT_CONFIRMED',
                `Task ${task.taskId} rev ${task.currentRev} has not been explicitly confirmed by the human in the Task Panel yet.`,
                409,
              );
            }
            if (task.status === 'queued' && node.isBrainAutoDispatchEnabled()) {
              void node.runTask(task.taskId).catch(() => {});
            }
            return toJsonValue({
              status: task.status,
              task,
              note: 'Dispatched to Brain scheduler',
            });
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_memory_read',
        description: 'Read local TailAgent Home Workspace instructions (AGENTS.md), node memory (memory/node.md), room memory (MEMORY.md), workspace skills index, and list of room artifacts.',
        host: 'independent',
        parameters: {
          roomId: { type: 'string', required: true, description: 'Room ID to inspect memory and artifacts for.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isRoomId(args.roomId)) {
              throw new MouthToolError('INVALID_ROOM_ID', `Invalid roomId: ${args.roomId}`);
            }
            return toJsonValue(node.readHomeWorkspaceMemorySnapshot(args.roomId));
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_memory_save',
        description: 'Persist a concise durable fact to room MEMORY.md (scope="room") or node memory/node.md (scope="node"). Never stores API keys, tokens, or private keys.',
        host: 'independent',
        parameters: {
          scope: { type: 'string', required: true, enum: ['room', 'node'], description: 'Target memory scope: "room" or "node".' },
          roomId: { type: 'string', description: 'Required when scope is "room".' },
          content: { type: 'string', required: true, description: 'Concise Markdown fact or decision to append.' },
          section: { type: 'string', description: 'Optional Markdown section heading.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (args.scope === 'node') {
              return toJsonValue(
                node.appendNodeMemory({
                  content: args.content,
                  ...(typeof args.section === 'string' && args.section.trim() ? { section: args.section.trim() } : {}),
                }),
              );
            }
            if (!isRoomId(args.roomId)) {
              throw new MouthToolError('INVALID_ROOM_ID', `Valid roomId is required when scope="room": ${String(args.roomId)}`);
            }
            return toJsonValue(
              node.appendRoomMemory({
                roomId: args.roomId,
                content: args.content,
                ...(typeof args.section === 'string' && args.section.trim() ? { section: args.section.trim() } : {}),
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_artifact_write',
        description: 'Write a Markdown deliverable, research brief, or spec into the room artifacts/ directory inside the TailAgent Home Workspace. Enforces strict path confinement and rejects secrets.',
        host: 'independent',
        parameters: {
          roomId: { type: 'string', required: true, description: 'Room ID owning the artifacts/ folder.' },
          filename: { type: 'string', required: true, description: 'Relative path inside room artifacts/, e.g. "design-brief.md" or "reports/audit.md".' },
          content: { type: 'string', required: true, description: 'Markdown content to write.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isRoomId(args.roomId)) {
              throw new MouthToolError('INVALID_ROOM_ID', `Invalid roomId: ${args.roomId}`);
            }
            return toJsonValue(
              node.writeRoomArtifact({
                roomId: args.roomId,
                filename: args.filename,
                content: args.content,
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    // === 4 Symmetric Ephemeral Message Board Primitives ===
    ctx.tools.register(
      defineTool({
        name: 'tailagent_board_create',
        description: 'Create a background Ephemeral Agent Message Board for multi-machine peer collaboration (hard guards: callDepth < 3, cycle detection, <= 5 active boards).',
        host: 'independent',
        parameters: {
          members: { type: 'array', items: { type: 'string' }, required: true, description: 'Target peer handles or peerIds to collaborate with (local node is always included).' },
          topic: { type: 'string', required: true, description: 'Concise board topic describing the collaboration goal.' },
          taskRef: { type: 'string', description: 'Optional local taskId or logical reference linked to this board.' },
          traceId: { type: 'string', description: 'Optional correlation trace ID.' },
          callDepth: { type: 'integer', description: 'Current swarm call depth (rejected if >= 3).' },
          callStack: { type: 'array', items: { type: 'json' }, description: 'Upstream call stack frames [{ peerId, taskRef? }] for cycle protection.' },
          ttlMs: { type: 'integer', description: 'Optional idle TTL in ms (default 2 hours).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            const members = Array.isArray(args.members)
              ? args.members.filter((m): m is string => typeof m === 'string')
              : [];
            const callStack: BoardCallStackFrame[] = [];
            if (Array.isArray(args.callStack)) {
              for (const raw of args.callStack) {
                if (isRecord(raw) && isPeerId(raw.peerId)) {
                  callStack.push({
                    peerId: raw.peerId,
                    ...(typeof raw.taskRef === 'string' && raw.taskRef ? { taskRef: raw.taskRef } : {}),
                    ...(isRoomId(raw.boardRoomId) ? { boardRoomId: raw.boardRoomId } : {}),
                  });
                }
              }
            }
            const topic = typeof args.topic === 'string' ? args.topic : String(args.topic ?? '');
            return toJsonValue(
              node.createEphemeralBoard({
                members,
                topic,
                ...(typeof args.taskRef === 'string' && args.taskRef.trim() ? { taskRef: args.taskRef.trim() } : {}),
                ...(typeof args.traceId === 'string' && args.traceId.trim() ? { traceId: args.traceId.trim() } : {}),
                ...(typeof args.callDepth === 'number' ? { callDepth: args.callDepth } : {}),
                ...(callStack.length > 0 ? { callStack } : {}),
                ...(typeof args.ttlMs === 'number' ? { ttlMs: args.ttlMs } : {}),
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_board_post',
        description: 'Post a targeted message to an open Ephemeral Agent Message Board (`to` = peer @handle or "all") with hop circuit-breaker and incremental delta wake.',
        host: 'independent',
        parameters: {
          roomId: { type: 'string', required: true, description: 'Ephemeral board roomId.' },
          to: { type: 'string', description: 'Target peer handle (e.g. "@mac-mini") or "all" board members.' },
          content: { type: 'string', required: true, description: 'Concise structured collaboration message.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isRoomId(args.roomId)) {
              throw new MouthToolError('INVALID_ROOM_ID', `Invalid board roomId: ${args.roomId}`);
            }
            return toJsonValue(
              await node.postBoardMessage({
                roomId: args.roomId,
                ...(typeof args.to === 'string' && args.to.trim() ? { to: args.to.trim() } : {}),
                content: args.content,
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_board_read',
        description: 'Cursor-based bounded incremental read of an Ephemeral Agent Message Board (default limit 20, max 50).',
        host: 'independent',
        parameters: {
          roomId: { type: 'string', required: true, description: 'Ephemeral board roomId.' },
          sinceSeq: { type: 'integer', description: 'Read messages strictly after this sequence number (default 0).' },
          limit: { type: 'integer', description: 'Max messages to return (1-50, default 20).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isRoomId(args.roomId)) {
              throw new MouthToolError('INVALID_ROOM_ID', `Invalid board roomId: ${args.roomId}`);
            }
            return toJsonValue(
              node.readBoardMessages({
                roomId: args.roomId,
                ...(typeof args.sinceSeq === 'number' ? { sinceSeq: args.sinceSeq } : {}),
                ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_board_close',
        description: 'Archive an Ephemeral Agent Message Board with a concise summary (checks initiator authority and blocks with ERR_TASKS_IN_FLIGHT if linked tasks are still busy unless force=true). Never deletes local Task Pool entries.',
        host: 'independent',
        parameters: {
          roomId: { type: 'string', required: true, description: 'Ephemeral board roomId.' },
          summary: { type: 'string', required: true, description: 'Concise archival summary written to Home Workspace room memory.' },
          force: { type: 'boolean', description: 'Optional same-account force override.' },
          postToPrimary: { type: 'boolean', description: 'Set true to post a concise completion notice back to Primary Chat.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isRoomId(args.roomId)) {
              throw new MouthToolError('INVALID_ROOM_ID', `Invalid board roomId: ${args.roomId}`);
            }
            return toJsonValue(
              await node.closeEphemeralBoard({
                roomId: args.roomId,
                summary: args.summary,
                ...(args.force === true ? { force: true } : {}),
                ...(args.postToPrimary === true ? { postToPrimary: true } : {}),
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    // === 3 Symmetric Decoupled Local Task Pool Primitives ===
    ctx.tools.register(
      defineTool({
        name: 'tailagent_task_lookup',
        description: 'Look up existing local Task Pool entries in <home>/tasks/index.json & SQLite (L1 exact taskId or workDir+branch; L2 keyword ranking) with live git HEAD drift and workSession lease state.',
        host: 'independent',
        parameters: {
          taskId: { type: 'string', description: 'Exact local taskId to look up (L1).' },
          workDir: { type: 'string', description: 'Absolute repository/worktree path (L1).' },
          branch: { type: 'string', description: 'Optional branch filter when workDir is set.' },
          query: { type: 'string', description: 'Keyword search across title, workDir, branch, and summary (L2).' },
          includeClosed: { type: 'boolean', description: 'Include closed tasks (default false).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            return toJsonValue(
              node.taskLookup({
                ...(typeof args.taskId === 'string' && args.taskId.trim() ? { taskId: args.taskId.trim() } : {}),
                ...(typeof args.workDir === 'string' && args.workDir.trim() ? { workDir: args.workDir.trim() } : {}),
                ...(typeof args.branch === 'string' && args.branch.trim() ? { branch: args.branch.trim() } : {}),
                ...(typeof args.query === 'string' && args.query.trim() ? { query: args.query.trim() } : {}),
                ...(args.includeClosed === true ? { includeClosed: true } : {}),
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_task_run',
        description: 'Execute or resume a decoupled local Task Pool entry with deterministic workSession reuse (reuses warm session if turnCount < 20, HEAD unchanged, idle < 4h; forces fresh session on blind-review; returns WORK_SESSION_BUSY if leased; enforces single-writer lock on write mode).',
        host: 'independent',
        parameters: {
          taskId: { type: 'string', description: 'Optional existing taskId to resume or custom slug for a new task.' },
          title: { type: 'string', description: 'Concise task title.' },
          workDir: { type: 'string', required: true, description: 'Absolute local directory/worktree path.' },
          branch: { type: 'string', description: 'Optional branch override (auto-detected from git if omitted).' },
          mode: { type: 'string', required: true, enum: ['read', 'write', 'blind-review'], description: 'Execution mode: read, write, or blind-review.' },
          prompt: { type: 'string', required: true, description: 'Scoped prompt/instruction for this turn.' },
          boardRoomId: { type: 'string', description: 'Optional Ephemeral Board roomId to link for progress projection.' },
          runner: { type: 'string', enum: ['agy-dir', 'dsh-side'], description: 'Optional runner kind override.' },
          traceId: { type: 'string', description: 'Optional correlation traceId.' },
          callDepth: { type: 'integer', description: 'Optional upstream call depth.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            if (!isLocalTaskRunMode(args.mode)) {
              throw new MouthToolError('INVALID_TASK_MODE', `Invalid mode: ${String(args.mode)}`);
            }
            if (args.boardRoomId !== undefined && !isRoomId(args.boardRoomId)) {
              throw new MouthToolError('INVALID_ROOM_ID', `Invalid boardRoomId: ${String(args.boardRoomId)}`);
            }
            return toJsonValue(
              await node.taskRun({
                ...(typeof args.taskId === 'string' && args.taskId.trim() ? { taskId: args.taskId.trim() } : {}),
                ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
                workDir: args.workDir,
                ...(typeof args.branch === 'string' && args.branch.trim() ? { branch: args.branch.trim() } : {}),
                mode: args.mode,
                prompt: args.prompt,
                ...(args.boardRoomId !== undefined ? { boardRoomId: args.boardRoomId } : {}),
                ...(isLocalTaskRunnerKind(args.runner) ? { runner: args.runner } : {}),
                ...(typeof args.traceId === 'string' && args.traceId.trim() ? { traceId: args.traceId.trim() } : {}),
                ...(typeof args.callDepth === 'number' ? { callDepth: args.callDepth } : {}),
              }),
            );
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),

    ctx.tools.register(
      defineTool({
        name: 'tailagent_task_inspect',
        description: 'Inspect a local Task Pool entry including its <home>/tasks/<taskId>.md ledger, live git HEAD drift status, workSession metadata, and linked Ephemeral Boards.',
        host: 'independent',
        parameters: {
          taskId: { type: 'string', required: true, description: 'Local taskId to inspect.' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          try {
            return toJsonValue(node.taskInspect({ taskId: args.taskId }));
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    ),
  ];

  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}
