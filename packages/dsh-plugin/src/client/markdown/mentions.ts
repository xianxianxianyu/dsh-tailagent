import type { RoomMember } from '../../shared/api.ts';

export interface ExtractedMessageMentions {
  readonly leadingMentions: readonly RoomMember[];
  readonly inlineMentions: readonly RoomMember[];
  readonly allMentions: readonly RoomMember[];
  readonly bodyText: string;
}

const MENTION_TOKEN_RE = /(?:^|[\s([【（,;:!?])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})(?![a-zA-Z0-9_@-])/g;
const LEADING_MENTION_PREFIX_RE = /^((?:@[a-zA-Z0-9][a-zA-Z0-9_-]{0,63})(?:[ \t]+@[a-zA-Z0-9][a-zA-Z0-9_-]{0,63})*)(?:([ \t]*\r?\n)|([ \t]+)|$)/;
const GFM_TABLE_SEP_LINE_RE = /^\s*\|?[\s:]*-{3,}[\s:]*(?:\|[\s:]*-{3,}[\s:]*)+\|?\s*$/;

/**
 * Strip fenced code blocks and inline code spans before scanning for @mentions
 * so handles inside code snippets never produce spurious mention pills.
 */
function stripCodeRegionsForMentionScan(source: string): string {
  const lines = source.split('\n');
  const kept: string[] = [];
  let inFence: { readonly char: string; readonly len: number } | null = null;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!inFence) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed);
      if (open?.[1]) {
        inFence = { char: open[1][0]!, len: open[1].length };
        kept.push('');
        continue;
      }
      kept.push(line.replace(/`[^`\n]+`/g, ' '));
    } else {
      const closeRe = new RegExp(`^${inFence.char}{${inFence.len},}\\s*$`);
      if (closeRe.test(trimmed)) {
        inFence = null;
      }
      kept.push('');
    }
  }

  return kept.join('\n');
}

/**
 * Extract room @mentions cleanly without slicing or corrupting block-level Markdown
 * (GFM tables, lists, headings, blockquotes, or fenced code blocks).
 */
export function extractMessageMentions(
  content: string,
  members: readonly RoomMember[],
): ExtractedMessageMentions {
  if (!content || members.length === 0) {
    return {
      leadingMentions: [],
      inlineMentions: [],
      allMentions: [],
      bodyText: content,
    };
  }

  const byHandle = new Map<string, RoomMember>();
  for (const member of members) {
    byHandle.set(member.handle.toLowerCase(), member);
  }

  const leadingMentions: RoomMember[] = [];
  const leadingSeen = new Set<string>();
  let bodyText = content;

  const leadMatch = LEADING_MENTION_PREFIX_RE.exec(content);
  if (leadMatch?.[1]) {
    const rawHandles = leadMatch[1]
      .split(/[ \t]+/)
      .map((tok) => tok.slice(1))
      .filter(Boolean);
    const resolvedLeading: RoomMember[] = [];
    let allMatched = rawHandles.length > 0;
    for (const h of rawHandles) {
      const member = byHandle.get(h.toLowerCase());
      if (!member) {
        allMatched = false;
        break;
      }
      if (!leadingSeen.has(member.handle.toLowerCase())) {
        leadingSeen.add(member.handle.toLowerCase());
        resolvedLeading.push(member);
      }
    }

    if (allMatched && resolvedLeading.length > 0) {
      const remainder = content.slice(leadMatch[0].length);
      const newlineSep = Boolean(leadMatch[2]);
      const firstRemLine = remainder.split(/\r?\n/, 1)[0] ?? '';
      const secondRemLine = remainder.split(/\r?\n/, 2)[1] ?? '';
      // Never strip a same-line leading mention if line 1 is actually part of a GFM table header row.
      const isInlineTableRow = !newlineSep && firstRemLine.includes('|') && GFM_TABLE_SEP_LINE_RE.test(secondRemLine);
      if (!isInlineTableRow) {
        leadingMentions.push(...resolvedLeading);
        bodyText = remainder;
      }
    }
  }

  const scanSource = stripCodeRegionsForMentionScan(bodyText);
  const inlineMentions: RoomMember[] = [];
  const allSeen = new Set<string>(leadingSeen);
  MENTION_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_TOKEN_RE.exec(scanSource)) !== null) {
    const handle = match[1]?.toLowerCase();
    if (!handle || allSeen.has(handle)) continue;
    const member = byHandle.get(handle);
    if (member) {
      allSeen.add(handle);
      inlineMentions.push(member);
    }
  }

  return {
    leadingMentions,
    inlineMentions,
    allMentions: [...leadingMentions, ...inlineMentions],
    bodyText,
  };
}
