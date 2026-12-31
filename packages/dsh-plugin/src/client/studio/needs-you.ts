import type {
  AgentStatusEvent,
  AgentWakeApprovalRecord,
  LocalTaskPoolEntry,
  Room,
  RoomMessage,
  StudioWatchAlert,
  TailAgentStateSnapshot,
  TaskPoolProjection,
  TaskRecord,
  TaskRuntimeTelemetry,
  UiCardSubmissionRecord,
} from '../../shared/api.ts';
import {
  buildUiCardStorageKey,
  loadPersistedCardSubmission,
  parseUiCard,
} from '../markdown/ui-card.ts';

export const DEFAULT_NEEDS_YOU_STALE_MS = 15 * 60 * 1000;
export const DESKTOP_NOTIFICATION_PREF_KEY = 'tailagent:desktopNotifications:v1';

export type NeedsYouItem =
  | {
      readonly id: string;
      readonly kind: 'approval';
      readonly priority: 1;
      readonly roomId: string;
      readonly roomName: string;
      readonly peerId: string;
      readonly agentMemberId: string;
      readonly agentHandle: string;
      readonly approvalId: string;
      readonly toolName: string;
      readonly command?: string;
      readonly reason?: string;
      readonly title: string;
      readonly subtitle: string;
      readonly createdAt: number;
    }
  | {
      readonly id: string;
      readonly kind: 'wake_approval';
      readonly priority: 1;
      readonly roomId: string;
      readonly roomName: string;
      readonly approvalId: string;
      readonly requesterName: string;
      readonly targetHandle: string;
      readonly title: string;
      readonly subtitle: string;
      readonly createdAt: number;
    }
  | {
      readonly id: string;
      readonly kind: 'plan_confirm';
      readonly priority: 2;
      readonly roomId: string;
      readonly roomName: string;
      readonly taskId: string;
      readonly expectedRev: number;
      readonly title: string;
      readonly subtitle: string;
      readonly createdAt: number;
    }
  | {
      readonly id: string;
      readonly kind: 'ui_card';
      readonly priority: 2;
      readonly roomId: string;
      readonly roomName: string;
      readonly messageId: string;
      readonly messageSeq: number;
      readonly cardIndex: number;
      readonly cardTitle: string;
      readonly senderHandle: string;
      readonly title: string;
      readonly subtitle: string;
      readonly createdAt: number;
    }
  | {
      readonly id: string;
      readonly kind: 'task_stale' | 'task_blocked';
      readonly priority: 3;
      readonly taskId: string;
      readonly source: 'room_task' | 'local_pool' | 'remote_pool';
      readonly roomId?: string;
      readonly peerId?: string;
      readonly nodeLabel: string;
      readonly silentMs: number;
      readonly title: string;
      readonly subtitle: string;
      readonly createdAt: number;
    }
  | {
      readonly id: string;
      readonly kind: 'watch_alert';
      readonly priority: 3;
      readonly alertId: string;
      readonly watchId: string;
      readonly severity: 'info' | 'warning' | 'error';
      readonly roomId?: string;
      readonly taskId?: string;
      readonly title: string;
      readonly subtitle: string;
      readonly createdAt: number;
    };

export interface AggregateNeedsYouInput {
  readonly snapshot: TailAgentStateSnapshot | null;
  readonly messagesByRoom?: Readonly<Record<string, readonly RoomMessage[]>>;
  readonly agentStatusesByRoom?: Readonly<Record<string, readonly AgentStatusEvent[]>>;
  readonly staleThresholdMs?: number;
  readonly nowMs?: number;
  readonly isCardSubmitted?: (roomId: string, messageId: string, cardIndex: number) => boolean;
}

const UI_CARD_FENCE_RE = /```(?:ui-card|tailagent-card)\s*\r?\n([\s\S]*?)```/gi;

