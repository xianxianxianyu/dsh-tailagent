import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TailAgentNode } from '../../packages/core/lib/index.js';
import {
  DEFAULT_DSH_SIDEBAR_WORKSPACE_TITLE,
  DshAgentWakeBridge,
  DshSidebarWorkspaceSync,
  evaluateExtraDirsFileAutoApproval,
  resolveMouthWorkspaceLayout,
} from '../../packages/dsh-plugin/lib/index.js';

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function initGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main', dir], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@tailagent.dev'], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test User'], { stdio: 'pipe' });
  writeFileSync(join(dir, 'README.md'), '# test repo\n');
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'], { stdio: 'pipe' });
}

function makeFakeWakeContext(options = {}) {
  const listeners = new Map();
  const createCalls = [];
  const disposeCalls = [];
  const prompts = [];
  const approvalOutcomes = [];

  const emit = (eventName, ...args) => {
    for (const fn of [...(listeners.get(eventName) ?? [])]) {
      fn(...args);
    }
  };

  const addListener = (eventName, fn) => {
    let arr = listeners.get(eventName);
    if (!arr) {
      arr = [];
      listeners.set(eventName, arr);
    }
    arr.push(fn);
    return () => {
      const idx = arr.indexOf(fn);
      if (idx !== -1) arr.splice(idx, 1);
    };
  };

  const agentCtx = {
    on: addListener,
    get(name) {
      if (name === 'tools') {
        return { restrict() { return () => {}; } };
      }
      return undefined;
    },
  };

  const emitApprovalRequest = async (req) => {
    const fns = [...(listeners.get('approval/request') ?? [])];
    let idx = 0;
    const next = async () => {
      const fn = fns[idx++];
      if (!fn) return 'unavailable';
      return fn(req, next);
    };
    return next();
  };

  const makeHandle = (sessionId) => {
    const session = {
      id: sessionId,
      __lastTurn: 0,
      append() { return { seq: 0 }; },
      async flush() {},
    };
    return {
      agent: {
        id: sessionId,
        session,
        status: 'idle',
        whenIdle: async () => {},
        cancel() {},
        followup(msg) {
          const text = msg?.content?.map((b) => (b.type === 'text' ? b.text : '')).join('\n') ?? '';
          prompts.push(text);
          const nextTurn = session.__lastTurn + 1;
          session.__lastTurn = nextTurn;
          setTimeout(async () => {
            emit('session/event', session, { type: 'turn/start', data: { turn: nextTurn } });
            if (options.onTurn) {
              await options.onTurn({ session, turn: nextTurn, emit, emitApprovalRequest, approvalOutcomes });
            }
            emit('session/event', session, {
              type: 'assistant/message',
              data: {
                turn: nextTurn,
                step: 1,
                message: { content: [{ type: 'text', text: `reply-${nextTurn}` }] },
              },
            });
            emit('session/event', session, {
              type: 'turn/end',
              data: { turn: nextTurn, reason: { kind: 'completed' } },
            });
          }, 5);
        },
      },
      dispose: async () => {
        disposeCalls.push(sessionId);
      },
    };
  };

  const ctx = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    on: addListener,
    get(name) {
      if (name === 'agentPresets') {
        return {
          defaultId: 'standard',
          async resolve(id) { return { id: id ?? 'standard' }; },
          async mount() { return { id: 'standard' }; },
        };
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => undefined };
      }
      return undefined;
    },
    agents: {
      turnBoundaryOf(session) {
        return { lastTurn: session.__lastTurn ?? 0 };
      },
      async resume(opts) {
        const err = new Error(`session "${opts.resumeSessionId}" not found`);
        err.name = 'SessionPersistenceNotFoundError';
        throw err;
      },
      async create(opts) {
        createCalls.push(opts);
        await opts.setup?.(agentCtx, { id: opts.sessionId });
        return makeHandle(opts.sessionId);
      },
    },
  };

  return { ctx, createCalls, disposeCalls, prompts, approvalOutcomes };
}

