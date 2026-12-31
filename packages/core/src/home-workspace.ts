import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { ensureCaseLawStructure, listCaseLaw } from './case-law.ts';
import {
  buildMouthConstitution,
  estimateTokenCount,
  MOUTH_CONSTITUTION_MAX_TOKENS,
} from './mouth-constitution.ts';
import { scanWorkspaceSkillsIndex } from './skills-index.ts';
import {
  isRoomId,
  TailAgentError,
  type HomeWorkspaceMemorySnapshot,
  type HomeWorkspaceStatus,
  type RoomId,
} from './types.ts';

export const MAX_AGENTS_MD_BYTES = 8 * 1024;
export const MAX_NODE_MEMORY_BYTES = 8 * 1024;
export const MAX_ROOM_MEMORY_BYTES = 12 * 1024;
export const MAX_MEMORY_ENTRY_BYTES = 8 * 1024;
export const MAX_ARTIFACT_BYTES = 512 * 1024;

export const STARTER_AGENTS_MD = [
  '# TailAgent Mouth Constitution (Layer 1 · Epoch-Frozen)',
  '',
  '## Hard Negative Boundaries',
  '- Never edit project repo code or run shell commands directly from Mouth.',
  '- Never mutate Brain technical `plan` fields; send constraint or architecture changes back to Brain for delta revision.',
  '- Never paraphrase away verbatim user text when invoking Brain (`ContextEnvelope.verbatimUserMessages`).',
  '- Never store API keys, tokens, or private keys in memory, case law, plans, or artifacts.',
  '',
  '## 3-Tier Triage',
  '- Tier 0 (Q&A / status): answer directly with read-only tools; do not wake Brain.',
  '- Tier 1 (clear follow-up on active/idle `taskId`): route straight via `tailagent_task_lookup` + `tailagent_task_run`.',
  '- Tier 2 (new feature / multi-part / architectural change): build lossless `ContextEnvelope` -> `tailagent_brain_plan` -> show `Spec + Plan` + `ui-card` confirmation -> `tailagent_plan_execute`.',
  '',
  '## Workspace Layout',
  '- `skills/<slug>/SKILL.md`: Layer 2 progressive-disclosure skills (1-line index for Mouth; full body mounted on demand for Brain/Hand).',
  '- `memory/cases/`: Layer 3 scoped Case Law (`global.md`, `<repoSlug>.md`) loaded ONLY for Brain planning & blind review.',
  '- `memory/node.md` & `memory/rooms/<room>/MEMORY.md`: pointer-referenced durable notes.',
  '- `plans/` & `tasks/`: Brain dual-section `Spec + Plan` artifacts and local Task Pool ledgers.',
  '',
].join('\n');

export const STARTER_NODE_MEMORY_MD = '# Node Memory\n';

const SECRET_PATTERNS: readonly { readonly label: string; readonly regex: RegExp }[] = [
  { label: 'PEM private key', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: 'sk-* API key', regex: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'GitHub PAT (ghp_)', regex: /\bghp_[A-Za-z0-9]{20,}\b/ },
  { label: 'GitHub fine-grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'Google API key (AIza)', regex: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: 'Slack token (xox*)', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { label: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Bearer token', regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i },
];

export function detectSecretInText(content: string): string | null {
  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(content)) {
      return rule.label;
    }
  }
  return null;
}

export function assertNoSecrets(content: string): void {
  const matched = detectSecretInText(content);
  if (matched) {
    throw new TailAgentError(
      'SECRET_DETECTED',
      `Refused to write sensitive credential material (${matched}) into TailAgent Home Workspace`,
      400,
    );
  }
}

function hasPathSegment(fullPath: string, targetSegment: string): boolean {
  const segments = fullPath.split(/[\\/]+/).filter(Boolean);
  return segments.some((seg) => seg === targetSegment);
}

function canonicalizePossiblyNewPath(absPath: string): string {
  const normalized = resolve(absPath);
  if (existsSync(normalized)) {
    return realpathSync(normalized);
  }
  const missingSegments: string[] = [];
  let cursor = normalized;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    const leaf = cursor.slice(parent.length).replace(/^[\\/]+/, '');
    if (leaf) missingSegments.unshift(leaf);
    cursor = parent;
  }
  const canonicalAncestor = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return missingSegments.length > 0 ? join(canonicalAncestor, ...missingSegments) : canonicalAncestor;
}

