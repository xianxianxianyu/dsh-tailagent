import { createHash, randomBytes } from 'node:crypto';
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
import { formatCaseLawHintsForBrain, retrieveCaseLaw } from './case-law.ts';
import { validateContextEnvelope, type ContextEnvelopeInput } from './context-envelope.ts';
import type { HandRunner } from './hand/runner.ts';
import { assertNoSecrets, ensureHomeWorkspaceStructure, isPathConfinedWithin } from './home-workspace.ts';
import { formatSkillsIndexForMouth, scanWorkspaceSkillsIndex } from './skills-index.ts';
import type { LocalTaskPoolManager, TaskLookupMatch, TaskRunResult } from './task-pool.ts';
import type { ToolKernelHandle } from './tool-kernel-server.ts';
import {
  canonicalJson,
  isRecord,
  parseTaskId,
  TailAgentError,
  type BrainPlanArtifact,
  type BrainPlanExecutionResult,
  type BrainPlanSpec,
  type BrainPlanSummary,
  type BrainTechnicalPlacement,
  type BrainTechnicalPlan,
  type ContextEnvelope,
  type LocalTaskRunMode,
  type LocalTaskRunnerKind,
  type ProjectRecord,
  type RoomId,
  type WorkspaceRecord,
} from './types.ts';
import { makeHandSessionId } from './workspace-store.ts';

const PLAN_ID_PATTERN = /^pln_[A-Za-z0-9_-]{6,64}$/;

export const DUAL_SECTION_BRAIN_PLAN_JSON_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    spec: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        summary: { type: 'string' },
        goals: { type: 'array', items: { type: 'string' } },
        scopeItems: { type: 'array', items: { type: 'string' } },
        acceptance: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'summary', 'goals', 'scopeItems', 'acceptance'],
      additionalProperties: false,
    },
    plan: {
      type: 'object',
      properties: {
        targetFiles: { type: 'array', items: { type: 'string' } },
        steps: { type: 'array', items: { type: 'string' } },
        invariants: { type: 'array', items: { type: 'string' } },
        risks: { type: 'array', items: { type: 'string' } },
        placement: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['reuse', 'create'] },
            taskId: { type: ['string', 'null'] },
            workDir: { type: 'string' },
            branchHint: { type: ['string', 'null'] },
            reason: { type: 'string' },
          },
          required: ['action', 'workDir', 'reason'],
          additionalProperties: false,
        },
      },
      required: ['targetFiles', 'steps', 'invariants', 'risks', 'placement'],
      additionalProperties: false,
    },
  },
  required: ['spec', 'plan'],
  additionalProperties: false,
});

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

export function isPlanId(value: unknown): value is string {
  return typeof value === 'string' && PLAN_ID_PATTERN.test(value);
}

export function makePlanId(): string {
  return `pln_${randomBytes(6).toString('hex')}`;
}

/**
 * Computes the deterministic SHA-256 hash over the canonical JSON representation of
 * Brain's technical `plan` section ONLY. Mouth edits to `spec` do NOT alter this hash;
 * any out-of-band mutation to `plan` immediately breaks verification (`ERR_PLAN_TAMPERED`).
 */
export function computeTechnicalPlanHash(plan: BrainTechnicalPlan): string {
  return createHash('sha256').update(canonicalJson(plan), 'utf8').digest('hex');
}

/**
 * Layer 0 Integrity Gate: rejects execution or revision if the technical `plan` section
 * was modified outside Brain's authored `planHash`.
 */
export function verifyTechnicalPlanIntegrity(artifact: BrainPlanArtifact): void {
  const actual = computeTechnicalPlanHash(artifact.plan);
  if (actual !== artifact.planHash) {
    throw new TailAgentError(
      'ERR_PLAN_TAMPERED',
      `Technical plan integrity check failed for ${artifact.planId} (expected ${artifact.planHash.slice(0, 12)}, got ${actual.slice(0, 12)}). Any technical plan change must go through Brain delta revision.`,
      409,
    );
  }
}

