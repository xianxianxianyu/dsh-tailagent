import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  CASE_LAW_PROMOTION_THRESHOLD,
  ensureCaseLawStructure,
  normalizeCaseLawScope,
  parseCaseLawMarkdown,
  serializeCaseLawMarkdown,
} from './case-law.ts';
import { assertNoSecrets, ensureHomeWorkspaceStructure, isPathConfinedWithin } from './home-workspace.ts';
import { TailAgentError, type CaseLawRecord } from './types.ts';

const MAX_SYNC_ASSET_BYTES = 128 * 1024;
const CASE_LAW_REL_RE = /^memory\/cases\/([a-z0-9._-]+)\.md$/;
const SKILL_REL_RE = /^skills\/([a-zA-Z0-9._-]+)\/SKILL\.md$/;

export type SyncAssetKind = 'case_law' | 'skill';

export interface WorkspaceAssetManifestEntry {
  readonly relativePath: string;
  readonly kind: SyncAssetKind;
  readonly sha256: string;
  readonly updatedAtMs: number;
  readonly sizeBytes: number;
}

export interface WorkspaceAssetManifest {
  readonly generatedAt: number;
  readonly entries: readonly WorkspaceAssetManifestEntry[];
}

export interface WorkspaceAssetFilePayload {
  readonly relativePath: string;
  readonly kind: SyncAssetKind;
  readonly sha256: string;
  readonly updatedAtMs: number;
  readonly content: string;
}

export interface WorkspaceAssetPullResult {
  readonly files: readonly WorkspaceAssetFilePayload[];
  readonly skippedPaths: readonly string[];
}

export interface WorkspaceAssetMergeResult {
  readonly mergedCaseFiles: number;
  readonly mergedSkillFiles: number;
  readonly updatedPaths: readonly string[];
}

