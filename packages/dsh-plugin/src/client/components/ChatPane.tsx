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
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconEllipsisOutlineRegular,
  IconPlusOutlineRegular,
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
  type RoomAttachmentKind,
  type RoomInviteRecord,
  type RoomKnockRecord,
  type RoomMember,
  type RoomMessage,
  type RoomWakeEpochRecord,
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
  canManageRoomInClient,
  classifyClientAttachmentKind,
  formatBytes,
  formatDurationMMSS,
  formatGutterTime,
  formatMediaDuration,
  formatShortTime,
  formatSixDigitSpaced,
  formatTemplate,
  isPreviewableAudioMime,
  isPreviewableImageMime,
  isPreviewableVideoMime,
  memberDisplayName,
  peerBadgeInfo,
  probeMediaFile,
  resolveHumanDevicesInfo,
  resolveMessageMember,
  shouldGroupMessage,
} from '../utils.ts';
import { ChainOfThoughtCard } from './ChainOfThoughtCard.tsx';
import { LocalContextPopover } from './LocalContextPopover.tsx';
import { MessageBody } from './MessageBody.tsx';
import { RecordCaseLawPopover, type RecordCaseLawDraft } from './RecordCaseLawPopover.tsx';
import { SlashCommandPalette, type SlashPaletteHandle } from './SlashCommandPalette.tsx';
import type { SvgLightboxPayload } from '../markdown/fence-registry.ts';
import { HtmlAttachmentCard } from '../markdown/HtmlAttachmentCard.tsx';
import { isHtmlAttachment } from '../markdown/sandbox-artifact.ts';

interface ChatPaneProps {
  readonly snapshot: TailAgentStateSnapshot | null;
  readonly room: Room | null;
  readonly roomContext: RoomWakeEpochRecord | null;
  readonly ephemeralBoards?: readonly Room[];
  readonly messages: readonly RoomMessage[];
  readonly workingAgents: readonly AgentStatusEvent[];
  readonly loadingMessages: boolean;
  readonly memberDrawerOpen: boolean;
  readonly taskCount: number;
  readonly playbooks: PlaybookListResult | null;
  readonly playbookDetailByName: Readonly<Record<string, PlaybookDetail>>;
  readonly playbookUsage: Readonly<Record<string, number>>;
  readonly isGuest: boolean;
  readonly defaultCaseLawScope?: string;
  readonly insertMentionRequest: { readonly handle: string; readonly seq: number } | null;
  readonly insertDraftTextRequest?: { readonly text: string; readonly nonce: number } | null;
  readonly jumpToMessageRequest?: { readonly roomId: string; readonly seq: number; readonly nonce: number } | null;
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
  readonly onOpenCreateRoom: () => void;
  readonly onOpenRemoveRoom: (room: Room) => void;
  readonly onInspectBoard?: (boardId: string) => void;
  readonly onChangeGuestPolicy: (roomId: string, policy: GuestAgentPolicy) => Promise<void>;
  readonly onRevokeInvite: (inviteId: string) => Promise<void>;
  readonly onApproveKnock: (knockId: string) => Promise<void>;
  readonly onRejectKnock: (knockId: string) => Promise<void>;
  readonly onApproveAgentWake: (approvalId: string) => Promise<void>;
  readonly onDenyAgentWake: (approvalId: string) => Promise<void>;
  readonly onCopied: () => void;
  readonly onSendMessage: (roomId: string, content: string, attachments?: readonly RoomAttachment[]) => Promise<void>;
  readonly onSubmitUiCard?: (input: {
    readonly roomId: string;
    readonly messageId: string;
    readonly cardIndex: number;
    readonly summary: string;
    readonly payloadJson?: string;
  }) => Promise<unknown>;
  readonly onDirectPlanAction?: (input: {
    readonly action: 'execute' | 'cancel';
    readonly planId: string;
    readonly roomId: string;
  }) => Promise<{ readonly summary: string }>;
  readonly onRecordCaseLaw?: (draft: RecordCaseLawDraft) => Promise<void>;
  readonly onResetContext: (roomId: string) => Promise<void>;
  readonly onForkToLocal: (roomId: string) => Promise<void>;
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
  readonly kind: RoomAttachmentKind;
  readonly sizeBytes: number;
  readonly previewUrl: string | null;
  readonly durationSec?: number;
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

function VideoGlyph() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="5" width="14" height="14" rx="2" />
      <polygon points="16 10 22 7 22 17 16 14 16 10" />
    </svg>
  );
}