function renderPlanArtifactMarkdown(artifact: BrainPlanArtifact): string {
  const lines = [
    `# ${artifact.spec.title}`,
    '',
    `- **Plan ID**: \`${artifact.planId}\``,
    `- **Revision**: \`rev ${artifact.revision}\``,
    `- **Status**: \`${artifact.status}\``,
    `- **Target Repo**: \`${artifact.repoSlug}\` (\`${artifact.targetWorkDir}\`)`,
    `- **Technical Plan Hash (SHA-256)**: \`${artifact.planHash}\``,
    `- **Planning Session**: \`${artifact.planningSessionId ?? 'none'}\``,
    '',
    '## Section A — Spec (User-Facing Scope)',
    artifact.spec.summary,
    '',
    '### Goals',
    ...(artifact.spec.goals.length > 0 ? artifact.spec.goals.map((g) => `- ${g}`) : ['- (none)']),
    '',
    '### Scope Checklist',
    ...(artifact.spec.scopeItems.length > 0 ? artifact.spec.scopeItems.map((s) => `- [ ] ${s}`) : ['- [ ] (none)']),
    '',
    '### Acceptance Criteria',
    ...(artifact.spec.acceptance.length > 0 ? artifact.spec.acceptance.map((a) => `- ${a}`) : ['- (none)']),
    '',
    '## Section B — Technical Plan (Brain-Authored · Immutable Hash Protected)',
    '### Pre-Resolved Task Pool Placement',
    artifact.plan.placement.action === 'reuse' && artifact.plan.placement.taskId
      ? `- **Action**: Reuse existing Task \`${artifact.plan.placement.taskId}\` (${artifact.plan.placement.reason})`
      : `- **Action**: Create new Task (${artifact.plan.placement.reason})`,
    `- **WorkDir**: \`${artifact.plan.placement.workDir}\``,
    ...(artifact.plan.placement.branchHint ? [`- **Branch Hint**: \`${artifact.plan.placement.branchHint}\``] : []),
    '',
    '### Target Files',
    ...(artifact.plan.targetFiles.length > 0 ? artifact.plan.targetFiles.map((f) => `- \`${f}\``) : ['- (inspect during execution)']),
    '',
    '### Steps',
    ...(artifact.plan.steps.length > 0 ? artifact.plan.steps.map((s, idx) => `${idx + 1}. ${s}`) : ['1. Execute verified technical plan']),
    '',
    '### Invariants',
    ...(artifact.plan.invariants.length > 0 ? artifact.plan.invariants.map((inv) => `- ${inv}`) : ['- Preserve existing passing tests and interfaces']),
    '',
    '### Risks',
    ...(artifact.plan.risks.length > 0 ? artifact.plan.risks.map((r) => `- ${r}`) : ['- Verify edge cases before completion']),
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * Formats a dual-section `Spec + Plan` message with a ready-to-render Item 187 `ui-card`
 * confirmation block showing the pre-resolved Task Pool placement (`复用已有 Task <id>` vs `新建 Task`).
 */
export function formatDualSectionPlanCard(
  artifact: BrainPlanArtifact,
  options?: { readonly targetPeer?: string },
): string {
  const shortHash = artifact.planHash.slice(0, 10);
  const placementLabel =
    artifact.plan.placement.action === 'reuse' && artifact.plan.placement.taskId
      ? `复用已有 Task \`${artifact.plan.placement.taskId}\``
      : '新建 Task';

  const uiCard = {
    kind: 'confirm' as const,
    title: `确认执行计划 · ${artifact.spec.title}`,
    subtitle: `${artifact.planId} · rev ${artifact.revision} · sha256:${shortHash}`,
    description: `目标仓库: ${artifact.repoSlug} · Task Pool 落点: ${
      artifact.plan.placement.action === 'reuse' && artifact.plan.placement.taskId
        ? `复用已有 Task ${artifact.plan.placement.taskId}`
        : '新建 Task'
    }（${artifact.plan.placement.reason}）`,
    ...(options?.targetPeer ? { targetPeer: options.targetPeer } : {}),
    actions: [
      { id: `execute:${artifact.planId}`, label: '确认并执行', tone: 'primary' as const },
      { id: `revise:${artifact.planId}`, label: '补充约束（Brain 修订）', tone: 'secondary' as const },
      { id: `cancel:${artifact.planId}`, label: '取消', tone: 'danger' as const },
    ],
  };

  const lines = [
    `### ${artifact.spec.title} (\`${artifact.planId}\` · rev ${artifact.revision})`,
    '',
    '#### Spec（目标与范围）',
    artifact.spec.summary,
    ...artifact.spec.scopeItems.map((item) => `- [ ] ${item}`),
    '',
    '#### Technical Plan（Brain 只读规划 · 不可篡改）',
    `- **Task Pool 落点**: ${placementLabel} — ${artifact.plan.placement.reason}`,
    `- **计划校验**: \`sha256:${shortHash}\` · 涉及文件: ${
      artifact.plan.targetFiles.length > 0
        ? artifact.plan.targetFiles.slice(0, 6).map((f) => `\`${f}\``).join(', ')
        : '执行时按范围核对'
    }`,
    ...artifact.plan.steps.slice(0, 6).map((step, i) => `${i + 1}. ${step}`),
    '',
    '```ui-card',
    JSON.stringify(uiCard, null, 2),
    '```',
  ];

  return lines.join('\n');
}

export class PlanStore {
  private readonly getHomeWorkspacePath: () => string;

  constructor(getHomeWorkspacePath: () => string) {
    this.getHomeWorkspacePath = getHomeWorkspacePath;
  }

