import type { WorkspaceSkillIndexEntry } from './skills-index.ts';
import { formatSkillsIndexForMouth } from './skills-index.ts';

/** Hard Layer 1 token ceiling for Mouth's Constitution system prompt. */
export const MOUTH_CONSTITUTION_MAX_TOKENS = 800;

/**
 * Layer 0 — Hard Tool Surface Whitelist for Mouth (Flash).
 * Mouth ONLY mounts read-only inspection and the 10 consolidated compact `ta_*` tools.
 * Arbitrary repo-write, shell, and demoted low-frequency pairing/admin tools are NEVER allowed.
 */
export const MOUTH_ALLOWED_READONLY_FS_TOOLS: readonly string[] = [
  'read_file',
  'read',
  'view_file',
  'list_dir',
  'list_directory',
  'ls',
  'glob',
  'grep',
  'find_by_name',
  'grep_search',
  'search_files',
  'stat',
  'cat',
  'head',
  'tail',
];

export const MOUTH_ALLOWED_TAILAGENT_TOOLS: readonly string[] = [
  'ta_workspace',
  'ta_task',
  'ta_session',
  'ta_catalog',
  'ta_caselaw',
  'ta_memory',
  'ta_brain_plan',
  'ta_plan_execute',
  'ta_room',
  'ta_fleet_watch',
];

/**
 * Layer 0 — Strict Tool Allowlists for Hand sessions (`DshHandRunner` / `ToolKernelServer`).
 * Blocks all Mouth/admin/planning/room tools (`ta_brain_plan`, `ta_plan_execute`, `ta_room`,
 * `ta_fleet_watch`, `ta_memory`, `tailagent_*`, `cua_run_code`, `workflow`, `plugin_manager`,
 * `schedule_*`, `subagent*`, `ask_user_question`).
 */
export const HAND_RO_ALLOWED_FS_TOOLS: readonly string[] = [
  'read',
  'read_file',
  'view_file',
  'list_dir',
  'list_directory',
  'ls',
  'glob',
  'grep',
  'find_by_name',
  'grep_search',
  'search_files',
  'stat',
];

export const HAND_RW_ALLOWED_NATIVE_TOOLS: readonly string[] = [
  ...HAND_RO_ALLOWED_FS_TOOLS,
  'read_image',
  'write',
  'write_file',
  'write_to_file',
  'edit',
  'edit_file',
  'apply_patch',
  'patch_file',
  'create_file',
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
  'replace_file_content',
  'multi_replace_file_content',
  'mkdir',
  'bash',
  'sh',
  'zsh',
  'pwsh',
  'powershell',
  'run_command',
  'execute_command',
];

export const HAND_RO_ALLOWED_TAILAGENT_TOOLS: readonly string[] = [
  'ta_workspace',
  'ta_task',
  'ta_session',
  'ta_catalog',
  'ta_caselaw',
  'ta_hand_progress',
];

export const HAND_RW_ALLOWED_TAILAGENT_TOOLS: readonly string[] = [
  'ta_workspace',
  'ta_catalog',
  'ta_caselaw',
  'ta_hand_progress',
];

const MOUTH_ALLOWED_TOOL_SET = new Set<string>([
  ...MOUTH_ALLOWED_READONLY_FS_TOOLS,
  ...MOUTH_ALLOWED_TAILAGENT_TOOLS,
]);

const HAND_RO_ALLOWED_TOOL_SET = new Set<string>([
  ...HAND_RO_ALLOWED_FS_TOOLS,
  ...HAND_RO_ALLOWED_TAILAGENT_TOOLS,
]);

const HAND_RW_ALLOWED_TOOL_SET = new Set<string>([
  ...HAND_RW_ALLOWED_NATIVE_TOOLS,
  ...HAND_RW_ALLOWED_TAILAGENT_TOOLS,
]);

/**
 * Pure Layer 0 predicate for DSH/external Hand sessions (`hand-ro` vs `hand-rw`).
 */
export function isHandToolAllowed(toolName: string, readOnly: boolean): boolean {
  const normalized = toolName.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized.startsWith('tailagent_')) return false;
  if (normalized === 'ta_brain_plan' || normalized === 'ta_plan_execute' || normalized === 'ta_room' || normalized === 'ta_fleet_watch' || normalized === 'ta_memory') {
    return false;
  }
  return readOnly
    ? HAND_RO_ALLOWED_TOOL_SET.has(normalized)
    : HAND_RW_ALLOWED_TOOL_SET.has(normalized);
}

