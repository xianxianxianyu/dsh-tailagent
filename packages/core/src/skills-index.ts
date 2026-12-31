import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isPathConfinedWithin } from './home-workspace.ts';

export const MAX_INDEXED_SKILLS = 64;
export const DEFAULT_MAX_MOUNTED_SKILLS = 4;
export const DEFAULT_MAX_SKILL_BODY_BYTES = 16 * 1024;
const FRONTMATTER_SCAN_BYTES = 4 * 1024;

export interface WorkspaceSkillIndexEntry {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly filePath: string;
  readonly oneLine: string;
}

export interface LoadedWorkspaceSkill extends WorkspaceSkillIndexEntry {
  readonly body: string;
  readonly truncated: boolean;
  readonly matchReason: 'explicit' | 'keyword';
  readonly score: number;
}

function readBoundedUtf8(filePath: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } | null {
  if (!existsSync(filePath)) return null;
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return null;
    const buf = readFileSync(filePath);
    if (buf.byteLength === 0) return { text: '', truncated: false };
    if (buf.byteLength <= maxBytes) {
      return { text: buf.toString('utf8').trim(), truncated: false };
    }
    const sliced = buf.subarray(0, maxBytes).toString('utf8').trimEnd();
    return {
      text: `${sliced}\n\n[truncated at ${Math.round(maxBytes / 1024)} KB]`,
      truncated: true,
    };
  } catch {
    return null;
  }
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function parseSkillFrontmatter(
  content: string,
  fallbackSlug: string,
): { readonly name: string; readonly description: string } {
  let name = fallbackSlug;
  let description = '';

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (fmMatch?.[1]) {
    const fm = fmMatch[1];
    const nameMatch = /^\s*name\s*:\s*(.+)$/m.exec(fm);
    if (nameMatch?.[1]) {
      const parsed = unquoteYamlScalar(nameMatch[1]);
      if (parsed) name = parsed.slice(0, 80);
    }
    const descMatch = /^\s*description\s*:\s*(.+)$/m.exec(fm);
    if (descMatch?.[1]) {
      const parsed = unquoteYamlScalar(descMatch[1]);
      if (parsed && parsed !== '|' && parsed !== '>') {
        description = parsed.replace(/\s+/g, ' ').slice(0, 140);
      }
    }
  }

  if (!description) {
    const bodyWithoutFm = fmMatch ? content.slice(fmMatch[0].length) : content;
    for (const rawLine of bodyWithoutFm.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line === '---') continue;
      description = line.replace(/\s+/g, ' ').slice(0, 140);
      break;
    }
  }

  return {
    name,
    description: description || 'Custom workspace skill',
  };
}

/**
 * Layer 2 — Progressive Disclosure Skills Index.
 * Scans `<home>/skills/*\/SKILL.md` (and confined top-level `*.md`) and extracts
 * ONLY a compact 1-line trigger per skill (`slug: 1-line trigger`).
 * Full SKILL.md bodies are NEVER returned here and NEVER injected into Mouth.
 */
export function scanWorkspaceSkillsIndex(homePath: string): readonly WorkspaceSkillIndexEntry[] {
  const skillsDir = join(homePath, 'skills');
  if (!existsSync(skillsDir)) return [];

  const out: WorkspaceSkillIndexEntry[] = [];
  const seenSlugs = new Set<string>();

  try {
    const entries = readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;

      let slug = '';
      let filePath = '';
      if (entry.isDirectory()) {
        const candidate = join(skillsDir, entry.name, 'SKILL.md');
        if (!existsSync(candidate) || !isPathConfinedWithin(skillsDir, candidate)) continue;
        slug = entry.name;
        filePath = candidate;
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const candidate = join(skillsDir, entry.name);
        if (!isPathConfinedWithin(skillsDir, candidate)) continue;
        slug = entry.name.replace(/\.md$/i, '');
        filePath = candidate;
      } else {
        continue;
      }

      if (!slug || seenSlugs.has(slug)) continue;
      seenSlugs.add(slug);

      const snippet = readBoundedUtf8(filePath, FRONTMATTER_SCAN_BYTES)?.text ?? '';
      const parsed = parseSkillFrontmatter(snippet, slug);
      out.push({
        slug,
        name: parsed.name,
        description: parsed.description,
        filePath,
        oneLine: `${slug}: ${parsed.description}`,
      });

      if (out.length >= MAX_INDEXED_SKILLS) break;
    }
  } catch {
    return [];
  }

  return out;
}