  private getPlansDir(): string {
    const home = ensureHomeWorkspaceStructure(this.getHomeWorkspacePath());
    const dir = join(home, 'plans');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private resolvePlanPaths(planId: string): { readonly jsonPath: string; readonly mdPath: string } {
    if (!isPlanId(planId)) {
      throw new TailAgentError('INVALID_PLAN_ID', `Invalid planId: ${String(planId)}`, 400);
    }
    const dir = this.getPlansDir();
    const jsonPath = join(dir, `${planId}.json`);
    const mdPath = join(dir, `${planId}.md`);
    if (!isPathConfinedWithin(dir, jsonPath) || !isPathConfinedWithin(dir, mdPath)) {
      throw new TailAgentError('PATH_OUTSIDE_CONFINEMENT', 'Plan artifact path escaped plans/ directory', 403);
    }
    return { jsonPath, mdPath };
  }

  save(artifact: BrainPlanArtifact): { readonly jsonPath: string; readonly mdPath: string } {
    const { jsonPath, mdPath } = this.resolvePlanPaths(artifact.planId);
    const jsonContent = `${JSON.stringify(artifact, null, 2)}\n`;
    const mdContent = renderPlanArtifactMarkdown(artifact);
    assertNoSecrets(jsonContent);
    assertNoSecrets(mdContent);
    atomicWriteUtf8(jsonPath, jsonContent);
    atomicWriteUtf8(mdPath, mdContent);
    return { jsonPath, mdPath };
  }

  get(planId: string): BrainPlanArtifact | null {
    const { jsonPath } = this.resolvePlanPaths(planId);
    if (!existsSync(jsonPath)) return null;
    try {
      const parsed: unknown = JSON.parse(readFileSync(jsonPath, 'utf8'));
      if (!isRecord(parsed) || !isPlanId(parsed.planId)) return null;
      return parsed as unknown as BrainPlanArtifact;
    } catch {
      return null;
    }
  }

  list(): readonly BrainPlanArtifact[] {
    const dir = this.getPlansDir();
    const out: BrainPlanArtifact[] = [];
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const planId = entry.name.slice(0, -5);
        if (!isPlanId(planId)) continue;
        const artifact = this.get(planId);
        if (artifact) out.push(artifact);
      }
    } catch {
      return [];
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
}

function asCleanStringArray(raw: unknown, maxItems = 16): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .slice(0, maxItems)
    .map((v) => v.trim());
}

function parseDualSectionBrainOutput(
  raw: unknown,
  defaultWorkDir: string,
): { readonly spec: BrainPlanSpec; readonly plan: BrainTechnicalPlan } | null {
  if (!isRecord(raw) || !isRecord(raw.spec) || !isRecord(raw.plan)) return null;
  const specRaw = raw.spec;
  const planRaw = raw.plan;
  const title = typeof specRaw.title === 'string' && specRaw.title.trim() ? specRaw.title.trim() : '';
  const summary = typeof specRaw.summary === 'string' && specRaw.summary.trim() ? specRaw.summary.trim() : '';
  if (!title || !summary) return null;

  const placementRaw = isRecord(planRaw.placement) ? planRaw.placement : null;
  const action = placementRaw?.action === 'reuse' ? 'reuse' : 'create';
  const taskId =
    action === 'reuse' && typeof placementRaw?.taskId === 'string' && placementRaw.taskId.trim()
      ? placementRaw.taskId.trim()
      : undefined;
  const branchHint =
    typeof placementRaw?.branchHint === 'string' && placementRaw.branchHint.trim()
      ? placementRaw.branchHint.trim()
      : null;
  const reason =
    typeof placementRaw?.reason === 'string' && placementRaw.reason.trim()
      ? placementRaw.reason.trim()
      : (action === 'reuse' && taskId ? `Reuse idle task ${taskId}` : 'Create fresh isolated task');

  const placement: BrainTechnicalPlacement = {
    action: action === 'reuse' && taskId ? 'reuse' : 'create',
    ...(action === 'reuse' && taskId ? { taskId } : {}),
    workDir: defaultWorkDir,
    ...(branchHint !== null ? { branchHint } : {}),
    reason,
  };

  return {
    spec: {
      title,
      summary,
      goals: asCleanStringArray(specRaw.goals),
      scopeItems: asCleanStringArray(specRaw.scopeItems),
      acceptance: asCleanStringArray(specRaw.acceptance),
    },
    plan: {
      targetFiles: asCleanStringArray(planRaw.targetFiles, 32),
      steps: asCleanStringArray(planRaw.steps, 24),
      invariants: asCleanStringArray(planRaw.invariants, 16),
      risks: asCleanStringArray(planRaw.risks, 16),
      placement,
    },
  };
}

function resolveDefaultPlacement(
  workDir: string,
  matches: readonly TaskLookupMatch[],
): BrainTechnicalPlacement {
  const reusable = matches.find(
    (m) => m.leaseState === 'idle' && !m.headDrifted && m.entry.workSession.leaseState !== 'closed',
  );
  if (reusable) {
    return {
      action: 'reuse',
      taskId: reusable.entry.taskId,
      workDir,
      ...(reusable.entry.branch ? { branchHint: reusable.entry.branch } : {}),
      reason: `Reuse warm idle task ${reusable.entry.taskId} on unchanged HEAD`,
    };
  }
  return {
    action: 'create',
    workDir,
    reason: matches.length > 0
      ? 'No idle non-drifted warm task available; create fresh Task Pool entry'
      : 'No prior local task for this workspace; create fresh Task Pool entry',
  };
}

