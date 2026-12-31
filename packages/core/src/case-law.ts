import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { assertNoSecrets, isPathConfinedWithin } from './home-workspace.ts';
import { TailAgentError, type CaseLawRecord, type CaseLawStatus } from './types.ts';

export const CASE_LAW_PROMOTION_THRESHOLD = 3;
export const DEFAULT_CASE_LAW_RETRIEVE_LIMIT = 5;
export const MAX_CASE_LAW_FIELD_CHARS = 600;
const CASE_LAW_MIN_MATCH_SCORE = 4;
const MAX_HIT_DEDUP_KEYS = 2_048;

const recordedCaseLawHitKeys = new Set<string>();

function claimCaseLawHitDedup(homePath: string, caseId: string, dedupKey: string): boolean {
  const key = `${homePath}::${caseId}::${dedupKey}`;
  if (recordedCaseLawHitKeys.has(key)) {
    return false;
  }
  if (recordedCaseLawHitKeys.size >= MAX_HIT_DEDUP_KEYS) {
    const oldest = recordedCaseLawHitKeys.values().next().value;
    if (oldest !== undefined) recordedCaseLawHitKeys.delete(oldest);
  }
  recordedCaseLawHitKeys.add(key);
  return true;
}

export const STARTER_CASES_README_MD = [
  '# Scoped Case Law (`memory/cases/`)',
  '',
  'Externalized Layer 3 operational rulings loaded ONLY for Brain planning and blind review (never injected into Mouth system prompt).',
  '',
  '- `global.md`: rulings applicable across all repositories.',
  '- `<repoSlug>.md`: rulings scoped strictly to a specific repository.',
  '- Records hitting `>= 3` matches are flagged as promotion candidates to graduate into Layer 0 hard code guards and archive from prose.',
  '',
  '## 4-Field Format',
  '',
  '```markdown',
  '## CL-001',
  '- **Scope**: `global`',
  '- **Status**: `active`',
  '- **Hits**: 0',
  '- **Updated**: 2026-12-30T00:00:00.000Z',
  '- **Trigger**: Exact condition when this ruling applies',
  '- **Wrong Move**: The failure mode to avoid',
  '- **Ruling**: The required invariant or action',
  '- **Evidence**: Concrete commit, test, or incident reference',
  '```',
  '',
].join('\n');

export const STARTER_GLOBAL_CASES_MD = '# Global Case Law\n';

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
      // Ignore cleanup error.
    }
    throw err;
  }
}

export function normalizeCaseLawScope(raw: string | undefined): string {
  const trimmed = (raw ?? 'global').trim().toLowerCase();
  if (!trimmed || trimmed === 'global') return 'global';
  const slug = trimmed
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!slug || slug === '.' || slug === '..' || slug === 'readme') {
    throw new TailAgentError('INVALID_CASE_LAW_SCOPE', `Invalid Case Law scope: ${String(raw)}`, 400);
  }
  return slug;
}

export function isCaseLawStatus(value: unknown): value is CaseLawStatus {
  return value === 'active' || value === 'promoted' || value === 'archived';
}

function sanitizeField(label: string, raw: string): string {
  if (typeof raw !== 'string') {
    throw new TailAgentError('INVALID_CASE_LAW_FIELD', `Case Law field "${label}" must be a string`, 400);
  }
  const clean = raw.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) {
    throw new TailAgentError('INVALID_CASE_LAW_FIELD', `Case Law field "${label}" cannot be empty`, 400);
  }
  if (clean.length > MAX_CASE_LAW_FIELD_CHARS) {
    throw new TailAgentError(
      'CASE_LAW_FIELD_TOO_LONG',
      `Case Law field "${label}" exceeds ${MAX_CASE_LAW_FIELD_CHARS} characters`,
      400,
    );
  }
  assertNoSecrets(clean);
  return clean;
}

export function ensureCaseLawStructure(homePath: string): string {
  const casesDir = join(homePath, 'memory', 'cases');
  mkdirSync(casesDir, { recursive: true, mode: 0o700 });
  const readmePath = join(casesDir, 'README.md');
  if (!existsSync(readmePath)) {
    atomicWriteUtf8(readmePath, STARTER_CASES_README_MD);
  }
  const globalPath = join(casesDir, 'global.md');
  if (!existsSync(globalPath)) {
    atomicWriteUtf8(globalPath, STARTER_GLOBAL_CASES_MD);
  }
  return casesDir;
}

