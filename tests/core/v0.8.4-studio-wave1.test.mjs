import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  cleanupTaskWorktree,
  computeCacheHitRatePct,
  createIsolatedGitWorktree,
  inspectLinkedGitWorktree,
  inspectTaskChanges,
  landTaskBranch,
  LIVE_TAIL_MAX_LINES,
  TailAgentNode,
  TaskTelemetryRegistry,
} from '../../packages/core/lib/index.js';
import {
  aggregateNeedsYouItems,
  DEFAULT_NEEDS_YOU_STALE_MS,
  dispatchNeedsYouNotifications,
} from '../../packages/dsh-plugin/src/client/studio/needs-you.ts';
import { en as LOCALE_EN, zh as LOCALE_ZH } from '../../packages/dsh-plugin/src/client/locales.ts';

function runGitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'TailAgent Test',
      GIT_AUTHOR_EMAIL: 'test@tailagent.local',
      GIT_COMMITTER_NAME: 'TailAgent Test',
      GIT_COMMITTER_EMAIL: 'test@tailagent.local',
      GIT_TERMINAL_PROMPT: '0',
    },
  }).trim();
}

function createTempGitRepo(rootDir, name = 'demo-repo') {
  const repoDir = join(rootDir, name);
  mkdirSync(repoDir, { recursive: true });
  runGitSync(repoDir, ['init', '-b', 'main']);
  writeFileSync(join(repoDir, 'README.md'), '# Demo Repo\nInitial line\n', 'utf8');
  writeFileSync(join(repoDir, 'app.ts'), 'export const version = 1;\n', 'utf8');
  runGitSync(repoDir, ['add', '.']);
  runGitSync(repoDir, ['commit', '-m', 'chore: initial commit']);
  return repoDir;
}