function buildFallbackDualSectionPlan(input: {
  readonly envelope: ContextEnvelope;
  readonly repoSlug: string;
  readonly taskMatches: readonly TaskLookupMatch[];
  readonly revisionRequest?: string;
  readonly existing?: BrainPlanArtifact;
}): { readonly spec: BrainPlanSpec; readonly plan: BrainTechnicalPlan } {
  const firstUserMsg = input.envelope.verbatimUserMessages[0] ?? 'Task plan';
  const title = input.existing?.spec.title || firstUserMsg.replace(/\s+/g, ' ').trim().slice(0, 72);
  const summary = input.revisionRequest
    ? `${input.existing?.spec.summary ?? firstUserMsg} (Revised: ${input.revisionRequest.trim()})`
    : firstUserMsg.trim().slice(0, 280);
  const checklist = input.envelope.mouthChecklist ?? [];
  const placement = resolveDefaultPlacement(input.envelope.targetWorkDir, input.taskMatches);

  return {
    spec: {
      title,
      summary,
      goals: [firstUserMsg.trim().slice(0, 180)],
      scopeItems: checklist.length > 0 ? [...checklist] : [firstUserMsg.trim().slice(0, 180)],
      acceptance: ['Targeted unit tests and build pass with zero regressions'],
    },
    plan: {
      targetFiles: input.existing?.plan.targetFiles ? [...input.existing.plan.targetFiles] : [],
      steps: input.revisionRequest
        ? [
            ...(input.existing?.plan.steps ?? ['Inspect target repository files and implement requested changes']),
            `Apply revised constraint: ${input.revisionRequest.trim()}`,
          ]
        : [
            `Inspect target repository (${input.repoSlug}) in read-only context`,
            'Implement scoped changes following existing conventions',
            'Run typecheck, build, and automated tests to verify behavior',
          ],
      invariants: ['Do not break existing passing tests or external contracts'],
      risks: ['Confirm target file boundaries before writing changes'],
      placement,
    },
  };
}

function buildReadOnlyBrainPrompt(input: {
  readonly envelope: ContextEnvelope;
  readonly repoSlug: string;
  readonly taskMatches: readonly TaskLookupMatch[];
  readonly caseLawHints: string;
  readonly skillsIndexLines: string;
  readonly existing?: BrainPlanArtifact;
  readonly revisionRequest?: string;
  readonly additionalVerbatimMessages?: readonly string[];
  readonly deltaOnlyResume?: boolean;
}): string {
  // Strictly delta-only prompt when resuming an existing Brain planning session (`--resume`).
  if (input.deltaOnlyResume && input.existing && input.revisionRequest) {
    const lines: string[] = [
      `Delta revision for ${input.existing.planId} (rev ${input.existing.revision} -> ${input.existing.revision + 1}):`,
      `Request: ${input.revisionRequest}`,
    ];
    if (input.additionalVerbatimMessages && input.additionalVerbatimMessages.length > 0) {
      lines.push('New verbatim user text:', ...input.additionalVerbatimMessages.map((m) => `- ${m}`));
    }
    const placement = input.existing.plan.placement;
    lines.push(
      `Current placement: ${placement.action}${placement.taskId ? `:${placement.taskId}` : ''} (${input.existing.repoSlug})`,
      'Return updated dual-section JSON (`spec`, `plan`). Pull details via ta_catalog/ta_caselaw/ta_task if needed.',
    );
    return lines.join('\n');
  }

  const lines: string[] = [
    'TailAgent Brain (READ-ONLY). Inspect minimal files; NEVER mutate repo.',
    `Repo: ${input.repoSlug} | workDir: ${input.envelope.targetWorkDir}`,
    '',
    '## Verbatim User',
    ...input.envelope.verbatimUserMessages.map((m, idx) => `${idx + 1}. ${m}`),
  ];

  if (input.envelope.mouthChecklist && input.envelope.mouthChecklist.length > 0) {
    lines.push('', '## Checklist', ...input.envelope.mouthChecklist.map((c) => `- ${c}`));
  }

  if (input.envelope.contextPointers.length > 0) {
    lines.push(
      '',
      '## Pointers',
      ...input.envelope.contextPointers.map(
        (p) => `- [${p.kind}] ${p.path}${p.note ? ` — ${p.note}` : ''}`,
      ),
    );
  }

  if (input.existing && input.revisionRequest) {
    lines.push(
      '',
      `## Revise rev ${input.existing.revision}: ${input.revisionRequest}`,
      `Prev targetFiles: ${input.existing.plan.targetFiles.slice(0, 8).join(', ') || 'none'}`,
      `Prev placement: ${input.existing.plan.placement.action}${input.existing.plan.placement.taskId ? `:${input.existing.plan.placement.taskId}` : ''}`,
    );
  }

  lines.push(
    '',
    '## Task Pool',
    ...(input.taskMatches.length > 0
      ? input.taskMatches.slice(0, 6).map(
          (m) =>
            `- ${m.entry.taskId} | "${m.entry.title.slice(0, 48)}" | br=${m.entry.branch ?? 'detached'} | lease=${m.leaseState} | drift=${m.headDrifted} | turns=${m.turnCount}`,
        )
      : ['- (empty -> placement.action="create")']),
  );

  if (input.caseLawHints) {
    lines.push('', input.caseLawHints);
  }
  if (input.skillsIndexLines) {
    lines.push('', '## Skills Index (pull full via ta_catalog read)', input.skillsIndexLines);
  }

  lines.push('', 'Return ONLY dual-section JSON (`spec`, `plan`). Pull playbooks/skills/cases on demand via tailagent-ctl or files.');
  return lines.join('\n');
}

