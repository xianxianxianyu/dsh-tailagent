import type {
  BrainPlanSummary,
  CaseLawRecord,
  LocalTaskPoolEntry,
  PlaybookListResult,
  RoomAttachment,
  RoomMessage,
  StudioWatchRecord,
  TailAgentStateSnapshot,
  TaskPoolProjection,
  TaskRecord,
} from '../../shared/api.ts';

export type CommandCategory = 'all' | 'tasks' | 'plans' | 'cases' | 'skills' | 'watches';

export type CommandActionId =
  | 'new_task'
  | 'record_case_law'
  | 'new_watch'
  | 'sync_assets'
  | 'open_settings';

export type CommandPaletteItem =
  | {
      readonly id: string;
      readonly category: 'tasks';
      readonly title: string;
      readonly subtitle: string;
      readonly badge?: string;
      readonly badgeTone?: 'neutral' | 'blue' | 'amber' | 'green';
      readonly searchText: string;
      readonly payload:
        | { readonly kind: 'local_pool'; readonly entry: LocalTaskPoolEntry }
        | { readonly kind: 'remote_pool'; readonly projection: TaskPoolProjection }
        | { readonly kind: 'room_task'; readonly task: TaskRecord };
    }
  | {
      readonly id: string;
      readonly category: 'plans';
      readonly title: string;
      readonly subtitle: string;
      readonly badge?: string;
      readonly badgeTone?: 'neutral' | 'green';
      readonly searchText: string;
      readonly payload: { readonly kind: 'plan'; readonly plan: BrainPlanSummary };
    }
  | {
      readonly id: string;
      readonly category: 'cases';
      readonly title: string;
      readonly subtitle: string;
      readonly badge?: string;
      readonly badgeTone?: 'amber' | 'neutral';
      readonly searchText: string;
      readonly payload: { readonly kind: 'case_law'; readonly record: CaseLawRecord };
    }
  | {
      readonly id: string;
      readonly category: 'skills';
      readonly title: string;
      readonly subtitle: string;
      readonly badge?: string;
      readonly badgeTone?: 'neutral';
      readonly searchText: string;
      readonly payload: { readonly kind: 'skill'; readonly slug: string };
    }
  | {
      readonly id: string;
      readonly category: 'watches';
      readonly title: string;
      readonly subtitle: string;
      readonly badge?: string;
      readonly badgeTone?: 'green' | 'amber' | 'neutral';
      readonly searchText: string;
      readonly payload:
        | { readonly kind: 'watch'; readonly watch: StudioWatchRecord }
        | { readonly kind: 'artifact'; readonly roomId: string; readonly messageSeq: number; readonly attachment: RoomAttachment };
    }
  | {
      readonly id: string;
      readonly category: 'all';
      readonly title: string;
      readonly subtitle: string;
      readonly badge?: string;
      readonly badgeTone?: 'neutral';
      readonly searchText: string;
      readonly payload: { readonly kind: 'action'; readonly actionId: CommandActionId };
    };

export interface BuildCommandIndexInput {
  readonly snapshot: TailAgentStateSnapshot | null;
  readonly playbooks: PlaybookListResult | null;
  readonly messagesByRoom?: Readonly<Record<string, readonly RoomMessage[]>>;
  readonly labels: {
    readonly actionNewTask: string;
    readonly actionRecordCase: string;
    readonly actionNewWatch: string;
    readonly actionSyncAssets: string;
    readonly actionOpenSettings: string;
    readonly promoBadge: string;
    readonly quickActionBadge: string;
  };
}

