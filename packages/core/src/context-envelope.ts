import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import { isPathConfinedWithin } from './home-workspace.ts';
import {
  deriveProjectSlug,
  TailAgentError,
  type ContextEnvelope,
  type ContextPointer,
  type ContextPointerKind,
  type ProjectRecord,
  type WorkspaceRecord,
} from './types.ts';

export const MAX_CONTEXT_POINTERS = 24;
export const MAX_POINTER_PATH_CHARS = 512;
export const MAX_POINTER_NOTE_CHARS = 240;
export const MAX_CHECKLIST_ITEMS = 20;
export const MAX_VERBATIM_MESSAGES = 30;

const VALID_POINTER_KINDS = new Set<ContextPointerKind>(['node_memory', 'room_memory', 'task', 'file']);

export function isContextPointerKind(value: unknown): value is ContextPointerKind {
  return typeof value === 'string' && VALID_POINTER_KINDS.has(value as ContextPointerKind);
}

export interface ContextEnvelopeInput {
  readonly verbatimUserMessages: readonly string[];
  readonly targetRepo?: string;
  readonly targetWorkDir?: string;
  readonly contextPointers?: readonly ContextPointer[];
  readonly mouthChecklist?: readonly string[];
  readonly requestedSkills?: readonly string[];
}

export interface ValidateContextEnvelopeOptions {
  readonly homeWorkspacePath: string;
  readonly projects: readonly ProjectRecord[];
  readonly workspaces: readonly WorkspaceRecord[];
  readonly roomWorkspaces?: readonly WorkspaceRecord[];
}

export interface ValidatedContextEnvelopeResult {
  readonly envelope: ContextEnvelope;
  readonly repoSlug: string;
  readonly matchedWorkspace: WorkspaceRecord;
  readonly matchedProject: ProjectRecord | null;
}

function safeRealpath(rawPath: string): string {
  const normalized = resolve(rawPath);
  if (existsSync(normalized)) {
    try {
      return realpathSync(normalized);
    } catch {
      return normalized;
    }
  }
  return normalized;
}

function validatePointer(raw: ContextPointer, index: number): ContextPointer {
  if (!isContextPointerKind(raw.kind)) {
    throw new TailAgentError(
      'ERR_CONTEXT_POINTER_INVALID',
      `contextPointers[${index}].kind must be node_memory | room_memory | task | file`,
      400,
    );
  }
  if (typeof raw.path !== 'string') {
    throw new TailAgentError('ERR_CONTEXT_POINTER_INVALID', `contextPointers[${index}].path must be a string`, 400);
  }
  const pathTrimmed = raw.path.trim();
  if (!pathTrimmed) {
    throw new TailAgentError('ERR_CONTEXT_POINTER_INVALID', `contextPointers[${index}].path cannot be empty`, 400);
  }
  // Hard guard against dumping inline multi-line history payloads into contextPointers!
  if (/[\r\n]/.test(pathTrimmed) || pathTrimmed.length > MAX_POINTER_PATH_CHARS) {
    throw new TailAgentError(
      'ERR_CONTEXT_POINTER_INVALID',
      `contextPointers[${index}].path must be a concise file/task pointer (<= ${MAX_POINTER_PATH_CHARS} chars, single line), never an inline history dump`,
      400,
    );
  }
  let note: string | undefined;
  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string') {
      throw new TailAgentError('ERR_CONTEXT_POINTER_INVALID', `contextPointers[${index}].note must be a string`, 400);
    }
    const trimmedNote = raw.note.replace(/\s+/g, ' ').trim();
    if (trimmedNote.length > MAX_POINTER_NOTE_CHARS) {
      throw new TailAgentError(
        'ERR_CONTEXT_POINTER_INVALID',
        `contextPointers[${index}].note exceeds ${MAX_POINTER_NOTE_CHARS} chars; pass pointers instead of inline dumps`,
        400,
      );
    }
    if (trimmedNote) note = trimmedNote;
  }
  return {
    kind: raw.kind,
    path: pathTrimmed,
    ...(note !== undefined ? { note } : {}),
  };
}

/**
 * Validates and normalizes a lossless `ContextEnvelope` before waking Read-Only Brain.
 * - Requires verbatim raw user messages (never omitted or replaced by Mouth paraphrase).
 * - Resolves and validates `targetWorkDir` strictly against registered workspaces (refusing to
 *   run Brain blind in Home Workspace by throwing structured `WORKSPACE_REQUIRED`).
 * - Enforces file-pointer-only `contextPointers` (rejects inline history dumps).
 */