export interface BrainPlanningServiceDeps {
  readonly getHomeWorkspacePath: () => string;
  readonly getProjects: () => readonly ProjectRecord[];
  readonly getWorkspaces: () => readonly WorkspaceRecord[];
  readonly getRoomWorkspaces: (roomId: RoomId) => readonly WorkspaceRecord[];
  readonly taskPool: LocalTaskPoolManager;
  readonly resolveBrainRunner: () => HandRunner;
  readonly getBrainModel: () => string;
  readonly mintToolHandle?: (ctx: { readonly role: 'brain-ro'; readonly roomId?: RoomId; readonly planId?: string }) => ToolKernelHandle | null;
  readonly executeViaRoomScheduler?: (input: {
    readonly artifact: BrainPlanArtifact;
    readonly mode: LocalTaskRunMode;
    readonly promptOverride?: string;
  }) => Promise<BrainPlanExecutionResult | null>;
  readonly now?: () => number;
}

export interface CreateBrainPlanInput {
  readonly roomId?: RoomId;
  readonly envelope: ContextEnvelopeInput;
  readonly signal?: AbortSignal;
}

export interface PatchPlanSpecInput {
  readonly planId: string;
  readonly specPatch: Partial<BrainPlanSpec>;
}

export interface ReviseBrainPlanInput {
  readonly planId: string;
  readonly revisionRequest: string;
  readonly additionalVerbatimMessages?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface ExecuteBrainPlanInput {
  readonly planId: string;
  readonly mode?: LocalTaskRunMode;
  readonly promptOverride?: string;
  readonly boardRoomId?: RoomId;
  readonly runner?: LocalTaskRunnerKind;
}

export interface BrainPlanCallResult {
  readonly artifact: BrainPlanArtifact;
  readonly formattedMarkdown: string;
  readonly fallbackUsed: boolean;
  readonly fallbackReason?: string;
}

export class BrainPlanningService {
  readonly store: PlanStore;
  private readonly deps: BrainPlanningServiceDeps;
  private readonly now: () => number;

  constructor(deps: BrainPlanningServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.store = new PlanStore(deps.getHomeWorkspacePath);
  }

