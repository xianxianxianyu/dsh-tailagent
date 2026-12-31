import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  buildWorkspaceAssetManifest,
  listCaseLaw,
  mergeCaseLawRecordLists,
  mergePulledWorkspaceAssets,
  pullWorkspaceAssets,
  recordCaseLaw,
  StudioWatchEngine,
  TailAgentNode,
} from '../../packages/core/lib/index.js';
import { aggregateNeedsYouItems } from '../../packages/dsh-plugin/src/client/studio/needs-you.ts';
import {
  buildStudioCommandIndex,
  filterStudioCommands,
} from '../../packages/dsh-plugin/src/client/studio/command-search.ts';

async function waitFor(predicate, label, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

test('v0.8.4 Wave 2: cross-machine ui-card submission SQLite persistence, P2P sync convergence & Needs You clearance', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ta-studio-w2-uicard-'));
  let nodeA;
  let nodeB;
  try {
    nodeA = new TailAgentNode({
      dataDir: join(tmp, 'node-a'),
      homeWorkspacePath: join(tmp, 'home-a'),
      displayName: 'Mac Studio',
      agentHandle: 'studio',
      peerHost: '127.0.0.1',
      advertisedHosts: ['127.0.0.1'],
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    nodeB = new TailAgentNode({
      dataDir: join(tmp, 'node-b'),
      homeWorkspacePath: join(tmp, 'home-b'),
      displayName: 'Linux Box',
      agentHandle: 'linux',
      peerHost: '127.0.0.1',
      advertisedHosts: ['127.0.0.1'],
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    await nodeA.start();
    await nodeB.start();

    const pairCode = nodeA.createPairingCode();
    await nodeB.matchLan({ endpoint: `127.0.0.1:${nodeA.peerPort}`, code: pairCode.code });
    await waitFor(
      () => nodeA.listMatchedPeers().some((p) => p.peerId === nodeB.peerId && p.connected),
      'nodeA connected to nodeB',
    );

    const room = nodeA.createRoom({ name: 'Sync Room', peerIds: [nodeB.peerId] });
    await waitFor(
      () => nodeB.listRooms().some((r) => r.roomId === room.roomId),
      'room synced to nodeB',
    );

    const cardJson = JSON.stringify({
      kind: 'confirm',
      title: 'Promote release build',
      actions: [{ id: 'approve', label: 'Promote', tone: 'primary' }],
    });
    const cardMsg = await nodeA.rooms.sendAgentMessage({
      roomId: room.roomId,
      content: `Ready to promote:\n\`\`\`ui-card\n${cardJson}\n\`\`\``,
      chainId: 'ch_uicardsync1',
      hop: 1,
    });
    await waitFor(
      () => nodeB.getRoomMessages(room.roomId).some((m) => m.messageId === cardMsg.messageId),
      'ui-card message replicated to nodeB',
    );

    // Before submission: Needs You on Machine B shows the pending ui-card!
    const beforeItemsB = aggregateNeedsYouItems({
      snapshot: nodeB.getState(),
      messagesByRoom: { [room.roomId]: nodeB.getRoomMessages(room.roomId) },
      isCardSubmitted: () => false,
    });
    assert.ok(beforeItemsB.some((i) => i.kind === 'ui_card' && i.cardTitle === 'Promote release build'));

    // Submit ui-card on Machine A -> SQLite persistence + P2P replication to Machine B
    const submitted = nodeA.submitRoomUiCard({
      roomId: room.roomId,
      messageId: cardMsg.messageId,
      cardIndex: 0,
      summary: 'Promote',
      payloadJson: JSON.stringify({ kind: 'confirm', actionId: 'approve' }),
    });
    assert.equal(submitted.summary, 'Promote');

    await waitFor(
      () => nodeB.listRoomUiCardSubmissions(room.roomId).some((s) => s.cardKey === submitted.cardKey),
      'ui_card.submitted replicated to nodeB SQLite',
    );

    const subsOnB = nodeB.listRoomUiCardSubmissions(room.roomId);
    assert.equal(subsOnB[0].summary, 'Promote');
    assert.equal(subsOnB[0].submittedByPeerId, nodeA.peerId);

    // After P2P convergence: Needs You on Machine B immediately clears that ui-card (without localStorage)!
    const afterItemsB = aggregateNeedsYouItems({
      snapshot: nodeB.getState(),
      messagesByRoom: { [room.roomId]: nodeB.getRoomMessages(room.roomId) },
      isCardSubmitted: () => false,
    });
    assert.equal(afterItemsB.some((i) => i.kind === 'ui_card'), false);
  } finally {
    await Promise.allSettled([nodeA?.stop(), nodeB?.stop()]);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.8.4 Wave 2: Case Law CRDT merge, secret guard refusal, Skills LWW & same-account P2P asset sync (guest 403)', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ta-studio-w2-assets-'));
  let ownerA;
  let ownerB;
  let guestC;
  try {
    // 1. Pure CRDT merge invariants: union + Math.max(hits) + newest updatedAt + promotionCandidate monotonicity
    const merged = mergeCaseLawRecordLists(
      [
        {
          id: 'CL-001',
          scope: 'tailagent',
          hits: 2,
          status: 'active',
          updatedAt: '2026-12-29T10:00:00.000Z',
          trigger: 'Old trigger',
          wrongMove: 'Old wrong move',
          ruling: 'Old ruling',
          evidence: 'commit-1',
          promotionCandidate: false,
        },
        {
          id: 'CL-002',
          scope: 'tailagent',
          hits: 1,
          status: 'active',
          updatedAt: '2026-12-29T11:00:00.000Z',
          trigger: 'Mac-only lesson',
          wrongMove: 'Wrong move A',
          ruling: 'Mac ruling',
          evidence: 'test-A',
          promotionCandidate: false,
        },
      ],
      [
        {
          id: 'CL-001',
          scope: 'tailagent',
          hits: 4,
          status: 'active',
          updatedAt: '2026-12-29T12:00:00.000Z',
          trigger: 'Updated trigger',
          wrongMove: 'Updated wrong move',
          ruling: 'Updated ruling',
          evidence: 'commit-2',
          promotionCandidate: true,
        },
        {
          id: 'CL-003',
          scope: 'tailagent',
          hits: 1,
          status: 'active',
          updatedAt: '2026-12-29T11:30:00.000Z',
          trigger: 'Linux-only lesson',
          wrongMove: 'Wrong move B',
          ruling: 'Linux ruling',
          evidence: 'test-B',
          promotionCandidate: false,
        },
      ],
    );
    assert.equal(merged.length, 3);
    const cl1 = merged.find((r) => r.id === 'CL-001');
    assert.equal(cl1.hits, 4);
    assert.equal(cl1.ruling, 'Updated ruling');
    assert.equal(cl1.promotionCandidate, true);
    assert.ok(merged.some((r) => r.id === 'CL-002' && r.ruling === 'Mac ruling'));
    assert.ok(merged.some((r) => r.id === 'CL-003' && r.ruling === 'Linux ruling'));

    // 2. Hard secret guard refuses exporting OR accepting secret-bearing assets!
    const secretHome = join(tmp, 'secret-home');
    mkdirSync(join(secretHome, 'skills', 'bad-skill'), { recursive: true });
    writeFileSync(
      join(secretHome, 'skills', 'bad-skill', 'SKILL.md'),
      '---\nname: bad-skill\n---\nAPI key: sk-1234567890abcdef1234567890abcdef\n',
      'utf8',
    );
    assert.throws(
      () => pullWorkspaceAssets({ homePath: secretHome, paths: ['skills/bad-skill/SKILL.md'] }),
      (err) => err?.code === 'SECRET_DETECTED',
    );
    assert.throws(
      () =>
        mergePulledWorkspaceAssets({
          homePath: secretHome,
          files: [
            {
              relativePath: 'skills/injected/SKILL.md',
              kind: 'skill',
              sha256: 'deadbeef',
              updatedAtMs: Date.now(),
              content: 'token: ghp_abcdefghijklmnopqrstuvwxyz1234567890\n',
            },
          ],
        }),
      (err) => err?.code === 'SECRET_DETECTED',
    );

    // 3. Live 2-node same-account P2P Case Law + Skill sync + strict 403 for guest
    const homeA = join(tmp, 'home-a');
    const homeB = join(tmp, 'home-b');
    ownerA = new TailAgentNode({
      dataDir: join(tmp, 'node-a'),
      homeWorkspacePath: homeA,
      displayName: 'Mac Studio',
      agentHandle: 'studio',
      peerHost: '127.0.0.1',
      advertisedHosts: ['127.0.0.1'],
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    ownerB = new TailAgentNode({
      dataDir: join(tmp, 'node-b'),
      homeWorkspacePath: homeB,
      displayName: 'Linux GPU',
      agentHandle: 'linux',
      peerHost: '127.0.0.1',
      advertisedHosts: ['127.0.0.1'],
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    guestC = new TailAgentNode({
      dataDir: join(tmp, 'node-c'),
      homeWorkspacePath: join(tmp, 'home-c'),
      displayName: 'Guest',
      agentHandle: 'guest',
      peerHost: '127.0.0.1',
      advertisedHosts: ['127.0.0.1'],
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });

    await ownerA.start();
    await ownerB.start();
    await guestC.start();

    const codeAB = ownerA.createPairingCode();
    await ownerB.matchLan({ endpoint: `127.0.0.1:${ownerA.peerPort}`, code: codeAB.code });
    const codeAC = ownerA.createPairingCode();
    await guestC.matchLan({ endpoint: `127.0.0.1:${ownerA.peerPort}`, code: codeAC.code });

    // Guest MUST get strict 403 on asset sync RPCs
    assert.throws(
      () => ownerA.getWorkspaceAssetManifest(guestC.peerId),
      (err) => err?.code === 'GUEST_FORBIDDEN' && err?.statusCode === 403,
    );
    await assert.rejects(
      () => guestC.syncAssetsWithPeer(ownerA.peerId),
      (err) => err?.code === 'GUEST_FORBIDDEN' && err?.statusCode === 403,
    );

    // Wait for initial WS connection before promoting A <-> B so on-connect sync does not race explicit sync test
    await waitFor(
      () => ownerA.listMatchedPeers().some((p) => p.peerId === ownerB.peerId && p.connected),
      'ownerA connected to ownerB over WS',
    );
    await new Promise((r) => setTimeout(r, 30));

    // Promote A <-> B to same-account
    ownerA.isSameAccountPeer = (pid) => pid === ownerB.peerId;
    ownerA.rooms.isSameAccountPeer = (pid) => pid === ownerB.peerId;
    ownerB.isSameAccountPeer = (pid) => pid === ownerA.peerId;
    ownerB.rooms.isSameAccountPeer = (pid) => pid === ownerA.peerId;

    // Concurrent Case Law on A (CL-001) and B (CL-002), plus Skill on B
    recordCaseLaw({
      homePath: homeA,
      scope: 'tailagent',
      id: 'CL-001',
      trigger: 'Merging into dirty main',
      wrongMove: 'Force checkout over uncommitted edits',
      ruling: 'Abort merge and refuse dirty target checkout',
      evidence: 'task-delivery.ts',
    });
    recordCaseLaw({
      homePath: homeB,
      scope: 'tailagent',
      id: 'CL-002',
      trigger: 'Cleaning worktrees',
      wrongMove: 'Remove primary repo root checkout',
      ruling: 'Dual-verify .git file and worktree list before remove',
      evidence: 'worktree-guard',
    });
    mkdirSync(join(homeB, 'skills', 'review-diff'), { recursive: true });
    const skillPathB = join(homeB, 'skills', 'review-diff', 'SKILL.md');
    writeFileSync(skillPathB, '---\nname: review-diff\ndescription: Structured diff review\n---\nCheck invariants.\n', 'utf8');
    const newerSec = (Date.now() + 5000) / 1000;
    utimesSync(skillPathB, newerSec, newerSec);

    // Sync from A <-> B: BOTH machines must end up with CL-001 AND CL-002 + review-diff skill!
    const syncRes = await ownerA.syncAssetsWithPeer(ownerB.peerId);
    assert.ok(syncRes.mergedCaseFiles >= 1);
    assert.equal(syncRes.mergedSkillFiles, 1);

    const casesOnA = listCaseLaw({ homePath: homeA, scope: 'tailagent' });
    const casesOnB = listCaseLaw({ homePath: homeB, scope: 'tailagent' });
    assert.deepEqual(casesOnA.map((c) => c.id), ['CL-001', 'CL-002']);
    assert.deepEqual(casesOnB.map((c) => c.id), ['CL-001', 'CL-002']);
    assert.ok(readFileSync(join(homeA, 'skills', 'review-diff', 'SKILL.md'), 'utf8').includes('Check invariants.'));

    // One-click recordCaseLaw on ownerA automatically syncs CL-003 to ownerB!
    ownerA.recordCaseLaw({
      scope: 'tailagent',
      trigger: 'Recording one-click ruling from chat',
      wrongMove: 'Leaving ruling only on one machine',
      ruling: 'Always trigger same-account P2P asset sync after recording',
      evidence: 'room:primary#12',
    });
    await waitFor(
      () => listCaseLaw({ homePath: homeB, scope: 'tailagent' }).some((c) => c.id === 'CL-003'),
      'CL-003 auto-synced from ownerA to ownerB',
    );
    const manifestA = buildWorkspaceAssetManifest(homeA);
    assert.ok(manifestA.entries.some((e) => e.relativePath === 'memory/cases/tailagent.md'));
    assert.ok(manifestA.entries.some((e) => e.relativePath === 'skills/review-diff/SKILL.md'));
  } finally {
    await Promise.allSettled([ownerA?.stop(), ownerB?.stop(), guestC?.stop()]);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.8.4 Wave 2: Background Watch engine (pr_ci maxAttempts=2 circuit breaker, task_finish, hygiene digest, dispose, guest 403)', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ta-studio-w2-watch-'));
  let node;
  let guest;
  try {
    let probeCalls = 0;
    let autoFixCalls = 0;
    const homePath = join(tmp, 'home-w');

    // Seed a promotion-candidate Case Law record (hits >= 3) for workspace_hygiene digest
    const rec = recordCaseLaw({
      homePath,
      scope: 'global',
      trigger: 'Stale worktree accumulation',
      wrongMove: 'Leaving orphan worktrees indefinitely',
      ruling: 'Run workspace hygiene digest regularly',
      evidence: 'hygiene-test',
    });
    const globalCasePath = join(homePath, 'memory', 'cases', 'global.md');
    const bumped = readFileSync(globalCasePath, 'utf8').replace('- **Hits**: 0', '- **Hits**: 4');
    writeFileSync(globalCasePath, bumped, 'utf8');
    assert.equal(rec.id, 'CL-001');

    node = new TailAgentNode({
      dataDir: join(tmp, 'node-w'),
      homeWorkspacePath: homePath,
      displayName: 'Studio Watch',
      agentHandle: 'studio',
      peerHost: '127.0.0.1',
      advertisedHosts: ['127.0.0.1'],
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
      watchMinIntervalMs: 500,
      watchPrProbe: async () => {
        probeCalls += 1;
        return { state: 'fail', summary: `CI check unit-tests failed (#${probeCalls})` };
      },
    });
    guest = new TailAgentNode({
      dataDir: join(tmp, 'node-guest'),
      homeWorkspacePath: join(tmp, 'home-g'),
      displayName: 'Guest',
      agentHandle: 'guest',
      peerHost: '127.0.0.1',
      advertisedHosts: ['127.0.0.1'],
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    await node.start();
    await guest.start();

    // Guest 403 guard on Watch operations
    assert.throws(
      () => node.listStudioWatches(guest.peerId),
      (err) => err?.code === 'GUEST_FORBIDDEN' && err?.statusCode === 403,
    );
    assert.throws(
      () => node.createStudioWatch({ kind: 'schedule', name: 'Guest watch' }, guest.peerId),
      (err) => err?.code === 'GUEST_FORBIDDEN' && err?.statusCode === 403,
    );

    // 1. PR/CI watch with hard maxAttempts: 2 circuit breaker!
    const room = node.ensurePrimaryPersonalRoom();
    const watchEngine = new StudioWatchEngine({
      storage: node.storage,
      getHomeWorkspacePath: () => homePath,
      listWorkspaces: () => [
        {
          workspaceId: 'ws_dirty001',
          projectId: 'prj_demo001',
          peerId: node.peerId,
          kind: 'worktree',
          path: join(tmp, 'wt-dirty'),
          branch: 'feat/dirty',
          baseBranch: 'main',
          taskId: null,
          isDirty: true,
          dirtyCount: 3,
          status: 'active',
          createdAt: Date.now() - 10_000,
          updatedAt: Date.now() - 10_000,
        },
      ],
      minIntervalMs: 500,
      prProbe: async () => ({ state: 'fail', summary: 'CI unit-tests failed' }),
      onAutoFix: () => {
        autoFixCalls += 1;
      },
    });
    watchEngine.start();

    const ciWatch = watchEngine.createWatch({
      kind: 'pr_ci',
      name: 'PR #88 CI Guard',
      roomId: room.roomId,
      prRef: '88',
      autoFixPrompt: 'Fix failing unit tests',
      maxAttempts: 2,
      intervalMs: 60_000,
    });
    assert.equal(watchEngine.activeTimerCount(), 1);

    // Attempt 1 -> fires alert + triggers auto-fix 1/2
    const r1 = await watchEngine.runWatchNow(ciWatch.watchId);
    assert.equal(r1.watch.attempts, 1);
    assert.equal(autoFixCalls, 1);
    assert.equal(r1.alert?.severity, 'error');

    // Attempt 2 -> fires alert + triggers auto-fix 2/2
    const r2 = await watchEngine.runWatchNow(ciWatch.watchId);
    assert.equal(r2.watch.attempts, 2);
    assert.equal(autoFixCalls, 2);

    // Attempt 3 -> HARD CIRCUIT BREAKER TRIPS (autoFixCalls MUST stay at 2, timer cleared!)
    const r3 = await watchEngine.runWatchNow(ciWatch.watchId);
    assert.equal(r3.watch.attempts, 2);
    assert.equal(autoFixCalls, 2);
    assert.equal(r3.watch.status, 'error');
    assert.ok(r3.watch.lastStatusText?.includes('circuit breaker'));
    assert.equal(watchEngine.activeTimerCount(), 0);

    // 2. Schedule workspace_hygiene digest finds dirty worktree + hits>=3 promotion-candidate Case Law
    const hygieneWatch = watchEngine.createWatch({
      kind: 'schedule',
      name: 'Daily Workspace Hygiene',
      preset: 'workspace_hygiene',
      intervalMs: 60_000,
    });
    const hyRes = await watchEngine.runWatchNow(hygieneWatch.watchId);
    assert.ok(hyRes.digest?.includes('1 dirty worktree'));
    assert.ok(hyRes.digest?.includes('1 promotion-candidate Case Law'));
    assert.equal(hyRes.alert?.severity, 'warning');

    // 3. task_finish watch fires on task completion
    const finishWatch = watchEngine.createWatch({
      kind: 'task_finish',
      name: 'Notify build done',
      taskId: 'lt_watch_target',
      roomId: room.roomId,
    });
    const fired = await watchEngine.notifyTaskStatus({
      taskId: 'lt_watch_target',
      title: 'Release build',
      status: 'completed',
      summary: 'All artifacts ready',
    });
    assert.equal(fired.length, 1);
    assert.equal(fired[0].watchId, finishWatch.watchId);
    assert.equal(fired[0].status, 'completed');

    // 4. Clean dispose() leaves ZERO leaked timers!
    watchEngine.dispose();
    assert.equal(watchEngine.activeTimerCount(), 0);
  } finally {
    await Promise.allSettled([node?.stop(), guest?.stop()]);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.8.4 Wave 2: Cmd+K unified asset fuzzy search & category filtering', () => {
  const now = Date.now();
  const snapshot = {
    self: {
      peerId: 'ta_self12345678901234',
      publicKey: 'pk',
      displayName: 'Mac Studio',
      agentHandle: 'studio',
      peerPort: 7420,
      endpoints: [],
      protocolVersion: 1,
    },
    tailnet: { available: true, backendState: 'Running', autoMatchSameAccount: true },
    lanStealth: true,
    discovered: [],
    pendingMatches: [],
    peers: [],
    tombstones: [],
    activeCodes: [],
    roomInvites: [],
    discoveredLanInvites: [],
    pendingKnocks: [],
    pendingAgentApprovals: [],
    roomGuests: [],
    agentStatuses: [],
    rooms: [],
    primaryRoomId: null,
    ephemeralBoards: [],
    localTaskPool: [
      {
        taskId: 'lt_cmdk_1',
        title: 'Refactor KV Cache Estimator',
        workDir: '/tmp/tailagent',
        branch: 'refactor/kv-cache',
        mode: 'write',
        ownerPeerId: 'ta_self12345678901234',
        ownerHandle: 'studio',
        workSession: {
          runner: 'agy-dir',
          externalSessionId: 'ws_1',
          baseCommitSha: null,
          turnCount: 2,
          leaseState: 'idle',
          lastActiveAt: now,
        },
        boardRoomIds: [],
        planSteps: [],
        lastSummary: 'Done',
        createdAt: now,
        updatedAt: now,
      },
    ],
    remoteTaskProjections: [],
    brainPlans: [
      {
        planId: 'pln_arch001',
        title: 'P2P Asset CRDT Sync Architecture',
        summary: 'Sync Case Law and Skills',
        targetRepo: 'tailagent',
        status: 'draft',
        revision: 1,
        updatedAt: now,
      },
    ],
    studioWatches: [
      {
        watchId: 'wtc_ci01',
        kind: 'pr_ci',
        name: 'PR #128 CI Watch',
        status: 'active',
        roomId: null,
        taskId: null,
        workDir: null,
        prRef: '128',
        intervalMs: 60_000,
        preset: null,
        autoFixPrompt: null,
        maxAttempts: 2,
        attempts: 0,
        lastCheckedAt: null,
        lastTriggeredAt: null,
        lastStatusText: 'Watching PR #128',
        createdAt: now,
        updatedAt: now,
      },
    ],
    homeWorkspace: {
      path: '/tmp/home',
      defaultPath: '/tmp/home',
      isDefault: true,
      exists: true,
      agentsMdBytes: 100,
      nodeMemoryBytes: 50,
      roomMemoryCount: 1,
      skillCount: 1,
      localTaskCount: 1,
      scratchPath: '/tmp/home/scratch',
      autoApproveBoundWorkspaceFiles: true,
      syncHomeWorkspaceToDshSidebar: true,
      dshSidebarWorkspaceId: null,
      contextOrchestration: {
        constitutionTokens: 420,
        constitutionBudget: 800,
        epochFrozen: true,
        skillsCount: 1,
        activeCaseLawCount: 1,
        promotionCandidateCount: 1,
        activeCases: [
          {
            id: 'CL-007',
            scope: 'tailagent',
            hits: 4,
            status: 'active',
            updatedAt: new Date(now).toISOString(),
            trigger: 'Worktree cleanup',
            wrongMove: 'Delete primary repo',
            ruling: 'Dual-verify linked worktree before removal',
            evidence: 'task-delivery.ts',
            promotionCandidate: true,
          },
        ],
      },
    },
    nodeSettings: {
      defaultWorkspaceRoot: '/tmp',
      permissionPreset: 'workspace-write',
      mouthProvider: 'default',
      mouthModel: 'default',
      brainCli: 'dsh',
      brainModel: 'default',
      handCli: 'dsh',
      handModel: 'default',
    },
    projects: [],
    workspaces: [],
    roomWorkspaces: {},
    tasksByRoom: {},
    handSessions: [],
    gcAudits: [],
    handRunners: ['dsh'],
    playbooksSummary: { total: 1, byClassification: {}, updatedAt: now },
    roomWakeEpochs: {},
  };

  const playbooks = {
    total: 1,
    byClassification: {},
    updatedAt: now,
    playbooks: [
      {
        name: 'feature-delivery',
        title: 'Feature Delivery',
        category: 'engineering',
        summary: 'End-to-end feature implementation',
        command: '/feature-delivery',
        classification: { mutation: 'write', workspace: 'worktree', session: 'warm-reuse' },
      },
    ],
  };

  const index = buildStudioCommandIndex({
    snapshot,
    playbooks,
    messagesByRoom: {},
    labels: {
      actionNewTask: 'New Task',
      actionRecordCase: 'Record Case Law',
      actionNewWatch: 'New Watch',
      actionSyncAssets: 'Sync Assets',
      actionOpenSettings: 'Open Settings',
      promoBadge: 'Promote to L0',
      quickActionBadge: 'Action',
    },
  });

  // All categories indexed
  assert.ok(index.some((i) => i.category === 'tasks' && i.title.includes('KV Cache')));
  assert.ok(index.some((i) => i.category === 'plans' && i.title.includes('CRDT Sync')));
  assert.ok(index.some((i) => i.category === 'cases' && i.badge === 'Promote to L0'));
  assert.ok(index.some((i) => i.category === 'skills' && i.title === '/feature-delivery'));
  assert.ok(index.some((i) => i.category === 'watches' && i.title.includes('PR #128')));

  // Category filter
  const onlyCases = filterStudioCommands(index, '', 'cases');
  assert.equal(onlyCases.length, 1);
  assert.equal(onlyCases[0].payload.kind, 'case_law');

  // Fuzzy query match across assets
  const fuzzyHit = filterStudioCommands(index, 'cl-007', 'all');
  assert.equal(fuzzyHit.length, 1);
  assert.equal(fuzzyHit[0].category, 'cases');

  const multiToken = filterStudioCommands(index, 'pr 128', 'all');
  assert.equal(multiToken.length, 1);
  assert.equal(multiToken[0].category, 'watches');
});
