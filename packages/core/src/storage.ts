import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sanitizeTaskPlanSteps } from './plan-progress.ts';
import { parseAgentExecutionTrace, parseRoomAttachments } from './protocol.ts';
import { sanitizeStoredNodeSettings, WorkspaceTaskStore } from './workspace-store.ts';
import {
  formatRoomWakeSessionId,
  formatTaShareLink,
  getMemberDevicePeerIds,
  isBoardState,
  isGuestAgentPolicy,
  isInviteId,
  isLocalTaskLeaseState,
  isLocalTaskRunMode,
  isLocalTaskRunnerKind,
  isMessageId,
  isPeerId,
  isRecord,
  isRoomId,
  isRoomKind,
  isSha256Hex,
  isStudioWatchKind,
  parseApprovalId,
  parseChainId,
  parseInviteId,
  parseKnockId,
  parseMemberId,
  parseMessageId,
  parsePeerId,
  parseRoomId,
  sanitizeAgentExecutionTrace,
  TailAgentError,
  type AgentExecutionTrace,
  type AgentWakeApprovalRecord,
  type AgentWakeApprovalStatus,
  type ApprovalId,
  type BoardCallStackFrame,
  type BoardState,
  type ChainId,
  type DismatchTombstone,
  type GuestAgentPolicy,
  type InviteId,
  type KnockId,
  type LocalTaskPoolEntry,
  type LocalTaskWorkSession,
  type MatchedPeer,
  type MemberId,
  type MemberKind,
  type MessageId,
  type NodeAgentSettings,
  type PeerId,
  type PendingMatchRequest,
  type Room,
  type RoomAttachment,
  type RoomGrantRecord,
  type RoomGrantRole,
  type RoomId,
  type RoomInviteRecord,
  type RoomKind,
  type RoomKnockRecord,
  type RoomKnockStatus,
  type RoomMember,
  type RoomMessage,
  type RoomTombstone,
  type RoomWakeEpochRecord,
  type SenderKind,
  type StudioWatchRecord,
  type StudioWatchStatus,
  type UiCardSubmissionRecord,
  type TrustSource,
} from './types.ts';

function parseStringArray(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === 'string');
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parseTrustSource(value: unknown): TrustSource {
  if (value === 'tailnet-same-account' || value === 'tailnet-explicit' || value === 'lan-code') {
    return value;
  }
  return 'lan-code';
}

function parseMemberKind(value: unknown): MemberKind {
  return value === 'agent' ? 'agent' : 'human';
}

function parseSenderKind(value: unknown): SenderKind {
  if (value === 'agent' || value === 'system' || value === 'human') {
    return value;
  }
  return 'human';
}

function parsePolicy(value: unknown): GuestAgentPolicy {
  return isGuestAgentPolicy(value) ? value : 'approve_on_mention';
}

function parseGrantRole(value: unknown): RoomGrantRole {
  return value === 'host' ? 'host' : 'guest';
}

function parseKnockStatus(value: unknown): RoomKnockStatus {
  if (value === 'approved' || value === 'rejected' || value === 'expired' || value === 'pending') {
    return value;
  }
  return 'pending';
}

function parseApprovalStatus(value: unknown): AgentWakeApprovalStatus {
  if (value === 'approved' || value === 'denied' || value === 'pending') {
    return value;
  }
  return 'pending';
}

function rowToPeer(row: unknown, connectedPeerIds: ReadonlySet<PeerId>): MatchedPeer {
  if (!isRecord(row)) throw new Error('Invalid peer row');
  const peerId = parsePeerId(row.peer_id);
  return {
    peerId,
    publicKey: asString(row.public_key),
    displayName: asString(row.display_name),
    agentHandle: asString(row.agent_handle),
    trustSource: parseTrustSource(row.trust_source),
    endpoints: parseStringArray(asString(row.endpoints_json, '[]')),
    tailscaleNodeId: asNullableString(row.tailscale_node_id),
    tailscaleLogin: asNullableString(row.tailscale_login),
    sameAccount: asNumber(row.same_account) === 1,
    matchedAt: asNumber(row.matched_at),
    lastSeenAt: asNumber(row.last_seen_at),
    connected: connectedPeerIds.has(peerId),
  };
}

function rowToPendingMatch(row: unknown): PendingMatchRequest {
  if (!isRecord(row)) throw new Error('Invalid pending_match row');
  return {
    peerId: parsePeerId(row.peer_id),
    publicKey: asString(row.public_key),
    displayName: asString(row.display_name),
    agentHandle: asString(row.agent_handle),
    source: 'tailnet',
    endpoint: asString(row.endpoint),
    tailscaleNodeId: asString(row.tailscale_node_id),
    tailscaleLogin: asString(row.tailscale_login),
    sameAccount: asNumber(row.same_account) === 1,
    sharedPeer: asNumber(row.shared_peer) === 1,
    tombstoned: asNumber(row.tombstoned) === 1,
    requestedAt: asNumber(row.requested_at),
  };
}

function rowToTombstone(row: unknown): DismatchTombstone {
  if (!isRecord(row)) throw new Error('Invalid tombstone row');
  return {
    peerId: parsePeerId(row.peer_id),
    tailscaleNodeId: asNullableString(row.tailscale_node_id),
    dismatchedAt: asNumber(row.dismatched_at),
    reason: asString(row.reason),
  };
}

function rowToRoomTombstone(row: unknown): RoomTombstone {
  if (!isRecord(row)) throw new Error('Invalid room_tombstone row');
  return {
    roomId: parseRoomId(row.room_id),
    deletedByPeerId: parsePeerId(row.deleted_by_peer_id),
    deletedAt: asNumber(row.deleted_at),
    reason: asNullableString(row.reason),
  };
}

function rowToMember(row: unknown): RoomMember {
  if (!isRecord(row)) throw new Error('Invalid room_member row');
  const peerId = parsePeerId(row.peer_id);
  const kind = parseMemberKind(row.kind);
  const accountKey = asNullableString(row.account_key);
  const rawDeviceJson = asNullableString(row.device_peer_ids_json);
  let devicePeerIds: PeerId[] | undefined;
  if (rawDeviceJson) {
    const parsed = parseStringArray(rawDeviceJson).filter((id): id is PeerId => isPeerId(id));
    if (kind === 'human') {
      devicePeerIds = [...new Set([peerId, ...parsed])];
    } else if (parsed.length > 0) {
      devicePeerIds = [...new Set(parsed)];
    }
  }
  const rawGuestInviteId = asNullableString(row.guest_invite_id);
  const guestInviteId = rawGuestInviteId && isInviteId(rawGuestInviteId) ? rawGuestInviteId : undefined;
  const isGuest = asNumber(row.is_guest) === 1;
  return {
    memberId: parseMemberId(row.member_id),
    peerId,
    kind,
    handle: asString(row.handle),
    displayName: asString(row.display_name),
    joinedAt: asNumber(row.joined_at),
    ...(accountKey ? { accountKey } : {}),
    ...(devicePeerIds ? { devicePeerIds } : {}),
    ...(isGuest ? { isGuest: true } : {}),
    ...(guestInviteId ? { guestInviteId } : {}),
  };
}