/**
 * Formats the compact 1-line-per-skill index for Mouth's Epoch-frozen prefix.
 * Strictly omits full `SKILL.md` bodies.
 */
export function formatSkillsIndexForMouth(entries: readonly WorkspaceSkillIndexEntry[]): string {
  if (entries.length === 0) return '';
  return entries.map((s) => `- ${s.oneLine}`).join('\n');
}

const SKILL_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'onto', 'over', 'under', 'only', 'when', 'where',
  'what', 'which', 'how', 'need', 'want', 'make', 'use', 'using', 'add', 'run', 'get', 'set', 'can', 'not',
]);

function tokenizeForSkillMatch(text: string): readonly string[] {
  const lower = text.trim().toLowerCase();
  if (!lower) return [];
  const tokens = new Set<string>();
  for (const part of lower.split(/[\s,.;:!?()[\]{}<>/\\|"'`~@#$%^&*+=-]+/)) {
    const clean = part.trim();
    if (clean.length >= 3 && !SKILL_STOPWORDS.has(clean)) tokens.add(clean);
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

/**
 * On-demand full `SKILL.md` loader for Brain (planning/review) and Hand (execution).
 * Mounts full skill bodies ONLY when explicitly referenced via `requestedSlugs`
 * or matched deterministically against `query`.
 */
export function loadMatchedSkills(input: {
  readonly homePath: string;
  readonly requestedSlugs?: readonly string[];
  readonly query?: string;
  readonly maxSkills?: number;
  readonly maxBytesPerSkill?: number;
}): readonly LoadedWorkspaceSkill[] {
  const index = scanWorkspaceSkillsIndex(input.homePath);
  if (index.length === 0) return [];

  const maxSkills = Math.max(0, Math.min(12, input.maxSkills ?? DEFAULT_MAX_MOUNTED_SKILLS));
  if (maxSkills === 0) return [];
  const maxBytes = Math.max(512, Math.min(64 * 1024, input.maxBytesPerSkill ?? DEFAULT_MAX_SKILL_BODY_BYTES));
  const skillsDir = join(input.homePath, 'skills');

  const explicitSet = new Set(
    (input.requestedSlugs ?? [])
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

  const queryTokens = input.query ? tokenizeForSkillMatch(input.query) : [];
  const scored: { readonly entry: WorkspaceSkillIndexEntry; readonly matchReason: 'explicit' | 'keyword'; readonly score: number }[] = [];

  for (const entry of index) {
    const slugLower = entry.slug.toLowerCase();
    const nameLower = entry.name.toLowerCase();
    if (explicitSet.has(slugLower) || explicitSet.has(nameLower)) {
      scored.push({ entry, matchReason: 'explicit', score: 1_000 });
      continue;
    }
    if (queryTokens.length === 0) continue;

    let score = 0;
    const descLower = entry.description.toLowerCase();
    for (const tok of queryTokens) {
      if (slugLower === tok || nameLower === tok) score += 10;
      else if (slugLower.includes(tok) || nameLower.includes(tok)) score += 6;
      else if (descLower.includes(tok)) score += 3;
    }
    if (score >= 3) {
      scored.push({ entry, matchReason: 'keyword', score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.entry.slug.localeCompare(b.entry.slug));

  const loaded: LoadedWorkspaceSkill[] = [];
  for (const candidate of scored.slice(0, maxSkills)) {
    if (!isPathConfinedWithin(skillsDir, candidate.entry.filePath)) continue;
    const content = readBoundedUtf8(candidate.entry.filePath, maxBytes);
    if (!content) continue;
    loaded.push({
      ...candidate.entry,
      body: content.text,
      truncated: content.truncated,
      matchReason: candidate.matchReason,
      score: candidate.score,
    });
  }

  return loaded;
}
