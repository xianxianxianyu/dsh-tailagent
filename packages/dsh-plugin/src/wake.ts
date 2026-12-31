import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { installModelSelection, type AgentHandle, type AgentSetup } from '@deepseek-ai/dsh-agent';
import '@deepseek-ai/dsh-agent-default-model';
import { brandString } from '@deepseek-ai/dsh-brand';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-tools';
import {
  buildMouthConstitution,
  buildMouthToolDenyList,
  formatRoomWakeSessionId,
  isMouthToolAllowed,
  isPathConfinedWithin,
  isRecord,
  MOUTH_CONSTITUTION_MAX_TOKENS,
  parseApprovalId,
  SAFE_INLINE_IMAGE_MIME_TYPES,
  sanitizeAgentExecutionTrace,
  TailAgentError,
  type AgentExecutionTrace,
  type AgentToolApprovalDecision,
  type AgentTraceStatus,
  type AgentTraceStep,
  type AgentWakeRequest,
  type ApprovalId,
  type MemberId,
  type Room,
  type RoomAttachment,
  type RoomId,
  type RoomMessage,
  type RoomWakeEpochRecord,
  type TailAgentNode,
  type WorkspaceSkillIndexEntry,
} from '@tailagent/core';
import { classifySessionResumeError } from './session-errors.ts';

export const DEFAULT_AGENT_PRESET = 'standard';
export const DEFAULT_WAKE_IDLE_TIMEOUT_MS = 0;
export const DEFAULT_WAKE_TIMEOUT_MS = 0;
export const DEFAULT_CANCEL_DRAIN_TIMEOUT_MS = 5_000;
export const DEFAULT_WAKE_HANDLE_IDLE_DISPOSE_MS = 15 * 60 * 1000;
export const DEFAULT_WAKE_EPOCH_IDLE_ROTATE_MS = 4 * 60 * 60 * 1000;
export const DEFAULT_WAKE_EPOCH_TOKEN_BUDGET = 120_000;
const MAX_CARRYOVER_MESSAGES = 12;
const MAX_SUMMARY_MESSAGES = 8;
const MAX_SUMMARY_CHARS = 1_000;
const TRACE_EMIT_THROTTLE_MS = 200;
const MAX_ERROR_NOTICE_CHARS = 200;
const MAX_REASONING_BUFFER_CHARS = 1_200;
const MAX_DETAIL_CHARS = 240;

type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';

interface ApprovalRequestLike {
  readonly agent?: { readonly id?: unknown };
  readonly toolName: string;
  readonly callId?: unknown;
  readonly args?: unknown;
  readonly input?: unknown;
  readonly parameters?: unknown;
  readonly reason?: string;
  readonly displayReason?: { readonly en: string; readonly [locale: string]: string };
  readonly signal?: AbortSignal;
}

const AUTO_APPROVABLE_FILE_TOOLS = new Set<string>([
  'read_file',
  'list_dir',
  'list_directory',
  'view_file',
  'read',
  'ls',
  'glob',
  'grep',
]);

const FORBIDDEN_AUTO_APPROVE_TOOL_PATTERN =
  /(?:bash|shell|exec|cmd|pwsh|powershell|terminal|command|fetch|http|curl|net|web|write|edit|patch|delete|remove|create_file|replace_file)/i;

function parseRawToolArgs(rawArgs: unknown): unknown {
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return undefined;
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return rawArgs;
}

function extractPatchFilePaths(patchText: string): string[] {
  const paths: string[] = [];
  const headerRe = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+)$|^\*\*\*\s+Move\s+to:\s*(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(patchText)) !== null) {
    const candidate = (match[1] ?? match[2] ?? '').trim();
    if (candidate) paths.push(candidate);
  }
  return paths;
}

function extractToolTargetPaths(toolName: string, rawArgs: unknown): string[] {
  const parsed = parseRawToolArgs(rawArgs);
  const paths: string[] = [];
  const add = (val: unknown) => {
    if (typeof val === 'string' && val.trim()) {
      paths.push(val.trim());
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) paths.push(item.trim());
      }
    }
  };

  if (typeof parsed === 'string') {
    if (toolName.toLowerCase() === 'apply_patch') {
      paths.push(...extractPatchFilePaths(parsed));
    }
    return [...new Set(paths)];
  }

  if (!isRecord(parsed)) return [];
  for (const key of [
    'path',
    'file_path',
    'filePath',
    'target_file',
    'targetFile',
    'TargetFile',
    'AbsolutePath',
    'DirectoryPath',
    'SearchPath',
    'dir',
    'directory',
    'files',
    'paths',
    'destination',
    'dest',
    'source',
    'src',
  ]) {
    add(parsed[key]);
  }
  if (toolName.toLowerCase() === 'apply_patch') {
    for (const key of ['patch', 'input', 'diff', 'content']) {
      if (typeof parsed[key] === 'string') {
        paths.push(...extractPatchFilePaths(parsed[key]));
      }
    }
  }
  return [...new Set(paths)];
}

export function evaluateExtraDirsFileAutoApproval(input: {
  readonly autoApproveEnabled: boolean;
  readonly isAuthorizedOwner: boolean;
  readonly toolName: string;
  readonly rawArgs: unknown;
  readonly cwd: string;
  readonly extraDirs: readonly string[];
}): { readonly allow: boolean; readonly paths: readonly string[]; readonly reason: string } {
  if (!input.autoApproveEnabled) {
    return { allow: false, paths: [], reason: 'policy_disabled' };
  }
  if (!input.isAuthorizedOwner) {
    return { allow: false, paths: [], reason: 'unauthorized_actor' };
  }
  const normalizedTool = input.toolName.trim().toLowerCase();
  if (
    !normalizedTool ||
    FORBIDDEN_AUTO_APPROVE_TOOL_PATTERN.test(normalizedTool) ||
    !AUTO_APPROVABLE_FILE_TOOLS.has(normalizedTool)
  ) {
    return { allow: false, paths: [], reason: 'tool_not_allowlisted' };
  }
  if (input.extraDirs.length === 0) {
    return { allow: false, paths: [], reason: 'no_extra_dirs' };
  }
  const extracted = extractToolTargetPaths(normalizedTool, input.rawArgs);
  if (extracted.length === 0) {
    return { allow: false, paths: [], reason: 'no_target_paths' };
  }

  for (const rawTarget of extracted) {
    if (rawTarget.includes('\0')) {
      return { allow: false, paths: extracted, reason: 'invalid_path' };
    }
    const absTarget = isAbsolute(rawTarget) ? resolve(rawTarget) : resolve(input.cwd, rawTarget);
    const confined = input.extraDirs.some((dir) => isPathConfinedWithin(dir, absTarget));
    if (!confined) {
      return { allow: false, paths: extracted, reason: 'path_outside_extra_dirs' };
    }
  }

  return { allow: true, paths: extracted, reason: 'allowed_extra_dir_file_tool' };
}

interface AgentPresetRegistryLike {
  readonly defaultId?: string;
  resolve(id?: string): Promise<{ readonly id: string }>;
  mount(agentCtx: Context, id?: string): Promise<{ readonly id: string }>;
}

function isAgentPresetRegistry(value: unknown): value is AgentPresetRegistryLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { resolve?: unknown }).resolve === 'function' &&
    typeof (value as { mount?: unknown }).mount === 'function'
  );
}

function getOptionalAgentPresets(ctx: Context): AgentPresetRegistryLike | undefined {
  const service = (ctx as unknown as { get(name: string): unknown }).get('agentPresets');
  return isAgentPresetRegistry(service) ? service : undefined;
}

function extractText(content: readonly { readonly type: string; readonly text?: string }[]): string {
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

function extractReasoningText(content: readonly { readonly type: string; readonly text?: string }[]): string {
  const parts: string[] = [];
  for (const block of content) {
    if ((block.type === 'reasoning' || block.type === 'thinking') && typeof block.text === 'string') {
      const trimmed = block.text.trim();
      if (trimmed) parts.push(trimmed);
    }
  }
  return parts.join('\n');
}

function formatTimeoutDuration(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) {
    return `${ms / 60_000}m`;
  }
  if (ms >= 1_000) {
    const secs = Math.round(ms / 1_000);
    return `${secs}s`;
  }
  return `${Math.max(1, Math.round(ms))}ms`;
}

function truncateText(raw: string, maxLen: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function truncateError(raw: string): string {
  const clean = truncateText(raw, MAX_ERROR_NOTICE_CHARS);
  return clean || 'unexpected error';
}

function formatReasoningPreview(buffer: string): string {
  const clean = buffer.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= MAX_DETAIL_CHARS) return clean;
  return `…${clean.slice(clean.length - (MAX_DETAIL_CHARS - 1)).trimStart()}`;
}

function formatToolDetail(toolName: string, rawArgs: unknown): string | undefined {
  let parsed: unknown = rawArgs;
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return undefined;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return truncateText(trimmed, MAX_DETAIL_CHARS) || undefined;
    }
  }
  if (!isRecord(parsed)) return undefined;
  const lower = toolName.toLowerCase();
  if (lower.includes('bash') || lower.includes('pwsh') || lower.includes('shell')) {
    const cmd = typeof parsed.command === 'string'
      ? parsed.command
      : (typeof parsed.cmd === 'string' ? parsed.cmd : undefined);
    if (cmd) return truncateText(cmd, MAX_DETAIL_CHARS) || undefined;
  }
  for (const key of ['command', 'cmd', 'path', 'file_path', 'filePath', 'target', 'pattern', 'query', 'roomId']) {
    const val = parsed[key];
    if (typeof val === 'string' && val.trim()) {
      return truncateText(val, MAX_DETAIL_CHARS) || undefined;
    }
  }
  if (lower === 'tailagent_room_read') {
    return 'Read room history';
  }
  for (const val of Object.values(parsed)) {
    if (typeof val === 'string' && val.trim()) {
      return truncateText(val, MAX_DETAIL_CHARS) || undefined;
    }
  }
  return undefined;
}

function extractSandboxMode(reason: string | undefined): string | undefined {
  if (!reason) return undefined;
  const match = /escalate sandbox to ([a-z0-9-]+)/i.exec(reason);
  return match?.[1];
}

function isUserStopReason(reason: unknown): boolean {
  if (reason instanceof Error) return reason.message === 'user-stop';
  return reason === 'user-stop';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    tailagent: {
      kind: 'tailagent';
      roomId: string;
      chainId: string;
      hop: number;
    };
  }
}

export type RoomWakeLifecycleState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running'; readonly expectedTurn: number | null; readonly sawTurnStart: boolean }
  | {
      readonly kind: 'cancel_draining';
      readonly expectedTurn: number | null;
      readonly reason: 'human-takeover' | 'user-stop' | 'idle-timeout' | 'max-timeout' | 'dispose';
    };

export interface ForkRoomToLocalResult {
  readonly sessionId: string;
  readonly cwd: string;
  readonly forkedFromEpoch: number;
  readonly messageCount: number;
}

export interface EpochCarryoverContext {
  readonly epoch: number;
  readonly reason: string;
  readonly summary?: string | null;
  readonly recentMessages: readonly RoomMessage[];
}

export interface DshAgentWakeBridgeOptions {
  readonly agentPreset?: string;
  readonly mouthProvider?: string;
  readonly mouthModel?: string;
  readonly mouthPreset?: string;
  readonly wakeIdleTimeoutMs?: number;
  readonly wakeTimeoutMs?: number;
  readonly cancelDrainTimeoutMs?: number;
  readonly wakeHandleIdleDisposeMs?: number;
  readonly wakeEpochIdleRotateMs?: number;
  readonly wakeEpochTokenBudget?: number;
  readonly now?: () => number;
}

interface CachedWakeHandle {
  readonly sessionId: string;
  readonly epoch: number;
  readonly handle: AgentHandle;
  readonly hasSystemPromptSection: boolean;
  idleTimer: NodeJS.Timeout | null;
}

interface HandleResolution {
  readonly handle: AgentHandle;
  readonly epochRecord: RoomWakeEpochRecord;
  readonly healedFromLockConflict: boolean;
  readonly hasSystemPromptSection: boolean;
}

