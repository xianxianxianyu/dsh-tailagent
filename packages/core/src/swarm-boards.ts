import { createHash, randomBytes } from 'node:crypto';
import type { LocalIdentity } from './identity.ts';
import type { RoomEngine } from './rooms.ts';
import type { TailAgentStorage } from './storage.ts';
import {
  isPeerId,
  isRoomId,
  isTaggedTailscaleLogin,
  normalizeTailscaleLogin,
  parseRoomId,
  TailAgentError,
  type BoardCallStackFrame,
  type BoardState,
  type ChainId,
  type PeerId,
  type Room,
  type RoomAttachment,
  type RoomId,
  type RoomMessage,
} from './types.ts';

export const MAX_BOARD_CALL_DEPTH = 3;
export const MAX_CONCURRENT_EPHEMERAL_BOARDS = 5;
export const DEFAULT_EPHEMERAL_BOARD_TTL_MS = 2 * 60 * 60 * 1000;
export const PRIMARY_PERSONAL_ROOM_NAME = 'TailAgent';

export function derivePrimaryPersonalRoomId(accountLogin?: string | null): RoomId {
  const normalized = normalizeTailscaleLogin(accountLogin);
  if (normalized && !isTaggedTailscaleLogin(normalized)) {
    const digest = createHash('sha256').update(`ts:${normalized}`).digest('hex').slice(0, 12);
    return parseRoomId(`rm_primary_${digest}`);
  }
  return parseRoomId('rm_primary_local');
}

export interface CreateEphemeralBoardInput {
  readonly members: readonly string[];
  readonly topic: string;
  readonly taskRef?: string;
  readonly traceId?: string;
  readonly callDepth?: number;
  readonly callStack?: readonly BoardCallStackFrame[];
  readonly ttlMs?: number;
  readonly maxHops?: number;
}

export interface PostBoardMessageInput {
  readonly roomId: RoomId;
  readonly to?: string;
  readonly content: string;
  readonly attachments?: readonly RoomAttachment[];
  readonly senderKind?: 'human' | 'agent';
  readonly chainId?: ChainId;
  readonly hop?: number;
}

export interface ReadBoardMessagesInput {
  readonly roomId: RoomId;
  readonly sinceSeq?: number;
  readonly limit?: number;
}

export interface ReadBoardMessagesResult {
  readonly roomId: RoomId;
  readonly topic: string;
  readonly boardState: BoardState;
  readonly nextSeq: number;
  readonly expiresAt: number | null;
  readonly parentTaskRef: string | null;
  readonly traceId: string | null;
  readonly callDepth: number;
  readonly closeSummary: string | null;
  readonly messages: readonly RoomMessage[];
}

export interface CloseEphemeralBoardInput {
  readonly roomId: RoomId;
  readonly summary: string;
  readonly force?: boolean;
  readonly postToPrimary?: boolean;
}

export interface CloseEphemeralBoardResult {
  readonly ok: true;
  readonly roomId: RoomId;
  readonly board: Room;
  readonly summary: string;
  readonly closedAt: number;
  readonly memoryPath?: string;
}

export function validateBoardCallGuards(input: {
  readonly callDepth: number;
  readonly callStack: readonly BoardCallStackFrame[];
  readonly targetPeerIds: readonly PeerId[];
  readonly taskRef?: string | null;
  readonly activeBoardCount: number;
}): void {
  if (input.callDepth >= MAX_BOARD_CALL_DEPTH) {
    throw new TailAgentError(
      'ERR_MAX_CALL_DEPTH',
      `Max ephemeral board call depth (${MAX_BOARD_CALL_DEPTH}) reached (depth=${input.callDepth})`,
      400,
    );
  }

  for (const targetPeerId of input.targetPeerIds) {
    const hasCycle = input.callStack.some((frame) => {
      if (frame.peerId !== targetPeerId) return false;
      if (input.taskRef && frame.taskRef) {
        return frame.taskRef === input.taskRef;
      }
      return true;
    });
    if (hasCycle) {
      throw new TailAgentError(
        'ERR_CALL_CYCLE',
        `Swarm call cycle detected targeting ${targetPeerId}${input.taskRef ? ` for task ${input.taskRef}` : ''}`,
        409,
        { details: { targetPeerId, ...(input.taskRef ? { taskRef: input.taskRef } : {}) } },
      );
    }
  }

  if (input.activeBoardCount >= MAX_CONCURRENT_EPHEMERAL_BOARDS) {
    throw new TailAgentError(
      'ERR_TOO_MANY_BOARDS',
      `Per-node active ephemeral board cap (${MAX_CONCURRENT_EPHEMERAL_BOARDS}) reached`,
      429,
      { details: { activeBoardCount: input.activeBoardCount, maxBoards: MAX_CONCURRENT_EPHEMERAL_BOARDS } },
    );
  }
}