/**
 * Computes the deny list for a Hand session given its inherited tool names.
 */
export function buildHandToolDenyList(
  readOnly: boolean,
  inheritedToolNames?: readonly string[],
): readonly string[] {
  const denied = new Set<string>([
    'tailagent_room_send',
    'tailagent_peers',
    'tailagent_pair_code',
    'tailagent_match',
    'tailagent_dismatch',
    'tailagent_room_create',
    'tailagent_room_invite_lan',
    'tailagent_room_invite_revoke',
    'ask_user_question',
    'ta_brain_plan',
    'ta_plan_execute',
    'ta_room',
    'ta_fleet_watch',
    'ta_memory',
    'cua_run_code',
    'workflow',
    'plugin_manager',
    'schedule_create',
    'schedule_list',
    'schedule_update',
    'schedule_delete',
    'subagent',
    'subagent_fork',
    'todo_write',
    'web_search',
    'web_fetch',
    ...(readOnly ? REPO_MUTATION_AND_SHELL_TOOLS : []),
  ]);
  if (inheritedToolNames) {
    for (const raw of inheritedToolNames) {
      const name = raw.trim();
      if (name && !isHandToolAllowed(name, readOnly)) {
        denied.add(name);
      }
    }
  }
  return [...denied];
}

/**
 * Tools that mutate project repositories or execute arbitrary shell commands.
 * Always denied on BOTH Mouth wake sessions and Read-Only Brain sessions.
 */
export const REPO_MUTATION_AND_SHELL_TOOLS: readonly string[] = [
  'bash',
  'sh',
  'zsh',
  'pwsh',
  'powershell',
  'cmd',
  'shell',
  'terminal',
  'exec',
  'run_command',
  'execute_command',
  'write',
  'write_file',
  'write_to_file',
  'edit',
  'edit_file',
  'apply_patch',
  'patch_file',
  'create_file',
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
  'replace_file_content',
  'multi_replace_file_content',
  'mkdir',
  'notebook_edit',
  'cua_run_code',
  'todo_write',
];

/**
 * Explicit baseline deny list passed to `tools.restrict({ deny })` on Mouth wake sessions.
 * Preserves `tailagent_room_send` and `ask_user_question` first, followed by all repo-write
 * and shell tools so they are stripped from the model's tool schema (0 schema tokens).
 */
export const MOUTH_ALWAYS_DENIED_TOOLS: readonly string[] = [
  'tailagent_room_send',
  'ask_user_question',
  ...REPO_MUTATION_AND_SHELL_TOOLS,
];

/**
 * Explicit baseline deny list for Brain strict read-only sessions (planning, delta-revision, blind-review).
 */
export const BRAIN_READONLY_DENIED_TOOLS: readonly string[] = [
  'tailagent_room_send',
  'ask_user_question',
  ...REPO_MUTATION_AND_SHELL_TOOLS,
];

const REPO_MUTATION_NAME_PATTERN =
  /(?:^|_)(?:bash|sh|zsh|pwsh|powershell|cmd|shell|terminal|exec|run_command|write|edit|patch|delete|remove|move|rename|mkdir|create_file|replace_file)(?:$|_)/i;

/**
 * Pure Layer 0 predicate: returns true ONLY if `toolName` is explicitly whitelisted
 * for Mouth (read-only FS inspection or TailAgent orchestration/memory/planning).
 */
export function isMouthToolAllowed(toolName: string): boolean {
  const normalized = toolName.trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === 'tailagent_room_send' || normalized === 'ask_user_question') {
    return false;
  }
  return MOUTH_ALLOWED_TOOL_SET.has(normalized);
}

/**
 * Pure Layer 0 predicate for Read-Only Brain sessions (planning / delta-revision / blind-review).
 */
export function isBrainReadOnlyToolAllowed(toolName: string): boolean {
  const normalized = toolName.trim().toLowerCase();
  if (!normalized) return false;
  if (BRAIN_READONLY_DENIED_TOOLS.includes(normalized)) {
    return false;
  }
  if (REPO_MUTATION_NAME_PATTERN.test(normalized)) {
    return false;
  }
  return true;
}

/**
 * Computes the complete deny list for a Mouth wake session by combining
 * `MOUTH_ALWAYS_DENIED_TOOLS` with any inherited tool names outside the Mouth whitelist.
 */