function sha256Utf8(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function atomicWriteUtf8(targetPath: string, content: string, updatedAtMs?: number): void {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.tmp-sync-${randomBytes(8).toString('hex')}`);
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, targetPath);
    if (updatedAtMs !== undefined && Number.isFinite(updatedAtMs) && updatedAtMs > 0) {
      const sec = updatedAtMs / 1000;
      try {
        utimesSync(targetPath, sec, sec);
      } catch {
        // Non-fatal on filesystems disallowing utimes.
      }
    }
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure.
    }
    throw err;
  }
}

export function validateSyncAssetRelativePath(relativePath: string): {
  readonly kind: SyncAssetKind;
  readonly normalizedPath: string;
  readonly scopeOrSlug: string;
} {
  const clean = relativePath.trim().replace(/\\/g, '/');
  if (!clean || clean.includes('..') || clean.startsWith('/')) {
    throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', `Unsafe asset relativePath: ${relativePath}`, 403);
  }
  const caseMatch = CASE_LAW_REL_RE.exec(clean);
  if (caseMatch?.[1]) {
    if (caseMatch[1].toLowerCase() === 'readme') {
      throw new TailAgentError('INVALID_ASSET_PATH', 'README.md is not a syncable Case Law file', 400);
    }
    const scope = normalizeCaseLawScope(caseMatch[1]);
    return { kind: 'case_law', normalizedPath: `memory/cases/${scope}.md`, scopeOrSlug: scope };
  }
  const skillMatch = SKILL_REL_RE.exec(clean);
  if (skillMatch?.[1]) {
    const slug = skillMatch[1];
    if (slug === '.' || slug === '..') {
      throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', `Unsafe skill slug: ${slug}`, 403);
    }
    return { kind: 'skill', normalizedPath: `skills/${slug}/SKILL.md`, scopeOrSlug: slug };
  }
  throw new TailAgentError(
    'INVALID_ASSET_PATH',
    `Asset path must match memory/cases/<scope>.md or skills/<slug>/SKILL.md: ${relativePath}`,
    403,
  );
}

/**
 * Pure CRDT-like record merge for Case Law markdown across peers:
 * - Union of records by `id` (`CL-xxx`) so concurrent rulings on different machines never overwrite each other.
 * - `hits = Math.max(local.hits, remote.hits)` preserves monotonic hit counts.
 * - Newest `updatedAt` wins on content & status (deterministic tie-break on content digest).
 * - Preserves `promotionCandidate` monotonicity (`status === 'active' && hits >= threshold`).
 */
export function mergeCaseLawRecordLists(
  localRecords: readonly CaseLawRecord[],
  remoteRecords: readonly CaseLawRecord[],
): CaseLawRecord[] {
  const byId = new Map<string, CaseLawRecord>();

  const parseIsoMs = (iso: string): number => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  };

  for (const rec of localRecords) {
    byId.set(rec.id, rec);
  }

  for (const remote of remoteRecords) {
    const local = byId.get(remote.id);
    if (!local) {
      const hits = Math.max(0, remote.hits);
      byId.set(remote.id, {
        ...remote,
        hits,
        promotionCandidate: remote.status === 'active' && hits >= CASE_LAW_PROMOTION_THRESHOLD,
      });
      continue;
    }

    const hits = Math.max(local.hits, remote.hits);
    const localMs = parseIsoMs(local.updatedAt);
    const remoteMs = parseIsoMs(remote.updatedAt);

    let winner: CaseLawRecord;
    if (remoteMs > localMs) {
      winner = remote;
    } else if (localMs > remoteMs) {
      winner = local;
    } else {
      // Deterministic tie-break by SHA-256 of canonical content
      const localHash = sha256Utf8(`${local.status}|${local.trigger}|${local.wrongMove}|${local.ruling}|${local.evidence}`);
      const remoteHash = sha256Utf8(`${remote.status}|${remote.trigger}|${remote.wrongMove}|${remote.ruling}|${remote.evidence}`);
      winner = remoteHash > localHash ? remote : local;
    }

    byId.set(remote.id, {
      ...winner,
      hits,
      promotionCandidate: winner.status === 'active' && hits >= CASE_LAW_PROMOTION_THRESHOLD,
    });
  }

  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function buildWorkspaceAssetManifest(homePath: string, now: () => number = Date.now): WorkspaceAssetManifest {
  const home = ensureHomeWorkspaceStructure(homePath);
  const casesDir = ensureCaseLawStructure(home);
  const entries: WorkspaceAssetManifestEntry[] = [];

  // 1. Scan memory/cases/*.md (skip README.md & files containing secrets)
  if (existsSync(casesDir)) {
    for (const dirent of readdirSync(casesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!dirent.isFile()) continue;
      if (!dirent.name.toLowerCase().endsWith('.md')) continue;
      if (dirent.name.toLowerCase() === 'readme.md') continue;
      const full = join(casesDir, dirent.name);
      if (!isPathConfinedWithin(home, full)) continue;
      try {
        const st = statSync(full);
        if (st.size > MAX_SYNC_ASSET_BYTES) continue;
        const content = readFileSync(full, 'utf8');
        assertNoSecrets(content);
        const scope = normalizeCaseLawScope(dirent.name.replace(/\.md$/i, ''));
        const records = parseCaseLawMarkdown(content, scope, full);
        const latestRecMs = records.reduce((max, r) => Math.max(max, Date.parse(r.updatedAt) || 0), 0);
        entries.push({
          relativePath: `memory/cases/${scope}.md`,
          kind: 'case_law',
          sha256: sha256Utf8(content),
          updatedAtMs: Math.max(Math.round(st.mtimeMs), latestRecMs),
          sizeBytes: Buffer.byteLength(content, 'utf8'),
        });
      } catch {
        // Skip secret-bearing or malformed files silently during manifest scan.
      }
    }
  }

  // 2. Scan skills/<slug>/SKILL.md
  const skillsDir = join(home, 'skills');
  if (existsSync(skillsDir)) {
    for (const dirent of readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!dirent.isDirectory() || dirent.name.startsWith('.')) continue;
      const full = join(skillsDir, dirent.name, 'SKILL.md');
      if (!existsSync(full) || !isPathConfinedWithin(home, full)) continue;
      try {
        const st = statSync(full);
        if (!st.isFile() || st.size > MAX_SYNC_ASSET_BYTES) continue;
        const content = readFileSync(full, 'utf8');
        assertNoSecrets(content);
        entries.push({
          relativePath: `skills/${dirent.name}/SKILL.md`,
          kind: 'skill',
          sha256: sha256Utf8(content),
          updatedAtMs: Math.round(st.mtimeMs),
          sizeBytes: Buffer.byteLength(content, 'utf8'),
        });
      } catch {
        // Skip secret-bearing or unreadable skills.
      }
    }
  }

  return {
    generatedAt: now(),
    entries,
  };
}

export function pullWorkspaceAssets(input: {
  readonly homePath: string;
  readonly paths: readonly string[];
}): WorkspaceAssetPullResult {
  const home = ensureHomeWorkspaceStructure(input.homePath);
  const files: WorkspaceAssetFilePayload[] = [];
  const skippedPaths: string[] = [];

  for (const rawPath of input.paths.slice(0, 80)) {
    const validated = validateSyncAssetRelativePath(rawPath);
    const full = join(home, validated.normalizedPath);
    if (!isPathConfinedWithin(home, full)) {
      throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', `Asset escaped Home Workspace: ${rawPath}`, 403);
    }
    if (!existsSync(full)) {
      skippedPaths.push(validated.normalizedPath);
      continue;
    }
    const st = statSync(full);
    if (!st.isFile() || st.size > MAX_SYNC_ASSET_BYTES) {
      skippedPaths.push(validated.normalizedPath);
      continue;
    }
    const content = readFileSync(full, 'utf8');
    // HARD SECRET GUARD: refuse to export any asset containing detected secrets!
    assertNoSecrets(content);
    files.push({
      relativePath: validated.normalizedPath,
      kind: validated.kind,
      sha256: sha256Utf8(content),
      updatedAtMs: Math.round(st.mtimeMs),
      content,
    });
  }

  return { files, skippedPaths };
}

/**
 * Computes which asset paths from a remote peer's manifest need to be pulled locally.
 * - Case Law: pull whenever SHA-256 differs (so record-level CRDT merge can union concurrent edits!).
 * - Skills: pull when missing locally, or remote `updatedAtMs > local.updatedAtMs`, or equal timestamp with larger SHA-256.
 */
export function selectPathsToPullFromManifest(
  localManifest: WorkspaceAssetManifest,
  remoteManifest: WorkspaceAssetManifest,
): string[] {
  const localByPath = new Map(localManifest.entries.map((e) => [e.relativePath, e]));
  const toPull: string[] = [];

  for (const remote of remoteManifest.entries) {
    const local = localByPath.get(remote.relativePath);
    if (!local) {
      toPull.push(remote.relativePath);
      continue;
    }
    if (local.sha256 === remote.sha256) continue;
    if (remote.kind === 'case_law') {
      toPull.push(remote.relativePath);
      continue;
    }
    if (
      remote.updatedAtMs > local.updatedAtMs ||
      (remote.updatedAtMs === local.updatedAtMs && remote.sha256 > local.sha256)
    ) {
      toPull.push(remote.relativePath);
    }
  }

  return toPull;
}

export function mergePulledWorkspaceAssets(input: {
  readonly homePath: string;
  readonly files: readonly WorkspaceAssetFilePayload[];
}): WorkspaceAssetMergeResult {
  const home = ensureHomeWorkspaceStructure(input.homePath);
  ensureCaseLawStructure(home);
  let mergedCaseFiles = 0;
  let mergedSkillFiles = 0;
  const updatedPaths: string[] = [];

  for (const file of input.files) {
    const validated = validateSyncAssetRelativePath(file.relativePath);
    if (Buffer.byteLength(file.content, 'utf8') > MAX_SYNC_ASSET_BYTES) {
      throw new TailAgentError('ASSET_TOO_LARGE', `Synced asset exceeds ${MAX_SYNC_ASSET_BYTES} bytes`, 413);
    }
    // HARD SECRET GUARD: refuse to accept any payload containing detected secrets!
    assertNoSecrets(file.content);

    const targetPath = join(home, validated.normalizedPath);
    if (!isPathConfinedWithin(home, targetPath)) {
      throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', `Asset escaped Home Workspace: ${file.relativePath}`, 403);
    }

    if (validated.kind === 'case_law') {
      const scope = validated.scopeOrSlug;
      const localContent = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';
      const localRecords = localContent ? parseCaseLawMarkdown(localContent, scope, targetPath) : [];
      const remoteRecords = parseCaseLawMarkdown(file.content, scope, targetPath);
      const merged = mergeCaseLawRecordLists(localRecords, remoteRecords);
      const nextMarkdown = serializeCaseLawMarkdown(scope, merged);
      assertNoSecrets(nextMarkdown);
      if (nextMarkdown !== localContent) {
        atomicWriteUtf8(targetPath, nextMarkdown);
        mergedCaseFiles += 1;
        updatedPaths.push(validated.normalizedPath);
      }
      continue;
    }

    // Skill: LWW by updatedAtMs + deterministic SHA-256 tie-break
    let shouldWrite = !existsSync(targetPath);
    if (!shouldWrite) {
      const localContent = readFileSync(targetPath, 'utf8');
      const localSha = sha256Utf8(localContent);
      const remoteSha = sha256Utf8(file.content);
      if (localSha !== remoteSha) {
        const localMtime = Math.round(statSync(targetPath).mtimeMs);
        if (
          file.updatedAtMs > localMtime ||
          (file.updatedAtMs === localMtime && remoteSha > localSha)
        ) {
          shouldWrite = true;
        }
      }
    }
    if (shouldWrite) {
      atomicWriteUtf8(targetPath, file.content, file.updatedAtMs);
      mergedSkillFiles += 1;
      updatedPaths.push(validated.normalizedPath);
    }
  }

  return { mergedCaseFiles, mergedSkillFiles, updatedPaths };
}
