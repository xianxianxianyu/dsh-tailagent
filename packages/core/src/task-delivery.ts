import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isPathConfinedWithin } from './home-workspace.ts';
import type { TaskVerificationEvidence } from './task-telemetry.ts';
import { TailAgentError, type MergeStrategy } from './types.ts';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 20_000;
const GH_TIMEOUT_MS = 30_000;

export const DEFAULT_MAX_FILE_DIFF_BYTES = 24 * 1024;
export const DEFAULT_MAX_TOTAL_DIFF_BYTES = 120 * 1024;
export const DEFAULT_MAX_DIFF_FILES = 60;
const MAX_INLINE_HTML_ARTIFACT_BYTES = 200 * 1024;
const MAX_INLINE_IMAGE_ARTIFACT_BYTES = 2 * 1024 * 1024;

export type TaskFileChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'copied';

export interface TaskFileChange {
  readonly path: string;
  readonly previousPath?: string;
  readonly status: TaskFileChangeStatus;
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
  readonly diff: string;
  readonly diffBytes: number;
  readonly truncated: boolean;
}

export interface TaskDeliveryArtifact {
  readonly id: string;
  readonly name: string;
  readonly kind: 'html' | 'image' | 'file';
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly relativePath?: string;
  readonly htmlContent?: string;
  readonly dataUrl?: string;
  readonly blobUrl?: string;
}

export interface TaskChangesResult {
  readonly taskId: string;
  readonly peerId: string;
  readonly workDirLabel: string;
  readonly branch: string | null;
  readonly baseBranch: string | null;
  readonly headSha: string | null;
  readonly isLinkedWorktree: boolean;
  readonly isDirty: boolean;
  readonly statusPorcelain: readonly string[];
  readonly diffStat: string;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
  readonly totalFiles: number;
  readonly files: readonly TaskFileChange[];
  readonly truncated: boolean;
  readonly totalDiffBytes: number;
  readonly verification: TaskVerificationEvidence | null;
  readonly artifacts: readonly TaskDeliveryArtifact[];
}

export type TaskLandMode = 'merge' | 'pr';

export interface TaskLandInput {
  readonly workDir: string;
  readonly mode: TaskLandMode;
  readonly confirmed: boolean;
  readonly strategy?: MergeStrategy;
  readonly baseBranch?: string | null;
  readonly prTitle?: string;
  readonly prBody?: string;
  readonly ghBin?: string;
}

export interface TaskLandResult {
  readonly ok: true;
  readonly mode: TaskLandMode;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly mergeCommitSha?: string;
  readonly prUrl?: string;
  readonly prNumber?: number | null;
  readonly message: string;
}

export interface TaskCleanupWorktreeInput {
  readonly workDir: string;
  readonly homeWorkspacePath: string;
  readonly force?: boolean;
}

