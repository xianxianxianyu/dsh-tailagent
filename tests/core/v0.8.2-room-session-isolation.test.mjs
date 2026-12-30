import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  formatRoomWakeSessionId,
  TailAgentNode,
} from '../../packages/core/lib/index.js';
import {
  classifySessionResumeError,
  createCordisDshHandExecutor,
  DEFAULT_WAKE_EPOCH_IDLE_ROTATE_MS,
  DEFAULT_WAKE_EPOCH_TOKEN_BUDGET,
  DEFAULT_WAKE_HANDLE_IDLE_DISPOSE_MS,
  DshAgentWakeBridge,
  isTailAgentWakeSessionId,
} from '../../packages/dsh-plugin/lib/index.js';

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeNamedError(name, message) {
  const err = new Error(message);
  err.name = name;
  return err;
}

async function waitFor(predicate, label = 'condition', timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms waiting for: ${label}`);
}

function makeFakeContext(options = {}) {
  const listeners = new Map();
  const warnings = [];
  const createCalls = [];
  const resumeCalls = [];
  const disposeCalls = [];
  const restrictedHistory = [];
  const services = options.services ?? {};

  const logger = {
    debug() {},
    info() {},
    warn(msg, meta) {
      warnings.push({ msg, meta });
    },
    error() {},
  };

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
        return {
          restrict(filter) {
            restrictedHistory.push(filter);
            return () => {};
          },
        };
      }
      return undefined;
    },
  };

  const makeDefaultHandle = (sessionId, replyText = 'ok', opts = {}) => {
    const appendedEvents = [];
    let flushCount = 0;
    const session = {
      id: sessionId,
      __lastTurn: 0,
      append(type, data, appendOpts) {
        appendedEvents.push({ type, data, opts: appendOpts });
        return { type, data, seq: appendedEvents.length - 1 };
      },
      async flush() {
        flushCount += 1;
      },
    };
    const handle = {
      appendedEvents,
      get flushCount() {
        return flushCount;
      },
      agent: {
        id: sessionId,
        session,
        status: 'idle',
        whenIdle: async () => {},
        cancel() {},
        followup(msg) {
          if (opts.onFollowup) {
            opts.onFollowup(msg, { session, emit });
            return;
          }
          const nextTurn = session.__lastTurn + 1;
          session.__lastTurn = nextTurn;
          setTimeout(() => {
            emit('session/event', session, { type: 'turn/start', data: { turn: nextTurn } });
            emit('session/event', session, {
              type: 'assistant/message',
              data: {
                turn: nextTurn,
                step: 1,
                message: { content: [{ type: 'text', text: replyText }] },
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
        if (opts.onDispose) {
          await opts.onDispose(sessionId);
        }
      },
    };
    return handle;
  };

  const ctx = {
    logger,
    on: addListener,
    get(name) {
      if (name in services) return services[name];
      if (name === 'agentPresets') {
        return {
          defaultId: 'standard',
          async resolve(id) {
            return { id: id ?? 'standard' };
          },
          async mount() {
            return { id: 'standard' };
          },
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
      async resume(resumeOpts) {
        resumeCalls.push(resumeOpts);
        if (options.onResume) {
          return options.onResume(resumeOpts, { agentCtx, emit, makeDefaultHandle });
        }
        throw makeNamedError('SessionPersistenceNotFoundError', `session "${resumeOpts.resumeSessionId}" not found`);
      },
      async create(createOpts) {
        createCalls.push(createOpts);
        if (options.onCreate) {
          return options.onCreate(createOpts, { agentCtx, emit, makeDefaultHandle });
        }
        await createOpts.setup?.(agentCtx, { id: createOpts.sessionId });
        return makeDefaultHandle(createOpts.sessionId);
      },
    },
  };

  return {
    ctx,
    warnings,
    createCalls,
    resumeCalls,
    disposeCalls,
    restrictedHistory,
    emit,
    makeDefaultHandle,
  };
}

function makeNode(dataDir, handle = 'alpha') {
  return new TailAgentNode({
    dataDir,
    displayName: handle,
    agentHandle: handle,
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });
}

test('v0.8.2 constants, session ID matcher, and strict resume error classifier', () => {
  assert.equal(DEFAULT_WAKE_HANDLE_IDLE_DISPOSE_MS, 15 * 60 * 1000);
  assert.equal(DEFAULT_WAKE_EPOCH_IDLE_ROTATE_MS, 4 * 60 * 60 * 1000);
  assert.equal(DEFAULT_WAKE_EPOCH_TOKEN_BUDGET, 120_000);

  assert.equal(isTailAgentWakeSessionId('tailagent-rm_abc12345-e1'), true);
  assert.equal(isTailAgentWakeSessionId('tailagent-rm_abc12345-e42'), true);
  assert.equal(isTailAgentWakeSessionId('tailagent-rm_abc12345'), true);
  assert.equal(isTailAgentWakeSessionId('tailagent-rm_abc12345-e0'), false);
  assert.equal(isTailAgentWakeSessionId('tailagent-rm_abc12345-e01'), false);
  assert.equal(isTailAgentWakeSessionId('tailagent-hand-abcd1234'), false);
  assert.equal(isTailAgentWakeSessionId('session-12345678'), false);

  assert.equal(
    classifySessionResumeError(makeNamedError('SessionPersistenceNotFoundError', 'session "x" not found')),
    'not_found',
  );
  assert.equal(classifySessionResumeError(new Error('SESSION_NOT_FOUND')), 'not_found');
  assert.equal(
    classifySessionResumeError(
      makeNamedError('SessionAlreadyOwnedError', 'session "x" is already owned by an active write handle'),
    ),
    'already_owned',
  );
  assert.equal(
    classifySessionResumeError(makeNamedError('SessionAlreadyExistsError', 'session "x" already exists')),
    'other',
  );
  assert.equal(classifySessionResumeError(new Error('corrupt WAL')), 'other');
});

test('v0.8.2 origin: side isolation on Mouth wake and DshHandAdapter, plus lock-conflict self-healing and error rethrow', async () => {
  const dir = tempDir('ta-v082-iso-');
  const node = makeNode(dir, 'alpha');

  try {
    await node.start();
    const room = node.createRoom({ name: 'Iso Room', peerIds: [] });
    const agentMember = room.members.find((m) => m.kind === 'agent');
    await node.sendHumanMessage(room.roomId, 'earlier context message about cache bug');
    const trigger1 = await node.sendHumanMessage(room.roomId, '@alpha diagnose lock');

    // 1. SessionAlreadyOwnedError on e1 -> NEVER create() with e1, self-heal to e2 with origin: 'side' and backfill!
    const capturedPrompts = [];
    const fakeHeal = makeFakeContext({
      async onResume(resumeOpts) {
        if (resumeOpts.resumeSessionId === formatRoomWakeSessionId(room.roomId, 1)) {
          throw makeNamedError(
            'SessionAlreadyOwnedError',
            `session "${resumeOpts.resumeSessionId}" is already owned by an active write handle`,
          );
        }
        throw makeNamedError('SessionPersistenceNotFoundError', 'not found');
      },
      async onCreate(createOpts, { agentCtx, makeDefaultHandle }) {
        await createOpts.setup?.(agentCtx, { id: createOpts.sessionId });
        return makeDefaultHandle(createOpts.sessionId, 'healed on e2', {
          onFollowup(msg, { session, emit }) {
            capturedPrompts.push(msg.content.map((b) => b.text ?? '').join('\n'));
            const nextTurn = session.__lastTurn + 1;
            session.__lastTurn = nextTurn;
            setTimeout(() => {
              emit('session/event', session, { type: 'turn/start', data: { turn: nextTurn } });
              emit('session/event', session, {
                type: 'assistant/message',
                data: { turn: nextTurn, step: 1, message: { content: [{ type: 'text', text: 'healed on e2' }] } },
              });
              emit('session/event', session, { type: 'turn/end', data: { turn: nextTurn, reason: { kind: 'completed' } } });
            }, 5);
          },
        });
      },
    });

    const bridgeHeal = new DshAgentWakeBridge(fakeHeal.ctx, node);
    await bridgeHeal.handleWake({
      room,
      targetAgent: agentMember,
      triggerMessage: trigger1,
      deltaMessages: [trigger1],
      hop: 0,
      maxHops: room.maxHops,
      chainId: trigger1.chainId,
      signal: new AbortController().signal,
    });

    assert.equal(fakeHeal.createCalls.length, 1);
    assert.equal(fakeHeal.createCalls[0].sessionId, formatRoomWakeSessionId(room.roomId, 2));
    assert.equal(fakeHeal.createCalls[0].meta.origin, 'side');
    assert.ok(fakeHeal.warnings.some((w) => /already owned/i.test(w.msg)));
    assert.match(capturedPrompts[0], /Local session epoch e2/);
    assert.match(capturedPrompts[0], /earlier context message about cache bug/);
    const epochAfterHeal = node.getRoomWakeEpoch(room.roomId);
    assert.equal(epochAfterHeal.epoch, 2);
    assert.equal(epochAfterHeal.rotationReason, 'lock_conflict_heal');
    assert.ok(epochAfterHeal.lastWakeAt !== null);
    assert.ok(epochAfterHeal.surfaceTokens > 0);
    assert.ok(node.getRoomMessages(room.roomId).some((m) => m.senderKind === 'agent' && m.content === 'healed on e2'));
    await bridgeHeal.dispose();

    // 2. Unknown error from resume() MUST rethrow verbatim without calling create().
    const room2 = node.createRoom({ name: 'Err Room', peerIds: [] });
    const agent2 = room2.members.find((m) => m.kind === 'agent');
    const trigger2 = await node.sendHumanMessage(room2.roomId, '@alpha test corrupt');
    const fakeErr = makeFakeContext({
      async onResume() {
        throw new Error('corrupt WAL checksum mismatch');
      },
    });
    const bridgeErr = new DshAgentWakeBridge(fakeErr.ctx, node);
    await bridgeErr.handleWake({
      room: room2,
      targetAgent: agent2,
      triggerMessage: trigger2,
      deltaMessages: [trigger2],
      hop: 0,
      maxHops: room2.maxHops,
      chainId: trigger2.chainId,
      signal: new AbortController().signal,
    });
    assert.equal(fakeErr.createCalls.length, 0, 'Must never call create() on unknown resume error');
    assert.ok(
      node.getRoomMessages(room2.roomId).some((m) => m.senderKind === 'system' && m.content.includes('corrupt WAL checksum mismatch')),
      'Unknown error must surface verbatim',
    );
    await bridgeErr.dispose();

    // 3. DshHandAdapter: origin: 'side', awaits handle.dispose() in finally for multi-turn reuse, and handles lock conflict cleanly.
    const heldLocks = new Set();
    const handFake = makeFakeContext({
      async onResume(resumeOpts, { agentCtx, makeDefaultHandle }) {
        if (heldLocks.has(resumeOpts.resumeSessionId)) {
          throw makeNamedError(
            'SessionAlreadyOwnedError',
            `session "${resumeOpts.resumeSessionId}" is already owned by an active write handle`,
          );
        }
        heldLocks.add(resumeOpts.resumeSessionId);
        await resumeOpts.setup?.(agentCtx, { id: resumeOpts.resumeSessionId });
        return makeDefaultHandle(resumeOpts.resumeSessionId, 'hand turn ok', {
          onDispose: async (sid) => {
            heldLocks.delete(sid);
          },
        });
      },
      async onCreate(createOpts, { agentCtx, makeDefaultHandle }) {
        if (heldLocks.has(createOpts.sessionId)) {
          throw makeNamedError(
            'SessionAlreadyExistsError',
            `session "${createOpts.sessionId}" already exists`,
          );
        }
        heldLocks.add(createOpts.sessionId);
        await createOpts.setup?.(agentCtx, { id: createOpts.sessionId });
        return makeDefaultHandle(createOpts.sessionId, 'hand turn ok', {
          onDispose: async (sid) => {
            heldLocks.delete(sid);
          },
        });
      },
    });
    const handExecutor = createCordisDshHandExecutor(handFake.ctx);
    const turn1 = await handExecutor.runTurn({
      handSessionId: 'hs_1',
      workspacePath: dir,
      model: 'mock-model',
      prompt: 'turn 1',
      readOnly: false,
      signal: new AbortController().signal,
      onEvent() {},
    });
    assert.equal(turn1.status, 'completed');
    assert.equal(handFake.createCalls[0].meta.origin, 'side');
    assert.equal(heldLocks.size, 0, 'Turn 1 MUST await handle.dispose() in finally so lock is released');

    const turn2 = await handExecutor.runTurn({
      handSessionId: 'hs_1',
      externalConvId: turn1.externalConvId,
      workspacePath: dir,
      model: 'mock-model',
      prompt: 'turn 2',
      readOnly: false,
      signal: new AbortController().signal,
      onEvent() {},
    });
    assert.equal(turn2.status, 'completed');
    assert.equal(turn2.externalConvId, turn1.externalConvId, 'Turn 2 must cleanly resume the same hand session');
    assert.equal(heldLocks.size, 0);

    // Simulate external lock on turn1.externalConvId -> must NOT create() same ID; allocates fresh origin: 'side'.
    heldLocks.add(turn1.externalConvId);
    const turn3 = await handExecutor.runTurn({
      handSessionId: 'hs_1',
      externalConvId: turn1.externalConvId,
      workspacePath: dir,
      model: 'mock-model',
      prompt: 'turn 3 with external lock',
      readOnly: false,
      signal: new AbortController().signal,
      onEvent() {},
    });
    assert.equal(turn3.status, 'completed');
    assert.notEqual(turn3.externalConvId, turn1.externalConvId);
    assert.equal(handFake.createCalls.at(-1).meta.origin, 'side');
    await handExecutor.dispose();
  } finally {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.8.2 idle dispose, closeRoom/dismatchPeer disposal, cwd alignment, auto-rotation, and manual reset', async () => {
  const dir = tempDir('ta-v082-life-');
  const wsDir1 = tempDir('ta-v082-ws1-');
  const wsDir2 = tempDir('ta-v082-ws2-');
  execFileSync('git', ['init', '-b', 'main', wsDir1], { stdio: 'ignore' });
  execFileSync('git', ['init', '-b', 'main', wsDir2], { stdio: 'ignore' });
  const node = makeNode(dir, 'alpha');
  const peerDir = tempDir('ta-v082-peer-');
  const peer = makeNode(peerDir, 'beta');
  let clock = 1_000_000;
  let tokenMeterValue = 0;

  try {
    await Promise.all([node.start(), peer.start()]);
    const code = node.createPairingCode();
    await peer.matchLan({ endpoint: `127.0.0.1:${node.peerPort}`, code: code.code });
    await waitFor(() => node.listMatchedPeers().some((p) => p.peerId === peer.peerId && p.connected));

    // Room with 1 bound existing directory -> cwd must align to realpath(wsDir1).
    const room = node.createRoom({ name: 'WS Room', peerIds: [peer.peerId] });
    await node.bindWorkspaceToRoom({ roomId: room.roomId, path: wsDir1 });
    const agentMember = room.members.find((m) => m.kind === 'agent');

    const prompts = [];
    const fake = makeFakeContext({
      services: {
        tokenMeter: {
          measure: () => ({ surfaceTokens: tokenMeterValue, totalTokens: tokenMeterValue }),
        },
      },
      async onCreate(createOpts, { agentCtx, makeDefaultHandle }) {
        await createOpts.setup?.(agentCtx, { id: createOpts.sessionId });
        return makeDefaultHandle(createOpts.sessionId, 'ack', {
          onFollowup(msg, { session, emit }) {
            prompts.push(msg.content.map((b) => b.text ?? '').join('\n'));
            const nextTurn = session.__lastTurn + 1;
            session.__lastTurn = nextTurn;
            setTimeout(() => {
              emit('session/event', session, { type: 'turn/start', data: { turn: nextTurn } });
              emit('session/event', session, {
                type: 'assistant/message',
                data: { turn: nextTurn, step: 1, message: { content: [{ type: 'text', text: 'ack' }] } },
              });
              emit('session/event', session, { type: 'turn/end', data: { turn: nextTurn, reason: { kind: 'completed' } } });
            }, 5);
          },
        });
      },
    });

    const bridge = new DshAgentWakeBridge(fake.ctx, node, {
      wakeHandleIdleDisposeMs: 60,
      wakeEpochIdleRotateMs: 5_000,
      wakeEpochTokenBudget: 1_000,
      now: () => clock,
    });

    // Turn 1: aligns cwd, updates surfaceTokens from tokenMeter.
    tokenMeterValue = 1_500; // exceeds 1000 budget for next turn
    const t1 = await node.sendHumanMessage(room.roomId, '@alpha first turn');
    await bridge.handleWake({
      room,
      targetAgent: agentMember,
      triggerMessage: t1,
      deltaMessages: [t1],
      hop: 0,
      maxHops: room.maxHops,
      chainId: t1.chainId,
      signal: new AbortController().signal,
    });
    assert.equal(fake.createCalls[0].meta.cwd, realpathSync(wsDir1));
    assert.equal(node.getRoomWakeEpoch(room.roomId).surfaceTokens, 1_500);

    // Wait for idle handle disposal (60ms).
    await waitFor(
      () => fake.disposeCalls.includes(formatRoomWakeSessionId(room.roomId, 1)),
      'idle handle disposed after wakeHandleIdleDisposeMs',
      1500,
    );

    // Turn 2: token budget exceeded -> auto-rotates to e2 with carryover context!
    tokenMeterValue = 200;
    clock += 100;
    const t2 = await node.sendHumanMessage(room.roomId, '@alpha after budget');
    await bridge.handleWake({
      room,
      targetAgent: agentMember,
      triggerMessage: t2,
      deltaMessages: [t2],
      hop: 0,
      maxHops: room.maxHops,
      chainId: t2.chainId,
      signal: new AbortController().signal,
    });
    assert.equal(node.getRoomWakeEpoch(room.roomId).epoch, 2);
    assert.equal(node.getRoomWakeEpoch(room.roomId).rotationReason, 'token_budget');
    assert.match(prompts[1], /Local session epoch e2/);
    assert.match(prompts[1], /auto-rotated on token budget/);

    // Bind a second workspace -> next session cwd falls back to TailAgent Home Workspace (never $HOME / process.cwd()).
    await node.bindWorkspaceToRoom({ roomId: room.roomId, path: wsDir2 });

    // Turn 3: idle gap > 5_000ms -> auto-rotates to e3 and uses Home Workspace!
    clock += 10_000;
    const t3 = await node.sendHumanMessage(room.roomId, '@alpha after idle');
    await bridge.handleWake({
      room,
      targetAgent: agentMember,
      triggerMessage: t3,
      deltaMessages: [t3],
      hop: 0,
      maxHops: room.maxHops,
      chainId: t3.chainId,
      signal: new AbortController().signal,
    });
    assert.equal(node.getRoomWakeEpoch(room.roomId).epoch, 3);
    assert.equal(node.getRoomWakeEpoch(room.roomId).rotationReason, 'idle_rotate');
    assert.equal(fake.createCalls.at(-1).meta.cwd, node.getHomeWorkspacePath());

    // Manual reset emits room.context_updated, disposes handle, preserves all room messages!
    const msgCountBefore = node.getRoomMessages(room.roomId).length;
    const contextEvents = [];
    const unsub = node.subscribe((evt) => {
      if (evt.type === 'room.context_updated' && evt.roomId === room.roomId) contextEvents.push(evt);
    });
    const resetEpoch = await bridge.resetRoomContext(room.roomId);
    unsub();
    assert.equal(resetEpoch.epoch, 4);
    assert.equal(resetEpoch.rotationReason, 'manual_reset');
    assert.equal(resetEpoch.surfaceTokens, 0);
    assert.ok(contextEvents.some((e) => e.context.epoch === 4));
    assert.equal(node.getRoomMessages(room.roomId).length, msgCountBefore);
    assert.ok(fake.disposeCalls.includes(formatRoomWakeSessionId(room.roomId, 3)));

    // dismatchPeer immediately disposes cached handle for affected room.
    const t4 = await node.sendHumanMessage(room.roomId, '@alpha before dismatch');
    await bridge.handleWake({
      room,
      targetAgent: agentMember,
      triggerMessage: t4,
      deltaMessages: [t4],
      hop: 0,
      maxHops: room.maxHops,
      chainId: t4.chainId,
      signal: new AbortController().signal,
    });
    node.dismatchPeer(peer.peerId, 'test-dismatch');
    await waitFor(
      () => fake.disposeCalls.includes(formatRoomWakeSessionId(room.roomId, 4)),
      'handle disposed on dismatchPeer',
      1500,
    );

    // closeRoom immediately disposes cached handle.
    const t5 = await node.sendHumanMessage(room.roomId, '@alpha before close');
    await bridge.handleWake({
      room,
      targetAgent: agentMember,
      triggerMessage: t5,
      deltaMessages: [t5],
      hop: 0,
      maxHops: room.maxHops,
      chainId: t5.chainId,
      signal: new AbortController().signal,
    });
    const disposeBeforeClose = fake.disposeCalls.length;
    node.closeRoom(room.roomId, 'test-close');
    await waitFor(
      () => fake.disposeCalls.length > disposeBeforeClose,
      'handle disposed on closeRoom',
      1500,
    );
    await bridge.dispose();
  } finally {
    await Promise.allSettled([node.stop(), peer.stop()]);
    rmSync(dir, { recursive: true, force: true });
    rmSync(wsDir1, { recursive: true, force: true });
    rmSync(wsDir2, { recursive: true, force: true });
    rmSync(peerDir, { recursive: true, force: true });
  }
});

test('v0.8.2 one-way forkRoomToLocal (Path A native fork & Path B snapshot fallback) omits origin: side and leaves zero write lock', async () => {
  const dir = tempDir('ta-v082-fork-');
  const node = makeNode(dir, 'alpha');

  try {
    await node.start();
    const roomA = node.createRoom({ name: 'Fork Disk Room', peerIds: [] });
    await node.sendHumanMessage(roomA.roomId, 'hello disk fork');

    // Path A: native read-only observeSession + fork() + flush() + close() + soft workspaceRegistry attach.
    let forkCall = null;
    let childClosed = false;
    let observedDisposed = false;
    let attachedSessionId = null;
    const fakeA = makeFakeContext({
      services: {
        sessionQuery: {
          async observeSession(sid) {
            assert.equal(sid, formatRoomWakeSessionId(roomA.roomId, 1));
            return {
              events: [
                { seq: 0, type: 'turn/start' },
                { seq: 1, type: 'turn/end' },
              ],
              data: {
                async fork(childId, opts) {
                  forkCall = { childId, opts };
                  return {
                    async flush() {},
                    async close() {
                      childClosed = true;
                    },
                  };
                },
              },
              [Symbol.dispose]() {
                observedDisposed = true;
              },
            };
          },
        },
        workspaceRegistry: {
          async resolveByPath() {
            return {
              async attachSession(id) {
                attachedSessionId = id;
              },
            };
          },
        },
      },
    });
    const bridgeA = new DshAgentWakeBridge(fakeA.ctx, node);
    const resA = await bridgeA.forkRoomToLocal(roomA.roomId);
    assert.ok(resA.sessionId.startsWith('session-'));
    assert.equal(resA.forkedFromEpoch, 1);
    assert.equal(resA.messageCount, 1);
    assert.ok(forkCall);
    assert.equal(forkCall.opts.meta.origin, undefined, 'Forked local session MUST omit origin: side');
    assert.equal(forkCall.opts.meta.agentPreset, 'standard');
    assert.equal(forkCall.opts.at, 1);
    assert.equal(childClosed, true, 'Forked child handle MUST be closed immediately');
    assert.equal(observedDisposed, true, 'Read observation lease MUST be disposed');
    assert.equal(attachedSessionId, resA.sessionId);
    await bridgeA.dispose();

    // Path B: brand-new room with no epoch session on disk -> create normal session (no origin: side, no tools.restrict), append snapshot, flush, dispose!
    const roomB = node.createRoom({ name: 'Fork Fresh Room', peerIds: [] });
    await node.sendHumanMessage(roomB.roomId, 'seed message for fresh fork');
    let createdHandle = null;
    const fakeB = makeFakeContext({
      async onCreate(createOpts, { agentCtx, makeDefaultHandle }) {
        await createOpts.setup?.(agentCtx, { id: createOpts.sessionId });
        createdHandle = makeDefaultHandle(createOpts.sessionId);
        return createdHandle;
      },
    });
    const bridgeB = new DshAgentWakeBridge(fakeB.ctx, node);
    const resB = await bridgeB.forkRoomToLocal(roomB.roomId);
    assert.ok(resB.sessionId.startsWith('session-'));
    assert.equal(fakeB.createCalls.length, 1);
    assert.equal(fakeB.createCalls[0].meta.origin, undefined, 'Fallback local fork MUST omit origin: side');
    assert.equal(fakeB.restrictedHistory.length, 0, 'Local fork MUST NOT restrict tools');
    assert.equal(createdHandle.appendedEvents.length, 1);
    assert.equal(createdHandle.appendedEvents[0].type, 'user/message');
    assert.equal(createdHandle.flushCount, 1);
    assert.ok(fakeB.disposeCalls.includes(resB.sessionId), 'Fallback local fork MUST dispose write handle immediately');
    await bridgeB.dispose();
  } finally {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