  async createPlan(input: CreateBrainPlanInput): Promise<BrainPlanCallResult> {
    const homePath = ensureHomeWorkspaceStructure(this.deps.getHomeWorkspacePath());
    const roomWorkspaces = input.roomId ? this.deps.getRoomWorkspaces(input.roomId) : undefined;
    const validated = validateContextEnvelope(input.envelope, {
      homeWorkspacePath: homePath,
      projects: this.deps.getProjects(),
      workspaces: this.deps.getWorkspaces(),
      ...(roomWorkspaces ? { roomWorkspaces } : {}),
    });

    const queryText = [
      ...validated.envelope.verbatimUserMessages,
      ...(validated.envelope.mouthChecklist ?? []),
    ].join(' ');

    const planId = makePlanId();
    const retrievedCases = retrieveCaseLaw({
      homePath,
      repoSlug: validated.repoSlug,
      query: queryText,
      limit: 4,
      incrementHits: true,
      dedupKey: planId,
      now: this.now,
    });
    const skillsIndex = scanWorkspaceSkillsIndex(homePath);
    const requestedLower = new Set((validated.envelope.requestedSkills ?? []).map((s) => s.trim().toLowerCase()));
    const relevantSkills = requestedLower.size > 0
      ? skillsIndex.filter((s) => requestedLower.has(s.slug.toLowerCase()) || requestedLower.has(s.name.toLowerCase()))
      : skillsIndex.slice(0, 10);
    const taskMatches = this.deps.taskPool.taskLookup({
      workDir: validated.envelope.targetWorkDir,
      includeClosed: false,
    });

    const prompt = buildReadOnlyBrainPrompt({
      envelope: validated.envelope,
      repoSlug: validated.repoSlug,
      taskMatches,
      caseLawHints: formatCaseLawHintsForBrain(retrievedCases),
      skillsIndexLines: formatSkillsIndexForMouth(relevantSkills),
    });

    const brainOut = await this.invokeReadOnlyBrain({
      planId,
      ...(input.roomId ? { roomId: input.roomId } : {}),
      homePath,
      workDir: validated.envelope.targetWorkDir,
      prompt,
      ...(input.signal ? { signal: input.signal } : {}),
    });

    let dual = brainOut.parsed;
    let fallbackUsed = false;
    let fallbackReason = brainOut.fallbackReason;
    if (!dual) {
      dual = buildFallbackDualSectionPlan({
        envelope: validated.envelope,
        repoSlug: validated.repoSlug,
        taskMatches,
      });
      fallbackUsed = true;
    }

    const planHash = computeTechnicalPlanHash(dual.plan);
    const nowMs = this.now();
    const artifact: BrainPlanArtifact = {
      planId,
      ...(input.roomId ? { roomId: input.roomId } : {}),
      revision: 1,
      planHash,
      planningSessionId: brainOut.externalConvId ?? null,
      targetRepo: validated.envelope.targetRepo ?? validated.repoSlug,
      targetWorkDir: validated.envelope.targetWorkDir,
      repoSlug: validated.repoSlug,
      envelope: validated.envelope,
      spec: dual.spec,
      plan: dual.plan,
      injectedCaseLawIds: retrievedCases.map((c) => c.record.id),
      mountedSkillSlugs: (validated.envelope.requestedSkills ?? []).filter(Boolean),
      status: 'draft',
      createdAt: nowMs,
      updatedAt: nowMs,
    };

    this.store.save(artifact);

    return {
      artifact,
      formattedMarkdown: formatDualSectionPlanCard(artifact),
      fallbackUsed,
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  }

  /**
   * Allows Mouth + User to refine ONLY user-facing `spec` wording/scope items
   * without touching Brain's immutable technical `plan` or `planHash`.
   */
  patchSpec(input: PatchPlanSpecInput): BrainPlanCallResult {
    const existing = this.store.get(input.planId);
    if (!existing) {
      throw new TailAgentError('PLAN_NOT_FOUND', `Brain plan artifact not found: ${input.planId}`, 404);
    }
    verifyTechnicalPlanIntegrity(existing);

    const patch = input.specPatch;
    const nextSpec: BrainPlanSpec = {
      title: typeof patch.title === 'string' && patch.title.trim() ? patch.title.trim() : existing.spec.title,
      summary: typeof patch.summary === 'string' && patch.summary.trim() ? patch.summary.trim() : existing.spec.summary,
      goals: patch.goals !== undefined ? asCleanStringArray(patch.goals) : existing.spec.goals,
      scopeItems: patch.scopeItems !== undefined ? asCleanStringArray(patch.scopeItems) : existing.spec.scopeItems,
      acceptance: patch.acceptance !== undefined ? asCleanStringArray(patch.acceptance) : existing.spec.acceptance,
    };

    const updated: BrainPlanArtifact = {
      ...existing,
      spec: nextSpec,
      updatedAt: this.now(),
    };
    this.store.save(updated);

    return {
      artifact: updated,
      formattedMarkdown: formatDualSectionPlanCard(updated),
      fallbackUsed: false,
    };
  }

  /**
   * Sends constraint/behavior/architecture changes back to Read-Only Brain for delta revision,
   * reusing `planningSessionId`, incrementing `revision`, and recomputing `planHash`.
   */
  async revisePlan(input: ReviseBrainPlanInput): Promise<BrainPlanCallResult> {
    const existing = this.store.get(input.planId);
    if (!existing) {
      throw new TailAgentError('PLAN_NOT_FOUND', `Brain plan artifact not found: ${input.planId}`, 404);
    }
    verifyTechnicalPlanIntegrity(existing);

    const revisionRequest = input.revisionRequest.trim();
    if (!revisionRequest) {
      throw new TailAgentError('INVALID_REVISION_REQUEST', 'revisionRequest cannot be empty', 400);
    }

    const homePath = ensureHomeWorkspaceStructure(this.deps.getHomeWorkspacePath());
    const nextVerbatim = [
      ...existing.envelope.verbatimUserMessages,
      ...(input.additionalVerbatimMessages ?? []).filter((m) => typeof m === 'string' && m.trim().length > 0),
    ];
    const nextEnvelope: ContextEnvelope = {
      ...existing.envelope,
      verbatimUserMessages: nextVerbatim,
    };

    const deltaOnlyResume = Boolean(existing.planningSessionId);
    const additionalVerbatim = (input.additionalVerbatimMessages ?? []).filter(
      (m) => typeof m === 'string' && m.trim().length > 0,
    );
    const queryText = [...nextVerbatim, revisionRequest].join(' ');
    const retrievedCases = deltaOnlyResume
      ? []
      : retrieveCaseLaw({
          homePath,
          repoSlug: existing.repoSlug,
          query: queryText,
          limit: 4,
          incrementHits: false,
          now: this.now,
        });
    const skillsIndex = deltaOnlyResume ? [] : scanWorkspaceSkillsIndex(homePath).slice(0, 10);
    const taskMatches = deltaOnlyResume
      ? []
      : this.deps.taskPool.taskLookup({
          workDir: existing.targetWorkDir,
          includeClosed: false,
        });

    const prompt = buildReadOnlyBrainPrompt({
      envelope: nextEnvelope,
      repoSlug: existing.repoSlug,
      taskMatches,
      caseLawHints: formatCaseLawHintsForBrain(retrievedCases),
      skillsIndexLines: formatSkillsIndexForMouth(skillsIndex),
      existing,
      revisionRequest,
      ...(additionalVerbatim.length > 0 ? { additionalVerbatimMessages: additionalVerbatim } : {}),
      deltaOnlyResume,
    });

    const brainOut = await this.invokeReadOnlyBrain({
      planId: existing.planId,
      ...(existing.roomId ? { roomId: existing.roomId } : {}),
      homePath,
      workDir: existing.targetWorkDir,
      prompt,
      ...(existing.planningSessionId ? { externalConvId: existing.planningSessionId } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });

    let dual = brainOut.parsed;
    let fallbackUsed = false;
    let fallbackReason = brainOut.fallbackReason;
    if (!dual) {
      dual = buildFallbackDualSectionPlan({
        envelope: nextEnvelope,
        repoSlug: existing.repoSlug,
        taskMatches: taskMatches.length > 0
          ? taskMatches
          : this.deps.taskPool.taskLookup({ workDir: existing.targetWorkDir, includeClosed: false }),
        revisionRequest,
        existing,
      });
      fallbackUsed = true;
    }

    const nextPlanHash = computeTechnicalPlanHash(dual.plan);
    const updated: BrainPlanArtifact = {
      ...existing,
      revision: existing.revision + 1,
      planHash: nextPlanHash,
      planningSessionId: brainOut.externalConvId ?? existing.planningSessionId,
      envelope: nextEnvelope,
      spec: dual.spec,
      plan: dual.plan,
      injectedCaseLawIds: deltaOnlyResume ? existing.injectedCaseLawIds : retrievedCases.map((c) => c.record.id),
      mountedSkillSlugs: existing.mountedSkillSlugs,
      status: 'draft',
      updatedAt: this.now(),
    };
    this.store.save(updated);

    return {
      artifact: updated,
      formattedMarkdown: formatDualSectionPlanCard(updated),
      fallbackUsed,
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  }

  /**
   * Deterministic post-confirmation execution:
   * 1. Verifies SHA-256 `planHash` integrity (`ERR_PLAN_TAMPERED` if mutated outside Brain).
   * 2. Re-validates pre-resolved Task Pool placement (`idle` + `!headDrifted`):
   *    - Reuses warm `idle` taskId directly when valid.
   *    - Safely falls back to creating a fresh Task when target is busy, drifted, or missing.
   * 3. ZERO extra Brain scheduling round-trips!
   */
  async executePlan(input: ExecuteBrainPlanInput): Promise<BrainPlanExecutionResult> {
    const artifact = this.store.get(input.planId);
    if (!artifact) {
      throw new TailAgentError('PLAN_NOT_FOUND', `Brain plan artifact not found: ${input.planId}`, 404);
    }

    // Hard Layer 0 Integrity Gate
    verifyTechnicalPlanIntegrity(artifact);

    const placement = artifact.plan.placement;
    let targetTaskId: string | undefined;
    let placementOutcome: 'reused_task' | 'created_task' | 'fallback_new_task' = 'created_task';
    let auditNote: string | undefined;

    if (placement.action === 'reuse' && placement.taskId) {
      const lookup = this.deps.taskPool.taskLookup({
        taskId: placement.taskId,
        includeClosed: true,
      });
      const match = lookup[0];
      if (!match) {
        placementOutcome = 'fallback_new_task';
        auditNote = `Pre-resolved task ${placement.taskId} no longer exists; safely created a fresh task.`;
      } else if (match.entry.workSession.leaseState === 'closed') {
        placementOutcome = 'fallback_new_task';
        auditNote = `Pre-resolved task ${placement.taskId} is closed; safely created a fresh task.`;
      } else if (match.leaseState === 'busy') {
        placementOutcome = 'fallback_new_task';
        auditNote = `Pre-resolved task ${placement.taskId} is currently busy; safely created a fresh task without contention.`;
      } else if (match.headDrifted) {
        placementOutcome = 'fallback_new_task';
        auditNote = `Pre-resolved task ${placement.taskId} experienced git HEAD drift; safely created a fresh task on current HEAD.`;
      } else {
        targetTaskId = match.entry.taskId;
        placementOutcome = 'reused_task';
      }
    } else {
      placementOutcome = 'created_task';
    }

    // Unified execution spine: when bound to a room scheduler, dispatch directly through
    // DeterministicControlShell + HandRunnerRegistry without a redundant second preflight.
    if (this.deps.executeViaRoomScheduler && !input.runner) {
      const viaScheduler = await this.deps.executeViaRoomScheduler({
        artifact,
        mode: input.mode ?? 'write',
        ...(input.promptOverride?.trim() ? { promptOverride: input.promptOverride.trim() } : {}),
      });
      if (viaScheduler) {
        const executedAt = this.now();
        const updated: BrainPlanArtifact = {
          ...artifact,
          status: 'executed',
          updatedAt: executedAt,
          lastExecution: {
            taskId: viaScheduler.taskId,
            placementOutcome: viaScheduler.placementOutcome,
            executedAt,
            ...(viaScheduler.auditNote ? { auditNote: viaScheduler.auditNote } : {}),
          },
        };
        this.store.save(updated);
        return viaScheduler;
      }
    }

    const executionPrompt = input.promptOverride?.trim() || [
      `# Execute Confirmed Plan: ${artifact.spec.title} (${artifact.planId} rev ${artifact.revision})`,
      `Plan SHA-256: ${artifact.planHash}`,
      '',
      '## Spec',
      artifact.spec.summary,
      ...artifact.spec.acceptance.map((a) => `- Acceptance: ${a}`),
      '',
      '## Brain Technical Plan',
      ...(artifact.plan.targetFiles.length > 0 ? [`Target files: ${artifact.plan.targetFiles.join(', ')}`] : []),
      ...artifact.plan.steps.map((s, idx) => `${idx + 1}. ${s}`),
      ...artifact.plan.invariants.map((inv) => `- Invariant: ${inv}`),
      ...(artifact.mountedSkillSlugs.length > 0
        ? [`Skills to pull on demand via ta_catalog(read): ${artifact.mountedSkillSlugs.join(', ')}`]
        : []),
    ].join('\n');

    const runResult: TaskRunResult = await this.deps.taskPool.taskRun({
      ...(targetTaskId ? { taskId: targetTaskId } : {}),
      title: artifact.spec.title,
      workDir: artifact.targetWorkDir,
      ...(placement.branchHint ? { branch: placement.branchHint } : {}),
      mode: input.mode ?? 'write',
      prompt: executionPrompt,
      ...(input.boardRoomId ? { boardRoomId: input.boardRoomId } : {}),
      ...(input.runner ? { runner: input.runner } : {}),
    });

    if (!runResult.ok) {
      throw new TailAgentError(runResult.code, runResult.message, 409);
    }

    const executedAt = this.now();
    const updated: BrainPlanArtifact = {
      ...artifact,
      status: 'executed',
      updatedAt: executedAt,
      lastExecution: {
        taskId: runResult.taskId,
        placementOutcome,
        executedAt,
        ...(auditNote ? { auditNote } : {}),
      },
    };
    this.store.save(updated);

    return {
      planId: artifact.planId,
      planHash: artifact.planHash,
      revision: artifact.revision,
      taskId: runResult.taskId,
      placementOutcome,
      reusedSession: runResult.reusedSession,
      reuseDecision: runResult.reuseDecision,
      ...(auditNote ? { auditNote } : {}),
      summary: runResult.summary,
      markdownPath: runResult.markdownPath,
    };
  }

  cancelPlan(planId: string): BrainPlanArtifact {
    const existing = this.store.get(planId);
    if (!existing) {
      throw new TailAgentError('PLAN_NOT_FOUND', `Brain plan artifact not found: ${planId}`, 404);
    }
    const updated: BrainPlanArtifact = {
      ...existing,
      status: 'cancelled' as BrainPlanArtifact['status'],
      updatedAt: this.now(),
    };
    this.store.save(updated);
    return updated;
  }

  private async invokeReadOnlyBrain(input: {
    readonly planId: string;
    readonly roomId?: RoomId;
    readonly homePath?: string;
    readonly workDir: string;
    readonly prompt: string;
    readonly externalConvId?: string;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly parsed: { readonly spec: BrainPlanSpec; readonly plan: BrainTechnicalPlan } | null;
    readonly externalConvId?: string;
    readonly fallbackReason?: string;
  }> {
    const runner = this.deps.resolveBrainRunner();
    const brainModel = this.deps.getBrainModel();
    const signal = input.signal ?? new AbortController().signal;
    const toolHandle = this.deps.mintToolHandle?.({
      role: 'brain-ro',
      ...(input.roomId ? { roomId: input.roomId } : {}),
      planId: input.planId,
    }) ?? null;

    try {
      const res = await runner.runTurn(
        {
          handSessionId: makeHandSessionId(),
          taskId: parseTaskId(`tsk_${input.planId.slice(4)}`),
          workspacePath: input.workDir,
          ...(input.externalConvId ? { externalConvId: input.externalConvId } : {}),
          model: brainModel,
          // Layer 0: STRICT READ-ONLY ENFORCEMENT (--mode plan --sandbox for agy; readOnly=true for DshHandRunner)
          mode: 'plan',
          sandbox: true,
          dangerouslySkipPermissions: false,
          jsonSchema: DUAL_SECTION_BRAIN_PLAN_JSON_SCHEMA,
          timeoutSeconds: 180,
          ...(input.homePath ? { addDirs: [input.homePath] } : {}),
          ...(toolHandle ? { env: toolHandle.env } : {}),
          prompt: input.prompt,
          signal,
        },
        () => {},
      );

      if (res.status !== 'completed') {
        return {
          parsed: null,
          ...(res.externalConvId ? { externalConvId: res.externalConvId } : {}),
          fallbackReason: res.errorMessage ?? `Brain runner exited with status ${res.status}`,
        };
      }

      let candidate: unknown = res.structuredOutput;
      if (candidate === undefined && res.replyText.trim().startsWith('{')) {
        try {
          candidate = JSON.parse(res.replyText.trim());
        } catch {
          candidate = undefined;
        }
      }
      const parsed = parseDualSectionBrainOutput(candidate, input.workDir);
      if (!parsed) {
        return {
          parsed: null,
          ...(res.externalConvId ? { externalConvId: res.externalConvId } : {}),
          fallbackReason: 'Brain planning output did not match dual-section Spec + Plan schema',
        };
      }
      return {
        parsed,
        ...(res.externalConvId ? { externalConvId: res.externalConvId } : {}),
      };
    } catch (err) {
      return {
        parsed: null,
        fallbackReason: err instanceof Error ? err.message : String(err),
      };
    } finally {
      toolHandle?.revoke();
    }
  }

  listPlanSummaries(): BrainPlanSummary[] {
    const home = ensureHomeWorkspaceStructure(this.deps.getHomeWorkspacePath());
    const plansDir = join(home, 'plans');
    if (!existsSync(plansDir)) return [];
    const out: BrainPlanSummary[] = [];
    try {
      for (const entry of readdirSync(plansDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const full = join(plansDir, entry.name);
        if (!isPathConfinedWithin(plansDir, full)) continue;
        try {
          const parsed = JSON.parse(readFileSync(full, 'utf8')) as Partial<BrainPlanArtifact>;
          if (!parsed || typeof parsed.planId !== 'string' || !parsed.spec?.title) continue;
          out.push({
            planId: parsed.planId,
            title: parsed.spec.title,
            summary: parsed.spec.summary ?? '',
            targetRepo: parsed.targetRepo ?? parsed.repoSlug ?? 'workspace',
            status: parsed.status === 'executed' ? 'executed' : (parsed.status === 'cancelled' ? 'cancelled' : 'draft'),
            revision: typeof parsed.revision === 'number' ? parsed.revision : 1,
            ...(parsed.roomId ? { roomId: parsed.roomId } : {}),
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
          });
        } catch {
          // Skip malformed plan JSON.
        }
      }
    } catch {
      // Ignore directory read errors.
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50);
  }
}