function resolveScopeFilePath(casesDir: string, scope: string): string {
  const normalized = normalizeCaseLawScope(scope);
  const target = join(casesDir, `${normalized}.md`);
  if (!isPathConfinedWithin(casesDir, target)) {
    throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', 'Case Law file path escaped memory/cases/', 403);
  }
  return target;
}

function stripBackticks(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('`') && trimmed.endsWith('`') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseCaseLawMarkdown(
  markdown: string,
  defaultScope: string,
  filePath = '',
): CaseLawRecord[] {
  const records: CaseLawRecord[] = [];
  const headingRe = /^##\s+(CL-\d{3,6})\s*$/gm;
  const matches: { readonly id: string; readonly start: number; readonly bodyStart: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = headingRe.exec(markdown)) !== null) {
    if (!match[1]) continue;
    matches.push({
      id: match[1],
      start: match.index,
      bodyStart: match.index + match[0].length,
    });
  }

  for (let i = 0; i < matches.length; i += 1) {
    const cur = matches[i]!;
    const end = i + 1 < matches.length ? matches[i + 1]!.start : markdown.length;
    const block = markdown.slice(cur.bodyStart, end);

    const fields = new Map<string, string>();
    for (const rawLine of block.split(/\r?\n/)) {
      const m = /^\s*-\s*\*\*([A-Za-z ]+)\*\*\s*:\s*(.*)$/.exec(rawLine);
      if (m?.[1] && m[2] !== undefined) {
        fields.set(m[1].trim().toLowerCase(), m[2].trim());
      }
    }

    const rawScope = stripBackticks(fields.get('scope') ?? defaultScope);
    const scope = (() => {
      try {
        return normalizeCaseLawScope(rawScope);
      } catch {
        return normalizeCaseLawScope(defaultScope);
      }
    })();
    const rawStatus = stripBackticks(fields.get('status') ?? 'active').toLowerCase();
    const status: CaseLawStatus = isCaseLawStatus(rawStatus) ? rawStatus : 'active';
    const rawHits = Number.parseInt(stripBackticks(fields.get('hits') ?? '0'), 10);
    const hits = Number.isFinite(rawHits) && rawHits >= 0 ? rawHits : 0;
    const updatedAt = stripBackticks(fields.get('updated') ?? fields.get('updatedat') ?? '') || new Date(0).toISOString();
    const trigger = (fields.get('trigger') ?? '').trim();
    const wrongMove = (fields.get('wrong move') ?? '').trim();
    const ruling = (fields.get('ruling') ?? '').trim();
    const evidence = (fields.get('evidence') ?? '').trim();

    if (!trigger || !wrongMove || !ruling || !evidence) {
      continue;
    }

    records.push({
      id: cur.id,
      scope,
      hits,
      status,
      updatedAt,
      trigger,
      wrongMove,
      ruling,
      evidence,
      promotionCandidate: status === 'active' && hits >= CASE_LAW_PROMOTION_THRESHOLD,
      ...(filePath ? { filePath } : {}),
    });
  }

  return records;
}

export function serializeCaseLawMarkdown(scope: string, records: readonly CaseLawRecord[]): string {
  const normalizedScope = normalizeCaseLawScope(scope);
  const title = normalizedScope === 'global' ? '# Global Case Law' : `# Case Law: ${normalizedScope}`;
  const sections: string[] = [title];

  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id));
  for (const rec of sorted) {
    sections.push(
      [
        `## ${rec.id}`,
        `- **Scope**: \`${rec.scope}\``,
        `- **Status**: \`${rec.status}\``,
        `- **Hits**: ${rec.hits}`,
        `- **Updated**: ${rec.updatedAt}`,
        `- **Trigger**: ${rec.trigger}`,
        `- **Wrong Move**: ${rec.wrongMove}`,
        `- **Ruling**: ${rec.ruling}`,
        `- **Evidence**: ${rec.evidence}`,
      ].join('\n'),
    );
  }

  return `${sections.join('\n\n')}\n`;
}