export function resolveMouthWorkspaceLayout(
  node: TailAgentNode,
  roomId: RoomId,
): { readonly cwd: string; readonly extraDirs: readonly string[] } {
  let homeDir: string | null = null;
  if (typeof node.getHomeWorkspacePath === 'function') {
    const rawHome = node.getHomeWorkspacePath();
    if (rawHome && existsSync(rawHome)) {
      try {
        homeDir = realpathSync(rawHome);
      } catch {
        homeDir = rawHome;
      }
    } else if (rawHome) {
      homeDir = rawHome;
    }
  } else if (typeof node.dataDir === 'string' && node.dataDir.trim()) {
    const fallbackHome = join(node.dataDir, 'workspace');
    homeDir = existsSync(fallbackHome) ? realpathSync(fallbackHome) : fallbackHome;
  }

  const validBoundDirs: string[] = [];
  if (typeof node.listRoomWorkspaces === 'function') {
    try {
      const bindings = node.listRoomWorkspaces(roomId);
      for (const binding of bindings) {
        if (binding.workspace.status === 'removed') continue;
        const wsPath = binding.workspace.path;
        if (!wsPath || !existsSync(wsPath)) continue;
        try {
          if (statSync(wsPath).isDirectory()) {
            validBoundDirs.push(realpathSync(wsPath));
          }
        } catch {
          // Ignore unreadable workspace paths.
        }
      }
    } catch {
      // Ignore unavailable workspace store.
    }
  }
  const uniqueBoundDirs = [...new Set(validBoundDirs)];
  const fallbackCwd = homeDir ?? process.cwd();

  if (uniqueBoundDirs.length === 1 && uniqueBoundDirs[0]) {
    const cwd = uniqueBoundDirs[0];
    const extraDirs = homeDir && homeDir !== cwd ? [homeDir] : [];
    return { cwd, extraDirs };
  }

  const cwd = fallbackCwd;
  const extraDirs = uniqueBoundDirs.filter((dir) => dir !== cwd);
  return { cwd, extraDirs };
}

function resolveMouthSessionCwd(node: TailAgentNode, roomId: RoomId): string {
  return resolveMouthWorkspaceLayout(node, roomId).cwd;
}

function buildCarryoverSummary(messages: readonly RoomMessage[]): string | null {
  const nonSystem = messages.filter((m) => m.senderKind !== 'system' && m.content.trim().length > 0);
  if (nonSystem.length === 0) return null;
  const recent = nonSystem.slice(-MAX_SUMMARY_MESSAGES);
  const lines = recent.map((m) => `[seq=${m.seq}] @${m.senderHandle}: ${truncateText(m.content, 120)}`);
  const joined = lines.join('\n');
  return joined.length > MAX_SUMMARY_CHARS ? `${joined.slice(0, MAX_SUMMARY_CHARS - 1)}…` : joined;
}

function formatEpochRotationLabel(reason: string): string {
  switch (reason) {
    case 'lock_conflict_heal':
      return 'recovered from write-lock conflict';
    case 'token_budget':
      return 'auto-rotated on token budget';
    case 'idle_rotate':
      return 'auto-rotated after idle gap';
    case 'manual_reset':
      return 'manual reset';
    case 'home_workspace_changed':
      return 'home workspace switched';
    default:
      return reason;
  }
}

function latestCompletedPrefixBoundary(events: readonly unknown[]): number | undefined {
  let lastTurnEndSeq: number | undefined;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i];
    if (isRecord(evt) && evt.type === 'turn/end' && typeof evt.seq === 'number' && Number.isInteger(evt.seq)) {
      lastTurnEndSeq = evt.seq;
      break;
    }
  }
  if (lastTurnEndSeq === undefined) return undefined;
  let boundary = lastTurnEndSeq;
  for (let i = boundary + 1; i < events.length; i += 1) {
    const evt = events[i];
    if (!isRecord(evt)) break;
    if (
      evt.type === 'turn/start' ||
      (evt.type === 'user/message' && evt.surfaceOp === 'append') ||
      evt.type === 'agent/inbox/spliced'
    ) {
      break;
    }
    if (typeof evt.seq === 'number' && Number.isInteger(evt.seq)) {
      boundary = evt.seq;
    }
  }
  const atEvent = events[boundary];
  if (!isRecord(atEvent) || atEvent.seq !== boundary) {
    return undefined;
  }
  return boundary;
}

function formatForkSnapshotText(
  room: Room,
  messages: readonly RoomMessage[],
  epochRecord: RoomWakeEpochRecord,
): string {
  const recent = messages.filter((m) => m.senderKind !== 'system').slice(-40);
  const lines = [
    `[Forked from TailAgent Room: #${room.name} | id=${room.roomId} | epoch=e${epochRecord.epoch}]`,
    'This is an independent local DSH session forked from the room. It has full local tools and its own write lock.',
    'Changes or replies in this session are NOT automatically posted back to the TailAgent room.',
    '',
  ];
  if (recent.length === 0) {
    lines.push('(No prior room messages yet.)');
  } else {
    lines.push('Recent room messages:');
    for (const msg of recent) {
      const attSuffix = msg.attachments && msg.attachments.length > 0
        ? ` [attachments: ${msg.attachments.map((a) => a.name).join(', ')}]`
        : '';
      lines.push(`[seq=${msg.seq}] ${msg.senderKind} @${msg.senderHandle}: ${msg.content}${attSuffix}`);
    }
  }
  return lines.join('\n');
}

function isObserveNotFoundError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if ((err as { code?: unknown }).code === 'SESSION_QUERY_SESSION_NOT_FOUND') return true;
  return classifySessionResumeError(err) === 'not_found';
}

function readSessionSurfaceTokens(
  ctx: Context,
  session: unknown,
  fallbackPreviousTokens: number,
  approxDeltaChars: number,
): number {
  const meter = (ctx as unknown as { get(name: string): unknown }).get('tokenMeter') as
    | {
        measure?: (s: unknown) => { readonly totalTokens?: number; readonly surfaceTokens?: number } | undefined;
        contextPressure?: (s: unknown) => { readonly pressureTokens?: number } | undefined;
      }
    | undefined;
  if (meter && session) {
    if (typeof meter.measure === 'function') {
      try {
        const measured = meter.measure(session);
        if (measured) {
          if (typeof measured.surfaceTokens === 'number' && Number.isFinite(measured.surfaceTokens) && measured.surfaceTokens > 0) {
            return Math.floor(measured.surfaceTokens);
          }
          if (typeof measured.totalTokens === 'number' && Number.isFinite(measured.totalTokens) && measured.totalTokens > 0) {
            return Math.floor(measured.totalTokens);
          }
        }
      } catch {
        // Fall through to contextPressure or heuristic estimate.
      }
    }
    if (typeof meter.contextPressure === 'function') {
      try {
        const pressure = meter.contextPressure(session);
        if (typeof pressure?.pressureTokens === 'number' && Number.isFinite(pressure.pressureTokens) && pressure.pressureTokens > 0) {
          return Math.floor(pressure.pressureTokens);
        }
      } catch {
        // Fall through to heuristic estimate.
      }
    }
  }
  return Math.max(0, Math.floor(fallbackPreviousTokens + Math.ceil(Math.max(0, approxDeltaChars) / 4)));
}

function fallbackWakeEpochRecord(roomId: RoomId, nowMs: number): RoomWakeEpochRecord {
  return {
    roomId,
    epoch: 1,
    sessionId: formatRoomWakeSessionId(roomId, 1),
    lastCursorSeq: 0,
    rotatedAt: nowMs,
    lastWakeAt: null,
    surfaceTokens: 0,
    summary: null,
    rotationReason: null,
  };
}

type CancelReason = 'human-takeover' | 'user-stop' | 'idle-timeout' | 'max-timeout' | 'dispose';

type WakeTurnOutcome =
  | { readonly kind: 'completed'; readonly replyText: string | null }
  | { readonly kind: 'stopped' }
  | { readonly kind: 'aborted'; readonly reason: 'human-takeover' | 'dispose' }
  | { readonly kind: 'timed_out'; readonly mode: 'idle' | 'max'; readonly timeoutMs: number }
  | { readonly kind: 'error'; readonly message: string };

interface MutableTraceStep {
  id: string;
  kind: AgentTraceStep['kind'];
  title: string;
  detail?: string;
  status: AgentTraceStep['status'];
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
  approval?: AgentTraceStep['approval'];
  reasoningBuf?: string;
}

interface PendingToolApproval {
  readonly approvalId: ApprovalId;
  readonly roomId: RoomId;
  readonly step: MutableTraceStep;
  readonly startedAt: number;
  readonly resolve: (outcome: ApprovalOutcome) => void;
  readonly onAbort: () => void;
  readonly signal: AbortSignal | undefined;
  settled: boolean;
}

interface ActiveTurnControl {
  readonly roomId: RoomId;
  readonly sessionId: string;
  readonly done: Promise<void>;
  readonly stopByUser: () => void;
  readonly disposeCancel: () => void;
  readonly onApprovalRequested: (req: ApprovalRequestLike) => Promise<ApprovalOutcome>;
}

export interface MaterializedWakeAttachment {
  readonly seq: number;
  readonly attachment: RoomAttachment;
  readonly localPath?: string;
  readonly error?: string;
}

const MAX_MULTIMODAL_IMAGE_BYTES = 10 * 1024 * 1024;

function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function buildMouthEpochSystemPrompt(options: {
  readonly agentHandle: string;
  readonly skillsIndex?: readonly WorkspaceSkillIndexEntry[];
}): string {
  return buildMouthConstitution({
    agentHandle: options.agentHandle,
    ...(options.skillsIndex ? { skillsIndex: options.skillsIndex } : {}),
  });
}

