import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  Button,
  IconChecklistOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconPlusOutlineRegular,
  IconUsersOutlineRegular,
  IconWarningOutlineRegular,
  Pill,
  Tag,
  Tooltip,
  writeClipboard,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import {
  type AgentExecutionTrace,
  type AgentStatusEvent,
  type AgentToolApprovalDecision,
  type AgentWakeApprovalRecord,
  type GuestAgentPolicy,
  type PlaybookDetail,
  type PlaybookListResult,
  type Room,
  type RoomAttachment,
  type RoomInviteRecord,
  type RoomKnockRecord,
  type RoomMember,
  type RoomMessage,
  type TailAgentStateSnapshot,
} from '../../shared/api.ts';
import type { ParsedMermaidGraph, ParsedMermaidNode } from '../../shared/playbook-mermaid.ts';
import {
  applySlashCommandToDraft,
  detectSlashTrigger,
  mergeLivePlaybooksWithCatalog,
  type SlashPlaybookEntry,
} from '../../shared/slash-catalog.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import { buildAttachmentBlobUrl, uploadAttachment } from '../transport.ts';
import {
  avatarBackground,
  avatarInitials,
  formatBytes,
  formatDurationMMSS,
  formatGutterTime,
  formatShortTime,
  formatSixDigitSpaced,
  formatTemplate,
  isPreviewableImageMime,
  memberDisplayName,
  peerBadgeInfo,
  readImageFileDimensions,
  resolveHumanDevicesInfo,
  resolveMessageMember,
  shouldGroupMessage,
} from '../utils.ts';
import { ChainOfThoughtCard } from './ChainOfThoughtCard.tsx';
import { MembersPopover } from './MembersPopover.tsx';
import { MessageBody } from './MessageBody.tsx';
import { SlashCommandPalette, type SlashPaletteHandle } from './SlashCommandPalette.tsx';

interface ChatPaneProps {
  readonly snapshot: TailAgentStateSnapshot | null;
  readonly room: Room | null;
  readonly messages: readonly RoomMessage[];
  readonly workingAgents: readonly AgentStatusEvent[];
  readonly loadingMessages: boolean;
  readonly memberDrawerOpen: boolean;
  readonly sidebarCollapsed: boolean;
  readonly taskCount: number;
  readonly playbooks: PlaybookListResult | null;
  readonly playbookDetailByName: Readonly<Record<string, PlaybookDetail>>;
  readonly playbookUsage: Readonly<Record<string, number>>;
  readonly isGuest: boolean;
  readonly insertMentionRequest: { readonly handle: string; readonly seq: number } | null;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onLoadPlaybookDetail: (name: string) => Promise<PlaybookDetail>;
  readonly onRecordPlaybookUsage: (name: string) => void;
  readonly onDraftTaskFromSlash: (input: {
    readonly playbook: SlashPlaybookEntry;
    readonly attachedSkills: readonly string[];
    readonly focusedNode: ParsedMermaidNode | null;
    readonly graph: ParsedMermaidGraph | null;
    readonly goalText: string;
  }) => Promise<void>;
  readonly onOpenMobileSidebar: () => void;
  readonly onToggleSidebar: () => void;
  readonly onToggleDrawer: () => void;
  readonly onOpenCreateRoom: () => void;
  readonly onOpenInvite: (tab?: 'tailnet' | 'lan') => void;
  readonly onOpenCloseRoom: () => void;
  readonly onRequestDismatch: (peerId: string, name: string) => void;
  readonly onKickGuest: (roomId: string, peerId: string) => void;
  readonly onPromoteGuest: (roomId: string, peerId: string) => void;
  readonly onChangeGuestPolicy: (roomId: string, policy: GuestAgentPolicy) => Promise<void>;
  readonly onRevokeInvite: (inviteId: string) => Promise<void>;
  readonly onApproveKnock: (knockId: string) => Promise<void>;
  readonly onRejectKnock: (knockId: string) => Promise<void>;
  readonly onApproveAgentWake: (approvalId: string) => Promise<void>;
  readonly onDenyAgentWake: (approvalId: string) => Promise<void>;
  readonly onCopied: () => void;
  readonly onSendMessage: (roomId: string, content: string, attachments?: readonly RoomAttachment[]) => Promise<void>;
  readonly onStopAgentTurn: (roomId: string, agentMemberId: string, agentHandle: string) => Promise<void>;
  readonly onDecideToolApproval: (
    roomId: string,
    agentMemberId: string,
    approvalId: string,
    decision: AgentToolApprovalDecision,
  ) => Promise<void>;
}

const POLICY_CYCLE: readonly GuestAgentPolicy[] = ['h2h_only', 'approve_on_mention', 'open_a2a'];

interface PendingAttachment {
  readonly id: string;
  readonly file: File;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly previewUrl: string | null;
  readonly status: 'uploading' | 'ready' | 'error';
  readonly attachment?: RoomAttachment;
  readonly error?: string;
}

function FileGlyph() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  );
}