export interface SwarmBoardControllerDeps {
  readonly identity: LocalIdentity;
  readonly storage: TailAgentStorage;
  readonly rooms: RoomEngine;
  readonly now: () => number;
  readonly listBusyTaskIdsForBoard: (roomId: RoomId) => readonly string[];
  readonly appendBoardCloseSummaryToMemory: (input: {
    readonly roomId: RoomId;
    readonly roomName: string;
    readonly summary: string;
  }) => { readonly path: string; readonly sizeBytes: number } | undefined;
  readonly onBoardUpdated: (board: Room) => void;
  readonly onBoardClosed: (event: { readonly roomId: RoomId; readonly summary: string; readonly closedAt: number }) => void;
  readonly broadcastBoardClosed: (room: Room, summary: string, closedAt: number) => void;
}

export class SwarmBoardController {
  private readonly deps: SwarmBoardControllerDeps;

  constructor(deps: SwarmBoardControllerDeps) {
    this.deps = deps;
  }

  private resolveMemberPeerIds(rawMembers: readonly string[]): PeerId[] {
    const peers = this.deps.storage.listPeers();
    const resolved: PeerId[] = [];
    const seen = new Set<PeerId>([this.deps.identity.peerId]);

    for (const raw of rawMembers) {
      const token = raw.trim();
      if (!token) continue;
      if (isPeerId(token)) {
        if (token === this.deps.identity.peerId || seen.has(token)) continue;
        const matched = this.deps.storage.getPeer(token);
        if (!matched) {
          throw new TailAgentError('PEER_NOT_MATCHED', `Board member peer is not matched: ${token}`, 404);
        }
        seen.add(token);
        resolved.push(token);
        continue;
      }
      const handle = token.replace(/^@/, '').toLowerCase();
      if (handle === this.deps.identity.agentHandle.toLowerCase()) continue;
      const matched = peers.find(
        (p) =>
          p.agentHandle.toLowerCase() === handle ||
          p.displayName.toLowerCase() === handle,
      );
      if (!matched) {
        throw new TailAgentError('PEER_NOT_MATCHED', `Unknown board member handle: ${token}`, 404);
      }
      if (!seen.has(matched.peerId)) {
        seen.add(matched.peerId);
        resolved.push(matched.peerId);
      }
    }
    return resolved;
  }

  createEphemeralBoard(input: CreateEphemeralBoardInput): Room {
    const topic = input.topic.trim();
    if (!topic) {
      throw new TailAgentError('INVALID_BOARD_TOPIC', 'Ephemeral board topic cannot be empty', 400);
    }

    const callStack: readonly BoardCallStackFrame[] = input.callStack ?? [];
    const callDepth = input.callDepth !== undefined ? input.callDepth : callStack.length;
    const targetPeerIds = this.resolveMemberPeerIds(input.members);
    const activeBoards = this.deps.storage.listEphemeralBoards({ activeOnly: true });

    validateBoardCallGuards({
      callDepth,
      callStack,
      targetPeerIds,
      taskRef: input.taskRef ?? null,
      activeBoardCount: activeBoards.length,
    });

    const nowMs = this.deps.now();
    const ttlMs = input.ttlMs !== undefined && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? Math.round(input.ttlMs)
      : DEFAULT_EPHEMERAL_BOARD_TTL_MS;
    const traceId = input.traceId?.trim() || `tr_${randomBytes(8).toString('base64url')}`;
    const nextCallStack: BoardCallStackFrame[] = [
      ...callStack,
      {
        peerId: this.deps.identity.peerId,
        ...(input.taskRef?.trim() ? { taskRef: input.taskRef.trim() } : {}),
      },
    ];

    const board = this.deps.rooms.createRoom({
      name: topic.slice(0, 120),
      peerIds: targetPeerIds,
      ...(input.maxHops !== undefined ? { maxHops: input.maxHops } : {}),
      roomKind: 'ephemeral',
      initiatorPeerId: this.deps.identity.peerId,
      boardState: 'open',
      expiresAt: nowMs + ttlMs,
      parentTaskRef: input.taskRef?.trim() || null,
      traceId,
      callDepth,
      callStack: nextCallStack,
    });

    this.deps.onBoardUpdated(board);
    return board;
  }

