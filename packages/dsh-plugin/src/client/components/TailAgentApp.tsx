import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  IconInfoOutlineRegular,
  IconSettingsOutlineRegular,
  IconUsersOutlineRegular,
  IconWarningOutlineRegular,
  Toast,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client';
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {
  AgentToolApprovalDecision,
  GuestAgentPolicy,
  NodeAgentSettings,
  Room,
  RoomAttachment,
  TaskPlanStepStatus,
} from '../../shared/api.ts';
import type { ParsedMermaidGraph, ParsedMermaidNode } from '../../shared/playbook-mermaid.ts';
import { buildSlashDraftSpec, type SlashPlaybookEntry } from '../../shared/slash-catalog.ts';
import type { TailAgentClientState, TailAgentClientStore } from '../store.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import { canManageRoomInClient, formatTemplate, isRoomGuestOnSelf, resolveActiveRoom } from '../utils.ts';
import { ChatPane } from './ChatPane.tsx';
import {
  BindWorkspaceModal,
  CreateRoomModal,
  DismatchModal,
  EditProfileModal,
  InvitePeersModal,
  JoinLanRoomModal,
  PairingModal,
  RemoveRoomModal,
  type RoomPeerSelection,
} from './Modals.tsx';
import {
  aggregateNeedsYouItems,
  dispatchNeedsYouNotifications,
  readDesktopNotificationEnabled,
  type NeedsYouItem,
  type NotificationDispatcherState,
} from '../studio/needs-you.ts';
import { buildStudioCommandIndex, type CommandPaletteItem } from '../studio/command-search.ts';
import { CommandPaletteModal } from './CommandPaletteModal.tsx';
import { RecordCaseLawPopover, type RecordCaseLawDraft } from './RecordCaseLawPopover.tsx';
import { RightFloatingRail } from './RightFloatingRail.tsx';
import { SettingsView } from './SettingsView.tsx';
import { TaskPoolDetailModal, type TaskPoolInspectTarget } from './TaskPoolDetailModal.tsx';

export interface TailAgentMainInjected {
  readonly store: TailAgentClientStore;
  readonly onOpenLocalSession?: (sessionId: string) => boolean;
  readonly hooks: {
    readonly tailagent: TailAgentClientStore['observable'];
  };
}

type TailAgentAppProps =
  PropsRuntime<'main'>
  & PropsLocale<'tailagent'>
  & {
    readonly store: TailAgentClientStore;
    readonly onOpenLocalSession?: (sessionId: string) => boolean;
    readonly useTailagent: SnapshotSelectorHook<TailAgentClientState>;
  };