export function validateAndCanonicalizeHomeWorkspacePath(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace path must be a string', 400);
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace path cannot be empty', 400);
  }
  if (trimmed.includes('\0')) {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace path contains null bytes', 400);
  }
  if (!isAbsolute(trimmed)) {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace path must be an absolute directory path', 400);
  }
  if (trimmed.split(/[\\/]+/).includes('..')) {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace path cannot contain ".." traversal segments', 400);
  }

  const normalized = resolve(trimmed);
  const rootPath = parse(normalized).root;
  if (normalized === rootPath) {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Filesystem root cannot be used as TailAgent Home Workspace', 400);
  }
  if (hasPathSegment(normalized, '.git')) {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace path cannot be inside a .git directory', 400);
  }

  if (existsSync(normalized)) {
    let st;
    try {
      st = statSync(normalized);
    } catch (err) {
      throw new TailAgentError(
        'INVALID_HOME_WORKSPACE_PATH',
        `Unable to inspect home workspace path: ${err instanceof Error ? err.message : String(err)}`,
        400,
      );
    }
    if (!st.isDirectory()) {
      throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace path must be a directory, not a file', 400);
    }
  } else {
    // Ensure nearest existing ancestor is a directory.
    let ancestor = dirname(normalized);
    while (!existsSync(ancestor)) {
      const parent = dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    if (existsSync(ancestor) && !statSync(ancestor).isDirectory()) {
      throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace ancestor is not a directory', 400);
    }
  }

  const canonical = canonicalizePossiblyNewPath(normalized);
  const canonicalRoot = parse(canonical).root;
  if (canonical === canonicalRoot) {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Filesystem root cannot be used as TailAgent Home Workspace', 400);
  }
  if (hasPathSegment(canonical, '.git')) {
    throw new TailAgentError('INVALID_HOME_WORKSPACE_PATH', 'Home workspace path cannot resolve inside a .git directory', 400);
  }

  const userHomeRaw = homedir();
  const userHomeCanonical = existsSync(userHomeRaw) ? realpathSync(userHomeRaw) : resolve(userHomeRaw);
  if (normalized === resolve(userHomeRaw) || canonical === userHomeCanonical) {
    throw new TailAgentError(
      'INVALID_HOME_WORKSPACE_PATH',
      'User home directory itself cannot be used as TailAgent Home Workspace; choose a dedicated subfolder',
      400,
    );
  }

  return canonical;
}

export function isPathConfinedWithin(baseDir: string, candidatePath: string): boolean {
  if (!existsSync(baseDir)) return false;
  let canonicalBase: string;
  try {
    canonicalBase = realpathSync(baseDir);
  } catch {
    return false;
  }

  let canonicalTarget: string;
  try {
    canonicalTarget = canonicalizePossiblyNewPath(candidatePath);
  } catch {
    return false;
  }

  const rel = relative(canonicalBase, canonicalTarget);
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel)) {
    return false;
  }

  // Walk every existing segment under canonicalBase to guarantee zero symlink escape.
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  let cursor = canonicalBase;
  for (const part of parts) {
    cursor = join(cursor, part);
    if (!existsSync(cursor)) break;
    try {
      const lst = lstatSync(cursor);
      if (lst.isSymbolicLink()) {
        const realCursor = realpathSync(cursor);
        const realRel = relative(canonicalBase, realCursor);
        if (realRel === '..' || realRel.startsWith(`..${sep}`) || realRel.startsWith('../') || isAbsolute(realRel)) {
          return false;
        }
      }
    } catch {
      return false;
    }
  }
  return true;
}

function resolveConfinedFilePath(baseDir: string, rawRelativePath: string): { readonly absPath: string; readonly relPath: string } {
  const trimmed = rawRelativePath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new TailAgentError('INVALID_ARTIFACT_PATH', 'Path must be a non-empty relative path', 400);
  }
  if (isAbsolute(trimmed) || trimmed.startsWith('~')) {
    throw new TailAgentError('INVALID_ARTIFACT_PATH', 'Path must be relative to the target directory', 400);
  }
  const normalizedSegments = trimmed.split(/[\\/]+/).filter(Boolean);
  if (normalizedSegments.length === 0 || normalizedSegments.some((seg) => seg === '.' || seg === '..')) {
    throw new TailAgentError('INVALID_ARTIFACT_PATH', 'Path traversal ("..") is forbidden', 400);
  }
  const canonicalBase = realpathSync(baseDir);
  const candidate = resolve(canonicalBase, ...normalizedSegments);
  if (candidate === canonicalBase || !isPathConfinedWithin(canonicalBase, candidate)) {
    throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', 'Target path escapes allowed workspace directory', 403);
  }
  return {
    absPath: candidate,
    relPath: normalizedSegments.join('/'),
  };
}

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