function AudioGlyph() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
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

function FileAttachmentFallbackCard({
  att,
  dlUrl,
  downloadLabel,
}: {
  readonly att: RoomAttachment;
  readonly dlUrl: string;
  readonly downloadLabel: string;
}) {
  const metaParts = [formatBytes(att.sizeBytes)];
  if (att.durationSec !== undefined && att.durationSec > 0) {
    metaParts.unshift(formatMediaDuration(att.durationSec));
  }
  return (
    <div
      className="ta-att-file-card"
      data-testid={`ta-att-file-${att.sha256.slice(0, 8)}`}
    >
      <span className="ta-att-file-icon" aria-hidden="true">
        {att.kind === 'video' ? <VideoGlyph /> : att.kind === 'audio' ? <AudioGlyph /> : <FileGlyph />}
      </span>
      <div className="ta-att-file-info">
        <span className="ta-att-file-name" title={att.name}>{att.name}</span>
        <span className="ta-att-file-meta">{metaParts.join(' · ')}</span>
      </div>
      <a
        className="ta-att-download-link"
        href={dlUrl}
        download={att.name}
        data-testid={`ta-att-dl-${att.sha256.slice(0, 8)}`}
      >
        <DownloadGlyph />
        <span>{downloadLabel}</span>
      </a>
    </div>
  );
}

function VideoAttachmentCard({
  att,
  mediaUrl,
  dlUrl,
  downloadLabel,
}: {
  readonly att: RoomAttachment;
  readonly mediaUrl: string;
  readonly dlUrl: string;
  readonly downloadLabel: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return <FileAttachmentFallbackCard att={att} dlUrl={dlUrl} downloadLabel={downloadLabel} />;
  }
  const aspectStyle =
    att.width && att.height ? { aspectRatio: `${att.width} / ${att.height}` } : undefined;
  const metaParts: string[] = [];
  if (att.durationSec !== undefined && att.durationSec > 0) {
    metaParts.push(formatMediaDuration(att.durationSec));
  }
  metaParts.push(formatBytes(att.sizeBytes));
  return (
    <div
      className="ta-att-video-card"
      data-testid={`ta-att-video-${att.sha256.slice(0, 8)}`}
    >
      <video
        className="ta-att-video-player"
        src={mediaUrl}
        controls
        playsInline
        preload="metadata"
        style={aspectStyle}
        onError={() => setFailed(true)}
      />
      <div className="ta-att-media-footer">
        <span className="ta-att-file-name" title={att.name}>{att.name}</span>
        <span className="ta-att-file-meta">{metaParts.join(' · ')}</span>
        <a
          className="ta-att-download-link"
          href={dlUrl}
          download={att.name}
          data-testid={`ta-att-dl-${att.sha256.slice(0, 8)}`}
        >
          <DownloadGlyph />
          <span>{downloadLabel}</span>
        </a>
      </div>
    </div>
  );
}