export function validateContextEnvelope(
  input: ContextEnvelopeInput,
  options: ValidateContextEnvelopeOptions,
): ValidatedContextEnvelopeResult {
  if (!Array.isArray(input.verbatimUserMessages) || input.verbatimUserMessages.length === 0) {
    throw new TailAgentError(
      'ERR_VERBATIM_REQUIRED',
      'ContextEnvelope requires at least one verbatim user message in verbatimUserMessages',
      400,
    );
  }

  const verbatimMessages: string[] = [];
  for (const rawMsg of input.verbatimUserMessages.slice(0, MAX_VERBATIM_MESSAGES)) {
    if (typeof rawMsg !== 'string' || !rawMsg.trim()) {
      throw new TailAgentError(
        'ERR_VERBATIM_REQUIRED',
        'Every entry in verbatimUserMessages must be a non-empty verbatim string',
        400,
      );
    }
    verbatimMessages.push(rawMsg);
  }

  const activeWorkspaces = options.workspaces.filter((ws) => ws.status !== 'removed');
  const projectById = new Map(options.projects.map((p) => [p.projectId, p]));
  const availableWorkspaces = activeWorkspaces.map((ws) => {
    const project = projectById.get(ws.projectId);
    return {
      workspaceId: ws.workspaceId,
      projectName: project?.name ?? basename(ws.path),
      repoSlug: project ? deriveProjectSlug(project) : basename(ws.path).toLowerCase(),
      path: ws.path,
      kind: ws.kind,
      branch: ws.branch,
    };
  });

  const homeReal = safeRealpath(options.homeWorkspacePath);

  const rawDir = input.targetWorkDir?.trim() ?? '';
  const rawRepo = input.targetRepo?.trim() ?? '';

  let matchedWorkspace: WorkspaceRecord | undefined;

  if (rawDir) {
    if (!isAbsolute(rawDir) || !existsSync(rawDir)) {
      throw new TailAgentError(
        'WORKSPACE_REQUIRED',
        `targetWorkDir "${rawDir}" does not exist or is not an absolute registered workspace path`,
        400,
        { details: { availableWorkspaces } },
      );
    }
    const st = statSync(rawDir);
    if (!st.isDirectory()) {
      throw new TailAgentError(
        'WORKSPACE_REQUIRED',
        `targetWorkDir "${rawDir}" is not a directory`,
        400,
        { details: { availableWorkspaces } },
      );
    }
    const canonicalDir = safeRealpath(rawDir);
    if (canonicalDir === homeReal || isPathConfinedWithin(homeReal, canonicalDir)) {
      throw new TailAgentError(
        'WORKSPACE_REQUIRED',
        'Refused to invoke Brain blindly in Home Workspace; select a registered project repository workspace first',
        400,
        { details: { availableWorkspaces } },
      );
    }
    matchedWorkspace = activeWorkspaces.find((ws) => safeRealpath(ws.path) === canonicalDir);
    if (!matchedWorkspace) {
      throw new TailAgentError(
        'WORKSPACE_REQUIRED',
        `targetWorkDir "${canonicalDir}" is not a registered TailAgent project workspace`,
        400,
        { details: { availableWorkspaces } },
      );
    }
  } else if (rawRepo) {
    const repoLower = rawRepo.toLowerCase();
    matchedWorkspace = activeWorkspaces.find((ws) => {
      const proj = projectById.get(ws.projectId);
      const slug = proj ? deriveProjectSlug(proj).toLowerCase() : basename(ws.path).toLowerCase();
      return (
        ws.workspaceId === rawRepo ||
        slug === repoLower ||
        proj?.name.toLowerCase() === repoLower
      );
    });
  } else if (options.roomWorkspaces && options.roomWorkspaces.length === 1) {
    const sole = options.roomWorkspaces[0];
    if (sole && sole.status !== 'removed' && safeRealpath(sole.path) !== homeReal) {
      matchedWorkspace = sole;
    }
  }

  if (!matchedWorkspace) {
    throw new TailAgentError(
      'WORKSPACE_REQUIRED',
      'No unambiguous registered project workspace resolved for Brain planning; ask the user to select a target repository workspace',
      400,
      { details: { availableWorkspaces } },
    );
  }

  const canonicalWorkDir = safeRealpath(matchedWorkspace.path);
  const matchedProject = projectById.get(matchedWorkspace.projectId) ?? null;
  const repoSlug = matchedProject
    ? deriveProjectSlug(matchedProject)
    : basename(canonicalWorkDir).toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || 'repo';

  const rawPointers = input.contextPointers ?? [];
  if (rawPointers.length > MAX_CONTEXT_POINTERS) {
    throw new TailAgentError(
      'ERR_CONTEXT_POINTER_INVALID',
      `contextPointers exceeds maximum of ${MAX_CONTEXT_POINTERS} pointers`,
      400,
    );
  }
  const contextPointers = rawPointers.map((ptr, idx) => validatePointer(ptr, idx));

  const mouthChecklist = (input.mouthChecklist ?? [])
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .slice(0, MAX_CHECKLIST_ITEMS)
    .map((item) => item.replace(/\s+/g, ' ').trim().slice(0, 240));

  const requestedSkills = [
    ...new Set(
      (input.requestedSkills ?? [])
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim()),
    ),
  ];

  const envelope: ContextEnvelope = {
    verbatimUserMessages: verbatimMessages,
    targetRepo: rawRepo || matchedProject?.name || repoSlug,
    targetWorkDir: canonicalWorkDir,
    contextPointers,
    ...(mouthChecklist.length > 0 ? { mouthChecklist } : {}),
    ...(requestedSkills.length > 0 ? { requestedSkills } : {}),
  };

  return {
    envelope,
    repoSlug,
    matchedWorkspace,
    matchedProject,
  };
}