test('v0.8.3 Home Workspace: default auto-init preserves user edits and enforces 3-layer boundary', async () => {
  const dataDir = tempDir('ta-hw-init-');
  const defaultWs = join(dataDir, 'workspace');
  mkdirSync(join(defaultWs, 'memory'), { recursive: true });
  writeFileSync(join(defaultWs, 'AGENTS.md'), '# Custom User AGENTS\nKeep me intact.\n');

  const node = new TailAgentNode({
    dataDir,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  try {
    await node.start();
    const status = node.getHomeWorkspaceStatus();
    assert.equal(status.isDefault, true);
    assert.equal(status.exists, true);
    assert.equal(status.autoApproveBoundWorkspaceFiles, true);

    // Structure initialized without clobbering user's AGENTS.md.
    assert.equal(readFileSync(join(status.path, 'AGENTS.md'), 'utf8'), '# Custom User AGENTS\nKeep me intact.\n');
    assert.equal(existsSync(join(status.path, 'skills')), true);
    assert.equal(existsSync(join(status.path, 'memory', 'node.md')), true);
    assert.equal(existsSync(join(status.path, 'memory', 'rooms')), true);
    assert.equal(existsSync(join(status.path, 'scratch')), true);

    // Machine-private files stay strictly inside dataDir, NOT inside Home Workspace.
    assert.equal(existsSync(join(dataDir, 'identity.json')), true);
    assert.equal(existsSync(join(dataDir, 'tailagent.sqlite')), true);
    assert.equal(existsSync(join(status.path, 'identity.json')), false);
    assert.equal(existsSync(join(status.path, 'tailagent.sqlite')), false);
  } finally {
    await node.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('v0.8.3 Home Workspace: custom switching persists across restart, rejects unsafe paths, and preserves previous folder', async () => {
  const dataDir = tempDir('ta-hw-switch-data-');
  const customDir = join(tempDir('ta-hw-custom-'), 'team-home');
  const gitRepo = tempDir('ta-hw-git-');
  initGitRepo(gitRepo);

  const makeNode = () => new TailAgentNode({
    dataDir,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  let node = makeNode();
  try {
    await node.start();
    const origPath = node.getHomeWorkspacePath();
    writeFileSync(join(origPath, 'memory', 'node.md'), '# Original Node Memory\n');

    // Reject dangerous paths: '/', homedir(), inside .git, traversal '..', relative path.
    for (const badPath of ['/', homedir(), join(gitRepo, '.git'), join(gitRepo, '.git', 'sub'), '/tmp/../etc', 'relative/path', '']) {
      assert.throws(
        () => node.setHomeWorkspace(badPath),
        (err) => err?.code === 'INVALID_HOME_WORKSPACE_PATH' && err?.statusCode === 400,
        `Expected INVALID_HOME_WORKSPACE_PATH for: ${badPath}`,
      );
    }

    // Switch to custom folder (does not exist yet -> auto-initialized).
    const switchedEvents = [];
    node.subscribe((ev) => {
      if (ev.type === 'home_workspace.changed') switchedEvents.push(ev.homeWorkspace);
    });
    const switched = node.setHomeWorkspace(customDir);
    assert.equal(switched.isDefault, false);
    assert.equal(switched.path, realpathSync(customDir));
    assert.equal(existsSync(join(switched.path, 'AGENTS.md')), true);
    assert.equal(switchedEvents.length, 1);

    // Old directory remains completely intact.
    assert.equal(readFileSync(join(origPath, 'memory', 'node.md'), 'utf8'), '# Original Node Memory\n');

    // Toggle policy & verify persistence across restart!
    node.setAutoApproveBoundWorkspaceFiles(false);
    await node.stop();

    node = makeNode();
    await node.start();
    const reloaded = node.getHomeWorkspaceStatus();
    assert.equal(reloaded.isDefault, false);
    assert.equal(reloaded.path, realpathSync(customDir));
    assert.equal(reloaded.autoApproveBoundWorkspaceFiles, false);

    // Reset back to default cleanly.
    const reset = node.resetHomeWorkspace();
    assert.equal(reset.isDefault, true);
    assert.equal(reset.path, origPath);
  } finally {
    await node.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(join(customDir, '..'), { recursive: true, force: true });
    rmSync(gitRepo, { recursive: true, force: true });
  }
});

test('v0.8.3 Home Workspace: per-room memory/artifacts isolate safely, block secrets & traversal, and freeze per Epoch', async () => {
  const dataDir = tempDir('ta-hw-mem-');
  const outsideDir = tempDir('ta-hw-outside-');
  const node = new TailAgentNode({
    dataDir,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  try {
    await node.start();

    // Create a custom workspace skill to verify progressive-disclosure index.
    const skillDir = join(node.getHomeWorkspacePath(), 'skills', 'release-audit');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, 'SKILL.md'),
      '---\nname: release-audit\ndescription: Verify release invariants without modifying tags.\n---\n# Long body\n',
    );

    // Two rooms with identical name "# test" -> isolated per <slug>-<shortId>!
    const r1 = node.createRoom({ name: 'test', peerIds: [] });
    const r2 = node.createRoom({ name: 'test', peerIds: [] });

    const m1 = node.appendRoomMemory({ roomId: r1.roomId, content: 'Room 1 owns database migration.' });
    const m2 = node.appendRoomMemory({ roomId: r2.roomId, content: 'Room 2 owns UI styling.' });
    assert.notEqual(m1.path, m2.path);

    const art = node.writeRoomArtifact({
      roomId: r1.roomId,
      filename: 'specs/migration-plan.md',
      content: '# Migration Plan\nSafe additive SQLite columns.\n',
    });
    assert.equal(art.relativePath, 'specs/migration-plan.md');
    assert.equal(existsSync(art.path), true);

    // Reject path traversal & symlink escapes in artifacts.
    assert.throws(
      () => node.writeRoomArtifact({ roomId: r1.roomId, filename: '../escape.md', content: 'nope' }),
      (err) => err?.code === 'INVALID_ARTIFACT_PATH',
    );
    const artifactsDir = join(m1.path, '..', 'artifacts');
    symlinkSync(outsideDir, join(artifactsDir, 'escape-link'));
    assert.throws(
      () => node.writeRoomArtifact({ roomId: r1.roomId, filename: 'escape-link/pwn.md', content: 'nope' }),
      (err) => err?.code === 'PATH_OUTSIDE_CONFINEMENT',
    );

    // Reject secrets in room memory, node memory, and artifacts.
    const secrets = [
      'API key is sk-proj-1234567890abcdefghijklmnop',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIE...',
      'token: ghp_1234567890abcdefghij1234567890abcdef',
      'google: AIzaSyD-1234567890abcdefghij12345678',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload',
    ];
    for (const secret of secrets) {
      assert.throws(
        () => node.appendRoomMemory({ roomId: r1.roomId, content: secret }),
        (err) => err?.code === 'SECRET_DETECTED',
      );
      assert.throws(
        () => node.appendNodeMemory({ content: secret }),
        (err) => err?.code === 'SECRET_DETECTED',
      );
      assert.throws(
        () => node.writeRoomArtifact({ roomId: r1.roomId, filename: 'leak.md', content: secret }),
        (err) => err?.code === 'SECRET_DETECTED',
      );
    }

    // Epoch-frozen pointer prefix stays byte-identical within Epoch 1 even after MEMORY.md mutates,
    // then refreshes automatically on Epoch 2 (full MEMORY.md stays pullable via readHomeWorkspaceMemorySnapshot / ta_memory).
    const r1Snap = node.readHomeWorkspaceMemorySnapshot(r1.roomId);
    assert.ok(r1Snap.renderedMarkdown.includes('Room 1 owns database migration.'));
    assert.ok(r1Snap.renderedMarkdown.includes('release-audit: Verify release invariants without modifying tags.'));
    assert.ok(!r1Snap.renderedMarkdown.includes('Room 2 owns UI styling.'));

    const ep1Frozen = node.freezeRoomWakeEpochMemory(r1.roomId);
    assert.ok(ep1Frozen.frozenMemoryMd?.includes('ta_memory(read)'));
    assert.ok(ep1Frozen.frozenMemoryMd?.includes('MEMORY.md='));

    node.appendRoomMemory({ roomId: r1.roomId, content: 'Late fact added mid-epoch.' });
    const ep1SecondRead = node.freezeRoomWakeEpochMemory(r1.roomId);
    assert.equal(ep1SecondRead.frozenMemoryMd, ep1Frozen.frozenMemoryMd, 'Frozen pointer prefix must stay byte-stable within epoch');

    const ep2 = node.advanceRoomWakeEpoch(r1.roomId, { reason: 'manual_reset', summary: null });
    assert.equal(ep2.frozenMemoryMd, null);
    const ep2Frozen = node.freezeRoomWakeEpochMemory(r1.roomId);
    assert.notEqual(ep2Frozen.frozenMemoryMd, ep1Frozen.frozenMemoryMd, 'Rotated epoch must refresh frozen pointer metadata (MEMORY.md byte size changed)');
    assert.ok(node.readHomeWorkspaceMemorySnapshot(r1.roomId).renderedMarkdown.includes('Late fact added mid-epoch.'));
  } finally {
    await node.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('v0.8.3 Home Workspace: Mouth cwd layout & scoped extraDirs file-tool auto-approval guardrails', async () => {
  const dataDir = tempDir('ta-hw-wake-');
  const repo1 = tempDir('ta-hw-repo1-');
  const repo2 = tempDir('ta-hw-repo2-');
  const outsideDir = tempDir('ta-hw-outside-');
  initGitRepo(repo1);
  initGitRepo(repo2);
  const realRepo1 = realpathSync(repo1);
  const realRepo2 = realpathSync(repo2);
  const realOutside = realpathSync(outsideDir);

  // Create a symlink inside repo2 pointing outside to verify symlink-escape rejection.
  symlinkSync(realOutside, join(realRepo2, 'evil-link'));
  writeFileSync(join(realOutside, 'secret.txt'), 'top-secret\n');

  const node = new TailAgentNode({
    dataDir,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  try {
    await node.start();
    const homePath = node.getHomeWorkspacePath();
    const room = node.createRoom({ name: 'layout-room', peerIds: [] });

    // 0 bound workspaces -> cwd = Home Workspace, extraDirs = []
    const layout0 = resolveMouthWorkspaceLayout(node, room.roomId);
    assert.equal(layout0.cwd, homePath);
    assert.deepEqual(layout0.extraDirs, []);

    // 1 bound workspace -> cwd = repo1, extraDirs = [homePath]
    await node.bindWorkspaceToRoom({ roomId: room.roomId, path: realRepo1 });
    const layout1 = resolveMouthWorkspaceLayout(node, room.roomId);
    assert.equal(layout1.cwd, realRepo1);
    assert.deepEqual(layout1.extraDirs, [homePath]);

    // 2 bound workspaces -> cwd = Home Workspace (never $HOME!), extraDirs = [repo1, repo2]
    await node.bindWorkspaceToRoom({ roomId: room.roomId, path: realRepo2 });
    const layout2 = resolveMouthWorkspaceLayout(node, room.roomId);
    assert.equal(layout2.cwd, homePath);
    assert.deepEqual([...layout2.extraDirs].sort(), [realRepo1, realRepo2].sort());

    // Direct policy matrix on evaluateExtraDirsFileAutoApproval:
    // 1. Allowlisted file tool strictly inside extraDirs for same-account owner -> ALLOW
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: true,
        isAuthorizedOwner: true,
        toolName: 'read_file',
        rawArgs: { path: join(realRepo2, 'README.md') },
        cwd: homePath,
        extraDirs: layout2.extraDirs,
      }).allow,
      true,
    );
    // 2. Shell/bash tool -> REJECT even if path is inside extraDirs!
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: true,
        isAuthorizedOwner: true,
        toolName: 'bash',
        rawArgs: { command: `cat ${join(realRepo2, 'README.md')}`, path: join(realRepo2, 'README.md') },
        cwd: homePath,
        extraDirs: layout2.extraDirs,
      }).allow,
      false,
    );
    // 3. Symlink escape inside extraDirs pointing to outsideDir -> REJECT!
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: true,
        isAuthorizedOwner: true,
        toolName: 'read_file',
        rawArgs: { path: join(realRepo2, 'evil-link', 'secret.txt') },
        cwd: homePath,
        extraDirs: layout2.extraDirs,
      }).allow,
      false,
    );
    // 4. Traversal '..' outside extraDirs -> REJECT!
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: true,
        isAuthorizedOwner: true,
        toolName: 'write_file',
        rawArgs: { path: join(realRepo2, '..', 'escaped.txt') },
        cwd: homePath,
        extraDirs: layout2.extraDirs,
      }).allow,
      false,
    );
    // 5. LAN guest / unauthorized actor -> REJECT!
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: true,
        isAuthorizedOwner: false,
        toolName: 'read_file',
        rawArgs: { path: join(realRepo2, 'README.md') },
        cwd: homePath,
        extraDirs: layout2.extraDirs,
      }).allow,
      false,
    );
    // 6. Policy toggled off -> REJECT!
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: false,
        isAuthorizedOwner: true,
        toolName: 'read_file',
        rawArgs: { path: join(realRepo2, 'README.md') },
        cwd: homePath,
        extraDirs: layout2.extraDirs,
      }).allow,
      false,
    );

    // End-to-end via DshAgentWakeBridge: verify auto-approval executes live and records CoT notice step,
    // while shell approval waits for manual decision (never auto-approved)!
    const fake = makeFakeWakeContext({
      onTurn: async ({ session, turn, emit, emitApprovalRequest, approvalOutcomes }) => {
        emit('session/event', session, {
          type: 'tool/call',
          data: {
            turn,
            callId: 'call_file_ok',
            name: 'read_file',
            arguments: JSON.stringify({ path: join(realRepo2, 'README.md') }),
          },
        });
        const fileOutcome = await emitApprovalRequest({
          agent: { id: session.id },
          toolName: 'read_file',
          callId: 'call_file_ok',
          reason: 'read file outside cwd',
        });
        approvalOutcomes.push({ kind: 'file', outcome: fileOutcome });

        emit('session/event', session, {
          type: 'tool/call',
          data: {
            turn,
            callId: 'call_bash_no',
            name: 'bash',
            arguments: JSON.stringify({ command: 'ls', path: join(realRepo2, 'README.md') }),
          },
        });
        const abortCtrl = new AbortController();
        const bashPromise = emitApprovalRequest({
          agent: { id: session.id },
          toolName: 'bash',
          callId: 'call_bash_no',
          reason: 'run shell command',
          signal: abortCtrl.signal,
        });
        // Confirm bash did NOT resolve synchronously (must await manual approval).
        let bashSettledEarly = false;
        void bashPromise.then(() => { bashSettledEarly = true; });
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(bashSettledEarly, false, 'bash must NEVER be auto-approved');
        abortCtrl.abort();
        const bashOutcome = await bashPromise;
        approvalOutcomes.push({ kind: 'bash', outcome: bashOutcome });
      },
    });

    const bridge = new DshAgentWakeBridge(fake.ctx, node, { wakeHandleIdleDisposeMs: 60_000 });
    try {
      const latestRoom = node.getState().rooms.find((r) => r.roomId === room.roomId);
      const agentMember = latestRoom.members.find((m) => m.kind === 'agent');
      const msg = await node.sendHumanMessage(room.roomId, '@mac-mini check repo2');
      await bridge.handleWake({
        room: latestRoom,
        targetAgent: agentMember,
        triggerMessage: msg,
        deltaMessages: [msg],
        hop: 0,
        maxHops: latestRoom.maxHops,
        chainId: msg.chainId,
        signal: new AbortController().signal,
      });

      assert.equal(fake.createCalls[0].meta.cwd, homePath);
      assert.equal(fake.createCalls[0].meta.origin, 'side');
      assert.deepEqual(fake.approvalOutcomes, [
        { kind: 'file', outcome: 'allowed-once' },
        { kind: 'bash', outcome: 'cancelled' },
      ]);
      const messages = node.getRoomMessages(room.roomId);
      const agentMsg = messages.find((m) => m.senderKind === 'agent');
      assert.ok(
        agentMsg?.trace?.steps.some((s) => s.title === '按房间工作区白名单自动放行文件操作'),
        'Expected auto-approval notice step in persisted CoT trace',
      );

      // Switching Home Workspace disposes cached handle and rotates room wake epoch cleanly!
      const customWs = join(tempDir('ta-hw-switch-live-'), 'next-home');
      try {
        node.setHomeWorkspace(customWs);
        assert.ok(fake.disposeCalls.length >= 1, 'Switching Home Workspace must dispose cached handle');
        assert.equal(node.getRoomWakeEpoch(room.roomId).rotationReason, 'home_workspace_changed');
      } finally {
        rmSync(join(customWs, '..'), { recursive: true, force: true });
      }
    } finally {
      await bridge.dispose();
    }
  } finally {
    await node.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repo1, { recursive: true, force: true });
    rmSync(repo2, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('v0.8.3 Home Workspace: DSH sidebar registration (startup once, manual delete respected, toggle re-sync, safe switch cleanup)', async () => {
  const dataDir = tempDir('ta-hw-sidebar-');
  const customRoot = tempDir('ta-hw-sidebar-custom-');
  const customA = join(customRoot, 'studio-a');
  const customB = join(customRoot, 'studio-b');

  // Fake DSH WorkspaceRegistry faithfully modeling create/get/delete/list & sessionIds.
  let seq = 0;
  const byId = new Map();
  const byPath = new Map();
  const createCalls = [];
  const deleteCalls = [];

  const registry = {
    async create(rawPath, title) {
      const canonical = realpathSync(rawPath);
      createCalls.push({ path: canonical, title });
      const existingId = byPath.get(canonical);
      if (existingId && byId.has(existingId)) {
        return byId.get(existingId);
      }
      seq += 1;
      const ws = {
        id: `ws-${seq}`,
        path: canonical,
        title: title ?? 'workspace',
        sessionIds: [],
      };
      byId.set(ws.id, ws);
      byPath.set(canonical, ws.id);
      return ws;
    },
    get(id) {
      return byId.get(id);
    },
    async delete(id) {
      deleteCalls.push(id);
      const ws = byId.get(id);
      if (!ws) return false;
      byId.delete(id);
      if (byPath.get(ws.path) === id) byPath.delete(ws.path);
      return true;
    },
    list() {
      return [...byId.values()];
    },
  };

  const makeNode = () =>
    new TailAgentNode({
      dataDir,
      displayName: 'mac-mini',
      agentHandle: 'mac-mini',
      peerHost: '127.0.0.1',
      peerPort: 0,
      advertisedHosts: ['127.0.0.1'],
      enableMdns: false,
      enableTailnet: false,
    });

  let node = makeNode();
  try {
    await node.start();
    const defaultPath = node.getHomeWorkspacePath();

    // 1. First startup registers TailAgent workspace once.
    let sync = new DshSidebarWorkspaceSync(node, () => registry);
    const s1 = await sync.syncOnStartup();
    assert.equal(s1.syncHomeWorkspaceToDshSidebar, true);
    assert.equal(s1.dshSidebarWorkspaceId, 'ws-1');
    assert.equal(createCalls.length, 1);
    assert.equal(createCalls[0].title, DEFAULT_DSH_SIDEBAR_WORKSPACE_TITLE);
    assert.equal(createCalls[0].path, defaultPath);

    // 2. User manually deletes it from DSH sidebar -> simulated restart must NOT re-add it!
    await registry.delete('ws-1');
    assert.equal(registry.list().length, 0);
    await node.stop();

    node = makeNode();
    await node.start();
    sync = new DshSidebarWorkspaceSync(node, () => registry);
    const afterRestart = await sync.syncOnStartup();
    assert.equal(createCalls.length, 1, 'Restart after manual sidebar deletion must not re-create workspace');
    assert.equal(registry.list().length, 0);
    assert.equal(afterRestart.dshSidebarWorkspaceId, null);

    // 3. Explicit Settings toggle ON re-registers TailAgent immediately.
    const resynced = await sync.onSyncPolicyChanged(true);
    assert.equal(createCalls.length, 2);
    assert.equal(resynced.dshSidebarWorkspaceId, 'ws-2');
    assert.equal(registry.get('ws-2')?.title, 'TailAgent');

    // 4. Switching Home Workspace to customA while ws-2 is empty registers customA and deletes empty ws-2.
    const swA = node.setHomeWorkspace(customA);
    const syncedA = await sync.onHomeWorkspaceChanged(swA.path);
    assert.equal(syncedA.dshSidebarWorkspaceId, 'ws-3');
    assert.equal(registry.get('ws-2'), undefined, 'Empty previous TailAgent sidebar registration should be cleaned up');
    assert.equal(registry.get('ws-3')?.path, realpathSync(customA));
    assert.equal(registry.get('ws-3')?.title, 'TailAgent');

    // 5. Attach a user session to ws-3, then switch to customB -> ws-3 MUST NOT be deleted!
    registry.get('ws-3').sessionIds.push('session-user-forked-1');
    const swB = node.setHomeWorkspace(customB);
    const syncedB = await sync.onHomeWorkspaceChanged(swB.path);
    assert.equal(syncedB.dshSidebarWorkspaceId, 'ws-4');
    assert.ok(registry.get('ws-3'), 'Non-empty previous sidebar workspace must NEVER be deleted');
    assert.equal(registry.get('ws-4')?.path, realpathSync(customB));

    // 6. Toggle OFF cleans up empty ws-4, while keeping ws-3 untouched.
    const turnedOff = await sync.onSyncPolicyChanged(false);
    assert.equal(turnedOff.syncHomeWorkspaceToDshSidebar, false);
    assert.equal(turnedOff.dshSidebarWorkspaceId, null);
    assert.equal(registry.get('ws-4'), undefined, 'Empty workspace cleaned up on toggle OFF');
    assert.ok(registry.get('ws-3'), 'Non-empty workspace preserved on toggle OFF');

    // 7. Toggle ON again, attach session to ws-5, then toggle OFF -> ws-5 preserved!
    const turnedOnAgain = await sync.onSyncPolicyChanged(true);
    assert.equal(turnedOnAgain.dshSidebarWorkspaceId, 'ws-5');
    registry.get('ws-5').sessionIds.push('session-user-chat-2');
    const turnedOffNonEmpty = await sync.onSyncPolicyChanged(false);
    assert.equal(turnedOffNonEmpty.syncHomeWorkspaceToDshSidebar, false);
    assert.ok(registry.get('ws-5'), 'Non-empty sidebar workspace must stay intact when toggling sync OFF');
  } finally {
    await node.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(customRoot, { recursive: true, force: true });
  }
});