function DownloadGlyph() {
  return (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function makeScreenshotFilename(mimeType: string): string {
  const now = new Date();
  const stamp = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join('');
  const ext = mimeType === 'image/jpeg'
    ? 'jpg'
    : mimeType === 'image/webp'
      ? 'webp'
      : mimeType === 'image/gif'
        ? 'gif'
        : 'png';
  return `screenshot-${stamp}.${ext}`;
}

interface MentionQueryState {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

function detectMentionQuery(text: string, cursor: number): MentionQueryState | null {
  const before = text.slice(0, cursor);
  const match = /(?:^|[\s([【（,;:!?])@([a-zA-Z0-9_-]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? '';
  const atPos = cursor - query.length - 1;
  if (atPos < 0) return null;
  return { start: atPos, end: cursor, query: query.toLowerCase() };
}

export function ChatPane({
  snapshot,
  room,
  messages,
  workingAgents,
  loadingMessages,
  memberDrawerOpen,
  sidebarCollapsed,
  taskCount,
  playbooks,
  playbookDetailByName,
  playbookUsage,
  isGuest,
  insertMentionRequest,
  t,
  onLoadPlaybookDetail,
  onRecordPlaybookUsage,
  onDraftTaskFromSlash,
  onOpenMobileSidebar,
  onToggleSidebar,
  onToggleDrawer,
  onOpenCreateRoom,
  onOpenInvite,
  onOpenCloseRoom,
  onRequestDismatch,
  onKickGuest,
  onPromoteGuest,
  onChangeGuestPolicy,
  onRevokeInvite,
  onApproveKnock,
  onRejectKnock,
  onApproveAgentWake,
  onDenyAgentWake,
  onCopied,
  onSendMessage,
  onStopAgentTurn,
  onDecideToolApproval,
}: ChatPaneProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [cursorPos, setCursorPos] = useState(0);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [slashForceOpen, setSlashForceOpen] = useState(false);
  const [slashDismissedKey, setSlashDismissedKey] = useState<string | null>(null);
  const [showJumpLatest, setShowJumpLatest] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pendingAttachments, setPendingAttachments] = useState<readonly PendingAttachment[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [lightbox, setLightbox] = useState<{ readonly attachment: RoomAttachment; readonly url: string } | null>(null);
  const uiLocale: 'zh' | 'en' = t('pb.badgeReadOnly') === 'main 只读' ? 'zh' : 'en';

  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerWrapRef = useRef<HTMLDivElement>(null);
  const composerCardRef = useRef<HTMLDivElement>(null);
  const slashPaletteRef = useRef<SlashPaletteHandle>(null);
  const membersAnchorRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const pendingSeqRef = useRef(0);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const stickBottomRef = useRef(true);
  const lastRoomIdRef = useRef<string | null>(null);

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLightbox(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [lightbox]);

  const isClosed = Boolean(room && room.closedAt !== null);

  const queueFilesForUpload = useCallback((fileList: readonly File[]) => {
    if (!room || isClosed || fileList.length === 0) return;
    for (const rawFile of fileList) {
      pendingSeqRef.current += 1;
      const localId = `pend_${Date.now()}_${pendingSeqRef.current}`;
      const fileName = rawFile.name && rawFile.name.trim()
        ? rawFile.name
        : (isPreviewableImageMime(rawFile.type) ? makeScreenshotFilename(rawFile.type) : 'file');
      const normalizedFile = fileName === rawFile.name
        ? rawFile
        : new File([rawFile], fileName, { type: rawFile.type || 'application/octet-stream' });
      const previewUrl = isPreviewableImageMime(normalizedFile.type) ? URL.createObjectURL(normalizedFile) : null;
      if (previewUrl) objectUrlsRef.current.add(previewUrl);

      const entry: PendingAttachment = {
        id: localId,
        file: normalizedFile,
        name: fileName,
        mimeType: normalizedFile.type || 'application/octet-stream',
        sizeBytes: normalizedFile.size,
        previewUrl,
        status: 'uploading',
      };
      setPendingAttachments((prev) => [...prev, entry]);

      void (async () => {
        try {
          const dims = await readImageFileDimensions(normalizedFile);
          const uploaded = await uploadAttachment(normalizedFile, dims);
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.id === localId
                ? { ...item, status: 'ready', attachment: uploaded, mimeType: uploaded.mimeType, sizeBytes: uploaded.sizeBytes }
                : item,
            ),
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : t('composer.uploadFailed');
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.id === localId ? { ...item, status: 'error', error: message } : item,
            ),
          );
        }
      })();
    }
  }, [room, isClosed, t]);

  const removePendingAttachment = useCallback((id: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
        objectUrlsRef.current.delete(target.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!room || isClosed) return;
    const files: File[] = [];
    for (const item of Array.from(e.clipboardData?.items ?? [])) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length === 0 && e.clipboardData?.files?.length) {
      files.push(...Array.from(e.clipboardData.files));
    }
    if (files.length > 0) {
      e.preventDefault();
      queueFilesForUpload(files);
    }
  }, [room, isClosed, queueFilesForUpload]);

  const handleDragEnter = useCallback((e: DragEvent<HTMLElement>) => {
    if (!room || isClosed) return;
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  }, [room, isClosed]);

  const handleDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    if (!room || isClosed) return;
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, [room, isClosed]);

  const handleDragLeave = useCallback((e: DragEvent<HTMLElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragOver(false);
  }, []);

  const handleDrop = useCallback((e: DragEvent<HTMLElement>) => {
    if (!room || isClosed) return;
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    queueFilesForUpload(Array.from(e.dataTransfer.files));
  }, [room, isClosed, queueFilesForUpload]);

  const markdownLabels = useMemo<MarkdownLabels>(
    () => ({
      code: {
        copyLabel: t('common.copy'),
        copiedLabel: t('common.copied'),
        toolbarLabels: {
          codeLabel: t('msg.codeTitle'),
          wrapLabel: t('msg.codeWrap'),
          unwrapLabel: t('msg.codeUnwrap'),
        },
      },
      footnotes: t('msg.footnotes'),
    }),
    [t],
  );

  const liveTraceFingerprint = useMemo(
    () =>
      workingAgents
        .map((a) => {
          const steps = a.trace?.steps ?? [];
          const last = steps.at(-1);
          return `${a.agentMemberId}:${a.trace?.status ?? a.status}:${steps.length}:${last?.id ?? ''}:${last?.status ?? ''}:${last?.detail?.length ?? 0}`;
        })
        .join('|'),
    [workingAgents],
  );

  // Auto-scroll on room switch, new messages, and live CoT trace updates when user is near bottom.
  useEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    const roomChanged = lastRoomIdRef.current !== (room?.roomId ?? null);
    if (roomChanged) {
      lastRoomIdRef.current = room?.roomId ?? null;
      stickBottomRef.current = true;
      setShowJumpLatest(false);
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (stickBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [room?.roomId, messages.length, liveTraceFingerprint]);

  const handleFeedScroll = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = dist < 72;
    stickBottomRef.current = atBottom;
    setShowJumpLatest(!atBottom);
  }, []);

  const jumpToLatest = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    stickBottomRef.current = true;
    setShowJumpLatest(false);
  }, []);

  // Auto-resize composer textarea cleanly.
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(160, Math.max(24, ta.scrollHeight))}px`;
  }, [draft]);

  const insertMentionToken = useCallback((handle: string) => {
    const token = `@${handle} `;
    setDraft((prev) => {
      const next = prev.length === 0 || /\s$/.test(prev) ? `${prev}${token}` : `${prev} ${token}`;
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(next.length, next.length);
          setCursorPos(next.length);
        }
      });
      return next;
    });
  }, []);

  useEffect(() => {
    if (!insertMentionRequest) return;
    insertMentionToken(insertMentionRequest.handle);
  }, [insertMentionRequest?.seq, insertMentionRequest?.handle, insertMentionToken]);

  useEffect(() => {
    setMembersOpen(false);
    setSlashForceOpen(false);
    setSlashDismissedKey(null);
    setLightbox(null);
    setIsDragOver(false);
    dragDepthRef.current = 0;
    setPendingAttachments((prev) => {
      for (const item of prev) {
        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
          objectUrlsRef.current.delete(item.previewUrl);
        }
      }
      return [];
    });
  }, [room?.roomId]);

  const mentionQuery = useMemo(
    () => (room ? detectMentionQuery(draft, cursorPos) : null),
    [room, draft, cursorPos],
  );

  const mentionOptions = useMemo<{ agents: RoomMember[]; humans: RoomMember[]; flat: RoomMember[] }>(() => {
    if (!room || !mentionQuery) return { agents: [], humans: [], flat: [] };
    const q = mentionQuery.query;
    const matchFn = (m: RoomMember) =>
      !q || m.handle.toLowerCase().includes(q) || m.displayName.toLowerCase().includes(q);
    const agents = room.members.filter((m) => m.kind === 'agent' && matchFn(m));
    const humans = room.members.filter((m) => m.kind === 'human' && matchFn(m));
    return { agents, humans, flat: [...agents, ...humans] };
  }, [room, mentionQuery]);

  const slashTrigger = useMemo(
    () => (room && !isClosed ? detectSlashTrigger(draft, cursorPos) : null),
    [room, isClosed, draft, cursorPos],
  );

  const slashDismissKey = slashTrigger
    ? `${slashTrigger.start}:${slashTrigger.end}:${draft}`
    : null;

  useEffect(() => {
    if (slashDismissedKey && slashDismissedKey !== slashDismissKey) {
      setSlashDismissedKey(null);
    }
  }, [slashDismissedKey, slashDismissKey]);

  const slashOpen = Boolean(
    room &&
      !isClosed &&
      mentionOptions.flat.length === 0 &&
      (slashForceOpen || (slashTrigger !== null && slashDismissKey !== slashDismissedKey)),
  );

  const catalogPlaybooks = useMemo(
    () => mergeLivePlaybooksWithCatalog(playbooks?.playbooks),
    [playbooks?.playbooks],
  );

  const closeSlashPalette = useCallback(() => {
    setSlashForceOpen(false);
    if (slashDismissKey) setSlashDismissedKey(slashDismissKey);
  }, [slashDismissKey]);

  const handleInsertSlashCommand = useCallback(
    (command: string) => {
      const { nextDraft, nextCursor } = applySlashCommandToDraft({
        draft,
        trigger: slashTrigger,
        command,
      });
      setDraft(nextDraft);
      setCursorPos(nextCursor);
      setSlashForceOpen(false);
      setSlashDismissedKey(null);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [draft, slashTrigger],
  );

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionQuery?.query, mentionOptions.flat.length]);

  const applyMentionSelection = useCallback(
    (member: RoomMember) => {
      if (!mentionQuery) return;
      const before = draft.slice(0, mentionQuery.start);
      const after = draft.slice(mentionQuery.end);
      const inserted = `@${member.handle} `;
      const next = `${before}${inserted}${after}`;
      const nextCursor = before.length + inserted.length;
      setDraft(next);
      setCursorPos(nextCursor);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
    [draft, mentionQuery],
  );

  const latestMessage = messages.at(-1);
  const currentHop = latestMessage?.senderKind === 'agent' ? latestMessage.hop : 0;
  const maxHops = room?.maxHops ?? 6;
  const isOwner = Boolean(room && snapshot && room.ownerPeerId === snapshot.self.peerId);
  const isSelfGuestInRoom = Boolean(
    room && snapshot && room.members.some((m) => m.peerId === snapshot.self.peerId && m.isGuest),
  );
  const isSameAccountWithAgent = useCallback(
    (agentPeerId: string): boolean => {
      if (!snapshot) return false;
      if (agentPeerId === snapshot.self.peerId) return true;
      if (isSelfGuestInRoom) return false;
      const peer = snapshot.peers.find((p) => p.peerId === agentPeerId);
      return Boolean(peer && peer.sameAccount);
    },
    [snapshot, isSelfGuestInRoom],
  );

  const roomInvites: readonly RoomInviteRecord[] = useMemo(
    () => (room && snapshot?.roomInvites ? snapshot.roomInvites.filter((inv) => inv.roomId === room.roomId) : []),
    [room?.roomId, snapshot?.roomInvites],
  );
  const activeInvite = roomInvites[0] ?? null;
  const roomKnocks: readonly RoomKnockRecord[] = useMemo(
    () => (room && snapshot?.pendingKnocks ? snapshot.pendingKnocks.filter((k) => k.roomId === room.roomId) : []),
    [room?.roomId, snapshot?.pendingKnocks],
  );
  const roomApprovals: readonly AgentWakeApprovalRecord[] = useMemo(
    () => (room && snapshot?.pendingAgentApprovals ? snapshot.pendingAgentApprovals.filter((a) => a.roomId === room.roomId) : []),
    [room?.roomId, snapshot?.pendingAgentApprovals],
  );

  useEffect(() => {
    if (!activeInvite) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeInvite?.inviteId, activeInvite?.expiresAt]);

  const inviteSecsLeft = activeInvite ? Math.max(0, Math.ceil((activeInvite.expiresAt - nowMs) / 1000)) : 0;
  const policyLabel = (policy: GuestAgentPolicy): string => {
    if (policy === 'h2h_only') return t('room.policy.h2h_only');
    if (policy === 'open_a2a') return t('room.policy.open_a2a');
    return t('room.policy.approve_on_mention');
  };
  const cyclePolicy = () => {
    if (!room || !isOwner) return;
    const idx = POLICY_CYCLE.indexOf(room.guestAgentPolicy);
    const next = POLICY_CYCLE[(idx + 1) % POLICY_CYCLE.length]!;
    void onChangeGuestPolicy(room.roomId, next).catch(() => {});
  };

  const hasUploadingAttachment = pendingAttachments.some((item) => item.status === 'uploading');
  const readyAttachments = useMemo(
    () => pendingAttachments.flatMap((item) => (item.status === 'ready' && item.attachment ? [item.attachment] : [])),
    [pendingAttachments],
  );

  const handleSubmit = useCallback(async () => {
    if (!room || sending || hasUploadingAttachment) return;
    const content = draft.trim();
    if (!content && readyAttachments.length === 0) return;
    const prevPending = pendingAttachments;
    const attachmentsToSend = readyAttachments;
    setSending(true);
    setDraft('');
    setCursorPos(0);
    setSlashForceOpen(false);
    setSlashDismissedKey(null);
    setPendingAttachments([]);
    try {
      await onSendMessage(
        room.roomId,
        content,
        attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
      );
      for (const item of prevPending) {
        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
          objectUrlsRef.current.delete(item.previewUrl);
        }
      }
      stickBottomRef.current = true;
    } catch {
      setDraft(content);
      setPendingAttachments(prevPending);
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  }, [room, sending, hasUploadingAttachment, draft, readyAttachments, pendingAttachments, onSendMessage]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (mentionOptions.flat.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionOptions.flat.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx((i) => (i - 1 + mentionOptions.flat.length) % mentionOptions.flat.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        const chosen = mentionOptions.flat[mentionIdx];
        if (chosen) {
          e.preventDefault();
          applyMentionSelection(chosen);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setCursorPos(0);
        return;
      }
    } else if (slashOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        slashPaletteRef.current?.stepSelection(1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        slashPaletteRef.current?.stepSelection(-1);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        slashPaletteRef.current?.toggleMode();
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        slashPaletteRef.current?.confirmInsert();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSlashPalette();
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  if (!room) {
    return (
      <main className="ta-center">
        <div className="ta-room-header">
          <div className="ta-header-left">
            <button
              type="button"
              className="ta-icon-btn ta-mobile-menu-btn"
              aria-label={t('room.openSidebar')}
              onClick={onOpenMobileSidebar}
            >
              <IconPanelLeftOutlineRegular size={16} />
            </button>
            <Tooltip label={sidebarCollapsed ? t('room.expandSidebar') : t('room.collapseSidebar')} side="bottom">
              <button
                type="button"
                className={`ta-icon-btn ta-desktop-sidebar-toggle${sidebarCollapsed ? ' ta-active' : ''}`}
                data-testid="ta-toggle-sidebar-btn"
                aria-label={sidebarCollapsed ? t('room.expandSidebar') : t('room.collapseSidebar')}
                aria-pressed={sidebarCollapsed}
                onClick={onToggleSidebar}
              >
                <IconPanelLeftOutlineRegular size={15} />
              </button>
            </Tooltip>
            <div className="ta-header-title-wrap">
              <div className="ta-header-title">{t('nav.title')}</div>
            </div>
          </div>
        </div>
        <div className="ta-empty-room">
          <h3>{t('room.selectTitle')}</h3>
          <p>{t('room.selectDesc')}</p>
          <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />} onClick={onOpenCreateRoom}>
            {t('sidebar.createRoom')}
          </Button>
        </div>
      </main>
    );
  }

  const showHopPill = Boolean(room.circuitBrokenChainId || currentHop >= Math.max(2, maxHops - 2));
  const hopClass = room.circuitBrokenChainId
    ? 'ta-hop-pill ta-broken'
    : currentHop >= Math.max(1, maxHops - 1)
      ? 'ta-hop-pill ta-warn'
      : 'ta-hop-pill';

  const ownerPeerInfo = peerBadgeInfo(room.ownerPeerId, snapshot);

  return (
    <main
      className={`ta-center${isDragOver ? ' ta-center-drag-over' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="ta-room-header">
        <div className="ta-header-left">
          <button
            type="button"
            className="ta-icon-btn ta-mobile-menu-btn"
            aria-label={t('room.openSidebar')}
            onClick={onOpenMobileSidebar}
          >
            <IconPanelLeftOutlineRegular size={16} />
          </button>
          <Tooltip label={sidebarCollapsed ? t('room.expandSidebar') : t('room.collapseSidebar')} side="bottom">
            <button
              type="button"
              className={`ta-icon-btn ta-desktop-sidebar-toggle${sidebarCollapsed ? ' ta-active' : ''}`}
              data-testid="ta-toggle-sidebar-btn"
              aria-label={sidebarCollapsed ? t('room.expandSidebar') : t('room.collapseSidebar')}
              aria-pressed={sidebarCollapsed}
              onClick={onToggleSidebar}
            >
              <IconPanelLeftOutlineRegular size={15} />
            </button>
          </Tooltip>
          <div className="ta-header-title-wrap">
            <div className="ta-header-title">
              <span className="ta-hash">#</span>
              <span>{room.name}</span>
            </div>
            <div className="ta-header-subtitle">
              {formatTemplate(t('room.membersCount'), { count: room.members.length })}
              {' · '}
              {t('common.owner')}: {ownerPeerInfo.machine}
            </div>
          </div>
        </div>
        <div className="ta-header-right">
          {isOwner && !isClosed && (activeInvite || room.members.some((m) => m.isGuest)) && (
            <Tooltip label={t('room.policyTooltip')} side="bottom">
              <button
                type="button"
                className={`ta-policy-pill ta-policy-${room.guestAgentPolicy}`}
                data-testid="ta-guest-policy-select"
                onClick={cyclePolicy}
              >
                {policyLabel(room.guestAgentPolicy)}
              </button>
            </Tooltip>
          )}
          {showHopPill && (
            <Pill className={hopClass}>
              {formatTemplate(t('room.hopStatus'), { hop: currentHop, max: maxHops })}
            </Pill>
          )}
          {isOwner && !isClosed && (
            <Button
              variant="outline"
              size="sm"
              data-testid="ta-invite-btn"
              icon={<IconPlusOutlineRegular size={13} />}
              onClick={() => onOpenInvite(activeInvite ? 'lan' : 'tailnet')}
            >
              {activeInvite ? t('room.inviteLan') : t('room.invite')}
            </Button>
          )}
          {isOwner && !isClosed && (
            <Button
              variant="ghost"
              size="sm"
              data-testid="ta-close-room-btn"
              onClick={onOpenCloseRoom}
            >
              {t('room.closeRoom')}
            </Button>
          )}
          <div className="ta-members-popover-anchor" ref={membersAnchorRef}>
            <Tooltip label={t('room.membersToggle')} side="bottom">
              <button
                type="button"
                className={`ta-drawer-toggle-btn${membersOpen ? ' ta-active' : ''}`}
                data-testid="ta-toggle-members-btn"
                aria-label={t('room.membersToggle')}
                aria-expanded={membersOpen}
                aria-haspopup="dialog"
                onClick={() => setMembersOpen((v) => !v)}
              >
                <IconUsersOutlineRegular size={14} />
                <span>{room.members.length}</span>
              </button>
            </Tooltip>
            <MembersPopover
              open={membersOpen}
              room={room}
              snapshot={snapshot}
              anchorRef={membersAnchorRef}
              t={t}
              onClose={() => setMembersOpen(false)}
              onMention={insertMentionToken}
              onRequestDismatch={onRequestDismatch}
              onKickGuest={onKickGuest}
              onPromoteGuest={onPromoteGuest}
            />
          </div>
          <Tooltip label={t('room.drawerTasks')} side="bottom">
            <button
              type="button"
              className={`ta-drawer-toggle-btn${memberDrawerOpen ? ' ta-active' : ''}`}
              data-testid="ta-open-tasks-tab"
              aria-label={t('room.drawerTasks')}
              aria-pressed={memberDrawerOpen}
              onClick={onToggleDrawer}
            >
              <IconChecklistOutlineRegular size={14} />
              <span>{taskCount}</span>
            </button>
          </Tooltip>
        </div>
      </div>

      {isClosed && (
        <div className="ta-breaker-banner" data-testid="ta-room-closed-banner">
          <IconWarningOutlineRegular size={14} />
          <span>{t('room.closedBanner')}</span>
        </div>
      )}

      {!isClosed && isOwner && activeInvite && inviteSecsLeft > 0 && (
        <div className="ta-invite-banner" data-testid="ta-active-invite-banner">
          <span className="ta-invite-banner-text">
            {formatTemplate(t('room.activeInviteBar'), {
              code: formatSixDigitSpaced(activeInvite.code),
              time: formatDurationMMSS(inviteSecsLeft),
              used: activeInvite.usedCount,
              max: activeInvite.maxGuests,
            })}
          </span>
          <div className="ta-banner-actions">
            <button
              type="button"
              className="ta-mini-btn"
              onClick={() => {
                void writeClipboard(activeInvite.shareLink).then((ok) => {
                  if (ok) onCopied();
                });
              }}
            >
              <IconCopyOutlineRegular size={11} />
              <span>{t('room.copyLink')}</span>
            </button>
            <button
              type="button"
              className="ta-mini-btn ta-danger"
              data-testid="ta-revoke-invite-banner-btn"
              onClick={() => void onRevokeInvite(activeInvite.inviteId).catch(() => {})}
            >
              {t('room.revokeInvite')}
            </button>
          </div>
        </div>
      )}

      {!isClosed && isOwner && roomKnocks.map((knock) => (
        <div key={knock.knockId} className="ta-action-banner" data-testid={`ta-knock-banner-${knock.knockId}`}>
          <span className="ta-action-banner-text">
            {formatTemplate(t('room.knockBanner'), { guest: knock.guestDisplayName, room: room.name })}
          </span>
          <div className="ta-banner-actions">
            <button
              type="button"
              className="ta-mini-btn ta-primary"
              data-testid={`ta-knock-allow-${knock.knockId}`}
              onClick={() => void onApproveKnock(knock.knockId).catch(() => {})}
            >
              {t('room.knockAllow')}
            </button>
            <button
              type="button"
              className="ta-mini-btn ta-danger"
              data-testid={`ta-knock-reject-${knock.knockId}`}
              onClick={() => void onRejectKnock(knock.knockId).catch(() => {})}
            >
              {t('room.knockReject')}
            </button>
          </div>
        </div>
      ))}

      {!isClosed && isOwner && roomApprovals.map((approval) => (
        <div key={approval.approvalId} className="ta-action-banner ta-approval" data-testid={`ta-approval-banner-${approval.approvalId}`}>
          <span className="ta-action-banner-text">
            {formatTemplate(t('room.approvalBanner'), {
              guest: approval.guestDisplayName,
              agent: approval.targetAgentHandle,
              snippet: approval.promptSnippet,
            })}
          </span>
          <div className="ta-banner-actions">
            <button
              type="button"
              className="ta-mini-btn ta-primary"
              data-testid={`ta-approval-run-${approval.approvalId}`}
              onClick={() => void onApproveAgentWake(approval.approvalId).catch(() => {})}
            >
              {t('room.approvalRun')}
            </button>
            <button
              type="button"
              className="ta-mini-btn ta-danger"
              data-testid={`ta-approval-deny-${approval.approvalId}`}
              onClick={() => void onDenyAgentWake(approval.approvalId).catch(() => {})}
            >
              {t('room.approvalDeny')}
            </button>
          </div>
        </div>
      ))}

      {room.circuitBrokenChainId && (
        <div className="ta-breaker-banner">
          <IconWarningOutlineRegular size={14} />
          <span>{t('room.circuitBroken')}</span>
        </div>
      )}

      <div className="ta-feed-wrap">
        <div className="ta-feed" ref={feedRef} onScroll={handleFeedScroll} data-testid="ta-message-feed">
          {loadingMessages && messages.length === 0 && workingAgents.length === 0 ? (
            <div className="ta-empty-room"><p>{t('common.loading')}</p></div>
          ) : messages.length === 0 && workingAgents.length === 0 ? (
            <div className="ta-empty-room">
              <h3>#{room.name}</h3>
              <p>{t('room.empty')}</p>
            </div>
          ) : (
            <>
              {messages.map((msg, idx) => {
                if (msg.senderKind === 'system') {
                  const lower = msg.content.toLowerCase();
                  const isWarnNotice =
                    lower.includes('circuit breaker') ||
                    lower.includes('timed out') ||
                    lower.includes('failed while processing');
                  return (
                    <div key={msg.messageId} className="ta-system-row">
                      <span className="ta-system-line" />
                      <span className={`ta-system-pill${isWarnNotice ? ' ta-warn' : ''}`}>
                        {isWarnNotice && <IconWarningOutlineRegular size={13} />}
                        <span>{msg.content}</span>
                      </span>
                      <span className="ta-system-line" />
                    </div>
                  );
                }

                const prev = messages[idx - 1];
                const grouped = shouldGroupMessage(prev, msg, room);
                const member = resolveMessageMember(msg, room);
                const effectiveMemberId = member?.memberId ?? msg.senderMemberId;
                const effectiveHandle = member?.handle ?? msg.senderHandle;
                const displayName = memberDisplayName(member, msg.senderHandle);
                const devicePeerId = msg.senderDevicePeerId ?? msg.senderPeerId;
                const peerInfo = peerBadgeInfo(devicePeerId, snapshot);
                const deviceName = msg.senderDeviceName || peerInfo.machine;
                const isAgent = msg.senderKind === 'agent';
                const isMultiDeviceHuman = !isAgent && Boolean(member && (member.devicePeerIds?.length ?? 0) > 1);
                const showAgentHopAlert = isAgent && msg.hop >= Math.max(1, msg.maxHops - 1);
                const msgAttachments = msg.attachments ?? [];

                return (
                  <article
                    key={msg.messageId}
                    data-testid={`ta-msg-${msg.seq}`}
                    className={`ta-msg-row${grouped ? '' : ' ta-group-start'}${isAgent ? ' ta-kind-agent' : ''}`}
                  >
                    <div className="ta-msg-gutter">
                      {grouped ? (
                        <span className="ta-hover-time">{formatGutterTime(msg.createdAt)}</span>
                      ) : (
                        <div
                          className={`ta-avatar${isAgent ? ' ta-agent' : ''}`}
                          style={{ background: avatarBackground(effectiveMemberId) }}
                          aria-hidden="true"
                        >
                          {avatarInitials(displayName)}
                        </div>
                      )}
                    </div>
                    <div className="ta-msg-content">
                      {!grouped && (
                        <div className="ta-msg-head">
                          <span className="ta-msg-author">{displayName}</span>
                          {isAgent && <span className="ta-msg-role-label">{t('msg.agent')}</span>}
                          {member?.isGuest && <Tag tone="warning">{t('msg.guest')}</Tag>}
                          <span className="ta-msg-handle">@{effectiveHandle}</span>
                          {isMultiDeviceHuman && (
                            <span className="ta-msg-via">
                              {formatTemplate(t('msg.viaDevice'), { device: deviceName })}
                            </span>
                          )}
                          <span className="ta-msg-time">{formatShortTime(msg.createdAt)}</span>
                          {showAgentHopAlert && (
                            <Tag tone={msg.hop >= msg.maxHops ? 'danger' : 'warning'}>
                              {formatTemplate(t('msg.hopBadge'), { hop: msg.hop, max: msg.maxHops })}
                            </Tag>
                          )}
                        </div>
                      )}
                      {isAgent && msg.trace && msg.trace.steps.length > 0 && (
                        <ChainOfThoughtCard
                          mode="completed"
                          trace={msg.trace}
                          testIdPrefix={`ta-cot-completed-${msg.seq}`}
                          t={t}
                        />
                      )}
                      {msg.content.trim().length > 0 && (
                        <MessageBody
                          content={msg.content}
                          members={room.members}
                          markdownLabels={markdownLabels}
                          onMentionClick={insertMentionToken}
                        />
                      )}
                      {msgAttachments.length > 0 && (
                        <div className="ta-msg-attachments" data-testid={`ta-msg-attachments-${msg.seq}`}>
                          {msgAttachments.map((att) => {
                            const isImg = isPreviewableImageMime(att.mimeType);
                            if (isImg) {
                              const imgUrl = buildAttachmentBlobUrl({
                                roomId: room.roomId,
                                sha256: att.sha256,
                                name: att.name,
                              });
                              const aspectStyle =
                                att.width && att.height
                                  ? { aspectRatio: `${att.width} / ${att.height}` }
                                  : undefined;
                              return (
                                <button
                                  key={att.attachmentId}
                                  type="button"
                                  className="ta-att-image-btn"
                                  data-testid={`ta-att-image-${att.sha256.slice(0, 8)}`}
                                  onClick={() => setLightbox({ attachment: att, url: imgUrl })}
                                >
                                  <img
                                    src={imgUrl}
                                    alt={formatTemplate(t('msg.imagePreviewAlt'), { name: att.name })}
                                    className="ta-att-image-thumb"
                                    loading="lazy"
                                    width={att.width}
                                    height={att.height}
                                    style={aspectStyle}
                                  />
                                </button>
                              );
                            }
                            const dlUrl = buildAttachmentBlobUrl({
                              roomId: room.roomId,
                              sha256: att.sha256,
                              name: att.name,
                              download: true,
                            });
                            return (
                              <div
                                key={att.attachmentId}
                                className="ta-att-file-card"
                                data-testid={`ta-att-file-${att.sha256.slice(0, 8)}`}
                              >
                                <span className="ta-att-file-icon" aria-hidden="true">
                                  <FileGlyph />
                                </span>
                                <div className="ta-att-file-info">
                                  <span className="ta-att-file-name" title={att.name}>{att.name}</span>
                                  <span className="ta-att-file-meta">{formatBytes(att.sizeBytes)}</span>
                                </div>
                                <a
                                  className="ta-att-download-link"
                                  href={dlUrl}
                                  download={att.name}
                                  data-testid={`ta-att-dl-${att.sha256.slice(0, 8)}`}
                                >
                                  <DownloadGlyph />
                                  <span>{t('msg.downloadFile')}</span>
                                </a>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}

              {workingAgents.map((status) => {
                const member = room.members.find((m) => m.memberId === status.agentMemberId);
                const displayName = memberDisplayName(member, status.agentHandle);
                const peerInfo = peerBadgeInfo(status.peerId, snapshot);
                const canStop = !isClosed && !isSelfGuestInRoom && (isOwner || isSameAccountWithAgent(status.peerId));
                const canApprove = !isClosed && !isSelfGuestInRoom && isSameAccountWithAgent(status.peerId);
                const liveTrace: AgentExecutionTrace = status.trace ?? {
                  status: 'running',
                  startedAt: status.startedAt,
                  agentMemberId: status.agentMemberId,
                  agentHandle: status.agentHandle,
                  agentDisplayName: displayName,
                  steps: [
                    {
                      id: 'fallback_running',
                      kind: status.phase && status.phase !== 'thinking' ? 'tool' : 'thinking',
                      title: status.phase && status.phase !== 'thinking' ? status.phase : 'Thinking',
                      status: 'running',
                      startedAt: status.startedAt,
                    },
                  ],
                };
                return (
                  <article
                    key={`live-cot-${status.agentMemberId}`}
                    className="ta-msg-row ta-group-start ta-kind-agent ta-live-cot-row"
                    data-testid={`ta-live-cot-${status.agentHandle}`}
                  >
                    <div className="ta-msg-gutter">
                      <div
                        className="ta-avatar ta-agent"
                        style={{ background: avatarBackground(status.agentMemberId) }}
                        aria-hidden="true"
                      >
                        {avatarInitials(displayName)}
                      </div>
                    </div>
                    <div className="ta-msg-content">
                      <div className="ta-msg-head">
                        <span className="ta-msg-author">{displayName}</span>
                        <span className="ta-msg-role-label">{t('msg.agent')}</span>
                        <span className="ta-msg-handle">@{status.agentHandle}</span>
                        {peerInfo.machine && <span className="ta-msg-via">{peerInfo.machine}</span>}
                      </div>
                      <ChainOfThoughtCard
                        mode="live"
                        trace={liveTrace}
                        phase={status.phase}
                        canStop={canStop}
                        canApprove={canApprove}
                        testIdPrefix="ta-cot-live-card"
                        t={t}
                        onStop={() => onStopAgentTurn(room.roomId, status.agentMemberId, status.agentHandle)}
                        onDecideApproval={(approvalId, decision) =>
                          onDecideToolApproval(room.roomId, status.agentMemberId, approvalId, decision)
                        }
                      />
                    </div>
                  </article>
                );
              })}
            </>
          )}
        </div>

        {showJumpLatest && (
          <div className="ta-jump-latest">
            <Button variant="outline" size="sm" onClick={jumpToLatest}>
              {t('room.jumpLatest')}
            </Button>
          </div>
        )}
      </div>

      <div className="ta-composer-wrap" ref={composerWrapRef}>
        {mentionOptions.flat.length > 0 && (
          <div className="ta-mention-menu" role="listbox" data-testid="ta-mention-menu">
            {mentionOptions.agents.length > 0 && (
              <>
                <div className="ta-mention-group">{t('composer.mentionAgents')}</div>
                {mentionOptions.agents.map((m) => {
                  const flatIdx = mentionOptions.flat.indexOf(m);
                  const peerInfo = peerBadgeInfo(m.peerId, snapshot);
                  return (
                    <button
                      key={m.memberId}
                      type="button"
                      role="option"
                      aria-selected={flatIdx === mentionIdx}
                      className={`ta-mention-option${flatIdx === mentionIdx ? ' ta-selected' : ''}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        applyMentionSelection(m);
                      }}
                    >
                      <span className="ta-mention-option-main">
                        <span className="ta-msg-role-label">{t('msg.agent')}</span>
                        <span className="ta-mention-option-handle">@{m.handle}</span>
                        <span className="ta-mention-option-name">{peerInfo.machine}</span>
                      </span>
                      <span className="ta-mono-muted">{peerInfo.label}</span>
                    </button>
                  );
                })}
              </>
            )}
            {mentionOptions.humans.length > 0 && (
              <>
                <div className="ta-mention-group">{t('composer.mentionHumans')}</div>
                {mentionOptions.humans.map((m) => {
                  const flatIdx = mentionOptions.flat.indexOf(m);
                  const humanInfo = resolveHumanDevicesInfo(m, snapshot);
                  const badgeText = humanInfo.deviceIds.length > 1
                    ? formatTemplate(t('drawer.devicesCount'), { count: humanInfo.deviceIds.length })
                    : humanInfo.primaryLabel;
                  return (
                    <button
                      key={m.memberId}
                      type="button"
                      role="option"
                      aria-selected={flatIdx === mentionIdx}
                      className={`ta-mention-option${flatIdx === mentionIdx ? ' ta-selected' : ''}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        applyMentionSelection(m);
                      }}
                    >
                      <span className="ta-mention-option-main">
                        <span className="ta-msg-role-label">{t('msg.human')}</span>
                        <span className="ta-mention-option-handle">@{m.handle}</span>
                        <span className="ta-mention-option-name">{memberDisplayName(m, m.handle)}</span>
                      </span>
                      <span className="ta-mono-muted">{badgeText}</span>
                    </button>
                  );
                })}
              </>
            )}
          </div>
        )}

        <SlashCommandPalette
          ref={slashPaletteRef}
          open={slashOpen}
          anchorRef={composerCardRef}
          containerRef={composerWrapRef}
          preSlashText={slashTrigger?.preSlashText ?? draft.replace(/@[a-zA-Z0-9_-]+/g, ' ').trim()}
          postSlashQuery={slashTrigger?.postSlashQuery ?? ''}
          playbooks={catalogPlaybooks}
          playbookDetailByName={playbookDetailByName}
          playbookUsage={playbookUsage}
          isGuest={isGuest}
          roomClosed={isClosed}
          locale={uiLocale}
          t={t}
          onLoadPlaybookDetail={onLoadPlaybookDetail}
          onRecordPlaybookUsage={onRecordPlaybookUsage}
          onInsertCommand={handleInsertSlashCommand}
          onDraftTask={onDraftTaskFromSlash}
          onClose={closeSlashPalette}
        />

        <div className={`ta-composer-card${isDragOver ? ' ta-drag-over' : ''}`} ref={composerCardRef}>
          {pendingAttachments.length > 0 && (
            <div className="ta-pending-attachments" data-testid="ta-pending-attachments">
              {pendingAttachments.map((item) => (
                <div
                  key={item.id}
                  className={`ta-pending-chip${item.previewUrl ? ' ta-is-image' : ''}${item.status === 'error' ? ' ta-is-error' : ''}`}
                  data-testid={`ta-pending-att-${item.id}`}
                >
                  {item.previewUrl ? (
                    <img src={item.previewUrl} alt={item.name} className="ta-pending-thumb" />
                  ) : (
                    <span className="ta-pending-file-icon" aria-hidden="true">
                      <FileGlyph />
                    </span>
                  )}
                  <div className="ta-pending-meta">
                    <span className="ta-pending-name" title={item.name}>{item.name}</span>
                    <span className="ta-pending-sub">
                      {item.status === 'uploading'
                        ? t('composer.uploading')
                        : item.status === 'error'
                          ? (item.error ?? t('composer.uploadFailed'))
                          : formatBytes(item.sizeBytes)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ta-pending-remove"
                    aria-label={t('composer.removeAttachment')}
                    onClick={() => removePendingAttachment(item.id)}
                  >
                    <IconCloseOutlineRegular size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="ta-composer-input-row">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="ta-file-input-hidden"
              data-testid="ta-file-input"
              tabIndex={-1}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (picked.length > 0) queueFilesForUpload(picked);
              }}
            />
            <Tooltip label={t('composer.attachTooltip')} side="top">
              <button
                type="button"
                className="ta-attach-btn"
                data-testid="ta-attach-btn"
                aria-label={t('composer.attachAria')}
                disabled={isClosed}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => fileInputRef.current?.click()}
              >
                <IconPlusOutlineRegular size={15} />
              </button>
            </Tooltip>
            <textarea
              ref={textareaRef}
              className="ta-composer-textarea"
              data-testid="ta-composer-input"
              rows={1}
              value={draft}
              disabled={isClosed}
              placeholder={isClosed
                ? t('room.closedBanner')
                : (isDragOver ? t('composer.dropHint') : formatTemplate(t('composer.placeholder'), { room: room.name }))}
              onPaste={handlePaste}
              onChange={(e) => {
                setDraft(e.target.value);
                setCursorPos(e.target.selectionStart ?? e.target.value.length);
              }}
              onClick={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
              }}
              onKeyUp={(e) => {
                setCursorPos(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
              }}
              onKeyDown={handleKeyDown}
            />
            <Button
              variant="primary"
              size="sm"
              data-testid="ta-send-btn"
              disabled={isClosed || sending || hasUploadingAttachment || (draft.trim().length === 0 && readyAttachments.length === 0)}
              onClick={() => void handleSubmit()}
            >
              {t('composer.send')}
            </Button>
          </div>
        </div>
      </div>

      {lightbox && (
        <div
          className="ta-lightbox-backdrop"
          data-testid="ta-image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.attachment.name}
          onClick={() => setLightbox(null)}
        >
          <div className="ta-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <img
              src={lightbox.url}
              alt={lightbox.attachment.name}
              className="ta-lightbox-img"
            />
            <div className="ta-lightbox-bar">
              <div className="ta-lightbox-meta">
                <span className="ta-lightbox-name">{lightbox.attachment.name}</span>
                <span className="ta-lightbox-sub">
                  {lightbox.attachment.width && lightbox.attachment.height
                    ? `${lightbox.attachment.width}×${lightbox.attachment.height} · `
                    : ''}
                  {formatBytes(lightbox.attachment.sizeBytes)}
                </span>
              </div>
              <div className="ta-lightbox-actions">
                <a
                  className="ta-att-download-link"
                  href={buildAttachmentBlobUrl({
                    roomId: room.roomId,
                    sha256: lightbox.attachment.sha256,
                    name: lightbox.attachment.name,
                    download: true,
                  })}
                  download={lightbox.attachment.name}
                  data-testid="ta-lightbox-download"
                >
                  <DownloadGlyph />
                  <span>{t('msg.downloadOriginal')}</span>
                </a>
                <button
                  type="button"
                  className="ta-icon-btn"
                  data-testid="ta-lightbox-close"
                  aria-label={t('lightbox.close')}
                  onClick={() => setLightbox(null)}
                >
                  <IconCloseOutlineRegular size={15} />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