export function buildStudioCommandIndex(input: BuildCommandIndexInput): readonly CommandPaletteItem[] {
  const { snapshot, playbooks, labels } = input;
  const items: CommandPaletteItem[] = [];

  if (snapshot) {
    // 1. Tasks across ALL machines (Local Task Pool + Remote Projections + Room Tasks)
    const seenTaskIds = new Set<string>();
    for (const entry of snapshot.localTaskPool ?? []) {
      seenTaskIds.add(entry.taskId);
      const node = entry.ownerHandle || snapshot.self.agentHandle || 'local';
      const tone = entry.workSession.leaseState === 'busy'
        ? 'blue'
        : entry.workSession.leaseState === 'stale'
          ? 'amber'
          : 'green';
      items.push({
        id: `task:local:${entry.taskId}`,
        category: 'tasks',
        title: entry.title,
        subtitle: `${node} · ${entry.branch ?? entry.mode} · ${entry.taskId}`,
        badge: entry.workSession.leaseState,
        badgeTone: tone,
        searchText: `${entry.title} ${entry.taskId} ${node} ${entry.branch ?? ''} ${entry.workDir} ${entry.lastSummary}`.toLowerCase(),
        payload: { kind: 'local_pool', entry },
      });
    }

    for (const proj of snapshot.remoteTaskProjections ?? []) {
      if (seenTaskIds.has(proj.taskId)) continue;
      seenTaskIds.add(proj.taskId);
      const node = proj.ownerHandle || proj.ownerDisplayName;
      items.push({
        id: `task:remote:${proj.ownerPeerId}:${proj.taskId}`,
        category: 'tasks',
        title: proj.title,
        subtitle: `${node} · ${proj.projectLabel}${proj.branch ? ` (${proj.branch})` : ''}`,
        badge: proj.leaseState,
        badgeTone: proj.leaseState === 'busy' ? 'blue' : proj.leaseState === 'stale' ? 'amber' : 'green',
        searchText: `${proj.title} ${proj.taskId} ${node} ${proj.projectLabel} ${proj.branch ?? ''} ${proj.lastSummary}`.toLowerCase(),
        payload: { kind: 'remote_pool', projection: proj },
      });
    }

    for (const taskList of Object.values(snapshot.tasksByRoom ?? {})) {
      for (const task of taskList) {
        if (seenTaskIds.has(task.taskId)) continue;
        seenTaskIds.add(task.taskId);
        items.push({
          id: `task:room:${task.taskId}`,
          category: 'tasks',
          title: task.title,
          subtitle: `${task.playbookName} · ${task.status} · rev ${task.currentRev}`,
          badge: task.status,
          badgeTone: task.status === 'running' ? 'blue' : task.status === 'failed' ? 'amber' : 'neutral',
          searchText: `${task.title} ${task.taskId} ${task.playbookName} ${task.status} ${task.summary ?? ''}`.toLowerCase(),
          payload: { kind: 'room_task', task },
        });
      }
    }

    // 2. Plans (<home>/plans/)
    for (const plan of snapshot.brainPlans ?? []) {
      items.push({
        id: `plan:${plan.planId}`,
        category: 'plans',
        title: plan.title,
        subtitle: `${plan.targetRepo} · rev ${plan.revision} · ${plan.planId}`,
        badge: plan.status,
        badgeTone: plan.status === 'executed' ? 'green' : 'neutral',
        searchText: `${plan.title} ${plan.planId} ${plan.targetRepo} ${plan.summary} ${plan.status}`.toLowerCase(),
        payload: { kind: 'plan', plan },
      });
    }

    // 3. Case Law (memory/cases/*.md)
    const cases = snapshot.homeWorkspace?.contextOrchestration?.activeCases ?? [];
    for (const rec of cases) {
      items.push({
        id: `case:${rec.id}`,
        category: 'cases',
        title: `${rec.id} · ${rec.ruling}`,
        subtitle: `${rec.scope} · ${rec.hits} hits · ${rec.trigger}`,
        ...(rec.promotionCandidate ? { badge: labels.promoBadge, badgeTone: 'amber' as const } : { badge: rec.scope, badgeTone: 'neutral' as const }),
        searchText: `${rec.id} ${rec.scope} ${rec.trigger} ${rec.wrongMove} ${rec.ruling} ${rec.evidence}`.toLowerCase(),
        payload: { kind: 'case_law', record: rec },
      });
    }

    // 4. Watches & Recent Artifacts
    for (const watch of snapshot.studioWatches ?? []) {
      items.push({
        id: `watch:${watch.watchId}`,
        category: 'watches',
        title: watch.name,
        subtitle: `${watch.kind}${watch.prRef ? ` · ${watch.prRef}` : ''}${watch.lastStatusText ? ` · ${watch.lastStatusText}` : ''}`,
        badge: watch.status,
        badgeTone: watch.status === 'active' ? 'green' : watch.status === 'error' || watch.status === 'triggered' ? 'amber' : 'neutral',
        searchText: `${watch.name} ${watch.kind} ${watch.prRef ?? ''} ${watch.taskId ?? ''} ${watch.lastStatusText ?? ''}`.toLowerCase(),
        payload: { kind: 'watch', watch },
      });
    }

    // Recent room attachments (HTML / Image / File artifacts)
    const seenAtt = new Set<string>();
    for (const [roomId, msgs] of Object.entries(input.messagesByRoom ?? {})) {
      const recent = msgs.length > 40 ? msgs.slice(msgs.length - 40) : msgs;
      for (const msg of recent) {
        for (const att of msg.attachments ?? []) {
          if (seenAtt.has(att.attachmentId)) continue;
          seenAtt.add(att.attachmentId);
          items.push({
            id: `art:${att.attachmentId}`,
            category: 'watches',
            title: att.name,
            subtitle: `${att.kind ?? 'file'} · #${msg.seq} · @${msg.senderHandle}`,
            badge: att.kind ?? 'file',
            badgeTone: 'neutral',
            searchText: `${att.name} ${att.mimeType} ${att.kind ?? 'file'} ${msg.senderHandle}`.toLowerCase(),
            payload: { kind: 'artifact', roomId, messageSeq: msg.seq, attachment: att },
          });
        }
      }
    }
  }

  // 5. Skills & Playbooks
  const seenSkills = new Set<string>();
  for (const pb of playbooks?.playbooks ?? []) {
    const slug = pb.name.trim();
    if (!slug || seenSkills.has(slug)) continue;
    seenSkills.add(slug);
    items.push({
      id: `skill:${slug}`,
      category: 'skills',
      title: `/${slug}`,
      subtitle: pb.summary || pb.title || pb.category,
      badge: pb.category || 'playbook',
      badgeTone: 'neutral',
      searchText: `${slug} ${pb.title} ${pb.summary} ${pb.category}`.toLowerCase(),
      payload: { kind: 'skill', slug },
    });
  }

  // 6. Quick Studio Actions
  const quickActions: readonly {
    readonly actionId: CommandActionId;
    readonly title: string;
    readonly subtitle: string;
    readonly keywords: string;
  }[] = [
    { actionId: 'new_task', title: labels.actionNewTask, subtitle: 'Spec + Plan', keywords: 'new task create spec plan 新建 任务' },
    { actionId: 'record_case_law', title: labels.actionRecordCase, subtitle: 'memory/cases/*.md', keywords: 'case law record ruling 判例 记为判例' },
    { actionId: 'new_watch', title: labels.actionNewWatch, subtitle: 'PR/CI · Task · Hygiene', keywords: 'watch trigger ci cron 后台值班 盯梢 巡检' },
    { actionId: 'sync_assets', title: labels.actionSyncAssets, subtitle: 'Case Law + Skills P2P', keywords: 'sync assets p2p 跨机同步 同步资产' },
    { actionId: 'open_settings', title: labels.actionOpenSettings, subtitle: 'Devices · Models · Workspaces', keywords: 'settings config preferences 设置' },
  ];
  for (const qa of quickActions) {
    items.push({
      id: `action:${qa.actionId}`,
      category: 'all',
      title: qa.title,
      subtitle: qa.subtitle,
      badge: labels.quickActionBadge,
      badgeTone: 'neutral',
      searchText: `${qa.title} ${qa.subtitle} ${qa.keywords}`.toLowerCase(),
      payload: { kind: 'action', actionId: qa.actionId },
    });
  }

  return items;
}