export function buildMouthToolDenyList(inheritedToolNames?: readonly string[]): readonly string[] {
  const denied = new Set<string>(MOUTH_ALWAYS_DENIED_TOOLS);
  if (inheritedToolNames) {
    for (const raw of inheritedToolNames) {
      const name = raw.trim();
      if (name && !isMouthToolAllowed(name)) {
        denied.add(name);
      }
    }
  }
  return [...denied];
}

/**
 * Conservative token estimator covering both ASCII and CJK text without external dependencies.
 * Matches typical BPE token ratios closely while biasing slightly high to enforce the 800-token ceiling safely.
 */
export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let cjkCount = 0;
  let asciiCount = 0;
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    } else {
      asciiCount += 1;
    }
  }
  return Math.ceil(asciiCount / 4) + Math.ceil(cjkCount * 1.15);
}

export interface MouthConstitutionOptions {
  readonly agentHandle: string;
  readonly skillsIndex?: readonly WorkspaceSkillIndexEntry[];
  readonly maxSkillsLines?: number;
}

/**
 * Layer 1 — Minimal Constitution System Prompt (<= 800 tokens, Epoch-frozen for KV Prompt Cache).
 * Contains ONLY:
 * 1. Identity & Hard Negative Boundaries
 * 2. 3-Tier Triage Routing Matrix (Tier 0 / Tier 1 / Tier 2)
 * 3. Ultra-terse ui-card / html-artifact rendering hint
 * 4. Optional L2 1-line-per-skill index (NEVER full SKILL.md bodies, ZERO Case Law prose)
 */
export const MOUTH_CONSTITUTION_TARGET_TOKENS = 650;

export function buildMouthConstitution(options: MouthConstitutionOptions): string {
  const handle = options.agentHandle.trim() || 'agent';
  const baseLines = [
    `You are @${handle}, the TailAgent Mouth orchestrator.`,
    '',
    '## Hard Boundaries',
    '- NEVER edit repo code or run shell commands.',
    '- NEVER alter Brain technical `plan` fields; edit user `spec` via `ta_brain_plan(spec_patch)` or send changes to `ta_brain_plan(revise)`.',
    '- Pass exact `verbatimUserMessages` to `ta_brain_plan(create)`; NEVER paraphrase away constraints.',
    '- NEVER fabricate unverified file paths, symbols, or facts.',
    `- Reply in assistant text (auto-posted as @${handle}). NEVER call \`tailagent_room_send\` or \`ask_user_question\`, and never @mention @${handle}.`,
    '',
    '## 3-Tier Triage',
    '- Tier 0 (Q&A/status): use `ta_task(list|get|diff|tail)`, `ta_session`, `ta_workspace`, `ta_catalog`, `ta_memory`, `ta_room`; do NOT wake Brain.',
    '- Tier 1 (clear follow-up on active/idle task): route via `ta_task(steer|run)` or `ta_session(list)`.',
    '- Tier 2 (new feature/bug/cross-file): `ta_brain_plan(create)` -> show `Spec+Plan` + `ui-card` -> on confirm call `ta_plan_execute`.',
    '- Background multi-machine work: `ta_room(board_create|board_post|board_read|board_close)` (depth < 3).',
    '- Use `ta_caselaw(record)` for durable rulings; `ta_fleet_watch` for fleet/PR watches.',
    '',
    '## Rendering',
    '- GFM tables for comparisons; ```ui-card (`select`|`confirm`|`kv`|`form`) for confirmations; ```html-artifact (inline CSS/JS, `--dsw-*`/`--ta-*`, no external network) for visuals.',
  ];

  let rendered = baseLines.join('\n');

  const skills = options.skillsIndex ?? [];
  if (skills.length > 0) {
    const cap = Math.max(0, options.maxSkillsLines ?? 12);
    const chosen: WorkspaceSkillIndexEntry[] = [];
    for (const s of skills.slice(0, cap)) {
      const candidate = [
        rendered,
        '',
        '## L2 Skills Index (pull full body via ta_catalog)',
        formatSkillsIndexForMouth([...chosen, s]),
      ].join('\n');
      if (estimateTokenCount(candidate) > MOUTH_CONSTITUTION_TARGET_TOKENS) {
        break;
      }
      chosen.push(s);
    }
    if (chosen.length > 0) {
      rendered = [
        rendered,
        '',
        '## L2 Skills Index (pull full body via ta_catalog)',
        formatSkillsIndexForMouth(chosen),
      ].join('\n');
    }
  }

  return rendered;
}