  async postBoardMessage(input: PostBoardMessageInput): Promise<RoomMessage> {
    if (!isRoomId(input.roomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', `Invalid board roomId: ${String(input.roomId)}`, 400);
    }
    const room = this.deps.storage.getRoom(input.roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Ephemeral board not found: ${input.roomId}`, 404);
    }
    if (room.roomKind !== 'ephemeral') {
      throw new TailAgentError('NOT_EPHEMERAL_BOARD', `Room ${input.roomId} is not an ephemeral board`, 400);
    }
    if (room.closedAt !== null || (room.boardState && room.boardState !== 'open')) {
      throw new TailAgentError(
        'BOARD_NOT_OPEN',
        `Ephemeral board ${input.roomId} is ${room.boardState ?? 'closed'} and cannot accept new messages`,
        409,
      );
    }

    const baseContent = input.content.trim();
    if (!baseContent && (!input.attachments || input.attachments.length === 0)) {
      throw new TailAgentError('EMPTY_MESSAGE', 'Board message content cannot be empty', 400);
    }

    const senderKind = input.senderKind ?? 'agent';
    let finalContent = baseContent;
    const rawTo = input.to?.trim();
    if (rawTo) {
      const otherAgents = room.members.filter(
        (m) => m.kind === 'agent' && (senderKind === 'human' || m.peerId !== this.deps.identity.peerId),
      );
      if (rawTo.toLowerCase() === 'all') {
        const missing = otherAgents
          .map((m) => `@${m.handle}`)
          .filter((mention) => !finalContent.toLowerCase().includes(mention.toLowerCase()));
        if (missing.length > 0) {
          finalContent = `${missing.join(' ')} ${finalContent}`.trim();
        }
      } else {
        const normalizedTo = rawTo.replace(/^@/, '').toLowerCase();
        const target = otherAgents.find(
          (m) =>
            m.handle.toLowerCase() === normalizedTo ||
            m.peerId.toLowerCase() === normalizedTo ||
            m.displayName.toLowerCase() === normalizedTo,
        );
        if (target) {
          const mention = `@${target.handle}`;
          if (!finalContent.toLowerCase().includes(mention.toLowerCase())) {
            finalContent = `${mention} ${finalContent}`.trim();
          }
        }
      }
    }

    if (senderKind === 'human') {
      return this.deps.rooms.sendHumanMessage(
        input.roomId,
        finalContent,
        input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : undefined,
      );
    }

    return this.deps.rooms.sendAgentMessage({
      roomId: input.roomId,
      content: finalContent,
      chainId: input.chainId ?? (`ch_${randomBytes(10).toString('base64url')}` as ChainId),
      hop: input.hop ?? 1,
      ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
    });
  }

  readBoardMessages(input: ReadBoardMessagesInput): ReadBoardMessagesResult {
    if (!isRoomId(input.roomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', `Invalid board roomId: ${String(input.roomId)}`, 400);
    }
    const room = this.deps.storage.getRoom(input.roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Ephemeral board not found: ${input.roomId}`, 404);
    }
    if (room.roomKind !== 'ephemeral') {
      throw new TailAgentError('NOT_EPHEMERAL_BOARD', `Room ${input.roomId} is not an ephemeral board`, 400);
    }

    const sinceSeq = typeof input.sinceSeq === 'number' && Number.isFinite(input.sinceSeq)
      ? Math.max(0, Math.floor(input.sinceSeq))
      : 0;
    const boundedLimit = typeof input.limit === 'number' && Number.isFinite(input.limit)
      ? Math.max(1, Math.min(50, Math.floor(input.limit)))
      : 20;

    const messages = this.deps.storage.getRoomMessages(input.roomId, {
      afterSeq: sinceSeq,
      limit: boundedLimit,
    });

    return {
      roomId: room.roomId,
      topic: room.name,
      boardState: room.boardState ?? (room.closedAt !== null ? 'archived' : 'open'),
      nextSeq: room.nextSeq,
      expiresAt: room.expiresAt ?? null,
      parentTaskRef: room.parentTaskRef ?? null,
      traceId: room.traceId ?? null,
      callDepth: room.callDepth ?? 0,
      closeSummary: room.closeSummary ?? null,
      messages,
    };
  }