/**
 * Lightweight fuzzy substring + subsequence scorer across Studio assets.
 */
function scoreMatch(query: string, titleLower: string, haystack: string): number {
  if (!query) return 1;
  if (titleLower === query) return 120;
  if (titleLower.startsWith(query)) return 100;
  if (titleLower.includes(query)) return 80;
  if (haystack.includes(query)) return 55;

  // Token-wise match
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((tok) => haystack.includes(tok))) {
    return 65;
  }

  // Ordered subsequence match on title
  let qi = 0;
  for (let i = 0; i < titleLower.length && qi < query.length; i += 1) {
    if (titleLower[i] === query[qi]) qi += 1;
  }
  if (qi === query.length) return 35;

  return 0;
}

export function filterStudioCommands(
  items: readonly CommandPaletteItem[],
  query: string,
  category: CommandCategory,
): readonly CommandPaletteItem[] {
  const cleanQuery = query.trim().toLowerCase();
  const scored: { readonly item: CommandPaletteItem; readonly score: number }[] = [];

  for (const item of items) {
    if (category !== 'all' && item.category !== category) continue;
    const score = scoreMatch(cleanQuery, item.title.toLowerCase(), item.searchText);
    if (score > 0) {
      scored.push({ item, score });
    }
  }

  if (!cleanQuery) {
    return scored.map((s) => s.item);
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .map((s) => s.item);
}
