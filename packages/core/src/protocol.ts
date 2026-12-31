import { buildTaskUsageMetrics, type TaskProjectionTelemetry } from './task-telemetry.ts';
import { sanitizeTaskPlanSteps } from './plan-progress.ts';
import {
  containsAbsoluteFsPath,
  isAgentToolApprovalDecision,
  isAgentTraceStatus,
  isAgentTraceStepKind,
  isAgentTraceStepStatus,
  isApprovalId,
  isAttachmentId,
  isBoardState,
  isChainId,
  isChallengeId,
  isGuestAgentPolicy,
  isHandSessionId,
  isInviteId,
  isKnockId,
  isLocalTaskLeaseState,
  isLocalTaskRunMode,
  isMemberId,
  isMessageId,
  isNodePermissionPreset,
  isPeerId,
  isRecord,
  isRoomAttachmentKind,
  isRoomId,
  isRoomKind,
  isSha256Hex,
  isTaskId,
  isTaskMode,
  isTaskReviewVerdict,
  isTaskStatus,
  isValidAgentHandle,
  sanitizeAgentExecutionTrace,
  type AgentExecutionTrace,
  type AgentToolApprovalDecision,
  type AgentToolApprovalPayload,
  type AgentTraceStep,
  type ApprovalId,
  type BoardCallStackFrame,
  type BoardState,
  type ChainId,
  type ChallengeId,
  type FleetTelemetryHandSessionSummary,
  type FleetTelemetryProjectSummary,
  type FleetTelemetrySnapshot,
  type FleetTelemetryTaskSummary,
  type FleetTelemetryWorkspaceSummary,
  type GuestAgentPolicy,
  type HandSessionId,
  type HandSessionRole,
  type HandSessionStatus,
  type InviteId,
  type KnockId,
  type MemberId,
  type MessageId,
  type PeerId,
  type PublicNodeInfo,
  type Room,
  type RoomAttachment,
  type RoomId,
  type RoomKind,
  type RoomMember,
  type RoomMessage,
  type StealthHelloInfo,
  type StealthHelloInvitePreview,
  type TaskId,
  type TaskMode,
  type TaskPlanStep,
  type TaskPoolProjection,
  type TaskReviewVerdict,
  type TaskStatus,
  type UiCardSubmissionRecord,
  type WorkspaceKind,
  type WorkspaceStatus,
} from './types.ts';

function readString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === 'string' ? val : undefined;
}

function readNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function readStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const val = obj[key];
  if (!Array.isArray(val)) return undefined;
  const out: string[] = [];
  for (const item of val) {
    if (typeof item !== 'string') return undefined;
    out.push(item);
  }
  return out;
}

export function parsePublicNodeInfo(raw: unknown): PublicNodeInfo | undefined {
  if (!isRecord(raw)) return undefined;
  const peerId = raw.peerId;
  const publicKey = readString(raw, 'publicKey');
  const displayName = readString(raw, 'displayName');
  const agentHandle = readString(raw, 'agentHandle');
  const peerPort = readNumber(raw, 'peerPort');
  const endpoints = readStringArray(raw, 'endpoints');
  if (
    !isPeerId(peerId) ||
    !publicKey ||
    !displayName ||
    !agentHandle ||
    !isValidAgentHandle(agentHandle) ||
    peerPort === undefined ||
    !Number.isInteger(peerPort) ||
    peerPort < 1 ||
    peerPort > 65535 ||
    !endpoints ||
    raw.protocolVersion !== 1
  ) {
    return undefined;
  }
  const pluginVersion = raw.pluginVersion;
  if (pluginVersion !== undefined && typeof pluginVersion !== 'string') {
    return undefined;
  }
  const autoMatchSameAccount = raw.autoMatchSameAccount;
  if (autoMatchSameAccount !== undefined && typeof autoMatchSameAccount !== 'boolean') {
    return undefined;
  }
  let tailscale: PublicNodeInfo['tailscale'];
  if (raw.tailscale !== undefined) {
    if (!isRecord(raw.tailscale)) return undefined;
    const nodeId = readString(raw.tailscale, 'nodeId');
    const dnsName = readString(raw.tailscale, 'dnsName');
    const hostName = readString(raw.tailscale, 'hostName');
    const userLogin = readString(raw.tailscale, 'userLogin');
    if (!nodeId || dnsName === undefined || hostName === undefined || userLogin === undefined || raw.tailscale.sameTailnet !== true) {
      return undefined;
    }
    tailscale = { nodeId, dnsName, hostName, userLogin, sameTailnet: true };
  }
  return {
    peerId,
    publicKey,
    displayName,
    agentHandle,
    peerPort,
    endpoints,
    protocolVersion: 1,
    ...(pluginVersion !== undefined ? { pluginVersion } : {}),
    ...(autoMatchSameAccount !== undefined ? { autoMatchSameAccount } : {}),
    ...(tailscale ? { tailscale } : {}),
  };
}

export function parseStealthHelloInfo(raw: unknown): StealthHelloInfo | undefined {
  if (!isRecord(raw) || raw.protocolVersion !== 1 || typeof raw.lanInviteOpen !== 'boolean') {
    return undefined;
  }
  const pluginVersion = raw.pluginVersion;
  if (pluginVersion !== undefined && typeof pluginVersion !== 'string') {
    return undefined;
  }
  let invites: StealthHelloInvitePreview[] | undefined;
  if (raw.invites !== undefined) {
    if (!Array.isArray(raw.invites)) return undefined;
    invites = [];
    for (const item of raw.invites) {
      if (!isRecord(item)) return undefined;
      const inviteId = item.inviteId;
      const roomAlias = readString(item, 'roomAlias');
      const hostAlias = readString(item, 'hostAlias');
      const expiresAt = readNumber(item, 'expiresAt');
      const fingerprint = readString(item, 'fingerprint');
      if (!isInviteId(inviteId) || roomAlias === undefined || hostAlias === undefined || expiresAt === undefined || !fingerprint) {
        return undefined;
      }
      invites.push({ inviteId, roomAlias, hostAlias, expiresAt, fingerprint });
    }
  }
  return {
    protocolVersion: 1,
    ...(pluginVersion !== undefined ? { pluginVersion } : {}),
    lanInviteOpen: raw.lanInviteOpen,
    ...(invites !== undefined ? { invites } : {}),
  };
}

export function parseUiCardSubmissionRecord(raw: unknown): UiCardSubmissionRecord | undefined {
  if (!isRecord(raw)) return undefined;
  const roomId = raw.roomId;
  const cardKey = readString(raw, 'cardKey');
  const messageId = raw.messageId;
  const cardIndex = readNumber(raw, 'cardIndex');
  const submittedByPeerId = raw.submittedByPeerId;
  const submittedByName = readString(raw, 'submittedByName');
  const submittedAt = readNumber(raw, 'submittedAt');
  const summary = readString(raw, 'summary');
  const payloadJson = readString(raw, 'payloadJson') ?? '{}';
  if (
    !isRoomId(roomId) ||
    !cardKey ||
    !isMessageId(messageId) ||
    cardIndex === undefined ||
    cardIndex < 0 ||
    !isPeerId(submittedByPeerId) ||
    !submittedByName ||
    submittedAt === undefined ||
    summary === undefined
  ) {
    return undefined;
  }
  return {
    roomId,
    cardKey: cardKey.slice(0, 128),
    messageId,
    cardIndex: Math.floor(cardIndex),
    submittedByPeerId,
    submittedByName: submittedByName.slice(0, 80),
    submittedAt: Math.round(submittedAt),
    summary: summary.slice(0, 400),
    payloadJson: payloadJson.slice(0, 8192),
  };
}

export function parseRoomMember(raw: unknown): RoomMember | undefined {
  if (!isRecord(raw)) return undefined;
  const memberId = raw.memberId;
  const peerId = raw.peerId;
  const kind = raw.kind;
  const handle = readString(raw, 'handle');
  const displayName = readString(raw, 'displayName');
  const joinedAt = readNumber(raw, 'joinedAt');
  if (
    !isMemberId(memberId) ||
    !isPeerId(peerId) ||
    (kind !== 'human' && kind !== 'agent') ||
    !handle ||
    !displayName ||
    joinedAt === undefined
  ) {
    return undefined;
  }
  const rawAccountKey = raw.accountKey;
  if (rawAccountKey !== undefined && (typeof rawAccountKey !== 'string' || !rawAccountKey.trim())) {
    return undefined;
  }
  let devicePeerIds: PeerId[] | undefined;
  if (raw.devicePeerIds !== undefined) {
    if (!Array.isArray(raw.devicePeerIds)) return undefined;
    devicePeerIds = [];
    for (const item of raw.devicePeerIds) {
      if (!isPeerId(item)) return undefined;
      devicePeerIds.push(item);
    }
  }
  const isGuest = raw.isGuest;
  if (isGuest !== undefined && typeof isGuest !== 'boolean') {
    return undefined;
  }
  const guestInviteId = raw.guestInviteId;
  if (guestInviteId !== undefined && !isInviteId(guestInviteId)) {
    return undefined;
  }
  return {
    memberId,
    peerId,
    kind,
    handle,
    displayName,
    joinedAt,
    ...(rawAccountKey !== undefined ? { accountKey: rawAccountKey } : {}),
    ...(devicePeerIds !== undefined ? { devicePeerIds } : {}),
    ...(isGuest !== undefined ? { isGuest } : {}),
    ...(guestInviteId !== undefined ? { guestInviteId } : {}),
  };
}