function foldHandExecutionSummary(content: string): string {
  const completed = /^\*\*Task Completed\*\*:\s*([^\n]+)/.exec(content.trim());
  if (completed?.[1]) {
    const brMatch = /Branch:\s*`([^`]+)`/.exec(content);
    const br = brMatch?.[1] ? ` · ${brMatch[1]}` : '';
    return `Task Completed: ${truncateText(completed[1], 100)}${br} (call ta_task get/diff for details)`;
  }
  const failed = /^\*\*Task Failed\*\*:\s*([^\n]+)/.exec(content.trim());
  if (failed?.[1]) {
    return `Task Failed: ${truncateText(failed[1], 100)} (call ta_task get/tail for details)`;
  }
  return content;
}

export function formatWakePrompt(
  request: AgentWakeRequest,
  context?: {
    readonly boundWorkspaces?: readonly {
      readonly workspaceId: string;
      readonly projectName: string;
      readonly kind: string;
      readonly branch: string | null;
      readonly isDefault: boolean;
    }[];
    readonly materializedAttachments?: readonly MaterializedWakeAttachment[];
    readonly epochCarryover?: EpochCarryoverContext;
    readonly frozenMemoryMd?: string | null;
    readonly extraDirs?: readonly string[];
    readonly skillsIndex?: readonly WorkspaceSkillIndexEntry[];
    readonly includeConstitution?: boolean;
  },
): string {
  const selfHandle = request.targetAgent.handle;
  const agents = request.room.members
    .filter((m) => m.kind === 'agent')
    .map((m) => `@${m.handle}${m.memberId === request.targetAgent.memberId ? ' (you)' : ''}`)
    .join(', ');

  const deltaIds = new Set(request.deltaMessages.map((m) => m.messageId));
  const lines = request.deltaMessages.map((msg) => {
    const tag = msg.senderKind === 'system' ? 'system' : `${msg.senderKind} @${msg.senderHandle}`;
    const attSuffix = msg.attachments && msg.attachments.length > 0
      ? ` [attachments: ${msg.attachments.map((a) => a.name).join(', ')}]`
      : '';
    const displayContent = msg.senderKind === 'agent'
      ? foldHandExecutionSummary(msg.content)
      : msg.content;
    return `[seq=${msg.seq} hop=${msg.hop}/${msg.maxHops}] ${tag}: ${displayContent}${attSuffix}`;
  });

  const carryoverLines: string[] = [];
  if (context?.epochCarryover) {
    const { epoch, reason, summary, recentMessages } = context.epochCarryover;
    const extraRecent = recentMessages.filter((m) => m.senderKind !== 'system' && !deltaIds.has(m.messageId));
    if ((summary && summary.trim()) || extraRecent.length > 0) {
      carryoverLines.push('', `[Local session epoch e${epoch} — recent room context (${formatEpochRotationLabel(reason)})]`);
      if (summary && summary.trim()) {
        carryoverLines.push(summary.trim());
      }
      if (extraRecent.length > 0) {
        carryoverLines.push('Recent room history:');
        for (const msg of extraRecent.slice(-MAX_CARRYOVER_MESSAGES)) {
          const attSuffix = msg.attachments && msg.attachments.length > 0
            ? ` [attachments: ${msg.attachments.map((a) => a.name).join(', ')}]`
            : '';
          carryoverLines.push(`[seq=${msg.seq}] ${msg.senderKind} @${msg.senderHandle}: ${msg.content}${attSuffix}`);
        }
      }
    }
  }

  const wsLines: string[] = [];
  if (context?.boundWorkspaces && context.boundWorkspaces.length > 0) {
    wsLines.push('', 'Bound local workspaces in this room:');
    for (const ws of context.boundWorkspaces) {
      wsLines.push(
        `- ${ws.projectName} [${ws.kind}${ws.isDefault ? ', default' : ''}] branch=${ws.branch ?? 'detached'} id=${ws.workspaceId}`,
      );
    }
  }

  const attachmentLines: string[] = [];
  if (context?.materializedAttachments && context.materializedAttachments.length > 0) {
    attachmentLines.push('', '[Attached files saved locally]');
    for (const item of context.materializedAttachments) {
      const a = item.attachment;
      const sizeStr = formatAttachmentBytes(a.sizeBytes);
      const kind = a.kind ?? (
        a.mimeType.startsWith('image/') && a.mimeType !== 'image/svg+xml'
          ? 'image'
          : a.mimeType.startsWith('video/')
            ? 'video'
            : a.mimeType.startsWith('audio/')
              ? 'audio'
              : 'file'
      );
      const metaParts = [kind, a.mimeType, sizeStr];
      if (a.width && a.height) metaParts.push(`${a.width}x${a.height}`);
      if (a.durationSec !== undefined && Number.isFinite(a.durationSec) && a.durationSec > 0) {
        metaParts.push(`${a.durationSec.toFixed(1)}s`);
      }
      const metaSummary = metaParts.join(', ');
      if (item.localPath) {
        attachmentLines.push(`- [seq=${item.seq}] ${a.name} (${metaSummary}) -> ${item.localPath}`);
      } else {
        attachmentLines.push(`- [seq=${item.seq}] ${a.name} (${metaSummary}) -> unavailable (${item.error ?? 'download failed'})`);
      }
    }
  }

  const memoryLines: string[] = [];
  if (context?.frozenMemoryMd && context.frozenMemoryMd.trim()) {
    memoryLines.push('', context.frozenMemoryMd.trim());
  }
  if (context?.extraDirs && context.extraDirs.length > 0) {
    memoryLines.push('', 'Additional accessible room directories:', ...context.extraDirs.map((d) => `- ${d}`));
  }

  const includeConstitution = context?.includeConstitution !== false;
  const constitutionBlock = includeConstitution
    ? [
        '',
        buildMouthEpochSystemPrompt({
          agentHandle: selfHandle,
          ...(context?.skillsIndex ? { skillsIndex: context.skillsIndex } : {}),
        }),
      ]
    : [];

  return [
    `[TailAgent Room: ${request.room.name} | id=${request.room.roomId} | hop=${request.hop}/${request.maxHops}]`,
    `You are @${selfHandle} (Agent).`,
    `Agents in room: ${agents}`,
    ...constitutionBlock,
    ...memoryLines,
    ...wsLines,
    ...carryoverLines,
    'Unread delta messages since your last turn:',
    ...lines,
    ...attachmentLines,
  ].join('\n');
}

function toTraceSnapshot(params: {
  readonly status: AgentTraceStatus;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly agentMemberId: MemberId;
  readonly agentHandle: string;
  readonly agentDisplayName: string;
  readonly steps: readonly MutableTraceStep[];
  readonly forPersistence?: boolean;
}): AgentExecutionTrace {
  const steps: AgentTraceStep[] = params.steps.map((s) => ({
    id: s.id,
    kind: s.kind,
    title: s.title,
    ...(s.detail !== undefined ? { detail: s.detail } : {}),
    status: s.status,
    startedAt: s.startedAt,
    ...(s.finishedAt !== undefined ? { finishedAt: s.finishedAt } : {}),
    ...(s.durationMs !== undefined ? { durationMs: s.durationMs } : {}),
    ...(s.approval !== undefined ? { approval: s.approval } : {}),
  }));
  return sanitizeAgentExecutionTrace(
    {
      status: params.status,
      startedAt: params.startedAt,
      ...(params.finishedAt !== undefined ? { finishedAt: params.finishedAt } : {}),
      agentMemberId: params.agentMemberId,
      agentHandle: params.agentHandle,
      agentDisplayName: params.agentDisplayName,
      steps,
    },
    params.forPersistence ? { forPersistence: true } : undefined,
  );
}

export class DshAgentWakeBridge {
  private readonly ctx: Context;
  private readonly node: TailAgentNode;
  private readonly agentPreset: string;
  private readonly mouthProvider?: string;
  private readonly mouthModel?: string;
  private readonly mouthPreset?: string;
  private readonly wakeIdleTimeoutMs: number;
  private readonly wakeTimeoutMs: number;
  private readonly cancelDrainTimeoutMs: number;
  private readonly wakeHandleIdleDisposeMs: number;
  private readonly wakeEpochIdleRotateMs: number;
  private readonly wakeEpochTokenBudget: number;
  private readonly now: () => number;
  private readonly handles = new Map<RoomId, CachedWakeHandle>();
  private readonly creating = new Map<RoomId, Promise<HandleResolution>>();
  private readonly roomStates = new Map<RoomId, RoomWakeLifecycleState>();
  private readonly activeTurnsByRoom = new Map<RoomId, ActiveTurnControl>();
  private readonly activeTurnsBySession = new Map<string, ActiveTurnControl>();
  private readonly pendingApprovals = new Map<ApprovalId, PendingToolApproval>();
  private readonly claimedApprovalEvents = new WeakSet<object>();
  private readonly approvalDisposers: (() => void)[] = [];
  private readonly activeTurns = new Set<Promise<void>>();
  private unsubscribeNodeEvents: (() => void) | null = null;
  private lastHomeWorkspacePath: string | null = null;
  private disposed = false;

  constructor(
    ctx: Context,
    node: TailAgentNode,
    optionsOrTimeout?: number | DshAgentWakeBridgeOptions,
  ) {
    this.ctx = ctx;
    this.node = node;
    if (typeof optionsOrTimeout === 'number') {
      this.agentPreset = DEFAULT_AGENT_PRESET;
      this.wakeIdleTimeoutMs = optionsOrTimeout;
      this.wakeTimeoutMs = optionsOrTimeout;
      this.cancelDrainTimeoutMs = DEFAULT_CANCEL_DRAIN_TIMEOUT_MS;
      this.wakeHandleIdleDisposeMs = DEFAULT_WAKE_HANDLE_IDLE_DISPOSE_MS;
      this.wakeEpochIdleRotateMs = DEFAULT_WAKE_EPOCH_IDLE_ROTATE_MS;
      this.wakeEpochTokenBudget = DEFAULT_WAKE_EPOCH_TOKEN_BUDGET;
      this.now = Date.now;
    } else {
      const opts = optionsOrTimeout ?? {};
      this.agentPreset = opts.agentPreset?.trim() || DEFAULT_AGENT_PRESET;
      if (opts.mouthProvider?.trim()) this.mouthProvider = opts.mouthProvider.trim();
      if (opts.mouthModel?.trim()) this.mouthModel = opts.mouthModel.trim();
      if (opts.mouthPreset?.trim()) this.mouthPreset = opts.mouthPreset.trim();
      this.wakeIdleTimeoutMs = opts.wakeIdleTimeoutMs ?? DEFAULT_WAKE_IDLE_TIMEOUT_MS;
      this.wakeTimeoutMs = opts.wakeTimeoutMs ?? DEFAULT_WAKE_TIMEOUT_MS;
      this.cancelDrainTimeoutMs = opts.cancelDrainTimeoutMs ?? DEFAULT_CANCEL_DRAIN_TIMEOUT_MS;
      this.wakeHandleIdleDisposeMs = opts.wakeHandleIdleDisposeMs ?? DEFAULT_WAKE_HANDLE_IDLE_DISPOSE_MS;
      this.wakeEpochIdleRotateMs = opts.wakeEpochIdleRotateMs ?? DEFAULT_WAKE_EPOCH_IDLE_ROTATE_MS;
      this.wakeEpochTokenBudget = opts.wakeEpochTokenBudget ?? DEFAULT_WAKE_EPOCH_TOKEN_BUDGET;
      this.now = opts.now ?? Date.now;
    }
    if (typeof this.node.getHomeWorkspacePath === 'function') {
      this.lastHomeWorkspacePath = this.node.getHomeWorkspacePath();
    }
    this.registerApprovalListener(this.ctx);
    this.subscribeNodeLifecycle();
  }

  private subscribeNodeLifecycle(): void {
    if (typeof this.node.subscribe !== 'function') return;
    this.unsubscribeNodeEvents = this.node.subscribe((event) => {
      if (this.disposed) return;
      if (event.type === 'home_workspace.changed') {
        const nextPath = event.homeWorkspace.path;
        if (this.lastHomeWorkspacePath !== null && nextPath === this.lastHomeWorkspacePath) {
          return;
        }
        this.lastHomeWorkspacePath = nextPath;
        const roomIdsToRotate = new Set<RoomId>(this.handles.keys());
        for (const activeRoomId of this.activeTurnsByRoom.keys()) {
          roomIdsToRotate.add(activeRoomId);
        }
        if (typeof this.node.listRooms === 'function') {
          for (const r of this.node.listRooms()) {
            roomIdsToRotate.add(r.roomId);
          }
        }
        for (const rId of roomIdsToRotate) {
          this.activeTurnsByRoom.get(rId)?.disposeCancel();
          void this.disposeRoomHandle(rId, 'home_workspace_changed');
          if (typeof this.node.advanceRoomWakeEpoch === 'function') {
            try {
              const room = this.node.listRooms().find((item) => item.roomId === rId);
              if (room) {
                this.node.advanceRoomWakeEpoch(rId, {
                  reason: 'home_workspace_changed',
                  summary: null,
                  cursorSeq: Math.max(0, room.nextSeq - 1),
                });
              }
            } catch {
              // Ignore if room was concurrently removed.
            }
          }
        }
        return;
      }
      if (event.type === 'room.closed' || event.type === 'room.deleted') {
        this.activeTurnsByRoom.get(event.roomId)?.disposeCancel();
        void this.disposeRoomHandle(
          event.roomId,
          event.type === 'room.deleted' ? 'room_deleted' : 'room_closed',
        );
        return;
      }
      if (event.type === 'room.updated' && event.room.closedAt !== null) {
        this.activeTurnsByRoom.get(event.room.roomId)?.disposeCancel();
        void this.disposeRoomHandle(event.room.roomId, 'room_closed');
        return;
      }
      if (event.type === 'peer.dismatched') {
        const targets = new Set<RoomId>(event.affectedRoomIds ?? []);
        const currentRooms = this.node.listRooms();
        const byId = new Map(currentRooms.map((r) => [r.roomId, r]));
        for (const cachedRoomId of this.handles.keys()) {
          const room = byId.get(cachedRoomId);
          if (!room || room.ownerPeerId === event.peerId) {
            targets.add(cachedRoomId);
          }
        }
        for (const roomId of targets) {
          this.activeTurnsByRoom.get(roomId)?.disposeCancel();
          void this.disposeRoomHandle(roomId, 'peer_dismatched');
        }
      }
    });
  }

  private clearIdleDisposeTimer(entry: CachedWakeHandle): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private scheduleIdleDispose(roomId: RoomId): void {
    if (this.disposed || this.wakeHandleIdleDisposeMs <= 0) return;
    if (this.activeTurnsByRoom.has(roomId)) return;
    const entry = this.handles.get(roomId);
    if (!entry) return;
    this.clearIdleDisposeTimer(entry);
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      if (this.disposed || this.activeTurnsByRoom.has(roomId)) return;
      if (this.handles.get(roomId) !== entry) return;
      void this.disposeRoomHandle(roomId, 'idle_dispose');
    }, this.wakeHandleIdleDisposeMs);
    entry.idleTimer.unref();
  }

  async disposeRoomHandle(roomId: RoomId, reason: string): Promise<void> {
    const inflight = this.creating.get(roomId);
    if (inflight) {
      await inflight.catch(() => {});
    }
    const entry = this.handles.get(roomId);
    if (!entry) return;
    this.handles.delete(roomId);
    this.clearIdleDisposeTimer(entry);
    this.ctx.logger.debug('TailAgent disposing cached wake handle', {
      roomId,
      sessionId: entry.sessionId,
      epoch: entry.epoch,
      reason,
    });
    await entry.handle.dispose().catch(() => {});
  }

  private registerApprovalListener(scopeCtx: Context): void {
    const maybeOn = (scopeCtx as unknown as {
      on?: (
        event: string,
        listener: (req: ApprovalRequestLike, next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome>,
        options?: { prepend?: boolean },
      ) => (() => void) | undefined;
    }).on;
    if (typeof maybeOn !== 'function') return;

    const dispose = maybeOn.call(
      scopeCtx,
      'approval/request',
      (req, next) => {
        if (!req || typeof req !== 'object') return next();
        if (this.claimedApprovalEvents.has(req)) return next();
        const rawAgentId = req.agent?.id;
        if (typeof rawAgentId !== 'string') return next();
        const turn = this.activeTurnsBySession.get(rawAgentId);
        if (!turn) return next();
        this.claimedApprovalEvents.add(req);
        return turn.onApprovalRequested(req);
      },
      { prepend: true },
    );
    if (typeof dispose === 'function') {
      this.approvalDisposers.push(dispose);
    }
  }

  getRoomState(roomId: RoomId): RoomWakeLifecycleState {
    return this.roomStates.get(roomId) ?? { kind: 'idle' };
  }

  async stopRoomTurn(roomId: RoomId): Promise<{ readonly stopped: boolean }> {
    const active = this.activeTurnsByRoom.get(roomId);
    if (!active) return { stopped: false };
    active.stopByUser();
    await Promise.race([
      active.done.catch(() => {}),
      delay(this.cancelDrainTimeoutMs + 1_000),
    ]);
    return { stopped: true };
  }

  async decideToolApproval(input: {
    readonly roomId: RoomId;
    readonly approvalId: ApprovalId;
    readonly decision: AgentToolApprovalDecision;
  }): Promise<{ readonly resolved: boolean; readonly decision: AgentToolApprovalDecision }> {
    const pending = this.pendingApprovals.get(input.approvalId);
    if (!pending || pending.roomId !== input.roomId || pending.settled) {
      return { resolved: false, decision: input.decision };
    }
    this.settlePendingApproval(pending, input.decision === 'allow' ? 'allowed-once' : 'rejected');
    return { resolved: true, decision: input.decision };
  }

  private settlePendingApproval(pending: PendingToolApproval, outcome: ApprovalOutcome): void {
    if (pending.settled) return;
    pending.settled = true;
    this.pendingApprovals.delete(pending.approvalId);
    if (pending.signal) {
      pending.signal.removeEventListener('abort', pending.onAbort);
    }
    pending.resolve(outcome);
  }

  private cancelPendingApprovalsForRoom(roomId: RoomId): void {
    for (const pending of [...this.pendingApprovals.values()]) {
      if (pending.roomId === roomId) {
        this.settlePendingApproval(pending, 'cancelled');
      }
    }
  }

  async handleWake(request: AgentWakeRequest): Promise<void> {
    if (this.disposed || request.signal.aborted) return;

    const run = this.runWake(request);
    this.activeTurns.add(run);
    try {
      await run;
    } finally {
      this.activeTurns.delete(run);
    }
  }

  private async runWake(request: AgentWakeRequest): Promise<void> {
    const roomId = request.room.roomId;
    const startedAt = Date.now();
    const agentMemberId = request.targetAgent.memberId;
    const agentHandle = request.targetAgent.handle;
    const agentDisplayName = request.targetAgent.displayName;
    let publishedFinalIdle = false;

    const steps: MutableTraceStep[] = [];
    let traceStatus: AgentTraceStatus = 'running';
    let lastTraceEmitAt = 0;
    let pendingTraceTimer: NodeJS.Timeout | undefined;
    let lastPhaseSent = '';
    let activeThinkingStep: MutableTraceStep | null = null;
    let stepSeq = 0;
    const activeToolCalls = new Map<
      string,
      { readonly step: MutableTraceStep; readonly command?: string; readonly toolName?: string; readonly rawArgs?: unknown }
    >();
    const waitingApprovalIds = new Set<ApprovalId>();

    const clearTraceTimer = () => {
      if (pendingTraceTimer) {
        clearTimeout(pendingTraceTimer);
        pendingTraceTimer = undefined;
      }
    };

    const currentTrace = (finishedAt?: number, forPersistence?: boolean): AgentExecutionTrace =>
      toTraceSnapshot({
        status: traceStatus,
        startedAt,
        ...(finishedAt !== undefined ? { finishedAt } : {}),
        agentMemberId,
        agentHandle,
        agentDisplayName,
        steps,
        ...(forPersistence ? { forPersistence: true } : {}),
      });

    const emitTrace = (immediate: boolean, phaseHint?: string) => {
      if (publishedFinalIdle) return;
      const push = () => {
        clearTraceTimer();
        lastTraceEmitAt = Date.now();
        const phase = phaseHint ?? lastPhaseSent;
        if (phase) lastPhaseSent = phase;
        this.node.publishAgentStatus({
          roomId,
          status: 'working',
          startedAt,
          ...(phase ? { phase } : {}),
          trace: currentTrace(),
        });
      };

      if (immediate) {
        push();
        return;
      }
      const elapsed = Date.now() - lastTraceEmitAt;
      if (elapsed >= TRACE_EMIT_THROTTLE_MS) {
        push();
        return;
      }
      if (!pendingTraceTimer) {
        pendingTraceTimer = setTimeout(push, TRACE_EMIT_THROTTLE_MS - elapsed);
        pendingTraceTimer.unref();
      }
    };

    const finishStep = (step: MutableTraceStep, status: 'done' | 'error', nowMs = Date.now()) => {
      if (step.finishedAt !== undefined) return;
      step.status = status;
      step.finishedAt = nowMs;
      step.durationMs = Math.max(0, nowMs - step.startedAt);
      if (activeThinkingStep === step) {
        activeThinkingStep = null;
      }
    };

    const closeRunningSteps = (status: 'done' | 'error', nowMs = Date.now()) => {
      for (const step of steps) {
        if (step.status === 'running' || step.status === 'waiting') {
          step.status = status;
          step.finishedAt = nowMs;
          step.durationMs = Math.max(0, nowMs - step.startedAt);
          if (step.approval) {
            const { canApprove: _stripped, ...rest } = step.approval;
            step.approval = rest;
          }
        }
      }
      activeThinkingStep = null;
    };

    const openThinkingStep = (nowMs = Date.now()): MutableTraceStep => {
      if (activeThinkingStep && activeThinkingStep.status === 'running') {
        return activeThinkingStep;
      }
      stepSeq += 1;
      const step: MutableTraceStep = {
        id: `think_${stepSeq}`,
        kind: 'thinking',
        title: 'Thinking',
        status: 'running',
        startedAt: nowMs,
        reasoningBuf: '',
      };
      steps.push(step);
      activeThinkingStep = step;
      return step;
    };

    // Initial live card immediately appears when the agent begins working.
    openThinkingStep(startedAt);
    emitTrace(true, 'thinking');

    let resolveDone!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    let registeredSessionId: string | null = null;
    try {
      let epochRecord = typeof this.node.getRoomWakeEpoch === 'function'
        ? this.node.getRoomWakeEpoch(roomId)
        : fallbackWakeEpochRecord(roomId, this.now());

      let needsEpochBackfill = false;
      const hasPriorEpochActivity = epochRecord.lastWakeAt !== null || epochRecord.surfaceTokens > 0;
      if (hasPriorEpochActivity && typeof this.node.advanceRoomWakeEpoch === 'function') {
        const budgetExceeded = this.wakeEpochTokenBudget > 0 && epochRecord.surfaceTokens > this.wakeEpochTokenBudget;
        const idleExceeded =
          this.wakeEpochIdleRotateMs > 0 &&
          epochRecord.lastWakeAt !== null &&
          (this.now() - epochRecord.lastWakeAt) > this.wakeEpochIdleRotateMs;
        if (budgetExceeded || idleExceeded) {
          const rotationReason = budgetExceeded ? 'token_budget' : 'idle_rotate';
          const recentMsgs = this.safeGetRecentRoomMessages(roomId);
          const summary = buildCarryoverSummary(
            recentMsgs.filter((m) => m.seq < request.triggerMessage.seq),
          );
          await this.disposeRoomHandle(roomId, rotationReason);
          epochRecord = this.node.advanceRoomWakeEpoch(roomId, {
            reason: rotationReason,
            summary,
            cursorSeq: Math.max(epochRecord.lastCursorSeq, Math.max(0, request.triggerMessage.seq - 1)),
          });
          needsEpochBackfill = true;
        }
      } else if (
        epochRecord.lastWakeAt === null &&
        epochRecord.epoch > 1 &&
        epochRecord.rotationReason !== 'manual_reset' &&
        Boolean(epochRecord.summary)
      ) {
        needsEpochBackfill = true;
      }

      const resolvedHandle = await this.getOrCreateHandle(
        roomId,
        epochRecord,
        request.triggerMessage.seq,
        agentHandle,
      );
      const handle = resolvedHandle.handle;
      epochRecord = resolvedHandle.epochRecord;
      if (resolvedHandle.healedFromLockConflict) {
        needsEpochBackfill = true;
      }
      const isFirstTurnOfEpoch = epochRecord.lastWakeAt === null;
      if (typeof this.node.freezeRoomWakeEpochMemory === 'function') {
        try {
          epochRecord = this.node.freezeRoomWakeEpochMemory(roomId);
        } catch {
          // Non-fatal if home workspace memory is unavailable in lightweight mocks.
        }
      }
      const workspaceLayout = resolveMouthWorkspaceLayout(this.node, roomId);
      const triggerSenderIsGuest = request.room.members.some(
        (m) => m.peerId === request.triggerMessage.senderPeerId && m.isGuest === true,
      );
      const triggerSenderIsSameAccountOwner =
        !triggerSenderIsGuest &&
        (typeof this.node.isSameAccountPeer === 'function'
          ? this.node.isSameAccountPeer(request.triggerMessage.senderPeerId)
          : request.triggerMessage.senderPeerId === request.room.ownerPeerId);
      if (this.disposed || request.signal.aborted) {
        if (isUserStopReason(request.signal.reason)) {
          const nowMs = Date.now();
          closeRunningSteps('done', nowMs);
          traceStatus = 'stopped';
          steps.push({
            id: 'notice_stopped',
            kind: 'notice',
            title: 'Stopped by user',
            status: 'done',
            startedAt: nowMs,
            finishedAt: nowMs,
            durationMs: 0,
          });
          publishedFinalIdle = true;
          this.node.publishAgentStatus({ roomId, status: 'idle', startedAt, trace: currentTrace(nowMs) });
          await this.safePostRoomNotice(roomId, `@${agentHandle} stopped by user.`, request.chainId, request.triggerMessage.hop + 1);
        }
        return;
      }

      const agent = handle.agent;
      const sessionId = String(agent.id);
      registeredSessionId = sessionId;
      await this.applyMouthModelToHandle(handle);
      const materializedAttachments: MaterializedWakeAttachment[] = [];
      if (typeof this.node.materializeMessageAttachments === 'function') {
        const messagesWithAttachments = new Map<string, typeof request.triggerMessage>();
        for (const msg of request.deltaMessages) {
          if (msg.attachments && msg.attachments.length > 0) {
            messagesWithAttachments.set(msg.messageId, msg);
          }
        }
        if (request.triggerMessage.attachments && request.triggerMessage.attachments.length > 0) {
          messagesWithAttachments.set(request.triggerMessage.messageId, request.triggerMessage);
        }
        for (const msg of messagesWithAttachments.values()) {
          const results = await this.node.materializeMessageAttachments(roomId, msg);
          for (const res of results) {
            materializedAttachments.push({
              seq: msg.seq,
              attachment: res.attachment,
              ...(res.localPath ? { localPath: res.localPath } : {}),
              ...(res.error ? { error: res.error } : {}),
            });
          }
        }
      }

      let epochCarryover: EpochCarryoverContext | undefined;
      if (needsEpochBackfill && epochRecord.rotationReason !== 'manual_reset') {
        const recentMessages = this.safeGetRecentRoomMessages(roomId).filter(
          (m) => m.senderKind !== 'system' && m.seq <= request.triggerMessage.seq,
        );
        epochCarryover = {
          epoch: epochRecord.epoch,
          reason: epochRecord.rotationReason ?? 'rotated',
          summary: epochRecord.summary,
          recentMessages,
        };
      }

      const frozenMemoryForPrompt = isFirstTurnOfEpoch ? (epochRecord.frozenMemoryMd ?? undefined) : undefined;
      const skillsIndexForEpoch =
        isFirstTurnOfEpoch && !resolvedHandle.hasSystemPromptSection && typeof this.node.scanWorkspaceSkillsIndex === 'function'
          ? this.node.scanWorkspaceSkillsIndex()
          : undefined;
      const promptText = formatWakePrompt(
        request,
        {
          // Mutable workspace lists stay out of prompt text to preserve KV-cache prefix stability;
          // Mouth pulls live workspace/worktree state on demand via `ta_workspace(list)`.
          ...(materializedAttachments.length > 0 ? { materializedAttachments } : {}),
          ...(epochCarryover ? { epochCarryover } : {}),
          ...(frozenMemoryForPrompt ? { frozenMemoryMd: frozenMemoryForPrompt } : {}),
          ...(skillsIndexForEpoch && skillsIndexForEpoch.length > 0 ? { skillsIndex: skillsIndexForEpoch } : {}),
          // Mount Constitution strictly ONCE: in systemPrompt `.section()` when supported,
          // falling back to Turn 1 inline ONLY in lightweight mocks without systemPrompt.section().
          includeConstitution: isFirstTurnOfEpoch && !resolvedHandle.hasSystemPromptSection,
        },
      );

      const imageBlocks: { type: 'image'; attachment: unknown }[] = [];
      if (materializedAttachments.length > 0) {
        try {
          const modelApi = handle.agent?.model as
            | { readonly current?: () => { readonly provider?: string; readonly model?: string } | undefined }
            | undefined;
          const activeSel = modelApi?.current?.() ?? await this.resolveMouthModelSelection();
          const llm = this.ctx.get('llm') as
            | {
                resolveModelInfo?: (
                  provider: string,
                  model: string,
                ) => Promise<{ readonly inputModalities?: readonly string[] } | undefined>;
              }
            | undefined;
          const attachmentsSvc = this.ctx.get('attachments') as
            | {
                saveImage?: (input: {
                  readonly data: Uint8Array;
                  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
                  readonly name?: string;
                }) => Promise<unknown>;
              }
            | undefined;
          if (
            activeSel?.provider &&
            activeSel?.model &&
            typeof llm?.resolveModelInfo === 'function' &&
            typeof attachmentsSvc?.saveImage === 'function'
          ) {
            const resolvedModel = await llm.resolveModelInfo(activeSel.provider, activeSel.model);
            if (resolvedModel?.inputModalities?.includes('image')) {
              for (const item of materializedAttachments) {
                const baseMime = item.attachment.mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
                if (!item.localPath || !SAFE_INLINE_IMAGE_MIME_TYPES.has(baseMime)) continue;
                if (item.attachment.sizeBytes > MAX_MULTIMODAL_IMAGE_BYTES) continue;
                try {
                  const data = new Uint8Array(await readFile(item.localPath));
                  const imageRef = await attachmentsSvc.saveImage({
                    data,
                    mediaType: baseMime as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
                    name: item.attachment.name,
                  });
                  imageBlocks.push({ type: 'image', attachment: imageRef });
                } catch {
                  // Gracefully keep text local-path fallback when image normalization fails.
                }
              }
            }
          }
        } catch {
          // Gracefully keep text local-path fallback for text-only or mock models.
        }
      }

      // Ensure any prior cancelled turn has finished draining before binding our listener.
      if (agent.status === 'running' && typeof agent.whenIdle === 'function') {
        await Promise.race([
          agent.whenIdle().catch(() => {}),
          delay(this.cancelDrainTimeoutMs),
        ]);
        if (this.disposed || request.signal.aborted) return;
      }

      const baselineTurn = this.ctx.agents.turnBoundaryOf?.(agent.session)?.lastTurn ?? null;
      this.roomStates.set(roomId, { kind: 'running', expectedTurn: null, sawTurnStart: false });

      const outcome = await new Promise<WakeTurnOutcome>((resolve) => {
        let settled = false;
        let sawTurnStart = false;
        let expectedTurn: number | null = null;
        let lastFinalStepText: string | null = null;
        let lastAssistantText: string | null = null;
        let cancelReason: CancelReason | null = null;
        let idleTimer: NodeJS.Timeout | undefined;
        let maxTimer: NodeJS.Timeout | undefined;
        let drainTimer: NodeJS.Timeout | undefined;

        const clearTimers = () => {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = undefined;
          }
          if (maxTimer) {
            clearTimeout(maxTimer);
            maxTimer = undefined;
          }
          if (drainTimer) {
            clearTimeout(drainTimer);
            drainTimer = undefined;
          }
        };

        const pauseIdleTimer = () => {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = undefined;
          }
        };

        const resetIdleWatchdog = () => {
          if (settled || cancelReason !== null) return;
          if (this.wakeIdleTimeoutMs <= 0) return;
          if (waitingApprovalIds.size > 0) return;
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            beginCancelAndDrain('idle-timeout', 'tailagent-wake-idle-timeout');
          }, this.wakeIdleTimeoutMs);
          idleTimer.unref();
        };

        const outcomeForCancel = (reason: CancelReason): WakeTurnOutcome => {
          if (reason === 'user-stop') {
            return { kind: 'stopped' };
          }
          if (reason === 'idle-timeout') {
            return { kind: 'timed_out', mode: 'idle', timeoutMs: this.wakeIdleTimeoutMs };
          }
          if (reason === 'max-timeout') {
            return { kind: 'timed_out', mode: 'max', timeoutMs: this.wakeTimeoutMs };
          }
          return { kind: 'aborted', reason };
        };

        const finish = (value: WakeTurnOutcome) => {
          if (settled) return;
          settled = true;
          clearTimers();
          clearTraceTimer();
          this.cancelPendingApprovalsForRoom(roomId);
          if (this.activeTurnsByRoom.get(roomId) === turnControl) {
            this.activeTurnsByRoom.delete(roomId);
          }
          if (this.activeTurnsBySession.get(sessionId) === turnControl) {
            this.activeTurnsBySession.delete(sessionId);
          }
          request.signal.removeEventListener('abort', onAbort);
          unsubscribeSession();
          unsubscribeStream();
          resolve(value);
        };

        const beginCancelAndDrain = (reason: CancelReason, hookReason: string) => {
          if (settled || cancelReason !== null) return;
          cancelReason = reason;
          pauseIdleTimer();
          if (maxTimer) {
            clearTimeout(maxTimer);
            maxTimer = undefined;
          }
          this.cancelPendingApprovalsForRoom(roomId);
          this.roomStates.set(roomId, { kind: 'cancel_draining', expectedTurn, reason });
          try {
            if (reason === 'user-stop') {
              agent.cancel({ kind: 'user' });
            } else {
              agent.cancel({ kind: 'hook', reason: hookReason });
            }
          } catch {
            // Ignore cancellation race on disposed agent.
          }
          drainTimer = setTimeout(() => {
            this.ctx.logger.warn('TailAgent wake cancel-drain timed out', {
              roomId,
              sessionId,
              expectedTurn,
              reason,
              drainTimeoutMs: this.cancelDrainTimeoutMs,
            });
            finish(outcomeForCancel(reason));
          }, this.cancelDrainTimeoutMs);
          drainTimer.unref();

          // If the inbox item was cancelled before turn/start fired, no turn/end will follow.
          if (!sawTurnStart && typeof agent.whenIdle === 'function') {
            void agent.whenIdle().then(
              () => {
                if (!settled && !sawTurnStart) {
                  finish(outcomeForCancel(reason));
                }
              },
              () => {
                if (!settled && !sawTurnStart) {
                  finish(outcomeForCancel(reason));
                }
              },
            );
          }
        };

        const onApprovalRequested = (req: ApprovalRequestLike): Promise<ApprovalOutcome> => {
          if (settled || cancelReason !== null || this.disposed) {
            return Promise.resolve('cancelled');
          }
          const approvalId = parseApprovalId(`apr_${randomBytes(10).toString('base64url')}`);
          const callIdStr = typeof req.callId === 'string' ? req.callId : undefined;
          const trackedCall = callIdStr ? activeToolCalls.get(callIdStr) : undefined;
          const command = trackedCall?.command;
          const reason = typeof req.reason === 'string' && req.reason.trim()
            ? truncateText(req.reason, 320)
            : undefined;
          const sandbox = extractSandboxMode(req.reason);
          const nowMs = Date.now();

          const rawArgs = trackedCall?.rawArgs ?? req.args ?? req.input ?? req.parameters;
          const autoApproveEnabled =
            typeof this.node.isAutoApproveBoundWorkspaceFilesEnabled === 'function'
              ? this.node.isAutoApproveBoundWorkspaceFilesEnabled()
              : false;
          const autoDecision = evaluateExtraDirsFileAutoApproval({
            autoApproveEnabled,
            isAuthorizedOwner: triggerSenderIsSameAccountOwner,
            toolName: req.toolName,
            rawArgs,
            cwd: workspaceLayout.cwd,
            extraDirs: workspaceLayout.extraDirs,
          });
          if (autoDecision.allow) {
            if (activeThinkingStep) {
              finishStep(activeThinkingStep, 'done', nowMs);
            }
            steps.push({
              id: `auto_apr_${approvalId}`,
              kind: 'notice',
              title: '按房间工作区白名单自动放行文件操作',
              detail: truncateText(`${req.toolName}: ${autoDecision.paths.join(', ')}`, MAX_DETAIL_CHARS),
              status: 'done',
              startedAt: nowMs,
              finishedAt: nowMs,
              durationMs: 0,
            });
            emitTrace(true, req.toolName);
            return Promise.resolve('allowed-once');
          }

          if (activeThinkingStep) {
            finishStep(activeThinkingStep, 'done', nowMs);
          }
          const approvalStep: MutableTraceStep = {
            id: `apr_step_${approvalId}`,
            kind: 'approval',
            title: 'Permission required',
            detail: command ?? reason ?? req.toolName,
            status: 'waiting',
            startedAt: nowMs,
            approval: {
              approvalId,
              toolName: req.toolName,
              ...(command !== undefined ? { command } : {}),
              ...(reason !== undefined ? { reason } : {}),
              ...(sandbox !== undefined ? { sandbox } : {}),
              canApprove: true,
            },
          };
          steps.push(approvalStep);
          waitingApprovalIds.add(approvalId);
          traceStatus = 'awaiting_approval';
          pauseIdleTimer();
          emitTrace(true, `approval:${req.toolName}`);

          return new Promise<ApprovalOutcome>((resolveApproval) => {
            const onAbort = () => {
              this.settlePendingApproval(pending, 'cancelled');
            };
            const pending: PendingToolApproval = {
              approvalId,
              roomId,
              step: approvalStep,
              startedAt: nowMs,
              signal: req.signal,
              onAbort,
              settled: false,
              resolve: (decisionOutcome) => {
                waitingApprovalIds.delete(approvalId);
                const settledAt = Date.now();
                approvalStep.finishedAt = settledAt;
                approvalStep.durationMs = Math.max(0, settledAt - nowMs);
                if (approvalStep.approval) {
                  const { canApprove: _stripped, ...rest } = approvalStep.approval;
                  approvalStep.approval = rest;
                }
                if (decisionOutcome === 'allowed-once') {
                  approvalStep.status = 'done';
                  approvalStep.title = 'Permission allowed';
                } else if (decisionOutcome === 'rejected') {
                  approvalStep.status = 'error';
                  approvalStep.title = 'Permission denied';
                } else {
                  approvalStep.status = 'error';
                  approvalStep.title = 'Permission cancelled';
                }
                if (!settled && cancelReason === null) {
                  traceStatus = waitingApprovalIds.size > 0 ? 'awaiting_approval' : 'running';
                  resetIdleWatchdog();
                  emitTrace(true, req.toolName);
                }
                resolveApproval(decisionOutcome);
              },
            };
            this.pendingApprovals.set(approvalId, pending);
            if (req.signal) {
              if (req.signal.aborted) {
                this.settlePendingApproval(pending, 'cancelled');
              } else {
                req.signal.addEventListener('abort', onAbort, { once: true });
              }
            }
          });
        };

        const onAbort = () => {
          if (isUserStopReason(request.signal.reason)) {
            beginCancelAndDrain('user-stop', 'tailagent-user-stop');
          } else {
            beginCancelAndDrain('human-takeover', 'tailagent-human-takeover');
          }
        };

        const turnControl: ActiveTurnControl = {
          roomId,
          sessionId,
          done: donePromise,
          stopByUser: () => beginCancelAndDrain('user-stop', 'tailagent-user-stop'),
          disposeCancel: () => beginCancelAndDrain('dispose', 'tailagent-dispose'),
          onApprovalRequested,
        };

        this.activeTurnsByRoom.set(roomId, turnControl);
        this.activeTurnsBySession.set(sessionId, turnControl);

        if (this.wakeTimeoutMs > 0) {
          maxTimer = setTimeout(() => {
            beginCancelAndDrain('max-timeout', 'tailagent-wake-timeout');
          }, this.wakeTimeoutMs);
          maxTimer.unref();
        }
        resetIdleWatchdog();

        const unsubscribeSession = this.ctx.on('session/event', (session, event) => {
          if (String(session.id) !== sessionId) return;

          if (event.type === 'turn/start') {
            const turn = typeof event.data.turn === 'number' ? event.data.turn : null;
            if (!sawTurnStart) {
              if (baselineTurn !== null && turn !== null && turn <= baselineTurn) {
                return;
              }
              sawTurnStart = true;
              expectedTurn = turn;
              if (cancelReason === null) {
                this.roomStates.set(roomId, { kind: 'running', expectedTurn, sawTurnStart: true });
                resetIdleWatchdog();
                emitTrace(true, 'thinking');
              }
            }
            return;
          }

          // Strict turn binding: ignore any event before our own turn/start or from a prior turn.
          if (!sawTurnStart) return;
          const eventTurn =
            typeof (event.data as { readonly turn?: unknown } | undefined)?.turn === 'number'
              ? (event.data as { readonly turn: number }).turn
              : null;
          if (expectedTurn !== null && eventTurn !== null && eventTurn !== expectedTurn) {
            return;
          }

          if (event.type === 'step/start') {
            resetIdleWatchdog();
            if (cancelReason === null) {
              const stepNum = typeof event.data.step === 'number' ? event.data.step : 1;
              if (stepNum > 1 && !activeThinkingStep) {
                openThinkingStep(Date.now());
                emitTrace(false, 'thinking');
              }
            }
            return;
          }

          if (event.type === 'tool/call') {
            resetIdleWatchdog();
            if (cancelReason === null) {
              const nowMs = Date.now();
              if (activeThinkingStep) {
                finishStep(activeThinkingStep, 'done', nowMs);
              }
              const toolName = typeof event.data.name === 'string' ? event.data.name.trim() : '';
              const callId = typeof event.data.callId === 'string' ? event.data.callId : undefined;
              const detail = toolName ? formatToolDetail(toolName, event.data.arguments) : undefined;
              stepSeq += 1;
              const step: MutableTraceStep = {
                id: callId ?? `tool_${stepSeq}`,
                kind: 'tool',
                title: toolName || 'tool',
                ...(detail !== undefined ? { detail } : {}),
                status: 'running',
                startedAt: nowMs,
              };
              steps.push(step);
              if (callId) {
                activeToolCalls.set(callId, {
                  step,
                  ...(detail !== undefined ? { command: detail } : {}),
                  ...(toolName ? { toolName } : {}),
                  rawArgs: event.data.arguments,
                });
              }
              emitTrace(activeToolCalls.size === 1, toolName || 'tool');
            }
            return;
          }

          if (event.type === 'tool/result') {
            resetIdleWatchdog();
            if (cancelReason === null) {
              const nowMs = Date.now();
              const msgObj = isRecord(event.data.message) ? event.data.message : undefined;
              const toolCallId = typeof msgObj?.toolCallId === 'string' ? msgObj.toolCallId : undefined;
              const isErr = Boolean(msgObj?.isError) || Boolean(event.data.error);
              const tracked = toolCallId ? activeToolCalls.get(toolCallId) : undefined;
              const targetStep = tracked?.step ?? [...steps].reverse().find((s) => s.kind === 'tool' && s.status === 'running');
              if (targetStep) {
                finishStep(targetStep, isErr ? 'error' : 'done', nowMs);
                emitTrace(false);
              }
            }
            return;
          }

          if (event.type === 'assistant/message') {
            resetIdleWatchdog();
            if (cancelReason === null) {
              const nowMs = Date.now();
              const reasoning = extractReasoningText(event.data.message.content);
              if (reasoning) {
                const thinkStep = activeThinkingStep ?? openThinkingStep(nowMs);
                if (!thinkStep.detail) {
                  thinkStep.detail = formatReasoningPreview(reasoning);
                }
              }
              if (activeThinkingStep) {
                finishStep(activeThinkingStep, 'done', nowMs);
                emitTrace(false);
              }
              const text = extractText(event.data.message.content).trim();
              const hasToolCalls = event.data.message.content.some((b) => b.type === 'tool-call');
              if (text) {
                lastAssistantText = text;
                if (!hasToolCalls) {
                  lastFinalStepText = text;
                }
              }
            }
            return;
          }

          if (event.type === 'turn/end') {
            if (cancelReason !== null) {
              finish(outcomeForCancel(cancelReason));
              return;
            }
            const reason = event.data.reason;
            if (reason.kind === 'error') {
              finish({ kind: 'error', message: reason.error?.message || 'Unknown model error' });
              return;
            }
            if (reason.kind === 'aborted') {
              finish({ kind: 'aborted', reason: 'human-takeover' });
              return;
            }
            finish({ kind: 'completed', replyText: lastFinalStepText ?? lastAssistantText });
          }
        });

        const unsubscribeStream = this.ctx.on('agent/assistant-stream', ({ agent: streamAgent, frame }) => {
          if (String(streamAgent.id) !== sessionId) return;
          if (!sawTurnStart || cancelReason !== null) return;
          resetIdleWatchdog();
          if (frame.type === 'chunk' && frame.chunk.type === 'reasoning-delta' && typeof frame.chunk.text === 'string') {
            const thinkStep = activeThinkingStep ?? openThinkingStep(Date.now());
            const combined = `${thinkStep.reasoningBuf ?? ''}${frame.chunk.text}`;
            thinkStep.reasoningBuf = combined.length > MAX_REASONING_BUFFER_CHARS
              ? combined.slice(combined.length - MAX_REASONING_BUFFER_CHARS)
              : combined;
            thinkStep.detail = formatReasoningPreview(thinkStep.reasoningBuf);
            emitTrace(false, 'thinking');
          }
        });

        request.signal.addEventListener('abort', onAbort, { once: true });

        try {
          const contentBlocks = imageBlocks.length > 0
            ? [{ type: 'text' as const, text: promptText }, ...(imageBlocks as unknown as import('@deepseek-ai/dsh-llm').ImageBlock[])]
            : [{ type: 'text' as const, text: promptText }];
          agent.followup(
            createUserMessage({
              content: contentBlocks,
              source: {
                kind: 'tailagent',
                roomId,
                chainId: request.chainId,
                hop: request.hop,
              },
            }),
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.ctx.logger.warn('TailAgent failed to enqueue agent followup', {
            roomId,
            error: message,
          });
          finish({ kind: 'error', message });
        }
      });

      const finishedAt = Date.now();

      if (outcome.kind === 'completed') {
        if (this.disposed || request.signal.aborted) return;
        if (typeof this.node.updateRoomWakeEpochMetrics === 'function') {
          const surfaceTokens = readSessionSurfaceTokens(
            this.ctx,
            agent.session,
            epochRecord.surfaceTokens,
            promptText.length + (outcome.replyText?.length ?? 0),
          );
          this.node.updateRoomWakeEpochMetrics(roomId, {
            lastWakeAt: this.now(),
            surfaceTokens,
            lastCursorSeq: request.triggerMessage.seq,
          });
        }
        if (!outcome.replyText) return;
        closeRunningSteps('done', finishedAt);
        traceStatus = 'completed';
        const finalTrace = currentTrace(finishedAt, true);
        publishedFinalIdle = true;
        await this.node.postAgentReply({
          roomId,
          content: outcome.replyText,
          chainId: request.chainId,
          hop: request.triggerMessage.hop + 1,
          trace: finalTrace,
        });
        this.node.publishAgentStatus({ roomId, status: 'idle', startedAt });
        return;
      }

      if (outcome.kind === 'stopped') {
        closeRunningSteps('done', finishedAt);
        traceStatus = 'stopped';
        steps.push({
          id: 'notice_stopped',
          kind: 'notice',
          title: 'Stopped by user',
          status: 'done',
          startedAt: finishedAt,
          finishedAt,
          durationMs: 0,
        });
        publishedFinalIdle = true;
        this.node.publishAgentStatus({ roomId, status: 'idle', startedAt, trace: currentTrace(finishedAt) });
        if (!this.disposed) {
          await this.safePostRoomNotice(
            roomId,
            `@${agentHandle} stopped by user.`,
            request.chainId,
            request.triggerMessage.hop + 1,
          );
        }
        return;
      }

      if (outcome.kind === 'aborted') {
        return;
      }

      if (outcome.kind === 'timed_out') {
        closeRunningSteps('error', finishedAt);
        traceStatus = 'error';
        publishedFinalIdle = true;
        this.node.publishAgentStatus({ roomId, status: 'idle', startedAt, trace: currentTrace(finishedAt) });
        const elapsedMs = finishedAt - startedAt;
        const duration = formatTimeoutDuration(outcome.timeoutMs);
        this.ctx.logger.warn('TailAgent wake turn timed out', {
          roomId,
          agent: agentHandle,
          mode: outcome.mode,
          timeoutMs: outcome.timeoutMs,
          elapsedMs,
        });
        if (!this.disposed && !request.signal.aborted) {
          const notice = outcome.mode === 'idle'
            ? `@${agentHandle} timed out after ${duration} idle while processing — try narrowing the request.`
            : `@${agentHandle} timed out after ${duration} (max turn limit) while processing — try narrowing the request.`;
          await this.safePostRoomNotice(roomId, notice, request.chainId, request.triggerMessage.hop + 1);
        }
        return;
      }

      closeRunningSteps('error', finishedAt);
      traceStatus = 'error';
      publishedFinalIdle = true;
      this.node.publishAgentStatus({ roomId, status: 'idle', startedAt, trace: currentTrace(finishedAt) });
      const shortError = truncateError(outcome.message);
      this.ctx.logger.warn('TailAgent wake turn failed', {
        roomId,
        agent: agentHandle,
        error: shortError,
      });
      if (!this.disposed && !request.signal.aborted) {
        await this.safePostRoomNotice(
          roomId,
          `@${agentHandle} failed while processing: ${shortError}`,
          request.chainId,
          request.triggerMessage.hop + 1,
        );
      }
    } catch (err) {
      const finishedAt = Date.now();
      closeRunningSteps('error', finishedAt);
      traceStatus = 'error';
      publishedFinalIdle = true;
      this.node.publishAgentStatus({ roomId, status: 'idle', startedAt, trace: currentTrace(finishedAt) });
      const shortError = truncateError(err instanceof Error ? err.message : String(err));
      this.ctx.logger.warn('TailAgent wake handler threw unexpected error', {
        roomId,
        agent: agentHandle,
        error: shortError,
      });
      if (!this.disposed && !request.signal.aborted) {
        await this.safePostRoomNotice(
          roomId,
          `@${agentHandle} failed while processing: ${shortError}`,
          request.chainId,
          request.triggerMessage.hop + 1,
        );
      }
    } finally {
      clearTraceTimer();
      this.cancelPendingApprovalsForRoom(roomId);
      if (registeredSessionId) {
        const current = this.activeTurnsBySession.get(registeredSessionId);
        if (current && current.done === donePromise) {
          this.activeTurnsBySession.delete(registeredSessionId);
        }
      }
      const roomCtrl = this.activeTurnsByRoom.get(roomId);
      if (roomCtrl && roomCtrl.done === donePromise) {
        this.activeTurnsByRoom.delete(roomId);
      }
      this.roomStates.set(roomId, { kind: 'idle' });
      if (!publishedFinalIdle) {
        this.node.publishAgentStatus({ roomId, status: 'idle', startedAt });
      }
      if (!this.disposed && !this.activeTurnsByRoom.has(roomId) && this.handles.has(roomId)) {
        this.scheduleIdleDispose(roomId);
      }
      resolveDone();
    }
  }

  private safeGetRecentRoomMessages(roomId: RoomId): RoomMessage[] {
    if (typeof this.node.getRoomMessages !== 'function') return [];
    try {
      return this.node.getRoomMessages(roomId, { afterSeq: 0, limit: 200 });
    } catch {
      return [];
    }
  }

  private async safePostRoomNotice(
    roomId: RoomId,
    content: string,
    chainId: AgentWakeRequest['chainId'],
    hop: number,
  ): Promise<void> {
    try {
      await this.node.postRoomNotice({ roomId, content, chainId, hop });
    } catch (err) {
      this.ctx.logger.warn('TailAgent failed to post room notice', {
        roomId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async resolveCodingPresetId(
    presets: AgentPresetRegistryLike | undefined,
    purpose: 'mouth' | 'fork' = 'fork',
  ): Promise<string | undefined> {
    if (!presets) return undefined;
    // Mouth skips preset mounting by default so host bloat (`dsh-cua`, `cua_run_code`,
    // duplicate `AGENTS.md`, `dsh-tool-skill`, `time-context`) never enters Mouth context.
    // An explicit `mouthPreset` opt-in still mounts that preset cleanly.
    if (purpose === 'mouth') {
      if (!this.mouthPreset) return undefined;
      try {
        return (await presets.resolve(this.mouthPreset)).id;
      } catch (err) {
        this.ctx.logger.warn('TailAgent requested mouthPreset unavailable; running preset-free Mouth', {
          requestedPreset: this.mouthPreset,
          error: err instanceof Error ? err.message : String(err),
        });
        return undefined;
      }
    }
    try {
      return (await presets.resolve(this.agentPreset)).id;
    } catch (err) {
      this.ctx.logger.debug('TailAgent preset candidate unavailable', {
        requestedPreset: this.agentPreset,
        purpose,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    try {
      return (await presets.resolve(undefined)).id;
    } catch (fallbackErr) {
      this.ctx.logger.warn('TailAgent default agentPreset resolution failed', {
        error: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
      });
      return undefined;
    }
  }

  private async resolveMouthModelSelection(): Promise<
    { readonly provider: string; readonly model: string; readonly reasoningEffort?: ReturnType<typeof brandString<import('@deepseek-ai/dsh-llm/types').ReasoningEffortId>> } | undefined
  > {
    const defaultModel = this.ctx.get('agentDefaultModel')?.currentSelection();
    const nodeSettings = typeof this.node.getNodeSettings === 'function'
      ? this.node.getNodeSettings()
      : undefined;
    const configuredModel = nodeSettings?.mouthModel?.trim() || this.mouthModel || '';
    const configuredProvider = nodeSettings?.mouthProvider?.trim() || this.mouthProvider || '';

    const llm = this.ctx.get('llm') as
      | {
          listProviders?: () => readonly { readonly id: string }[];
          listModels?: (provider: string) => Promise<readonly { readonly id: string }[]>;
        }
      | undefined;

    if (configuredModel) {
      const provider = configuredProvider || defaultModel?.provider || '';
      if (!provider) return defaultModel;
      if (llm && typeof llm.listProviders === 'function') {
        try {
          const registered = llm.listProviders().some((p) => p.id === provider);
          if (!registered) {
            this.ctx.logger.warn('TailAgent mouthProvider is not registered, falling back to default model', {
              mouthProvider: provider,
              mouthModel: configuredModel,
            });
            return defaultModel;
          }
        } catch {
          return defaultModel;
        }
      }
      return { provider, model: configuredModel };
    }

    // Automatic fast-model preference: only switch if default model looks like a slow reasoning model.
    if (
      defaultModel &&
      /(?:reasoner|r1|thinking)/i.test(defaultModel.model) &&
      llm &&
      typeof llm.listModels === 'function'
    ) {
      try {
        const models = await llm.listModels(defaultModel.provider);
        const fastCandidate =
          models.find((m) => m.id === 'deepseek-flash') ??
          models.find((m) => m.id === 'deepseek-chat');
        if (fastCandidate) {
          return { provider: defaultModel.provider, model: fastCandidate.id };
        }
      } catch {
        // Fall through to default model cleanly.
      }
    }

    return defaultModel;
  }

  private async applyMouthModelToHandle(handle: AgentHandle): Promise<void> {
    const selection = await this.resolveMouthModelSelection();
    if (!selection) return;
    const modelApi = handle.agent?.model as
      | {
          current?: () => { readonly provider?: string; readonly model?: string } | undefined;
          select?: (next: { readonly provider: string; readonly model: string }) => void;
        }
      | undefined;
    if (!modelApi || typeof modelApi.select !== 'function') return;
    const current = typeof modelApi.current === 'function' ? modelApi.current() : undefined;
    if (current && current.provider === selection.provider && current.model === selection.model) {
      return;
    }
    try {
      modelApi.select({ provider: selection.provider, model: selection.model });
    } catch (err) {
      this.ctx.logger.warn('TailAgent failed to apply session-level mouth model selection', {
        provider: selection.provider,
        model: selection.model,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async getOrCreateHandle(
    roomId: RoomId,
    initialEpoch: RoomWakeEpochRecord,
    triggerSeq: number,
    agentHandle = 'agent',
  ): Promise<HandleResolution> {
    const existing = this.handles.get(roomId);
    if (existing) {
      if (existing.epoch === initialEpoch.epoch && existing.sessionId === initialEpoch.sessionId) {
        this.clearIdleDisposeTimer(existing);
        return {
          handle: existing.handle,
          epochRecord: initialEpoch,
          healedFromLockConflict: false,
          hasSystemPromptSection: existing.hasSystemPromptSection,
        };
      }
      await this.disposeRoomHandle(roomId, 'epoch_mismatch');
    }

    const inflight = this.creating.get(roomId);
    if (inflight) {
      const res = await inflight;
      return {
        handle: res.handle,
        epochRecord: res.epochRecord,
        healedFromLockConflict: false,
        hasSystemPromptSection: res.hasSystemPromptSection,
      };
    }

    let targetEpoch = initialEpoch;
    let targetSessionId = brandString<SessionId>(targetEpoch.sessionId);
    const resolvedModel = await this.resolveMouthModelSelection();
    const agentOptions = resolvedModel
      ? {
          provider: resolvedModel.provider,
          model: resolvedModel.model,
          ...(resolvedModel.reasoningEffort ? { reasoningEffort: resolvedModel.reasoningEffort } : {}),
        }
      : undefined;

    const promise = (async (): Promise<HandleResolution> => {
      const presets = getOptionalAgentPresets(this.ctx);
      const resolvedPresetId = await this.resolveCodingPresetId(presets, 'mouth');
      const resolvedCwd = resolveMouthSessionCwd(this.node, roomId);

      const frozenSkillsIndex = typeof this.node.scanWorkspaceSkillsIndex === 'function'
        ? this.node.scanWorkspaceSkillsIndex()
        : [];
      const frozenConstitutionText = buildMouthEpochSystemPrompt({
        agentHandle,
        ...(frozenSkillsIndex.length > 0 ? { skillsIndex: frozenSkillsIndex } : {}),
      });

      let hasSystemPromptSection = false;
      const setup: AgentSetup = async (agentCtx) => {
        try {
          if (typeof installModelSelection === 'function') {
            installModelSelection(agentCtx);
          }
        } catch {
          // Optional helper when running under lightweight unit-test mocks.
        }
        if (presets && resolvedPresetId) {
          await presets.mount(agentCtx, resolvedPresetId);
        }

        // Layer 1: Mount byte-identical Epoch-frozen Constitution via DSH's real `.section()` API
        // and suppress bogus host runtime-context (e.g. `workspace-write`).
        const sysPromptSvc = (agentCtx as unknown as { get(name: string): unknown }).get('systemPrompt') as
          | {
              section?: (section: {
                readonly name: string;
                readonly order: number;
                readonly text: string;
                readonly complete?: boolean;
                readonly interpolate?: boolean;
              }) => (() => void) | void;
              suppressRuntimeContext?: () => void;
            }
          | undefined;
        if (sysPromptSvc && typeof sysPromptSvc.suppressRuntimeContext === 'function') {
          try {
            sysPromptSvc.suppressRuntimeContext();
          } catch {
            // Non-fatal in mock runtimes.
          }
        }
        if (sysPromptSvc && typeof sysPromptSvc.section === 'function') {
          try {
            sysPromptSvc.section({
              name: 'tailagent-mouth-constitution',
              order: 10,
              text: frozenConstitutionText,
              complete: !resolvedPresetId,
              interpolate: false,
            });
            hasSystemPromptSection = true;
          } catch {
            hasSystemPromptSection = false;
          }
        }

        // Layer 0: Physical Tool Boundary — install a strict allowlist root registry on `agentCtx`
        // (blocking even host tools like `cua_run_code` attached AFTER setup() by `dsh-cua`),
        // plus `restrict()` and monotonic `guard()` as defense-in-depth.
        const toolsSvc = agentCtx.get('tools') as
          | {
              getAll?: () => readonly { readonly name: string }[];
              setRoot?: (registry: {
                register: (def: { readonly name: string }) => () => void;
                include: (source: {
                  get: (name: string, scope?: unknown) => unknown;
                  getAll: (scope?: unknown) => readonly { readonly name: string }[];
                }) => () => void;
                get: (name: string, scope?: unknown) => unknown;
                getAll: (scope?: unknown) => readonly { readonly name: string }[];
              }) => (() => void) | void;
              restrict?: (filter: { readonly deny?: readonly string[] }) => (() => void) | void;
              guard?: (
                fn: (exec: { readonly name?: string; readonly tool?: { readonly name?: string } }) => { readonly reason: string } | string | undefined,
              ) => (() => void) | void;
            }
          | undefined;
        if (toolsSvc && typeof toolsSvc.setRoot === 'function' && !resolvedPresetId) {
          try {
            let upstream: {
              get: (name: string, scope?: unknown) => unknown;
              getAll: (scope?: unknown) => readonly { readonly name: string }[];
            } | undefined;
            toolsSvc.setRoot({
              register: () => () => {},
              include: (source) => {
                upstream = source;
                return () => {
                  if (upstream === source) upstream = undefined;
                };
              },
              get: (name, scope) => (isMouthToolAllowed(name) ? upstream?.get(name, scope) : undefined),
              getAll: (scope) => (upstream ? upstream.getAll(scope).filter((t) => isMouthToolAllowed(t.name)) : []),
            });
          } catch {
            // Fall through to restrict() + guard() if a root is already installed on this scope.
          }
        }
        let inheritedNames: string[] | undefined;
        if (toolsSvc && typeof toolsSvc.getAll === 'function') {
          try {
            inheritedNames = toolsSvc.getAll().map((t) => t.name);
          } catch {
            inheritedNames = undefined;
          }
        }
        if (toolsSvc && typeof toolsSvc.restrict === 'function') {
          const fullDeny = buildMouthToolDenyList(inheritedNames);
          const effectiveDeny = inheritedNames
            ? fullDeny.filter((name) => inheritedNames!.includes(name))
            : fullDeny;
          if (effectiveDeny.length > 0) {
            toolsSvc.restrict({ deny: [...effectiveDeny] });
          }
        }
        if (toolsSvc && typeof toolsSvc.guard === 'function') {
          toolsSvc.guard((exec) => {
            const toolName = typeof exec.name === 'string'
              ? exec.name
              : (typeof exec.tool?.name === 'string' ? exec.tool.name : '');
            if (!isMouthToolAllowed(toolName)) {
              return {
                reason: `Layer 0 Mouth Tool Boundary: "${toolName}" is not permitted in Mouth wake sessions (budget <= ${MOUTH_CONSTITUTION_MAX_TOKENS} tok). Delegate code/shell execution via Brain/Hand tools.`,
              };
            }
            return undefined;
          });
        }
        this.registerApprovalListener(agentCtx);
      };

      let handle: AgentHandle | undefined;
      let healedFromLockConflict = false;
      if (typeof this.ctx.agents.resume === 'function') {
        try {
          handle = await this.ctx.agents.resume({
            resumeSessionId: targetSessionId,
            ...(agentOptions ? { agentOptions } : {}),
            setup,
          });
          this.ctx.logger.debug('TailAgent resumed persisted room session', {
            roomId,
            sessionId: targetSessionId,
            epoch: targetEpoch.epoch,
            agentPreset: resolvedPresetId ?? null,
          });
        } catch (err) {
          const kind = classifySessionResumeError(err);
          if (kind === 'already_owned') {
            const lockedSessionId = targetEpoch.sessionId;
            const summary = buildCarryoverSummary(
              this.safeGetRecentRoomMessages(roomId).filter((m) => m.seq < triggerSeq),
            );
            targetEpoch = this.node.advanceRoomWakeEpoch(roomId, {
              reason: 'lock_conflict_heal',
              summary,
              cursorSeq: Math.max(targetEpoch.lastCursorSeq, Math.max(0, triggerSeq - 1)),
            });
            targetSessionId = brandString<SessionId>(targetEpoch.sessionId);
            healedFromLockConflict = true;
            this.ctx.logger.warn('TailAgent wake session is already owned; self-healing to fresh epoch', {
              roomId,
              lockedSessionId,
              nextSessionId: targetEpoch.sessionId,
              epoch: targetEpoch.epoch,
              error: err instanceof Error ? err.message : String(err),
            });
          } else if (kind === 'not_found') {
            this.ctx.logger.debug('TailAgent room epoch session not found on disk, creating fresh side session', {
              roomId,
              sessionId: targetSessionId,
              epoch: targetEpoch.epoch,
            });
          } else {
            throw err;
          }
        }
      }

      if (!handle) {
        handle = await this.ctx.agents.create({
          sessionId: targetSessionId,
          meta: {
            cwd: resolvedCwd,
            ...(resolvedPresetId ? { agentPreset: resolvedPresetId } : {}),
            origin: 'side',
          },
          ...(agentOptions ? { agentOptions } : {}),
          setup,
        });
      }

      if (this.disposed) {
        await handle.dispose().catch(() => {});
        throw new Error('TailAgent wake bridge disposed during session setup');
      }

      this.handles.set(roomId, {
        sessionId: targetEpoch.sessionId,
        epoch: targetEpoch.epoch,
        handle,
        hasSystemPromptSection,
        idleTimer: null,
      });
      this.creating.delete(roomId);
      return { handle, epochRecord: targetEpoch, healedFromLockConflict, hasSystemPromptSection };
    })().catch((err) => {
      this.creating.delete(roomId);
      throw err;
    });

    this.creating.set(roomId, promise);
    return promise;
  }

  async resetRoomContext(roomId: RoomId): Promise<RoomWakeEpochRecord> {
    const room = this.node.listRooms().find((r) => r.roomId === roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${roomId}`, 404);
    }
    await this.stopRoomTurn(roomId);
    await this.disposeRoomHandle(roomId, 'manual_reset');
    const latestSeq = Math.max(0, room.nextSeq - 1);
    return this.node.advanceRoomWakeEpoch(roomId, {
      reason: 'manual_reset',
      summary: null,
      cursorSeq: latestSeq,
    });
  }

  async forkRoomToLocal(roomId: RoomId): Promise<ForkRoomToLocalResult> {
    const room = this.node.listRooms().find((r) => r.roomId === roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${roomId}`, 404);
    }
    const cwd = resolveMouthSessionCwd(this.node, roomId);
    const epochRecord = this.node.getRoomWakeEpoch(roomId);
    const roomMessages = this.safeGetRecentRoomMessages(roomId);
    const newSessionId = `session-${randomUUID()}`;
    const brandedChildId = brandString<SessionId>(newSessionId);
    const presets = getOptionalAgentPresets(this.ctx);
    const resolvedPresetId = await this.resolveCodingPresetId(presets);
    const resolvedModel = await this.resolveMouthModelSelection();
    const agentOptions = resolvedModel
      ? {
          provider: resolvedModel.provider,
          model: resolvedModel.model,
          ...(resolvedModel.reasoningEffort ? { reasoningEffort: resolvedModel.reasoningEffort } : {}),
        }
      : undefined;

    let forkedFromDisk = false;

    const sessionQuery = (this.ctx as unknown as { get(name: string): unknown }).get('sessionQuery') as
      | {
          observeSession?: (id: SessionId) => Promise<{
            readonly events: readonly unknown[];
            readonly data: {
              fork(childId: SessionId, options: { at: number; meta: Record<string, unknown> }): Promise<{
                flush?: () => Promise<void>;
                close?: () => Promise<void>;
              }>;
            };
            [Symbol.dispose]?: () => void;
          }>;
        }
      | undefined;

    if (sessionQuery && typeof sessionQuery.observeSession === 'function') {
      let observed: Awaited<ReturnType<NonNullable<typeof sessionQuery.observeSession>>> | undefined;
      try {
        observed = await sessionQuery.observeSession(brandString<SessionId>(epochRecord.sessionId));
        const boundary = latestCompletedPrefixBoundary(observed.events);
        if (boundary !== undefined && observed.data && typeof observed.data.fork === 'function') {
          const childData = await observed.data.fork(brandedChildId, {
            at: boundary,
            meta: {
              cwd,
              ...(resolvedPresetId ? { agentPreset: resolvedPresetId } : {}),
            },
          });
          try {
            if (typeof childData.flush === 'function') {
              await childData.flush();
            }
          } finally {
            if (typeof childData.close === 'function') {
              await childData.close();
            }
          }
          forkedFromDisk = true;
        }
      } catch (err) {
        if (!isObserveNotFoundError(err)) {
          throw err;
        }
      } finally {
        observed?.[Symbol.dispose]?.();
      }
    }

    if (!forkedFromDisk) {
      const sessionDataSvc = (this.ctx as unknown as { get(name: string): unknown }).get('sessionData') as
        | {
            open?: (id: SessionId, options: { mode: 'read' }) => Promise<{
              snapshotEvents?: () => readonly unknown[];
              readonly events?: readonly unknown[];
              fork(childId: SessionId, options: { at: number; meta: Record<string, unknown> }): Promise<{
                flush?: () => Promise<void>;
                close?: () => Promise<void>;
              }>;
              close?: () => Promise<void>;
            }>;
          }
        | undefined;
      if (sessionDataSvc && typeof sessionDataSvc.open === 'function') {
        let sourceData: Awaited<ReturnType<NonNullable<typeof sessionDataSvc.open>>> | undefined;
        try {
          sourceData = await sessionDataSvc.open(brandString<SessionId>(epochRecord.sessionId), { mode: 'read' });
          const events = typeof sourceData.snapshotEvents === 'function'
            ? sourceData.snapshotEvents()
            : (sourceData.events ?? []);
          const boundary = latestCompletedPrefixBoundary(events);
          if (boundary !== undefined && typeof sourceData.fork === 'function') {
            const childData = await sourceData.fork(brandedChildId, {
              at: boundary,
              meta: {
                cwd,
                ...(resolvedPresetId ? { agentPreset: resolvedPresetId } : {}),
              },
            });
            try {
              if (typeof childData.flush === 'function') {
                await childData.flush();
              }
            } finally {
              if (typeof childData.close === 'function') {
                await childData.close();
              }
            }
            forkedFromDisk = true;
          }
        } catch (err) {
          if (!isObserveNotFoundError(err)) {
            throw err;
          }
        } finally {
          if (sourceData && typeof sourceData.close === 'function') {
            await sourceData.close().catch(() => {});
          }
        }
      }
    }

    if (!forkedFromDisk) {
      const handle = await this.ctx.agents.create({
        sessionId: brandedChildId,
        meta: {
          cwd,
          ...(resolvedPresetId ? { agentPreset: resolvedPresetId } : {}),
        },
        ...(agentOptions ? { agentOptions } : {}),
        setup: async (agentCtx) => {
          try {
            if (typeof installModelSelection === 'function') {
              installModelSelection(agentCtx);
            }
          } catch {
            // Optional helper under lightweight unit-test mocks.
          }
          if (presets && resolvedPresetId) {
            await presets.mount(agentCtx, resolvedPresetId);
          }
        },
      });
      try {
        const snapshotText = formatForkSnapshotText(room, roomMessages, epochRecord);
        const rawSess: unknown = handle.agent.session;
        if (rawSess && typeof rawSess === 'object') {
          const maybeAppend = (rawSess as { append?: unknown }).append;
          if (typeof maybeAppend === 'function') {
            (maybeAppend as (type: string, data: unknown, opts?: unknown) => unknown).call(
              rawSess,
              'user/message',
              createUserMessage({
                content: [{ type: 'text', text: snapshotText }],
                source: { kind: 'user' },
              }),
              { surfaceOp: 'append' },
            );
          }
          const maybeFlush = (rawSess as { flush?: unknown }).flush;
          if (typeof maybeFlush === 'function') {
            await (maybeFlush as () => Promise<void>).call(rawSess);
          }
        }
      } finally {
        await handle.dispose().catch(() => {});
      }
    }

    try {
      const registry = (this.ctx as unknown as { get(name: string): unknown }).get('workspaceRegistry') as
        | {
            resolveByPath?: (path: string) => Promise<{ attachSession?: (sessionId: string) => Promise<void> } | undefined>;
          }
        | undefined;
      if (registry && typeof registry.resolveByPath === 'function') {
        const ws = await registry.resolveByPath(cwd);
        if (ws && typeof ws.attachSession === 'function') {
          await ws.attachSession(brandString<SessionId>(newSessionId));
        }
      }
    } catch (err) {
      this.ctx.logger.debug('TailAgent soft workspaceRegistry attach skipped after forkToLocal', {
        roomId,
        newSessionId,
        cwd,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    return {
      sessionId: newSessionId,
      cwd,
      forkedFromEpoch: epochRecord.epoch,
      messageCount: roomMessages.length,
    };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.unsubscribeNodeEvents?.();
    this.unsubscribeNodeEvents = null;
    for (const approval of [...this.pendingApprovals.values()]) {
      this.settlePendingApproval(approval, 'cancelled');
    }
    for (const ctrl of [...this.activeTurnsByRoom.values()]) {
      ctrl.disposeCancel();
    }
    this.activeTurnsByRoom.clear();
    this.activeTurnsBySession.clear();
    if (this.activeTurns.size > 0) {
      await Promise.race([
        Promise.allSettled([...this.activeTurns]),
        delay(this.cancelDrainTimeoutMs),
      ]);
    }
    for (const dispose of this.approvalDisposers.splice(0)) {
      dispose();
    }
    const entries = [...this.handles.values()];
    this.handles.clear();
    this.creating.clear();
    this.roomStates.clear();
    for (const entry of entries) {
      this.clearIdleDisposeTimer(entry);
    }
    await Promise.allSettled(entries.map((entry) => entry.handle.dispose().catch(() => {})));
  }
}