export function ensureHomeWorkspaceStructure(homePath: string): string {
  const canonical = validateAndCanonicalizeHomeWorkspacePath(homePath);
  mkdirSync(canonical, { recursive: true, mode: 0o700 });
  const realHome = realpathSync(canonical);
  mkdirSync(join(realHome, 'skills'), { recursive: true, mode: 0o700 });
  mkdirSync(join(realHome, 'memory', 'rooms'), { recursive: true, mode: 0o700 });
  mkdirSync(join(realHome, 'tasks'), { recursive: true, mode: 0o700 });
  mkdirSync(join(realHome, 'plans'), { recursive: true, mode: 0o700 });
  mkdirSync(join(realHome, 'scratch'), { recursive: true, mode: 0o700 });
  ensureCaseLawStructure(realHome);

  const agentsPath = join(realHome, 'AGENTS.md');
  if (!existsSync(agentsPath)) {
    atomicWriteUtf8(agentsPath, STARTER_AGENTS_MD);
  }

  const nodeMemPath = join(realHome, 'memory', 'node.md');
  if (!existsSync(nodeMemPath)) {
    atomicWriteUtf8(nodeMemPath, STARTER_NODE_MEMORY_MD);
  }

  return realHome;
}

export function sanitizeRoomSlug(roomName: string | undefined): string {
  const ascii = (roomName ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return ascii || 'room';
}

export function shortRoomIdSuffix(roomId: RoomId): string {
  const cleaned = roomId.replace(/^rm_/, '').replace(/[^A-Za-z0-9_-]/g, '');
  return cleaned.slice(0, 8) || 'room';
}

export function findExistingRoomHomeDir(homePath: string, roomId: RoomId): string | undefined {
  const roomsRoot = join(homePath, 'memory', 'rooms');
  if (!existsSync(roomsRoot)) return undefined;
  const suffix = `-${shortRoomIdSuffix(roomId)}`;
  try {
    for (const entry of readdirSync(roomsRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith(suffix)) {
        const candidate = join(roomsRoot, entry.name);
        if (isPathConfinedWithin(roomsRoot, candidate)) {
          return candidate;
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function ensureRoomHomeDir(
  homePath: string,
  roomId: RoomId,
  roomName?: string,
): { readonly roomDir: string; readonly memoryPath: string; readonly artifactsDir: string } {
  if (!isRoomId(roomId)) {
    throw new TailAgentError('INVALID_ROOM_ID', `Invalid roomId: ${String(roomId)}`, 400);
  }
  const realHome = ensureHomeWorkspaceStructure(homePath);
  const roomsRoot = join(realHome, 'memory', 'rooms');
  const existing = findExistingRoomHomeDir(realHome, roomId);
  const dirName = `${sanitizeRoomSlug(roomName)}-${shortRoomIdSuffix(roomId)}`;
  const roomDir = existing ?? join(roomsRoot, dirName);
  if (!isPathConfinedWithin(roomsRoot, roomDir)) {
    throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', 'Room memory directory escaped confinement', 403);
  }
  mkdirSync(roomDir, { recursive: true, mode: 0o700 });
  const artifactsDir = join(roomDir, 'artifacts');
  mkdirSync(artifactsDir, { recursive: true, mode: 0o700 });
  const memoryPath = join(roomDir, 'MEMORY.md');
  if (!existsSync(memoryPath)) {
    const heading = roomName?.trim() ? `# Room Memory: #${roomName.trim()}\n` : `# Room Memory (${roomId})\n`;
    atomicWriteUtf8(memoryPath, heading);
  }
  return { roomDir, memoryPath, artifactsDir };
}

function readBoundedUtf8(filePath: string, maxBytes: number): string | null {
  if (!existsSync(filePath)) return null;
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return null;
    const buf = readFileSync(filePath);
    if (buf.byteLength === 0) return null;
    if (buf.byteLength <= maxBytes) {
      return buf.toString('utf8').trim();
    }
    const sliced = buf.subarray(0, maxBytes).toString('utf8').trimEnd();
    return `${sliced}\n\n[truncated at ${Math.round(maxBytes / 1024)} KB]`;
  } catch {
    return null;
  }
}

function listWorkspaceSkillsIndex(homePath: string): readonly { readonly name: string; readonly summary: string }[] {
  return scanWorkspaceSkillsIndex(homePath).map((entry) => ({
    name: entry.slug,
    summary: entry.description,
  }));
}

function listRoomArtifactNames(artifactsDir: string): readonly string[] {
  if (!existsSync(artifactsDir)) return [];
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.')) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = join(dir, entry.name);
        if (!isPathConfinedWithin(artifactsDir, full)) continue;
        if (entry.isDirectory()) {
          walk(full, rel);
        } else if (entry.isFile()) {
          out.push(rel);
        }
        if (out.length >= 100) return;
      }
    } catch {
      // Ignore unreadable artifact subdir.
    }
  };
  walk(artifactsDir, '');
  return out;
}

export function buildMouthEpochPointers(
  homePath: string,
  roomId: RoomId,
  roomName?: string,
): string {
  const realHome = ensureHomeWorkspaceStructure(homePath);
  const existingRoomDir = findExistingRoomHomeDir(realHome, roomId);
  const safeSize = (p: string): number => {
    try {
      const st = statSync(p);
      return st.isFile() ? st.size : 0;
    } catch {
      return 0;
    }
  };
  const nodeBytes = safeSize(join(realHome, 'memory', 'node.md'));
  const roomBytes = existingRoomDir ? safeSize(join(existingRoomDir, 'MEMORY.md')) : 0;
  const artifacts = existingRoomDir
    ? listRoomArtifactNames(join(existingRoomDir, 'artifacts'))
    : [];
  const label = roomName?.trim() ? `#${roomName.trim()}` : roomId;
  return `[Home: ${realHome} | room=${label} | node.md=${nodeBytes}B | MEMORY.md=${roomBytes}B | artifacts=${artifacts.length} — pull via ta_memory(read) & ta_workspace(list)]`;
}

export function readHomeWorkspaceMemorySnapshot(
  homePath: string,
  roomId: RoomId,
  roomName?: string,
): HomeWorkspaceMemorySnapshot {
  const realHome = ensureHomeWorkspaceStructure(homePath);
  const agentsMd = readBoundedUtf8(join(realHome, 'AGENTS.md'), MAX_AGENTS_MD_BYTES);
  const nodeMemoryMd = readBoundedUtf8(join(realHome, 'memory', 'node.md'), MAX_NODE_MEMORY_BYTES);
  const existingRoomDir = findExistingRoomHomeDir(realHome, roomId);
  const roomMemoryMd = existingRoomDir
    ? readBoundedUtf8(join(existingRoomDir, 'MEMORY.md'), MAX_ROOM_MEMORY_BYTES)
    : null;
  const artifacts = existingRoomDir
    ? listRoomArtifactNames(join(existingRoomDir, 'artifacts'))
    : [];
  const skillsIndex = listWorkspaceSkillsIndex(realHome);

  const sections: string[] = [
    `[TailAgent Home Workspace: ${realHome}]`,
  ];
  if (agentsMd) {
    sections.push('', '### Workspace Instructions (AGENTS.md)', agentsMd);
  }
  if (nodeMemoryMd) {
    sections.push('', '### Node Memory (memory/node.md)', nodeMemoryMd);
  }
  if (roomMemoryMd) {
    const label = roomName?.trim() ? `#${roomName.trim()}` : roomId;
    sections.push('', `### Room Memory (${label})`, roomMemoryMd);
  }
  if (skillsIndex.length > 0) {
    sections.push(
      '',
      '### Available Workspace Skills (index only — read full SKILL.md on demand)',
      ...skillsIndex.map((s) => `- ${s.name}: ${s.summary}`),
    );
  }
  if (artifacts.length > 0) {
    sections.push(
      '',
      `### Room Artifacts (${artifacts.length})`,
      ...artifacts.slice(0, 24).map((name) => `- artifacts/${name}`),
    );
  }

  return {
    homeWorkspacePath: realHome,
    agentsMd,
    nodeMemoryMd,
    roomMemoryMd,
    skillsIndex,
    artifacts,
    renderedMarkdown: sections.join('\n'),
  };
}

export function appendNodeMemory(input: {
  readonly homePath: string;
  readonly content: string;
  readonly section?: string;
}): { readonly path: string; readonly sizeBytes: number } {
  const trimmed = input.content.trim();
  if (!trimmed) {
    throw new TailAgentError('INVALID_MEMORY_CONTENT', 'Memory content cannot be empty', 400);
  }
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_MEMORY_ENTRY_BYTES) {
    throw new TailAgentError('MEMORY_ENTRY_TOO_LARGE', `Memory entry exceeds ${MAX_MEMORY_ENTRY_BYTES} bytes`, 413);
  }
  assertNoSecrets(trimmed);
  if (input.section) assertNoSecrets(input.section);

  const realHome = ensureHomeWorkspaceStructure(input.homePath);
  const nodeMemPath = join(realHome, 'memory', 'node.md');
  if (!isPathConfinedWithin(realHome, nodeMemPath)) {
    throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', 'node.md path escaped home workspace', 403);
  }
  const existing = existsSync(nodeMemPath) ? readFileSync(nodeMemPath, 'utf8') : STARTER_NODE_MEMORY_MD;
  const prefix = existing.endsWith('\n') ? existing : `${existing}\n`;
  const heading = input.section?.trim() ? `\n## ${input.section.trim()}\n` : '\n';
  const line = trimmed.startsWith('- ') || trimmed.startsWith('#') ? trimmed : `- ${trimmed}`;
  const next = `${prefix}${heading}${line}\n`;
  atomicWriteUtf8(nodeMemPath, next);
  return { path: nodeMemPath, sizeBytes: Buffer.byteLength(next, 'utf8') };
}

export function appendRoomMemory(input: {
  readonly homePath: string;
  readonly roomId: RoomId;
  readonly roomName?: string;
  readonly content: string;
  readonly section?: string;
}): { readonly path: string; readonly sizeBytes: number } {
  const trimmed = input.content.trim();
  if (!trimmed) {
    throw new TailAgentError('INVALID_MEMORY_CONTENT', 'Memory content cannot be empty', 400);
  }
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_MEMORY_ENTRY_BYTES) {
    throw new TailAgentError('MEMORY_ENTRY_TOO_LARGE', `Memory entry exceeds ${MAX_MEMORY_ENTRY_BYTES} bytes`, 413);
  }
  assertNoSecrets(trimmed);
  if (input.section) assertNoSecrets(input.section);

  const { roomDir, memoryPath } = ensureRoomHomeDir(input.homePath, input.roomId, input.roomName);
  if (!isPathConfinedWithin(roomDir, memoryPath)) {
    throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', 'MEMORY.md path escaped room memory directory', 403);
  }
  const existing = existsSync(memoryPath) ? readFileSync(memoryPath, 'utf8') : `# Room Memory (${input.roomId})\n`;
  const prefix = existing.endsWith('\n') ? existing : `${existing}\n`;
  const heading = input.section?.trim() ? `\n## ${input.section.trim()}\n` : '\n';
  const line = trimmed.startsWith('- ') || trimmed.startsWith('#') ? trimmed : `- ${trimmed}`;
  const next = `${prefix}${heading}${line}\n`;
  atomicWriteUtf8(memoryPath, next);
  return { path: memoryPath, sizeBytes: Buffer.byteLength(next, 'utf8') };
}