export function parseRoom(raw: unknown): Room | undefined {
  if (!isRecord(raw)) return undefined;
  const roomId = raw.roomId;
  const name = readString(raw, 'name');
  const ownerPeerId = raw.ownerPeerId;
  const maxHops = readNumber(raw, 'maxHops');
  const nextSeq = readNumber(raw, 'nextSeq');
  const createdAt = readNumber(raw, 'createdAt');
  const updatedAt = readNumber(raw, 'updatedAt');
  const rawBroken = raw.circuitBrokenChainId;
  if (
    !isRoomId(roomId) ||
    !name ||
    !isPeerId(ownerPeerId) ||
    maxHops === undefined ||
    !Number.isInteger(maxHops) ||
    maxHops < 1 ||
    nextSeq === undefined ||
    !Number.isInteger(nextSeq) ||
    nextSeq < 1 ||
    createdAt === undefined ||
    updatedAt === undefined ||
    !Array.isArray(raw.members)
  ) {
    return undefined;
  }
  let circuitBrokenChainId: ChainId | null;
  if (rawBroken === null || rawBroken === undefined) {
    circuitBrokenChainId = null;
  } else if (isChainId(rawBroken)) {
    circuitBrokenChainId = rawBroken;
  } else {
    return undefined;
  }
  let guestAgentPolicy: GuestAgentPolicy = 'approve_on_mention';
  if (raw.guestAgentPolicy !== undefined) {
    if (!isGuestAgentPolicy(raw.guestAgentPolicy)) return undefined;
    guestAgentPolicy = raw.guestAgentPolicy;
  }
  let closedAt: number | null = null;
  if (raw.closedAt !== undefined && raw.closedAt !== null) {
    const num = readNumber(raw, 'closedAt');
    if (num === undefined) return undefined;
    closedAt = num;
  }
  const members: RoomMember[] = [];
  for (const m of raw.members) {
    const parsed = parseRoomMember(m);
    if (!parsed) return undefined;
    members.push(parsed);
  }
  let roomKind: RoomKind | undefined;
  if (raw.roomKind !== undefined) {
    if (!isRoomKind(raw.roomKind)) return undefined;
    roomKind = raw.roomKind;
  }
  let initiatorPeerId: PeerId | null | undefined;
  if (raw.initiatorPeerId !== undefined) {
    if (raw.initiatorPeerId === null) {
      initiatorPeerId = null;
    } else if (isPeerId(raw.initiatorPeerId)) {
      initiatorPeerId = raw.initiatorPeerId;
    } else {
      return undefined;
    }
  }
  let boardState: BoardState | undefined;
  if (raw.boardState !== undefined) {
    if (!isBoardState(raw.boardState)) return undefined;
    boardState = raw.boardState;
  }
  let expiresAt: number | null | undefined;
  if (raw.expiresAt !== undefined) {
    if (raw.expiresAt === null) {
      expiresAt = null;
    } else {
      const n = readNumber(raw, 'expiresAt');
      if (n === undefined) return undefined;
      expiresAt = n;
    }
  }
  const parentTaskRef = raw.parentTaskRef === null
    ? null
    : raw.parentTaskRef !== undefined
      ? readString(raw, 'parentTaskRef')
      : undefined;
  if (raw.parentTaskRef !== undefined && parentTaskRef === undefined) return undefined;
  const traceId = raw.traceId === null
    ? null
    : raw.traceId !== undefined
      ? readString(raw, 'traceId')
      : undefined;
  if (raw.traceId !== undefined && traceId === undefined) return undefined;
  let callDepth: number | undefined;
  if (raw.callDepth !== undefined) {
    const d = readNumber(raw, 'callDepth');
    if (d === undefined || !Number.isInteger(d) || d < 0) return undefined;
    callDepth = d;
  }
  let callStack: BoardCallStackFrame[] | undefined;
  if (raw.callStack !== undefined) {
    if (!Array.isArray(raw.callStack)) return undefined;
    callStack = [];
    for (const item of raw.callStack) {
      if (!isRecord(item) || !isPeerId(item.peerId)) return undefined;
      const tr = item.taskRef !== undefined ? readString(item, 'taskRef') : undefined;
      if (item.taskRef !== undefined && tr === undefined) return undefined;
      const br = item.boardRoomId !== undefined ? (isRoomId(item.boardRoomId) ? item.boardRoomId : undefined) : undefined;
      if (item.boardRoomId !== undefined && br === undefined) return undefined;
      callStack.push({
        peerId: item.peerId,
        ...(tr !== undefined ? { taskRef: tr } : {}),
        ...(br !== undefined ? { boardRoomId: br } : {}),
      });
    }
  }
  const closeSummary = raw.closeSummary === null
    ? null
    : raw.closeSummary !== undefined
      ? readString(raw, 'closeSummary')
      : undefined;
  if (raw.closeSummary !== undefined && closeSummary === undefined) return undefined;

  return {
    roomId,
    name,
    ownerPeerId,
    maxHops,
    nextSeq,
    circuitBrokenChainId,
    guestAgentPolicy,
    closedAt,
    createdAt,
    updatedAt,
    members,
    ...(roomKind !== undefined ? { roomKind } : {}),
    ...(initiatorPeerId !== undefined ? { initiatorPeerId } : {}),
    ...(boardState !== undefined ? { boardState } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(parentTaskRef !== undefined ? { parentTaskRef } : {}),
    ...(traceId !== undefined ? { traceId } : {}),
    ...(callDepth !== undefined ? { callDepth } : {}),
    ...(callStack !== undefined ? { callStack } : {}),
    ...(closeSummary !== undefined ? { closeSummary } : {}),
  };
}

export function parseAgentExecutionTrace(raw: unknown): AgentExecutionTrace | undefined {
  if (!isRecord(raw)) return undefined;
  const status = raw.status;
  const startedAt = readNumber(raw, 'startedAt');
  const agentMemberId = raw.agentMemberId;
  const agentHandle = readString(raw, 'agentHandle');
  if (
    !isAgentTraceStatus(status) ||
    startedAt === undefined ||
    !isMemberId(agentMemberId) ||
    !agentHandle ||
    !Array.isArray(raw.steps)
  ) {
    return undefined;
  }
  const finishedAt = raw.finishedAt !== undefined ? readNumber(raw, 'finishedAt') : undefined;
  if (raw.finishedAt !== undefined && finishedAt === undefined) return undefined;
  const agentDisplayName = raw.agentDisplayName !== undefined ? readString(raw, 'agentDisplayName') : undefined;
  if (raw.agentDisplayName !== undefined && agentDisplayName === undefined) return undefined;

  const steps: AgentTraceStep[] = [];
  for (const item of raw.steps) {
    if (!isRecord(item)) return undefined;
    const id = readString(item, 'id');
    const kind = item.kind;
    const title = readString(item, 'title');
    const stepStatus = item.status;
    const stepStartedAt = readNumber(item, 'startedAt');
    if (
      !id ||
      !isAgentTraceStepKind(kind) ||
      !title ||
      !isAgentTraceStepStatus(stepStatus) ||
      stepStartedAt === undefined
    ) {
      return undefined;
    }
    const detail = item.detail !== undefined ? readString(item, 'detail') : undefined;
    if (item.detail !== undefined && detail === undefined) return undefined;
    const stepFinishedAt = item.finishedAt !== undefined ? readNumber(item, 'finishedAt') : undefined;
    if (item.finishedAt !== undefined && stepFinishedAt === undefined) return undefined;
    const durationMs = item.durationMs !== undefined ? readNumber(item, 'durationMs') : undefined;
    if (item.durationMs !== undefined && durationMs === undefined) return undefined;

    let approval: AgentToolApprovalPayload | undefined;
    if (item.approval !== undefined) {
      if (!isRecord(item.approval)) return undefined;
      const approvalId = item.approval.approvalId;
      const toolName = readString(item.approval, 'toolName');
      if (!isApprovalId(approvalId) || !toolName) return undefined;
      const command = item.approval.command !== undefined ? readString(item.approval, 'command') : undefined;
      if (item.approval.command !== undefined && command === undefined) return undefined;
      const reason = item.approval.reason !== undefined ? readString(item.approval, 'reason') : undefined;
      if (item.approval.reason !== undefined && reason === undefined) return undefined;
      const sandbox = item.approval.sandbox !== undefined ? readString(item.approval, 'sandbox') : undefined;
      if (item.approval.sandbox !== undefined && sandbox === undefined) return undefined;
      const canApprove = item.approval.canApprove;
      if (canApprove !== undefined && typeof canApprove !== 'boolean') return undefined;
      approval = {
        approvalId,
        toolName,
        ...(command !== undefined ? { command } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(sandbox !== undefined ? { sandbox } : {}),
        ...(canApprove !== undefined ? { canApprove } : {}),
      };
    }

    steps.push({
      id,
      kind,
      title,
      ...(detail !== undefined ? { detail } : {}),
      status: stepStatus,
      startedAt: stepStartedAt,
      ...(stepFinishedAt !== undefined ? { finishedAt: stepFinishedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(approval !== undefined ? { approval } : {}),
    });
  }

  return sanitizeAgentExecutionTrace({
    status,
    startedAt,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    agentMemberId,
    agentHandle,
    ...(agentDisplayName !== undefined ? { agentDisplayName } : {}),
    steps,
  });
}

export const MAX_ATTACHMENTS_PER_MESSAGE = 20;

export function parseRoomAttachment(raw: unknown): RoomAttachment | undefined {
  if (!isRecord(raw)) return undefined;
  const attachmentId = readString(raw, 'attachmentId');
  const sha256 = raw.sha256;
  const name = readString(raw, 'name');
  const mimeType = readString(raw, 'mimeType');
  const sizeBytes = readNumber(raw, 'sizeBytes');
  const originPeerId = raw.originPeerId;
  if (
    !attachmentId ||
    !isAttachmentId(attachmentId) ||
    !isSha256Hex(sha256) ||
    !name ||
    name.length > 255 ||
    !mimeType ||
    mimeType.length > 128 ||
    sizeBytes === undefined ||
    !Number.isInteger(sizeBytes) ||
    sizeBytes < 0 ||
    !isPeerId(originPeerId)
  ) {
    return undefined;
  }
  const width = raw.width;
  const height = raw.height;
  const kind = raw.kind;
  const durationSec = raw.durationSec;
  if (width !== undefined && (typeof width !== 'number' || !Number.isInteger(width) || width <= 0)) {
    return undefined;
  }
  if (height !== undefined && (typeof height !== 'number' || !Number.isInteger(height) || height <= 0)) {
    return undefined;
  }
  if (kind !== undefined && !isRoomAttachmentKind(kind)) {
    return undefined;
  }
  if (
    durationSec !== undefined &&
    (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec < 0 || durationSec > 604_800)
  ) {
    return undefined;
  }
  return {
    attachmentId,
    sha256,
    name,
    mimeType,
    ...(kind !== undefined ? { kind } : {}),
    sizeBytes,
    originPeerId,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
  };
}

export function parseRoomAttachments(raw: unknown): RoomAttachment[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS_PER_MESSAGE) return undefined;
  const out: RoomAttachment[] = [];
  for (const item of raw) {
    const parsed = parseRoomAttachment(item);
    if (!parsed) return undefined;
    out.push(parsed);
  }
  return out;
}

export function parseRoomMessage(raw: unknown): RoomMessage | undefined {
  if (!isRecord(raw)) return undefined;
  const roomId = raw.roomId;
  const seq = readNumber(raw, 'seq');
  const messageId = raw.messageId;
  const senderMemberId = raw.senderMemberId;
  const senderPeerId = raw.senderPeerId;
  const senderKind = raw.senderKind;
  const senderHandle = readString(raw, 'senderHandle');
  const content = readString(raw, 'content');
  const hop = readNumber(raw, 'hop');
  const maxHops = readNumber(raw, 'maxHops');
  const chainId = raw.chainId;
  const createdAt = readNumber(raw, 'createdAt');
  if (
    !isRoomId(roomId) ||
    seq === undefined ||
    !Number.isInteger(seq) ||
    seq < 1 ||
    !isMessageId(messageId) ||
    !isMemberId(senderMemberId) ||
    !isPeerId(senderPeerId) ||
    (senderKind !== 'human' && senderKind !== 'agent' && senderKind !== 'system') ||
    !senderHandle ||
    content === undefined ||
    !Array.isArray(raw.mentions) ||
    hop === undefined ||
    !Number.isInteger(hop) ||
    hop < 0 ||
    maxHops === undefined ||
    !Number.isInteger(maxHops) ||
    maxHops < 1 ||
    !isChainId(chainId) ||
    createdAt === undefined
  ) {
    return undefined;
  }
  const rawDevicePeerId = raw.senderDevicePeerId;
  if (rawDevicePeerId !== undefined && !isPeerId(rawDevicePeerId)) return undefined;
  const rawDeviceName = raw.senderDeviceName;
  if (rawDeviceName !== undefined && typeof rawDeviceName !== 'string') return undefined;
  let trace: AgentExecutionTrace | undefined;
  if (raw.trace !== undefined) {
    trace = parseAgentExecutionTrace(raw.trace);
    if (!trace) return undefined;
  }
  let attachments: RoomAttachment[] | undefined;
  if (raw.attachments !== undefined) {
    attachments = parseRoomAttachments(raw.attachments);
    if (!attachments) return undefined;
  }
  const mentions: MemberId[] = [];
  for (const m of raw.mentions) {
    if (!isMemberId(m)) return undefined;
    mentions.push(m);
  }
  return {
    roomId,
    seq,
    messageId,
    senderMemberId,
    senderPeerId,
    senderKind,
    senderHandle,
    content,
    mentions,
    hop,
    maxHops,
    chainId,
    createdAt,
    ...(rawDevicePeerId !== undefined ? { senderDevicePeerId: rawDevicePeerId } : {}),
    ...(rawDeviceName !== undefined ? { senderDeviceName: rawDeviceName } : {}),
    ...(trace !== undefined ? { trace } : {}),
    ...(attachments !== undefined && attachments.length > 0 ? { attachments } : {}),
  };
}

export type LanChallengeRequest = {
  readonly initiatorPeerId: PeerId;
  readonly initiatorPublicKey: string;
  readonly initiatorDisplayName: string;
  readonly initiatorAgentHandle: string;
  readonly initiatorEndpoints: readonly string[];
  readonly initiatorNonce: string;
};

export function parseLanChallengeRequest(raw: unknown): LanChallengeRequest | undefined {
  if (!isRecord(raw)) return undefined;
  const initiatorPeerId = raw.initiatorPeerId;
  const initiatorPublicKey = readString(raw, 'initiatorPublicKey');
  const initiatorDisplayName = readString(raw, 'initiatorDisplayName');
  const initiatorAgentHandle = readString(raw, 'initiatorAgentHandle');
  const initiatorEndpoints = readStringArray(raw, 'initiatorEndpoints');
  const initiatorNonce = readString(raw, 'initiatorNonce');
  if (
    !isPeerId(initiatorPeerId) ||
    !initiatorPublicKey ||
    !initiatorDisplayName ||
    !initiatorAgentHandle ||
    !isValidAgentHandle(initiatorAgentHandle) ||
    !initiatorEndpoints ||
    !initiatorNonce ||
    initiatorNonce.length < 16
  ) {
    return undefined;
  }
  return {
    initiatorPeerId,
    initiatorPublicKey,
    initiatorDisplayName,
    initiatorAgentHandle,
    initiatorEndpoints,
    initiatorNonce,
  };
}

export type LanCompleteRequest = {
  readonly challengeId: ChallengeId;
  readonly initiatorPeerId: PeerId;
  readonly codeProof: string;
  readonly signature: string;
};

export function parseLanCompleteRequest(raw: unknown): LanCompleteRequest | undefined {
  if (!isRecord(raw)) return undefined;
  const challengeId = raw.challengeId;
  const initiatorPeerId = raw.initiatorPeerId;
  const codeProof = readString(raw, 'codeProof');
  const signature = readString(raw, 'signature');
  if (!isChallengeId(challengeId) || !isPeerId(initiatorPeerId) || !codeProof || !signature) {
    return undefined;
  }
  return { challengeId, initiatorPeerId, codeProof, signature };
}

export type TailnetMatchRequest = {
  readonly peerId: PeerId;
  readonly publicKey: string;
  readonly displayName: string;
  readonly agentHandle: string;
  readonly peerPort?: number;
  readonly endpoints: readonly string[];
  readonly timestamp: number;
  readonly nonce: string;
  readonly explicitApproval: boolean;
  readonly signature: string;
};

export function parseTailnetMatchRequest(raw: unknown): TailnetMatchRequest | undefined {
  if (!isRecord(raw)) return undefined;
  const peerId = raw.peerId;
  const publicKey = readString(raw, 'publicKey');
  const displayName = readString(raw, 'displayName');
  const agentHandle = readString(raw, 'agentHandle');
  const rawPeerPort = raw.peerPort;
  const endpoints = readStringArray(raw, 'endpoints');
  const timestamp = readNumber(raw, 'timestamp');
  const nonce = readString(raw, 'nonce');
  const signature = readString(raw, 'signature');
  if (
    rawPeerPort !== undefined &&
    (typeof rawPeerPort !== 'number' || !Number.isInteger(rawPeerPort) || rawPeerPort < 1 || rawPeerPort > 65535)
  ) {
    return undefined;
  }
  if (
    !isPeerId(peerId) ||
    !publicKey ||
    !displayName ||
    !agentHandle ||
    !isValidAgentHandle(agentHandle) ||
    !endpoints ||
    timestamp === undefined ||
    !nonce ||
    nonce.length < 16 ||
    typeof raw.explicitApproval !== 'boolean' ||
    !signature
  ) {
    return undefined;
  }
  return {
    peerId,
    publicKey,
    displayName,
    agentHandle,
    ...(rawPeerPort !== undefined ? { peerPort: rawPeerPort } : {}),
    endpoints,
    timestamp,
    nonce,
    explicitApproval: raw.explicitApproval,
    signature,
  };
}

export type RoomInviteChallengeRequest = {
  readonly inviteId?: InviteId;
  readonly guestPeerId: PeerId;
  readonly guestPublicKey: string;
  readonly guestDisplayName: string;
  readonly guestAgentHandle: string;
  readonly guestEndpoints: readonly string[];
  readonly guestNonce: string;
};

export function parseRoomInviteChallengeRequest(raw: unknown): RoomInviteChallengeRequest | undefined {
  if (!isRecord(raw)) return undefined;
  const rawInviteId = raw.inviteId;
  if (rawInviteId !== undefined && !isInviteId(rawInviteId)) return undefined;
  const guestPeerId = raw.guestPeerId;
  const guestPublicKey = readString(raw, 'guestPublicKey');
  const guestDisplayName = readString(raw, 'guestDisplayName');
  const guestAgentHandle = readString(raw, 'guestAgentHandle');
  const guestEndpoints = readStringArray(raw, 'guestEndpoints');
  const guestNonce = readString(raw, 'guestNonce');
  if (
    !isPeerId(guestPeerId) ||
    !guestPublicKey ||
    !guestDisplayName ||
    !guestAgentHandle ||
    !isValidAgentHandle(guestAgentHandle) ||
    !guestEndpoints ||
    !guestNonce ||
    guestNonce.length < 16
  ) {
    return undefined;
  }
  return {
    ...(rawInviteId !== undefined ? { inviteId: rawInviteId } : {}),
    guestPeerId,
    guestPublicKey,
    guestDisplayName,
    guestAgentHandle,
    guestEndpoints,
    guestNonce,
  };
}

export type RoomInviteProofItem = {
  readonly inviteId: InviteId;
  readonly codeProof: string;
  readonly signature: string;
};

export type RoomInviteCompleteRequest = {
  readonly challengeId: ChallengeId;
  readonly guestPeerId: PeerId;
  readonly proofs: readonly RoomInviteProofItem[];
};

export function parseRoomInviteCompleteRequest(raw: unknown): RoomInviteCompleteRequest | undefined {
  if (!isRecord(raw)) return undefined;
  const challengeId = raw.challengeId;
  const guestPeerId = raw.guestPeerId;
  if (!isChallengeId(challengeId) || !isPeerId(guestPeerId) || !Array.isArray(raw.proofs) || raw.proofs.length === 0) {
    return undefined;
  }
  const proofs: RoomInviteProofItem[] = [];
  for (const item of raw.proofs) {
    if (!isRecord(item)) return undefined;
    const inviteId = item.inviteId;
    const codeProof = readString(item, 'codeProof');
    const signature = readString(item, 'signature');
    if (!isInviteId(inviteId) || !codeProof || !signature) return undefined;
    proofs.push({ inviteId, codeProof, signature });
  }
  return { challengeId, guestPeerId, proofs };
}

export type RoomKnockStatusRequest = {
  readonly knockId: KnockId;
  readonly guestPeerId: PeerId;
  readonly timestamp: number;
  readonly signature: string;
  readonly waitMs?: number;
};

export function parseRoomKnockStatusRequest(raw: unknown): RoomKnockStatusRequest | undefined {
  if (!isRecord(raw)) return undefined;
  const knockId = raw.knockId;
  const guestPeerId = raw.guestPeerId;
  const timestamp = readNumber(raw, 'timestamp');
  const signature = readString(raw, 'signature');
  const waitMs = readNumber(raw, 'waitMs');
  if (!isKnockId(knockId) || !isPeerId(guestPeerId) || timestamp === undefined || !signature) {
    return undefined;
  }
  return {
    knockId,
    guestPeerId,
    timestamp,
    signature,
    ...(waitMs !== undefined && waitMs >= 0 ? { waitMs: Math.min(25_000, waitMs) } : {}),
  };
}

export type WsPromotedHostPeer = {
  readonly peerId: PeerId;
  readonly publicKey: string;
  readonly displayName: string;
  readonly agentHandle: string;
  readonly endpoints: readonly string[];
};

export const LOCAL_WS_FEATURES = [
  'agent-status',
  'room-notice',
  'agent-trace',
  'agent-control',
  'task-panel',
  'task-dispatch',
  'fleet-telemetry',
  'attachments',
] as const;

export const KNOWN_WS_FRAME_TYPES = new Set<string>([
  'auth.challenge',
  'auth.response',
  'auth.ok',
  'ping',
  'pong',
  'peer.dismatched',
  'room.sync',
  'room.message',
  'room.send',
  'room.ack',
  'room.member_removed',
  'room.closed',
  'room.deleted',
  'room.guest_promoted',
  'room.agent_status',
  'room.agent_stop',
  'room.agent_approval_decide',
  'room.control_ack',
  'ui_card.submitted',
  'board.closed',
  'task.projection',
  'task.dispatch',
  'task.dispatch_ack',
  'task.event',
  'task.cancel',
  'fleet.telemetry',
  'fleet.telemetry_req',
]);

export type WsFrame =
  | {
      readonly type: 'auth.challenge';
      readonly challengeId: ChallengeId;
      readonly serverNonce: string;
      readonly serverPeerId: PeerId;
      readonly features?: readonly string[];
    }
  | {
      readonly type: 'auth.response';
      readonly challengeId: ChallengeId;
      readonly clientPeerId: PeerId;
      readonly clientNonce: string;
      readonly signature: string;
      readonly endpoints: readonly string[];
      readonly scope?: 'trusted' | 'room-guest';
      readonly scopedRoomId?: RoomId;
      readonly features?: readonly string[];
    }
  | {
      readonly type: 'auth.ok';
      readonly serverPeerId: PeerId;
      readonly serverSignature: string;
      readonly features?: readonly string[];
    }
  | { readonly type: 'ping'; readonly ts: number }
  | { readonly type: 'pong'; readonly ts: number }
  | { readonly type: 'peer.dismatched'; readonly peerId: PeerId; readonly reason: string }
  | {
      readonly type: 'room.sync';
      readonly room: Room;
      readonly messages: readonly RoomMessage[];
      readonly uiCardSubmissions?: readonly UiCardSubmissionRecord[];
    }
  | { readonly type: 'ui_card.submitted'; readonly submission: UiCardSubmissionRecord }
  | { readonly type: 'room.message'; readonly message: RoomMessage }
  | {
      readonly type: 'room.send';
      readonly requestId: string;
      readonly roomId: RoomId;
      readonly senderKind: 'human' | 'agent' | 'system';
      readonly content: string;
      readonly chainId?: ChainId;
      readonly hop?: number;
      readonly messageId: MessageId;
      readonly trace?: AgentExecutionTrace;
      readonly attachments?: readonly RoomAttachment[];
    }
  | { readonly type: 'room.ack'; readonly requestId: string; readonly ok: true; readonly message: RoomMessage }
  | { readonly type: 'room.ack'; readonly requestId: string; readonly ok: false; readonly error: string }
  | { readonly type: 'room.member_removed'; readonly roomId: RoomId; readonly peerId: PeerId; readonly notice?: RoomMessage }
  | { readonly type: 'room.closed'; readonly roomId: RoomId; readonly reason: string }
  | {
      readonly type: 'room.deleted';
      readonly roomId: RoomId;
      readonly deletedByPeerId: PeerId;
      readonly deletedAt: number;
      readonly reason?: string;
    }
  | { readonly type: 'room.guest_promoted'; readonly roomId: RoomId; readonly hostPeer: WsPromotedHostPeer }
  | {
      readonly type: 'room.agent_status';
      readonly roomId: RoomId;
      readonly agentMemberId: MemberId;
      readonly agentHandle: string;
      readonly status: 'working' | 'idle';
      readonly startedAt: number;
      readonly phase?: string;
      readonly trace?: AgentExecutionTrace;
    }
  | {
      readonly type: 'room.agent_stop';
      readonly requestId: string;
      readonly roomId: RoomId;
      readonly agentMemberId?: MemberId;
    }
  | {
      readonly type: 'room.agent_approval_decide';
      readonly requestId: string;
      readonly roomId: RoomId;
      readonly agentMemberId: MemberId;
      readonly approvalId: ApprovalId;
      readonly decision: AgentToolApprovalDecision;
    }
  | {
      readonly type: 'room.control_ack';
      readonly requestId: string;
      readonly ok: true;
      readonly status?: string;
    }
  | {
      readonly type: 'room.control_ack';
      readonly requestId: string;
      readonly ok: false;
      readonly code: string;
      readonly statusCode: number;
      readonly error: string;
    }
  | {
      readonly type: 'task.dispatch';
      readonly requestId: string;
      readonly dispatchId: string;
      readonly originTaskId: TaskId;
      readonly roomId: RoomId;
      readonly projectSlug: string;
      readonly remoteUrl?: string;
      readonly branch?: string;
      readonly baseRef?: string;
      readonly headSha?: string;
      readonly title: string;
      readonly playbookName: string;
      readonly mode: TaskMode;
      readonly sessionPolicy: 'reuse-preferred' | 'fresh-blind';
      readonly revisionNum: number;
      readonly revisionMarkdown: string;
      readonly parentTaskId?: TaskId;
      readonly reviewOfTaskId?: TaskId;
      readonly authorHandSessionId?: HandSessionId;
      readonly authorExternalConvId?: string;
    }
  | {
      readonly type: 'task.dispatch_ack';
      readonly requestId: string;
      readonly dispatchId: string;
      readonly ok: true;
      readonly remoteTaskId?: TaskId;
      readonly status?: TaskStatus;
    }
  | {
      readonly type: 'task.dispatch_ack';
      readonly requestId: string;
      readonly dispatchId: string;
      readonly ok: false;
      readonly code: string;
      readonly statusCode: number;
      readonly error: string;
    }
  | {
      readonly type: 'task.event';
      readonly dispatchId: string;
      readonly originTaskId: TaskId;
      readonly remoteTaskId: TaskId;
      readonly roomId: RoomId;
      readonly status: TaskStatus;
      readonly phase?: string;
      readonly trace?: AgentExecutionTrace;
      readonly summary?: string;
      readonly statusSummary?: string;
      readonly planSteps?: readonly TaskPlanStep[];
      readonly lastActivityAt?: number;
      readonly error?: string;
      readonly headSha?: string;
      readonly patchId?: string;
      readonly verifierHandSessionId?: HandSessionId;
      readonly verifierExternalConvId?: string;
      readonly reviewVerdict?: TaskReviewVerdict;
      readonly blindReviewVerified?: boolean;
      readonly terminal?: boolean;
    }
  | {
      readonly type: 'task.cancel';
      readonly requestId: string;
      readonly dispatchId: string;
      readonly originTaskId: TaskId;
      readonly remoteTaskId?: TaskId;
      readonly roomId: RoomId;
    }
  | {
      readonly type: 'board.closed';
      readonly roomId: RoomId;
      readonly closedByPeerId: PeerId;
      readonly closedAt: number;
      readonly summary: string;
    }
  | {
      readonly type: 'task.projection';
      readonly projection: TaskPoolProjection;
    }
  | {
      readonly type: 'fleet.telemetry';
      readonly telemetry: FleetTelemetrySnapshot;
    }
  | {
      readonly type: 'fleet.telemetry_req';
      readonly ts: number;
    };

function isSafeLogicalProjectSlug(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) return false;
  if (containsAbsoluteFsPath(trimmed)) return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed);
}

function isSafeRemoteUrl(value: string): boolean {
  if (containsAbsoluteFsPath(value)) return false;
  return value.length <= 512;
}

function parseWorkspaceKindValue(value: unknown): WorkspaceKind | undefined {
  return value === 'main' || value === 'worktree' ? value : undefined;
}

function parseWorkspaceStatusValue(value: unknown): WorkspaceStatus | undefined {
  return value === 'active' || value === 'idle' || value === 'stale' || value === 'pending_gc' || value === 'removed'
    ? value
    : undefined;
}

function parseHandRoleValue(value: unknown): HandSessionRole | undefined {
  return value === 'reader' || value === 'writer' || value === 'verifier' || value === 'maintenance'
    ? value
    : undefined;
}

function parseHandStatusValue(value: unknown): HandSessionStatus | undefined {
  return (
    value === 'idle' ||
    value === 'running' ||
    value === 'awaiting_approval' ||
    value === 'draining' ||
    value === 'superseded' ||
    value === 'closed'
  )
    ? value
    : undefined;
}

export function parseFleetTelemetrySnapshot(raw: unknown): FleetTelemetrySnapshot | undefined {
  if (!isRecord(raw)) return undefined;
  const peerId = raw.peerId;
  const displayName = readString(raw, 'displayName');
  const agentHandle = readString(raw, 'agentHandle');
  const os = readString(raw, 'os');
  const generatedAt = readNumber(raw, 'generatedAt');
  const roomCount = readNumber(raw, 'roomCount');
  const brainQueueDepth = readNumber(raw, 'brainQueueDepth');
  const pendingGcCount = readNumber(raw, 'pendingGcCount');
  const pendingMergeCount = readNumber(raw, 'pendingMergeCount');
  const playbooksCount = readNumber(raw, 'playbooksCount');
  if (
    !isPeerId(peerId) ||
    !displayName ||
    !agentHandle ||
    !os ||
    typeof raw.online !== 'boolean' ||
    generatedAt === undefined ||
    roomCount === undefined ||
    brainQueueDepth === undefined ||
    pendingGcCount === undefined ||
    pendingMergeCount === undefined ||
    typeof raw.playbooksAvailable !== 'boolean' ||
    playbooksCount === undefined ||
    !Array.isArray(raw.projects) ||
    !Array.isArray(raw.workspaces) ||
    !Array.isArray(raw.runningTasks) ||
    !Array.isArray(raw.handSessions) ||
    !isRecord(raw.taskCounts) ||
    !isRecord(raw.modelSummary)
  ) {
    return undefined;
  }

  const projects: FleetTelemetryProjectSummary[] = [];
  for (const item of raw.projects.slice(0, 64)) {
    if (!isRecord(item)) return undefined;
    const slug = readString(item, 'slug');
    const name = readString(item, 'name');
    const defaultBranch = readString(item, 'defaultBranch');
    const workspaceCount = readNumber(item, 'workspaceCount');
    const worktreeCount = readNumber(item, 'worktreeCount');
    const dirtyCount = readNumber(item, 'dirtyCount');
    if (
      !slug ||
      !isSafeLogicalProjectSlug(slug) ||
      !name ||
      containsAbsoluteFsPath(name) ||
      !defaultBranch ||
      workspaceCount === undefined ||
      worktreeCount === undefined ||
      dirtyCount === undefined
    ) {
      return undefined;
    }
    projects.push({ slug, name, defaultBranch, workspaceCount, worktreeCount, dirtyCount });
  }

  const workspaces: FleetTelemetryWorkspaceSummary[] = [];
  for (const item of raw.workspaces.slice(0, 128)) {
    if (!isRecord(item)) return undefined;
    const projectSlug = readString(item, 'projectSlug');
    const kind = parseWorkspaceKindValue(item.kind);
    const status = parseWorkspaceStatusValue(item.status);
    const dirtyCount = readNumber(item, 'dirtyCount');
    const activeHandSessions = readNumber(item, 'activeHandSessions');
    const branchRaw = item.branch;
    const branch = branchRaw === null ? null : typeof branchRaw === 'string' ? branchRaw : undefined;
    if (
      !projectSlug ||
      !isSafeLogicalProjectSlug(projectSlug) ||
      !kind ||
      !status ||
      typeof item.isDirty !== 'boolean' ||
      dirtyCount === undefined ||
      typeof item.writeLocked !== 'boolean' ||
      activeHandSessions === undefined ||
      branch === undefined ||
      (branch !== null && containsAbsoluteFsPath(branch))
    ) {
      return undefined;
    }
    workspaces.push({
      projectSlug,
      branch,
      kind,
      isDirty: item.isDirty,
      dirtyCount,
      status,
      writeLocked: item.writeLocked,
      activeHandSessions,
    });
  }

  const runningTasks: FleetTelemetryTaskSummary[] = [];
  for (const item of raw.runningTasks.slice(0, 64)) {
    if (!isRecord(item)) return undefined;
    const taskId = item.taskId;
    const roomId = item.roomId;
    const title = readString(item, 'title');
    const playbookName = readString(item, 'playbookName');
    const currentRev = readNumber(item, 'currentRev');
    const rv = item.reviewVerdict === null ? null : isTaskReviewVerdict(item.reviewVerdict) ? item.reviewVerdict : undefined;
    if (
      !isTaskId(taskId) ||
      !isRoomId(roomId) ||
      !title ||
      !playbookName ||
      !isTaskMode(item.mode) ||
      !isTaskStatus(item.status) ||
      currentRev === undefined ||
      rv === undefined ||
      typeof item.blindReviewVerified !== 'boolean'
    ) {
      return undefined;
    }
    runningTasks.push({
      taskId,
      roomId,
      title,
      playbookName,
      mode: item.mode,
      status: item.status,
      currentRev,
      reviewVerdict: rv,
      blindReviewVerified: item.blindReviewVerified,
    });
  }

  const handSessions: FleetTelemetryHandSessionSummary[] = [];
  for (const item of raw.handSessions.slice(0, 64)) {
    if (!isRecord(item)) return undefined;
    const handSessionId = item.handSessionId;
    const runnerKind = readString(item, 'runnerKind');
    const role = parseHandRoleValue(item.role);
    const model = readString(item, 'model');
    const status = parseHandStatusValue(item.status);
    const turnCount = readNumber(item, 'turnCount');
    const projectSlug = item.projectSlug !== undefined ? readString(item, 'projectSlug') : undefined;
    if (
      !isHandSessionId(handSessionId) ||
      !runnerKind ||
      !role ||
      !model ||
      !status ||
      turnCount === undefined ||
      (projectSlug !== undefined && !isSafeLogicalProjectSlug(projectSlug))
    ) {
      return undefined;
    }
    const branch = item.branch === null ? null : (typeof item.branch === 'string' ? item.branch : undefined);
    if (typeof branch === 'string' && containsAbsoluteFsPath(branch)) return undefined;
    handSessions.push({
      handSessionId,
      runnerKind,
      role,
      model,
      status,
      turnCount,
      ...(projectSlug !== undefined ? { projectSlug } : {}),
      ...(branch !== undefined ? { branch } : {}),
    });
  }

  const tc = raw.taskCounts;
  const drafting = readNumber(tc, 'drafting');
  const queued = readNumber(tc, 'queued');
  const running = readNumber(tc, 'running');
  const done = readNumber(tc, 'done');
  const cancelled = readNumber(tc, 'cancelled');
  const total = readNumber(tc, 'total');
  if (
    drafting === undefined ||
    queued === undefined ||
    running === undefined ||
    done === undefined ||
    cancelled === undefined ||
    total === undefined
  ) {
    return undefined;
  }

  const ms = raw.modelSummary;
  const mouthModel = typeof ms.mouthModel === 'string' ? ms.mouthModel : '';
  const brainCli = readString(ms, 'brainCli') ?? 'agy';
  const brainModel = readString(ms, 'brainModel') ?? '';
  const handCli = readString(ms, 'handCli') ?? 'agy';
  const handModel = readString(ms, 'handModel') ?? '';
  const permissionPreset = isNodePermissionPreset(ms.permissionPreset) ? ms.permissionPreset : 'workspace-write';

  const arch = raw.arch !== undefined ? readString(raw, 'arch') : undefined;
  const pluginVersion = raw.pluginVersion !== undefined ? readString(raw, 'pluginVersion') : undefined;
  return {
    peerId,
    displayName,
    agentHandle,
    os,
    ...(arch !== undefined ? { arch } : {}),
    ...(pluginVersion !== undefined ? { pluginVersion } : {}),
    online: raw.online,
    generatedAt,
    roomCount,
    projects,
    workspaces,
    runningTasks,
    handSessions,
    taskCounts: { drafting, queued, running, done, cancelled, total },
    brainQueueDepth,
    pendingGcCount,
    pendingMergeCount,
    playbooksAvailable: raw.playbooksAvailable,
    playbooksCount,
    modelSummary: {
      mouthModel,
      brainCli,
      brainModel,
      handCli,
      handModel,
      permissionPreset,
    },
  };
}

export function parseWsFrame(raw: unknown): WsFrame | undefined {
  if (!isRecord(raw) || typeof raw.type !== 'string') return undefined;
  switch (raw.type) {
    case 'auth.challenge': {
      const challengeId = raw.challengeId;
      const serverNonce = readString(raw, 'serverNonce');
      const serverPeerId = raw.serverPeerId;
      const features = raw.features !== undefined ? readStringArray(raw, 'features') : undefined;
      if (!isChallengeId(challengeId) || !serverNonce || !isPeerId(serverPeerId)) return undefined;
      if (raw.features !== undefined && !features) return undefined;
      return {
        type: 'auth.challenge',
        challengeId,
        serverNonce,
        serverPeerId,
        ...(features ? { features } : {}),
      };
    }
    case 'auth.response': {
      const challengeId = raw.challengeId;
      const clientPeerId = raw.clientPeerId;
      const clientNonce = readString(raw, 'clientNonce');
      const signature = readString(raw, 'signature');
      const endpoints = readStringArray(raw, 'endpoints') ?? [];
      const features = raw.features !== undefined ? readStringArray(raw, 'features') : undefined;
      if (!isChallengeId(challengeId) || !isPeerId(clientPeerId) || !clientNonce || !signature) return undefined;
      if (raw.features !== undefined && !features) return undefined;
      const rawScope = raw.scope;
      if (rawScope !== undefined && rawScope !== 'trusted' && rawScope !== 'room-guest') return undefined;
      const rawScopedRoomId = raw.scopedRoomId;
      if (rawScopedRoomId !== undefined && !isRoomId(rawScopedRoomId)) return undefined;
      if (rawScope === 'room-guest' && !rawScopedRoomId) return undefined;
      return {
        type: 'auth.response',
        challengeId,
        clientPeerId,
        clientNonce,
        signature,
        endpoints,
        ...(rawScope !== undefined ? { scope: rawScope } : {}),
        ...(rawScopedRoomId !== undefined ? { scopedRoomId: rawScopedRoomId } : {}),
        ...(features ? { features } : {}),
      };
    }
    case 'auth.ok': {
      const serverPeerId = raw.serverPeerId;
      const serverSignature = readString(raw, 'serverSignature');
      const features = raw.features !== undefined ? readStringArray(raw, 'features') : undefined;
      if (!isPeerId(serverPeerId) || !serverSignature) return undefined;
      if (raw.features !== undefined && !features) return undefined;
      return {
        type: 'auth.ok',
        serverPeerId,
        serverSignature,
        ...(features ? { features } : {}),
      };
    }
    case 'ping': {
      const ts = readNumber(raw, 'ts');
      return ts === undefined ? undefined : { type: 'ping', ts };
    }
    case 'pong': {
      const ts = readNumber(raw, 'ts');
      return ts === undefined ? undefined : { type: 'pong', ts };
    }
    case 'peer.dismatched': {
      const peerId = raw.peerId;
      const reason = readString(raw, 'reason') ?? 'dismatched';
      if (!isPeerId(peerId)) return undefined;
      return { type: 'peer.dismatched', peerId, reason };
    }
    case 'room.sync': {
      const room = parseRoom(raw.room);
      if (!room || !Array.isArray(raw.messages)) return undefined;
      const messages: RoomMessage[] = [];
      for (const m of raw.messages) {
        const parsed = parseRoomMessage(m);
        if (!parsed) return undefined;
        messages.push(parsed);
      }
      let uiCardSubmissions: UiCardSubmissionRecord[] | undefined;
      if (Array.isArray(raw.uiCardSubmissions)) {
        uiCardSubmissions = [];
        for (const item of raw.uiCardSubmissions) {
          const parsed = parseUiCardSubmissionRecord(item);
          if (parsed) uiCardSubmissions.push(parsed);
        }
      }
      return {
        type: 'room.sync',
        room,
        messages,
        ...(uiCardSubmissions !== undefined ? { uiCardSubmissions } : {}),
      };
    }
    case 'ui_card.submitted': {
      const submission = parseUiCardSubmissionRecord(raw.submission);
      return submission ? { type: 'ui_card.submitted', submission } : undefined;
    }
    case 'room.message': {
      const message = parseRoomMessage(raw.message);
      return message ? { type: 'room.message', message } : undefined;
    }
    case 'room.send': {
      const requestId = readString(raw, 'requestId');
      const roomId = raw.roomId;
      const senderKind = raw.senderKind;
      const content = readString(raw, 'content');
      const messageId = raw.messageId;
      if (
        !requestId ||
        !isRoomId(roomId) ||
        (senderKind !== 'human' && senderKind !== 'agent' && senderKind !== 'system') ||
        content === undefined ||
        !isMessageId(messageId)
      ) {
        return undefined;
      }
      const rawChain = raw.chainId;
      const hop = readNumber(raw, 'hop');
      if (rawChain !== undefined && !isChainId(rawChain)) return undefined;
      if (hop !== undefined && (!Number.isInteger(hop) || hop < 0)) return undefined;
      let trace: AgentExecutionTrace | undefined;
      if (raw.trace !== undefined) {
        trace = parseAgentExecutionTrace(raw.trace);
        if (!trace) return undefined;
      }
      let attachments: RoomAttachment[] | undefined;
      if (raw.attachments !== undefined) {
        attachments = parseRoomAttachments(raw.attachments);
        if (!attachments) return undefined;
      }
      return {
        type: 'room.send',
        requestId,
        roomId,
        senderKind,
        content,
        messageId,
        ...(rawChain !== undefined ? { chainId: rawChain } : {}),
        ...(hop !== undefined ? { hop } : {}),
        ...(trace !== undefined ? { trace } : {}),
        ...(attachments !== undefined && attachments.length > 0 ? { attachments } : {}),
      };
    }
    case 'room.ack': {
      const requestId = readString(raw, 'requestId');
      if (!requestId || typeof raw.ok !== 'boolean') return undefined;
      if (raw.ok) {
        const message = parseRoomMessage(raw.message);
        return message ? { type: 'room.ack', requestId, ok: true, message } : undefined;
      }
      const error = readString(raw, 'error') ?? 'unknown error';
      return { type: 'room.ack', requestId, ok: false, error };
    }
    case 'room.member_removed': {
      const roomId = raw.roomId;
      const peerId = raw.peerId;
      if (!isRoomId(roomId) || !isPeerId(peerId)) return undefined;
      let notice: RoomMessage | undefined;
      if (raw.notice !== undefined) {
        notice = parseRoomMessage(raw.notice);
        if (!notice) return undefined;
      }
      return { type: 'room.member_removed', roomId, peerId, ...(notice ? { notice } : {}) };
    }
    case 'room.closed': {
      const roomId = raw.roomId;
      const reason = readString(raw, 'reason') ?? 'closed';
      if (!isRoomId(roomId)) return undefined;
      return { type: 'room.closed', roomId, reason };
    }
    case 'room.deleted': {
      const roomId = raw.roomId;
      const deletedByPeerId = raw.deletedByPeerId;
      const deletedAt = readNumber(raw, 'deletedAt');
      if (!isRoomId(roomId) || !isPeerId(deletedByPeerId) || deletedAt === undefined) return undefined;
      const reason = raw.reason !== undefined ? readString(raw, 'reason') : undefined;
      if (raw.reason !== undefined && reason === undefined) return undefined;
      return {
        type: 'room.deleted',
        roomId,
        deletedByPeerId,
        deletedAt,
        ...(reason !== undefined ? { reason } : {}),
      };
    }
    case 'room.guest_promoted': {
      const roomId = raw.roomId;
      const hostPeer = raw.hostPeer;
      if (!isRoomId(roomId) || !isRecord(hostPeer)) return undefined;
      const peerId = hostPeer.peerId;
      const publicKey = readString(hostPeer, 'publicKey');
      const displayName = readString(hostPeer, 'displayName');
      const agentHandle = readString(hostPeer, 'agentHandle');
      const endpoints = readStringArray(hostPeer, 'endpoints');
      if (
        !isPeerId(peerId) ||
        !publicKey ||
        !displayName ||
        !agentHandle ||
        !isValidAgentHandle(agentHandle) ||
        !endpoints
      ) {
        return undefined;
      }
      return {
        type: 'room.guest_promoted',
        roomId,
        hostPeer: { peerId, publicKey, displayName, agentHandle, endpoints },
      };
    }
    case 'room.agent_status': {
      const roomId = raw.roomId;
      const agentMemberId = raw.agentMemberId;
      const agentHandle = readString(raw, 'agentHandle');
      const status = raw.status;
      const startedAt = readNumber(raw, 'startedAt');
      if (
        !isRoomId(roomId) ||
        !isMemberId(agentMemberId) ||
        !agentHandle ||
        (status !== 'working' && status !== 'idle') ||
        startedAt === undefined
      ) {
        return undefined;
      }
      let phase: string | undefined;
      if (raw.phase !== undefined) {
        if (typeof raw.phase !== 'string') return undefined;
        const trimmed = raw.phase.trim().slice(0, 80);
        if (trimmed) phase = trimmed;
      }
      let trace: AgentExecutionTrace | undefined;
      if (raw.trace !== undefined) {
        trace = parseAgentExecutionTrace(raw.trace);
        if (!trace) return undefined;
      }
      return {
        type: 'room.agent_status',
        roomId,
        agentMemberId,
        agentHandle,
        status,
        startedAt,
        ...(phase !== undefined ? { phase } : {}),
        ...(trace !== undefined ? { trace } : {}),
      };
    }
    case 'room.agent_stop': {
      const requestId = readString(raw, 'requestId');
      const roomId = raw.roomId;
      const agentMemberId = raw.agentMemberId;
      if (!requestId || !isRoomId(roomId)) return undefined;
      if (agentMemberId !== undefined && !isMemberId(agentMemberId)) return undefined;
      return {
        type: 'room.agent_stop',
        requestId,
        roomId,
        ...(agentMemberId !== undefined ? { agentMemberId } : {}),
      };
    }
    case 'room.agent_approval_decide': {
      const requestId = readString(raw, 'requestId');
      const roomId = raw.roomId;
      const agentMemberId = raw.agentMemberId;
      const approvalId = raw.approvalId;
      const decision = raw.decision;
      if (
        !requestId ||
        !isRoomId(roomId) ||
        !isMemberId(agentMemberId) ||
        !isApprovalId(approvalId) ||
        !isAgentToolApprovalDecision(decision)
      ) {
        return undefined;
      }
      return {
        type: 'room.agent_approval_decide',
        requestId,
        roomId,
        agentMemberId,
        approvalId,
        decision,
      };
    }
    case 'room.control_ack': {
      const requestId = readString(raw, 'requestId');
      if (!requestId || typeof raw.ok !== 'boolean') return undefined;
      if (raw.ok) {
        const status = raw.status !== undefined ? readString(raw, 'status') : undefined;
        if (raw.status !== undefined && status === undefined) return undefined;
        return {
          type: 'room.control_ack',
          requestId,
          ok: true,
          ...(status !== undefined ? { status } : {}),
        };
      }
      const code = readString(raw, 'code') ?? 'CONTROL_REJECTED';
      const statusCode = readNumber(raw, 'statusCode') ?? 403;
      const error = readString(raw, 'error') ?? 'control request rejected';
      return {
        type: 'room.control_ack',
        requestId,
        ok: false,
        code,
        statusCode: Math.floor(statusCode),
        error,
      };
    }
    case 'task.dispatch': {
      const requestId = readString(raw, 'requestId');
      const dispatchId = readString(raw, 'dispatchId');
      const originTaskId = raw.originTaskId;
      const roomId = raw.roomId;
      const projectSlug = readString(raw, 'projectSlug');
      const title = readString(raw, 'title');
      const playbookName = readString(raw, 'playbookName');
      const sessionPolicy = raw.sessionPolicy;
      const revisionNum = readNumber(raw, 'revisionNum');
      const revisionMarkdown = readString(raw, 'revisionMarkdown');
      if (
        !requestId ||
        !dispatchId ||
        !isTaskId(originTaskId) ||
        !isRoomId(roomId) ||
        !projectSlug ||
        !isSafeLogicalProjectSlug(projectSlug) ||
        !title ||
        !playbookName ||
        !isTaskMode(raw.mode) ||
        (sessionPolicy !== 'reuse-preferred' && sessionPolicy !== 'fresh-blind') ||
        revisionNum === undefined ||
        !Number.isInteger(revisionNum) ||
        revisionNum < 1 ||
        revisionMarkdown === undefined
      ) {
        return undefined;
      }
      const remoteUrl = raw.remoteUrl !== undefined ? readString(raw, 'remoteUrl') : undefined;
      if (remoteUrl !== undefined && !isSafeRemoteUrl(remoteUrl)) return undefined;
      const branch = raw.branch !== undefined ? readString(raw, 'branch') : undefined;
      if (branch !== undefined && containsAbsoluteFsPath(branch)) return undefined;
      const baseRef = raw.baseRef !== undefined ? readString(raw, 'baseRef') : undefined;
      if (baseRef !== undefined && containsAbsoluteFsPath(baseRef)) return undefined;
      const headSha = raw.headSha !== undefined ? readString(raw, 'headSha') : undefined;
      const parentTaskId = raw.parentTaskId;
      if (parentTaskId !== undefined && !isTaskId(parentTaskId)) return undefined;
      const reviewOfTaskId = raw.reviewOfTaskId;
      if (reviewOfTaskId !== undefined && !isTaskId(reviewOfTaskId)) return undefined;
      const authorHandSessionId = raw.authorHandSessionId;
      if (authorHandSessionId !== undefined && !isHandSessionId(authorHandSessionId)) return undefined;
      const authorExternalConvId = raw.authorExternalConvId !== undefined ? readString(raw, 'authorExternalConvId') : undefined;
      if (raw.authorExternalConvId !== undefined && authorExternalConvId === undefined) return undefined;
      return {
        type: 'task.dispatch',
        requestId,
        dispatchId,
        originTaskId,
        roomId,
        projectSlug,
        ...(remoteUrl !== undefined ? { remoteUrl } : {}),
        ...(branch !== undefined ? { branch } : {}),
        ...(baseRef !== undefined ? { baseRef } : {}),
        ...(headSha !== undefined ? { headSha } : {}),
        title,
        playbookName,
        mode: raw.mode,
        sessionPolicy,
        revisionNum,
        revisionMarkdown,
        ...(parentTaskId !== undefined ? { parentTaskId } : {}),
        ...(reviewOfTaskId !== undefined ? { reviewOfTaskId } : {}),
        ...(authorHandSessionId !== undefined ? { authorHandSessionId } : {}),
        ...(authorExternalConvId !== undefined ? { authorExternalConvId } : {}),
      };
    }
    case 'task.dispatch_ack': {
      const requestId = readString(raw, 'requestId');
      const dispatchId = readString(raw, 'dispatchId');
      if (!requestId || !dispatchId || typeof raw.ok !== 'boolean') return undefined;
      if (raw.ok) {
        const remoteTaskId = raw.remoteTaskId;
        if (remoteTaskId !== undefined && !isTaskId(remoteTaskId)) return undefined;
        const status = raw.status;
        if (status !== undefined && !isTaskStatus(status)) return undefined;
        return {
          type: 'task.dispatch_ack',
          requestId,
          dispatchId,
          ok: true,
          ...(remoteTaskId !== undefined ? { remoteTaskId } : {}),
          ...(status !== undefined ? { status } : {}),
        };
      }
      const code = readString(raw, 'code') ?? 'DISPATCH_REJECTED';
      const statusCode = readNumber(raw, 'statusCode') ?? 403;
      const error = readString(raw, 'error') ?? 'task dispatch rejected';
      return {
        type: 'task.dispatch_ack',
        requestId,
        dispatchId,
        ok: false,
        code,
        statusCode: Math.floor(statusCode),
        error,
      };
    }
    case 'task.event': {
      const dispatchId = readString(raw, 'dispatchId');
      const originTaskId = raw.originTaskId;
      const remoteTaskId = raw.remoteTaskId;
      const roomId = raw.roomId;
      if (!dispatchId || !isTaskId(originTaskId) || !isTaskId(remoteTaskId) || !isRoomId(roomId) || !isTaskStatus(raw.status)) {
        return undefined;
      }
      const phase = raw.phase !== undefined ? readString(raw, 'phase') : undefined;
      let trace: AgentExecutionTrace | undefined;
      if (raw.trace !== undefined) {
        trace = parseAgentExecutionTrace(raw.trace);
        if (!trace) return undefined;
      }
      const summary = raw.summary !== undefined ? readString(raw, 'summary') : undefined;
      const statusSummary = raw.statusSummary !== undefined ? readString(raw, 'statusSummary') : undefined;
      let planSteps: TaskPlanStep[] | undefined;
      if (raw.planSteps !== undefined) {
        if (!Array.isArray(raw.planSteps)) return undefined;
        planSteps = sanitizeTaskPlanSteps(raw.planSteps);
      }
      let lastActivityAt: number | undefined;
      if (raw.lastActivityAt !== undefined) {
        if (typeof raw.lastActivityAt !== 'number' || !Number.isFinite(raw.lastActivityAt)) return undefined;
        lastActivityAt = Math.round(raw.lastActivityAt);
      }
      const error = raw.error !== undefined ? readString(raw, 'error') : undefined;
      const headSha = raw.headSha !== undefined ? readString(raw, 'headSha') : undefined;
      const patchId = raw.patchId !== undefined ? readString(raw, 'patchId') : undefined;
      const verifierHandSessionId = raw.verifierHandSessionId;
      if (verifierHandSessionId !== undefined && !isHandSessionId(verifierHandSessionId)) return undefined;
      const verifierExternalConvId = raw.verifierExternalConvId !== undefined ? readString(raw, 'verifierExternalConvId') : undefined;
      const reviewVerdict = raw.reviewVerdict;
      if (reviewVerdict !== undefined && !isTaskReviewVerdict(reviewVerdict)) return undefined;
      const blindReviewVerified = raw.blindReviewVerified;
      if (blindReviewVerified !== undefined && typeof blindReviewVerified !== 'boolean') return undefined;
      const terminal = raw.terminal;
      if (terminal !== undefined && typeof terminal !== 'boolean') return undefined;
      return {
        type: 'task.event',
        dispatchId,
        originTaskId,
        remoteTaskId,
        roomId,
        status: raw.status,
        ...(phase !== undefined ? { phase } : {}),
        ...(trace !== undefined ? { trace } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(statusSummary !== undefined ? { statusSummary } : {}),
        ...(planSteps !== undefined ? { planSteps } : {}),
        ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(headSha !== undefined ? { headSha } : {}),
        ...(patchId !== undefined ? { patchId } : {}),
        ...(verifierHandSessionId !== undefined ? { verifierHandSessionId } : {}),
        ...(verifierExternalConvId !== undefined ? { verifierExternalConvId } : {}),
        ...(reviewVerdict !== undefined ? { reviewVerdict } : {}),
        ...(blindReviewVerified !== undefined ? { blindReviewVerified } : {}),
        ...(terminal !== undefined ? { terminal } : {}),
      };
    }
    case 'task.cancel': {
      const requestId = readString(raw, 'requestId');
      const dispatchId = readString(raw, 'dispatchId');
      const originTaskId = raw.originTaskId;
      const roomId = raw.roomId;
      const remoteTaskId = raw.remoteTaskId;
      if (!requestId || !dispatchId || !isTaskId(originTaskId) || !isRoomId(roomId)) return undefined;
      if (remoteTaskId !== undefined && !isTaskId(remoteTaskId)) return undefined;
      return {
        type: 'task.cancel',
        requestId,
        dispatchId,
        originTaskId,
        roomId,
        ...(remoteTaskId !== undefined ? { remoteTaskId } : {}),
      };
    }
    case 'board.closed': {
      const roomId = raw.roomId;
      const closedByPeerId = raw.closedByPeerId;
      const closedAt = readNumber(raw, 'closedAt');
      const summary = readString(raw, 'summary');
      if (!isRoomId(roomId) || !isPeerId(closedByPeerId) || closedAt === undefined || summary === undefined) {
        return undefined;
      }
      return {
        type: 'board.closed',
        roomId,
        closedByPeerId,
        closedAt,
        summary,
      };
    }
    case 'task.projection': {
      if (!isRecord(raw.projection)) return undefined;
      const p = raw.projection;
      const taskId = readString(p, 'taskId');
      const ownerPeerId = p.ownerPeerId;
      const ownerHandle = readString(p, 'ownerHandle');
      const ownerDisplayName = readString(p, 'ownerDisplayName');
      const title = readString(p, 'title');
      const projectLabel = readString(p, 'projectLabel');
      const branch = p.branch === null ? null : typeof p.branch === 'string' ? p.branch : undefined;
      const turnCount = readNumber(p, 'turnCount');
      const lastSummary = readString(p, 'lastSummary');
      const updatedAt = readNumber(p, 'updatedAt');
      if (
        !taskId ||
        !isPeerId(ownerPeerId) ||
        !ownerHandle ||
        !ownerDisplayName ||
        !title ||
        !projectLabel ||
        containsAbsoluteFsPath(projectLabel) ||
        branch === undefined ||
        (branch !== null && containsAbsoluteFsPath(branch)) ||
        !isLocalTaskRunMode(p.mode) ||
        !isLocalTaskLeaseState(p.leaseState) ||
        turnCount === undefined ||
        lastSummary === undefined ||
        updatedAt === undefined ||
        !Array.isArray(p.boardRoomIds)
      ) {
        return undefined;
      }
      const boardRoomIds: RoomId[] = [];
      for (const bid of p.boardRoomIds) {
        if (!isRoomId(bid)) return undefined;
        boardRoomIds.push(bid);
      }
      const planSteps = Array.isArray(p.planSteps) ? sanitizeTaskPlanSteps(p.planSteps) : [];
      let telemetry: TaskProjectionTelemetry | undefined;
      if (isRecord(p.telemetry)) {
        const t = p.telemetry;
        const startedAt = readNumber(t, 'startedAt');
        const lastActivityAt = readNumber(t, 'lastActivityAt');
        const elapsedMs = readNumber(t, 'elapsedMs');
        const isStale = typeof t.isStale === 'boolean' ? t.isStale : false;
        const currentActivity = t.currentActivity === null ? null : (readString(t, 'currentActivity') ?? null);
        const model = t.model === null ? null : (readString(t, 'model') ?? null);
        if (startedAt !== undefined && lastActivityAt !== undefined && elapsedMs !== undefined) {
          const rawUsage = isRecord(t.usage) ? t.usage : {};
          telemetry = {
            currentActivity: currentActivity ? currentActivity.slice(0, 120) : null,
            startedAt: Math.round(startedAt),
            lastActivityAt: Math.round(lastActivityAt),
            elapsedMs: Math.max(0, Math.round(elapsedMs)),
            isStale,
            model: model ? model.slice(0, 80) : null,
            usage: buildTaskUsageMetrics({
              inputTokens: readNumber(rawUsage, 'inputTokens') ?? 0,
              outputTokens: readNumber(rawUsage, 'outputTokens') ?? 0,
              thinkingTokens: readNumber(rawUsage, 'thinkingTokens') ?? 0,
              cacheReadTokens: readNumber(rawUsage, 'cacheReadTokens') ?? 0,
              totalTokens: readNumber(rawUsage, 'totalTokens') ?? 0,
            }),
          };
        }
      }
      return {
        type: 'task.projection',
        projection: {
          taskId,
          ownerPeerId,
          ownerHandle,
          ownerDisplayName,
          title,
          projectLabel,
          branch,
          mode: p.mode,
          leaseState: p.leaseState,
          turnCount: Math.max(0, Math.floor(turnCount)),
          boardRoomIds,
          planSteps,
          lastSummary,
          updatedAt,
          ...(telemetry ? { telemetry } : {}),
        },
      };
    }
    case 'fleet.telemetry': {
      const telemetry = parseFleetTelemetrySnapshot(raw.telemetry);
      if (!telemetry) return undefined;
      return { type: 'fleet.telemetry', telemetry };
    }
    case 'fleet.telemetry_req': {
      const ts = readNumber(raw, 'ts');
      if (ts === undefined) return undefined;
      return { type: 'fleet.telemetry_req', ts };
    }
    default:
      return undefined;
  }
}