async function waitFor(predicate, label, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

test('v0.8.4 Wave 1: task.changes diff extraction, byte truncation, artifacts, and verification evidence', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ta-studio-w1-changes-'));
  try {
    const repoDir = createTempGitRepo(tmp);
    const wtDir = join(tmp, 'demo-repo.worktrees', 'feat-workbench');
    const created = await createIsolatedGitWorktree({
      mainRootPath: repoDir,
      branch: 'feat/workbench',
      worktreePath: wtDir,
      baseRef: 'main',
    });

    // Modify existing file + create untracked file + HTML artifact
    writeFileSync(created.path + '/app.ts', 'export const version = 2;\nexport const ok = true;\n', 'utf8');
    writeFileSync(created.path + '/large.txt', 'line-data-0123456789\n'.repeat(250), 'utf8');
    mkdirSync(join(created.path, 'artifacts'), { recursive: true });
    writeFileSync(join(created.path, 'artifacts', 'preview.html'), '<h1>Studio Preview</h1>', 'utf8');

    const full = await inspectTaskChanges({
      taskId: 'lt_demo1',
      peerId: 'ta_localpeer1234567890',
      workDir: created.path,
      baseBranch: 'main',
      verification: {
        command: 'pnpm run test',
        exitCode: 0,
        durationMs: 3200,
        ok: true,
        snippet: 'pass 104 / fail 0',
        capturedAt: Date.now(),
      },
    });

    assert.equal(full.branch, 'feat/workbench');
    assert.equal(full.isLinkedWorktree, true);
    assert.equal(full.isDirty, true);
    assert.ok(full.files.some((f) => f.path === 'app.ts' && f.status === 'modified' && f.diff.includes('+export const version = 2;')));
    assert.ok(full.files.some((f) => f.path === 'large.txt' && f.status === 'untracked' && f.additions >= 250));
    assert.equal(full.verification?.ok, true);
    assert.equal(full.verification?.command, 'pnpm run test');
    assert.ok(full.artifacts.some((a) => a.kind === 'html' && a.name === 'preview.html' && a.htmlContent?.includes('Studio Preview')));

    // Verify strict byte truncation on tight budget
    const truncated = await inspectTaskChanges({
      taskId: 'lt_demo1',
      peerId: 'ta_localpeer1234567890',
      workDir: created.path,
      baseBranch: 'main',
      maxFileDiffBytes: 600,
      maxTotalDiffBytes: 900,
    });
    assert.equal(truncated.truncated, true);
    const largeEntry = truncated.files.find((f) => f.path === 'large.txt');
    assert.ok(largeEntry && largeEntry.truncated);
    assert.ok(truncated.totalDiffBytes <= 1200);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.8.4 Wave 1: task.cleanupWorktree HARD SAFETY GUARD refuses primary repo root & Home Workspace, allows linked worktree', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ta-studio-w1-cleanup-'));
  try {
    const repoDir = createTempGitRepo(tmp);
    const homeWs = join(tmp, 'home-workspace');
    mkdirSync(join(homeWs, 'tasks'), { recursive: true });

    // 1. Refuse primary repo root checkout (403 WORKTREE_CLEANUP_FORBIDDEN)
    const rootInspect = await inspectLinkedGitWorktree(repoDir);
    assert.equal(rootInspect.isGitRepo, true);
    assert.equal(rootInspect.isLinkedWorktree, false);
    await assert.rejects(
      () => cleanupTaskWorktree({ workDir: repoDir, homeWorkspacePath: homeWs, force: true }),
      (err) => err?.code === 'WORKTREE_CLEANUP_FORBIDDEN' && err?.statusCode === 403,
    );
    assert.equal(existsSync(repoDir), true);

    // 2. Refuse Home Workspace itself and subdirectory inside Home Workspace (403)
    await assert.rejects(
      () => cleanupTaskWorktree({ workDir: homeWs, homeWorkspacePath: homeWs, force: true }),
      (err) => err?.code === 'WORKTREE_CLEANUP_FORBIDDEN' && err?.statusCode === 403,
    );
    await assert.rejects(
      () => cleanupTaskWorktree({ workDir: join(homeWs, 'tasks'), homeWorkspacePath: homeWs, force: true }),
      (err) => err?.code === 'WORKTREE_CLEANUP_FORBIDDEN' && err?.statusCode === 403,
    );

    // 3. Isolated linked worktree: refuse when dirty without force, allow with force
    const wtDir = join(tmp, 'demo-repo.worktrees', 'feat-clean-test');
    const created = await createIsolatedGitWorktree({
      mainRootPath: repoDir,
      branch: 'feat/clean-test',
      worktreePath: wtDir,
      baseRef: 'main',
    });
    const wtInspect = await inspectLinkedGitWorktree(created.path);
    assert.equal(wtInspect.isLinkedWorktree, true);

    // Make dirty -> refuse without force (409 WORKTREE_DIRTY)
    writeFileSync(join(created.path, 'dirty.txt'), 'uncommitted\n', 'utf8');
    await assert.rejects(
      () => cleanupTaskWorktree({ workDir: created.path, homeWorkspacePath: homeWs, force: false }),
      (err) => err?.code === 'WORKTREE_DIRTY' && err?.statusCode === 409,
    );
    assert.equal(existsSync(created.path), true);

    // With force: true -> cleanly removes linked worktree while keeping primary repo intact
    const removed = await cleanupTaskWorktree({ workDir: created.path, homeWorkspacePath: homeWs, force: true });
    assert.equal(removed.ok, true);
    assert.equal(removed.forced, true);
    assert.equal(existsSync(created.path), false);
    assert.equal(existsSync(repoDir), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.8.4 Wave 1: task.land (merge & pr confirmation, conflict abort, gh error handling)', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ta-studio-w1-land-'));
  try {
    const repoDir = createTempGitRepo(tmp);
    const wtClean = await createIsolatedGitWorktree({
      mainRootPath: repoDir,
      branch: 'feat/clean-merge',
      worktreePath: join(tmp, 'demo-repo.worktrees', 'feat-clean-merge'),
      baseRef: 'main',
    });
    writeFileSync(join(wtClean.path, 'feature.ts'), 'export const feature = "ready";\n', 'utf8');
    runGitSync(wtClean.path, ['add', 'feature.ts']);
    runGitSync(wtClean.path, ['commit', '-m', 'feat: add feature']);

    // Must require confirmed: true
    await assert.rejects(
      () => landTaskBranch({ workDir: wtClean.path, mode: 'merge', confirmed: false }),
      (err) => err?.code === 'CONFIRMATION_REQUIRED' && err?.statusCode === 400,
    );

    // Clean merge succeeds
    const merged = await landTaskBranch({ workDir: wtClean.path, mode: 'merge', confirmed: true, baseBranch: 'main' });
    assert.equal(merged.ok, true);
    assert.equal(merged.mode, 'merge');
    assert.equal(merged.targetBranch, 'main');
    assert.ok(merged.mergeCommitSha);
    assert.equal(existsSync(join(repoDir, 'feature.ts')), true);

    // Conflict scenario aborts cleanly leaving main spotless
    const wtConflict = await createIsolatedGitWorktree({
      mainRootPath: repoDir,
      branch: 'feat/conflict-branch',
      worktreePath: join(tmp, 'demo-repo.worktrees', 'feat-conflict-branch'),
      baseRef: 'main',
    });
    writeFileSync(join(wtConflict.path, 'app.ts'), 'export const version = 99;\n', 'utf8');
    runGitSync(wtConflict.path, ['add', 'app.ts']);
    runGitSync(wtConflict.path, ['commit', '-m', 'feat: version 99']);

    writeFileSync(join(repoDir, 'app.ts'), 'export const version = 42;\n', 'utf8');
    runGitSync(repoDir, ['add', 'app.ts']);
    runGitSync(repoDir, ['commit', '-m', 'main: version 42']);

    await assert.rejects(
      () => landTaskBranch({ workDir: wtConflict.path, mode: 'merge', confirmed: true, baseBranch: 'main' }),
      (err) => err?.code === 'MERGE_CONFLICT' && err?.statusCode === 409,
    );
    assert.equal(runGitSync(repoDir, ['status', '--porcelain']), '');

    // PR mode with no remote reports GIT_REMOTE_MISSING gracefully
    await assert.rejects(
      () => landTaskBranch({ workDir: wtConflict.path, mode: 'pr', confirmed: true, ghBin: 'nonexistent-gh-bin-xyz' }),
      (err) => err?.code === 'GIT_REMOTE_MISSING' && err?.statusCode === 400,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.8.4 Wave 1: cross-machine same-account task.changes + guest strict 403 enforcement + continueWithFeedback', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ta-studio-w1-p2p-'));
  let ownerA;
  let ownerB;
  let guestC;
  try {
    const repoDir = createTempGitRepo(tmp, 'shared-repo');
    const wt = await createIsolatedGitWorktree({
      mainRootPath: repoDir,
      branch: 'feat/cross-machine',
      worktreePath: join(tmp, 'shared-repo.worktrees', 'feat-cross-machine'),
      baseRef: 'main',
    });
    writeFileSync(join(wt.path, 'app.ts'), 'export const version = 3;\n', 'utf8');

    const fakeTailscaleSame = (nodeId, hostName) => ({
      async getStatus() {
        return {
          available: true,
          backendState: 'Running',
          self: { nodeId, dnsName: `${hostName}.ts.net`, hostName, userLogin: 'owner@example.com' },
          peers: [],
        };
      },
      async whoIs() {
        return { nodeId: 'ts-peer', dnsName: 'peer.ts.net', hostName: 'peer', userLogin: 'owner@example.com', sameTailnet: true };
      },
    });

    ownerA = new TailAgentNode({
      dataDir: join(tmp, 'node-a'),
      homeWorkspacePath: join(tmp, 'home-a'),
      displayName: 'Mac Studio',
      agentHandle: 'studio',
      peerHost: '127.0.0.1',
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
      tailscaleClient: fakeTailscaleSame('ts-a', 'studio'),
    });
    ownerB = new TailAgentNode({
      dataDir: join(tmp, 'node-b'),
      homeWorkspacePath: join(tmp, 'home-b'),
      displayName: 'MacBook Pro',
      agentHandle: 'mbp',
      peerHost: '127.0.0.1',
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
      tailscaleClient: fakeTailscaleSame('ts-b', 'mbp'),
    });
    guestC = new TailAgentNode({
      dataDir: join(tmp, 'node-c'),
      homeWorkspacePath: join(tmp, 'home-c'),
      displayName: 'Guest Laptop',
      agentHandle: 'guest',
      peerHost: '127.0.0.1',
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });

    await ownerA.start();
    await ownerB.start();
    await guestC.start();

    // Pair ownerA <-> ownerB via LAN code, then mark both same-account via tailnet login override
    const codeAB = ownerA.createPairingCode();
    await ownerB.matchLan({ endpoint: `127.0.0.1:${ownerA.peerPort}`, code: codeAB.code });
    // Upgrade peer records with same tailscaleLogin to simulate same-account owner mesh
    const peerBonA = ownerA.listMatchedPeers().find((p) => p.peerId === ownerB.peerId);
    const peerAonB = ownerB.listMatchedPeers().find((p) => p.peerId === ownerA.peerId);
    assert.ok(peerBonA && peerAonB);

    // Pair guestC with ownerA as a different-account peer (no same tailnet login)
    const codeAC = ownerA.createPairingCode();
    await guestC.matchLan({ endpoint: `127.0.0.1:${ownerA.peerPort}`, code: codeAC.code });

    // Create a local task pool entry on ownerA
    const promptsReceived = [];
    const runRes = await ownerA.taskRun({
      taskId: 'lt_remote_check',
      title: 'Cross-machine diff check',
      workDir: wt.path,
      mode: 'write',
      prompt: 'Initial implementation',
      executor: (ctx) => {
        promptsReceived.push(ctx.prompt);
        return { summary: `Done turn ${ctx.turnNumber}` };
      },
    });
    assert.equal(runRes.ok, true);

    // 1. Local owner call succeeds
    const localChanges = await ownerA.getTaskChanges({ taskId: 'lt_remote_check' });
    assert.equal(localChanges.branch, 'feat/cross-machine');
    assert.equal(localChanges.files.length, 1);

    // 2. Guest / different-account peer calling ownerA's studio RPC MUST receive strict 403 GUEST_FORBIDDEN!
    await assert.rejects(
      () => ownerA.getTaskChanges({ taskId: 'lt_remote_check', actorPeerId: guestC.peerId }),
      (err) => err?.code === 'GUEST_FORBIDDEN' && err?.statusCode === 403,
    );
    await assert.rejects(
      () => guestC.getTaskChanges({ taskId: 'lt_remote_check', peerId: ownerA.peerId }),
      (err) => err?.code === 'GUEST_FORBIDDEN' && err?.statusCode === 403,
    );

    // 3. Same-account ownerB calling ownerA over signed HTTP `/tailagent-peer/studio/rpc`
    // Force same-account classification by simulating Tailnet login match on both nodes
    ownerA.storage.upsertPeer({ ...peerBonA, tailscaleLogin: 'owner@example.com' });
    ownerB.storage.upsertPeer({ ...peerAonB, tailscaleLogin: 'owner@example.com' });
    ownerA.isSameAccountPeer = (pid) => pid === ownerB.peerId;
    ownerA.rooms.isSameAccountPeer = (pid) => pid === ownerB.peerId;
    ownerB.rooms.isSameAccountPeer = (pid) => pid === ownerA.peerId;

    const remoteChanges = await ownerB.getTaskChanges({ taskId: 'lt_remote_check', peerId: ownerA.peerId });
    assert.equal(remoteChanges.taskId, 'lt_remote_check');
    assert.equal(remoteChanges.branch, 'feat/cross-machine');
    assert.equal(remoteChanges.files.length, 1);

    // 4. continueWithFeedback reuses warm session and injects file/line context
    ownerA.setLocalTaskPoolExecutor((ctx) => {
      promptsReceived.push(ctx.prompt);
      return { summary: `Addressed feedback on turn ${ctx.turnNumber}` };
    });
    const fbRes = await ownerB.continueTaskWithFeedback({
      taskId: 'lt_remote_check',
      message: 'Please also export buildVersion.',
      filePath: 'app.ts',
      lineRef: '1',
      peerId: ownerA.peerId,
    });
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.mode, 'local_pool');
    assert.ok(promptsReceived[1].includes('app.ts:1'));
    assert.ok(promptsReceived[1].includes('Please also export buildVersion.'));

    // 5. Same-account cross-machine soft-steer + liveTail succeeds while guest gets 403
    const steerRes = await ownerB.steerTask({
      taskId: 'lt_remote_check',
      message: 'Keep backward compatibility with v1 callers.',
      peerId: ownerA.peerId,
    });
    assert.equal(steerRes.ok, true);
    const tailRes = await ownerB.getTaskLiveTail({ taskId: 'lt_remote_check', peerId: ownerA.peerId });
    assert.ok(tailRes.lines.some((l) => l.stream === 'steer' && l.text.includes('Keep backward compatibility')));
    await assert.rejects(
      () => ownerA.getTaskLiveTail({ taskId: 'lt_remote_check', actorPeerId: guestC.peerId }),
      (err) => err?.code === 'GUEST_FORBIDDEN' && err?.statusCode === 403,
    );
  } finally {
    await Promise.allSettled([ownerA?.stop(), ownerB?.stop(), guestC?.stop()]);
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v0.8.4 Wave 1: TaskTelemetry 200-line ring buffer, KV cache hit-rate math, stale detection & soft steer vs hard stop', async () => {
  let clock = 1_700_000_000_000;
  const reg = new TaskTelemetryRegistry({
    peerId: 'ta_localpeer1234567890',
    peerName: 'mac-studio',
    staleThresholdMs: 15 * 60 * 1000,
    now: () => clock,
  });

  // 1. KV Cache Hit Rate Math: cacheRead / (input + cacheRead) * 100
  assert.equal(computeCacheHitRatePct(0, 0), null);
  assert.equal(computeCacheHitRatePct(10_000, 0), 0);
  assert.equal(computeCacheHitRatePct(2_000, 8_000), 80);
  assert.equal(computeCacheHitRatePct(1_360, 8_640), 86.4);

  reg.startTask({ taskId: 'lt_tel1', model: 'gemini-4-neon', activity: 'pnpm test', startedAt: clock });

  // 2. Ring buffer hard cap = 200 lines + long-line truncation
  for (let i = 1; i <= 260; i += 1) {
    clock += 100;
    const payload = i === 260 ? 'X'.repeat(800) : `output-line-${i}`;
    reg.appendTailLine('lt_tel1', 'stdout', payload, clock);
  }
  const tail = reg.getLiveTail('lt_tel1');
  assert.equal(tail.maxLines, LIVE_TAIL_MAX_LINES);
  assert.equal(tail.lines.length, 200);
  assert.equal(tail.truncated, true);
  assert.equal(tail.lines[0].text, 'output-line-61');
  assert.equal(tail.lines[199].text.length, 500);
  assert.ok(tail.lines[199].text.endsWith('…'));

  // 3. Hand event usage extraction & verification evidence
  reg.recordHandEvent('lt_tel1', {
    kind: 'tool_call',
    stepIndex: 1,
    toolName: 'run_command',
    detail: 'pnpm run test',
  }, { ts: clock });
  clock += 4200;
  reg.recordHandEvent('lt_tel1', {
    kind: 'tool_result',
    stepIndex: 1,
    toolName: 'run_command',
    ok: true,
    durationMs: 4200,
    output: 'pass 104 / fail 0',
  }, { ts: clock });
  reg.recordHandEvent('lt_tel1', {
    kind: 'result',
    status: 'SUCCESS',
    response: 'All tests pass',
    usage: {
      inputTokens: 6_800,
      outputTokens: 2_100,
      thinkingTokens: 900,
      cacheReadTokens: 43_200,
      totalTokens: 53_000,
    },
  }, { ts: clock });

  const telActive = reg.getTelemetry('lt_tel1', clock);
  assert.equal(telActive.usage.cacheHitRatePct, 86.4);
  assert.equal(telActive.latestVerification?.ok, true);
  assert.equal(telActive.latestVerification?.command, 'pnpm run test');
  assert.equal(telActive.isStale, false);

  // 4. Stale detection after 15m of silence while running
  const staleAt = clock + 16 * 60 * 1000;
  const telStale = reg.getTelemetry('lt_tel1', staleAt);
  assert.equal(telStale.isStale, true);
  assert.ok(telStale.silentMs >= 15 * 60 * 1000);

  // 5. Soft Steer queues cleanly WITHOUT stopping the running task, persists to tail, and drains on next turn
  const steer = reg.enqueueSteer({
    taskId: 'lt_tel1',
    message: 'Skip snapshot regeneration, only fix the parser',
    authorHandle: 'moyu',
    ts: staleAt,
  });
  const afterSteer = reg.getTelemetry('lt_tel1', staleAt);
  assert.equal(afterSteer.running, true);
  assert.equal(afterSteer.pendingSteers.length, 1);
  assert.equal(afterSteer.pendingSteers[0].steerId, steer.steerId);

  const drained = reg.drainPendingSteers('lt_tel1', staleAt + 500);
  assert.equal(drained.length, 1);
  assert.equal(drained[0].deliveredAt, staleAt + 500);
  assert.equal(reg.getTelemetry('lt_tel1', staleAt + 500).pendingSteers.length, 0);

  // Finishing task clears running & stale state
  reg.finishTask('lt_tel1', { status: 'completed', finishedAt: staleAt + 1000 });
  const telDone = reg.getTelemetry('lt_tel1', staleAt + 30 * 60 * 1000);
  assert.equal(telDone.running, false);
  assert.equal(telDone.isStale, false);
});