export interface TaskCleanupWorktreeResult {
  readonly ok: true;
  readonly removedPath: string;
  readonly mainRootPath: string;
  readonly forced: boolean;
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const res = await execFileAsync('git', ['-C', cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 12 * 1024 * 1024,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  return res.stdout;
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

export interface WorktreeInspection {
  readonly isGitRepo: boolean;
  readonly isLinkedWorktree: boolean;
  readonly realWorkDir: string;
  readonly mainRootPath: string | null;
  readonly branch: string | null;
  readonly headSha: string | null;
}

/**
 * Dual-verified linked git worktree detection using safe `execFile('git', ...)`:
 * 1. `<workDir>/.git` must be a regular file (linked worktree pointer), never a `.git/` directory.
 * 2. `realpath(git rev-parse --git-dir)` must differ from `realpath(git rev-parse --git-common-dir)`.
 * 3. `git worktree list --porcelain` must list `<workDir>` as a non-primary linked worktree.
 */
export async function inspectLinkedGitWorktree(workDir: string): Promise<WorktreeInspection> {
  const realWorkDir = safeRealpath(workDir);
  if (!existsSync(realWorkDir)) {
    return {
      isGitRepo: false,
      isLinkedWorktree: false,
      realWorkDir,
      mainRootPath: null,
      branch: null,
      headSha: null,
    };
  }

  let topLevel: string;
  try {
    topLevel = safeRealpath((await runGit(realWorkDir, ['rev-parse', '--show-toplevel'])).trim());
  } catch {
    return {
      isGitRepo: false,
      isLinkedWorktree: false,
      realWorkDir,
      mainRootPath: null,
      branch: null,
      headSha: null,
    };
  }

  let branch: string | null = null;
  let headSha: string | null = null;
  try {
    const b = (await runGit(realWorkDir, ['branch', '--show-current'])).trim();
    branch = b || null;
  } catch {
    branch = null;
  }
  try {
    const s = (await runGit(realWorkDir, ['rev-parse', '--short', 'HEAD'])).trim();
    headSha = s || null;
  } catch {
    headSha = null;
  }

  // Must match top-level checkout directory to be considered a removable worktree root.
  if (topLevel !== realWorkDir) {
    return {
      isGitRepo: true,
      isLinkedWorktree: false,
      realWorkDir,
      mainRootPath: topLevel,
      branch,
      headSha,
    };
  }

  let gitDirReal: string;
  let commonDirReal: string;
  try {
    const rawGitDir = (await runGit(realWorkDir, ['rev-parse', '--git-dir'])).trim();
    const rawCommonDir = (await runGit(realWorkDir, ['rev-parse', '--git-common-dir'])).trim();
    gitDirReal = safeRealpath(resolve(realWorkDir, rawGitDir));
    commonDirReal = safeRealpath(resolve(realWorkDir, rawCommonDir));
  } catch {
    return {
      isGitRepo: true,
      isLinkedWorktree: false,
      realWorkDir,
      mainRootPath: topLevel,
      branch,
      headSha,
    };
  }

  const dotGitPath = join(realWorkDir, '.git');
  let dotGitIsFile = false;
  try {
    dotGitIsFile = lstatSync(dotGitPath).isFile();
  } catch {
    dotGitIsFile = false;
  }

  let mainRootPath: string | null = null;
  let listedAsLinked = false;
  try {
    const porcelain = await runGit(realWorkDir, ['worktree', 'list', '--porcelain']);
    const blocks = porcelain.split(/\r?\n\r?\n/).filter((b) => b.trim().length > 0);
    const worktreePaths: string[] = [];
    for (const block of blocks) {
      const match = /^worktree\s+(.+)$/m.exec(block);
      if (match?.[1]) {
        worktreePaths.push(safeRealpath(match[1].trim()));
      }
    }
    if (worktreePaths.length > 0) {
      mainRootPath = worktreePaths[0]!;
      listedAsLinked = worktreePaths.slice(1).includes(realWorkDir);
    }
  } catch {
    mainRootPath = null;
  }

  const isLinkedWorktree = Boolean(
    dotGitIsFile &&
    gitDirReal !== commonDirReal &&
    listedAsLinked &&
    mainRootPath !== null &&
    mainRootPath !== realWorkDir,
  );

  return {
    isGitRepo: true,
    isLinkedWorktree,
    realWorkDir,
    mainRootPath: mainRootPath ?? topLevel,
    branch,
    headSha,
  };
}

function truncateUtf8ByBytes(text: string, maxBytes: number): { readonly text: string; readonly bytes: number; readonly truncated: boolean } {
  const fullBytes = Buffer.byteLength(text, 'utf8');
  if (fullBytes <= maxBytes) {
    return { text, bytes: fullBytes, truncated: false };
  }
  const buf = Buffer.from(text, 'utf8');
  const sliced = buf.subarray(0, Math.max(0, maxBytes)).toString('utf8');
  const cleanCut = sliced.includes('\n') ? sliced.slice(0, sliced.lastIndexOf('\n')) : sliced;
  const out = `${cleanCut}\n... [truncated ${fullBytes - Buffer.byteLength(cleanCut, 'utf8')} bytes]`;
  return {
    text: out,
    bytes: Buffer.byteLength(out, 'utf8'),
    truncated: true,
  };
}

function parseStatusPorcelain(porcelain: string): Array<{
  readonly code: string;
  readonly status: TaskFileChangeStatus;
  readonly path: string;
  readonly previousPath?: string;
}> {
  const out: Array<{
    readonly code: string;
    readonly status: TaskFileChangeStatus;
    readonly path: string;
    readonly previousPath?: string;
  }> = [];
  for (const rawLine of porcelain.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const code = rawLine.slice(0, 2);
    const rest = rawLine.slice(3).trim();
    if (!rest) continue;
    let filePath = rest;
    let previousPath: string | undefined;
    if (rest.includes(' -> ')) {
      const [fromPath, toPath] = rest.split(' -> ');
      if (fromPath && toPath) {
        previousPath = fromPath.replace(/^"|"$/g, '');
        filePath = toPath.replace(/^"|"$/g, '');
      }
    } else {
      filePath = rest.replace(/^"|"$/g, '');
    }
    let status: TaskFileChangeStatus = 'modified';
    if (code === '??') status = 'untracked';
    else if (code.includes('A')) status = 'added';
    else if (code.includes('D')) status = 'deleted';
    else if (code.includes('R')) status = 'renamed';
    else if (code.includes('C')) status = 'copied';
    out.push({
      code,
      status,
      path: filePath,
      ...(previousPath ? { previousPath } : {}),
    });
  }
  return out;
}

function parseNumstat(output: string): Map<string, { readonly additions: number; readonly deletions: number; readonly binary: boolean }> {
  const map = new Map<string, { readonly additions: number; readonly deletions: number; readonly binary: boolean }>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [addRaw, delRaw, ...pathParts] = parts;
    const rawPath = pathParts.join('\t').trim();
    // Handle git rename numstat format: `dir/{old => new}/file` or `old => new`
    const normalizedPath = rawPath.includes(' => ')
      ? rawPath.replace(/\{[^}]*=>\s*([^}]*)\}/g, '$1').replace(/^.*=>\s*/, '').replace(/\/+/g, '/')
      : rawPath;
    const binary = addRaw === '-' || delRaw === '-';
    const additions = binary ? 0 : Math.max(0, Number.parseInt(addRaw ?? '0', 10) || 0);
    const deletions = binary ? 0 : Math.max(0, Number.parseInt(delRaw ?? '0', 10) || 0);
    map.set(normalizedPath, { additions, deletions, binary });
  }
  return map;
}