function AudioAttachmentCard({
  att,
  mediaUrl,
  dlUrl,
  downloadLabel,
}: {
  readonly att: RoomAttachment;
  readonly mediaUrl: string;
  readonly dlUrl: string;
  readonly downloadLabel: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return <FileAttachmentFallbackCard att={att} dlUrl={dlUrl} downloadLabel={downloadLabel} />;
  }
  const metaParts: string[] = [];
  if (att.durationSec !== undefined && att.durationSec > 0) {
    metaParts.push(formatMediaDuration(att.durationSec));
  }
  metaParts.push(formatBytes(att.sizeBytes));
  return (
    <div
      className="ta-att-audio-card"
      data-testid={`ta-att-audio-${att.sha256.slice(0, 8)}`}
    >
      <div className="ta-att-audio-head">
        <span className="ta-att-file-icon" aria-hidden="true">
          <AudioGlyph />
        </span>
        <div className="ta-att-file-info">
          <span className="ta-att-file-name" title={att.name}>{att.name}</span>
          <span className="ta-att-file-meta">{metaParts.join(' · ')}</span>
        </div>
        <a
          className="ta-att-download-link"
          href={dlUrl}
          download={att.name}
          data-testid={`ta-att-dl-${att.sha256.slice(0, 8)}`}
        >
          <DownloadGlyph />
          <span>{downloadLabel}</span>
        </a>
      </div>
      <audio
        className="ta-att-audio-player"
        src={mediaUrl}
        controls
        preload="metadata"
        onError={() => setFailed(true)}
      />
    </div>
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
  roomContext,
  ephemeralBoards = [],
  messages,
  workingAgents,
  loadingMessages,
  memberDrawerOpen: _memberDrawerOpen,
  taskCount: _taskCount,
  playbooks,
  playbookDetailByName,
  playbookUsage,
  isGuest,
  defaultCaseLawScope = 'global',
  insertMentionRequest,
  insertDraftTextRequest,
  jumpToMessageRequest,
  t,
  onLoadPlaybookDetail,
  onRecordPlaybookUsage,
  onDraftTaskFromSlash,
  onOpenCreateRoom,
  onOpenRemoveRoom,
  onInspectBoard,
  onChangeGuestPolicy,
  onRevokeInvite,
  onApproveKnock,
  onRejectKnock,
  onApproveAgentWake,
  onDenyAgentWake,
  onCopied,
  onSendMessage,
  onSubmitUiCard,
  onDirectPlanAction,
  onRecordCaseLaw,
  onResetContext,
  onForkToLocal,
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
  const [contextOpen, setContextOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pendingAttachments, setPendingAttachments] = useState<readonly PendingAttachment[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [lightbox, setLightbox] = useState<{ readonly attachment: RoomAttachment; readonly url: string } | null>(null);
  const [svgLightbox, setSvgLightbox] = useState<SvgLightboxPayload | null>(null);
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const [caseLawTargetMsgId, setCaseLawTargetMsgId] = useState<string | null>(null);
  const uiLocale: 'zh' | 'en' = t('pb.badgeReadOnly') === 'main 只读' ? 'zh' : 'en';

  useEffect(() => {
    if (!insertDraftTextRequest?.text) return;
    setDraft((prev) => {
      const prefix = prev.trim() ? `${prev.trimEnd()} ` : '';
      return `${prefix}${insertDraftTextRequest.text}`;
    });
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  }, [insertDraftTextRequest?.nonce, insertDraftTextRequest?.text]);

  useEffect(() => {
    if (!jumpToMessageRequest || !room || jumpToMessageRequest.roomId !== room.roomId) return;
    const seq = jumpToMessageRequest.seq;
    setHighlightedSeq(seq);
    const raf = window.requestAnimationFrame(() => {
      const targetEl = feedRef.current?.querySelector(`[data-testid="ta-msg-${seq}"]`);
      if (targetEl instanceof HTMLElement) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    const timer = window.setTimeout(() => {
      setHighlightedSeq((prev) => (prev === seq ? null : prev));
    }, 2400);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [jumpToMessageRequest, room?.roomId, messages.length]);

  const feedRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerWrapRef = useRef<HTMLDivElement>(null);
  const composerCardRef = useRef<HTMLDivElement>(null);
  const slashPaletteRef = useRef<SlashPaletteHandle>(null);
  const contextAnchorRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);
  const pendingSeqRef = useRef(0);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const stickBottomRef = useRef(true);
  const lastRoomIdRef = useRef<string | null>(null);
  const composingRef = useRef(false);

  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  useEffect(() => {
    if (!lightbox && !svgLightbox) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLightbox(null);
        setSvgLightbox(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [lightbox, svgLightbox]);

  const isClosed = Boolean(room && room.closedAt !== null);

  const uploadPendingEntry = useCallback((localId: string, normalizedFile: File, initialKind: RoomAttachmentKind) => {
    void (async () => {
      try {
        const probed = await probeMediaFile(normalizedFile);
        if (probed?.posterDataUrl || probed?.durationSec !== undefined) {
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.id === localId
                ? {
                    ...item,
                    ...(probed.posterDataUrl && !item.previewUrl ? { previewUrl: probed.posterDataUrl } : {}),
                    ...(probed.durationSec !== undefined ? { durationSec: probed.durationSec } : {}),
                  }
                : item,
            ),
          );
        }
        const uploaded = await uploadAttachment(normalizedFile, {
          ...(probed?.width !== undefined ? { width: probed.width } : {}),
          ...(probed?.height !== undefined ? { height: probed.height } : {}),
          ...(probed?.durationSec !== undefined ? { durationSec: probed.durationSec } : {}),
        });
        setPendingAttachments((prev) =>
          prev.map((item) =>
            item.id === localId
              ? {
                  ...item,
                  status: 'ready',
                  attachment: uploaded,
                  mimeType: uploaded.mimeType,
                  kind: uploaded.kind ?? initialKind,
                  sizeBytes: uploaded.sizeBytes,
                  ...(uploaded.durationSec !== undefined
                    ? { durationSec: uploaded.durationSec }
                    : probed?.durationSec !== undefined
                      ? { durationSec: probed.durationSec }
                      : {}),
                }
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
  }, [t]);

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
      const kind = classifyClientAttachmentKind(normalizedFile.type, fileName);
      const previewUrl =
        kind === 'image' && (isPreviewableImageMime(normalizedFile.type) || /\.(?:png|jpe?g|webp|gif)$/i.test(fileName))
          ? URL.createObjectURL(normalizedFile)
          : null;
      if (previewUrl) objectUrlsRef.current.add(previewUrl);

      const entry: PendingAttachment = {
        id: localId,
        file: normalizedFile,
        name: fileName,
        mimeType: normalizedFile.type || 'application/octet-stream',
        kind,
        sizeBytes: normalizedFile.size,
        previewUrl,
        status: 'uploading',
      };
      setPendingAttachments((prev) => [...prev, entry]);
      uploadPendingEntry(localId, normalizedFile, kind);
    }
  }, [room, isClosed, uploadPendingEntry]);

  const retryPendingAttachment = useCallback((id: string) => {
    const target = pendingAttachments.find((item) => item.id === id);
    if (!target || target.status !== 'error') return;
    setPendingAttachments((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const { error: _clearedError, ...rest } = item;
        return { ...rest, status: 'uploading' };
      }),
    );
    uploadPendingEntry(target.id, target.file, target.kind);
  }, [pendingAttachments, uploadPendingEntry]);

  const removePendingAttachment = useCallback((id: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl && target.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(target.previewUrl);
        objectUrlsRef.current.delete(target.previewUrl);
      }
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!room || isClosed) return;
    const extracted: File[] = [];
    const seenKeys = new Set<string>();
    const addUnique = (f: File | null) => {
      if (!f) return;
      const key = `${f.name}|${f.size}|${f.type}|${f.lastModified}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      extracted.push(f);
    };
    for (const item of Array.from(e.clipboardData?.items ?? [])) {
      if (item.kind === 'file') {
        addUnique(item.getAsFile());
      }
    }
    if (extracted.length === 0 && e.clipboardData?.files?.length) {
      for (const f of Array.from(e.clipboardData.files)) {
        addUnique(f);
      }
    }
    if (extracted.length > 0) {
      e.preventDefault();
      queueFilesForUpload(extracted);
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

  // Auto-resize composer textarea cleanly with deterministic single-line H=32px.
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = '32px';
    if (draft.length > 0 && ta.scrollHeight > 34) {
      ta.style.height = `${Math.min(160, ta.scrollHeight)}px`;
    }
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
    setContextOpen(false);
    setSlashForceOpen(false);
    setSlashDismissedKey(null);
    setLightbox(null);
    setSvgLightbox(null);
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
  const canManage = Boolean(room && canManageRoomInClient(room, snapshot));
  const isSelfGuestInRoom = Boolean(
    room && snapshot && room.members.some((m) => m.peerId === snapshot.self.peerId && m.isGuest),
  );
  const handleSendCardReply = useCallback(
    async (replyContent: string) => {
      if (!room || isClosed) return;
      await onSendMessage(room.roomId, replyContent);
      stickBottomRef.current = true;
    },
    [room, isClosed, onSendMessage],
  );

  const isMessageSameAccountSender = useCallback(
    (msg: RoomMessage, member: RoomMember | undefined): boolean => {
      if (member?.isGuest) return false;
      if (!snapshot) return true;
      const senderPeer = msg.senderDevicePeerId ?? msg.senderPeerId;
      if (senderPeer === snapshot.self.peerId || msg.senderPeerId === snapshot.self.peerId) {
        return true;
      }
      const peer = snapshot.peers.find(
        (p) => p.peerId === senderPeer || p.peerId === msg.senderPeerId,
      );
      return Boolean(peer && peer.sameAccount);
    },
    [snapshot],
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
      if (content.toLowerCase() === '/reset' && attachmentsToSend.length === 0) {
        await onResetContext(room.roomId);
      } else {
        await onSendMessage(
          room.roomId,
          content,
          attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
        );
      }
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
  }, [room, sending, hasUploadingAttachment, draft, readyAttachments, pendingAttachments, onResetContext, onSendMessage]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;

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
        if (draft.trim().toLowerCase() === '/reset' && readyAttachments.length === 0) {
          e.preventDefault();
          void handleSubmit();
          return;
        }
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
          <div className="ta-room-header-inner">
            <div className="ta-header-left">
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
        {svgLightbox && (
        <div
          className="ta-lightbox-backdrop"
          data-testid="ta-svg-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={svgLightbox.title}
          onClick={() => setSvgLightbox(null)}
        >
          <div className="ta-lightbox-card ta-svg-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div
              className="ta-svg-lightbox-stage"
              dangerouslySetInnerHTML={{ __html: svgLightbox.svgMarkup }}
            />
            <div className="ta-lightbox-bar">
              <div className="ta-lightbox-meta">
                <span className="ta-lightbox-name">{svgLightbox.title}</span>
              </div>
              <div className="ta-lightbox-actions">
                <button
                  type="button"
                  className="ta-icon-btn"
                  aria-label={t('lightbox.close')}
                  onClick={() => setSvgLightbox(null)}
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

  const showCircuitBrokenPill = Boolean(room.circuitBrokenChainId);
  const canCyclePolicy = Boolean(
    isOwner && !isClosed && (activeInvite || room.members.some((m) => m.isGuest)),
  );

  return (
    <main
      className={`ta-center${isDragOver ? ' ta-center-drag-over' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="ta-room-header">
        <div className="ta-room-header-inner">
          <div className="ta-header-left">
            <div className="ta-header-title">
              {room.roomKind !== 'primary' && <span className="ta-hash">#</span>}
              <span>{room.name}</span>
            </div>
            <div className="ta-members-popover-anchor" ref={contextAnchorRef}>
              <Tooltip label={t('room.moreActions')} side="bottom">
                <button
                  type="button"
                  className={`ta-room-more-btn${contextOpen ? ' ta-active' : ''}`}
                  data-testid="ta-room-more-btn"
                  aria-label={t('room.moreActions')}
                  aria-expanded={contextOpen}
                  aria-haspopup="dialog"
                  onClick={() => setContextOpen((v) => !v)}
                >
                  <IconEllipsisOutlineRegular size={16} />
                </button>
              </Tooltip>
              <LocalContextPopover
                open={contextOpen}
                room={room}
                context={roomContext}
                anchorRef={contextAnchorRef}
                canCycleGuestPolicy={canCyclePolicy}
                guestPolicyLabel={policyLabel(room.guestAgentPolicy)}
                canManageRoom={canManage}
                ephemeralBoards={ephemeralBoards}
                t={t}
                onClose={() => setContextOpen(false)}
                onResetContext={onResetContext}
                onForkToLocal={onForkToLocal}
                onCycleGuestPolicy={cyclePolicy}
                onOpenRemoveRoom={() => onOpenRemoveRoom(room)}
                {...(onInspectBoard ? { onInspectBoard } : {})}
              />
            </div>
            {showCircuitBrokenPill && (
              <Pill className="ta-hop-pill ta-broken">
                {formatTemplate(t('room.hopStatus'), { hop: currentHop, max: maxHops })}
              </Pill>
            )}
          </div>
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
          <div className="ta-feed-inner">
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
                const sameAccountSender = isMessageSameAccountSender(msg, member);

                return (
                  <article
                    key={msg.messageId}
                    data-testid={`ta-msg-${msg.seq}`}
                    className={`ta-msg-row${grouped ? '' : ' ta-group-start'}${isAgent ? ' ta-kind-agent' : ''}${highlightedSeq === msg.seq ? ' ta-msg-highlighted' : ''}`}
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
                          {!isGuest && onRecordCaseLaw && msg.content.trim().length > 0 && (
                            <button
                              type="button"
                              className="ta-msg-caselaw-btn"
                              data-testid={`ta-msg-caselaw-btn-${msg.seq}`}
                              onClick={() =>
                                setCaseLawTargetMsgId((prev) => (prev === msg.messageId ? null : msg.messageId))
                              }
                            >
                              {t('caseLaw.recordAction')}
                            </button>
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
                          messageId={msg.messageId}
                          roomId={room.roomId}
                          senderHandle={effectiveHandle}
                          isSameAccountSender={sameAccountSender}
                          members={room.members}
                          uiCardSubmissions={snapshot?.uiCardSubmissionsByRoom?.[room.roomId] ?? []}
                          markdownLabels={markdownLabels}
                          t={t}
                          onMentionClick={insertMentionToken}
                          {...(!isClosed ? { onSendReply: handleSendCardReply } : {})}
                          {...(!isClosed && onSubmitUiCard ? { onSubmitUiCard } : {})}
                          {...(!isClosed && onDirectPlanAction ? { onDirectPlanAction } : {})}
                          onCopied={onCopied}
                          onOpenSvgLightbox={setSvgLightbox}
                        />
                      )}
                      {caseLawTargetMsgId === msg.messageId && onRecordCaseLaw && (() => {
                        const prevHuman = messages
                          .slice(0, idx)
                          .reverse()
                          .find((m) => m.senderKind === 'human');
                        const prevClean = prevHuman?.content.replace(/```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim() ?? '';
                        const msgClean = msg.content.replace(/```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim();
                        return (
                          <RecordCaseLawPopover
                            initialDraft={{
                              scope: defaultCaseLawScope,
                              trigger: (prevClean || msgClean).slice(0, 120) || `#${msg.seq}`,
                              wrongMove: t('caseLaw.defaultWrongMove'),
                              ruling: msgClean.slice(0, 160) || t('caseLaw.defaultWrongMove'),
                              evidence: `room:${room.roomId}#${msg.seq} (@${effectiveHandle})`,
                            }}
                            t={t}
                            onCancel={() => setCaseLawTargetMsgId(null)}
                            onSubmit={async (draft) => {
                              await onRecordCaseLaw(draft);
                              setCaseLawTargetMsgId(null);
                            }}
                          />
                        );
                      })()}
                      {msgAttachments.length > 0 && (
                        <div className="ta-msg-attachments" data-testid={`ta-msg-attachments-${msg.seq}`}>
                          {msgAttachments.map((att) => {
                            const attKind = classifyClientAttachmentKind(att.mimeType, att.name, att.kind);
                            const mediaUrl = buildAttachmentBlobUrl({
                              roomId: room.roomId,
                              sha256: att.sha256,
                              name: att.name,
                            });
                            const dlUrl = buildAttachmentBlobUrl({
                              roomId: room.roomId,
                              sha256: att.sha256,
                              name: att.name,
                              download: true,
                            });

                            if (attKind === 'image' && isPreviewableImageMime(att.mimeType)) {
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
                                  onClick={() => setLightbox({ attachment: att, url: mediaUrl })}
                                >
                                  <img
                                    src={mediaUrl}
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

                            if (attKind === 'video' && isPreviewableVideoMime(att.mimeType)) {
                              return (
                                <VideoAttachmentCard
                                  key={att.attachmentId}
                                  att={att}
                                  mediaUrl={mediaUrl}
                                  dlUrl={dlUrl}
                                  downloadLabel={t('msg.downloadFile')}
                                />
                              );
                            }

                            if (attKind === 'audio' && isPreviewableAudioMime(att.mimeType)) {
                              return (
                                <AudioAttachmentCard
                                  key={att.attachmentId}
                                  att={att}
                                  mediaUrl={mediaUrl}
                                  dlUrl={dlUrl}
                                  downloadLabel={t('msg.downloadFile')}
                                />
                              );
                            }

                            if (isHtmlAttachment(att)) {
                              return (
                                <HtmlAttachmentCard
                                  key={att.attachmentId}
                                  att={att}
                                  mediaUrl={mediaUrl}
                                  dlUrl={dlUrl}
                                  isSameAccountSender={sameAccountSender}
                                  markdownLabels={markdownLabels}
                                  t={t}
                                  onCopied={onCopied}
                                  fallback={
                                    <FileAttachmentFallbackCard
                                      att={att}
                                      dlUrl={dlUrl}
                                      downloadLabel={t('msg.downloadFile')}
                                    />
                                  }
                                />
                              );
                            }

                            return (
                              <FileAttachmentFallbackCard
                                key={att.attachmentId}
                                att={att}
                                dlUrl={dlUrl}
                                downloadLabel={t('msg.downloadFile')}
                              />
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
              {pendingAttachments.map((item) => {
                const subParts: string[] = [];
                if (item.status === 'uploading') {
                  subParts.push(t('composer.uploading'));
                } else if (item.status === 'error') {
                  subParts.push(item.error ?? t('composer.uploadFailed'));
                } else {
                  if (item.durationSec !== undefined && item.durationSec > 0) {
                    subParts.push(formatMediaDuration(item.durationSec));
                  }
                  subParts.push(formatBytes(item.sizeBytes));
                }
                const hasVisualThumb = Boolean(item.previewUrl);
                return (
                  <div
                    key={item.id}
                    className={`ta-pending-chip${hasVisualThumb ? ' ta-is-image' : ''}${item.status === 'error' ? ' ta-is-error' : ''}`}
                    data-testid={`ta-pending-att-${item.id}`}
                    data-kind={item.kind}
                  >
                    {item.previewUrl ? (
                      <div className="ta-pending-thumb-wrap">
                        <img src={item.previewUrl} alt={item.name} className="ta-pending-thumb" />
                        {item.kind === 'video' && item.durationSec !== undefined && item.durationSec > 0 && (
                          <span className="ta-pending-duration-badge">{formatMediaDuration(item.durationSec)}</span>
                        )}
                      </div>
                    ) : (
                      <span className="ta-pending-file-icon" aria-hidden="true">
                        {item.kind === 'video' ? <VideoGlyph /> : item.kind === 'audio' ? <AudioGlyph /> : <FileGlyph />}
                      </span>
                    )}
                    <div className="ta-pending-meta">
                      <span className="ta-pending-name" title={item.name}>{item.name}</span>
                      <span className="ta-pending-sub">{subParts.join(' · ')}</span>
                    </div>
                    {item.status === 'error' && (
                      <button
                        type="button"
                        className="ta-pending-retry"
                        onClick={() => retryPendingAttachment(item.id)}
                      >
                        {t('composer.retryUpload')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="ta-pending-remove"
                      aria-label={t('composer.removeAttachment')}
                      onClick={() => removePendingAttachment(item.id)}
                    >
                      <IconCloseOutlineRegular size={11} />
                    </button>
                  </div>
                );
              })}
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
                : (isDragOver
                    ? t('composer.dropHint')
                    : (room.roomKind === 'primary'
                        ? t('composer.primaryPlaceholder')
                        : formatTemplate(t('composer.placeholder'), { room: room.name })))}
              onPaste={handlePaste}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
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
              className="ta-composer-send-btn"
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
      {svgLightbox && (
        <div
          className="ta-lightbox-backdrop"
          data-testid="ta-svg-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={svgLightbox.title}
          onClick={() => setSvgLightbox(null)}
        >
          <div className="ta-lightbox-card ta-svg-lightbox-card" onClick={(e) => e.stopPropagation()}>
            <div
              className="ta-svg-lightbox-stage"
              dangerouslySetInnerHTML={{ __html: svgLightbox.svgMarkup }}
            />
            <div className="ta-lightbox-bar">
              <div className="ta-lightbox-meta">
                <span className="ta-lightbox-name">{svgLightbox.title}</span>
              </div>
              <div className="ta-lightbox-actions">
                <button
                  type="button"
                  className="ta-icon-btn"
                  aria-label={t('lightbox.close')}
                  onClick={() => setSvgLightbox(null)}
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