export function TailAgentApp({
  usePanelInfo,
  useTailagent,
  store,
  onOpenLocalSession: _onOpenLocalSession,
  t: rawT,
}: TailAgentAppProps) {
  const t = useCallback(
    (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => {
      const translated = rawT(key);
      return vars ? formatTemplate(translated, vars) : translated;
    },
    [rawT],
  );

  const isActive = usePanelInfo((info) => info.activePanelId === 'tailagent');
  useEffect(() => {
    store.setPanelActive(isActive);
    return () => store.setPanelActive(false);
  }, [isActive, store]);

  const state = useTailagent((s) => s);
  const activeRoom = resolveActiveRoom(state.snapshot, state.selectedRoomId);
  const messages = activeRoom ? (state.messagesByRoom[activeRoom.roomId] ?? []) : [];
  const roomWorkspaces = activeRoom ? (state.snapshot?.roomWorkspaces?.[activeRoom.roomId] ?? []) : [];
  const roomTasks = activeRoom ? (state.snapshot?.tasksByRoom?.[activeRoom.roomId] ?? []) : [];
  const selectedTaskId = activeRoom ? (state.selectedTaskIdByRoom[activeRoom.roomId] ?? null) : null;

  const [createRoomOpen, setCreateRoomOpen] = useState(false);
  const [bindWsOpen, setBindWsOpen] = useState(false);
  const [joinLanOpen, setJoinLanOpen] = useState(false);
  const [inviteModal, setInviteModal] = useState<{ open: boolean; tab: 'tailnet' | 'lan' }>({ open: false, tab: 'tailnet' });
  const [removeRoomTarget, setRemoveRoomTarget] = useState<Room | null>(null);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [pairingModal, setPairingModal] = useState<{ open: boolean; tab: 'lan' | 'tailnet'; endpoint: string }>({
    open: false,
    tab: 'lan',
    endpoint: '',
  });
  const [dismatchTarget, setDismatchTarget] = useState<{ peerId: string; name: string } | null>(null);
  const [mentionReq, setMentionReq] = useState<{ handle: string; seq: number } | null>(null);
  const [insertDraftTextReq, setInsertDraftTextReq] = useState<{ text: string; nonce: number } | null>(null);
  const [jumpToMessageReq, setJumpToMessageReq] = useState<{ roomId: string; seq: number; nonce: number } | null>(null);
  const [inspectTarget, setInspectTarget] = useState<TaskPoolInspectTarget | null>(null);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [quickCaseLawOpen, setQuickCaseLawOpen] = useState(false);
  const [settingsFocusSection, setSettingsFocusSection] = useState<'caselaw' | 'watches' | null>(null);
  const [needsYouTick, setNeedsYouTick] = useState(() => Date.now());
  const [uiCardSyncTick, setUiCardSyncTick] = useState(0);
  const notifyStateRef = useRef<NotificationDispatcherState>({ initialized: false, notifiedIds: new Set() });

  useEffect(() => {
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCmdkOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNeedsYouTick(Date.now()), 15_000);
    const onUiCardChanged = () => setUiCardSyncTick((n) => n + 1);
    window.addEventListener('tailagent:uicard-submitted', onUiCardChanged);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('tailagent:uicard-submitted', onUiCardChanged);
    };
  }, []);

  const needsYouItems = useMemo<readonly NeedsYouItem[]>(() => {
    void uiCardSyncTick;
    return aggregateNeedsYouItems({
      snapshot: state.snapshot,
      messagesByRoom: state.messagesByRoom,
      agentStatusesByRoom: state.agentStatusesByRoom,
      nowMs: needsYouTick,
    });
  }, [state.snapshot, state.messagesByRoom, state.agentStatusesByRoom, needsYouTick, uiCardSyncTick]);

  useEffect(() => {
    dispatchNeedsYouNotifications({
      items: needsYouItems,
      enabled: readDesktopNotificationEnabled(),
      state: notifyStateRef.current,
    });
  }, [needsYouItems]);

  const handleJumpToMessage = useCallback((roomId: string, seq: number) => {
    store.selectRoom(roomId);
    store.setActiveView('rooms');
    setJumpToMessageReq((prev) => ({ roomId, seq, nonce: (prev?.nonce ?? 0) + 1 }));
  }, [store]);

  const handleSelectPlanTask = useCallback((roomId: string, taskId: string) => {
    store.selectRoom(roomId);
    store.selectTask(roomId, taskId);
    store.openRightDrawer();
    store.setActiveView('rooms');
  }, [store]);

  const defaultCaseLawScope = useMemo(() => {
    const defaultBinding = roomWorkspaces.find((b) => b.isDefault) ?? roomWorkspaces[0];
    if (!defaultBinding) return 'global';
    const clean = defaultBinding.projectName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return clean || 'global';
  }, [roomWorkspaces]);

  const handleRecordCaseLaw = useCallback(async (draft: RecordCaseLawDraft) => {
    const rec = await store.recordCaseLaw(draft);
    store.showToast(formatTemplate(t('caseLaw.toastRecorded'), { id: rec.id }), 'success');
  }, [store, t]);

  const handleSyncAssetsNow = useCallback(async () => {
    try {
      const status = await store.syncAssetsNow();
      store.showToast(
        formatTemplate(t('assetSync.toastSynced'), { summary: status.lastSyncSummary ?? 'ok' }),
        'success',
      );
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store, t]);

  const commandItems = useMemo(
    () =>
      buildStudioCommandIndex({
        snapshot: state.snapshot,
        playbooks: state.playbooks,
        messagesByRoom: state.messagesByRoom,
        labels: {
          actionNewTask: t('cmdk.actionNewTask'),
          actionRecordCase: t('cmdk.actionRecordCase'),
          actionNewWatch: t('cmdk.actionNewWatch'),
          actionSyncAssets: t('cmdk.actionSyncAssets'),
          actionOpenSettings: t('cmdk.actionOpenSettings'),
          promoBadge: t('settings.ctxOrchPromoTag'),
          quickActionBadge: t('cmdk.quickActionBadge'),
        },
      }),
    [state.snapshot, state.playbooks, state.messagesByRoom, t],
  );

  const handleSelectCommandItem = useCallback((item: CommandPaletteItem) => {
    setCmdkOpen(false);
    const payload = item.payload;
    if (payload.kind === 'local_pool') {
      setInspectTarget({ kind: 'local', entry: payload.entry });
      return;
    }
    if (payload.kind === 'remote_pool') {
      setInspectTarget({ kind: 'remote', projection: payload.projection });
      return;
    }
    if (payload.kind === 'room_task') {
      const ws = payload.task.workspaceId
        ? state.snapshot?.workspaces.find((w) => w.workspaceId === payload.task.workspaceId)
        : undefined;
      setInspectTarget({
        kind: 'room_task',
        task: payload.task,
        ...(ws ? { workDirLabel: ws.path, branch: ws.branch } : {}),
      });
      return;
    }
    if (payload.kind === 'plan') {
      if (payload.plan.roomId) {
        store.selectRoom(payload.plan.roomId);
      }
      store.setActiveView('rooms');
      return;
    }
    if (payload.kind === 'case_law') {
      setSettingsFocusSection('caselaw');
      store.setSettingsTab('workspace');
      store.setActiveView('settings');
      return;
    }
    if (payload.kind === 'watch') {
      setSettingsFocusSection('watches');
      store.setSettingsTab('workspace');
      store.setActiveView('settings');
      return;
    }
    if (payload.kind === 'artifact') {
      handleJumpToMessage(payload.roomId, payload.messageSeq);
      return;
    }
    if (payload.kind === 'skill') {
      store.setActiveView('rooms');
      setInsertDraftTextReq((prev) => ({ text: `/${payload.slug} `, nonce: (prev?.nonce ?? 0) + 1 }));
      return;
    }
    if (payload.kind === 'action') {
      if (payload.actionId === 'open_settings') {
        store.setActiveView('settings');
      } else if (payload.actionId === 'sync_assets') {
        void handleSyncAssetsNow();
      } else if (payload.actionId === 'new_watch') {
        setSettingsFocusSection('watches');
        store.setSettingsTab('workspace');
        store.setActiveView('settings');
      } else if (payload.actionId === 'record_case_law') {
        setQuickCaseLawOpen(true);
      } else if (payload.actionId === 'new_task') {
        store.setActiveView('rooms');
        setInsertDraftTextReq((prev) => ({ text: '/feature-delivery ', nonce: (prev?.nonce ?? 0) + 1 }));
      }
    }
  }, [state.snapshot, store, handleJumpToMessage, handleSyncAssetsNow]);

  const handleOpenWatchAlert = useCallback((item: Extract<NeedsYouItem, { readonly kind: 'watch_alert' }>) => {
    setSettingsFocusSection('watches');
    store.setSettingsTab('workspace');
    store.setActiveView('settings');
    void store.resolveStudioWatchAlert(item.alertId).catch(() => {});
  }, [store]);

  const handleOpenNeedsYouTask = useCallback((item: Extract<NeedsYouItem, { readonly kind: 'task_stale' | 'task_blocked' }>) => {
    const snap = state.snapshot;
    if (!snap) return;
    if (item.source === 'local_pool') {
      const entry = snap.localTaskPool.find((e) => e.taskId === item.taskId);
      if (entry) {
        setInspectTarget({ kind: 'local', entry });
        return;
      }
    }
    if (item.source === 'remote_pool') {
      const proj = snap.remoteTaskProjections.find(
        (p) => p.taskId === item.taskId && (!item.peerId || p.ownerPeerId === item.peerId),
      );
      if (proj) {
        setInspectTarget({ kind: 'remote', projection: proj });
        return;
      }
    }
    if (item.source === 'room_task' && item.roomId) {
      const roomTask = (snap.tasksByRoom[item.roomId] ?? []).find((tk) => tk.taskId === item.taskId);
      if (roomTask) {
        const ws = roomTask.workspaceId ? snap.workspaces.find((w) => w.workspaceId === roomTask.workspaceId) : undefined;
        setInspectTarget({
          kind: 'room_task',
          task: roomTask,
          ...(ws ? { workDirLabel: ws.path, branch: ws.branch } : {}),
        });
        return;
      }
    }
  }, [state.snapshot]);

  const requestMention = useCallback((handle: string) => {
    setMentionReq((prev) => ({ handle, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleQuickGenerateCode = useCallback(async () => {
    try {
      await store.createPairCode();
      store.showToast(t('toast.codeGenerated'), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store, t]);

  const handleMatchTailnet = useCallback(async (endpoint: string, peerLabel?: string) => {
    try {
      const res = await store.matchTailnet(endpoint);
      if (res.status === 'matched') {
        store.showToast(formatTemplate(t('toast.peerMatched'), { name: res.peer.displayName }), 'success');
      } else {
        const discoveredMatch = store.state.getSnapshot().snapshot?.discovered.find(
          (d) =>
            (d.peerId !== undefined && d.peerId === res.peerId) ||
            `${d.host}:${d.port}` === endpoint ||
            d.endpoints.includes(endpoint),
        );
        const target = peerLabel ?? discoveredMatch?.displayName ?? endpoint ?? res.peerId;
        const msgKey = res.tombstoned ? 'toast.pendingApprovalTombstoned' : 'toast.pendingApproval';
        store.showToast(formatTemplate(t(msgKey), { name: target }), 'info');
      }
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleMatchLan = useCallback(async (endpoint: string, code: string) => {
    try {
      const peer = await store.matchLan(endpoint, code);
      store.showToast(formatTemplate(t('toast.peerMatched'), { name: peer.displayName }), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleApprovePending = useCallback(async (peerId: string) => {
    try {
      const peer = await store.approveMatch(peerId);
      store.showToast(formatTemplate(t('toast.matchApproved'), { name: peer.displayName }), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store, t]);

  const handleConfirmDismatch = useCallback(async (peerId: string) => {
    try {
      await store.dismatch(peerId, 'ui-dismatch');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store]);

  const resolveSelectedPeerIds = useCallback(async (selections: readonly RoomPeerSelection[]): Promise<string[]> => {
    const peerIds: string[] = [];
    for (const item of selections) {
      if (item.kind === 'matched') {
        peerIds.push(item.peerId);
        continue;
      }
      const res = await store.matchTailnet(item.endpoint, true);
      if (res.status !== 'matched') {
        const errKey = res.tombstoned ? 'modal.autoMatchTombstonedError' : 'modal.autoMatchPendingError';
        throw new Error(formatTemplate(t(errKey), { name: item.displayName }));
      }
      peerIds.push(res.peer.peerId);
    }
    return [...new Set(peerIds)];
  }, [store, t]);

  const handleCreateRoom = useCallback(async (
    name: string,
    selections: readonly RoomPeerSelection[],
    maxHops: number,
    workspacePath?: string,
  ) => {
    const peerIds = await resolveSelectedPeerIds(selections);
    const room = await store.createRoom(
      name,
      peerIds,
      maxHops,
      workspacePath ? { workspacePaths: [workspacePath] } : undefined,
    );
    store.setActiveView('rooms');
    store.showToast(formatTemplate(t('toast.roomCreated'), { name: room.name }), 'success');
  }, [resolveSelectedPeerIds, store, t]);

  const handleInvitePeers = useCallback(async (roomId: string, selections: readonly RoomPeerSelection[]) => {
    const peerIds = await resolveSelectedPeerIds(selections);
    const room = await store.inviteRoomPeers(roomId, peerIds);
    store.showToast(formatTemplate(t('toast.invited'), { name: room.name }), 'success');
  }, [resolveSelectedPeerIds, store, t]);

  const handleSendMessage = useCallback(async (
    roomId: string,
    content: string,
    attachments?: readonly RoomAttachment[],
  ) => {
    try {
      await store.sendMessage(roomId, content, attachments);
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store]);

  const handleRefresh = useCallback(() => {
    void Promise.all([
      store.refresh({ reloadActiveMessages: true }),
      store.refreshDiscovery().catch(() => {}),
      store.loadFleet().catch(() => {}),
      store.loadPlaybooks().catch(() => {}),
    ]);
  }, [store]);

  const handleRefreshDiscovery = useCallback(async () => {
    await store.refreshDiscovery();
  }, [store]);

  const handleUpdateProfile = useCallback(async (displayName: string, agentHandle: string) => {
    await store.updateProfile(displayName, agentHandle);
    store.showToast(t('toast.profileUpdated'), 'success');
  }, [store, t]);

  const handleUpdateNodeSettings = useCallback(async (patch: Partial<NodeAgentSettings>) => {
    try {
      await store.updateNodeSettings(patch);
      store.showToast(t('toast.settingsSaved'), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store, t]);

  const handleSetHomeWorkspace = useCallback(async (input: { readonly path?: string; readonly resetDefault?: boolean }) => {
    try {
      await store.setHomeWorkspace(input);
      store.showToast(t(input.resetDefault ? 'toast.homeWsReset' : 'toast.homeWsSwitched'), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleUpdateHomeWorkspacePolicy = useCallback(async (policy: {
    readonly autoApproveBoundWorkspaceFiles?: boolean;
    readonly syncHomeWorkspaceToDshSidebar?: boolean;
  }) => {
    try {
      await store.updateHomeWorkspacePolicy(policy);
      store.showToast(
        policy.syncHomeWorkspaceToDshSidebar !== undefined && policy.autoApproveBoundWorkspaceFiles === undefined
          ? t('toast.homeWsSidebarSyncUpdated')
          : t('toast.homeWsPolicyUpdated'),
        'info',
      );
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleBindWorkspace = useCallback(async (input: {
    readonly roomId: string;
    readonly workspaceId?: string;
    readonly path?: string;
    readonly isDefault?: boolean;
  }) => {
    try {
      await store.bindRoomWorkspace(input);
      store.showToast(t('toast.workspaceBound'), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleUnbindWorkspace = useCallback(async (roomId: string, workspaceId: string) => {
    try {
      await store.unbindRoomWorkspace(roomId, workspaceId);
      store.showToast(t('toast.workspaceUnbound'), 'info');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store, t]);

  const handleRegisterRepo = useCallback(async (path: string) => {
    const res = await store.discoverWorkspace(path);
    store.showToast(
      formatTemplate(t('toast.projectRegistered'), { name: res.project.name, count: res.workspaces.length }),
      'success',
    );
  }, [store, t]);

  const handleCreateTask = useCallback(async (input: {
    readonly roomId: string;
    readonly title: string;
    readonly playbookName: string;
    readonly specMarkdown: string;
    readonly workspaceId?: string | null;
    readonly selectOnCreate?: boolean;
  }) => {
    try {
      const detail = await store.createTask(input);
      store.showToast(t('toast.taskCreated'), 'success');
      return detail;
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleDraftTaskFromSlash = useCallback(async (input: {
    readonly playbook: SlashPlaybookEntry;
    readonly attachedSkills: readonly string[];
    readonly focusedNode: ParsedMermaidNode | null;
    readonly graph: ParsedMermaidGraph | null;
    readonly goalText: string;
  }) => {
    if (!activeRoom) return;
    const defaultWs = roomWorkspaces.find((b) => b.isDefault) ?? roomWorkspaces[0];
    const uiLocale: 'zh' | 'en' = t('pb.badgeReadOnly') === 'main 只读' ? 'zh' : 'en';
    const draft = buildSlashDraftSpec({
      playbook: input.playbook,
      detail: state.playbookDetailByName[input.playbook.slug] ?? null,
      attachedSkills: input.attachedSkills,
      focusedNode: input.focusedNode,
      graph: input.graph,
      goalText: input.goalText,
      locale: uiLocale,
    });
    await handleCreateTask({
      roomId: activeRoom.roomId,
      title: draft.title,
      playbookName: input.playbook.slug,
      specMarkdown: draft.specMarkdown,
      workspaceId: defaultWs?.workspaceId ?? null,
      selectOnCreate: false,
    });
    store.selectTask(activeRoom.roomId, null);
    store.openRightDrawer();
  }, [activeRoom, roomWorkspaces, state.playbookDetailByName, handleCreateTask, store, t]);

  const handleReviseTask = useCallback(async (input: {
    readonly taskId: string;
    readonly expectedRev: number;
    readonly specMarkdown: string;
    readonly title?: string;
    readonly playbookName?: string;
    readonly workspaceId?: string | null;
    readonly changeNote?: string | null;
  }) => {
    try {
      const res = await store.reviseTask(input);
      store.showToast(formatTemplate(t('toast.taskSaved'), { rev: res.task.currentRev }), 'success');
      return res;
    } catch (err) {
      if (!(err instanceof Error && 'code' in err && (err as { code?: unknown }).code === 'REVISION_CONFLICT')) {
        store.showToast(err instanceof Error ? err.message : String(err), 'error');
      }
      throw err;
    }
  }, [store, t]);

  const handleRequestMouthIterate = useCallback(async (taskId: string, instruction: string) => {
    try {
      await store.requestMouthIterate(taskId, instruction);
      store.showToast(t('toast.taskMouthSent'), 'info');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleConfirmTask = useCallback(async (taskId: string, expectedRev: number) => {
    try {
      const task = await store.confirmTask(taskId, expectedRev);
      store.showToast(t('toast.taskConfirmed'), 'success');
      return task;
    } catch (err) {
      if (!(err instanceof Error && 'code' in err && (err as { code?: unknown }).code === 'REVISION_CONFLICT')) {
        store.showToast(err instanceof Error ? err.message : String(err), 'error');
      }
      throw err;
    }
  }, [store, t]);

  const handleCancelTask = useCallback(async (taskId: string) => {
    try {
      const task = await store.cancelTask(taskId);
      store.showToast(t('toast.taskCancelled'), 'warning');
      return task;
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleStopTask = useCallback(async (taskId: string) => {
    try {
      const task = await store.stopTask(taskId);
      store.showToast(formatTemplate(t('toast.agentStopped'), { handle: task.title }), 'info');
      return task;
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleUpdatePlanStep = useCallback(async (input: {
    readonly taskId: string;
    readonly stepId: string;
    readonly status?: TaskPlanStepStatus;
    readonly title?: string;
    readonly evidence?: string | null;
    readonly durationMs?: number | null;
  }) => {
    try {
      return await store.updateTaskPlanStep(input);
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store]);

  const handleAddPlanStep = useCallback(async (input: {
    readonly taskId: string;
    readonly title: string;
    readonly status?: TaskPlanStepStatus;
    readonly evidence?: string;
    readonly addedDynamically?: boolean;
  }) => {
    try {
      return await store.addTaskPlanStep(input);
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store]);

  const handleTriggerBlindReview = useCallback(async (parentTaskId: string, targetPeerId?: string) => {
    try {
      await store.triggerBlindReview({
        parentTaskId,
        ...(targetPeerId ? { targetPeerId } : {}),
      });
      store.showToast(t('toast.blindReviewStarted'), 'info');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleRunGcAudit = useCallback(async (projectId?: string) => {
    try {
      const audits = await store.runGcAudit(projectId);
      store.showToast(formatTemplate(t('toast.gcAudited'), { count: audits.length }), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleConfirmGcCleanup = useCallback(async (auditId: string, workspacePaths: readonly string[]) => {
    try {
      const res = await store.confirmGcCleanup({ auditId, workspacePaths });
      store.showToast(formatTemplate(t('toast.gcCleaned'), { count: res.removedPaths.length }), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleDismissGcAudit = useCallback(async (auditId: string) => {
    try {
      await store.dismissGcAudit(auditId);
      store.showToast(t('toast.gcDismissed'), 'info');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store, t]);

  const handleInspectMergeStack = useCallback(async () => {
    try {
      await store.inspectMergeStack();
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store]);

  const handleExecuteTaskMerge = useCallback(async (taskId: string) => {
    try {
      const res = await store.executeTaskMerge({ taskId });
      store.showToast(
        formatTemplate(t('toast.taskMerged'), { branch: res.targetBranch, sha: res.mergeCommitSha.slice(0, 7) }),
        'success',
      );
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleExecuteMergeStack = useCallback(async () => {
    try {
      const res = await store.executeMergeStack();
      if (res.stoppedAt) {
        store.showToast(res.stoppedAt.message, 'warning');
      } else {
        store.showToast(formatTemplate(t('toast.stackMerged'), { count: res.merged.length }), 'success');
      }
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleCreateLanInvite = useCallback(async (input: {
    readonly roomId: string;
    readonly ttlSeconds: number;
    readonly maxGuests: number;
    readonly hostAlias?: string;
    readonly historyBackfill: number;
    readonly guestAgentPolicy: GuestAgentPolicy;
    readonly requireKnock: boolean;
  }) => {
    const invite = await store.createRoomInvite(input);
    store.showToast(t('toast.inviteCreated'), 'success');
    return invite;
  }, [store, t]);

  const handleRevokeLanInvite = useCallback(async (inviteId: string) => {
    await store.revokeRoomInvite(inviteId);
    store.showToast(t('toast.inviteRevoked'), 'info');
  }, [store, t]);

  const handleRefreshLanInvites = useCallback(async () => {
    await store.refreshLanInvites();
  }, [store]);

  const handleJoinLanRoom = useCallback(async (input: {
    readonly target: string;
    readonly guestAlias?: string;
    readonly inviteId?: string;
  }) => {
    const res = await store.joinLanRoom(input);
    if (res.status === 'admitted') {
      store.showToast(formatTemplate(t('toast.joinedLanRoom'), { room: res.roomName }), 'success');
      setJoinLanOpen(false);
    }
  }, [store, t]);

  const handleApproveKnock = useCallback(async (knockId: string) => {
    await store.approveRoomKnock(knockId);
    store.showToast(t('toast.knockApproved'), 'success');
  }, [store, t]);

  const handleRejectKnock = useCallback(async (knockId: string) => {
    await store.rejectRoomKnock(knockId);
    store.showToast(t('toast.knockRejected'), 'info');
  }, [store, t]);

  const handleChangeGuestPolicy = useCallback(async (roomId: string, policy: GuestAgentPolicy) => {
    await store.setRoomGuestAgentPolicy(roomId, policy);
    const label = policy === 'h2h_only'
      ? t('room.policy.h2h_only')
      : policy === 'open_a2a'
        ? t('room.policy.open_a2a')
        : t('room.policy.approve_on_mention');
    store.showToast(formatTemplate(t('toast.policyUpdated'), { policy: label }), 'info');
  }, [store, t]);

  const handleApproveAgentWake = useCallback(async (approvalId: string) => {
    const resolved = await store.approveAgentWake(approvalId);
    store.showToast(formatTemplate(t('toast.approvalRun'), { agent: resolved.targetAgentHandle }), 'success');
  }, [store, t]);

  const handleDenyAgentWake = useCallback(async (approvalId: string) => {
    const resolved = await store.denyAgentWake(approvalId);
    store.showToast(formatTemplate(t('toast.approvalDenied'), { agent: resolved.targetAgentHandle }), 'info');
  }, [store, t]);

  const handleKickGuest = useCallback(async (roomId: string, peerId: string) => {
    try {
      await store.kickRoomGuest(roomId, peerId, 'kicked');
      store.showToast(t('toast.guestKicked'), 'warning');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store, t]);

  const handlePromoteGuest = useCallback(async (roomId: string, peerId: string) => {
    try {
      await store.promoteGuestToPeer(roomId, peerId);
      store.showToast(t('toast.guestPromoted'), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [store, t]);

  const handleConfirmRemoveRoom = useCallback(async (target: Room, canManage: boolean) => {
    try {
      if (canManage) {
        await store.deleteRoom(target.roomId, 'owner-deleted');
        store.showToast(formatTemplate(t('toast.roomDeleted'), { room: target.name }), 'info');
      } else {
        await store.leaveRoom(target.roomId);
        store.showToast(formatTemplate(t('toast.roomLeft'), { room: target.name }), 'info');
      }
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleStopAgentTurn = useCallback(async (roomId: string, agentMemberId: string, agentHandle: string) => {
    try {
      const res = await store.stopAgentTurn(roomId, agentMemberId);
      if (res.stopped) {
        store.showToast(formatTemplate(t('toast.agentStopped'), { handle: agentHandle }), 'info');
      }
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleDecideToolApproval = useCallback(async (
    roomId: string,
    agentMemberId: string,
    approvalId: string,
    decision: AgentToolApprovalDecision,
  ) => {
    try {
      await store.decideAgentToolApproval({ roomId, agentMemberId, approvalId, decision });
      store.showToast(decision === 'allow' ? t('toast.toolAllowed') : t('toast.toolDenied'), decision === 'allow' ? 'success' : 'info');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleResetContext = useCallback(async (roomId: string) => {
    try {
      const updated = await store.resetRoomContext(roomId);
      store.showToast(formatTemplate(t('toast.contextReset'), { epoch: `e${updated.epoch}` }), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleForkToLocal = useCallback(async (roomId: string) => {
    try {
      const res = await store.forkRoomToLocal(roomId);
      const shortId = res.sessionId.slice(0, 16);
      store.showToast(formatTemplate(t('toast.contextForked'), { sessionId: shortId }), 'success');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const handleForceCloseBoard = useCallback(async (boardRoomId: string, summary?: string) => {
    try {
      await store.forceCloseEphemeralBoard(boardRoomId, summary);
      store.showToast(t('swarm.toastBoardClosed'), 'info');
    } catch (err) {
      store.showToast(err instanceof Error ? err.message : String(err), 'error');
      throw err;
    }
  }, [store, t]);

  const activeRoomContext = activeRoom ? (state.snapshot?.roomWakeEpochs?.[activeRoom.roomId] ?? null) : null;
  const showDrawer = Boolean(state.activeView === 'rooms' && state.memberDrawerOpen);
  const hasSelectedTask = Boolean(activeRoom && selectedTaskId && roomTasks.some((tItem) => tItem.taskId === selectedTaskId));
  const isGuestInActiveRoom = Boolean(activeRoom && isRoomGuestOnSelf(activeRoom, state.snapshot));
  const settingsAlertCount =
    (state.snapshot?.pendingMatches.length ?? 0) +
    (state.snapshot?.pendingKnocks.length ?? 0) +
    (state.snapshot?.pendingAgentApprovals.length ?? 0);

  return (
    <div className="ta-app-root" data-testid="tailagent-shell">
      {state.activeView === 'rooms' && (
        <div className="ta-narrow-floating-top-right">
          <Tooltip label={t('room.floatingTagsToggle')} side="bottom">
            <button
              type="button"
              className={`ta-floating-icon-btn ta-narrow-tags-toggle${showDrawer ? ' ta-active' : ''}`}
              data-testid="ta-open-tasks-tab"
              aria-label={t('room.floatingTagsToggle')}
              aria-pressed={showDrawer}
              onClick={store.toggleMemberDrawer}
            >
              <IconUsersOutlineRegular size={15} />
            </button>
          </Tooltip>
          <Tooltip label={t('topnav.settings')} side="bottom">
            <button
              type="button"
              className="ta-floating-icon-btn"
              data-testid="ta-open-settings-btn-narrow"
              aria-label={t('topnav.settings')}
              onClick={() => store.setActiveView('settings')}
            >
              <IconSettingsOutlineRegular size={16} />
              {settingsAlertCount > 0 && <span className="ta-floating-alert-dot" aria-hidden="true" />}
            </button>
          </Tooltip>
        </div>
      )}

      {state.activeView === 'rooms' && (
        <div
          className={`ta-shell${hasSelectedTask ? ' ta-right-detail' : ''}${showDrawer && state.rightDrawerExpanded ? ' ta-drawer-expanded' : ''}`}
        >
          <div
            className={`ta-backdrop${showDrawer ? ' ta-right-open' : ''}`}
            aria-hidden="true"
            onClick={() => {
              if (showDrawer) store.toggleMemberDrawer();
            }}
          />

          <ChatPane
            snapshot={state.snapshot}
            room={activeRoom}
            roomContext={activeRoomContext}
            ephemeralBoards={state.snapshot?.ephemeralBoards ?? []}
            messages={messages}
            workingAgents={activeRoom ? (state.agentStatusesByRoom[activeRoom.roomId] ?? []) : []}
            loadingMessages={state.loadingMessages}
            memberDrawerOpen={showDrawer}
            taskCount={roomTasks.length}
            playbooks={state.playbooks}
            playbookDetailByName={state.playbookDetailByName}
            playbookUsage={state.playbookUsage}
            isGuest={isGuestInActiveRoom}
            defaultCaseLawScope={defaultCaseLawScope}
            insertMentionRequest={mentionReq}
            insertDraftTextRequest={insertDraftTextReq}
            jumpToMessageRequest={jumpToMessageReq}
            t={t}
            onLoadPlaybookDetail={(name) => store.loadPlaybookDetail(name)}
            onRecordPlaybookUsage={store.recordPlaybookUsage}
            onDraftTaskFromSlash={handleDraftTaskFromSlash}
            onOpenCreateRoom={() => setCreateRoomOpen(true)}
            onOpenRemoveRoom={(targetRoom) => setRemoveRoomTarget(targetRoom)}
            onInspectBoard={(boardId) => setInspectTarget({ kind: 'board', boardId })}
            onChangeGuestPolicy={handleChangeGuestPolicy}
            onRevokeInvite={handleRevokeLanInvite}
            onApproveKnock={handleApproveKnock}
            onRejectKnock={handleRejectKnock}
            onApproveAgentWake={handleApproveAgentWake}
            onDenyAgentWake={handleDenyAgentWake}
            onCopied={() => store.showToast(t('toast.copied'), 'success')}
            onSendMessage={handleSendMessage}
            onSubmitUiCard={store.submitUiCard}
            onDirectPlanAction={store.executeDirectPlanAction}
            onRecordCaseLaw={handleRecordCaseLaw}
            onResetContext={handleResetContext}
            onForkToLocal={handleForkToLocal}
            onStopAgentTurn={handleStopAgentTurn}
            onDecideToolApproval={handleDecideToolApproval}
          />

          <RightFloatingRail
            open={showDrawer}
            expanded={state.rightDrawerExpanded}
            room={activeRoom}
            settingsAlertCount={settingsAlertCount}
            snapshot={state.snapshot}
            roomWorkspaces={roomWorkspaces}
            handSessions={state.snapshot?.handSessions ?? []}
            workingAgents={activeRoom ? (state.agentStatusesByRoom[activeRoom.roomId] ?? []) : []}
            tasks={roomTasks}
            localTaskPool={state.snapshot?.localTaskPool ?? []}
            remoteTaskProjections={state.snapshot?.remoteTaskProjections ?? []}
            taskTelemetryById={state.snapshot?.taskTelemetryById ?? {}}
            needsYouItems={needsYouItems}
            selectedTaskId={selectedTaskId}
            taskDetailById={state.taskDetailById}
            playbooks={state.playbooks}
            t={t}
            onToggleExpand={store.toggleRightDrawerExpanded}
            onCloseNarrow={() => {
              if (showDrawer) store.toggleMemberDrawer();
            }}
            onOpenCommandPalette={() => setCmdkOpen(true)}
            onOpenSettings={() => {
              setSettingsFocusSection(null);
              store.setActiveView('settings');
            }}
            onOpenInvite={(tab = 'tailnet') => setInviteModal({ open: true, tab })}
            onMention={requestMention}
            onRequestDismatch={(peerId, name) => setDismatchTarget({ peerId, name })}
            onKickGuest={(roomId, peerId) => void handleKickGuest(roomId, peerId)}
            onPromoteGuest={(roomId, peerId) => void handlePromoteGuest(roomId, peerId)}
            onSelectTask={(taskId) => {
              if (activeRoom) store.selectTask(activeRoom.roomId, taskId);
            }}
            onInspectTaskPool={(target) => setInspectTarget(target)}
            onLoadTaskDetail={store.loadTaskDetail}
            onCreateTask={handleCreateTask}
            onReviseTask={handleReviseTask}
            onRequestMouthIterate={handleRequestMouthIterate}
            onConfirmTask={handleConfirmTask}
            onCancelTask={handleCancelTask}
            onStopTask={handleStopTask}
            onUpdatePlanStep={handleUpdatePlanStep}
            onAddPlanStep={handleAddPlanStep}
            onTriggerBlindReview={handleTriggerBlindReview}
            onDecideToolApproval={handleDecideToolApproval}
            onDecideWakeApproval={async (approvalId, decision) => {
              if (decision === 'approve') await handleApproveAgentWake(approvalId);
              else await handleDenyAgentWake(approvalId);
            }}
            onJumpToMessage={handleJumpToMessage}
            onSelectPlanTask={handleSelectPlanTask}
            onOpenNeedsYouTask={handleOpenNeedsYouTask}
            onOpenWatchAlert={handleOpenWatchAlert}
            onExecuteTaskMerge={handleExecuteTaskMerge}
          />
        </div>
      )}

      {state.activeView === 'settings' && (
        <SettingsView
          activeTab={state.settingsTab}
          snapshot={state.snapshot}
          rooms={state.snapshot?.rooms ?? []}
          activeRoom={activeRoom}
          roomWorkspacesByRoom={state.snapshot?.roomWorkspaces ?? {}}
          fleet={state.fleet}
          connectionStatus={state.connectionStatus}
          playbooks={state.playbooks}
          focusSection={settingsFocusSection}
          t={t}
          onSelectTab={store.setSettingsTab}
          onSelectRoom={store.selectRoom}
          onOpenBindWorkspace={(roomId) => {
            store.selectRoom(roomId);
            setBindWsOpen(true);
          }}
          onUnbindWorkspace={(roomId, workspaceId) => void handleUnbindWorkspace(roomId, workspaceId)}
          onBack={() => store.setActiveView('rooms')}
          onUpdateProfile={handleUpdateProfile}
          onUpdateNodeSettings={handleUpdateNodeSettings}
          onSetHomeWorkspace={handleSetHomeWorkspace}
          onUpdateHomeWorkspacePolicy={handleUpdateHomeWorkspacePolicy}
          onQuickGenerateCode={() => void handleQuickGenerateCode()}
          onOpenPairing={(tab, prefillEndpoint = '') =>
            setPairingModal({ open: true, tab, endpoint: prefillEndpoint })
          }
          onOpenJoinLanRoom={() => setJoinLanOpen(true)}
          onMatchTailnet={(ep, label) => void handleMatchTailnet(ep, label).catch(() => {})}
          onApprovePending={(peerId) => void handleApprovePending(peerId)}
          onRequestDismatch={(peerId, name) => setDismatchTarget({ peerId, name })}
          onRefreshPlaybooks={async () => {
            await store.loadPlaybooks({ refresh: true });
          }}
          onRefreshFleet={handleRefresh}
          onRegisterRepo={handleRegisterRepo}
          onRefreshProject={async (projectId) => {
            await store.refreshProjectWorkspaces(projectId);
          }}
          onJumpToTask={(roomId, taskId) => {
            store.selectRoom(roomId);
            store.selectTask(roomId, taskId);
            store.openRightDrawer();
            store.setActiveView('rooms');
          }}
          onStopTask={handleStopTask}
          onTriggerBlindReview={handleTriggerBlindReview}
          onRunGcAudit={handleRunGcAudit}
          onConfirmGcCleanup={handleConfirmGcCleanup}
          onDismissGcAudit={handleDismissGcAudit}
          onInspectMergeStack={handleInspectMergeStack}
          onExecuteTaskMerge={handleExecuteTaskMerge}
          onExecuteMergeStack={handleExecuteMergeStack}
          onSyncAssetsNow={handleSyncAssetsNow}
          onCreateWatch={async (input) => {
            const w = await store.createStudioWatch(input);
            store.showToast(formatTemplate(t('watches.toastCreated'), { name: w.name }), 'success');
          }}
          onToggleWatch={async (watchId, paused) => {
            await store.toggleStudioWatch(watchId, paused);
          }}
          onDeleteWatch={async (watchId) => {
            await store.deleteStudioWatch(watchId);
          }}
          onRunWatchNow={async (watchId) => {
            const res = await store.runStudioWatchNow(watchId);
            store.showToast(formatTemplate(t('watches.toastRan'), { detail: res.digest ?? res.watch.status }), 'info');
          }}
          onCopied={() => store.showToast(t('toast.copied'), 'success')}
        />
      )}

      <CreateRoomModal
        open={createRoomOpen}
        snapshot={state.snapshot}
        t={t}
        onClose={() => setCreateRoomOpen(false)}
        onRefreshDiscovery={handleRefreshDiscovery}
        onCreate={handleCreateRoom}
      />

      <BindWorkspaceModal
        open={bindWsOpen}
        room={activeRoom}
        snapshot={state.snapshot}
        t={t}
        onClose={() => setBindWsOpen(false)}
        onBind={handleBindWorkspace}
      />

      <InvitePeersModal
        open={inviteModal.open}
        initialTab={inviteModal.tab}
        room={activeRoom}
        snapshot={state.snapshot}
        t={t}
        onClose={() => setInviteModal((prev) => ({ ...prev, open: false }))}
        onRefreshDiscovery={handleRefreshDiscovery}
        onInvite={handleInvitePeers}
        onCreateLanInvite={handleCreateLanInvite}
        onRevokeLanInvite={handleRevokeLanInvite}
        onCopied={() => store.showToast(t('toast.copied'), 'success')}
      />

      <JoinLanRoomModal
        open={joinLanOpen}
        snapshot={state.snapshot}
        pendingKnock={state.pendingKnockClient}
        t={t}
        onClose={() => setJoinLanOpen(false)}
        onRefreshInvites={handleRefreshLanInvites}
        onJoin={handleJoinLanRoom}
        onClearKnock={store.clearPendingKnockClient}
      />

      <RemoveRoomModal
        room={removeRoomTarget}
        canManage={canManageRoomInClient(removeRoomTarget, state.snapshot)}
        t={t}
        onClose={() => setRemoveRoomTarget(null)}
        onConfirm={handleConfirmRemoveRoom}
      />

      <EditProfileModal
        open={editProfileOpen}
        snapshot={state.snapshot}
        t={t}
        onClose={() => setEditProfileOpen(false)}
        onSave={handleUpdateProfile}
      />

      <PairingModal
        open={pairingModal.open}
        initialTab={pairingModal.tab}
        initialEndpoint={pairingModal.endpoint}
        snapshot={state.snapshot}
        t={t}
        onClose={() => setPairingModal((prev) => ({ ...prev, open: false }))}
        onGenerateCode={handleQuickGenerateCode}
        onMatchLan={handleMatchLan}
        onMatchTailnet={handleMatchTailnet}
        onCopied={() => store.showToast(t('toast.copied'), 'success')}
      />

      <DismatchModal
        target={dismatchTarget}
        t={t}
        onClose={() => setDismatchTarget(null)}
        onConfirm={handleConfirmDismatch}
      />

      <TaskPoolDetailModal
        target={inspectTarget}
        ephemeralBoards={state.snapshot?.ephemeralBoards ?? []}
        taskInspectCache={state.taskPoolInspectById}
        taskChangesCache={state.taskChangesById}
        taskLiveTailCache={state.taskLiveTailById}
        taskTelemetryById={state.snapshot?.taskTelemetryById ?? {}}
        boardTranscriptCache={state.boardTranscriptById}
        selfPeerId={state.snapshot?.self.peerId ?? null}
        t={t}
        onClose={() => setInspectTarget(null)}
        onInspectTask={store.inspectTaskPoolEntry}
        onLoadTaskChanges={store.loadTaskChanges}
        onLoadTaskLiveTail={store.loadTaskLiveTail}
        onContinueWithFeedback={async (input) => {
          const res = await store.continueTaskWithFeedback(input);
          store.showToast(t('studio.toastFeedbackSent'), 'success');
          return res;
        }}
        onLandTask={async (input) => {
          const res = await store.landTask(input);
          store.showToast(formatTemplate(t('studio.toastLanded'), { detail: res.message }), 'success');
          return res;
        }}
        onCleanupWorktree={async (input) => {
          const res = await store.cleanupTaskWorktree(input);
          store.showToast(t('studio.toastCleanedUp'), 'info');
          return res;
        }}
        onSteerTask={async (input) => {
          const res = await store.steerTask(input);
          store.showToast(t('studio.toastSteerSent'), 'info');
          return res;
        }}
        onStopTask={async (taskId) => {
          if (taskId.startsWith('tsk_')) {
            await handleStopTask(taskId);
          }
        }}
        onRecordCaseLaw={handleRecordCaseLaw}
        onInspectBoard={store.inspectEphemeralBoard}
        onForceCloseBoard={handleForceCloseBoard}
      />

      <CommandPaletteModal
        open={cmdkOpen}
        items={commandItems}
        t={t}
        onClose={() => setCmdkOpen(false)}
        onSelectItem={handleSelectCommandItem}
      />

      {quickCaseLawOpen && (
        <div
          className="ta-cmdk-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setQuickCaseLawOpen(false)}
        >
          <div className="ta-quick-caselaw-sheet" onClick={(e) => e.stopPropagation()}>
            <RecordCaseLawPopover
              initialDraft={{
                scope: defaultCaseLawScope,
                trigger: '',
                wrongMove: '',
                ruling: '',
                evidence: activeRoom ? `room:${activeRoom.roomId}` : 'manual',
              }}
              t={t}
              onCancel={() => setQuickCaseLawOpen(false)}
              onSubmit={async (draft) => {
                await handleRecordCaseLaw(draft);
                setQuickCaseLawOpen(false);
              }}
            />
          </div>
        </div>
      )}

      {state.toast && (
        <Toast
          key={state.toast.id}
          text={state.toast.text}
          {...(state.toast.tone === 'success'
            ? { tone: 'success' as const }
            : state.toast.tone === 'info'
              ? { icon: <IconInfoOutlineRegular size={16} />, holdMs: 4500 }
              : { icon: <IconWarningOutlineRegular size={16} /> })}
          onDone={store.clearToast}
        />
      )}
    </div>
  );
}
