import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  derivePrimaryPersonalRoomId,
  TailAgentNode,
} from '../../packages/core/lib/index.js';
import { registerMouthTools } from '../../packages/dsh-plugin/lib/index.js';

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function initGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main', dir], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'owner@tailagent.dev'], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'TailAgent Owner'], { stdio: 'pipe' });
  writeFileSync(join(dir, 'README.md'), '# Repo\n');
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'], { stdio: 'pipe' });
}

async function waitFor(predicate, label, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

function createFakeTailscaleClient(selfSpec, peerSpecs) {
  const byIp = new Map();
  for (const p of peerSpecs) {
    for (const ip of p.tailscaleIps) byIp.set(ip, p);
  }
  return {
    async getStatus() {
      return {
        available: true,
        backendState: 'Running',
        self: selfSpec,
        peers: peerSpecs,
      };
    },
    async whoIs(ip) {
      const target = byIp.get(ip) ?? peerSpecs[0];
      if (!target) return null;
      return {
        nodeId: target.nodeId,
        dnsName: target.dnsName,
        hostName: target.hostName,
        userId: target.userId,
        userLogin: target.userLogin,
        addresses: target.tailscaleIps,
        sameAccount: target.sameAccount,
        sharedPeer: target.sharedPeer,
      };
    },
  };
}

test('v0.8.3 Personal Swarm: deterministic Primary Personal Chat convergence, default-local vs @remote routing, and legacy H2H=0 preservation', async () => {
  const dirA = tempDir('ta-ps-a-');
  const dirB = tempDir('ta-ps-b-');

  const selfA = {
    nodeId: 'node-mac-mini',
    hostName: 'mac-mini',
    dnsName: 'mac-mini.tail.ts.net.',
    userId: 1001,
    userLogin: 'owner@example.com',
    tailscaleIps: ['127.0.0.1'],
  };
  const selfB = {
    nodeId: 'node-moyu',
    hostName: 'moyu',
    dnsName: 'moyu.tail.ts.net.',
    userId: 1001,
    userLogin: 'owner@example.com',
    tailscaleIps: ['127.0.0.1'],
  };

  const tsClientA = createFakeTailscaleClient(selfA, [{
    ...selfB,
    os: 'macOS',
    online: true,
    sameAccount: true,
    sharedPeer: false,
  }]);
  const tsClientB = createFakeTailscaleClient(selfB, [{
    ...selfA,
    os: 'macOS',
    online: true,
    sameAccount: true,
    sharedPeer: false,
  }]);

  const nodeA = new TailAgentNode({
    dataDir: dirA,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: true,
    tailscaleClient: tsClientA,
    autoCreatePrimaryRoom: true,
  });
  const nodeB = new TailAgentNode({
    dataDir: dirB,
    displayName: 'moyu',
    agentHandle: 'moyu',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: true,
    tailscaleClient: tsClientB,
    autoCreatePrimaryRoom: true,
  });

  const wakesA = [];
  const wakesB = [];
  nodeA.setAgentWakeHandler(async (req) => { wakesA.push(req); });
  nodeB.setAgentWakeHandler(async (req) => { wakesB.push(req); });

  try {
    await nodeA.start();
    await nodeB.start();

    const expectedPrimaryId = derivePrimaryPersonalRoomId('owner@example.com');
    assert.match(expectedPrimaryId, /^rm_primary_[0-9a-f]{12}$/);
    assert.equal(nodeA.getPrimaryPersonalRoom()?.roomId, expectedPrimaryId);
    assert.equal(nodeB.getPrimaryPersonalRoom()?.roomId, expectedPrimaryId);

    // Match same-account peers over Tailnet -> both converge on the single Primary Personal Chat!
    const matchRes = await nodeA.matchTailnet({ endpoint: `127.0.0.1:${nodeB.peerPort}`, explicitApproval: true });
    assert.equal(matchRes.status, 'matched');

    await waitFor(
      () => {
        const pA = nodeA.getPrimaryPersonalRoom();
        const pB = nodeB.getPrimaryPersonalRoom();
        return Boolean(
          pA && pB &&
          pA.roomId === expectedPrimaryId &&
          pB.roomId === expectedPrimaryId &&
          pA.members.filter((m) => m.kind === 'agent').length === 2 &&
          pB.members.filter((m) => m.kind === 'agent').length === 2 &&
          pA.ownerPeerId === pB.ownerPeerId,
        );
      },
      'both same-account peers converged on Primary Personal Chat',
    );

    // 1. Primary Chat with NO @mention from mac-mini -> default-wakes mac-mini ONLY!
    await nodeA.sendHumanMessage(expectedPrimaryId, 'Inspect the local repo status please');
    await waitFor(() => wakesA.length === 1, 'default-local wake on nodeA');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(wakesB.length, 0, 'nodeB must NOT wake when nodeA sends without @mention');

    // 2. Primary Chat with explicit @moyu from mac-mini -> wakes moyu ONLY!
    await nodeA.sendHumanMessage(expectedPrimaryId, '@moyu run the remote check');
    await waitFor(() => wakesB.length === 1, '@moyu selective wake on nodeB');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(wakesA.length, 1, 'nodeA must NOT wake when explicitly targeting @moyu');

    // 3. Primary Chat cannot be closed or deleted!
    assert.throws(() => nodeA.closeRoom(expectedPrimaryId), (err) => err?.code === 'CANNOT_CLOSE_PRIMARY_ROOM');
    assert.throws(() => nodeA.deleteRoom(expectedPrimaryId), (err) => err?.code === 'CANNOT_CLOSE_PRIMARY_ROOM');

    // 4. Legacy rooms still strictly enforce H2H = 0 tokens when no @mention is present!
    const legacyRoom = nodeA.createRoom({ name: 'legacy-h2h', peerIds: [nodeB.peerId] });
    assert.equal(legacyRoom.roomKind, 'legacy');
    await waitFor(() => nodeB.listRooms().some((r) => r.roomId === legacyRoom.roomId), 'legacy room synced');
    await nodeA.sendHumanMessage(legacyRoom.roomId, 'plain human chat with zero mentions');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(wakesA.length, 1, 'legacy H2H message must produce 0 wakeups on nodeA');
    assert.equal(wakesB.length, 1, 'legacy H2H message must produce 0 wakeups on nodeB');
  } finally {
    await Promise.allSettled([nodeA.stop(), nodeB.stop()]);
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test('v0.8.3 Ephemeral Message Boards: 4 primitives, depth/cycle/cap guards, ERR_TASKS_IN_FLIGHT, archive summary, and TTL sweep', async () => {
  const dirA = tempDir('ta-brd-a-');
  const dirB = tempDir('ta-brd-b-');
  const repoDir = tempDir('ta-brd-repo-');
  initGitRepo(repoDir);

  let fakeNow = Date.now();
  const nodeA = new TailAgentNode({
    dataDir: dirA,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
    autoCreatePrimaryRoom: true,
    now: () => fakeNow,
  });
  const nodeB = new TailAgentNode({
    dataDir: dirB,
    displayName: 'moyu',
    agentHandle: 'moyu',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
    now: () => fakeNow,
  });

  const wakesB = [];
  nodeB.setAgentWakeHandler(async (req) => { wakesB.push(req); });

  try {
    await nodeA.start();
    await nodeB.start();

    const code = nodeB.createPairingCode();
    await nodeA.matchLan({ endpoint: `127.0.0.1:${nodeB.peerPort}`, code: code.code });
    await waitFor(() => nodeA.listMatchedPeers().some((p) => p.peerId === nodeB.peerId && p.connected), 'peers connected');

    // Guard 1: callDepth >= 3 -> ERR_MAX_CALL_DEPTH
    assert.throws(
      () => nodeA.createEphemeralBoard({ members: [nodeB.peerId], topic: 'too-deep', callDepth: 3 }),
      (err) => err?.code === 'ERR_MAX_CALL_DEPTH',
    );

    // Guard 2: cycle detection -> ERR_CALL_CYCLE
    assert.throws(
      () => nodeA.createEphemeralBoard({
        members: [nodeB.peerId],
        topic: 'cyclic-call',
        taskRef: 'task-1',
        callStack: [{ peerId: nodeB.peerId, taskRef: 'task-1' }],
      }),
      (err) => err?.code === 'ERR_CALL_CYCLE',
    );

    // Create ephemeral board #1 and verify targeted post + incremental bounded read!
    const board1 = nodeA.createEphemeralBoard({
      members: ['@moyu'],
      topic: 'Cross-machine review board',
      taskRef: 'lt_review_1',
      ttlMs: 60_000,
    });
    assert.equal(board1.roomKind, 'ephemeral');
    assert.equal(board1.boardState, 'open');
    assert.equal(board1.initiatorPeerId, nodeA.peerId);
    assert.equal(board1.callDepth, 0);

    await waitFor(() => nodeB.listEphemeralBoards().some((b) => b.roomId === board1.roomId), 'board synced to nodeB');

    // Primitive 2: postBoardMessage targeted to @moyu
    const msg1 = await nodeA.postBoardMessage({
      roomId: board1.roomId,
      to: '@moyu',
      content: 'Please verify the patch diff.',
    });
    assert.ok(msg1.content.includes('@moyu'));
    await waitFor(() => wakesB.length === 1, '@moyu woken on ephemeral board');

    // Primitive 3: readBoardMessages bounded cursor read
    const read1 = nodeA.readBoardMessages({ roomId: board1.roomId, sinceSeq: 0, limit: 10 });
    assert.equal(read1.topic, 'Cross-machine review board');
    assert.equal(read1.boardState, 'open');
    assert.equal(read1.messages.length, 1);
    const readAfter = nodeA.readBoardMessages({ roomId: board1.roomId, sinceSeq: msg1.seq, limit: 10 });
    assert.equal(readAfter.messages.length, 0);

    // Non-initiator (nodeB) cannot close without force=true!
    await assert.rejects(
      () => nodeB.closeEphemeralBoard({ roomId: board1.roomId, summary: 'unauthorized close' }),
      (err) => err?.code === 'NOT_BOARD_INITIATOR',
    );

    // Link a local Task Pool entry that stays BUSY during close attempt -> ERR_TASKS_IN_FLIGHT!
    let releaseBusyTask;
    const busyGate = new Promise((r) => { releaseBusyTask = r; });
    const runningTaskPromise = nodeA.taskRun({
      taskId: 'lt_review_1',
      title: 'Review patch on main',
      workDir: repoDir,
      mode: 'read',
      prompt: 'Inspect diff',
      boardRoomId: board1.roomId,
      executor: async () => {
        await busyGate;
        return { summary: 'Diff verified with zero regressions.' };
      },
    });
    await waitFor(
      () => nodeA.listLocalTaskPool().some((t) => t.taskId === 'lt_review_1' && t.workSession.leaseState === 'busy'),
      'linked task entered busy leaseState',
    );

    await assert.rejects(
      () => nodeA.closeEphemeralBoard({ roomId: board1.roomId, summary: 'closing early' }),
      (err) => err?.code === 'ERR_TASKS_IN_FLIGHT' && Array.isArray(err?.details?.busyTaskIds) && err.details.busyTaskIds.includes('lt_review_1'),
    );

    // Finish busy task -> now closeEphemeralBoard succeeds, writes Home Workspace MEMORY.md, and posts to Primary Chat!
    releaseBusyTask();
    const taskRes = await runningTaskPromise;
    assert.equal(taskRes.ok, true);

    const closed = await nodeA.closeEphemeralBoard({
      roomId: board1.roomId,
      summary: 'Patch diff verified by mac-mini and moyu.',
      postToPrimary: true,
    });
    assert.equal(closed.ok, true);
    assert.equal(closed.board.boardState, 'archived');
    assert.equal(closed.board.closeSummary, 'Patch diff verified by mac-mini and moyu.');
    assert.ok(closed.memoryPath && existsSync(closed.memoryPath));
    assert.ok(readFileSync(closed.memoryPath, 'utf8').includes('Patch diff verified by mac-mini and moyu.'));

    // Board archival NEVER deletes or resets local Task Pool entries!
    const inspectedAfterClose = nodeA.taskInspect({ taskId: 'lt_review_1' });
    assert.equal(inspectedAfterClose.entry.workSession.turnCount, 1);
    assert.equal(inspectedAfterClose.entry.lastSummary, 'Diff verified with zero regressions.');

    // Posting to an archived board is rejected
    await assert.rejects(
      () => nodeA.postBoardMessage({ roomId: board1.roomId, to: '@moyu', content: 'too late' }),
      (err) => err?.code === 'BOARD_NOT_OPEN',
    );

    // Primary chat received the concise completion notice
    const primaryMsgs = nodeA.getRoomMessages(nodeA.getPrimaryPersonalRoom().roomId);
    assert.ok(primaryMsgs.some((m) => m.content.includes('Patch diff verified by mac-mini and moyu.')));

    // Guard 3: Per-node concurrent active ephemeral board cap (<= 5)
    const createdBoards = [];
    for (let i = 0; i < 5; i += 1) {
      createdBoards.push(nodeA.createEphemeralBoard({
        members: [nodeB.peerId],
        topic: `cap-board-${i}`,
        ttlMs: 1000,
      }));
    }
    assert.throws(
      () => nodeA.createEphemeralBoard({ members: [nodeB.peerId], topic: 'cap-board-6', ttlMs: 1000 }),
      (err) => err?.code === 'ERR_TOO_MANY_BOARDS',
    );

    // TTL auto-archive sweep archives expired idle boards!
    fakeNow += 5000;
    const swept = await nodeA.sweepExpiredEphemeralBoards();
    assert.equal(swept.length, 5);
    assert.equal(nodeA.listEphemeralBoards({ activeOnly: true }).length, 0);
  } finally {
    await Promise.allSettled([nodeA.stop(), nodeB.stop()]);
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('v0.8.3 Local Task Pool: 3 primitives, physical tasks/ ledger, warm reuse, WORK_SESSION_BUSY, HEAD drift, turn cap, blind-review, and 7 Mouth tools', async () => {
  const dir = tempDir('ta-pool-');
  const repoDir = tempDir('ta-pool-repo-');
  initGitRepo(repoDir);
  const realRepo = realpathSync(repoDir);

  let fakeNow = Date.now();
  const node = new TailAgentNode({
    dataDir: dir,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
    now: () => fakeNow,
  });

  try {
    await node.start();
    const homePath = node.getHomeWorkspacePath();
    assert.equal(existsSync(join(homePath, 'tasks')), true, '<home>/tasks/ must auto-initialize');

    // 1. Fresh run creates SQLite entry + <home>/tasks/<taskId>.md + <home>/tasks/index.json
    const run1 = await node.taskRun({
      taskId: 'lt_auth_refactor',
      title: 'Auth middleware refactor',
      workDir: realRepo,
      mode: 'write',
      prompt: 'Inspect auth layer',
      executor: async (ctx) => ({
        summary: `Turn ${ctx.turnNumber}: audited token validation middleware.`,
        planSteps: [
          { id: 's1', title: 'Audit token validation', status: 'done', updatedAt: fakeNow },
          { id: 's2', title: 'Refactor middleware', status: 'in_progress', updatedAt: fakeNow },
        ],
      }),
    });
    assert.equal(run1.ok, true);
    assert.equal(run1.reusedSession, false);
    assert.equal(run1.reuseDecision, 'fresh');
    assert.equal(existsSync(join(homePath, 'tasks', 'index.json')), true);
    assert.equal(existsSync(join(homePath, 'tasks', 'lt_auth_refactor.md')), true);
    const firstSessionId = run1.entry.workSession.externalSessionId;

    // 2. taskLookup L1 (exact taskId & exact workDir+branch) and L2 (keyword ranking)
    const l1Id = node.taskLookup({ taskId: 'lt_auth_refactor' });
    assert.equal(l1Id.length, 1);
    assert.equal(l1Id[0].matchTier, 'L1_exact_id');
    assert.equal(l1Id[0].headDrifted, false);

    const l1Ws = node.taskLookup({ workDir: realRepo, branch: 'main' });
    assert.equal(l1Ws.length, 1);
    assert.equal(l1Ws[0].matchTier, 'L1_exact_workspace');

    const l2Query = node.taskLookup({ query: 'middleware validation' });
    assert.equal(l2Query.length, 1);
    assert.equal(l2Query[0].matchTier, 'L2_ranked');

    // 3. Warm reuse on turn 2 (< 20 turns, same HEAD, idle < 4h)
    const run2 = await node.taskRun({
      taskId: 'lt_auth_refactor',
      workDir: realRepo,
      mode: 'write',
      prompt: 'Apply middleware refactor',
      executor: async (ctx) => ({
        summary: `Turn ${ctx.turnNumber}: applied middleware refactor.`,
      }),
    });
    assert.equal(run2.ok, true);
    assert.equal(run2.reusedSession, true);
    assert.equal(run2.reuseDecision, 'reused_warm');
    assert.equal(run2.entry.workSession.externalSessionId, firstSessionId);
    assert.equal(run2.entry.workSession.turnCount, 2);

    // 4. WORK_SESSION_BUSY lease guard & single-writer lock
    let releaseBusy;
    const busyWait = new Promise((r) => { releaseBusy = r; });
    const busyRun = node.taskRun({
      taskId: 'lt_auth_refactor',
      workDir: realRepo,
      mode: 'write',
      prompt: 'Hold busy lock',
      executor: async () => {
        await busyWait;
        return { summary: 'Released lock cleanly.' };
      },
    });
    await waitFor(
      () => node.taskLookup({ taskId: 'lt_auth_refactor' })[0]?.leaseState === 'busy',
      'task leased busy',
    );
    const collisionSame = await node.taskRun({
      taskId: 'lt_auth_refactor',
      workDir: realRepo,
      mode: 'read',
      prompt: 'Concurrent access on same taskId',
    });
    assert.equal(collisionSame.ok, false);
    assert.equal(collisionSame.code, 'WORK_SESSION_BUSY');

    const collisionOtherWriter = await node.taskRun({
      taskId: 'lt_other_writer',
      workDir: realRepo,
      mode: 'write',
      prompt: 'Concurrent writer on same workDir/branch',
    });
    assert.equal(collisionOtherWriter.ok, false);
    assert.equal(collisionOtherWriter.code, 'WORK_SESSION_BUSY');

    releaseBusy();
    await busyRun;

    // 5. Blind review ALWAYS forces a fresh isolated session!
    const blindRun = await node.taskRun({
      taskId: 'lt_auth_refactor',
      workDir: realRepo,
      mode: 'blind-review',
      prompt: 'Independently audit the refactor',
      executor: async (ctx) => ({ summary: `Blind review session ${ctx.externalSessionId}` }),
    });
    assert.equal(blindRun.ok, true);
    assert.equal(blindRun.reusedSession, false);
    assert.equal(blindRun.reuseDecision, 'forced_fresh_blind_review');
    assert.notEqual(blindRun.entry.workSession.externalSessionId, firstSessionId);

    // 6. Git HEAD drift detection -> rotates cleanly seeded from <home>/tasks/<taskId>.md!
    writeFileSync(join(realRepo, 'auth.ts'), 'export const ok = true;\n');
    execFileSync('git', ['-C', realRepo, 'add', 'auth.ts'], { stdio: 'pipe' });
    execFileSync('git', ['-C', realRepo, 'commit', '-m', 'feat: add auth.ts'], { stdio: 'pipe' });

    const driftedLookup = node.taskLookup({ taskId: 'lt_auth_refactor' });
    assert.equal(driftedLookup[0].headDrifted, true);

    let capturedSeed = null;
    const driftedRun = await node.taskRun({
      taskId: 'lt_auth_refactor',
      workDir: realRepo,
      mode: 'read',
      prompt: 'Continue after HEAD moved',
      executor: async (ctx) => {
        capturedSeed = ctx.seededSummaryMarkdown;
        return { summary: 'Rotated after git HEAD drift.' };
      },
    });
    assert.equal(driftedRun.ok, true);
    assert.equal(driftedRun.reusedSession, false);
    assert.equal(driftedRun.reuseDecision, 'rotated_head_drift');
    assert.equal(driftedRun.seededFromSummary, true);
    assert.ok(capturedSeed && capturedSeed.includes('Auth middleware refactor'));

    // 7. Turn cap rotation (20 turns -> rotated_turn_cap)
    const fastExec = async (ctx) => ({ summary: `fast turn ${ctx.turnNumber}` });
    const capTask = await node.taskRun({
      taskId: 'lt_turn_cap',
      title: 'Long-running task',
      workDir: realRepo,
      mode: 'read',
      prompt: 'Seed task',
      executor: fastExec,
    });
    assert.equal(capTask.ok, true);
    // Simulate 19 additional warm turns quickly
    for (let i = 0; i < 19; i += 1) {
      const r = await node.taskRun({ taskId: 'lt_turn_cap', workDir: realRepo, mode: 'read', prompt: `turn ${i}`, executor: fastExec });
      assert.equal(r.ok, true);
      assert.equal(r.reuseDecision, 'reused_warm');
    }
    const turn21 = await node.taskRun({ taskId: 'lt_turn_cap', workDir: realRepo, mode: 'read', prompt: 'turn 21', executor: fastExec });
    assert.equal(turn21.ok, true);
    assert.equal(turn21.reusedSession, false);
    assert.equal(turn21.reuseDecision, 'rotated_turn_cap');
    assert.equal(turn21.seededFromSummary, true);

    // 8. Idle > 4h rotation -> rotated_stale
    fakeNow += 5 * 60 * 60 * 1000;
    const staleRun = await node.taskRun({ taskId: 'lt_turn_cap', workDir: realRepo, mode: 'read', prompt: 'after 5h idle', executor: fastExec });
    assert.equal(staleRun.ok, true);
    assert.equal(staleRun.reusedSession, false);
    assert.equal(staleRun.reuseDecision, 'rotated_stale');
    assert.equal(staleRun.seededFromSummary, true);

    // 9. taskInspect returns structured entry + markdown + homeWorkspace.localTaskCount
    const inspected = node.taskInspect({ taskId: 'lt_auth_refactor' });
    assert.equal(inspected.entry.taskId, 'lt_auth_refactor');
    assert.ok(inspected.markdown.includes('# Auth middleware refactor'));
    assert.equal(node.getHomeWorkspaceStatus().localTaskCount, 2);

    // 10. All consolidated ToolKernel tools register cleanly
    const registeredToolNames = [];
    const fakeToolsCtx = {
      tools: {
        register(tool) {
          registeredToolNames.push(tool.name);
          return () => {};
        },
      },
    };
    const disposeTools = registerMouthTools(fakeToolsCtx, node);
    try {
      for (const expectedName of [
        'ta_workspace',
        'ta_task',
        'ta_session',
        'ta_catalog',
        'ta_caselaw',
        'ta_memory',
        'ta_brain_plan',
        'ta_plan_execute',
        'ta_room',
        'ta_fleet_watch',
        'ta_hand_progress',
      ]) {
        assert.ok(registeredToolNames.includes(expectedName), `Missing ToolKernel tool ${expectedName}`);
      }
    } finally {
      disposeTools();
    }
  } finally {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});
