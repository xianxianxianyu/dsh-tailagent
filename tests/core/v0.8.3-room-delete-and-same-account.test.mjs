import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { TailAgentNode } from '../../packages/core/lib/index.js';
import { DshAgentWakeBridge } from '../../packages/dsh-plugin/lib/index.js';

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function waitFor(predicate, label = 'condition', timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms waiting for: ${label}`);
}

function makeFakeTailscale({ selfNodeId, selfHost, selfLogin, whoIsResult }) {
  return {
    async getStatus() {
      return {
        available: true,
        backendState: 'Running',
        self: {
          nodeId: selfNodeId,
          hostName: selfHost,
          dnsName: `${selfHost}.tail.ts.net`,
          userId: 1001,
          userLogin: selfLogin,
          tailscaleIps: ['100.89.20.70'],
        },
        peers: [],
      };
    },
    async whoIs() {
      return whoIsResult;
    },
  };
}

function makeFakeWakeContext() {
  const listeners = new Map();
  const disposeCalls = [];
  const createCalls = [];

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

  const makeHandle = (sessionId) => {
    const session = {
      id: sessionId,
      __lastTurn: 0,
      append() {
        return { seq: 0 };
      },
      async flush() {},
    };
    return {
      agent: {
        id: sessionId,
        session,
        status: 'idle',
        whenIdle: async () => {},
        cancel() {},
        followup() {
          const nextTurn = session.__lastTurn + 1;
          session.__lastTurn = nextTurn;
          setTimeout(() => {
            emit('session/event', session, { type: 'turn/start', data: { turn: nextTurn } });
            emit('session/event', session, {
              type: 'assistant/message',
              data: {
                turn: nextTurn,
                step: 1,
                message: { content: [{ type: 'text', text: 'ack' }] },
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

  const agentCtx = {
    on: addListener,
    get(name) {
      if (name === 'tools') {
        return {
          restrict() {
            return () => {};
          },
        };
      }
      return undefined;
    },
  };

  const ctx = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    on: addListener,
    get(name) {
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

  return { ctx, createCalls, disposeCalls };
}

function queryCount(dbPath, sql, ...params) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare(sql).get(...params);
    return Number(row?.cnt ?? 0);
  } finally {
    db.close();
  }
}

test('v0.8.3: same-account non-creator peer deletes room -> both peers delete, record tombstones, and purge child tables & room_grants', async () => {
  const dirA = tempDir('ta-v083-sa-a-');
  const dirB = tempDir('ta-v083-sa-b-');

  const nodeA = new TailAgentNode({
    dataDir: dirA,
    displayName: 'moyu',
    agentHandle: 'moyu',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: true,
    tailscaleClient: makeFakeTailscale({
      selfNodeId: 'nMoyu',
      selfHost: 'moyu',
      selfLogin: 'owner@example.com',
      whoIsResult: {
        nodeId: 'nMacMini',
        dnsName: 'mac-mini.tail.ts.net',
        hostName: 'mac-mini',
        userId: 1001,
        userLogin: 'owner@example.com',
        addresses: ['100.89.20.71'],
        sameAccount: true,
        sharedPeer: false,
      },
    }),
  });

  const nodeB = new TailAgentNode({
    dataDir: dirB,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: true,
    tailscaleClient: makeFakeTailscale({
      selfNodeId: 'nMacMini',
      selfHost: 'mac-mini',
      selfLogin: 'owner@example.com',
      whoIsResult: {
        nodeId: 'nMoyu',
        dnsName: 'moyu.tail.ts.net',
        hostName: 'moyu',
        userId: 1001,
        userLogin: 'owner@example.com',
        addresses: ['100.89.20.70'],
        sameAccount: true,
        sharedPeer: false,
      },
    }),
  });

  try {
    await nodeA.start();
    await nodeB.start();

    const matchRes = await nodeB.matchTailnet({ endpoint: `127.0.0.1:${nodeA.peerPort}` });
    assert.equal(matchRes.status, 'matched');

    await waitFor(
      () => nodeA.getState().peers.some((p) => p.peerId === nodeB.peerId && p.connected),
      'A connected to B',
    );
    await waitFor(
      () => nodeB.getState().peers.some((p) => p.peerId === nodeA.peerId && p.connected),
      'B connected to A',
    );

    const room = nodeA.createRoom({ name: 'shared-ops', peerIds: [nodeB.peerId] });
    assert.equal(room.canManage, true);
    await nodeA.sendHumanMessage(room.roomId, 'hello from moyu');
    nodeA.createRoomInvite({ roomId: room.roomId, ttlSeconds: 300 });

    // Seed a room_grants row on A to verify explicit DELETE FROM room_grants (no FK cascade).
    const dbAPath = join(dirA, 'tailagent.sqlite');
    const dbBPath = join(dirB, 'tailagent.sqlite');
    {
      const dbA = new DatabaseSync(dbAPath);
      try {
        dbA.prepare(`
          INSERT INTO room_grants (
            room_id, peer_id, role, public_key, display_name, agent_handle,
            endpoints_json, invite_id, host_alias, joined_at, joined_seq, history_backfill
          ) VALUES (?, ?, 'guest', 'pk', 'Guest', 'guest', '[]', 'inv_test12345678', 'Host', ?, 1, 0)
        `).run(room.roomId, 'ta_GuestPeer1234567890', Date.now());
      } finally {
        dbA.close();
      }
    }

    await waitFor(
      () => nodeB.getState().rooms.some((r) => r.roomId === room.roomId),
      'room synced to B',
    );

    const roomOnB = nodeB.getState().rooms.find((r) => r.roomId === room.roomId);
    assert.ok(roomOnB);
    assert.equal(roomOnB.ownerPeerId, nodeA.peerId);
    assert.equal(roomOnB.canManage, true, 'same-account peer B must have canManage=true');

    // Non-creator same-account peer B deletes the room created by A!
    const deletedEventsOnA = [];
    nodeA.subscribe((ev) => {
      if (ev.type === 'room.deleted') deletedEventsOnA.push(ev);
    });

    const delRes = nodeB.deleteRoom(room.roomId, 'owner-deleted');
    assert.equal(delRes.ok, true);
    assert.equal(delRes.tombstone.roomId, room.roomId);
    assert.equal(delRes.tombstone.deletedByPeerId, nodeB.peerId);

    // Wait for A to receive room.deleted and converge.
    await waitFor(
      () => !nodeA.getState().rooms.some((r) => r.roomId === room.roomId),
      'room deleted on A via room.deleted',
    );
    assert.equal(deletedEventsOnA.length, 1);
    assert.equal(deletedEventsOnA[0].roomId, room.roomId);
    assert.equal(deletedEventsOnA[0].deletedByPeerId, nodeB.peerId);

    // Verify tombstones and zero leaked child/grant rows on BOTH A and B.
    assert.equal(nodeA.isRoomTombstoned(room.roomId), true);
    assert.equal(nodeB.isRoomTombstoned(room.roomId), true);
    assert.equal(nodeA.getRoomTombstone(room.roomId)?.deletedByPeerId, nodeB.peerId);
    assert.equal(nodeB.getRoomTombstone(room.roomId)?.deletedByPeerId, nodeB.peerId);

    for (const dbPath of [dbAPath, dbBPath]) {
      assert.equal(queryCount(dbPath, 'SELECT COUNT(*) AS cnt FROM rooms WHERE room_id = ?', room.roomId), 0);
      assert.equal(queryCount(dbPath, 'SELECT COUNT(*) AS cnt FROM room_members WHERE room_id = ?', room.roomId), 0);
      assert.equal(queryCount(dbPath, 'SELECT COUNT(*) AS cnt FROM messages WHERE room_id = ?', room.roomId), 0);
      assert.equal(queryCount(dbPath, 'SELECT COUNT(*) AS cnt FROM room_invites WHERE room_id = ?', room.roomId), 0);
      assert.equal(queryCount(dbPath, 'SELECT COUNT(*) AS cnt FROM room_grants WHERE room_id = ?', room.roomId), 0);
      assert.equal(queryCount(dbPath, 'SELECT COUNT(*) AS cnt FROM room_tombstones WHERE room_id = ?', room.roomId), 1);
    }
  } finally {
    await nodeA.stop();
    await nodeB.stop();
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test('v0.8.3: anti-resurrection rejects stale room.sync and bounces room.deleted back to converge offline owner', async () => {
  const dirA = tempDir('ta-v083-ar-a-');
  const dirB = tempDir('ta-v083-ar-b-');

  const makeNodeA = (port = 0) => new TailAgentNode({
    dataDir: dirA,
    displayName: 'moyu',
    agentHandle: 'moyu',
    peerHost: '127.0.0.1',
    peerPort: port,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: true,
    tailscaleClient: makeFakeTailscale({
      selfNodeId: 'nMoyu',
      selfHost: 'moyu',
      selfLogin: 'owner@example.com',
      whoIsResult: {
        nodeId: 'nMacMini',
        dnsName: 'mac-mini.tail.ts.net',
        hostName: 'mac-mini',
        userId: 1001,
        userLogin: 'owner@example.com',
        addresses: ['100.89.20.71'],
        sameAccount: true,
        sharedPeer: false,
      },
    }),
  });

  const nodeB = new TailAgentNode({
    dataDir: dirB,
    displayName: 'mac-mini',
    agentHandle: 'mac-mini',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: true,
    tailscaleClient: makeFakeTailscale({
      selfNodeId: 'nMacMini',
      selfHost: 'mac-mini',
      selfLogin: 'owner@example.com',
      whoIsResult: {
        nodeId: 'nMoyu',
        dnsName: 'moyu.tail.ts.net',
        hostName: 'moyu',
        userId: 1001,
        userLogin: 'owner@example.com',
        addresses: ['100.89.20.70'],
        sameAccount: true,
        sharedPeer: false,
      },
    }),
  });

  let nodeA = makeNodeA(0);
  try {
    await nodeA.start();
    await nodeB.start();
    const portA = nodeA.peerPort;

    const matchRes = await nodeB.matchTailnet({ endpoint: `127.0.0.1:${portA}` });
    assert.equal(matchRes.status, 'matched');
    await waitFor(
      () => nodeA.getState().peers.some((p) => p.peerId === nodeB.peerId && p.connected),
      'A connected to B',
    );

    const room = nodeA.createRoom({ name: 'ephemeral', peerIds: [nodeB.peerId] });
    await nodeA.sendHumanMessage(room.roomId, 'before offline delete');
    await waitFor(
      () => nodeB.getState().rooms.some((r) => r.roomId === room.roomId),
      'room synced to B',
    );

    // Take owner A offline.
    await nodeA.stop();

    // While A is offline, same-account peer B deletes the room.
    nodeB.deleteRoom(room.roomId, 'owner-deleted');
    assert.equal(nodeB.getState().rooms.some((r) => r.roomId === room.roomId), false);
    assert.equal(nodeB.isRoomTombstoned(room.roomId), true);

    // Bring A back online: A still has the room in its SQLite DB and will send stale room.sync to B!
    nodeA = makeNodeA(portA);
    await nodeA.start();
    assert.equal(
      nodeA.getState().rooms.some((r) => r.roomId === room.roomId),
      true,
      'A starts up with stale room before reconnect convergence',
    );

    // Wait for A to reconnect to B, attempt stale room.sync, receive bounced room.deleted, and purge!
    await waitFor(
      () => !nodeA.getState().rooms.some((r) => r.roomId === room.roomId),
      'A converged and purged deleted room on reconnect',
      8000,
    );

    // Room must NEVER resurrect on B, and A must now also hold the tombstone.
    assert.equal(nodeB.getState().rooms.some((r) => r.roomId === room.roomId), false);
    assert.equal(nodeA.isRoomTombstoned(room.roomId), true);
    assert.equal(nodeA.getRoomTombstone(room.roomId)?.deletedByPeerId, nodeB.peerId);
  } finally {
    await nodeA.stop();
    await nodeB.stop();
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test('v0.8.3: non-same-account peer cannot delete another user room (403 & forged frame ignored), and can leaveRoom locally', async () => {
  const dirHost = tempDir('ta-v083-ext-host-');
  const dirExt = tempDir('ta-v083-ext-peer-');

  const nodeHost = new TailAgentNode({
    dataDir: dirHost,
    displayName: 'Alice Host',
    agentHandle: 'alice',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  const nodeExt = new TailAgentNode({
    dataDir: dirExt,
    displayName: 'Bob External',
    agentHandle: 'bob',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  try {
    await nodeHost.start();
    await nodeExt.start();

    // Pair over LAN code -> sameAccount === false!
    const codeRec = nodeHost.createPairingCode(60_000);
    await nodeExt.matchLan({ endpoint: `127.0.0.1:${nodeHost.peerPort}`, code: codeRec.code });
    await waitFor(
      () => nodeHost.getState().peers.some((p) => p.peerId === nodeExt.peerId && p.connected),
      'host connected to external peer',
    );
    await waitFor(
      () => nodeExt.getState().peers.some((p) => p.peerId === nodeHost.peerId && p.connected),
      'external peer connected to host',
    );

    const room = nodeHost.createRoom({ name: 'alice-room', peerIds: [nodeExt.peerId] });
    await nodeHost.sendHumanMessage(room.roomId, 'welcome bob');
    await waitFor(
      () => nodeExt.getState().rooms.some((r) => r.roomId === room.roomId),
      'room synced to external peer',
    );

    const extRoom = nodeExt.getState().rooms.find((r) => r.roomId === room.roomId);
    assert.ok(extRoom);
    assert.equal(extRoom.canManage, false, 'external non-same-account peer must have canManage=false');

    // External peer trying to delete Alice's room must fail with 403 NOT_ROOM_OWNER.
    assert.throws(
      () => nodeExt.deleteRoom(room.roomId),
      (err) => err?.code === 'NOT_ROOM_OWNER' && err?.statusCode === 403,
    );

    // Even if a forged room.deleted frame were injected from Bob to Alice, Alice MUST ignore it!
    nodeHost.rooms.handleIncomingFrame(
      { kind: 'trusted', peerId: nodeExt.peerId },
      {
        type: 'room.deleted',
        roomId: room.roomId,
        deletedByPeerId: nodeExt.peerId,
        deletedAt: Date.now(),
        reason: 'forged-delete',
      },
    );
    assert.equal(
      nodeHost.getState().rooms.some((r) => r.roomId === room.roomId),
      true,
      'forged room.deleted from non-same-account peer must be ignored',
    );
    assert.equal(nodeHost.isRoomTombstoned(room.roomId), false);

    // External peer calls leaveRoom locally -> removes room on Bob + tombstones locally, does NOT affect Alice!
    const leaveRes = nodeExt.leaveRoom(room.roomId);
    assert.equal(leaveRes.ok, true);
    assert.equal(nodeExt.getState().rooms.some((r) => r.roomId === room.roomId), false);
    assert.equal(nodeExt.isRoomTombstoned(room.roomId), true);
    assert.equal(
      nodeHost.getState().rooms.some((r) => r.roomId === room.roomId),
      true,
      'leaveRoom must not delete the room on host',
    );

    // Even if Alice sends a subsequent room.sync to Bob, Bob's local tombstone prevents resurrection
    // AND does NOT bounce room.deleted to delete Alice's room!
    nodeHost.rooms.syncRoomsToPeer(nodeExt.peerId);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(nodeExt.getState().rooms.some((r) => r.roomId === room.roomId), false);
    assert.equal(nodeHost.getState().rooms.some((r) => r.roomId === room.roomId), true);
  } finally {
    await nodeHost.stop();
    await nodeExt.stop();
    rmSync(dirHost, { recursive: true, force: true });
    rmSync(dirExt, { recursive: true, force: true });
  }
});

test('v0.8.3: deleting an already-closed room succeeds and disposes active DshAgentWakeBridge handles', async () => {
  const dir = tempDir('ta-v083-closed-wake-');
  const node = new TailAgentNode({
    dataDir: dir,
    displayName: 'solo',
    agentHandle: 'solo',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  const { ctx, createCalls, disposeCalls } = makeFakeWakeContext();
  const bridge = new DshAgentWakeBridge(ctx, node, {
    wakeHandleIdleDisposeMs: 60_000,
  });

  try {
    await node.start();
    node.setAgentWakeHandler((req) => bridge.handleWake(req));

    // Case 1: active room with warm wake handle -> deleteRoom disposes handle immediately.
    const activeRoom = node.createRoom({ name: 'warm-active', peerIds: [] });
    await node.sendHumanMessage(activeRoom.roomId, '@solo ping');
    await waitFor(() => createCalls.length === 1, 'wake handle created for activeRoom');
    const activeSessionId = createCalls[0].sessionId;

    node.deleteRoom(activeRoom.roomId, 'owner-deleted');
    await waitFor(
      () => disposeCalls.includes(activeSessionId),
      'wake handle disposed immediately on deleteRoom',
    );
    assert.equal(node.getState().rooms.some((r) => r.roomId === activeRoom.roomId), false);
    assert.equal(node.isRoomTombstoned(activeRoom.roomId), true);

    // Case 2: already-closed room (closedAt !== null, like # damn) -> deleteRoom succeeds cleanly.
    const closedRoom = node.createRoom({ name: 'damn', peerIds: [] });
    await node.sendHumanMessage(closedRoom.roomId, 'old message');
    const closed = node.closeRoom(closedRoom.roomId, 'owner-closed');
    assert.notEqual(closed.closedAt, null);

    const delClosed = node.deleteRoom(closedRoom.roomId, 'owner-deleted');
    assert.equal(delClosed.ok, true);
    assert.equal(node.getState().rooms.some((r) => r.roomId === closedRoom.roomId), false);
    assert.equal(node.isRoomTombstoned(closedRoom.roomId), true);
  } finally {
    await bridge.dispose();
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