  async closeEphemeralBoard(input: CloseEphemeralBoardInput): Promise<CloseEphemeralBoardResult> {
    if (!isRoomId(input.roomId)) {
      throw new TailAgentError('INVALID_ROOM_ID', `Invalid board roomId: ${String(input.roomId)}`, 400);
    }
    const room = this.deps.storage.getRoom(input.roomId);
    if (!room) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${input.roomId}`, 404);
    }
    if (room.roomKind === 'primary') {
      throw new TailAgentError(
        'CANNOT_CLOSE_PRIMARY_ROOM',
        'The primary personal chat room cannot be closed or archived',
        400,
      );
    }
    if (room.roomKind !== 'ephemeral') {
      throw new TailAgentError('NOT_EPHEMERAL_BOARD', `Room ${input.roomId} is not an ephemeral board`, 400);
    }

    const initiator = room.initiatorPeerId ?? room.ownerPeerId;
    const isInitiator = initiator === this.deps.identity.peerId;
    const canForceManage = Boolean(input.force) && this.deps.rooms.canManageRoom(room, this.deps.identity.peerId);
    if (!isInitiator && !canForceManage) {
      throw new TailAgentError(
        'NOT_BOARD_INITIATOR',
        'Only the board initiator can close this ephemeral board (or a same-account human with force=true)',
        403,
      );
    }

    const nowMs = this.deps.now();
    const trimmedSummary = input.summary.trim() || 'Board archived cleanly.';

    // Transition open -> draining while verifying whether linked tasks are still in flight.
    if (room.boardState === 'open' && room.closedAt === null) {
      this.deps.storage.updateRoomBoardState(room.roomId, {
        boardState: 'draining',
        updatedAt: nowMs,
      });
    }

    const busyTaskIds = this.deps.listBusyTaskIdsForBoard(room.roomId);
    if (busyTaskIds.length > 0 && !input.force) {
      // Restore open state so in-flight tasks can finish reporting before retrying close.
      this.deps.storage.updateRoomBoardState(room.roomId, {
        boardState: 'open',
        updatedAt: this.deps.now(),
      });
      throw new TailAgentError(
        'ERR_TASKS_IN_FLIGHT',
        `Cannot close board ${room.roomId} while ${busyTaskIds.length} linked task(s) are still busy: ${busyTaskIds.join(', ')}`,
        409,
        { details: { busyTaskIds } },
      );
    }

    const archived = this.deps.storage.updateRoomBoardState(room.roomId, {
      boardState: 'archived',
      closedAt: nowMs,
      closeSummary: trimmedSummary,
      updatedAt: nowMs,
    })!;

    let memoryPath: string | undefined;
    try {
      const saved = this.deps.appendBoardCloseSummaryToMemory({
        roomId: archived.roomId,
        roomName: archived.name,
        summary: trimmedSummary,
      });
      memoryPath = saved?.path;
    } catch {
      // Never block board archival if secret check or FS warning occurs on summary text.
    }

    // Dispose wake handles, interrupt router chains, clear ephemeral agent statuses, and notify peers.
    this.deps.rooms.finalizeEphemeralBoardArchive(archived, trimmedSummary, nowMs);
    this.deps.broadcastBoardClosed(archived, trimmedSummary, nowMs);
    this.deps.onBoardUpdated(archived);
    this.deps.onBoardClosed({
      roomId: archived.roomId,
      summary: trimmedSummary,
      closedAt: nowMs,
    });

    if (input.postToPrimary) {
      const primary = this.deps.storage.getPrimaryRoom();
      if (primary && primary.closedAt === null) {
        await this.deps.rooms.sendSystemNotice({
          roomId: primary.roomId,
          content: `[协作板已归档 · ${archived.name}] ${trimmedSummary}`,
        }).catch(() => {});
      }
    }

    return {
      ok: true as const,
      roomId: archived.roomId,
      board: archived,
      summary: trimmedSummary,
      closedAt: nowMs,
      ...(memoryPath ? { memoryPath } : {}),
    };
  }

  async sweepExpiredEphemeralBoards(): Promise<readonly RoomId[]> {
    const nowMs = this.deps.now();
    const active = this.deps.storage.listEphemeralBoards({ activeOnly: true });
    const archivedIds: RoomId[] = [];
    for (const board of active) {
      if (board.expiresAt === null || board.expiresAt === undefined || board.expiresAt > nowMs) {
        continue;
      }
      const busy = this.deps.listBusyTaskIdsForBoard(board.roomId);
      if (busy.length > 0) continue;
      try {
        await this.closeEphemeralBoard({
          roomId: board.roomId,
          summary: 'Auto-archived after idle TTL expiry',
          force: true,
        });
        archivedIds.push(board.roomId);
      } catch {
        // Ignore race if board already archived.
      }
    }
    return archivedIds;
  }
}