function readAllCaseLawFiles(homePath: string): {
  readonly casesDir: string;
  readonly byScope: Map<string, { readonly filePath: string; readonly records: CaseLawRecord[] }>;
} {
  const casesDir = ensureCaseLawStructure(homePath);
  const byScope = new Map<string, { readonly filePath: string; readonly records: CaseLawRecord[] }>();

  try {
    const entries = readdirSync(casesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith('.md')) continue;
      if (entry.name.toLowerCase() === 'readme.md') continue;
      const full = join(casesDir, entry.name);
      if (!isPathConfinedWithin(casesDir, full)) continue;
      const rawScope = entry.name.replace(/\.md$/i, '');
      let scope: string;
      try {
        scope = normalizeCaseLawScope(rawScope);
      } catch {
        continue;
      }
      const content = readFileSync(full, 'utf8');
      const parsed = parseCaseLawMarkdown(content, scope, full);
      byScope.set(scope, { filePath: full, records: parsed });
    }
  } catch {
    // Return partial/empty safely.
  }

  return { casesDir, byScope };
}

function allocateNextCaseLawId(allRecords: readonly CaseLawRecord[]): string {
  let maxNum = 0;
  for (const rec of allRecords) {
    const m = /^CL-(\d+)$/.exec(rec.id);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `CL-${String(maxNum + 1).padStart(3, '0')}`;
}

export function listCaseLaw(input: {
  readonly homePath: string;
  readonly scope?: string;
  readonly status?: CaseLawStatus;
}): readonly CaseLawRecord[] {
  const { byScope } = readAllCaseLawFiles(input.homePath);
  const filterScope = input.scope ? normalizeCaseLawScope(input.scope) : undefined;
  const out: CaseLawRecord[] = [];

  for (const [scope, bucket] of byScope) {
    if (filterScope && scope !== filterScope) continue;
    for (const rec of bucket.records) {
      if (input.status && rec.status !== input.status) continue;
      out.push(rec);
    }
  }

  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function recordCaseLaw(input: {
  readonly homePath: string;
  readonly scope?: string;
  readonly trigger: string;
  readonly wrongMove: string;
  readonly ruling: string;
  readonly evidence: string;
  readonly id?: string;
  readonly now?: () => number;
}): CaseLawRecord {
  const scope = normalizeCaseLawScope(input.scope);
  const trigger = sanitizeField('Trigger', input.trigger);
  const wrongMove = sanitizeField('Wrong Move', input.wrongMove);
  const ruling = sanitizeField('Ruling', input.ruling);
  const evidence = sanitizeField('Evidence', input.evidence);

  const { casesDir, byScope } = readAllCaseLawFiles(input.homePath);
  const allRecords = [...byScope.values()].flatMap((b) => b.records);
  const id = input.id?.trim()
    ? (() => {
        const clean = input.id!.trim().toUpperCase();
        if (!/^CL-\d{3,6}$/.test(clean)) {
          throw new TailAgentError('INVALID_CASE_LAW_ID', `Invalid Case Law ID (expected CL-001): ${input.id}`, 400);
        }
        return clean;
      })()
    : allocateNextCaseLawId(allRecords);

  const filePath = resolveScopeFilePath(casesDir, scope);
  const existingBucket = byScope.get(scope)?.records ?? [];
  const existingIndex = existingBucket.findIndex((r) => r.id === id);
  const nowIso = new Date((input.now ?? Date.now)()).toISOString();

  const existingRecord = existingIndex >= 0 ? existingBucket[existingIndex] : undefined;
  const hits = existingRecord?.hits ?? 0;
  const record: CaseLawRecord = {
    id,
    scope,
    hits,
    status: 'active',
    updatedAt: nowIso,
    trigger,
    wrongMove,
    ruling,
    evidence,
    promotionCandidate: hits >= CASE_LAW_PROMOTION_THRESHOLD,
    filePath,
  };

  const nextRecords = [...existingBucket];
  if (existingIndex >= 0) {
    nextRecords[existingIndex] = record;
  } else {
    nextRecords.push(record);
  }

  const serialized = serializeCaseLawMarkdown(scope, nextRecords);
  assertNoSecrets(serialized);
  atomicWriteUtf8(filePath, serialized);
  return record;
}

export function updateCaseLawStatus(input: {
  readonly homePath: string;
  readonly id: string;
  readonly status: CaseLawStatus;
  readonly now?: () => number;
}): CaseLawRecord {
  const targetId = input.id.trim().toUpperCase();
  if (!/^CL-\d{3,6}$/.test(targetId)) {
    throw new TailAgentError('INVALID_CASE_LAW_ID', `Invalid Case Law ID: ${input.id}`, 400);
  }
  if (!isCaseLawStatus(input.status)) {
    throw new TailAgentError('INVALID_CASE_LAW_STATUS', `Invalid Case Law status: ${String(input.status)}`, 400);
  }

  const { byScope } = readAllCaseLawFiles(input.homePath);
  for (const [scope, bucket] of byScope) {
    const idx = bucket.records.findIndex((r) => r.id === targetId);
    if (idx === -1) continue;
    const prev = bucket.records[idx]!;
    const updated: CaseLawRecord = {
      ...prev,
      status: input.status,
      updatedAt: new Date((input.now ?? Date.now)()).toISOString(),
      promotionCandidate: input.status === 'active' && prev.hits >= CASE_LAW_PROMOTION_THRESHOLD,
    };
    const nextRecords = [...bucket.records];
    nextRecords[idx] = updated;
    const serialized = serializeCaseLawMarkdown(scope, nextRecords);
    assertNoSecrets(serialized);
    atomicWriteUtf8(bucket.filePath, serialized);
    return updated;
  }

  throw new TailAgentError('CASE_LAW_NOT_FOUND', `Case Law record not found: ${targetId}`, 404);
}

const CASE_LAW_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'onto', 'over', 'under', 'only', 'when', 'where',
  'what', 'which', 'how', 'need', 'want', 'make', 'use', 'using', 'add', 'run', 'get', 'set', 'can', 'not',
]);