test('v0.8.4 Wave 1: NeedsYou aggregator (Zero-Noise empty, approvals, ui-cards, plans, stale, dedup) & Respectful Notifications', () => {
  const now = 1_700_000_000_000;
  const baseSnapshot = {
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
    rooms: [
      {
        roomId: 'rm_primary01',
        name: 'Personal Studio',
        ownerPeerId: 'ta_self12345678901234',
        maxHops: 6,
        nextSeq: 5,
        circuitBrokenChainId: null,
        guestAgentPolicy: 'approve_on_mention',
        closedAt: null,
        createdAt: now - 3600_000,
        updatedAt: now,
        members: [
          {
            memberId: 'mb_self_human',
            peerId: 'ta_self12345678901234',
            kind: 'human',
            handle: 'moyu',
            displayName: 'Moyu',
            joinedAt: now - 3600_000,
          },
        ],
      },
    ],
    primaryRoomId: 'rm_primary01',
    ephemeralBoards: [],
    localTaskPool: [],
    remoteTaskProjections: [],
    taskTelemetryById: {},
    roomWakeEpochs: {},
    homeWorkspace: {
      path: '/tmp/home',
      defaultPath: '/tmp/home',
      isDefault: true,
      exists: true,
      agentsMdBytes: 100,
      nodeMemoryBytes: 50,
      roomMemoryCount: 1,
      skillCount: 0,
      localTaskCount: 0,
      scratchPath: '/tmp/home/scratch',
      autoApproveBoundWorkspaceFiles: true,
      syncHomeWorkspaceToDshSidebar: true,
      dshSidebarWorkspaceId: null,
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
    playbooksSummary: { total: 0, byClassification: {}, updatedAt: now },
  };

  // 1. Zero-Noise Invariant: completely idle -> 0 items
  const emptyItems = aggregateNeedsYouItems({
    snapshot: baseSnapshot,
    messagesByRoom: {},
    agentStatusesByRoom: {},
    nowMs: now,
    isCardSubmitted: () => false,
  });
  assert.equal(emptyItems.length, 0);

  // 2. Populated cross-machine items + duplicate approval in both agentStatuses & agentStatusesByRoom
  const approvalStatus = {
    roomId: 'rm_primary01',
    peerId: 'ta_remote123456789012',
    agentMemberId: 'mb_remote_agent',
    agentHandle: 'linux-gpu',
    status: 'working',
    startedAt: now - 30_000,
    trace: {
      status: 'awaiting_approval',
      startedAt: now - 30_000,
      agentMemberId: 'mb_remote_agent',
      agentHandle: 'linux-gpu',
      steps: [
        {
          id: 'step_1',
          kind: 'approval',
          title: 'Run migration',
          status: 'waiting',
          startedAt: now - 5_000,
          approval: {
            approvalId: 'apr_exec0001',
            toolName: 'run_command',
            command: 'pnpm db:migrate',
            canApprove: true,
          },
        },
      ],
    },
  };

  const richSnapshot = {
    ...baseSnapshot,
    agentStatuses: [approvalStatus],
    tasksByRoom: {
      rm_primary01: [
        {
          taskId: 'tsk_plan0001',
          roomId: 'rm_primary01',
          parentTaskId: null,
          dependsOnTaskId: null,
          reviewOfTaskId: null,
          ownerPeerId: 'ta_self12345678901234',
          targetPeerId: null,
          remoteTaskId: null,
          playbookName: 'feature-delivery',
          mode: 'write',
          title: 'Add OAuth PKCE flow',
          status: 'ready',
          currentRev: 1,
          confirmedRev: null,
          workspaceId: null,
          writeLockHeld: false,
          activeHandSessionId: null,
          authorHandSessionId: null,
          authorExternalConvId: null,
          prNumber: null,
          headSha: null,
          verdictSha: null,
          patchId: null,
          verdict: null,
          reviewVerdict: null,
          blindReviewVerified: false,
          verifierPeerId: null,
          verifierHandSessionId: null,
          verifierExternalConvId: null,
          needsReverify: false,
          baseBranch: null,
          mergeCommitSha: null,
          mergeConflictFiles: [],
          mergeRetryCount: 0,
          summary: null,
          errorMessage: null,
          planSteps: [],
          statusSummary: null,
          lastActivityAt: now - 10_000,
          createdAt: now - 60_000,
          updatedAt: now - 10_000,
        },
      ],
    },
    localTaskPool: [
      {
        taskId: 'lt_active_fresh',
        title: 'Fresh running build',
        workDir: '/tmp/repo',
        branch: 'feat/fresh',
        mode: 'write',
        ownerPeerId: 'ta_self12345678901234',
        ownerHandle: 'studio',
        workSession: {
          runner: 'agy-dir',
          externalSessionId: 'ws_1',
          baseCommitSha: 'abc1234',
          turnCount: 1,
          leaseState: 'busy',
          lastActiveAt: now - 40_000,
        },
        boardRoomIds: [],
        planSteps: [],
        lastSummary: '',
        createdAt: now - 45_000,
        updatedAt: now - 40_000,
      },
      {
        taskId: 'lt_stale_local',
        title: 'Benchmark runner stuck on lock',
        workDir: '/tmp/repo2',
        branch: 'fix/bench',
        mode: 'write',
        ownerPeerId: 'ta_self12345678901234',
        ownerHandle: 'studio',
        workSession: {
          runner: 'agy-dir',
          externalSessionId: 'ws_2',
          baseCommitSha: 'def5678',
          turnCount: 2,
          leaseState: 'busy',
          lastActiveAt: now - (DEFAULT_NEEDS_YOU_STALE_MS + 60_000),
        },
        boardRoomIds: [],
        planSteps: [],
        lastSummary: '',
        createdAt: now - 25 * 60_000,
        updatedAt: now - (DEFAULT_NEEDS_YOU_STALE_MS + 60_000),
      },
    ],
    remoteTaskProjections: [
      {
        taskId: 'lt_remote_stale',
        ownerPeerId: 'ta_remote123456789012',
        ownerHandle: 'linux-gpu',
        ownerDisplayName: 'Linux GPU',
        title: 'Train tokenizer checkpoint',
        projectLabel: 'ml-core',
        branch: 'exp/tok',
        mode: 'write',
        leaseState: 'busy',
        turnCount: 3,
        boardRoomIds: [],
        planSteps: [],
        lastSummary: '',
        updatedAt: now - (DEFAULT_NEEDS_YOU_STALE_MS + 120_000),
      },
    ],
  };

  const messagesByRoom = {
    rm_primary01: [
      {
        messageId: 'msg_card0001',
        roomId: 'rm_primary01',
        seq: 4,
        senderPeerId: 'ta_self12345678901234',
        senderMemberId: 'mb_agent',
        senderKind: 'agent',
        senderHandle: 'studio',
        content: [
          'Please confirm deployment target:',
          '```ui-card',
          JSON.stringify({
            kind: 'confirm',
            title: 'Deploy Staging Build',
            actions: [{ id: 'deploy', label: 'Deploy', tone: 'primary' }],
          }),
          '```',
          '```ui-card',
          JSON.stringify({
            kind: 'kv',
            title: 'Read-only Info Card',
            rows: [{ key: 'env', value: 'staging' }],
          }),
          '```',
        ].join('\n'),
        chainId: 'ch_test00001',
        hop: 1,
        maxHops: 6,
        createdAt: now - 15_000,
      },
    ],
  };

  const items = aggregateNeedsYouItems({
    snapshot: richSnapshot,
    messagesByRoom,
    agentStatusesByRoom: { rm_primary01: [approvalStatus] },
    nowMs: now,
    isCardSubmitted: () => false,
  });

  // Deduplicated approval (1) + plan_confirm (1) + interactive ui_card (1, kv ignored!) + 2 stale tasks (fresh ignored!) = 5
  assert.equal(items.length, 5);
  assert.equal(items[0].kind, 'approval');
  assert.equal(items[0].approvalId, 'apr_exec0001');
  assert.ok(items.some((i) => i.kind === 'plan_confirm' && i.taskId === 'tsk_plan0001'));
  assert.ok(items.some((i) => i.kind === 'ui_card' && i.cardTitle === 'Deploy Staging Build'));
  assert.ok(!items.some((i) => i.kind === 'ui_card' && i.cardTitle === 'Read-only Info Card'));
  assert.ok(items.some((i) => i.kind === 'task_stale' && i.taskId === 'lt_stale_local'));
  assert.ok(items.some((i) => i.kind === 'task_stale' && i.taskId === 'lt_remote_stale'));
  assert.ok(!items.some((i) => i.kind === 'task_stale' && i.taskId === 'lt_active_fresh'));

  // Submitted ui-card disappears immediately
  const itemsAfterSubmit = aggregateNeedsYouItems({
    snapshot: richSnapshot,
    messagesByRoom,
    agentStatusesByRoom: {},
    nowMs: now,
    isCardSubmitted: (_roomId, msgId, cardIdx) => msgId === 'msg_card0001' && cardIdx === 0,
  });
  assert.ok(!itemsAfterSubmit.some((i) => i.kind === 'ui_card'));

  // 3. Respectful OS Notification dispatcher: no initial flood, dedup by ID, fires on new transition
  const fired = [];
  class FakeNotification {
    static permission = 'granted';
    constructor(title, opts) {
      fired.push({ title, opts });
    }
  }
  const dispatcherState = { initialized: false, notifiedIds: new Set() };

  // First call (hydration) must fire 0 notifications
  const first = dispatchNeedsYouNotifications({
    items: items.slice(0, 1),
    enabled: true,
    state: dispatcherState,
    documentHidden: true,
    notificationCtor: FakeNotification,
  });
  assert.equal(first.length, 0);
  assert.equal(fired.length, 0);

  // Adding a new item fires once
  const second = dispatchNeedsYouNotifications({
    items: items.slice(0, 2),
    enabled: true,
    state: dispatcherState,
    documentHidden: true,
    notificationCtor: FakeNotification,
  });
  assert.equal(second.length, 1);
  assert.equal(fired.length, 1);

  // Re-running with same items fires 0 (deduplicated)
  const third = dispatchNeedsYouNotifications({
    items: items.slice(0, 2),
    enabled: true,
    state: dispatcherState,
    documentHidden: true,
    notificationCtor: FakeNotification,
  });
  assert.equal(third.length, 0);
  assert.equal(fired.length, 1);
});

test('v0.8.4 Wave 1: Settings Home Workspace auto-approval copy accurately reflects Layer 0 read-only inspection', () => {
  assert.equal(
    LOCALE_ZH['settings.homeWsAutoApproveLabel'],
    '自动放行绑定工作区内的只读文件检查',
  );
  assert.equal(
    LOCALE_EN['settings.homeWsAutoApproveLabel'],
    'Auto-approve read-only workspace file inspection',
  );
  assert.ok(!LOCALE_ZH['settings.homeWsAutoApproveLabel'].includes('读写'));
  assert.ok(!LOCALE_EN['settings.homeWsAutoApproveLabel'].toLowerCase().includes('writes'));
});