function rowToMessage(row: unknown): RoomMessage {
  if (!isRecord(row)) throw new Error('Invalid message row');
  const rawMentions = parseStringArray(asString(row.mentions_json, '[]'));
  const mentions: MemberId[] = [];
  for (const item of rawMentions) {
    mentions.push(parseMemberId(item));
  }
  const rawDevicePeerId = asNullableString(row.sender_device_peer_id);
  const senderDevicePeerId = rawDevicePeerId && isPeerId(rawDevicePeerId) ? rawDevicePeerId : undefined;
  const senderDeviceName = asNullableString(row.sender_device_name);
  let trace: AgentExecutionTrace | undefined;
  const rawTraceJson = asNullableString(row.trace_json);
  if (rawTraceJson) {
    try {
      const parsed: unknown = JSON.parse(rawTraceJson);
      trace = parseAgentExecutionTrace(parsed);
    } catch {
      trace = undefined;
    }
  }
  let attachments: RoomAttachment[] | undefined;
  const rawAttachmentsJson = asNullableString(row.attachments_json);
  if (rawAttachmentsJson) {
    try {
      const parsed: unknown = JSON.parse(rawAttachmentsJson);
      attachments = parseRoomAttachments(parsed);
    } catch {
      attachments = undefined;
    }
  }
  return {
    roomId: parseRoomId(row.room_id),
    seq: asNumber(row.seq),
    messageId: parseMessageId(row.message_id),
    senderMemberId: parseMemberId(row.sender_member_id),
    senderPeerId: parsePeerId(row.sender_peer_id),
    senderKind: parseSenderKind(row.sender_kind),
    senderHandle: asString(row.sender_handle),
    content: asString(row.content),
    mentions,
    hop: asNumber(row.hop),
    maxHops: asNumber(row.max_hops),
    chainId: parseChainId(row.chain_id),
    createdAt: asNumber(row.created_at),
    ...(senderDevicePeerId ? { senderDevicePeerId } : {}),
    ...(senderDeviceName ? { senderDeviceName } : {}),
    ...(trace ? { trace } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  };
}

export interface UpsertPeerInput {
  readonly peerId: PeerId;
  readonly publicKey: string;
  readonly displayName: string;
  readonly agentHandle: string;
  readonly trustSource: TrustSource;
  readonly endpoints: readonly string[];
  readonly tailscaleNodeId: string | null;
  readonly tailscaleLogin: string | null;
  readonly sameAccount: boolean;
  readonly matchedAt: number;
  readonly lastSeenAt: number;
}

export interface AppendRoomMessageInput {
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly senderMemberId: MemberId;
  readonly senderPeerId: PeerId;
  readonly senderKind: SenderKind;
  readonly senderHandle: string;
  readonly content: string;
  readonly mentions: readonly MemberId[];
  readonly hop: number;
  readonly maxHops: number;
  readonly chainId: ChainId;
  readonly createdAt: number;
  readonly senderDevicePeerId?: PeerId;
  readonly senderDeviceName?: string;
  readonly trace?: AgentExecutionTrace;
  readonly attachments?: readonly RoomAttachment[];
  readonly resetCircuitBreaker?: boolean;
  readonly setCircuitBrokenChainId?: ChainId | null;
}

export interface LocalProfileRecord {
  readonly displayName: string;
  readonly agentHandle: string;
  readonly updatedAt: number;
}

export interface StoredRoomKnock extends RoomKnockRecord {
  readonly bindingMaterial: string;
  readonly hostProof: string;
}

export interface InsertRoomInviteInput {
  readonly inviteId: InviteId;
  readonly roomId: RoomId;
  readonly code: string;
  readonly roomAlias: string;
  readonly hostAlias: string;
  readonly shareLink: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly maxGuests: number;
  readonly maxFailedAttempts: number;
  readonly historyBackfill: number;
  readonly guestAgentPolicy: GuestAgentPolicy;
  readonly requireKnock: boolean;
}

export interface UpsertRoomGrantInput {
  readonly roomId: RoomId;
  readonly peerId: PeerId;
  readonly role: RoomGrantRole;
  readonly publicKey: string;
  readonly displayName: string;
  readonly agentHandle: string;
  readonly endpoints: readonly string[];
  readonly inviteId: InviteId;
  readonly hostAlias: string | null;
  readonly joinedAt: number;
  readonly joinedSeq: number;
  readonly historyBackfill: number;
}

export interface InsertRoomKnockInput {
  readonly knockId: KnockId;
  readonly roomId: RoomId;
  readonly inviteId: InviteId;
  readonly guestPeerId: PeerId;
  readonly guestPublicKey: string;
  readonly guestDisplayName: string;
  readonly guestAgentHandle: string;
  readonly guestEndpoints: readonly string[];
  readonly bindingMaterial: string;
  readonly hostProof: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface InsertAgentWakeApprovalInput {
  readonly approvalId: ApprovalId;
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly messageSeq: number;
  readonly guestPeerId: PeerId;
  readonly guestDisplayName: string;
  readonly guestHandle: string;
  readonly targetAgentMemberId: MemberId;
  readonly targetAgentHandle: string;
  readonly promptSnippet: string;
  readonly chainId: ChainId;
  readonly hop: number;
  readonly createdAt: number;
}

function rowToRoomInvite(row: unknown): RoomInviteRecord {
  if (!isRecord(row)) throw new Error('Invalid room_invite row');
  const shareLink = asString(row.share_link) || formatTaShareLink('127.0.0.1', 7420, asString(row.code));
  return {
    inviteId: parseInviteId(row.invite_id),
    roomId: parseRoomId(row.room_id),
    code: asString(row.code),
    roomAlias: asString(row.room_alias),
    hostAlias: asString(row.host_alias),
    shareLink,
    createdAt: asNumber(row.created_at),
    expiresAt: asNumber(row.expires_at),
    maxGuests: asNumber(row.max_guests, 1),
    usedCount: asNumber(row.used_count, 0),
    failedAttempts: asNumber(row.failed_attempts, 0),
    maxFailedAttempts: asNumber(row.max_failed_attempts, 5),
    historyBackfill: asNumber(row.history_backfill, 0),
    guestAgentPolicy: parsePolicy(row.guest_agent_policy),
    requireKnock: asNumber(row.require_knock, 1) === 1,
    revokedAt: row.revoked_at === null || row.revoked_at === undefined ? null : asNumber(row.revoked_at),
  };
}

function rowToRoomGrant(row: unknown): RoomGrantRecord {
  if (!isRecord(row)) throw new Error('Invalid room_grant row');
  return {
    roomId: parseRoomId(row.room_id),
    peerId: parsePeerId(row.peer_id),
    role: parseGrantRole(row.role),
    publicKey: asString(row.public_key),
    displayName: asString(row.display_name),
    agentHandle: asString(row.agent_handle),
    endpoints: parseStringArray(asString(row.endpoints_json, '[]')),
    inviteId: parseInviteId(row.invite_id),
    hostAlias: asNullableString(row.host_alias),
    joinedAt: asNumber(row.joined_at),
    joinedSeq: asNumber(row.joined_seq, 0),
    historyBackfill: asNumber(row.history_backfill, 0),
    revokedAt: row.revoked_at === null || row.revoked_at === undefined ? null : asNumber(row.revoked_at),
    revokedReason: asNullableString(row.revoked_reason),
  };
}

function rowToRoomKnock(row: unknown): StoredRoomKnock {
  if (!isRecord(row)) throw new Error('Invalid room_knock row');
  return {
    knockId: parseKnockId(row.knock_id),
    roomId: parseRoomId(row.room_id),
    roomName: asString(row.room_name),
    inviteId: parseInviteId(row.invite_id),
    guestPeerId: parsePeerId(row.guest_peer_id),
    guestPublicKey: asString(row.guest_public_key),
    guestDisplayName: asString(row.guest_display_name),
    guestAgentHandle: asString(row.guest_agent_handle),
    guestEndpoints: parseStringArray(asString(row.guest_endpoints_json, '[]')),
    bindingMaterial: asString(row.binding_material),
    hostProof: asString(row.host_proof),
    status: parseKnockStatus(row.status),
    createdAt: asNumber(row.created_at),
    expiresAt: asNumber(row.expires_at),
    resolvedAt: row.resolved_at === null || row.resolved_at === undefined ? null : asNumber(row.resolved_at),
  };
}

function rowToAgentWakeApproval(row: unknown): AgentWakeApprovalRecord {
  if (!isRecord(row)) throw new Error('Invalid agent_wake_approval row');
  return {
    approvalId: parseApprovalId(row.approval_id),
    roomId: parseRoomId(row.room_id),
    roomName: asString(row.room_name),
    messageId: parseMessageId(row.message_id),
    messageSeq: asNumber(row.message_seq),
    guestPeerId: parsePeerId(row.guest_peer_id),
    guestDisplayName: asString(row.guest_display_name),
    guestHandle: asString(row.guest_handle),
    targetAgentMemberId: parseMemberId(row.target_agent_member_id),
    targetAgentHandle: asString(row.target_agent_handle),
    promptSnippet: asString(row.prompt_snippet),
    chainId: parseChainId(row.chain_id),
    hop: asNumber(row.hop),
    status: parseApprovalStatus(row.status),
    createdAt: asNumber(row.created_at),
    resolvedAt: row.resolved_at === null || row.resolved_at === undefined ? null : asNumber(row.resolved_at),
  };
}

export class TailAgentStorage {
  private readonly db: DatabaseSync;
  readonly assets: WorkspaceTaskStore;
  private closed = false;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.initSchema();
    this.assets = new WorkspaceTaskStore(this.db, (fn) => this.withTransaction(fn));
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS peers (
        peer_id TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        display_name TEXT NOT NULL,
        agent_handle TEXT NOT NULL,
        trust_source TEXT NOT NULL,
        endpoints_json TEXT NOT NULL,
        tailscale_node_id TEXT,
        tailscale_login TEXT,
        same_account INTEGER NOT NULL DEFAULT 0,
        matched_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tombstones (
        peer_id TEXT PRIMARY KEY,
        tailscale_node_id TEXT,
        dismatched_at INTEGER NOT NULL,
        reason TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tombstones_ts_node_id ON tombstones(tailscale_node_id);

      CREATE TABLE IF NOT EXISTS pending_matches (
        peer_id TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        display_name TEXT NOT NULL,
        agent_handle TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        tailscale_node_id TEXT NOT NULL,
        tailscale_login TEXT NOT NULL,
        same_account INTEGER NOT NULL DEFAULT 0,
        shared_peer INTEGER NOT NULL DEFAULT 0,
        tombstoned INTEGER NOT NULL DEFAULT 0,
        requested_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rooms (
        room_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_peer_id TEXT NOT NULL,
        max_hops INTEGER NOT NULL,
        next_seq INTEGER NOT NULL DEFAULT 1,
        circuit_broken_chain_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS room_tombstones (
        room_id TEXT PRIMARY KEY,
        deleted_by_peer_id TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        reason TEXT
      );

      CREATE TABLE IF NOT EXISTS room_members (
        room_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        handle TEXT NOT NULL,
        display_name TEXT NOT NULL,
        joined_at INTEGER NOT NULL,
        account_key TEXT,
        device_peer_ids_json TEXT,
        PRIMARY KEY (room_id, member_id),
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_room_members_peer_id ON room_members(peer_id);

      CREATE TABLE IF NOT EXISTS messages (
        room_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        message_id TEXT NOT NULL UNIQUE,
        sender_member_id TEXT NOT NULL,
        sender_peer_id TEXT NOT NULL,
        sender_kind TEXT NOT NULL,
        sender_handle TEXT NOT NULL,
        content TEXT NOT NULL,
        mentions_json TEXT NOT NULL,
        hop INTEGER NOT NULL,
        max_hops INTEGER NOT NULL,
        chain_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        sender_device_peer_id TEXT,
        sender_device_name TEXT,
        trace_json TEXT,
        attachments_json TEXT,
        PRIMARY KEY (room_id, seq),
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS agent_cursors (
        room_id TEXT NOT NULL,
        agent_member_id TEXT NOT NULL,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (room_id, agent_member_id),
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS room_wake_epochs (
        room_id TEXT PRIMARY KEY,
        epoch INTEGER NOT NULL DEFAULT 1,
        session_id TEXT NOT NULL,
        last_cursor_seq INTEGER NOT NULL DEFAULT 0,
        rotated_at INTEGER NOT NULL,
        last_wake_at INTEGER,
        surface_tokens INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        rotation_reason TEXT,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS tailnet_intents (
        target_id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tailnet_intents_expires_at ON tailnet_intents(expires_at);

      CREATE TABLE IF NOT EXISTS local_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        display_name TEXT NOT NULL,
        agent_handle TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS room_invites (
        invite_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        code TEXT NOT NULL,
        room_alias TEXT NOT NULL,
        host_alias TEXT NOT NULL,
        share_link TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        max_guests INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        max_failed_attempts INTEGER NOT NULL DEFAULT 5,
        history_backfill INTEGER NOT NULL DEFAULT 0,
        guest_agent_policy TEXT NOT NULL DEFAULT 'approve_on_mention',
        require_knock INTEGER NOT NULL DEFAULT 1,
        revoked_at INTEGER,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_room_invites_room_id ON room_invites(room_id);

      CREATE TABLE IF NOT EXISTS room_grants (
        room_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        role TEXT NOT NULL,
        public_key TEXT NOT NULL,
        display_name TEXT NOT NULL,
        agent_handle TEXT NOT NULL,
        endpoints_json TEXT NOT NULL,
        invite_id TEXT NOT NULL,
        host_alias TEXT,
        joined_at INTEGER NOT NULL,
        joined_seq INTEGER NOT NULL DEFAULT 0,
        history_backfill INTEGER NOT NULL DEFAULT 0,
        revoked_at INTEGER,
        revoked_reason TEXT,
        PRIMARY KEY (room_id, peer_id, role)
      );

      CREATE INDEX IF NOT EXISTS idx_room_grants_peer_id ON room_grants(peer_id);

      CREATE TABLE IF NOT EXISTS room_knocks (
        knock_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        invite_id TEXT NOT NULL,
        guest_peer_id TEXT NOT NULL,
        guest_public_key TEXT NOT NULL,
        guest_display_name TEXT NOT NULL,
        guest_agent_handle TEXT NOT NULL,
        guest_endpoints_json TEXT NOT NULL,
        binding_material TEXT NOT NULL,
        host_proof TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        resolved_at INTEGER,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_room_knocks_room_status ON room_knocks(room_id, status);

      CREATE TABLE IF NOT EXISTS agent_wake_approvals (
        approval_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        message_seq INTEGER NOT NULL,
        guest_peer_id TEXT NOT NULL,
        guest_display_name TEXT NOT NULL,
        guest_handle TEXT NOT NULL,
        target_agent_member_id TEXT NOT NULL,
        target_agent_handle TEXT NOT NULL,
        prompt_snippet TEXT NOT NULL,
        chain_id TEXT NOT NULL,
        hop INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        resolved_at INTEGER,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_agent_wake_approvals_room_status ON agent_wake_approvals(room_id, status);

      CREATE TABLE IF NOT EXISTS projects (
        project_id TEXT PRIMARY KEY,
        peer_id TEXT NOT NULL,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        default_branch TEXT NOT NULL DEFAULT 'main',
        remote_url TEXT,
        gc_interval_ms INTEGER NOT NULL DEFAULT 604800000,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(peer_id, root_path)
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        workspace_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('main', 'worktree')),
        path TEXT NOT NULL,
        branch TEXT,
        base_branch TEXT,
        task_id TEXT,
        is_dirty INTEGER NOT NULL DEFAULT 0,
        dirty_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('active', 'idle', 'stale', 'pending_gc', 'removed')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(peer_id, path),
        FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_workspaces_project_id ON workspaces(project_id);

      CREATE TABLE IF NOT EXISTS room_workspace_bindings (
        room_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        bound_by_peer_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (room_id, workspace_id),
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_room_workspace_bindings_room_id ON room_workspace_bindings(room_id);

      CREATE TABLE IF NOT EXISTS tasks (
        task_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        parent_task_id TEXT,
        depends_on_task_id TEXT,
        review_of_task_id TEXT,
        owner_peer_id TEXT NOT NULL,
        target_peer_id TEXT,
        remote_task_id TEXT,
        playbook_name TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('read_only', 'write', 'verify_only', 'maintenance')),
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (
          'drafting','ready','queued','dispatching','running',
          'awaiting_approval','verifying','ready_to_merge',
          'merged','completed','stopped','failed','cancelled','archived'
        )),
        current_rev INTEGER NOT NULL DEFAULT 1,
        confirmed_rev INTEGER,
        workspace_id TEXT,
        write_lock_held INTEGER NOT NULL DEFAULT 0 CHECK (write_lock_held IN (0, 1)),
        active_hand_session_id TEXT,
        author_hand_session_id TEXT,
        author_external_conv_id TEXT,
        pr_number INTEGER,
        head_sha TEXT,
        verdict_sha TEXT,
        patch_id TEXT,
        verdict TEXT CHECK (verdict IN ('PASS','PASS+NOTES','FAIL')),
        review_verdict TEXT,
        blind_review_verified INTEGER NOT NULL DEFAULT 0,
        verifier_peer_id TEXT,
        verifier_hand_session_id TEXT,
        verifier_external_conv_id TEXT,
        needs_reverify INTEGER NOT NULL DEFAULT 0,
        base_branch TEXT,
        merge_commit_sha TEXT,
        merge_conflict_files_json TEXT,
        merge_retry_count INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        error_message TEXT,
        plan_steps_json TEXT,
        status_summary TEXT,
        last_activity_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(workspace_id) ON DELETE SET NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_single_active_writer
        ON tasks(workspace_id)
        WHERE write_lock_held = 1 AND workspace_id IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_tasks_room_id ON tasks(room_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

      CREATE TABLE IF NOT EXISTS task_revisions (
        task_id TEXT NOT NULL,
        rev INTEGER NOT NULL,
        author_kind TEXT NOT NULL CHECK (author_kind IN ('mouth', 'human', 'brain')),
        spec_markdown TEXT NOT NULL,
        brief_markdown TEXT,
        playbook_name TEXT NOT NULL,
        change_note TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (task_id, rev),
        FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS hand_sessions (
        hand_session_id TEXT PRIMARY KEY,
        peer_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        task_id TEXT,
        runner_kind TEXT NOT NULL,
        external_conv_id TEXT,
        role TEXT NOT NULL CHECK (role IN ('reader', 'writer', 'verifier', 'maintenance')),
        model TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('idle','running','awaiting_approval','draining','superseded','closed')),
        turn_count INTEGER NOT NULL DEFAULT 0,
        last_summary TEXT,
        pid INTEGER,
        last_heartbeat_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_hand_sessions_workspace_id ON hand_sessions(workspace_id);

      CREATE TABLE IF NOT EXISTS maintenance_audits (
        audit_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        peer_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('worktree_gc', 'merge_stack')),
        df_before TEXT,
        df_after TEXT,
        items_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending_confirm', 'approved', 'executed', 'dismissed')),
        created_at INTEGER NOT NULL,
        resolved_at INTEGER,
        FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_maintenance_audits_project_id ON maintenance_audits(project_id);

      CREATE TABLE IF NOT EXISTS local_task_pool (
        task_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        work_dir TEXT NOT NULL,
        branch TEXT,
        mode TEXT NOT NULL DEFAULT 'read',
        owner_peer_id TEXT NOT NULL,
        work_session_json TEXT NOT NULL,
        board_room_ids_json TEXT NOT NULL DEFAULT '[]',
        plan_steps_json TEXT NOT NULL DEFAULT '[]',
        last_summary TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_local_task_pool_work_dir ON local_task_pool(work_dir);
      CREATE INDEX IF NOT EXISTS idx_local_task_pool_updated_at ON local_task_pool(updated_at DESC);

      CREATE TABLE IF NOT EXISTS ui_card_submissions (
        room_id TEXT NOT NULL,
        card_key TEXT NOT NULL,
        message_id TEXT NOT NULL,
        card_index INTEGER NOT NULL DEFAULT 0,
        submitted_by_peer_id TEXT NOT NULL,
        submitted_by_name TEXT NOT NULL,
        submitted_at INTEGER NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (room_id, card_key),
        FOREIGN KEY (room_id) REFERENCES rooms(room_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_ui_card_submissions_room ON ui_card_submissions(room_id, submitted_at DESC);

      CREATE TABLE IF NOT EXISTS studio_watches (
        watch_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('pr_ci', 'task_finish', 'schedule')),
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        room_id TEXT,
        task_id TEXT,
        work_dir TEXT,
        pr_ref TEXT,
        interval_ms INTEGER NOT NULL DEFAULT 60000,
        preset TEXT,
        auto_fix_prompt TEXT,
        max_attempts INTEGER NOT NULL DEFAULT 2,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_checked_at INTEGER,
        last_triggered_at INTEGER,
        last_status_text TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_studio_watches_status ON studio_watches(status, updated_at DESC);
    `);

    this.ensureColumn('rooms', 'guest_agent_policy', "TEXT NOT NULL DEFAULT 'approve_on_mention'");
    this.ensureColumn('rooms', 'closed_at', 'INTEGER');
    this.ensureColumn('rooms', 'room_kind', "TEXT NOT NULL DEFAULT 'legacy'");
    this.ensureColumn('rooms', 'initiator_peer_id', 'TEXT');
    this.ensureColumn('rooms', 'board_state', "TEXT NOT NULL DEFAULT 'open'");
    this.ensureColumn('rooms', 'expires_at', 'INTEGER');
    this.ensureColumn('rooms', 'parent_task_ref', 'TEXT');
    this.ensureColumn('rooms', 'trace_id', 'TEXT');
    this.ensureColumn('rooms', 'call_depth', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('rooms', 'call_stack_json', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('rooms', 'close_summary', 'TEXT');
    this.ensureColumn('room_members', 'account_key', 'TEXT');
    this.ensureColumn('room_members', 'device_peer_ids_json', 'TEXT');
    this.ensureColumn('room_members', 'is_guest', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('room_members', 'guest_invite_id', 'TEXT');
    this.ensureColumn('messages', 'sender_device_peer_id', 'TEXT');
    this.ensureColumn('messages', 'sender_device_name', 'TEXT');
    this.ensureColumn('messages', 'trace_json', 'TEXT');
    this.ensureColumn('messages', 'attachments_json', 'TEXT');
    this.ensureColumn('local_profile', 'node_settings_json', 'TEXT');
    this.ensureColumn('local_profile', 'home_workspace_path', 'TEXT');
    this.ensureColumn('local_profile', 'auto_approve_bound_workspace_files', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('local_profile', 'sync_home_workspace_to_dsh_sidebar', 'INTEGER NOT NULL DEFAULT 1');
    this.ensureColumn('local_profile', 'dsh_sidebar_registered_path', 'TEXT');
    this.ensureColumn('local_profile', 'dsh_sidebar_workspace_id', 'TEXT');
    this.ensureColumn('room_wake_epochs', 'frozen_memory_md', 'TEXT');
    this.ensureColumn('tasks', 'summary', 'TEXT');
    this.ensureColumn('tasks', 'error_message', 'TEXT');
    this.ensureColumn('tasks', 'review_of_task_id', 'TEXT');
    this.ensureColumn('tasks', 'target_peer_id', 'TEXT');
    this.ensureColumn('tasks', 'remote_task_id', 'TEXT');
    this.ensureColumn('tasks', 'blind_review_verified', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('tasks', 'review_verdict', 'TEXT');
    this.ensureColumn('tasks', 'verifier_hand_session_id', 'TEXT');
    this.ensureColumn('tasks', 'verifier_external_conv_id', 'TEXT');
    this.ensureColumn('tasks', 'author_external_conv_id', 'TEXT');
    this.ensureColumn('tasks', 'needs_reverify', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('tasks', 'base_branch', 'TEXT');
    this.ensureColumn('tasks', 'merge_commit_sha', 'TEXT');
    this.ensureColumn('tasks', 'merge_conflict_files_json', 'TEXT');
    this.ensureColumn('tasks', 'merge_retry_count', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('tasks', 'plan_steps_json', 'TEXT');
    this.ensureColumn('tasks', 'status_summary', 'TEXT');
    this.ensureColumn('tasks', 'last_activity_at', 'INTEGER');
    this.ensureColumn('hand_sessions', 'pid', 'INTEGER');
  }

  private ensureColumn(
    table: 'rooms' | 'room_members' | 'messages' | 'local_profile' | 'tasks' | 'hand_sessions' | 'room_wake_epochs',
    column: string,
    definition: string,
  ): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all();
    const exists = columns.some((row) => isRecord(row) && row.name === column);
    if (!exists) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  listTableNames(): string[] {
    const rows = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all();
    return rows.map((row) => (isRecord(row) ? asString(row.name) : '')).filter(Boolean);
  }

  getLocalProfile(): LocalProfileRecord | undefined {
    const row = this.db
      .prepare('SELECT display_name, agent_handle, updated_at FROM local_profile WHERE id = 1')
      .get();
    if (!isRecord(row)) return undefined;
    const displayName = asString(row.display_name).trim();
    const agentHandle = asString(row.agent_handle).trim();
    if (!displayName || !agentHandle) return undefined;
    return {
      displayName,
      agentHandle,
      updatedAt: asNumber(row.updated_at),
    };
  }

  setLocalProfile(input: LocalProfileRecord): void {
    this.db.prepare(`
      INSERT INTO local_profile (id, display_name, agent_handle, updated_at)
      VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        display_name = excluded.display_name,
        agent_handle = excluded.agent_handle,
        updated_at = excluded.updated_at
    `).run(input.displayName, input.agentHandle, input.updatedAt);
  }

  getNodeSettings(): Partial<NodeAgentSettings> | undefined {
    const row = this.db
      .prepare('SELECT node_settings_json FROM local_profile WHERE id = 1')
      .get();
    if (!isRecord(row)) return undefined;
    const raw = asNullableString(row.node_settings_json);
    if (!raw) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      return sanitizeStoredNodeSettings(parsed);
    } catch {
      return undefined;
    }
  }

  setNodeSettings(
    settings: NodeAgentSettings,
    identityFallback: { readonly displayName: string; readonly agentHandle: string },
    updatedAt: number,
  ): void {
    const serialized = JSON.stringify(settings);
    this.db.prepare(`
      INSERT INTO local_profile (id, display_name, agent_handle, updated_at, node_settings_json)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        node_settings_json = excluded.node_settings_json,
        updated_at = excluded.updated_at
    `).run(identityFallback.displayName, identityFallback.agentHandle, updatedAt, serialized);
  }

  getHomeWorkspaceConfig(): {
    readonly homeWorkspacePath: string | null;
    readonly autoApproveBoundWorkspaceFiles: boolean;
    readonly syncHomeWorkspaceToDshSidebar: boolean;
    readonly dshSidebarRegisteredPath: string | null;
    readonly dshSidebarWorkspaceId: string | null;
  } {
    const row = this.db
      .prepare(`
        SELECT
          home_workspace_path,
          auto_approve_bound_workspace_files,
          sync_home_workspace_to_dsh_sidebar,
          dsh_sidebar_registered_path,
          dsh_sidebar_workspace_id
        FROM local_profile
        WHERE id = 1
      `)
      .get();
    if (!isRecord(row)) {
      return {
        homeWorkspacePath: null,
        autoApproveBoundWorkspaceFiles: true,
        syncHomeWorkspaceToDshSidebar: true,
        dshSidebarRegisteredPath: null,
        dshSidebarWorkspaceId: null,
      };
    }
    const rawPath = asNullableString(row.home_workspace_path)?.trim() || null;
    const rawAuto = row.auto_approve_bound_workspace_files;
    const autoApprove = rawAuto === null || rawAuto === undefined ? true : asNumber(rawAuto, 1) === 1;
    const rawSync = row.sync_home_workspace_to_dsh_sidebar;
    const syncSidebar = rawSync === null || rawSync === undefined ? true : asNumber(rawSync, 1) === 1;
    const registeredPath = asNullableString(row.dsh_sidebar_registered_path)?.trim() || null;
    const workspaceId = asNullableString(row.dsh_sidebar_workspace_id)?.trim() || null;
    return {
      homeWorkspacePath: rawPath,
      autoApproveBoundWorkspaceFiles: autoApprove,
      syncHomeWorkspaceToDshSidebar: syncSidebar,
      dshSidebarRegisteredPath: registeredPath,
      dshSidebarWorkspaceId: workspaceId,
    };
  }

  setHomeWorkspacePath(
    homeWorkspacePath: string | null,
    identityFallback: { readonly displayName: string; readonly agentHandle: string },
    updatedAt: number,
  ): void {
    this.db.prepare(`
      INSERT INTO local_profile (id, display_name, agent_handle, updated_at, home_workspace_path)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        home_workspace_path = excluded.home_workspace_path,
        updated_at = excluded.updated_at
    `).run(identityFallback.displayName, identityFallback.agentHandle, updatedAt, homeWorkspacePath);
  }

  setAutoApproveBoundWorkspaceFiles(
    enabled: boolean,
    identityFallback: { readonly displayName: string; readonly agentHandle: string },
    updatedAt: number,
  ): void {
    this.db.prepare(`
      INSERT INTO local_profile (id, display_name, agent_handle, updated_at, auto_approve_bound_workspace_files)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        auto_approve_bound_workspace_files = excluded.auto_approve_bound_workspace_files,
        updated_at = excluded.updated_at
    `).run(identityFallback.displayName, identityFallback.agentHandle, updatedAt, enabled ? 1 : 0);
  }

  setSyncHomeWorkspaceToDshSidebar(
    enabled: boolean,
    identityFallback: { readonly displayName: string; readonly agentHandle: string },
    updatedAt: number,
  ): void {
    this.db.prepare(`
      INSERT INTO local_profile (id, display_name, agent_handle, updated_at, sync_home_workspace_to_dsh_sidebar)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        sync_home_workspace_to_dsh_sidebar = excluded.sync_home_workspace_to_dsh_sidebar,
        updated_at = excluded.updated_at
    `).run(identityFallback.displayName, identityFallback.agentHandle, updatedAt, enabled ? 1 : 0);
  }

  setDshSidebarRegistration(
    input: { readonly registeredPath: string | null; readonly workspaceId: string | null },
    identityFallback: { readonly displayName: string; readonly agentHandle: string },
    updatedAt: number,
  ): void {
    this.db.prepare(`
      INSERT INTO local_profile (
        id, display_name, agent_handle, updated_at,
        dsh_sidebar_registered_path, dsh_sidebar_workspace_id
      )
      VALUES (1, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        dsh_sidebar_registered_path = excluded.dsh_sidebar_registered_path,
        dsh_sidebar_workspace_id = excluded.dsh_sidebar_workspace_id,
        updated_at = excluded.updated_at
    `).run(
      identityFallback.displayName,
      identityFallback.agentHandle,
      updatedAt,
      input.registeredPath,
      input.workspaceId,
    );
  }

  private withTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  upsertPeer(input: UpsertPeerInput): MatchedPeer {
    const stmt = this.db.prepare(`
      INSERT INTO peers (
        peer_id, public_key, display_name, agent_handle, trust_source,
        endpoints_json, tailscale_node_id, tailscale_login, same_account,
        matched_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(peer_id) DO UPDATE SET
        public_key = excluded.public_key,
        display_name = excluded.display_name,
        agent_handle = excluded.agent_handle,
        trust_source = excluded.trust_source,
        endpoints_json = excluded.endpoints_json,
        tailscale_node_id = COALESCE(excluded.tailscale_node_id, peers.tailscale_node_id),
        tailscale_login = COALESCE(excluded.tailscale_login, peers.tailscale_login),
        same_account = excluded.same_account,
        matched_at = excluded.matched_at,
        last_seen_at = excluded.last_seen_at
    `);
    stmt.run(
      input.peerId,
      input.publicKey,
      input.displayName,
      input.agentHandle,
      input.trustSource,
      JSON.stringify([...new Set(input.endpoints)]),
      input.tailscaleNodeId,
      input.tailscaleLogin,
      input.sameAccount ? 1 : 0,
      input.matchedAt,
      input.lastSeenAt,
    );
    return this.getPeer(input.peerId)!;
  }

  touchPeer(peerId: PeerId, lastSeenAt: number, endpoints?: readonly string[]): void {
    if (endpoints && endpoints.length > 0) {
      const existing = this.getPeer(peerId);
      if (!existing) return;
      const merged = [...new Set([...endpoints, ...existing.endpoints])];
      this.db.prepare('UPDATE peers SET last_seen_at = ?, endpoints_json = ? WHERE peer_id = ?')
        .run(lastSeenAt, JSON.stringify(merged), peerId);
    } else {
      this.db.prepare('UPDATE peers SET last_seen_at = ? WHERE peer_id = ?').run(lastSeenAt, peerId);
    }
  }

  getPeer(peerId: PeerId, connectedPeerIds: ReadonlySet<PeerId> = new Set()): MatchedPeer | undefined {
    const row = this.db.prepare('SELECT * FROM peers WHERE peer_id = ?').get(peerId);
    return row ? rowToPeer(row, connectedPeerIds) : undefined;
  }

  listPeers(connectedPeerIds: ReadonlySet<PeerId> = new Set()): MatchedPeer[] {
    const rows = this.db.prepare('SELECT * FROM peers ORDER BY matched_at DESC').all();
    return rows.map((row) => rowToPeer(row, connectedPeerIds));
  }

  deletePeer(peerId: PeerId): MatchedPeer | undefined {
    const existing = this.getPeer(peerId);
    if (!existing) return undefined;
    this.db.prepare('DELETE FROM peers WHERE peer_id = ?').run(peerId);
    return existing;
  }

  writeTombstone(tombstone: DismatchTombstone): void {
    this.db.prepare(`
      INSERT INTO tombstones (peer_id, tailscale_node_id, dismatched_at, reason)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(peer_id) DO UPDATE SET
        tailscale_node_id = COALESCE(excluded.tailscale_node_id, tombstones.tailscale_node_id),
        dismatched_at = excluded.dismatched_at,
        reason = excluded.reason
    `).run(tombstone.peerId, tombstone.tailscaleNodeId, tombstone.dismatchedAt, tombstone.reason);
  }

  clearTombstone(peerId: PeerId, tailscaleNodeId?: string | null): void {
    this.db.prepare('DELETE FROM tombstones WHERE peer_id = ?').run(peerId);
    if (tailscaleNodeId) {
      this.db.prepare('DELETE FROM tombstones WHERE tailscale_node_id = ?').run(tailscaleNodeId);
    }
  }

  findTombstone(peerId: PeerId, tailscaleNodeId?: string | null): DismatchTombstone | undefined {
    const byPeer = this.db.prepare('SELECT * FROM tombstones WHERE peer_id = ?').get(peerId);
    if (byPeer) return rowToTombstone(byPeer);
    if (tailscaleNodeId) {
      const byNode = this.db.prepare('SELECT * FROM tombstones WHERE tailscale_node_id = ?').get(tailscaleNodeId);
      if (byNode) return rowToTombstone(byNode);
    }
    return undefined;
  }

  listTombstones(): DismatchTombstone[] {
    const rows = this.db.prepare('SELECT * FROM tombstones ORDER BY dismatched_at DESC').all();
    return rows.map((row) => rowToTombstone(row));
  }

  upsertPendingMatch(request: PendingMatchRequest): void {
    this.db.prepare(`
      INSERT INTO pending_matches (
        peer_id, public_key, display_name, agent_handle, endpoint,
        tailscale_node_id, tailscale_login, same_account, shared_peer,
        tombstoned, requested_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(peer_id) DO UPDATE SET
        public_key = excluded.public_key,
        display_name = excluded.display_name,
        agent_handle = excluded.agent_handle,
        endpoint = excluded.endpoint,
        tailscale_node_id = excluded.tailscale_node_id,
        tailscale_login = excluded.tailscale_login,
        same_account = excluded.same_account,
        shared_peer = excluded.shared_peer,
        tombstoned = excluded.tombstoned,
        requested_at = excluded.requested_at
    `).run(
      request.peerId,
      request.publicKey,
      request.displayName,
      request.agentHandle,
      request.endpoint,
      request.tailscaleNodeId,
      request.tailscaleLogin,
      request.sameAccount ? 1 : 0,
      request.sharedPeer ? 1 : 0,
      request.tombstoned ? 1 : 0,
      request.requestedAt,
    );
  }

  getPendingMatch(peerId: PeerId): PendingMatchRequest | undefined {
    const row = this.db.prepare('SELECT * FROM pending_matches WHERE peer_id = ?').get(peerId);
    return row ? rowToPendingMatch(row) : undefined;
  }

  listPendingMatches(): PendingMatchRequest[] {
    const rows = this.db.prepare('SELECT * FROM pending_matches ORDER BY requested_at DESC').all();
    return rows.map((row) => rowToPendingMatch(row));
  }

  deletePendingMatch(peerId: PeerId): void {
    this.db.prepare('DELETE FROM pending_matches WHERE peer_id = ?').run(peerId);
  }

  upsertTailnetIntent(targetId: string, createdAt: number, expiresAt: number): void {
    this.db.prepare(`
      INSERT INTO tailnet_intents (target_id, created_at, expires_at)
      VALUES (?, ?, ?)
      ON CONFLICT(target_id) DO UPDATE SET
        created_at = excluded.created_at,
        expires_at = excluded.expires_at
    `).run(targetId, createdAt, expiresAt);
  }

  hasTailnetIntent(targetId: string, nowMs: number): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM tailnet_intents WHERE target_id = ? AND expires_at > ?')
      .get(targetId, nowMs);
    return row !== undefined;
  }

  deleteTailnetIntent(targetId: string): void {
    this.db.prepare('DELETE FROM tailnet_intents WHERE target_id = ?').run(targetId);
  }

  pruneExpiredTailnetIntents(nowMs: number): void {
    this.db.prepare('DELETE FROM tailnet_intents WHERE expires_at <= ?').run(nowMs);
  }

  upsertRoom(room: Room): Room {
    return this.withTransaction(() => {
      const roomKind: RoomKind = room.roomKind && isRoomKind(room.roomKind) ? room.roomKind : 'legacy';
      const boardState: BoardState = room.boardState && isBoardState(room.boardState) ? room.boardState : 'open';
      const callDepth = typeof room.callDepth === 'number' && Number.isInteger(room.callDepth) && room.callDepth >= 0
        ? room.callDepth
        : 0;
      const callStackJson = JSON.stringify(room.callStack ?? []);

      this.db.prepare(`
        INSERT INTO rooms (
          room_id, name, owner_peer_id, max_hops, next_seq,
          circuit_broken_chain_id, guest_agent_policy, closed_at, created_at, updated_at,
          room_kind, initiator_peer_id, board_state, expires_at, parent_task_ref,
          trace_id, call_depth, call_stack_json, close_summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(room_id) DO UPDATE SET
          name = excluded.name,
          owner_peer_id = CASE
            WHEN rooms.room_kind = 'primary' AND excluded.room_kind = 'primary' THEN excluded.owner_peer_id
            ELSE rooms.owner_peer_id
          END,
          max_hops = excluded.max_hops,
          next_seq = MAX(rooms.next_seq, excluded.next_seq),
          circuit_broken_chain_id = excluded.circuit_broken_chain_id,
          guest_agent_policy = excluded.guest_agent_policy,
          closed_at = excluded.closed_at,
          updated_at = excluded.updated_at,
          room_kind = excluded.room_kind,
          initiator_peer_id = COALESCE(excluded.initiator_peer_id, rooms.initiator_peer_id),
          board_state = excluded.board_state,
          expires_at = COALESCE(excluded.expires_at, rooms.expires_at),
          parent_task_ref = COALESCE(excluded.parent_task_ref, rooms.parent_task_ref),
          trace_id = COALESCE(excluded.trace_id, rooms.trace_id),
          call_depth = excluded.call_depth,
          call_stack_json = excluded.call_stack_json,
          close_summary = COALESCE(excluded.close_summary, rooms.close_summary)
      `).run(
        room.roomId,
        room.name,
        room.ownerPeerId,
        room.maxHops,
        room.nextSeq,
        room.circuitBrokenChainId,
        room.guestAgentPolicy,
        room.closedAt,
        room.createdAt,
        room.updatedAt,
        roomKind,
        room.initiatorPeerId ?? null,
        boardState,
        room.expiresAt ?? null,
        room.parentTaskRef ?? null,
        room.traceId ?? null,
        callDepth,
        callStackJson,
        room.closeSummary ?? null,
      );

      this.db.prepare('DELETE FROM room_members WHERE room_id = ?').run(room.roomId);
      const insertMember = this.db.prepare(`
        INSERT INTO room_members (
          room_id, member_id, peer_id, kind, handle, display_name, joined_at,
          account_key, device_peer_ids_json, is_guest, guest_invite_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const member of room.members) {
        const deviceJson = member.devicePeerIds && member.devicePeerIds.length > 0
          ? JSON.stringify([...new Set(member.devicePeerIds)])
          : null;
        insertMember.run(
          room.roomId,
          member.memberId,
          member.peerId,
          member.kind,
          member.handle,
          member.displayName,
          member.joinedAt,
          member.accountKey ?? null,
          deviceJson,
          member.isGuest ? 1 : 0,
          member.guestInviteId ?? null,
        );
      }
      return this.getRoom(room.roomId)!;
    });
  }

  getRoom(roomId: RoomId): Room | undefined {
    const row = this.db.prepare('SELECT * FROM rooms WHERE room_id = ?').get(roomId);
    if (!isRecord(row)) return undefined;
    const memberRows = this.db
      .prepare('SELECT * FROM room_members WHERE room_id = ? ORDER BY joined_at ASC, member_id ASC')
      .all(roomId);
    const rawBroken = asNullableString(row.circuit_broken_chain_id);
    const closedAt = row.closed_at === null || row.closed_at === undefined ? null : asNumber(row.closed_at);
    const rawKind = asNullableString(row.room_kind);
    const roomKind: RoomKind = rawKind && isRoomKind(rawKind) ? rawKind : 'legacy';
    const rawInitiator = asNullableString(row.initiator_peer_id);
    const initiatorPeerId = rawInitiator && isPeerId(rawInitiator) ? rawInitiator : null;
    const rawBoardState = asNullableString(row.board_state);
    const boardState: BoardState = rawBoardState && isBoardState(rawBoardState) ? rawBoardState : 'open';
    const expiresAt = row.expires_at === null || row.expires_at === undefined ? null : asNumber(row.expires_at);
    const parentTaskRef = asNullableString(row.parent_task_ref);
    const traceId = asNullableString(row.trace_id);
    const callDepth = asNumber(row.call_depth, 0);
    const rawCallStack = asNullableString(row.call_stack_json) ?? '[]';
    let callStack: BoardCallStackFrame[] = [];
    try {
      const parsed: unknown = JSON.parse(rawCallStack);
      if (Array.isArray(parsed)) {
        callStack = parsed
          .filter((item): item is Record<string, unknown> => isRecord(item) && isPeerId(item.peerId))
          .map((item) => ({
            peerId: item.peerId as PeerId,
            ...(typeof item.taskRef === 'string' && item.taskRef ? { taskRef: item.taskRef } : {}),
            ...(isRoomId(item.boardRoomId) ? { boardRoomId: item.boardRoomId } : {}),
          }));
      }
    } catch {
      callStack = [];
    }
    const closeSummary = asNullableString(row.close_summary);

    return {
      roomId: parseRoomId(row.room_id),
      name: asString(row.name),
      ownerPeerId: parsePeerId(row.owner_peer_id),
      maxHops: asNumber(row.max_hops, 6),
      nextSeq: asNumber(row.next_seq, 1),
      circuitBrokenChainId: rawBroken ? parseChainId(rawBroken) : null,
      guestAgentPolicy: parsePolicy(row.guest_agent_policy),
      closedAt,
      createdAt: asNumber(row.created_at),
      updatedAt: asNumber(row.updated_at),
      members: memberRows.map((m) => rowToMember(m)),
      roomKind,
      initiatorPeerId,
      boardState,
      expiresAt,
      parentTaskRef,
      traceId,
      callDepth,
      callStack,
      closeSummary,
    };
  }

  getPrimaryRoom(): Room | undefined {
    const row = this.db
      .prepare("SELECT room_id FROM rooms WHERE room_kind = 'primary' ORDER BY updated_at DESC LIMIT 1")
      .get();
    if (!isRecord(row) || !isRoomId(row.room_id)) return undefined;
    return this.getRoom(row.room_id);
  }

  listEphemeralBoards(options?: { readonly activeOnly?: boolean }): Room[] {
    const sql = options?.activeOnly
      ? "SELECT room_id FROM rooms WHERE room_kind = 'ephemeral' AND closed_at IS NULL AND board_state IN ('open', 'draining') ORDER BY updated_at DESC"
      : "SELECT room_id FROM rooms WHERE room_kind = 'ephemeral' ORDER BY updated_at DESC";
    const rows = this.db.prepare(sql).all();
    const out: Room[] = [];
    for (const row of rows) {
      if (isRecord(row) && isRoomId(row.room_id)) {
        const room = this.getRoom(row.room_id);
        if (room) out.push(room);
      }
    }
    return out;
  }

  updateRoomBoardState(
    roomId: RoomId,
    input: {
      readonly boardState: BoardState;
      readonly closedAt?: number | null;
      readonly closeSummary?: string | null;
      readonly updatedAt: number;
    },
  ): Room | undefined {
    const existing = this.getRoom(roomId);
    if (!existing) return undefined;
    const nextClosedAt = input.closedAt !== undefined ? input.closedAt : existing.closedAt;
    const nextCloseSummary = input.closeSummary !== undefined ? input.closeSummary : (existing.closeSummary ?? null);
    this.db.prepare(`
      UPDATE rooms
      SET board_state = ?,
          closed_at = ?,
          close_summary = ?,
          updated_at = ?
      WHERE room_id = ?
    `).run(input.boardState, nextClosedAt, nextCloseSummary, input.updatedAt, roomId);
    return this.getRoom(roomId);
  }

  listRooms(): Room[] {
    const rows = this.db.prepare('SELECT room_id FROM rooms ORDER BY updated_at DESC').all();
    const rooms: Room[] = [];
    for (const row of rows) {
      if (isRecord(row)) {
        const room = this.getRoom(parseRoomId(row.room_id));
        if (room) rooms.push(room);
      }
    }
    return rooms;
  }

  listHostedRooms(ownerPeerId: PeerId): Room[] {
    const rows = this.db
      .prepare('SELECT room_id FROM rooms WHERE owner_peer_id = ? ORDER BY updated_at DESC')
      .all(ownerPeerId);
    const rooms: Room[] = [];
    for (const row of rows) {
      if (isRecord(row)) {
        const room = this.getRoom(parseRoomId(row.room_id));
        if (room) rooms.push(room);
      }
    }
    return rooms;
  }

  removePeerFromRoom(
    roomId: RoomId,
    peerId: PeerId,
    updatedAt: number,
  ): { removedMembers: RoomMember[]; changed: boolean; room: Room | undefined } {
    return this.withTransaction(() => {
      const room = this.getRoom(roomId);
      if (!room) {
        return { removedMembers: [], changed: false, room: undefined };
      }

      const removedMembers: RoomMember[] = [];
      const nextMembers: RoomMember[] = [];
      let changed = false;

      for (const member of room.members) {
        if (member.kind === 'agent') {
          if (member.peerId === peerId) {
            removedMembers.push(member);
            changed = true;
          } else {
            nextMembers.push(member);
          }
          continue;
        }

        const devices = getMemberDevicePeerIds(member);
        if (!devices.includes(peerId)) {
          nextMembers.push(member);
          continue;
        }

        const remaining = devices.filter((id) => id !== peerId);
        changed = true;
        if (remaining.length === 0) {
          removedMembers.push(member);
          continue;
        }
        const nextPrimaryPeerId = remaining[0]!;
        nextMembers.push({
          ...member,
          peerId: nextPrimaryPeerId,
          devicePeerIds: remaining,
        });
      }

      if (changed) {
        this.db.prepare('DELETE FROM room_members WHERE room_id = ?').run(roomId);
        const insertMember = this.db.prepare(`
          INSERT INTO room_members (
            room_id, member_id, peer_id, kind, handle, display_name, joined_at,
            account_key, device_peer_ids_json, is_guest, guest_invite_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const member of nextMembers) {
          const deviceJson = member.devicePeerIds && member.devicePeerIds.length > 0
            ? JSON.stringify([...new Set(member.devicePeerIds)])
            : null;
          insertMember.run(
            roomId,
            member.memberId,
            member.peerId,
            member.kind,
            member.handle,
            member.displayName,
            member.joinedAt,
            member.accountKey ?? null,
            deviceJson,
            member.isGuest ? 1 : 0,
            member.guestInviteId ?? null,
          );
        }
        this.db.prepare('UPDATE rooms SET updated_at = ? WHERE room_id = ?').run(updatedAt, roomId);
      }

      return { removedMembers, changed, room: this.getRoom(roomId) };
    });
  }

  setRoomGuestAgentPolicy(roomId: RoomId, policy: GuestAgentPolicy, updatedAt: number): Room | undefined {
    this.db.prepare('UPDATE rooms SET guest_agent_policy = ?, updated_at = ? WHERE room_id = ?')
      .run(policy, updatedAt, roomId);
    return this.getRoom(roomId);
  }

  closeRoom(roomId: RoomId, closedAt: number): Room | undefined {
    this.db.prepare('UPDATE rooms SET closed_at = ?, updated_at = ? WHERE room_id = ?')
      .run(closedAt, closedAt, roomId);
    return this.getRoom(roomId);
  }

  isRoomTombstoned(roomId: RoomId): boolean {
    const row = this.db.prepare('SELECT 1 FROM room_tombstones WHERE room_id = ?').get(roomId);
    return row !== undefined;
  }

  getRoomTombstone(roomId: RoomId): RoomTombstone | undefined {
    const row = this.db.prepare('SELECT * FROM room_tombstones WHERE room_id = ?').get(roomId);
    return row ? rowToRoomTombstone(row) : undefined;
  }

  listRoomTombstones(): RoomTombstone[] {
    return this.db
      .prepare('SELECT * FROM room_tombstones ORDER BY deleted_at DESC')
      .all()
      .map((row) => rowToRoomTombstone(row));
  }

  recordRoomTombstone(input: {
    readonly roomId: RoomId;
    readonly deletedByPeerId: PeerId;
    readonly deletedAt: number;
    readonly reason?: string | null;
  }): RoomTombstone {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO room_tombstones (room_id, deleted_by_peer_id, deleted_at, reason)
        VALUES (?, ?, ?, ?)
      `)
      .run(input.roomId, input.deletedByPeerId, input.deletedAt, input.reason ?? null);
    return this.getRoomTombstone(input.roomId)!;
  }

  deleteRoom(
    roomId: RoomId,
    deletedByPeerId: PeerId,
    deletedAt: number,
    reason?: string | null,
  ): { readonly deleted: boolean; readonly tombstone: RoomTombstone } {
    return this.withTransaction(() => {
      this.db.prepare('DELETE FROM room_grants WHERE room_id = ?').run(roomId);
      const info = this.db.prepare('DELETE FROM rooms WHERE room_id = ?').run(roomId);
      const tombstone = this.recordRoomTombstone({
        roomId,
        deletedByPeerId,
        deletedAt,
        reason: reason ?? null,
      });
      return {
        deleted: Number(info.changes ?? 0) > 0,
        tombstone,
      };
    });
  }

  promoteRoomGuestMembers(roomId: RoomId, peerId: PeerId, updatedAt: number): Room | undefined {
    this.db.prepare('UPDATE room_members SET is_guest = 0, guest_invite_id = NULL WHERE room_id = ? AND peer_id = ?')
      .run(roomId, peerId);
    this.db.prepare('UPDATE rooms SET updated_at = ? WHERE room_id = ?')
      .run(updatedAt, roomId);
    return this.getRoom(roomId);
  }

  setCircuitBrokenChain(roomId: RoomId, chainId: ChainId | null, updatedAt: number): void {
    this.db.prepare('UPDATE rooms SET circuit_broken_chain_id = ?, updated_at = ? WHERE room_id = ?')
      .run(chainId, updatedAt, roomId);
  }

  appendPrimaryMessage(input: AppendRoomMessageInput): { message: RoomMessage; room: Room } {
    return this.withTransaction(() => {
      const existingById = this.db
        .prepare('SELECT * FROM messages WHERE message_id = ?')
        .get(input.messageId);
      if (existingById) {
        const room = this.getRoom(input.roomId);
        if (!room) throw new Error(`Room not found: ${input.roomId}`);
        return { message: rowToMessage(existingById), room };
      }

      const room = this.getRoom(input.roomId);
      if (!room) throw new Error(`Room not found: ${input.roomId}`);
      const seq = room.nextSeq;
      const nextSeq = seq + 1;
      const nextBroken = input.resetCircuitBreaker
        ? null
        : input.setCircuitBrokenChainId !== undefined
          ? input.setCircuitBrokenChainId
          : room.circuitBrokenChainId;

      this.db.prepare(`
        INSERT INTO messages (
          room_id, seq, message_id, sender_member_id, sender_peer_id,
          sender_kind, sender_handle, content, mentions_json, hop,
          max_hops, chain_id, created_at, sender_device_peer_id, sender_device_name, trace_json, attachments_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        input.roomId,
        seq,
        input.messageId,
        input.senderMemberId,
        input.senderPeerId,
        input.senderKind,
        input.senderHandle,
        input.content,
        JSON.stringify(input.mentions),
        input.hop,
        input.maxHops,
        input.chainId,
        input.createdAt,
        input.senderDevicePeerId ?? null,
        input.senderDeviceName ?? null,
        input.trace ? JSON.stringify(sanitizeAgentExecutionTrace(input.trace, { forPersistence: true })) : null,
        input.attachments && input.attachments.length > 0 ? JSON.stringify(input.attachments) : null,
      );

      this.db.prepare(`
        UPDATE rooms
        SET next_seq = ?, circuit_broken_chain_id = ?, updated_at = ?
        WHERE room_id = ?
      `).run(nextSeq, nextBroken, input.createdAt, input.roomId);

      const stored = this.db
        .prepare('SELECT * FROM messages WHERE room_id = ? AND seq = ?')
        .get(input.roomId, seq);
      return {
        message: rowToMessage(stored),
        room: this.getRoom(input.roomId)!,
      };
    });
  }

  upsertReplicatedMessage(message: RoomMessage): { inserted: boolean; room: Room } {
    return this.withTransaction(() => {
      const room = this.getRoom(message.roomId);
      if (!room) throw new Error(`Room not found for replication: ${message.roomId}`);

      const existing = this.db
        .prepare('SELECT message_id FROM messages WHERE room_id = ? AND (seq = ? OR message_id = ?)')
        .get(message.roomId, message.seq, message.messageId);
      if (existing) {
        return { inserted: false, room };
      }

      this.db.prepare(`
        INSERT INTO messages (
          room_id, seq, message_id, sender_member_id, sender_peer_id,
          sender_kind, sender_handle, content, mentions_json, hop,
          max_hops, chain_id, created_at, sender_device_peer_id, sender_device_name, trace_json, attachments_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        message.roomId,
        message.seq,
        message.messageId,
        message.senderMemberId,
        message.senderPeerId,
        message.senderKind,
        message.senderHandle,
        message.content,
        JSON.stringify(message.mentions),
        message.hop,
        message.maxHops,
        message.chainId,
        message.createdAt,
        message.senderDevicePeerId ?? null,
        message.senderDeviceName ?? null,
        message.trace ? JSON.stringify(sanitizeAgentExecutionTrace(message.trace, { forPersistence: true })) : null,
        message.attachments && message.attachments.length > 0 ? JSON.stringify(message.attachments) : null,
      );

      const nextSeq = Math.max(room.nextSeq, message.seq + 1);
      const nextBroken = message.senderKind === 'human' ? null : room.circuitBrokenChainId;
      this.db.prepare(`
        UPDATE rooms
        SET next_seq = ?, circuit_broken_chain_id = ?, updated_at = MAX(updated_at, ?)
        WHERE room_id = ?
      `).run(nextSeq, nextBroken, message.createdAt, message.roomId);

      return { inserted: true, room: this.getRoom(message.roomId)! };
    });
  }

  getRoomMessages(roomId: RoomId, options?: { afterSeq?: number; throughSeq?: number; limit?: number }): RoomMessage[] {
    const afterSeq = options?.afterSeq ?? 0;
    const throughSeq = options?.throughSeq;
    const limit = options?.limit ?? 500;
    if (throughSeq !== undefined) {
      const rows = this.db
        .prepare('SELECT * FROM messages WHERE room_id = ? AND seq > ? AND seq <= ? ORDER BY seq ASC LIMIT ?')
        .all(roomId, afterSeq, throughSeq, limit);
      return rows.map((row) => rowToMessage(row));
    }
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(roomId, afterSeq, limit);
    return rows.map((row) => rowToMessage(row));
  }

  getGuestVisibleMessages(roomId: RoomId, joinedSeq: number, historyBackfill: number, limit = 1000): RoomMessage[] {
    if (historyBackfill <= 0) {
      const rows = this.db
        .prepare('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
        .all(roomId, joinedSeq, limit);
      return rows.map((row) => rowToMessage(row));
    }
    const backfilledRows = this.db
      .prepare('SELECT * FROM (SELECT * FROM messages WHERE room_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC')
      .all(roomId, joinedSeq, historyBackfill);
    const afterRows = this.db
      .prepare('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(roomId, joinedSeq, limit);
    return [...backfilledRows.map((r) => rowToMessage(r)), ...afterRows.map((r) => rowToMessage(r))];
  }

  getRoomMessageById(messageId: MessageId): RoomMessage | undefined {
    const row = this.db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId);
    return row ? rowToMessage(row) : undefined;
  }

  getGuestMinVisibleSeq(roomId: RoomId, joinedSeq: number, historyBackfill: number): number {
    if (historyBackfill <= 0) {
      return joinedSeq + 1;
    }
    const row = this.db
      .prepare('SELECT MIN(seq) AS min_seq FROM (SELECT seq FROM messages WHERE room_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ?)')
      .get(roomId, joinedSeq, historyBackfill);
    if (isRecord(row) && typeof row.min_seq === 'number' && Number.isFinite(row.min_seq)) {
      return row.min_seq;
    }
    return joinedSeq + 1;
  }

  findRoomBlobAttachment(
    roomId: RoomId,
    sha256: string,
    options?: { readonly minSeq?: number },
  ): { readonly attachment: RoomAttachment; readonly seq: number } | undefined {
    if (!isSha256Hex(sha256)) return undefined;
    const rows = options?.minSeq !== undefined
      ? this.db
          .prepare('SELECT seq, attachments_json FROM messages WHERE room_id = ? AND attachments_json IS NOT NULL AND seq >= ? ORDER BY seq DESC')
          .all(roomId, options.minSeq)
      : this.db
          .prepare('SELECT seq, attachments_json FROM messages WHERE room_id = ? AND attachments_json IS NOT NULL ORDER BY seq DESC')
          .all(roomId);
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const rawJson = asNullableString(row.attachments_json);
      if (!rawJson) continue;
      try {
        const parsed = parseRoomAttachments(JSON.parse(rawJson));
        const match = parsed?.find((item) => item.sha256 === sha256);
        if (match) {
          return { attachment: match, seq: asNumber(row.seq) };
        }
      } catch {
        // Skip malformed attachments_json row.
      }
    }
    return undefined;
  }

  listAllReferencedBlobSha256s(): Set<string> {
    const out = new Set<string>();
    const rows = this.db
      .prepare('SELECT attachments_json FROM messages WHERE attachments_json IS NOT NULL')
      .all();
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const rawJson = asNullableString(row.attachments_json);
      if (!rawJson) continue;
      try {
        const parsed = parseRoomAttachments(JSON.parse(rawJson));
        if (!parsed) continue;
        for (const item of parsed) {
          if (isSha256Hex(item.sha256)) out.add(item.sha256);
        }
      } catch {
        // Ignore malformed row during GC scan.
      }
    }
    return out;
  }

  insertRoomInvite(input: InsertRoomInviteInput): RoomInviteRecord {
    this.db.prepare(`
      INSERT INTO room_invites (
        invite_id, room_id, code, room_alias, host_alias, share_link,
        created_at, expires_at, max_guests, used_count, failed_attempts,
        max_failed_attempts, history_backfill, guest_agent_policy, require_knock, revoked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, NULL)
    `).run(
      input.inviteId,
      input.roomId,
      input.code,
      input.roomAlias,
      input.hostAlias,
      input.shareLink,
      input.createdAt,
      input.expiresAt,
      input.maxGuests,
      input.maxFailedAttempts,
      input.historyBackfill,
      input.guestAgentPolicy,
      input.requireKnock ? 1 : 0,
    );
    return this.getRoomInvite(input.inviteId)!;
  }

  getRoomInvite(inviteId: InviteId): RoomInviteRecord | undefined {
    const row = this.db.prepare('SELECT * FROM room_invites WHERE invite_id = ?').get(inviteId);
    return row ? rowToRoomInvite(row) : undefined;
  }

  listRoomInvites(options?: { roomId?: RoomId; activeOnly?: boolean; nowMs?: number }): RoomInviteRecord[] {
    const rows = options?.roomId
      ? this.db.prepare('SELECT * FROM room_invites WHERE room_id = ? ORDER BY created_at DESC').all(options.roomId)
      : this.db.prepare('SELECT * FROM room_invites ORDER BY created_at DESC').all();
    const all = rows.map((row) => rowToRoomInvite(row));
    if (!options?.activeOnly) return all;
    const nowMs = options.nowMs ?? Date.now();
    return all.filter(
      (inv) =>
        inv.revokedAt === null &&
        inv.expiresAt > nowMs &&
        inv.usedCount < inv.maxGuests &&
        inv.failedAttempts < inv.maxFailedAttempts,
    );
  }

  incrementRoomInviteFailures(inviteId: InviteId): RoomInviteRecord | undefined {
    this.db.prepare('UPDATE room_invites SET failed_attempts = failed_attempts + 1 WHERE invite_id = ?').run(inviteId);
    return this.getRoomInvite(inviteId);
  }

  incrementRoomInviteUsed(inviteId: InviteId): RoomInviteRecord | undefined {
    this.db.prepare('UPDATE room_invites SET used_count = used_count + 1 WHERE invite_id = ?').run(inviteId);
    return this.getRoomInvite(inviteId);
  }

  revokeRoomInvite(inviteId: InviteId, revokedAt: number): RoomInviteRecord | undefined {
    this.db.prepare('UPDATE room_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE invite_id = ?').run(revokedAt, inviteId);
    return this.getRoomInvite(inviteId);
  }

  revokeAllInvitesForRoom(roomId: RoomId, revokedAt: number): void {
    this.db.prepare('UPDATE room_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE room_id = ?').run(revokedAt, roomId);
  }

  upsertRoomGrant(input: UpsertRoomGrantInput): RoomGrantRecord {
    this.db.prepare(`
      INSERT INTO room_grants (
        room_id, peer_id, role, public_key, display_name, agent_handle,
        endpoints_json, invite_id, host_alias, joined_at, joined_seq,
        history_backfill, revoked_at, revoked_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
      ON CONFLICT(room_id, peer_id, role) DO UPDATE SET
        public_key = excluded.public_key,
        display_name = excluded.display_name,
        agent_handle = excluded.agent_handle,
        endpoints_json = excluded.endpoints_json,
        invite_id = excluded.invite_id,
        host_alias = excluded.host_alias,
        joined_at = excluded.joined_at,
        joined_seq = excluded.joined_seq,
        history_backfill = excluded.history_backfill,
        revoked_at = NULL,
        revoked_reason = NULL
    `).run(
      input.roomId,
      input.peerId,
      input.role,
      input.publicKey,
      input.displayName,
      input.agentHandle,
      JSON.stringify([...new Set(input.endpoints)]),
      input.inviteId,
      input.hostAlias,
      input.joinedAt,
      input.joinedSeq,
      input.historyBackfill,
    );
    return this.getRoomGrant(input.roomId, input.peerId, input.role)!;
  }

  getRoomGrant(roomId: RoomId, peerId: PeerId, role: RoomGrantRole): RoomGrantRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM room_grants WHERE room_id = ? AND peer_id = ? AND role = ?')
      .get(roomId, peerId, role);
    return row ? rowToRoomGrant(row) : undefined;
  }

  getActiveRoomGrant(roomId: RoomId, peerId: PeerId, role: RoomGrantRole): RoomGrantRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM room_grants WHERE room_id = ? AND peer_id = ? AND role = ? AND revoked_at IS NULL')
      .get(roomId, peerId, role);
    return row ? rowToRoomGrant(row) : undefined;
  }

  listRoomGrants(options?: { roomId?: RoomId; role?: RoomGrantRole; activeOnly?: boolean }): RoomGrantRecord[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options?.roomId) {
      clauses.push('room_id = ?');
      params.push(options.roomId);
    }
    if (options?.role) {
      clauses.push('role = ?');
      params.push(options.role);
    }
    if (options?.activeOnly) {
      clauses.push('revoked_at IS NULL');
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM room_grants ${where} ORDER BY joined_at DESC`).all(...params);
    return rows.map((row) => rowToRoomGrant(row));
  }

  revokeRoomGrant(roomId: RoomId, peerId: PeerId, role: RoomGrantRole, revokedAt: number, reason: string): RoomGrantRecord | undefined {
    this.db.prepare(`
      UPDATE room_grants
      SET revoked_at = COALESCE(revoked_at, ?), revoked_reason = COALESCE(revoked_reason, ?)
      WHERE room_id = ? AND peer_id = ? AND role = ?
    `).run(revokedAt, reason, roomId, peerId, role);
    return this.getRoomGrant(roomId, peerId, role);
  }

  revokeAllGuestGrantsForRoom(roomId: RoomId, revokedAt: number, reason: string): RoomGrantRecord[] {
    const active = this.listRoomGrants({ roomId, role: 'guest', activeOnly: true });
    this.db.prepare(`
      UPDATE room_grants
      SET revoked_at = COALESCE(revoked_at, ?), revoked_reason = COALESCE(revoked_reason, ?)
      WHERE room_id = ? AND role = 'guest' AND revoked_at IS NULL
    `).run(revokedAt, reason, roomId);
    return active;
  }

  hasRevokedGuestGrant(roomId: RoomId, peerId: PeerId, inviteId?: InviteId): boolean {
    if (inviteId) {
      const row = this.db
        .prepare("SELECT 1 FROM room_grants WHERE room_id = ? AND peer_id = ? AND role = 'guest' AND invite_id = ? AND revoked_at IS NOT NULL")
        .get(roomId, peerId, inviteId);
      return row !== undefined;
    }
    const row = this.db
      .prepare("SELECT 1 FROM room_grants WHERE room_id = ? AND peer_id = ? AND role = 'guest' AND revoked_at IS NOT NULL")
      .get(roomId, peerId);
    return row !== undefined;
  }

  insertRoomKnock(input: InsertRoomKnockInput): StoredRoomKnock {
    this.db.prepare(`
      INSERT INTO room_knocks (
        knock_id, room_id, invite_id, guest_peer_id, guest_public_key,
        guest_display_name, guest_agent_handle, guest_endpoints_json,
        binding_material, host_proof, status, created_at, expires_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL)
    `).run(
      input.knockId,
      input.roomId,
      input.inviteId,
      input.guestPeerId,
      input.guestPublicKey,
      input.guestDisplayName,
      input.guestAgentHandle,
      JSON.stringify([...new Set(input.guestEndpoints)]),
      input.bindingMaterial,
      input.hostProof,
      input.createdAt,
      input.expiresAt,
    );
    return this.getRoomKnock(input.knockId)!;
  }

  getRoomKnock(knockId: KnockId): StoredRoomKnock | undefined {
    const row = this.db.prepare(`
      SELECT k.*, COALESCE(r.name, '') AS room_name
      FROM room_knocks k
      LEFT JOIN rooms r ON r.room_id = k.room_id
      WHERE k.knock_id = ?
    `).get(knockId);
    return row ? rowToRoomKnock(row) : undefined;
  }

  listPendingRoomKnocks(roomId?: RoomId, nowMs?: number): RoomKnockRecord[] {
    const cutoff = nowMs ?? Date.now();
    if (nowMs !== undefined) {
      this.db.prepare("UPDATE room_knocks SET status = 'expired', resolved_at = ? WHERE status = 'pending' AND expires_at <= ?")
        .run(cutoff, cutoff);
    }
    const rows = roomId
      ? this.db.prepare(`
          SELECT k.*, COALESCE(r.name, '') AS room_name
          FROM room_knocks k
          LEFT JOIN rooms r ON r.room_id = k.room_id
          WHERE k.room_id = ? AND k.status = 'pending'
          ORDER BY k.created_at DESC
        `).all(roomId)
      : this.db.prepare(`
          SELECT k.*, COALESCE(r.name, '') AS room_name
          FROM room_knocks k
          LEFT JOIN rooms r ON r.room_id = k.room_id
          WHERE k.status = 'pending'
          ORDER BY k.created_at DESC
        `).all();
    return rows.map((row) => {
      const { bindingMaterial: _bm, hostProof: _hp, ...pub } = rowToRoomKnock(row);
      return pub;
    });
  }

  updateRoomKnockStatus(knockId: KnockId, status: RoomKnockStatus, resolvedAt: number): StoredRoomKnock | undefined {
    this.db.prepare('UPDATE room_knocks SET status = ?, resolved_at = ? WHERE knock_id = ?')
      .run(status, resolvedAt, knockId);
    return this.getRoomKnock(knockId);
  }

  rejectAllPendingKnocksForRoom(roomId: RoomId, resolvedAt: number): KnockId[] {
    const rows = this.db
      .prepare("SELECT knock_id FROM room_knocks WHERE room_id = ? AND status = 'pending'")
      .all(roomId);
    const ids: KnockId[] = [];
    for (const row of rows) {
      if (isRecord(row)) ids.push(parseKnockId(row.knock_id));
    }
    if (ids.length > 0) {
      this.db.prepare("UPDATE room_knocks SET status = 'rejected', resolved_at = ? WHERE room_id = ? AND status = 'pending'")
        .run(resolvedAt, roomId);
    }
    return ids;
  }

  insertAgentWakeApproval(input: InsertAgentWakeApprovalInput): AgentWakeApprovalRecord {
    this.db.prepare(`
      INSERT INTO agent_wake_approvals (
        approval_id, room_id, message_id, message_seq, guest_peer_id,
        guest_display_name, guest_handle, target_agent_member_id, target_agent_handle,
        prompt_snippet, chain_id, hop, status, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)
    `).run(
      input.approvalId,
      input.roomId,
      input.messageId,
      input.messageSeq,
      input.guestPeerId,
      input.guestDisplayName,
      input.guestHandle,
      input.targetAgentMemberId,
      input.targetAgentHandle,
      input.promptSnippet,
      input.chainId,
      input.hop,
      input.createdAt,
    );
    return this.getAgentWakeApproval(input.approvalId)!;
  }

  getAgentWakeApproval(approvalId: ApprovalId): AgentWakeApprovalRecord | undefined {
    const row = this.db.prepare(`
      SELECT a.*, COALESCE(r.name, '') AS room_name
      FROM agent_wake_approvals a
      LEFT JOIN rooms r ON r.room_id = a.room_id
      WHERE a.approval_id = ?
    `).get(approvalId);
    return row ? rowToAgentWakeApproval(row) : undefined;
  }

  listPendingAgentWakeApprovals(roomId?: RoomId): AgentWakeApprovalRecord[] {
    const rows = roomId
      ? this.db.prepare(`
          SELECT a.*, COALESCE(r.name, '') AS room_name
          FROM agent_wake_approvals a
          LEFT JOIN rooms r ON r.room_id = a.room_id
          WHERE a.room_id = ? AND a.status = 'pending'
          ORDER BY a.created_at DESC
        `).all(roomId)
      : this.db.prepare(`
          SELECT a.*, COALESCE(r.name, '') AS room_name
          FROM agent_wake_approvals a
          LEFT JOIN rooms r ON r.room_id = a.room_id
          WHERE a.status = 'pending'
          ORDER BY a.created_at DESC
        `).all();
    return rows.map((row) => rowToAgentWakeApproval(row));
  }

  resolveAgentWakeApproval(approvalId: ApprovalId, status: 'approved' | 'denied', resolvedAt: number): AgentWakeApprovalRecord | undefined {
    this.db.prepare('UPDATE agent_wake_approvals SET status = ?, resolved_at = ? WHERE approval_id = ?')
      .run(status, resolvedAt, approvalId);
    return this.getAgentWakeApproval(approvalId);
  }

  denyPendingAgentApprovalsForGuest(roomId: RoomId, guestPeerId: PeerId, resolvedAt: number): ApprovalId[] {
    const rows = this.db
      .prepare("SELECT approval_id FROM agent_wake_approvals WHERE room_id = ? AND guest_peer_id = ? AND status = 'pending'")
      .all(roomId, guestPeerId);
    const ids: ApprovalId[] = [];
    for (const row of rows) {
      if (isRecord(row)) ids.push(parseApprovalId(row.approval_id));
    }
    if (ids.length > 0) {
      this.db.prepare("UPDATE agent_wake_approvals SET status = 'denied', resolved_at = ? WHERE room_id = ? AND guest_peer_id = ? AND status = 'pending'")
        .run(resolvedAt, roomId, guestPeerId);
    }
    return ids;
  }

  denyAllPendingAgentApprovalsForRoom(roomId: RoomId, resolvedAt: number): ApprovalId[] {
    const rows = this.db
      .prepare("SELECT approval_id FROM agent_wake_approvals WHERE room_id = ? AND status = 'pending'")
      .all(roomId);
    const ids: ApprovalId[] = [];
    for (const row of rows) {
      if (isRecord(row)) ids.push(parseApprovalId(row.approval_id));
    }
    if (ids.length > 0) {
      this.db.prepare("UPDATE agent_wake_approvals SET status = 'denied', resolved_at = ? WHERE room_id = ? AND status = 'pending'")
        .run(resolvedAt, roomId);
    }
    return ids;
  }

  getAgentLastReadSeq(roomId: RoomId, agentMemberId: MemberId): number {
    const row = this.db
      .prepare('SELECT last_read_seq FROM agent_cursors WHERE room_id = ? AND agent_member_id = ?')
      .get(roomId, agentMemberId);
    if (!isRecord(row)) return 0;
    return asNumber(row.last_read_seq, 0);
  }

  setAgentLastReadSeq(roomId: RoomId, agentMemberId: MemberId, lastReadSeq: number, updatedAt: number): void {
    this.db.prepare(`
      INSERT INTO agent_cursors (room_id, agent_member_id, last_read_seq, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(room_id, agent_member_id) DO UPDATE SET
        last_read_seq = MAX(agent_cursors.last_read_seq, excluded.last_read_seq),
        updated_at = excluded.updated_at
    `).run(roomId, agentMemberId, lastReadSeq, updatedAt);
  }

  private rowToRoomWakeEpoch(row: unknown): RoomWakeEpochRecord {
    if (!isRecord(row)) throw new Error('Invalid room_wake_epochs row');
    const roomId = parseRoomId(row.room_id);
    const epoch = Math.max(1, Math.floor(asNumber(row.epoch, 1)));
    const rawLastWakeAt = row.last_wake_at;
    return {
      roomId,
      epoch,
      sessionId: asString(row.session_id) || formatRoomWakeSessionId(roomId, epoch),
      lastCursorSeq: Math.max(0, Math.floor(asNumber(row.last_cursor_seq, 0))),
      rotatedAt: asNumber(row.rotated_at, 0),
      lastWakeAt: typeof rawLastWakeAt === 'number' && Number.isFinite(rawLastWakeAt) ? rawLastWakeAt : null,
      surfaceTokens: Math.max(0, Math.floor(asNumber(row.surface_tokens, 0))),
      summary: asNullableString(row.summary),
      rotationReason: asNullableString(row.rotation_reason),
      frozenMemoryMd: asNullableString(row.frozen_memory_md),
    };
  }

  getRoomWakeEpoch(roomId: RoomId, nowMs = Date.now()): RoomWakeEpochRecord {
    if (!this.getRoom(roomId)) {
      throw new TailAgentError('ROOM_NOT_FOUND', `Room not found: ${roomId}`, 404);
    }
    this.db.prepare(`
      INSERT OR IGNORE INTO room_wake_epochs (
        room_id, epoch, session_id, last_cursor_seq, rotated_at,
        last_wake_at, surface_tokens, summary, rotation_reason
      ) VALUES (?, 1, ?, 0, ?, NULL, 0, NULL, NULL)
    `).run(roomId, formatRoomWakeSessionId(roomId, 1), nowMs);
    const row = this.db.prepare('SELECT * FROM room_wake_epochs WHERE room_id = ?').get(roomId);
    return this.rowToRoomWakeEpoch(row);
  }

  advanceRoomWakeEpoch(
    roomId: RoomId,
    input: {
      readonly reason: string;
      readonly summary?: string | null;
      readonly cursorSeq?: number;
      readonly nowMs?: number;
    },
  ): RoomWakeEpochRecord {
    const nowMs = input.nowMs ?? Date.now();
    return this.withTransaction(() => {
      const current = this.getRoomWakeEpoch(roomId, nowMs);
      const nextEpoch = current.epoch + 1;
      const nextSessionId = formatRoomWakeSessionId(roomId, nextEpoch);
      const nextSummary = input.summary !== undefined ? input.summary : null;
      const nextCursorSeq = input.cursorSeq !== undefined
        ? Math.max(0, Math.floor(input.cursorSeq))
        : current.lastCursorSeq;
      this.db.prepare(`
        UPDATE room_wake_epochs
        SET epoch = ?,
            session_id = ?,
            last_cursor_seq = ?,
            rotated_at = ?,
            last_wake_at = NULL,
            surface_tokens = 0,
            summary = ?,
            rotation_reason = ?,
            frozen_memory_md = NULL
        WHERE room_id = ?
      `).run(nextEpoch, nextSessionId, nextCursorSeq, nowMs, nextSummary, input.reason, roomId);
      const row = this.db.prepare('SELECT * FROM room_wake_epochs WHERE room_id = ?').get(roomId);
      return this.rowToRoomWakeEpoch(row);
    });
  }

  setRoomWakeEpochFrozenMemory(roomId: RoomId, frozenMemoryMd: string | null, nowMs = Date.now()): RoomWakeEpochRecord {
    return this.withTransaction(() => {
      this.getRoomWakeEpoch(roomId, nowMs);
      this.db.prepare('UPDATE room_wake_epochs SET frozen_memory_md = ? WHERE room_id = ?')
        .run(frozenMemoryMd, roomId);
      const row = this.db.prepare('SELECT * FROM room_wake_epochs WHERE room_id = ?').get(roomId);
      return this.rowToRoomWakeEpoch(row);
    });
  }

  updateRoomWakeEpochMetrics(
    roomId: RoomId,
    input: {
      readonly lastWakeAt?: number | null;
      readonly surfaceTokens?: number;
      readonly lastCursorSeq?: number;
      readonly nowMs?: number;
    },
  ): RoomWakeEpochRecord {
    const nowMs = input.nowMs ?? Date.now();
    return this.withTransaction(() => {
      const current = this.getRoomWakeEpoch(roomId, nowMs);
      const nextLastWakeAt = input.lastWakeAt !== undefined ? input.lastWakeAt : current.lastWakeAt;
      const nextSurfaceTokens = input.surfaceTokens !== undefined && Number.isFinite(input.surfaceTokens)
        ? Math.max(0, Math.floor(input.surfaceTokens))
        : current.surfaceTokens;
      const nextCursorSeq = input.lastCursorSeq !== undefined && Number.isFinite(input.lastCursorSeq)
        ? Math.max(current.lastCursorSeq, Math.floor(input.lastCursorSeq))
        : current.lastCursorSeq;
      this.db.prepare(`
        UPDATE room_wake_epochs
        SET last_wake_at = ?,
            surface_tokens = ?,
            last_cursor_seq = ?
        WHERE room_id = ?
      `).run(nextLastWakeAt, nextSurfaceTokens, nextCursorSeq, roomId);
      const row = this.db.prepare('SELECT * FROM room_wake_epochs WHERE room_id = ?').get(roomId);
      return this.rowToRoomWakeEpoch(row);
    });
  }

  listRoomWakeEpochs(): Record<string, RoomWakeEpochRecord> {
    const rows = this.db.prepare('SELECT * FROM room_wake_epochs').all();
    const out: Record<string, RoomWakeEpochRecord> = {};
    for (const row of rows) {
      const record = this.rowToRoomWakeEpoch(row);
      out[record.roomId] = record;
    }
    return out;
  }

  private rowToLocalTaskPoolEntry(row: unknown): LocalTaskPoolEntry | undefined {
    if (!isRecord(row)) return undefined;
    const taskId = asString(row.task_id).trim();
    const title = asString(row.title).trim();
    const workDir = asString(row.work_dir).trim();
    const ownerPeerRaw = asString(row.owner_peer_id);
    if (!taskId || !title || !workDir || !isPeerId(ownerPeerRaw)) return undefined;
    const rawMode = asString(row.mode, 'read');
    const mode = isLocalTaskRunMode(rawMode) ? rawMode : 'read';

    let workSession: LocalTaskWorkSession = {
      runner: 'agy-dir',
      externalSessionId: `wsess_${taskId}`,
      baseCommitSha: null,
      turnCount: 0,
      leaseState: 'idle',
      lastActiveAt: asNumber(row.updated_at, 0),
    };
    try {
      const parsedWs: unknown = JSON.parse(asString(row.work_session_json, '{}'));
      if (isRecord(parsedWs)) {
        workSession = {
          runner: isLocalTaskRunnerKind(parsedWs.runner) ? parsedWs.runner : 'agy-dir',
          externalSessionId: typeof parsedWs.externalSessionId === 'string' && parsedWs.externalSessionId
            ? parsedWs.externalSessionId
            : workSession.externalSessionId,
          baseCommitSha: typeof parsedWs.baseCommitSha === 'string' && parsedWs.baseCommitSha
            ? parsedWs.baseCommitSha
            : null,
          turnCount: typeof parsedWs.turnCount === 'number' && Number.isFinite(parsedWs.turnCount)
            ? Math.max(0, Math.floor(parsedWs.turnCount))
            : 0,
          leaseState: isLocalTaskLeaseState(parsedWs.leaseState) ? parsedWs.leaseState : 'idle',
          lastActiveAt: typeof parsedWs.lastActiveAt === 'number' && Number.isFinite(parsedWs.lastActiveAt)
            ? Math.round(parsedWs.lastActiveAt)
            : asNumber(row.updated_at, 0),
        };
      }
    } catch {
      // keep default workSession
    }

    const boardRoomIds = parseStringArray(asString(row.board_room_ids_json, '[]'))
      .filter((id): id is RoomId => isRoomId(id));
    let planSteps: import('./types.ts').TaskPlanStep[] = [];
    try {
      const parsedSteps: unknown = JSON.parse(asString(row.plan_steps_json, '[]'));
      if (Array.isArray(parsedSteps)) {
        planSteps = sanitizeTaskPlanSteps(parsedSteps);
      }
    } catch {
      planSteps = [];
    }

    return {
      taskId,
      title,
      workDir,
      branch: asNullableString(row.branch),
      mode,
      ownerPeerId: ownerPeerRaw,
      workSession,
      boardRoomIds,
      planSteps,
      lastSummary: asString(row.last_summary, ''),
      createdAt: asNumber(row.created_at),
      updatedAt: asNumber(row.updated_at),
    };
  }

  upsertLocalTaskPoolEntry(entry: LocalTaskPoolEntry): LocalTaskPoolEntry {
    this.db.prepare(`
      INSERT INTO local_task_pool (
        task_id, title, work_dir, branch, mode, owner_peer_id,
        work_session_json, board_room_ids_json, plan_steps_json,
        last_summary, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET
        title = excluded.title,
        work_dir = excluded.work_dir,
        branch = excluded.branch,
        mode = excluded.mode,
        work_session_json = excluded.work_session_json,
        board_room_ids_json = excluded.board_room_ids_json,
        plan_steps_json = excluded.plan_steps_json,
        last_summary = excluded.last_summary,
        updated_at = excluded.updated_at
    `).run(
      entry.taskId,
      entry.title,
      entry.workDir,
      entry.branch,
      entry.mode,
      entry.ownerPeerId,
      JSON.stringify(entry.workSession),
      JSON.stringify([...new Set(entry.boardRoomIds)]),
      JSON.stringify(entry.planSteps),
      entry.lastSummary,
      entry.createdAt,
      entry.updatedAt,
    );
    return this.getLocalTaskPoolEntry(entry.taskId)!;
  }

  getLocalTaskPoolEntry(taskId: string): LocalTaskPoolEntry | undefined {
    const row = this.db.prepare('SELECT * FROM local_task_pool WHERE task_id = ?').get(taskId);
    return this.rowToLocalTaskPoolEntry(row);
  }

  listLocalTaskPoolEntries(options?: { readonly includeClosed?: boolean }): LocalTaskPoolEntry[] {
    const rows = this.db.prepare('SELECT * FROM local_task_pool ORDER BY updated_at DESC').all();
    const out: LocalTaskPoolEntry[] = [];
    for (const row of rows) {
      const entry = this.rowToLocalTaskPoolEntry(row);
      if (!entry) continue;
      if (options?.includeClosed === false && entry.workSession.leaseState === 'closed') continue;
      out.push(entry);
    }
    return out;
  }

  deleteLocalTaskPoolEntry(taskId: string): boolean {
    const res = this.db.prepare('DELETE FROM local_task_pool WHERE task_id = ?').run(taskId);
    return Number(res.changes ?? 0) > 0;
  }

  private rowToUiCardSubmission(row: unknown): UiCardSubmissionRecord | undefined {
    if (!isRecord(row)) return undefined;
    const roomId = row.room_id;
    const messageId = row.message_id;
    const submittedByPeerId = row.submitted_by_peer_id;
    if (!isRoomId(roomId) || !isMessageId(messageId) || !isPeerId(submittedByPeerId)) {
      return undefined;
    }
    return {
      roomId,
      cardKey: asString(row.card_key),
      messageId,
      cardIndex: Math.max(0, Math.floor(asNumber(row.card_index, 0))),
      submittedByPeerId,
      submittedByName: asString(row.submitted_by_name, 'user'),
      submittedAt: asNumber(row.submitted_at, 0),
      summary: asString(row.summary, ''),
      payloadJson: asString(row.payload_json, '{}'),
    };
  }

  upsertUiCardSubmission(record: UiCardSubmissionRecord): UiCardSubmissionRecord {
    this.db.prepare(`
      INSERT INTO ui_card_submissions (
        room_id, card_key, message_id, card_index,
        submitted_by_peer_id, submitted_by_name, submitted_at,
        summary, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(room_id, card_key) DO UPDATE SET
        submitted_by_peer_id = CASE WHEN excluded.submitted_at >= ui_card_submissions.submitted_at THEN excluded.submitted_by_peer_id ELSE ui_card_submissions.submitted_by_peer_id END,
        submitted_by_name = CASE WHEN excluded.submitted_at >= ui_card_submissions.submitted_at THEN excluded.submitted_by_name ELSE ui_card_submissions.submitted_by_name END,
        submitted_at = MAX(ui_card_submissions.submitted_at, excluded.submitted_at),
        summary = CASE WHEN excluded.submitted_at >= ui_card_submissions.submitted_at THEN excluded.summary ELSE ui_card_submissions.summary END,
        payload_json = CASE WHEN excluded.submitted_at >= ui_card_submissions.submitted_at THEN excluded.payload_json ELSE ui_card_submissions.payload_json END
    `).run(
      record.roomId,
      record.cardKey,
      record.messageId,
      Math.max(0, Math.floor(record.cardIndex)),
      record.submittedByPeerId,
      record.submittedByName,
      Math.round(record.submittedAt),
      record.summary,
      record.payloadJson,
    );
    const row = this.db
      .prepare('SELECT * FROM ui_card_submissions WHERE room_id = ? AND card_key = ?')
      .get(record.roomId, record.cardKey);
    return this.rowToUiCardSubmission(row) ?? record;
  }

  listUiCardSubmissions(roomId: RoomId): UiCardSubmissionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM ui_card_submissions WHERE room_id = ? ORDER BY submitted_at DESC')
      .all(roomId);
    const out: UiCardSubmissionRecord[] = [];
    for (const row of rows) {
      const rec = this.rowToUiCardSubmission(row);
      if (rec) out.push(rec);
    }
    return out;
  }

  listAllUiCardSubmissionsByRoom(): Record<string, readonly UiCardSubmissionRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM ui_card_submissions ORDER BY submitted_at DESC')
      .all();
    const map: Record<string, UiCardSubmissionRecord[]> = {};
    for (const row of rows) {
      const rec = this.rowToUiCardSubmission(row);
      if (!rec) continue;
      const bucket = map[rec.roomId] ?? [];
      bucket.push(rec);
      map[rec.roomId] = bucket;
    }
    return map;
  }

  private rowToStudioWatch(row: unknown): StudioWatchRecord | undefined {
    if (!isRecord(row)) return undefined;
    if (!isStudioWatchKind(row.kind)) return undefined;
    const rawStatus = asString(row.status, 'active');
    const status: StudioWatchStatus =
      rawStatus === 'paused' || rawStatus === 'triggered' || rawStatus === 'completed' || rawStatus === 'error'
        ? rawStatus
        : 'active';
    const rawRoom = row.room_id;
    const roomId = isRoomId(rawRoom) ? rawRoom : null;
    const presetRaw = asNullableString(row.preset);
    const preset = presetRaw === 'workspace_hygiene' ? 'workspace_hygiene' : null;
    return {
      watchId: asString(row.watch_id),
      kind: row.kind,
      name: asString(row.name),
      status,
      roomId,
      taskId: asNullableString(row.task_id),
      workDir: asNullableString(row.work_dir),
      prRef: asNullableString(row.pr_ref),
      intervalMs: Math.max(100, Math.floor(asNumber(row.interval_ms, 60_000))),
      preset,
      autoFixPrompt: asNullableString(row.auto_fix_prompt),
      maxAttempts: Math.max(1, Math.floor(asNumber(row.max_attempts, 2))),
      attempts: Math.max(0, Math.floor(asNumber(row.attempts, 0))),
      lastCheckedAt: typeof row.last_checked_at === 'number' && Number.isFinite(row.last_checked_at) ? row.last_checked_at : null,
      lastTriggeredAt: typeof row.last_triggered_at === 'number' && Number.isFinite(row.last_triggered_at) ? row.last_triggered_at : null,
      lastStatusText: asNullableString(row.last_status_text),
      createdAt: asNumber(row.created_at, 0),
      updatedAt: asNumber(row.updated_at, 0),
    };
  }

  upsertStudioWatch(watch: StudioWatchRecord): StudioWatchRecord {
    this.db.prepare(`
      INSERT INTO studio_watches (
        watch_id, kind, name, status, room_id, task_id, work_dir, pr_ref,
        interval_ms, preset, auto_fix_prompt, max_attempts, attempts,
        last_checked_at, last_triggered_at, last_status_text, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(watch_id) DO UPDATE SET
        name = excluded.name,
        status = excluded.status,
        room_id = excluded.room_id,
        task_id = excluded.task_id,
        work_dir = excluded.work_dir,
        pr_ref = excluded.pr_ref,
        interval_ms = excluded.interval_ms,
        preset = excluded.preset,
        auto_fix_prompt = excluded.auto_fix_prompt,
        max_attempts = excluded.max_attempts,
        attempts = excluded.attempts,
        last_checked_at = excluded.last_checked_at,
        last_triggered_at = excluded.last_triggered_at,
        last_status_text = excluded.last_status_text,
        updated_at = excluded.updated_at
    `).run(
      watch.watchId,
      watch.kind,
      watch.name,
      watch.status,
      watch.roomId,
      watch.taskId,
      watch.workDir,
      watch.prRef,
      Math.max(100, Math.floor(watch.intervalMs)),
      watch.preset,
      watch.autoFixPrompt,
      Math.max(1, Math.floor(watch.maxAttempts)),
      Math.max(0, Math.floor(watch.attempts)),
      watch.lastCheckedAt,
      watch.lastTriggeredAt,
      watch.lastStatusText,
      watch.createdAt,
      watch.updatedAt,
    );
    return this.getStudioWatch(watch.watchId) ?? watch;
  }

  getStudioWatch(watchId: string): StudioWatchRecord | undefined {
    const row = this.db.prepare('SELECT * FROM studio_watches WHERE watch_id = ?').get(watchId);
    return this.rowToStudioWatch(row);
  }

  listStudioWatches(): StudioWatchRecord[] {
    const rows = this.db.prepare('SELECT * FROM studio_watches ORDER BY created_at DESC').all();
    const out: StudioWatchRecord[] = [];
    for (const row of rows) {
      const w = this.rowToStudioWatch(row);
      if (w) out.push(w);
    }
    return out;
  }

  deleteStudioWatch(watchId: string): boolean {
    const res = this.db.prepare('DELETE FROM studio_watches WHERE watch_id = ?').run(watchId);
    return Number(res.changes ?? 0) > 0;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