function tokenizeCaseLawText(text: string): readonly string[] {
  const lower = text.trim().toLowerCase();
  if (!lower) return [];
  const tokens = new Set<string>();
  for (const word of lower.split(/[\s,.;:!?()[\]{}<>/\\|"'`~@#$%^&*+=-]+/)) {
    const clean = word.trim();
    if (clean.length >= 3 && !CASE_LAW_STOPWORDS.has(clean)) tokens.add(clean);
  }
  const cjkRuns = lower.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    tokens.add(run);
    for (let i = 0; i < run.length - 1; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return [...tokens];
}

export interface RetrievedCaseLawEntry {
  readonly record: CaseLawRecord;
  readonly score: number;
}

/**
 * Layer 3 — Deterministic Scoped Case Law Retrieval.
 * Hard-filters to `(scope === repoSlug || scope === 'global') && status === 'active'`.
 * Ranks deterministically by ASCII + CJK trigger/keyword overlap and returns Top-N (default 5)
 * ONLY to Brain during read-only planning & blind review (NEVER Mouth system prompt).
 */
export function retrieveCaseLaw(input: {
  readonly homePath: string;
  readonly repoSlug?: string;
  readonly query: string;
  readonly limit?: number;
  readonly incrementHits?: boolean;
  readonly dedupKey?: string;
  readonly now?: () => number;
}): readonly RetrievedCaseLawEntry[] {
  const limit = Math.max(1, Math.min(20, input.limit ?? DEFAULT_CASE_LAW_RETRIEVE_LIMIT));
  const normalizedRepo = input.repoSlug?.trim() ? normalizeCaseLawScope(input.repoSlug) : undefined;
  const { byScope } = readAllCaseLawFiles(input.homePath);

  const candidates: CaseLawRecord[] = [];
  for (const [scope, bucket] of byScope) {
    if (scope !== 'global' && (!normalizedRepo || scope !== normalizedRepo)) {
      continue;
    }
    for (const rec of bucket.records) {
      if (rec.status !== 'active') continue;
      candidates.push(rec);
    }
  }

  if (candidates.length === 0) return [];

  const queryTokens = tokenizeCaseLawText(input.query);
  const scored: { readonly record: CaseLawRecord; readonly score: number; readonly repoBonus: number }[] = [];

  for (const rec of candidates) {
    const triggerLower = rec.trigger.toLowerCase();
    const wrongLower = rec.wrongMove.toLowerCase();
    const rulingLower = rec.ruling.toLowerCase();
    const evidenceLower = rec.evidence.toLowerCase();
    const repoBonus = normalizedRepo && rec.scope === normalizedRepo ? 1 : 0;

    let score = 0;
    if (queryTokens.length === 0) {
      score = repoBonus > 0 ? 2 : 1;
    } else {
      for (const tok of queryTokens) {
        if (triggerLower.includes(tok)) score += 6;
        else if (wrongLower.includes(tok)) score += 3;
        else if (rulingLower.includes(tok)) score += 2;
        else if (evidenceLower.includes(tok)) score += 1;
      }
    }

    if (queryTokens.length === 0 ? score > 0 : score >= CASE_LAW_MIN_MATCH_SCORE) {
      scored.push({ record: rec, score, repoBonus });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.repoBonus - a.repoBonus ||
      b.record.hits - a.record.hits ||
      a.record.id.localeCompare(b.record.id),
  );

  const top = scored.slice(0, limit);
  if (!input.incrementHits || top.length === 0) {
    return top.map((item) => ({ record: item.record, score: item.score }));
  }

  const dedupKey = input.dedupKey?.trim();
  const hitIds = new Set(
    top
      .map((item) => item.record.id)
      .filter((id) => !dedupKey || claimCaseLawHitDedup(input.homePath, id, dedupKey)),
  );
  if (hitIds.size === 0) {
    return top.map((item) => ({ record: item.record, score: item.score }));
  }
  const nowIso = new Date((input.now ?? Date.now)()).toISOString();
  const updatedById = new Map<string, CaseLawRecord>();

  for (const [scope, bucket] of byScope) {
    let dirty = false;
    const nextRecords = bucket.records.map((rec) => {
      if (!hitIds.has(rec.id)) return rec;
      dirty = true;
      const nextHits = rec.hits + 1;
      const nextRec: CaseLawRecord = {
        ...rec,
        hits: nextHits,
        updatedAt: nowIso,
        promotionCandidate: rec.status === 'active' && nextHits >= CASE_LAW_PROMOTION_THRESHOLD,
      };
      updatedById.set(rec.id, nextRec);
      return nextRec;
    });
    if (dirty) {
      const serialized = serializeCaseLawMarkdown(scope, nextRecords);
      assertNoSecrets(serialized);
      atomicWriteUtf8(bucket.filePath, serialized);
    }
  }

  return top.map((item) => ({
    record: updatedById.get(item.record.id) ?? item.record,
    score: item.score,
  }));
}

export function formatCaseLawForBrain(entries: readonly RetrievedCaseLawEntry[]): string {
  if (entries.length === 0) return '';
  const lines = ['## Relevant Scoped Case Law (Layer 3 — Active Rulings)'];
  for (const { record } of entries) {
    const promo = record.promotionCandidate ? ' [PROMOTION CANDIDATE]' : '';
    lines.push(
      `- **${record.id}** (\`${record.scope}\`, hits=${record.hits}${promo}):`,
      `  - Trigger: ${record.trigger}`,
      `  - Wrong Move: ${record.wrongMove}`,
      `  - Ruling: ${record.ruling}`,
      `  - Evidence: ${record.evidence}`,
    );
  }
  return lines.join('\n');
}

export function formatCaseLawHintsForBrain(entries: readonly RetrievedCaseLawEntry[]): string {
  if (entries.length === 0) return '';
  const lines = ['## Case Law Hints (pull full via ta_caselaw query)'];
  for (const { record } of entries) {
    lines.push(`- ${record.id} [${record.scope}]: ${record.trigger.slice(0, 72)} -> ${record.ruling.slice(0, 96)}`);
  }
  return lines.join('\n');
}
