import { useEffect, useState } from 'react';
import {
  Button,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCopyOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconGlobeOutlineRegular,
  IconLinkOutlineRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconTrashOutlineRegular,
  Input,
  StateDot,
  Switch,
  Tag,
  writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type {
  DiscoveredPeer,
  FleetSnapshot,
  NodeAgentSettings,
  NodePermissionPreset,
  PlaybookListResult,
  Room,
  RoomWorkspaceBindingView,
  StudioWatchKind,
  TailAgentStateSnapshot,
  TaskRecord,
} from '../../shared/api.ts';
import {
  readDesktopNotificationEnabled,
  writeDesktopNotificationEnabled,
} from '../studio/needs-you.ts';
import type { TailAgentLocaleKey } from '../locales.ts';
import type { TailAgentSettingsTab } from '../store.ts';
import type { ConnectionStatus } from '../transport.ts';
import { formatDurationMMSS, formatShortTime, formatTemplate, isDiscoveredPeerMatched, isRoomGuestOnSelf } from '../utils.ts';
import { FleetView } from './FleetView.tsx';

interface SettingsViewProps {
  readonly activeTab: TailAgentSettingsTab;
  readonly snapshot: TailAgentStateSnapshot | null;
  readonly rooms: readonly Room[];
  readonly activeRoom: Room | null;
  readonly roomWorkspacesByRoom: Readonly<Record<string, readonly RoomWorkspaceBindingView[]>>;
  readonly fleet: FleetSnapshot | null;
  readonly connectionStatus: ConnectionStatus;
  readonly playbooks: PlaybookListResult | null;
  readonly focusSection?: 'caselaw' | 'watches' | null;
  readonly t: (key: TailAgentLocaleKey, vars?: Readonly<Record<string, string | number>>) => string;
  readonly onSelectTab: (tab: TailAgentSettingsTab) => void;
  readonly onSelectRoom: (roomId: string) => void;
  readonly onOpenBindWorkspace: (roomId: string) => void;
  readonly onUnbindWorkspace: (roomId: string, workspaceId: string) => void;
  readonly onBack: () => void;
  readonly onUpdateProfile: (displayName: string, agentHandle: string) => Promise<void>;
  readonly onUpdateNodeSettings: (patch: Partial<NodeAgentSettings>) => Promise<void>;
  readonly onSetHomeWorkspace: (input: { readonly path?: string; readonly resetDefault?: boolean }) => Promise<void>;
  readonly onUpdateHomeWorkspacePolicy: (policy: {
    readonly autoApproveBoundWorkspaceFiles?: boolean;
    readonly syncHomeWorkspaceToDshSidebar?: boolean;
  }) => Promise<void>;
  readonly onQuickGenerateCode: () => void;
  readonly onOpenPairing: (tab: 'lan' | 'tailnet', prefillEndpoint?: string) => void;
  readonly onOpenJoinLanRoom: () => void;
  readonly onMatchTailnet: (endpoint: string, peerLabel?: string) => void;
  readonly onApprovePending: (peerId: string) => void;
  readonly onRequestDismatch: (peerId: string, name: string) => void;
  readonly onRefreshPlaybooks: () => Promise<void>;
  readonly onRefreshFleet: () => void;
  readonly onRegisterRepo: (path: string) => Promise<void>;
  readonly onRefreshProject: (projectId: string) => Promise<void>;
  readonly onJumpToTask: (roomId: string, taskId: string) => void;
  readonly onStopTask: (taskId: string) => Promise<TaskRecord>;
  readonly onTriggerBlindReview: (parentTaskId: string, targetPeerId?: string) => Promise<void>;
  readonly onRunGcAudit: (projectId?: string) => Promise<void>;
  readonly onConfirmGcCleanup: (auditId: string, workspacePaths: readonly string[]) => Promise<void>;
  readonly onDismissGcAudit: (auditId: string) => Promise<void>;
  readonly onInspectMergeStack: () => Promise<void>;
  readonly onExecuteTaskMerge: (taskId: string) => Promise<void>;
  readonly onExecuteMergeStack: () => Promise<void>;
  readonly onSyncAssetsNow?: () => Promise<void>;
  readonly onCreateWatch?: (input: {
    readonly kind: StudioWatchKind;
    readonly name: string;
    readonly roomId?: string | null;
    readonly taskId?: string | null;
    readonly prRef?: string | null;
    readonly preset?: 'workspace_hygiene' | null;
  }) => Promise<void>;
  readonly onToggleWatch?: (watchId: string, paused?: boolean) => Promise<void>;
  readonly onDeleteWatch?: (watchId: string) => Promise<void>;
  readonly onRunWatchNow?: (watchId: string) => Promise<void>;
  readonly onCopied: () => void;
}

const PERMISSION_PRESETS: readonly NodePermissionPreset[] = [
  'read-only',
  'workspace-write',
  'danger-full-access',
];

export function SettingsView({
  activeTab,
  snapshot,
  rooms,
  activeRoom,
  roomWorkspacesByRoom,
  fleet,
  connectionStatus,
  playbooks,
  focusSection = null,
  t,
  onSelectTab,
  onSelectRoom,
  onOpenBindWorkspace,
  onUnbindWorkspace,
  onBack,
  onUpdateProfile,
  onUpdateNodeSettings,
  onSetHomeWorkspace,
  onUpdateHomeWorkspacePolicy,
  onQuickGenerateCode,
  onOpenPairing,
  onOpenJoinLanRoom,
  onMatchTailnet,
  onApprovePending,
  onRequestDismatch,
  onRefreshPlaybooks,
  onRefreshFleet,
  onRegisterRepo,
  onRefreshProject,
  onJumpToTask,
  onStopTask,
  onTriggerBlindReview,
  onRunGcAudit,
  onConfirmGcCleanup,
  onDismissGcAudit,
  onInspectMergeStack,
  onExecuteTaskMerge,
  onExecuteMergeStack,
  onSyncAssetsNow,
  onCreateWatch,
  onToggleWatch,
  onDeleteWatch,
  onRunWatchNow,
  onCopied,
}: SettingsViewProps) {
  const [displayName, setDisplayName] = useState(snapshot?.self.displayName ?? '');
  const [agentHandle, setAgentHandle] = useState(snapshot?.self.agentHandle ?? '');
  const [savingProfile, setSavingProfile] = useState(false);

  const [wsRoot, setWsRoot] = useState(snapshot?.nodeSettings?.defaultWorkspaceRoot ?? '');
  const [permPreset, setPermPreset] = useState<NodePermissionPreset>(
    snapshot?.nodeSettings?.permissionPreset ?? 'workspace-write',
  );
  const [mouthProvider, setMouthProvider] = useState(snapshot?.nodeSettings?.mouthProvider ?? '');
  const [mouthModel, setMouthModel] = useState(snapshot?.nodeSettings?.mouthModel ?? '');
  const [brainCli, setBrainCli] = useState(snapshot?.nodeSettings?.brainCli ?? 'agy');
  const [brainModel, setBrainModel] = useState(snapshot?.nodeSettings?.brainModel ?? 'gemini-4-neon-high');
  const [handCli, setHandCli] = useState(snapshot?.nodeSettings?.handCli ?? 'agy');
  const [handModel, setHandModel] = useState(snapshot?.nodeSettings?.handModel ?? 'gemini-4-neon-high');
  const [savingDefaults, setSavingDefaults] = useState(false);

  const [homeWsInput, setHomeWsInput] = useState(snapshot?.homeWorkspace?.path ?? '');
  const [savingHomeWs, setSavingHomeWs] = useState(false);
  const [savingHomeWsPolicy, setSavingHomeWsPolicy] = useState(false);
  const [desktopNotifyEnabled, setDesktopNotifyEnabled] = useState<boolean>(() => readDesktopNotificationEnabled());
  const [desktopNotifyDenied, setDesktopNotifyDenied] = useState(false);
  const [homeWsError, setHomeWsError] = useState<string | null>(null);

  const [pbFilter, setPbFilter] = useState('');
  const [tombstonesOpen, setTombstonesOpen] = useState(false);
  const [caseLawOpen, setCaseLawOpen] = useState(false);
  const [watchesOpen, setWatchesOpen] = useState(true);
  const [syncingAssets, setSyncingAssets] = useState(false);
  const [creatingWatch, setCreatingWatch] = useState(false);
  const [watchKind, setWatchKind] = useState<StudioWatchKind>('pr_ci');
  const [watchName, setWatchName] = useState('');
  const [watchTarget, setWatchTarget] = useState('');
  const [watchBusyId, setWatchBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (focusSection === 'caselaw') {
      setCaseLawOpen(true);
    } else if (focusSection === 'watches') {
      setWatchesOpen(true);
    }
  }, [focusSection]);

  useEffect(() => {
    if (!snapshot) return;
    setDisplayName(snapshot.self.displayName);
    setAgentHandle(snapshot.self.agentHandle);
  }, [snapshot?.self.displayName, snapshot?.self.agentHandle]);

  useEffect(() => {
    if (!snapshot?.nodeSettings) return;
    setWsRoot(snapshot.nodeSettings.defaultWorkspaceRoot);
    setPermPreset(snapshot.nodeSettings.permissionPreset);
    setMouthProvider(snapshot.nodeSettings.mouthProvider);
    setMouthModel(snapshot.nodeSettings.mouthModel);
    setBrainCli(snapshot.nodeSettings.brainCli);
    setBrainModel(snapshot.nodeSettings.brainModel);
    setHandCli(snapshot.nodeSettings.handCli);
    setHandModel(snapshot.nodeSettings.handModel);
  }, [
    snapshot?.nodeSettings?.defaultWorkspaceRoot,
    snapshot?.nodeSettings?.permissionPreset,
    snapshot?.nodeSettings?.mouthProvider,
    snapshot?.nodeSettings?.mouthModel,
    snapshot?.nodeSettings?.brainCli,
    snapshot?.nodeSettings?.brainModel,
    snapshot?.nodeSettings?.handCli,
    snapshot?.nodeSettings?.handModel,
  ]);

  useEffect(() => {
    if (!snapshot?.homeWorkspace?.path) return;
    setHomeWsInput(snapshot.homeWorkspace.path);
  }, [snapshot?.homeWorkspace?.path]);

  const activeCode = snapshot?.activeCodes.at(-1) ?? null;
  const activeInvite = snapshot?.roomInvites?.[0] ?? null;
  const earliestInviteExpiry =
    snapshot && snapshot.roomInvites && snapshot.roomInvites.length > 0
      ? Math.min(...snapshot.roomInvites.map((inv) => inv.expiresAt))
      : null;

  useEffect(() => {
    if (!activeCode && !earliestInviteExpiry) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeCode?.code, activeCode?.expiresAt, earliestInviteExpiry]);

  const secsLeft = activeCode ? Math.max(0, Math.round((activeCode.expiresAt - nowMs) / 1000)) : 0;
  const inviteSecsLeft = earliestInviteExpiry ? Math.max(0, Math.ceil((earliestInviteExpiry - nowMs) / 1000)) : 0;
  const lanStealth = !activeInvite || inviteSecsLeft <= 0;
  const connDotState =
    connectionStatus === 'live' ? 'done' : connectionStatus === 'connecting' ? 'ongoing' : 'warning';

  const matchedPeers = snapshot?.peers ?? [];
  const discoveredFiltered: DiscoveredPeer[] = (snapshot?.discovered ?? []).filter((d) => {
    if (d.peerId && d.peerId === snapshot?.self.peerId) return false;
    if (isDiscoveredPeerMatched(d, matchedPeers)) return false;
    return true;
  });

  const filteredPlaybooks = (playbooks?.playbooks ?? []).filter((pb) => {
    const q = pbFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      pb.name.toLowerCase().includes(q) ||
      pb.title.toLowerCase().includes(q) ||
      pb.category.toLowerCase().includes(q) ||
      pb.summary.toLowerCase().includes(q)
    );
  });

  const pendingPeerCount = snapshot?.pendingMatches.length ?? 0;
  const targetRoom = activeRoom ?? rooms[0] ?? null;
  const targetRoomWorkspaces = targetRoom ? (roomWorkspacesByRoom[targetRoom.roomId] ?? []) : [];
  const isGuestInTargetRoom = targetRoom ? isRoomGuestOnSelf(targetRoom, snapshot) : false;

  const handleSaveIdentity = async () => {
    if (!displayName.trim() || !agentHandle.trim()) return;
    setSavingProfile(true);
    try {
      await onUpdateProfile(displayName.trim(), agentHandle.trim());
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveDefaults = async () => {
    setSavingDefaults(true);
    try {
      await onUpdateNodeSettings({
        defaultWorkspaceRoot: wsRoot.trim(),
        permissionPreset: permPreset,
        mouthProvider: mouthProvider.trim(),
        mouthModel: mouthModel.trim(),
        brainCli: brainCli.trim() || 'agy',
        brainModel: brainModel.trim() || 'gemini-4-neon-high',
        handCli: handCli.trim() || 'agy',
        handModel: handModel.trim() || 'gemini-4-neon-high',
      });
    } finally {
      setSavingDefaults(false);
    }
  };

  const handleCopyCode = () => {
    if (!activeCode) return;
    void writeClipboard(activeCode.code).then((ok) => {
      if (ok) onCopied();
    });
  };

  return (
    <main className="ta-subpage ta-settings-surface" data-testid="ta-settings-view">
      <div className="ta-subpage-inner ta-settings-inner">
        <div className="ta-settings-topbar">
          <button
            type="button"
            className="ta-settings-back-btn"
            data-testid="ta-settings-back-btn"
            onClick={onBack}
          >
            <IconChevronLeftOutlineRegular size={15} />
            <span>{t('settings.backToWorkspace')}</span>
          </button>

          <div className="ta-status-strip">
            <span className="ta-status-strip-item">
              <StateDot state={connDotState} size={6} />
              <span>
                {connectionStatus === 'live'
                  ? t('status.live')
                  : connectionStatus === 'connecting'
                    ? t('status.connecting')
                    : t('status.reconnecting')}
              </span>
            </span>
            {snapshot && (
              <>
                <span className="ta-status-strip-sep" aria-hidden="true">·</span>
                <span className="ta-status-strip-item">
                  {snapshot.tailnet.available
                    ? t('status.tailnetReady')
                    : formatTemplate(t('status.tailnetState'), { state: snapshot.tailnet.backendState })}
                </span>
                <span className="ta-status-strip-sep" aria-hidden="true">·</span>
                <span className="ta-status-strip-item" data-testid="ta-lan-stealth-badge">
                  {lanStealth
                    ? t('status.lanStealth')
                    : (
                      <Tag tone="warning">
                        {formatTemplate(t('status.lanInviteOpen'), { time: formatDurationMMSS(inviteSecsLeft) })}
                      </Tag>
                    )}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="ta-settings-hero">
          <h1 className="ta-subpage-title">{t('settings.title')}</h1>
          <div className="ta-settings-segmented" role="tablist" aria-label={t('settings.title')}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'devices'}
              data-testid="ta-settings-tab-devices"
              className={`ta-settings-seg-btn${activeTab === 'devices' ? ' ta-active' : ''}`}
              onClick={() => onSelectTab('devices')}
            >
              <span>{t('settings.tabDevices')}</span>
              {pendingPeerCount > 0 && <span className="ta-settings-tab-dot" aria-hidden="true" />}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'workspace'}
              data-testid="ta-settings-tab-workspace"
              className={`ta-settings-seg-btn${activeTab === 'workspace' ? ' ta-active' : ''}`}
              onClick={() => onSelectTab('workspace')}
            >
              <span>{t('settings.tabWorkspace')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'models'}
              data-testid="ta-settings-tab-models"
              className={`ta-settings-seg-btn${activeTab === 'models' ? ' ta-active' : ''}`}
              onClick={() => onSelectTab('models')}
            >
              <span>{t('settings.tabModels')}</span>
            </button>
          </div>
        </div>

        {activeTab === 'devices' && (
          <div className="ta-settings-pane" role="tabpanel">
            <section className="ta-card" data-testid="ta-settings-peers">
              <div className="ta-card-title">{t('settings.peersTitle')}</div>
              <div className="ta-pair-actions ta-pair-actions-wide">
                <button type="button" className="ta-pair-chip-btn" data-testid="ta-quick-pair-code-btn" onClick={onQuickGenerateCode}>
                  <IconLinkOutlineRegular size={12} />
                  <span>{t('sidebar.pairCode')}</span>
                </button>
                <button type="button" className="ta-pair-chip-btn" data-testid="ta-open-lan-join-btn" onClick={() => onOpenPairing('lan')}>
                  <IconPlusOutlineRegular size={12} />
                  <span>{t('sidebar.joinLan')}</span>
                </button>
                <button type="button" className="ta-pair-chip-btn" data-testid="ta-open-tailnet-btn" onClick={() => onOpenPairing('tailnet')}>
                  <IconGlobeOutlineRegular size={12} />
                  <span>{t('sidebar.tailnetAdd')}</span>
                </button>
                <button type="button" className="ta-pair-chip-btn" data-testid="ta-join-lan-room-btn" onClick={onOpenJoinLanRoom}>
                  <IconLinkOutlineRegular size={12} />
                  <span>{t('sidebar.joinLanRoom')}</span>
                </button>
              </div>

              {activeCode && secsLeft > 0 && (
                <div className="ta-active-code-card" data-testid="ta-sidebar-active-code">
                  <div className="ta-active-code-top">
                    <span className="ta-active-code-digits">{activeCode.code}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <span className="ta-active-code-ttl">
                        {formatTemplate(t('sidebar.codeCountdown'), { secs: secsLeft })}
                      </span>
                      <button type="button" className="ta-icon-btn" aria-label={t('common.copy')} onClick={handleCopyCode}>
                        <IconCopyOutlineRegular size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {snapshot && snapshot.pendingMatches.length > 0 && (
                <div className="ta-settings-list-block">
                  <div className="ta-subhead">{t('sidebar.pending')}</div>
                  {snapshot.pendingMatches.map((p) => (
                    <div key={p.peerId} className="ta-peer-card">
                      <div className="ta-peer-card-head">
                        <span className="ta-peer-card-name">
                          <StateDot state={p.tombstoned ? 'error' : 'warning'} size={7} />
                          <span>{p.displayName}</span>
                        </span>
                        <Tag tone={p.tombstoned ? 'danger' : 'warning'}>
                          {p.tombstoned ? t('sidebar.dismatchedBadge') : t('sidebar.pendingBadge')}
                        </Tag>
                      </div>
                      <div className="ta-peer-card-meta">@{p.agentHandle} · {p.tailscaleLogin || p.endpoint}</div>
                      <div className="ta-peer-card-actions">
                        <button type="button" className="ta-mini-btn ta-primary" onClick={() => onApprovePending(p.peerId)}>
                          {t('sidebar.approve')}
                        </button>
                        <button type="button" className="ta-mini-btn ta-danger" onClick={() => onRequestDismatch(p.peerId, p.displayName)}>
                          {t('sidebar.block')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="ta-settings-list-block">
                <div className="ta-subhead">{t('sidebar.matched')}</div>
                {!snapshot || snapshot.peers.length === 0 ? (
                  <div className="ta-empty-hint">{t('sidebar.noMatched')}</div>
                ) : (
                  snapshot.peers.map((p) => {
                    const trustLabel =
                      p.trustSource === 'lan-code'
                        ? t('sidebar.lan')
                        : p.sameAccount
                          ? t('sidebar.sameAccount')
                          : t('sidebar.shared');
                    return (
                      <div key={p.peerId} className="ta-peer-card" data-testid={`ta-peer-${p.peerId}`}>
                        <div className="ta-peer-card-head">
                          <span className="ta-peer-card-name">
                            <StateDot state={p.connected ? 'done' : 'idle'} size={7} />
                            <span>{p.displayName}</span>
                          </span>
                          <Tag tone={p.trustSource === 'lan-code' ? 'neutral' : p.sameAccount ? 'info' : 'warning'}>
                            {trustLabel}
                          </Tag>
                        </div>
                        <div className="ta-peer-card-meta">
                          @{p.agentHandle} · {p.connected ? t('common.online') : t('common.offline')}
                        </div>
                        <div className="ta-peer-card-actions">
                          <button type="button" className="ta-mini-btn ta-danger" onClick={() => onRequestDismatch(p.peerId, p.displayName)}>
                            {t('sidebar.dismatch')}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="ta-settings-list-block">
                <div className="ta-subhead">{t('sidebar.discovered')}</div>
                {discoveredFiltered.length === 0 ? (
                  <div className="ta-empty-hint">{t('sidebar.noDiscovered')}</div>
                ) : (
                  discoveredFiltered.map((d) => {
                    const endpoint = `${d.host}:${d.port}`;
                    const isTailnet = d.source === 'tailnet';
                    const badgeText = isTailnet
                      ? (d.sameAccount ? t('sidebar.sameAccount') : t('sidebar.shared'))
                      : d.source === 'lan-mdns'
                        ? t('sidebar.lan')
                        : 'manual';
                    const dotState = isTailnet ? (d.tailagentReachable ? 'done' : d.online ? 'warning' : 'idle') : 'done';
                    return (
                      <div key={d.key} className="ta-peer-card" data-testid={`ta-discovered-${d.key}`}>
                        <div className="ta-peer-card-head">
                          <span className="ta-peer-card-name">
                            <StateDot state={dotState} size={7} />
                            <span>{d.displayName}</span>
                          </span>
                          <Tag tone={isTailnet && d.sameAccount ? 'info' : 'neutral'}>{badgeText}</Tag>
                        </div>
                        <div className="ta-peer-card-meta">
                          {endpoint}{d.agentHandle ? ` · @${d.agentHandle}` : ''}
                        </div>
                        <div className="ta-peer-card-actions">
                          {isTailnet && d.tailagentReachable ? (
                            <button type="button" className="ta-mini-btn ta-primary" onClick={() => onMatchTailnet(endpoint, d.displayName)}>
                              {t('sidebar.match')}
                            </button>
                          ) : isTailnet ? (
                            <span className="ta-peer-status-hint">
                              {d.online ? formatTemplate(t('sidebar.tailagentNotRunning'), { port: d.port }) : t('common.offline')}
                            </span>
                          ) : (
                            <button type="button" className="ta-mini-btn" onClick={() => onOpenPairing('lan', endpoint)}>
                              {t('sidebar.joinWithCode')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {snapshot && snapshot.tombstones.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <button type="button" className="ta-collapse-btn" onClick={() => setTombstonesOpen((v) => !v)}>
                    {tombstonesOpen ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
                    <span>{formatTemplate(t('sidebar.tombstones'), { count: snapshot.tombstones.length })}</span>
                  </button>
                  {tombstonesOpen && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                      <div className="ta-empty-hint">{t('sidebar.tombstoneHint')}</div>
                      {snapshot.tombstones.map((tb) => (
                        <div key={tb.peerId} className="ta-tombstone-row">
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                            <span className="ta-mono-muted">{tb.peerId}</span>
                            <Tag tone="danger">{t('sidebar.dismatchedBadge')}</Tag>
                          </div>
                          <div style={{ opacity: 0.8 }}>{tb.reason}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>

            <FleetView
              embedded
              snapshot={snapshot}
              fleet={fleet}
              t={t}
              onRefresh={onRefreshFleet}
              onRegisterRepo={onRegisterRepo}
              onRefreshProject={onRefreshProject}
              onJumpToTask={onJumpToTask}
              onStopTask={onStopTask}
              onTriggerBlindReview={onTriggerBlindReview}
              onRunGcAudit={onRunGcAudit}
              onConfirmGcCleanup={onConfirmGcCleanup}
              onDismissGcAudit={onDismissGcAudit}
              onInspectMergeStack={onInspectMergeStack}
              onExecuteTaskMerge={onExecuteTaskMerge}
              onExecuteMergeStack={onExecuteMergeStack}
            />
          </div>
        )}

        {activeTab === 'models' && (
          <div className="ta-settings-pane" role="tabpanel">
            <section className="ta-card">
              <div className="ta-card-title">{t('settings.identityTitle')}</div>
              <div className="ta-form-two-col">
                <div className="ta-field">
                  <label className="ta-field-label" htmlFor="ta-set-display-name">{t('modal.profile.displayNameLabel')}</label>
                  <Input
                    id="ta-set-display-name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                </div>
                <div className="ta-field">
                  <label className="ta-field-label" htmlFor="ta-set-handle">{t('modal.profile.agentHandleLabel')}</label>
                  <Input
                    id="ta-set-handle"
                    value={agentHandle}
                    onChange={(e) => setAgentHandle(e.target.value)}
                  />
                </div>
              </div>
              <div className="ta-card-footer-row">
                <span className="ta-mono-muted">
                  {snapshot ? `${snapshot.self.peerId} · :${snapshot.self.peerPort} · v${snapshot.self.pluginVersion ?? '0.8.3'}` : ''}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={savingProfile || !displayName.trim() || !agentHandle.trim()}
                  onClick={() => void handleSaveIdentity()}
                >
                  {t('modal.profile.save')}
                </Button>
              </div>
            </section>

            <section className="ta-card">
              <div className="ta-card-title">{t('settings.defaultsTitle')}</div>

              <div className="ta-field">
                <span className="ta-field-label">{t('settings.permissionPresetLabel')}</span>
                <div className="ta-seg-row">
                  {PERMISSION_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      data-testid={`ta-perm-${preset}`}
                      className={`ta-seg-btn${permPreset === preset ? ' ta-active' : ''}`}
                      onClick={() => setPermPreset(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ta-form-two-col">
                <div className="ta-field">
                  <label className="ta-field-label" htmlFor="ta-set-mouth-provider">{t('settings.mouthProviderLabel')}</label>
                  <Input
                    id="ta-set-mouth-provider"
                    value={mouthProvider}
                    placeholder="deepseek-official"
                    onChange={(e) => setMouthProvider(e.target.value)}
                  />
                </div>
                <div className="ta-field">
                  <label className="ta-field-label" htmlFor="ta-set-mouth-model">{t('settings.mouthModelLabel')}</label>
                  <Input
                    id="ta-set-mouth-model"
                    data-testid="ta-settings-mouth-model"
                    value={mouthModel}
                    placeholder={t('settings.mouthModelPlaceholder')}
                    onChange={(e) => setMouthModel(e.target.value)}
                  />
                </div>
              </div>

              <div className="ta-form-two-col">
                <div className="ta-field">
                  <label className="ta-field-label" htmlFor="ta-set-brain-model">{t('settings.brainModelLabel')}</label>
                  <div className="ta-inline-pair">
                    <Input value={brainCli} onChange={(e) => setBrainCli(e.target.value)} />
                    <Input id="ta-set-brain-model" value={brainModel} onChange={(e) => setBrainModel(e.target.value)} />
                  </div>
                </div>
                <div className="ta-field">
                  <label className="ta-field-label" htmlFor="ta-set-hand-model">{t('settings.handModelLabel')}</label>
                  <div className="ta-inline-pair">
                    <Input value={handCli} onChange={(e) => setHandCli(e.target.value)} />
                    <Input id="ta-set-hand-model" value={handModel} onChange={(e) => setHandModel(e.target.value)} />
                  </div>
                </div>
              </div>

              <div className="ta-card-footer-row">
                <span className="ta-mono-muted">
                  {snapshot?.handRunners?.length
                    ? formatTemplate(t('fleet.settingsRunners'), { runners: snapshot.handRunners.join(', ') })
                    : ''}
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="ta-settings-save-defaults"
                  disabled={savingDefaults}
                  onClick={() => void handleSaveDefaults()}
                >
                  {t('settings.saveDefaults')}
                </Button>
              </div>
            </section>
          </div>
        )}

        {activeTab === 'workspace' && (
          <div className="ta-settings-pane" role="tabpanel">
            <section className="ta-card" data-testid="ta-settings-home-workspace">
              <div className="ta-card-head-row">
                <div className="ta-settings-ws-title-group">
                  <div className="ta-card-title">{t('settings.homeWsTitle')}</div>
                  {snapshot?.homeWorkspace && !snapshot.homeWorkspace.isDefault && (
                    <Tag tone="info">{t('settings.homeWsCustomTag')}</Tag>
                  )}
                </div>
                {snapshot?.homeWorkspace && !snapshot.homeWorkspace.isDefault && (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-testid="ta-home-ws-reset-btn"
                    disabled={savingHomeWs}
                    onClick={async () => {
                      setSavingHomeWs(true);
                      setHomeWsError(null);
                      try {
                        await onSetHomeWorkspace({ resetDefault: true });
                      } catch (err) {
                        setHomeWsError(err instanceof Error ? err.message : String(err));
                      } finally {
                        setSavingHomeWs(false);
                      }
                    }}
                  >
                    {t('settings.homeWsReset')}
                  </Button>
                )}
              </div>

              {snapshot?.homeWorkspace && (
                <div className="ta-home-ws-summary">
                  <div className="ta-home-ws-current-path" data-testid="ta-home-ws-current-path" title={snapshot.homeWorkspace.path}>
                    <IconFolderOpenOutlineRegular size={14} />
                    <span>{snapshot.homeWorkspace.path}</span>
                  </div>
                  <div className="ta-home-ws-meta-line" data-testid="ta-home-ws-meta">
                    {formatTemplate(t('settings.homeWsMeta'), {
                      rooms: snapshot.homeWorkspace.roomMemoryCount,
                      skills: snapshot.homeWorkspace.skillCount,
                      tasks: snapshot.homeWorkspace.localTaskCount ?? (snapshot.localTaskPool?.length ?? 0),
                    })}
                  </div>
                </div>
              )}

              <div className="ta-home-ws-switch-row">
                <Input
                  id="ta-home-ws-input"
                  data-testid="ta-home-ws-input"
                  value={homeWsInput}
                  placeholder={t('settings.homeWsPathPlaceholder')}
                  onChange={(e) => {
                    setHomeWsInput(e.target.value);
                    if (homeWsError) setHomeWsError(null);
                  }}
                />
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="ta-home-ws-apply-btn"
                  disabled={savingHomeWs || !homeWsInput.trim()}
                  onClick={async () => {
                    setSavingHomeWs(true);
                    setHomeWsError(null);
                    try {
                      await onSetHomeWorkspace({ path: homeWsInput.trim() });
                    } catch (err) {
                      setHomeWsError(err instanceof Error ? err.message : String(err));
                    } finally {
                      setSavingHomeWs(false);
                    }
                  }}
                >
                  {t('settings.homeWsApply')}
                </Button>
              </div>
              {homeWsError && <div className="ta-form-error" data-testid="ta-home-ws-error">{homeWsError}</div>}

              <div className="ta-home-ws-policy-row">
                <div className="ta-home-ws-policy-copy">
                  <span className="ta-home-ws-policy-label">{t('settings.homeWsAutoApproveLabel')}</span>
                  <span className="ta-home-ws-policy-hint" id="ta-home-ws-auto-approve-hint">
                    {t('settings.homeWsAutoApproveHint')}
                  </span>
                </div>
                <div data-testid="ta-home-ws-auto-approve">
                  <Switch
                    checked={snapshot?.homeWorkspace?.autoApproveBoundWorkspaceFiles ?? true}
                    disabled={savingHomeWsPolicy}
                    label={t('settings.homeWsAutoApproveLabel')}
                    describedBy="ta-home-ws-auto-approve-hint"
                    onChange={async (next) => {
                      setSavingHomeWsPolicy(true);
                      try {
                        await onUpdateHomeWorkspacePolicy({ autoApproveBoundWorkspaceFiles: next });
                      } finally {
                        setSavingHomeWsPolicy(false);
                      }
                    }}
                  />
                </div>
              </div>

              <div className="ta-home-ws-policy-row">
                <div className="ta-home-ws-policy-copy">
                  <span className="ta-home-ws-policy-label">{t('settings.homeWsSyncSidebarLabel')}</span>
                  <span className="ta-home-ws-policy-hint" id="ta-home-ws-sync-sidebar-hint">
                    {t('settings.homeWsSyncSidebarHint')}
                  </span>
                </div>
                <div data-testid="ta-home-ws-sync-sidebar">
                  <Switch
                    checked={snapshot?.homeWorkspace?.syncHomeWorkspaceToDshSidebar ?? true}
                    disabled={savingHomeWsPolicy}
                    label={t('settings.homeWsSyncSidebarLabel')}
                    describedBy="ta-home-ws-sync-sidebar-hint"
                    onChange={async (next) => {
                      setSavingHomeWsPolicy(true);
                      try {
                        await onUpdateHomeWorkspacePolicy({ syncHomeWorkspaceToDshSidebar: next });
                      } finally {
                        setSavingHomeWsPolicy(false);
                      }
                    }}
                  />
                </div>
              </div>

              <div className="ta-home-ws-policy-row">
                <div className="ta-home-ws-policy-copy">
                  <span className="ta-home-ws-policy-label">{t('settings.desktopNotifyLabel')}</span>
                  <span className="ta-home-ws-policy-hint" id="ta-desktop-notify-hint">
                    {desktopNotifyDenied ? t('settings.desktopNotifyDenied') : t('settings.desktopNotifyHint')}
                  </span>
                </div>
                <div data-testid="ta-desktop-notify-toggle">
                  <Switch
                    checked={desktopNotifyEnabled}
                    label={t('settings.desktopNotifyLabel')}
                    describedBy="ta-desktop-notify-hint"
                    onChange={async (next) => {
                      setDesktopNotifyDenied(false);
                      if (next && typeof window !== 'undefined' && 'Notification' in window) {
                        if (window.Notification.permission === 'default') {
                          const perm = await window.Notification.requestPermission().catch(() => 'denied' as NotificationPermission);
                          if (perm !== 'granted') {
                            setDesktopNotifyDenied(true);
                            writeDesktopNotificationEnabled(false);
                            setDesktopNotifyEnabled(false);
                            return;
                          }
                        } else if (window.Notification.permission === 'denied') {
                          setDesktopNotifyDenied(true);
                          writeDesktopNotificationEnabled(false);
                          setDesktopNotifyEnabled(false);
                          return;
                        }
                      }
                      writeDesktopNotificationEnabled(next);
                      setDesktopNotifyEnabled(next);
                    }}
                  />
                </div>
              </div>

              {snapshot?.homeWorkspace?.contextOrchestration && (
                <div className="ta-ctx-orch-section" data-testid="ta-context-orchestration">
                  <div className="ta-ctx-orch-head">
                    <span className="ta-home-ws-policy-label">{t('settings.ctxOrchTitle')}</span>
                    <div className="ta-ctx-orch-head-right">
                      {snapshot.homeWorkspace.contextOrchestration.promotionCandidateCount > 0 && (
                        <span data-testid="ta-ctx-orch-promo-badge">
                          <Tag tone="warning">
                            {formatTemplate(t('settings.ctxOrchPromoBadge'), {
                              count: snapshot.homeWorkspace.contextOrchestration.promotionCandidateCount,
                            })}
                          </Tag>
                        </span>
                      )}
                      {snapshot.homeWorkspace.contextOrchestration.activeCases.length > 0 && (
                        <button
                          type="button"
                          className="ta-ctx-orch-toggle"
                          data-testid="ta-ctx-orch-toggle-cases"
                          aria-expanded={caseLawOpen}
                          onClick={() => setCaseLawOpen((prev) => !prev)}
                        >
                          <span>
                            {caseLawOpen ? t('settings.ctxOrchHideCases') : t('settings.ctxOrchInspectCases')}
                          </span>
                          {caseLawOpen
                            ? <IconChevronDownOutlineRegular size={12} />
                            : <IconChevronRightOutlineRegular size={12} />}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="ta-ctx-orch-metrics" data-testid="ta-ctx-orch-metrics">
                    <div className="ta-ctx-orch-metric">
                      <span className="ta-ctx-orch-metric-label">{t('settings.ctxOrchL1Label')}</span>
                      <span className="ta-ctx-orch-metric-value ta-mono" data-testid="ta-ctx-orch-l1">
                        {formatTemplate(t('settings.ctxOrchL1Value'), {
                          tokens: snapshot.homeWorkspace.contextOrchestration.constitutionTokens,
                          budget: snapshot.homeWorkspace.contextOrchestration.constitutionBudget,
                        })}
                      </span>
                    </div>
                    <div className="ta-ctx-orch-metric">
                      <span className="ta-ctx-orch-metric-label">{t('settings.ctxOrchL2Label')}</span>
                      <span className="ta-ctx-orch-metric-value" data-testid="ta-ctx-orch-l2">
                        {formatTemplate(t('settings.ctxOrchL2Value'), {
                          count: snapshot.homeWorkspace.contextOrchestration.skillsCount,
                        })}
                      </span>
                    </div>
                    <div className="ta-ctx-orch-metric">
                      <span className="ta-ctx-orch-metric-label">{t('settings.ctxOrchL3Label')}</span>
                      <span className="ta-ctx-orch-metric-value" data-testid="ta-ctx-orch-l3">
                        {formatTemplate(t('settings.ctxOrchL3Value'), {
                          count: snapshot.homeWorkspace.contextOrchestration.activeCaseLawCount,
                        })}
                      </span>
                    </div>
                  </div>

                  {snapshot.homeWorkspace.contextOrchestration.activeCases.length === 0 ? (
                    <div className="ta-ctx-orch-empty">{t('settings.ctxOrchEmptyCases')}</div>
                  ) : (
                    caseLawOpen && (
                      <div className="ta-ctx-orch-cases" data-testid="ta-ctx-orch-cases-list">
                        {snapshot.homeWorkspace.contextOrchestration.activeCases.map((item) => (
                          <article key={item.id} className="ta-ctx-case-row" data-testid={`ta-ctx-case-${item.id}`}>
                            <div className="ta-ctx-case-head">
                              <span className="ta-ctx-case-id">{item.id}</span>
                              <Tag tone="neutral">{item.scope}</Tag>
                              <span className="ta-ctx-case-hits">
                                {formatTemplate(t('settings.ctxOrchHits'), { hits: item.hits })}
                              </span>
                              {item.promotionCandidate && (
                                <Tag tone="warning">{t('settings.ctxOrchPromoTag')}</Tag>
                              )}
                            </div>
                            <dl className="ta-ctx-case-fields">
                              <div className="ta-ctx-case-field">
                                <dt>{t('settings.ctxOrchFieldTrigger')}</dt>
                                <dd>{item.trigger}</dd>
                              </div>
                              <div className="ta-ctx-case-field">
                                <dt>{t('settings.ctxOrchFieldWrongMove')}</dt>
                                <dd>{item.wrongMove}</dd>
                              </div>
                              <div className="ta-ctx-case-field">
                                <dt>{t('settings.ctxOrchFieldRuling')}</dt>
                                <dd>{item.ruling}</dd>
                              </div>
                              <div className="ta-ctx-case-field">
                                <dt>{t('settings.ctxOrchFieldEvidence')}</dt>
                                <dd>{item.evidence}</dd>
                              </div>
                            </dl>
                          </article>
                        ))}
                      </div>
                    )
                  )}

                  {/* Quiet 1-line Same-Account P2P Asset Sync status */}
                  <div className="ta-asset-sync-row" data-testid="ta-asset-sync-row">
                    <span className="ta-asset-sync-meta ta-tabular">
                      {formatTemplate(t('assetSync.statusLine'), {
                        peers: snapshot.assetSync?.connectedSameAccountPeers ?? 0,
                        time: snapshot.assetSync?.lastSyncedAt
                          ? formatShortTime(snapshot.assetSync.lastSyncedAt)
                          : t('assetSync.never'),
                      })}
                    </span>
                    {onSyncAssetsNow && (
                      <button
                        type="button"
                        className="ta-asset-sync-btn"
                        data-testid="ta-asset-sync-now-btn"
                        disabled={syncingAssets}
                        onClick={async () => {
                          setSyncingAssets(true);
                          try {
                            await onSyncAssetsNow();
                          } finally {
                            setSyncingAssets(false);
                          }
                        }}
                      >
                        {syncingAssets ? t('assetSync.syncing') : t('assetSync.syncNow')}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Collapsible Background Watches section (NO new top-level tabs!) */}
              <div className="ta-watches-section" data-testid="ta-settings-watches">
                <div className="ta-ctx-orch-head">
                  <button
                    type="button"
                    className="ta-ctx-orch-toggle"
                    data-testid="ta-watches-collapse-btn"
                    aria-expanded={watchesOpen}
                    onClick={() => setWatchesOpen((prev) => !prev)}
                  >
                    {watchesOpen ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
                    <span className="ta-home-ws-policy-label">{t('watches.title')}</span>
                    <span className="ta-watches-count ta-tabular">{(snapshot?.studioWatches ?? []).length}</span>
                  </button>
                  {onCreateWatch && (
                    <button
                      type="button"
                      className="ta-asset-sync-btn"
                      data-testid="ta-watch-new-toggle-btn"
                      onClick={() => {
                        setWatchesOpen(true);
                        setCreatingWatch((v) => !v);
                      }}
                    >
                      + {t('watches.newBtn')}
                    </button>
                  )}
                </div>

                {watchesOpen && (
                  <>
                    {creatingWatch && onCreateWatch && (
                      <div className="ta-watch-create-form" data-testid="ta-watch-create-form">
                        <div className="ta-watch-kind-pills">
                          {(['pr_ci', 'task_finish', 'schedule'] as const).map((k) => (
                            <button
                              key={k}
                              type="button"
                              className={`ta-ins-mode-chip${watchKind === k ? ' ta-active' : ''}`}
                              onClick={() => setWatchKind(k)}
                            >
                              {k === 'pr_ci'
                                ? t('watches.kindPrCi')
                                : k === 'task_finish'
                                  ? t('watches.kindTaskFinish')
                                  : t('watches.kindSchedule')}
                            </button>
                          ))}
                        </div>
                        <div className="ta-watch-form-row">
                          <Input
                            value={watchName}
                            placeholder={t('watches.namePlaceholder')}
                            onChange={(e) => setWatchName(e.target.value)}
                          />
                          {watchKind !== 'schedule' && (
                            <Input
                              value={watchTarget}
                              placeholder={watchKind === 'pr_ci' ? t('watches.prPlaceholder') : t('watches.taskPlaceholder')}
                              onChange={(e) => setWatchTarget(e.target.value)}
                            />
                          )}
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={!watchName.trim() || (watchKind !== 'schedule' && !watchTarget.trim())}
                            onClick={async () => {
                              await onCreateWatch({
                                kind: watchKind,
                                name: watchName.trim(),
                                ...(activeRoom ? { roomId: activeRoom.roomId } : {}),
                                ...(watchKind === 'pr_ci' ? { prRef: watchTarget.trim() } : {}),
                                ...(watchKind === 'task_finish' ? { taskId: watchTarget.trim() } : {}),
                                ...(watchKind === 'schedule' ? { preset: 'workspace_hygiene' as const } : {}),
                              });
                              setWatchName('');
                              setWatchTarget('');
                              setCreatingWatch(false);
                            }}
                          >
                            {t('watches.createBtn')}
                          </Button>
                        </div>
                        {watchKind === 'schedule' && (
                          <div className="ta-home-ws-policy-hint">{t('watches.hygienePreset')}</div>
                        )}
                      </div>
                    )}

                    {(snapshot?.studioWatches ?? []).length === 0 ? (
                      <div className="ta-ctx-orch-empty">{t('watches.empty')}</div>
                    ) : (
                      <div className="ta-watches-list" data-testid="ta-watches-list">
                        {(snapshot?.studioWatches ?? []).map((w) => {
                          const dotTone =
                            w.status === 'active'
                              ? 'ta-dot-green'
                              : w.status === 'error' || w.status === 'triggered'
                                ? 'ta-dot-amber'
                                : 'ta-dot-muted';
                          return (
                            <div key={w.watchId} className="ta-watch-row" data-testid={`ta-watch-row-${w.watchId}`}>
                              <div className="ta-watch-row-main">
                                <div className="ta-watch-row-top">
                                  <span className={`ta-ins-dot ${dotTone}`} aria-hidden="true" />
                                  <span className="ta-watch-name">{w.name}</span>
                                  <span className="ta-watch-kind-tag ta-mono">{w.kind}</span>
                                </div>
                                <div className="ta-watch-status-text">
                                  {w.lastStatusText || (w.prRef ? w.prRef : w.taskId ? w.taskId : w.status)}
                                </div>
                              </div>
                              <div className="ta-watch-row-actions">
                                {onRunWatchNow && (
                                  <button
                                    type="button"
                                    className="ta-ins-text-btn"
                                    disabled={watchBusyId === w.watchId}
                                    onClick={async () => {
                                      setWatchBusyId(w.watchId);
                                      try {
                                        await onRunWatchNow(w.watchId);
                                      } finally {
                                        setWatchBusyId(null);
                                      }
                                    }}
                                  >
                                    {t('watches.runNow')}
                                  </button>
                                )}
                                {onToggleWatch && (
                                  <button
                                    type="button"
                                    className="ta-ins-text-btn"
                                    disabled={watchBusyId === w.watchId}
                                    onClick={async () => {
                                      setWatchBusyId(w.watchId);
                                      try {
                                        await onToggleWatch(w.watchId, w.status === 'active');
                                      } finally {
                                        setWatchBusyId(null);
                                      }
                                    }}
                                  >
                                    {w.status === 'active' ? t('watches.pause') : t('watches.resume')}
                                  </button>
                                )}
                                {onDeleteWatch && (
                                  <button
                                    type="button"
                                    className="ta-ins-text-btn ta-watch-del-btn"
                                    disabled={watchBusyId === w.watchId}
                                    onClick={async () => {
                                      setWatchBusyId(w.watchId);
                                      try {
                                        await onDeleteWatch(w.watchId);
                                      } finally {
                                        setWatchBusyId(null);
                                      }
                                    }}
                                  >
                                    {t('watches.delete')}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>

            <section className="ta-card" data-testid="ta-settings-room-workspaces">
              <div className="ta-card-head-row">
                <div className="ta-settings-ws-title-group">
                  <div className="ta-card-title">{t('settings.roomWorkspacesTitle')}</div>
                </div>
                {targetRoom && !isGuestInTargetRoom && targetRoom.closedAt === null && (
                  <Button
                    variant="outline"
                    size="sm"
                    data-testid="ta-add-workspace-btn"
                    icon={<IconPlusOutlineRegular size={13} />}
                    onClick={() => onOpenBindWorkspace(targetRoom.roomId)}
                  >
                    {t('sidebar.addWorkspace')}
                  </Button>
                )}
              </div>

              {!targetRoom ? (
                <div className="ta-empty-hint">{t('settings.roomWorkspacesNoRoom')}</div>
              ) : targetRoomWorkspaces.length === 0 ? (
                <div className="ta-empty-hint">{t('sidebar.noWorkspaces')}</div>
              ) : (
                <div className="ta-settings-ws-list">
                  {targetRoomWorkspaces.map((binding) => (
                    <div
                      key={binding.workspaceId}
                      className="ta-settings-ws-row"
                      data-testid={`ta-settings-ws-${binding.workspaceId}`}
                    >
                      <IconFolderOpenOutlineRegular size={15} />
                      <div className="ta-settings-ws-body">
                        <div className="ta-settings-ws-top">
                          <span className="ta-settings-ws-name">{binding.projectName}</span>
                          <span className="ta-mono-muted">
                            {binding.workspace.kind} · {binding.workspace.branch ?? 'detached'}
                          </span>
                          {binding.workspace.isDirty && (
                            <span
                              className="ta-ws-dirty-dot"
                              title={formatTemplate(t('sidebar.wsDirty'), { count: binding.workspace.dirtyCount })}
                            />
                          )}
                        </div>
                        <div className="ta-settings-ws-path" title={binding.workspace.path}>
                          {binding.workspace.path}
                        </div>
                      </div>
                      {!isGuestInTargetRoom && (
                        <button
                          type="button"
                          className="ta-icon-btn"
                          aria-label={t('sidebar.unbindWorkspace')}
                          onClick={() => onUnbindWorkspace(targetRoom.roomId, binding.workspaceId)}
                        >
                          <IconTrashOutlineRegular size={13} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="ta-card">
              <div className="ta-card-title">{t('settings.workspaceRootLabel')}</div>
              <div className="ta-field">
                <Input
                  id="ta-set-ws-root"
                  data-testid="ta-settings-ws-root"
                  value={wsRoot}
                  placeholder={t('settings.workspaceRootPlaceholder')}
                  onChange={(e) => setWsRoot(e.target.value)}
                />
              </div>
              <div className="ta-card-footer-row">
                <span className="ta-mono-muted">{t('settings.defaultsDesc')}</span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={savingDefaults}
                  onClick={() => void handleSaveDefaults()}
                >
                  {t('settings.saveDefaults')}
                </Button>
              </div>
            </section>

            <section className="ta-card" data-testid="ta-settings-playbooks">
              <div className="ta-card-head-row">
                <div>
                  <div className="ta-card-title">{t('settings.playbooksTitle')}</div>
                  <div className="ta-card-desc">
                    {playbooks?.available ?? snapshot?.playbooksSummary?.available
                      ? formatTemplate(t('settings.playbooksAvailable'), {
                          count: playbooks?.count ?? snapshot?.playbooksSummary?.count ?? 0,
                        })
                      : t('settings.playbooksUnavailable')}
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  icon={<IconRefreshOutlineRegular size={13} />}
                  onClick={() => void onRefreshPlaybooks()}
                >
                  {t('common.refresh')}
                </Button>
              </div>

              {playbooks?.available && (
                <>
                  <Input
                    value={pbFilter}
                    placeholder={t('settings.playbooksFilterPlaceholder')}
                    onChange={(e) => setPbFilter(e.target.value)}
                  />
                  <div className="ta-playbook-list">
                    {filteredPlaybooks.map((pb) => (
                      <div key={pb.name} className="ta-playbook-row">
                        <div className="ta-playbook-row-head">
                          <strong>{pb.name}</strong>
                          <span className="ta-mono-muted">{pb.category}</span>
                          <span className="ta-mono-muted" style={{ marginLeft: 'auto' }}>
                            {pb.classification.mutationMode} · {pb.classification.workspacePolicy}
                          </span>
                        </div>
                        <div className="ta-playbook-row-desc">{pb.title} — {pb.summary}</div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  );
}