function hashUiCardCode(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function extractUiCardsFromMessageContent(
  content: string,
): Array<{ readonly cardIndex: number; readonly cardHash: number; readonly title: string; readonly interactive: boolean }> {
  if (!content || (!content.includes('ui-card') && !content.includes('tailagent-card'))) {
    return [];
  }
  const out: Array<{ readonly cardIndex: number; readonly cardHash: number; readonly title: string; readonly interactive: boolean }> = [];
  UI_CARD_FENCE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = UI_CARD_FENCE_RE.exec(content)) !== null) {
    const rawBlock = match[1] ?? '';
    const rawJson = rawBlock.trim();
    const parsed = parseUiCard(rawJson);
    if (parsed) {
      out.push({
        cardIndex: idx,
        cardHash: hashUiCardCode(rawBlock.replace(/\r?\n$/, '')),
        title: parsed.title,
        interactive: parsed.kind !== 'kv',
      });
    }
    idx += 1;
  }
  return out;
}

export function formatSilentDurationCompact(silentMs: number): string {
  const safe = Math.max(0, Math.floor(silentMs));
  const totalSec = Math.floor(safe / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function defaultIsCardSubmitted(roomId: string, messageId: string, cardIndex: number): boolean {
  if (typeof window === 'undefined') return false;
  const key = buildUiCardStorageKey(roomId, messageId, cardIndex);
  return loadPersistedCardSubmission(key) !== null;
}

function isSelfGuestInRoom(room: Room | undefined, selfPeerId: string): boolean {
  if (!room) return false;
  const selfMember = room.members.find((m) => m.peerId === selfPeerId);
  return Boolean(selfMember?.isGuest);
}

/**
 * Aggregates all actionable items across ALL connected same-account machines into a single,
 * deduplicated, priority-sorted Needs You queue.
 * Zero-Noise Invariant: returns an empty array `[]` when nothing requires human attention.
 */
export function aggregateNeedsYouItems(input: AggregateNeedsYouInput): readonly NeedsYouItem[] {
  const { snapshot } = input;
  if (!snapshot) return [];

  const nowMs = input.nowMs ?? Date.now();
  const staleThresholdMs = input.staleThresholdMs ?? DEFAULT_NEEDS_YOU_STALE_MS;
  const checkSubmitted = input.isCardSubmitted ?? defaultIsCardSubmitted;
  const selfPeerId = snapshot.self.peerId;
  const roomsById = new Map<string, Room>(snapshot.rooms.map((r) => [r.roomId, r]));
  const telemetryMap: Readonly<Record<string, TaskRuntimeTelemetry>> = snapshot.taskTelemetryById ?? {};

  const items: NeedsYouItem[] = [];
  const seenIds = new Set<string>();
  const pushUnique = (item: NeedsYouItem) => {
    if (seenIds.has(item.id)) return;
    seenIds.add(item.id);
    items.push(item);
  };

  // 1. Pending DSH tool/command approval requests across ALL rooms & same-account machines
  const allStatuses: AgentStatusEvent[] = [];
  if (input.agentStatusesByRoom) {
    for (const list of Object.values(input.agentStatusesByRoom)) {
      allStatuses.push(...list);
    }
  }
  for (const st of snapshot.agentStatuses ?? []) {
    allStatuses.push(st);
  }

  for (const status of allStatuses) {
    if (status.status !== 'working' || !status.trace) continue;
    const room = roomsById.get(status.roomId);
    if (isSelfGuestInRoom(room, selfPeerId)) continue;
    const roomName = room?.name ?? 'Workspace';

    for (const step of status.trace.steps) {
      if (step.kind !== 'approval' || step.status !== 'waiting' || !step.approval) continue;
      if (step.approval.canApprove === false) continue;
      const approval = step.approval;
      const commandPreview = approval.command?.trim();
      pushUnique({
        id: `approval:${approval.approvalId}`,
        kind: 'approval',
        priority: 1,
        roomId: status.roomId,
        roomName,
        peerId: status.peerId,
        agentMemberId: status.agentMemberId,
        agentHandle: status.agentHandle,
        approvalId: approval.approvalId,
        toolName: approval.toolName,
        ...(commandPreview ? { command: commandPreview } : {}),
        ...(approval.reason ? { reason: approval.reason } : {}),
        title: commandPreview ? `${approval.toolName}: ${commandPreview}` : approval.toolName,
        subtitle: `@${status.agentHandle} · ${roomName}`,
        createdAt: step.startedAt || status.startedAt,
      });
    }
  }

  // 1b. Pending agent wake approvals (guest @agent mentions awaiting owner decision)
  for (const wake of (snapshot.pendingAgentApprovals ?? []) as readonly AgentWakeApprovalRecord[]) {
    if (wake.status !== 'pending') continue;
    const room = roomsById.get(wake.roomId);
    const roomName = room?.name ?? 'Workspace';
    pushUnique({
      id: `wake_approval:${wake.approvalId}`,
      kind: 'wake_approval',
      priority: 1,
      roomId: wake.roomId,
      roomName,
      approvalId: wake.approvalId,
      requesterName: wake.guestDisplayName,
      targetHandle: wake.targetAgentHandle,
      title: `${wake.guestDisplayName} → @${wake.targetAgentHandle}`,
      subtitle: wake.promptSnippet.slice(0, 80) || roomName,
      createdAt: wake.createdAt,
    });
  }

  // 2a. Pending Spec + Plan draft tasks awaiting user confirmation
  for (const [roomId, taskList] of Object.entries(snapshot.tasksByRoom ?? {})) {
    const room = roomsById.get(roomId);
    if (isSelfGuestInRoom(room, selfPeerId)) continue;
    const roomName = room?.name ?? 'Workspace';
    for (const task of taskList as readonly TaskRecord[]) {
      if ((task.status === 'drafting' || task.status === 'ready') && task.confirmedRev === null) {
        pushUnique({
          id: `plan_confirm:${task.taskId}`,
          kind: 'plan_confirm',
          priority: 2,
          roomId,
          roomName,
          taskId: task.taskId,
          expectedRev: task.currentRev,
          title: task.title,
          subtitle: `${task.playbookName} · rev ${task.currentRev}`,
          createdAt: task.updatedAt,
        });
      }
    }
  }

  // 2b. Pending unsubmitted interactive ui-card confirmations in chat
  const serverSubmissionsByRoom = snapshot.uiCardSubmissionsByRoom ?? {};
  for (const [roomId, messages] of Object.entries(input.messagesByRoom ?? {})) {
    const room = roomsById.get(roomId);
    if (isSelfGuestInRoom(room, selfPeerId)) continue;
    const roomName = room?.name ?? 'Workspace';
    const submittedServerKeys = new Set(
      ((serverSubmissionsByRoom[roomId] ?? []) as readonly UiCardSubmissionRecord[]).map((s) => s.cardKey),
    );
    // Scan recent messages (tail 60) so large rooms stay O(1) fast.
    const recent = messages.length > 60 ? messages.slice(messages.length - 60) : messages;
    for (const msg of recent) {
      if (msg.senderKind !== 'agent') continue;
      const cards = extractUiCardsFromMessageContent(msg.content);
      for (const card of cards) {
        if (!card.interactive) continue;
        const seqKey = `${msg.messageId}:${card.cardIndex}`;
        const hashKey = `${msg.messageId}:${card.cardHash}`;
        if (submittedServerKeys.has(seqKey) || submittedServerKeys.has(hashKey)) continue;
        if (checkSubmitted(roomId, msg.messageId, card.cardIndex) || checkSubmitted(roomId, msg.messageId, card.cardHash)) continue;
        pushUnique({
          id: `ui_card:${roomId}:${msg.messageId}:${card.cardIndex}`,
          kind: 'ui_card',
          priority: 2,
          roomId,
          roomName,
          messageId: msg.messageId,
          messageSeq: msg.seq,
          cardIndex: card.cardIndex,
          cardTitle: card.title,
          senderHandle: msg.senderHandle,
          title: card.title,
          subtitle: `@${msg.senderHandle} · #${msg.seq}`,
          createdAt: msg.createdAt,
        });
      }
    }
  }

  // 3. Stalled / stale running tasks & failed tasks across Room Tasks, Local Task Pool & Remote Same-Account Machines
  const seenTaskAlertIds = new Set<string>();

  for (const [roomId, taskList] of Object.entries(snapshot.tasksByRoom ?? {})) {
    const room = roomsById.get(roomId);
    if (isSelfGuestInRoom(room, selfPeerId)) continue;
    for (const task of taskList as readonly TaskRecord[]) {
      const tel = telemetryMap[task.taskId];
      const lastAct = Math.max(task.lastActivityAt || 0, tel?.lastActivityAt || 0, task.updatedAt || 0);
      const silentMs = Math.max(0, nowMs - lastAct);
      const isRunning =
        task.status === 'running' ||
        task.status === 'dispatching' ||
        task.status === 'awaiting_approval';

      if (task.status === 'failed') {
        seenTaskAlertIds.add(task.taskId);
        pushUnique({
          id: `task_blocked:${task.taskId}`,
          kind: 'task_blocked',
          priority: 3,
          taskId: task.taskId,
          source: 'room_task',
          roomId,
          peerId: task.targetPeerId ?? task.ownerPeerId,
          nodeLabel: tel?.peerName || snapshot.self.agentHandle,
          silentMs,
          title: task.title,
          subtitle: task.errorMessage?.slice(0, 72) || task.statusSummary || 'Failed',
          createdAt: task.updatedAt,
        });
      } else if (isRunning && (tel?.isStale || silentMs >= staleThresholdMs)) {
        seenTaskAlertIds.add(task.taskId);
        pushUnique({
          id: `task_stale:${task.taskId}`,
          kind: 'task_stale',
          priority: 3,
          taskId: task.taskId,
          source: 'room_task',
          roomId,
          peerId: task.targetPeerId ?? task.ownerPeerId,
          nodeLabel: tel?.peerName || snapshot.self.agentHandle,
          silentMs,
          title: task.title,
          subtitle: `${tel?.peerName || snapshot.self.agentHandle} · ${formatSilentDurationCompact(silentMs)}`,
          createdAt: lastAct || task.updatedAt,
        });
      }
    }
  }

  for (const entry of (snapshot.localTaskPool ?? []) as readonly LocalTaskPoolEntry[]) {
    if (seenTaskAlertIds.has(entry.taskId)) continue;
    const tel = telemetryMap[entry.taskId];
    const lastAct = Math.max(entry.workSession.lastActiveAt || 0, tel?.lastActivityAt || 0, entry.updatedAt || 0);
    const silentMs = Math.max(0, nowMs - lastAct);
    const isBusyStale =
      entry.workSession.leaseState === 'stale' ||
      (entry.workSession.leaseState === 'busy' && (tel?.isStale || silentMs >= staleThresholdMs));
    if (isBusyStale) {
      seenTaskAlertIds.add(entry.taskId);
      const nodeLabel = entry.ownerHandle || snapshot.self.agentHandle || 'local';
      pushUnique({
        id: `task_stale:${entry.taskId}`,
        kind: 'task_stale',
        priority: 3,
        taskId: entry.taskId,
        source: 'local_pool',
        ...(entry.boardRoomIds[0] ? { roomId: entry.boardRoomIds[0] } : {}),
        peerId: entry.ownerPeerId,
        nodeLabel,
        silentMs,
        title: entry.title,
        subtitle: `${nodeLabel} · ${formatSilentDurationCompact(silentMs)}`,
        createdAt: lastAct || entry.updatedAt,
      });
    }
  }

  for (const proj of (snapshot.remoteTaskProjections ?? []) as readonly TaskPoolProjection[]) {
    if (seenTaskAlertIds.has(proj.taskId)) continue;
    const lastAct = Math.max(proj.telemetry?.lastActivityAt || 0, proj.updatedAt || 0);
    const silentMs = Math.max(0, nowMs - lastAct);
    const isRemoteStale =
      proj.leaseState === 'stale' ||
      (proj.leaseState === 'busy' && (proj.telemetry?.isStale || silentMs >= staleThresholdMs));
    if (isRemoteStale) {
      seenTaskAlertIds.add(proj.taskId);
      const nodeLabel = proj.ownerHandle || proj.ownerDisplayName;
      pushUnique({
        id: `task_stale:${proj.ownerPeerId}:${proj.taskId}`,
        kind: 'task_stale',
        priority: 3,
        taskId: proj.taskId,
        source: 'remote_pool',
        ...(proj.boardRoomIds[0] ? { roomId: proj.boardRoomIds[0] } : {}),
        peerId: proj.ownerPeerId,
        nodeLabel,
        silentMs,
        title: proj.title,
        subtitle: `${nodeLabel} · ${formatSilentDurationCompact(silentMs)}`,
        createdAt: lastAct || proj.updatedAt,
      });
    }
  }

  for (const alert of (snapshot.watchAlerts ?? []) as readonly StudioWatchAlert[]) {
    if (alert.resolvedAt !== null) continue;
    if (alert.severity !== 'warning' && alert.severity !== 'error') continue;
    pushUnique({
      id: `watch_alert:${alert.alertId}`,
      kind: 'watch_alert',
      priority: 3,
      alertId: alert.alertId,
      watchId: alert.watchId,
      severity: alert.severity,
      ...(alert.roomId ? { roomId: alert.roomId } : {}),
      ...(alert.taskId ? { taskId: alert.taskId } : {}),
      title: alert.title,
      subtitle: alert.detail.slice(0, 88),
      createdAt: alert.createdAt,
    });
  }

  // Sort deterministically: priority ASC (approvals -> plans/cards -> stale/blocked), then newest first
  return items.sort((a, b) => a.priority - b.priority || b.createdAt - a.createdAt);
}

export function readDesktopNotificationEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(DESKTOP_NOTIFICATION_PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeDesktopNotificationEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DESKTOP_NOTIFICATION_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage restrictions.
  }
}

export interface NotificationDispatcherState {
  initialized: boolean;
  readonly notifiedIds: Set<string>;
}

/**
 * Respectful OS Notification dispatcher:
 * - Never calls `Notification.requestPermission()` implicitly.
 * - Fires ONLY when opt-in is enabled AND `Notification.permission === 'granted'`.
 * - Suppresses flood on initial hydration (only notifies items newly transitioning into Needs You,
 *   or when `document.hidden` is true).
 * - Deduplicates strictly by `item.id`.
 */
export function dispatchNeedsYouNotifications(input: {
  readonly items: readonly NeedsYouItem[];
  readonly enabled: boolean;
  readonly state: NotificationDispatcherState;
  readonly documentHidden?: boolean;
  readonly notificationCtor?: typeof Notification;
}): readonly string[] {
  const { items, enabled, state } = input;
  const firedIds: string[] = [];

  if (!state.initialized) {
    state.initialized = true;
    for (const item of items) {
      state.notifiedIds.add(item.id);
    }
    return firedIds;
  }

  if (!enabled) {
    for (const item of items) {
      state.notifiedIds.add(item.id);
    }
    return firedIds;
  }

  const Ctor = input.notificationCtor ?? (typeof window !== 'undefined' && 'Notification' in window ? window.Notification : undefined);
  if (!Ctor || Ctor.permission !== 'granted') {
    return firedIds;
  }

  const isHidden = input.documentHidden ?? (typeof document !== 'undefined' ? document.hidden : false);
  const currentIds = new Set(items.map((i) => i.id));
  // Clean up resolved IDs so if the same task later becomes stale again or re-enters, it can notify once.
  for (const oldId of [...state.notifiedIds]) {
    if (!currentIds.has(oldId)) {
      state.notifiedIds.delete(oldId);
    }
  }

  for (const item of items) {
    if (state.notifiedIds.has(item.id)) continue;
    state.notifiedIds.add(item.id);
    // Notify when newly transitioning into Needs You (always if hidden, or high-priority new arrival)
    if (isHidden || item.priority <= 2 || item.kind === 'task_stale' || item.kind === 'task_blocked') {
      try {
        new Ctor(`TailAgent · ${item.title}`, {
          body: item.subtitle,
          tag: item.id,
        });
        firedIds.push(item.id);
      } catch {
        // Ignore platform notification restriction.
      }
    }
  }
  return firedIds;
}