function synthesizeUntrackedFileDiff(
  workDir: string,
  relPath: string,
  maxBytes: number,
): { readonly diff: string; readonly additions: number; readonly binary: boolean; readonly truncated: boolean } {
  const fullPath = resolve(workDir, relPath);
  if (!isPathConfinedWithin(workDir, fullPath) || !existsSync(fullPath)) {
    return { diff: '', additions: 0, binary: false, truncated: false };
  }
  try {
    const st = statSync(fullPath);
    if (!st.isFile()) return { diff: '', additions: 0, binary: false, truncated: false };
    const readCap = Math.min(st.size, maxBytes + 4096);
    const buf = readFileSync(fullPath).subarray(0, readCap);
    // Simple binary sniff: NUL byte in first 4KB
    const sniffSlice = buf.subarray(0, Math.min(buf.length, 4096));
    if (sniffSlice.includes(0)) {
      return {
        diff: `Binary file ${relPath} (${st.size} bytes)`,
        additions: 0,
        binary: true,
        truncated: false,
      };
    }
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/);
    const header = [
      `diff --git a/${relPath} b/${relPath}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${relPath}`,
      `@@ -0,0 +1,${lines.length} @@`,
    ];
    const body = lines.map((l) => `+${l}`);
    const fullDiff = [...header, ...body].join('\n');
    const clipped = truncateUtf8ByBytes(fullDiff, maxBytes);
    return {
      diff: clipped.text,
      additions: lines.length,
      binary: false,
      truncated: clipped.truncated || st.size > readCap,
    };
  } catch {
    return { diff: '', additions: 0, binary: false, truncated: false };
  }
}