export function writeRoomArtifact(input: {
  readonly homePath: string;
  readonly roomId: RoomId;
  readonly roomName?: string;
  readonly filename: string;
  readonly content: string;
}): { readonly path: string; readonly relativePath: string; readonly sizeBytes: number } {
  if (typeof input.content !== 'string') {
    throw new TailAgentError('INVALID_ARTIFACT_CONTENT', 'Artifact content must be a string', 400);
  }
  const sizeBytes = Buffer.byteLength(input.content, 'utf8');
  if (sizeBytes > MAX_ARTIFACT_BYTES) {
    throw new TailAgentError('ARTIFACT_TOO_LARGE', `Artifact exceeds ${MAX_ARTIFACT_BYTES} bytes`, 413);
  }
  assertNoSecrets(input.content);

  const { artifactsDir } = ensureRoomHomeDir(input.homePath, input.roomId, input.roomName);
  const { absPath, relPath } = resolveConfinedFilePath(artifactsDir, input.filename);
  atomicWriteUtf8(absPath, input.content);
  return {
    path: absPath,
    relativePath: relPath,
    sizeBytes,
  };
}

export function inspectHomeWorkspaceStatus(input: {
  readonly path: string;
  readonly defaultPath: string;
  readonly autoApproveBoundWorkspaceFiles: boolean;
  readonly syncHomeWorkspaceToDshSidebar?: boolean;
  readonly dshSidebarWorkspaceId?: string | null;
}): HomeWorkspaceStatus {
  const exists = existsSync(input.path) && (() => {
    try {
      return statSync(input.path).isDirectory();
    } catch {
      return false;
    }
  })();

  const canonicalDefault = existsSync(input.defaultPath)
    ? realpathSync(input.defaultPath)
    : resolve(input.defaultPath);
  const canonicalCurrent = exists ? realpathSync(input.path) : resolve(input.path);

  const safeFileSize = (p: string): number => {
    try {
      const st = statSync(p);
      return st.isFile() ? st.size : 0;
    } catch {
      return 0;
    }
  };

  let roomMemoryCount = 0;
  const roomsRoot = join(canonicalCurrent, 'memory', 'rooms');
  if (exists && existsSync(roomsRoot)) {
    try {
      for (const entry of readdirSync(roomsRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(join(roomsRoot, entry.name, 'MEMORY.md'))) {
          roomMemoryCount += 1;
        }
      }
    } catch {
      roomMemoryCount = 0;
    }
  }

  const indexedSkills = exists ? scanWorkspaceSkillsIndex(canonicalCurrent) : [];
  const skillCount = indexedSkills.length;
  const activeCases = exists ? listCaseLaw({ homePath: canonicalCurrent, status: 'active' }) : [];
  const promotionCandidateCount = activeCases.filter((c) => c.promotionCandidate).length;
  const constitutionText = buildMouthConstitution({
    agentHandle: 'agent',
    skillsIndex: indexedSkills,
  });
  const constitutionTokens = estimateTokenCount(constitutionText);

  let localTaskCount = 0;
  const tasksRoot = join(canonicalCurrent, 'tasks');
  if (exists && existsSync(tasksRoot)) {
    try {
      const indexJsonPath = join(tasksRoot, 'index.json');
      if (existsSync(indexJsonPath)) {
        const parsed: unknown = JSON.parse(readFileSync(indexJsonPath, 'utf8'));
        if (Array.isArray(parsed)) {
          localTaskCount = parsed.length;
        } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { tasks?: unknown }).tasks)) {
          localTaskCount = ((parsed as { tasks: unknown[] }).tasks).length;
        }
      } else {
        for (const entry of readdirSync(tasksRoot, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.endsWith('.md')) {
            localTaskCount += 1;
          }
        }
      }
    } catch {
      localTaskCount = 0;
    }
  }

  return {
    path: canonicalCurrent,
    defaultPath: canonicalDefault,
    isDefault: canonicalCurrent === canonicalDefault,
    exists,
    agentsMdBytes: exists ? safeFileSize(join(canonicalCurrent, 'AGENTS.md')) : 0,
    nodeMemoryBytes: exists ? safeFileSize(join(canonicalCurrent, 'memory', 'node.md')) : 0,
    roomMemoryCount,
    skillCount,
    localTaskCount,
    scratchPath: join(canonicalCurrent, 'scratch'),
    autoApproveBoundWorkspaceFiles: input.autoApproveBoundWorkspaceFiles,
    syncHomeWorkspaceToDshSidebar: input.syncHomeWorkspaceToDshSidebar ?? true,
    dshSidebarWorkspaceId: input.dshSidebarWorkspaceId ?? null,
    contextOrchestration: {
      constitutionTokens,
      constitutionBudget: MOUTH_CONSTITUTION_MAX_TOKENS,
      epochFrozen: true,
      skillsCount: skillCount,
      activeCaseLawCount: activeCases.length,
      promotionCandidateCount,
      activeCases,
    },
  };
}