async function resolveDefaultBaseBranch(workDir: string, preferred?: string | null): Promise<string | null> {
  const candidates = [
    preferred?.trim() || '',
    'main',
    'master',
  ].filter(Boolean);
  for (const cand of candidates) {
    try {
      await runGit(workDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${cand}`]);
      return cand;
    } catch {
      // try next
    }
  }
  return null;
}

function collectArtifactsFromDir(dirPath: string, prefix: string): TaskDeliveryArtifact[] {
  if (!existsSync(dirPath)) return [];
  const artifacts: TaskDeliveryArtifact[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dirPath);
  } catch {
    return [];
  }
  for (const name of entries.slice(0, 20)) {
    if (name.startsWith('.')) continue;
    const full = join(dirPath, name);
    try {
      const st = statSync(full);
      if (!st.isFile()) continue;
      const ext = extname(name).toLowerCase();
      if (ext === '.html' || ext === '.htm') {
        const htmlContent = st.size <= MAX_INLINE_HTML_ARTIFACT_BYTES
          ? readFileSync(full, 'utf8')
          : readFileSync(full, 'utf8').slice(0, MAX_INLINE_HTML_ARTIFACT_BYTES);
        artifacts.push({
          id: `art:${prefix}:${name}`,
          name,
          kind: 'html',
          mimeType: 'text/html',
          sizeBytes: st.size,
          relativePath: `${prefix}/${name}`,
          htmlContent,
        });
      } else if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.gif' || ext === '.svg') {
        const mime = ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.gif'
              ? 'image/gif'
              : ext === '.svg'
                ? 'image/svg+xml'
                : 'image/jpeg';
        const dataUrl = st.size <= MAX_INLINE_IMAGE_ARTIFACT_BYTES
          ? `data:${mime};base64,${readFileSync(full).toString('base64')}`
          : undefined;
        artifacts.push({
          id: `art:${prefix}:${name}`,
          name,
          kind: 'image',
          mimeType: mime,
          sizeBytes: st.size,
          relativePath: `${prefix}/${name}`,
          ...(dataUrl ? { dataUrl } : {}),
        });
      }
    } catch {
      // ignore unreadable entry
    }
  }
  return artifacts;
}

export async function inspectTaskChanges(input: {
  readonly taskId: string;
  readonly peerId: string;
  readonly workDir: string;
  readonly baseBranch?: string | null;
  readonly maxFileDiffBytes?: number;
  readonly maxTotalDiffBytes?: number;
  readonly verification?: TaskVerificationEvidence | null;
  readonly extraArtifactDirs?: readonly string[];
  readonly extraArtifacts?: readonly TaskDeliveryArtifact[];
}): Promise<TaskChangesResult> {
  const maxFileBytes = Math.max(512, input.maxFileDiffBytes ?? DEFAULT_MAX_FILE_DIFF_BYTES);
  const maxTotalBytes = Math.max(maxFileBytes, input.maxTotalDiffBytes ?? DEFAULT_MAX_TOTAL_DIFF_BYTES);

  const wt = await inspectLinkedGitWorktree(input.workDir);
  if (!wt.isGitRepo) {
    throw new TailAgentError('NOT_A_GIT_REPO', `Directory is not a git repository: ${basename(input.workDir)}`, 400);
  }

  const realDir = wt.realWorkDir;
  const baseBranch = await resolveDefaultBaseBranch(realDir, input.baseBranch);
  const porcelainRaw = await runGit(realDir, ['status', '--porcelain']);
  const statusLines = porcelainRaw
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean);
  const parsedStatus = parseStatusPorcelain(porcelainRaw);
  const isDirty = parsedStatus.length > 0;

  // Decide diff mode: working tree diff if dirty; otherwise committed branch diff vs baseBranch if on feature branch.
  const compareCommittedBranch = !isDirty && Boolean(baseBranch && wt.branch && wt.branch !== baseBranch);

  let diffStat = '';
  const files: TaskFileChange[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  let totalDiffBytes = 0;
  let anyTruncated = false;

  if (compareCommittedBranch && baseBranch) {
    const range = `${baseBranch}...HEAD`;
    try {
      diffStat = (await runGit(realDir, ['diff', '--stat', range])).trim();
    } catch {
      diffStat = '';
    }
    const nameStatusOut = await runGit(realDir, ['diff', '--name-status', range]).catch(() => '');
    const numstatOut = await runGit(realDir, ['diff', '--numstat', range]).catch(() => '');
    const numstatMap = parseNumstat(numstatOut);

    const branchEntries = nameStatusOut
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (branchEntries.length > DEFAULT_MAX_DIFF_FILES) {
      anyTruncated = true;
    }

    for (const line of branchEntries.slice(0, DEFAULT_MAX_DIFF_FILES)) {
      const cols = line.split('\t');
      const code = cols[0] ?? 'M';
      const filePath = cols.length >= 3 ? cols[2]! : cols[1]!;
      const previousPath = cols.length >= 3 ? cols[1] : undefined;
      if (!filePath) continue;

      const status: TaskFileChangeStatus =
        code.startsWith('A')
          ? 'added'
          : code.startsWith('D')
            ? 'deleted'
            : code.startsWith('R')
              ? 'renamed'
              : code.startsWith('C')
                ? 'copied'
                : 'modified';
      const stat = numstatMap.get(filePath) ?? { additions: 0, deletions: 0, binary: false };
      totalAdditions += stat.additions;
      totalDeletions += stat.deletions;

      const remainingTotal = Math.max(0, maxTotalBytes - totalDiffBytes);
      let diffText = '';
      let diffBytes = 0;
      let fileTruncated = false;

      if (remainingTotal <= 0) {
        fileTruncated = true;
        anyTruncated = true;
        diffText = '... [diff omitted: total diff byte budget exceeded]';
        diffBytes = Buffer.byteLength(diffText, 'utf8');
      } else {
        const rawDiff = await runGit(realDir, ['diff', range, '--', filePath]).catch(() => '');
        const clipped = truncateUtf8ByBytes(rawDiff, Math.min(maxFileBytes, remainingTotal));
        diffText = clipped.text;
        diffBytes = clipped.bytes;
        fileTruncated = clipped.truncated;
        if (fileTruncated) anyTruncated = true;
        totalDiffBytes += diffBytes;
      }

      files.push({
        path: filePath,
        ...(previousPath ? { previousPath } : {}),
        status,
        additions: stat.additions,
        deletions: stat.deletions,
        binary: stat.binary,
        diff: diffText,
        diffBytes,
        truncated: fileTruncated,
      });
    }
  } else {
    // Working tree (staged + unstaged + untracked) against HEAD
    let hasHead = Boolean(wt.headSha);
    if (hasHead) {
      diffStat = (await runGit(realDir, ['diff', 'HEAD', '--stat']).catch(() => '')).trim();
    } else {
      diffStat = (await runGit(realDir, ['diff', '--cached', '--stat']).catch(() => '')).trim();
    }
    const numstatOut = hasHead
      ? await runGit(realDir, ['diff', 'HEAD', '--numstat']).catch(() => '')
      : await runGit(realDir, ['diff', '--cached', '--numstat']).catch(() => '');
    const numstatMap = parseNumstat(numstatOut);

    if (parsedStatus.length > DEFAULT_MAX_DIFF_FILES) {
      anyTruncated = true;
    }

    for (const item of parsedStatus.slice(0, DEFAULT_MAX_DIFF_FILES)) {
      const remainingTotal = Math.max(0, maxTotalBytes - totalDiffBytes);
      let additions = 0;
      let deletions = 0;
      let binary = false;
      let diffText = '';
      let diffBytes = 0;
      let fileTruncated = false;

      if (item.status === 'untracked') {
        if (remainingTotal <= 0) {
          fileTruncated = true;
          anyTruncated = true;
          diffText = '... [diff omitted: total diff byte budget exceeded]';
          diffBytes = Buffer.byteLength(diffText, 'utf8');
        } else {
          const syn = synthesizeUntrackedFileDiff(realDir, item.path, Math.min(maxFileBytes, remainingTotal));
          diffText = syn.diff;
          additions = syn.additions;
          binary = syn.binary;
          fileTruncated = syn.truncated;
          diffBytes = Buffer.byteLength(diffText, 'utf8');
          totalDiffBytes += diffBytes;
          if (fileTruncated) anyTruncated = true;
        }
      } else {
        const stat = numstatMap.get(item.path) ?? { additions: 0, deletions: 0, binary: false };
        additions = stat.additions;
        deletions = stat.deletions;
        binary = stat.binary;

        if (remainingTotal <= 0) {
          fileTruncated = true;
          anyTruncated = true;
          diffText = '... [diff omitted: total diff byte budget exceeded]';
          diffBytes = Buffer.byteLength(diffText, 'utf8');
        } else {
          const diffArgs = hasHead
            ? ['diff', 'HEAD', '--', item.path]
            : ['diff', '--cached', '--', item.path];
          const rawDiff = await runGit(realDir, diffArgs).catch(() => '');
          const clipped = truncateUtf8ByBytes(rawDiff, Math.min(maxFileBytes, remainingTotal));
          diffText = clipped.text;
          diffBytes = clipped.bytes;
          fileTruncated = clipped.truncated;
          if (fileTruncated) anyTruncated = true;
          totalDiffBytes += diffBytes;
        }
      }

      totalAdditions += additions;
      totalDeletions += deletions;
      files.push({
        path: item.path,
        ...(item.previousPath ? { previousPath: item.previousPath } : {}),
        status: item.status,
        additions,
        deletions,
        binary,
        diff: diffText,
        diffBytes,
        truncated: fileTruncated,
      });
    }
  }

  // Collect linked artifacts (workspace artifacts/ + any extra artifact dirs + CAS/room artifacts)
  const artifacts: TaskDeliveryArtifact[] = [];
  const seenArtIds = new Set<string>();
  const addArtifacts = (list: readonly TaskDeliveryArtifact[]) => {
    for (const a of list) {
      if (seenArtIds.has(a.id)) continue;
      seenArtIds.add(a.id);
      artifacts.push(a);
    }
  };
  if (input.extraArtifacts) addArtifacts(input.extraArtifacts);
  addArtifacts(collectArtifactsFromDir(join(realDir, 'artifacts'), 'artifacts'));
  for (const extraDir of input.extraArtifactDirs ?? []) {
    addArtifacts(collectArtifactsFromDir(extraDir, basename(extraDir)));
  }

  return {
    taskId: input.taskId,
    peerId: input.peerId,
    workDirLabel: basename(realDir) || 'workspace',
    branch: wt.branch,
    baseBranch,
    headSha: wt.headSha,
    isLinkedWorktree: wt.isLinkedWorktree,
    isDirty,
    statusPorcelain: statusLines.slice(0, 120),
    diffStat,
    totalAdditions,
    totalDeletions,
    totalFiles: files.length,
    files,
    truncated: anyTruncated,
    totalDiffBytes,
    verification: input.verification ?? null,
    artifacts,
  };
}

export async function landTaskBranch(input: TaskLandInput): Promise<TaskLandResult> {
  if (input.confirmed !== true) {
    throw new TailAgentError(
      'CONFIRMATION_REQUIRED',
      `Landing via "${input.mode}" requires explicit confirmed: true`,
      400,
    );
  }

  const wt = await inspectLinkedGitWorktree(input.workDir);
  if (!wt.isGitRepo) {
    throw new TailAgentError('NOT_A_GIT_REPO', 'Task workspace is not a valid git repository', 400);
  }
  if (!wt.branch) {
    throw new TailAgentError('DETACHED_HEAD', 'Cannot land a detached HEAD; checkout a branch first', 409);
  }

  const sourcePorcelain = (await runGit(wt.realWorkDir, ['status', '--porcelain'])).trim();
  if (sourcePorcelain) {
    throw new TailAgentError(
      'SOURCE_WORKTREE_DIRTY',
      'Task worktree has uncommitted changes; commit or clean them before landing',
      409,
    );
  }

  const targetBranch = (await resolveDefaultBaseBranch(wt.realWorkDir, input.baseBranch)) ?? 'main';
  if (wt.branch === targetBranch) {
    throw new TailAgentError(
      'SAME_BRANCH',
      `Source branch "${wt.branch}" is the same as target branch "${targetBranch}"`,
      400,
    );
  }

  if (input.mode === 'merge') {
    const mainRoot = wt.mainRootPath;
    if (!mainRoot || !existsSync(mainRoot)) {
      throw new TailAgentError('MAIN_REPO_NOT_FOUND', 'Could not locate primary repository root for merge', 404);
    }
    const targetPorcelain = (await runGit(mainRoot, ['status', '--porcelain'])).trim();
    if (targetPorcelain) {
      throw new TailAgentError(
        'TARGET_WORKTREE_DIRTY',
        `Primary checkout (${basename(mainRoot)}) has uncommitted changes; refusing merge`,
        409,
      );
    }

    const currentTargetBranch = (await runGit(mainRoot, ['branch', '--show-current'])).trim();
    if (currentTargetBranch !== targetBranch) {
      try {
        await runGit(mainRoot, ['checkout', targetBranch]);
      } catch (err) {
        throw new TailAgentError(
          'TARGET_CHECKOUT_FAILED',
          `Failed to switch primary repo to "${targetBranch}": ${err instanceof Error ? err.message : String(err)}`,
          409,
        );
      }
    }

    const strategy = input.strategy ?? 'merge-no-ff';
    const mergeArgs =
      strategy === 'ff-only'
        ? ['merge', '--ff-only', wt.branch]
        : strategy === 'squash'
          ? ['merge', '--squash', wt.branch]
          : ['merge', '--no-ff', '--no-edit', wt.branch];

    try {
      await runGit(mainRoot, mergeArgs);
      if (strategy === 'squash') {
        await runGit(mainRoot, ['commit', '-m', input.prTitle?.trim() || `Merge ${wt.branch}`]);
      }
    } catch (err) {
      let conflictFiles: string[] = [];
      try {
        const out = await runGit(mainRoot, ['diff', '--name-only', '--diff-filter=U']);
        conflictFiles = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      } catch {
        // ignore
      }
      await runGit(mainRoot, ['merge', '--abort']).catch(() => {});
      throw new TailAgentError(
        'MERGE_CONFLICT',
        conflictFiles.length > 0
          ? `Merge conflict in ${conflictFiles.join(', ')} — aborted cleanly so ${targetBranch} stays clean`
          : `Merge failed and was aborted cleanly: ${err instanceof Error ? err.message : String(err)}`,
        409,
        { details: { conflictFiles } },
      );
    }

    const mergeCommitSha = (await runGit(mainRoot, ['rev-parse', '--short', 'HEAD'])).trim();
    return {
      ok: true,
      mode: 'merge',
      sourceBranch: wt.branch,
      targetBranch,
      mergeCommitSha,
      message: `Merged ${wt.branch} into ${targetBranch} (${mergeCommitSha})`,
    };
  }

  // mode === 'pr': push branch + gh pr create (zero shell interpolation)
  try {
    await runGit(wt.realWorkDir, ['remote', 'get-url', 'origin']);
  } catch {
    throw new TailAgentError('GIT_REMOTE_MISSING', 'Git remote "origin" is not configured for this repository', 400);
  }

  try {
    await runGit(wt.realWorkDir, ['push', '-u', 'origin', wt.branch]);
  } catch (err) {
    throw new TailAgentError(
      'GIT_PUSH_FAILED',
      `Failed to push branch "${wt.branch}" to origin: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }

  const ghBin = input.ghBin?.trim() || 'gh';
  const title = input.prTitle?.trim() || wt.branch;
  const body = input.prBody?.trim() || `Landed from TailAgent task branch \`${wt.branch}\`.`;
  try {
    const res = await execFileAsync(
      ghBin,
      ['pr', 'create', '--title', title, '--body', body, '--base', targetBranch, '--head', wt.branch],
      {
        cwd: wt.realWorkDir,
        timeout: GH_TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        encoding: 'utf8',
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      },
    );
    const out = `${res.stdout}\n${res.stderr}`.trim();
    const urlMatch = /https?:\/\/[^\s]+/i.exec(out);
    const prUrl = urlMatch?.[0];
    const numMatch = prUrl ? /\/pull\/(\d+)/.exec(prUrl) : null;
    const prNumber = numMatch?.[1] ? Number.parseInt(numMatch[1], 10) : null;
    return {
      ok: true,
      mode: 'pr',
      sourceBranch: wt.branch,
      targetBranch,
      ...(prUrl ? { prUrl } : {}),
      prNumber,
      message: prUrl ? `Created PR ${prUrl}` : `Created Pull Request for ${wt.branch}`,
    };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { readonly stderr?: string; readonly stdout?: string };
    if (e.code === 'ENOENT') {
      throw new TailAgentError(
        'GH_UNAVAILABLE',
        'GitHub CLI ("gh") is not installed or not on PATH. Install gh or push/open the PR manually.',
        503,
      );
    }
    const combined = `${e.stderr ?? ''}\n${e.stdout ?? ''}\n${e.message ?? ''}`;
    if (/not logged into|gh auth login|authentication|401/i.test(combined)) {
      throw new TailAgentError(
        'GH_UNAUTHENTICATED',
        'GitHub CLI ("gh") is not authenticated. Run `gh auth login` first.',
        401,
      );
    }
    throw new TailAgentError(
      'GH_PR_CREATE_FAILED',
      `gh pr create failed: ${(e.stderr || e.message || String(err)).trim().slice(0, 320)}`,
      502,
    );
  }
}

/**
 * HARD SAFETY GUARD:
 * - Strictly refuses removing the Home Workspace (or any ancestor/descendant of it).
 * - Strictly refuses removing a primary repository root checkout or non-git directory.
 * - ONLY removes a verified linked git worktree via `git worktree remove`.
 * - Refuses removing a dirty worktree unless `force: true` is explicitly passed after confirmation.
 */
export async function cleanupTaskWorktree(input: TaskCleanupWorktreeInput): Promise<TaskCleanupWorktreeResult> {
  const realTarget = safeRealpath(input.workDir);
  const realHome = safeRealpath(input.homeWorkspacePath);

  if (
    realTarget === realHome ||
    isPathConfinedWithin(realHome, realTarget) ||
    isPathConfinedWithin(realTarget, realHome)
  ) {
    throw new TailAgentError(
      'WORKTREE_CLEANUP_FORBIDDEN',
      'Refusing to remove TailAgent Home Workspace or any path overlapping it',
      403,
    );
  }

  const wt = await inspectLinkedGitWorktree(realTarget);
  if (!wt.isGitRepo || !wt.isLinkedWorktree || !wt.mainRootPath || wt.mainRootPath === wt.realWorkDir) {
    throw new TailAgentError(
      'WORKTREE_CLEANUP_FORBIDDEN',
      'Refusing to remove a primary repository root or non-worktree directory; only isolated linked git worktrees may be cleaned up',
      403,
    );
  }

  const porcelain = (await runGit(wt.realWorkDir, ['status', '--porcelain'])).trim();
  const dirtyLines = porcelain ? porcelain.split(/\r?\n/).filter(Boolean) : [];
  if (dirtyLines.length > 0 && input.force !== true) {
    throw new TailAgentError(
      'WORKTREE_DIRTY',
      `Worktree has ${dirtyLines.length} uncommitted change(s). Confirm force removal to discard them.`,
      409,
      { details: { dirtyCount: dirtyLines.length } },
    );
  }

  const args = input.force === true
    ? ['worktree', 'remove', '--force', wt.realWorkDir]
    : ['worktree', 'remove', wt.realWorkDir];
  try {
    await runGit(wt.mainRootPath, args);
  } catch (err) {
    throw new TailAgentError(
      'WORKTREE_REMOVE_FAILED',
      `git worktree remove failed: ${err instanceof Error ? err.message : String(err)}`,
      500,
    );
  }

  return {
    ok: true,
    removedPath: wt.realWorkDir,
    mainRootPath: wt.mainRootPath,
    forced: input.force === true,
  };
}
