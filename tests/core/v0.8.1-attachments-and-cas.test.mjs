import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  BlobStore,
  buildBlobRequestAuthPayload,
  contentDispositionFor,
  detectImageDimensions,
  loadOrCreateIdentity,
  sanitizeAttachmentFilename,
  TailAgentNode,
  TailAgentStorage,
} from '../../packages/core/lib/index.js';
import {
  DshAgentWakeBridge,
  formatWakePrompt,
} from '../../packages/dsh-plugin/lib/index.js';

// Minimal valid 1x1 PNG buffer.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function waitFor(predicate, label = 'condition', timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms waiting for: ${label}`);
}

function signBlobHeaders(identity, sha256, roomId, ts = Date.now(), nonce = randomBytes(16).toString('base64url')) {
  const timestampMs = String(ts);
  const payload = buildBlobRequestAuthPayload({
    sha256,
    roomId,
    timestampMs,
    nonce,
  });
  return {
    'x-tailagent-peer': identity.peerId,
    'x-tailagent-ts': timestampMs,
    'x-tailagent-nonce': nonce,
    'x-tailagent-sig': identity.sign(payload),
  };
}

function makeFakeWakeContext({ inputModalities = ['text'], withAttachmentsService = false } = {}) {
  const listeners = new Map();
  const followupCalls = [];
  const savedImages = [];

  const emit = (eventName, ...args) => {
    for (const fn of [...(listeners.get(eventName) ?? [])]) {
      fn(...args);
    }
  };

  const agent = {
    id: 'fake-agent-id',
    model: {
      current() {
        return { provider: 'mock-provider', model: 'mock-model' };
      },
      select() {},
    },
    followup(msg) {
      followupCalls.push(msg);
      const turn = followupCalls.length;
      queueMicrotask(() => {
        emit('agent/event', {
          agent,
          event: { type: 'turn/start', data: { turn } },
        });
        emit('agent/event', {
          agent,
          event: {
            type: 'assistant/message',
            data: {
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'Reviewed attachments.' }],
              },
            },
          },
        });
        emit('agent/event', {
          agent,
          event: { type: 'turn/end', data: { reason: { kind: 'stop' } } },
        });
      });
    },
    cancel() {},
  };

  const services = {
    agentDefaultModel: {
      currentSelection() {
        return { provider: 'mock-provider', model: 'mock-model' };
      },
    },
    llm: {
      listProviders() {
        return [{ id: 'mock-provider' }];
      },
      resolveModelInfo() {
        return { inputModalities };
      },
    },
    ...(withAttachmentsService
      ? {
          attachments: {
            async saveImage(input) {
              savedImages.push(input);
              return { id: `img_${savedImages.length}`, mediaType: input.mediaType, name: input.name };
            },
          },
        }
      : {}),
  };

  const ctx = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    get(name) {
      return services[name];
    },
    on(eventName, fn) {
      let set = listeners.get(eventName);
      if (!set) {
        set = new Set();
        listeners.set(eventName, set);
      }
      set.add(fn);
      return () => set.delete(fn);
    },
    agents: {
      async create(opts) {
        agent.id = String(opts.sessionId);
        return { agent, async dispose() {} };
      },
    },
  };

  return { ctx, followupCalls, savedImages };
}

test('CAS BlobStore: dedup, 413 oversized early abort, traversal rejection, filename sanitization, room-file materialization', async () => {
  const dir = tempDir('ta-v081-cas-');
  try {
    const store = new BlobStore({ dataDir: dir, maxAttachmentBytes: 1024 });

    // 1. Dimensions + safe Content-Disposition rules.
    assert.deepEqual(detectImageDimensions(TINY_PNG, 'image/png'), { width: 1, height: 1 });
    assert.match(contentDispositionFor('image/png', 'shot.png'), /^inline;/);
    assert.match(contentDispositionFor('image/svg+xml', 'evil.svg'), /^attachment;/);
    assert.match(contentDispositionFor('text/html', 'page.html'), /^attachment;/);
    assert.match(contentDispositionFor('text/plain', 'notes.txt'), /^attachment;/);

    // 2. CAS deduplication stores only one blob file.
    const first = await store.putBuffer(TINY_PNG);
    const second = await store.putBuffer(TINY_PNG);
    assert.equal(first.deduplicated, false);
    assert.equal(second.deduplicated, true);
    assert.equal(first.sha256, second.sha256);
    assert.deepEqual(store.peekImageDimensions(first.sha256, 'image/png'), { width: 1, height: 1 });
    assert.equal(readdirSync(join(dir, 'blobs')).filter((f) => !f.startsWith('.tmp-')).length, 1);
    assert.equal(sanitizeAttachmentFilename('../../etc/passwd.png').includes('..'), false);
    assert.equal(sanitizeAttachmentFilename('../../etc/passwd.png').includes('/'), false);

    // 3. Oversized stream rejects early with 413 and leaves zero .tmp-* files.
    const big = Buffer.alloc(1025, 0x61);
    await assert.rejects(
      () => store.putStream(Readable.from([big])),
      (err) => err.code === 'ATTACHMENT_TOO_LARGE' && err.statusCode === 413,
    );
    assert.deepEqual(
      readdirSync(join(dir, 'blobs')).filter((f) => f.startsWith('.tmp-')),
      [],
      'No leftover temp files after 413 abort',
    );

    // 4. Strict sha256 validation rejects traversal attempts.
    assert.throws(
      () => store.getBlobPath('../secret'),
      (err) => err.code === 'INVALID_SHA256' && err.statusCode === 400,
    );
    assert.throws(
      () => store.getBlobPath('A'.repeat(64)),
      (err) => err.code === 'INVALID_SHA256' && err.statusCode === 400,
    );

    // 5. Materialize to <dataDir>/room-files/<roomId>/<seq>-<safeName> with exact bytes and clean collision disambiguation.
    const matPath = store.materializeToRoomFile({
      roomId: 'rm_test000001',
      seq: 7,
      attachment: {
        attachmentId: 'att_00000001',
        sha256: first.sha256,
        name: '../../截图 report?.png',
        mimeType: 'image/png',
        sizeBytes: first.sizeBytes,
        originPeerId: 'ta_aaaaaaaaaaaaaaaaaaaaaaaa',
      },
    });
    assert.ok(matPath.startsWith(join(dir, 'room-files', 'rm_test000001', '7-')));
    assert.deepEqual(readFileSync(matPath), TINY_PNG);

    const other = await store.putBuffer(Buffer.from('different bytes'));
    const matOther = store.materializeToRoomFile({
      roomId: 'rm_test000001',
      seq: 7,
      attachment: {
        attachmentId: 'att_00000002',
        sha256: other.sha256,
        name: 'report.png',
        mimeType: 'text/plain',
        sizeBytes: other.sizeBytes,
        originPeerId: 'ta_aaaaaaaaaaaaaaaaaaaaaaaa',
      },
    });
    assert.deepEqual(readFileSync(matOther), Buffer.from('different bytes'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite migration from v0.8.0 DB adds attachments_json idempotently & allows attachment-only messages (no Base64)', async () => {
  const dir = tempDir('ta-v081-mig-');
  const dbPath = join(dir, 'tailagent.sqlite');
  try {
    // Seed a legacy v0.8.0 messages table without attachments_json.
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      CREATE TABLE messages (
        message_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        sender_peer_id TEXT NOT NULL,
        sender_member_id TEXT NOT NULL,
        sender_handle TEXT NOT NULL,
        sender_kind TEXT NOT NULL,
        sender_device_peer_id TEXT,
        sender_device_name TEXT,
        content TEXT NOT NULL,
        chain_id TEXT NOT NULL,
        hop INTEGER NOT NULL,
        max_hops INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        trace_json TEXT,
        UNIQUE (room_id, seq)
      );
    `);
    rawDb.close();

    // Open twice to confirm idempotency.
    const storage1 = new TailAgentStorage(dbPath);
    storage1.close();
    const storage2 = new TailAgentStorage(dbPath);
    const cols = storage2.db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
    assert.ok(cols.includes('attachments_json'), 'attachments_json column must be migrated');
    storage2.close();

    // Fresh node check: empty content + empty attachments rejects 400 EMPTY_MESSAGE; attachment-only succeeds.
    const nodeDir = tempDir('ta-v081-node-');
    const node = new TailAgentNode({
      dataDir: nodeDir,
      displayName: 'Alpha',
      agentHandle: 'alpha',
      pluginVersion: '0.8.1',
      peerHost: '127.0.0.1',
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    try {
      await node.start();
      const room = node.createRoom({ name: 'Files Room', peerIds: [] });
      await assert.rejects(
        () => node.sendHumanMessage(room.roomId, '   '),
        (err) => err.code === 'EMPTY_MESSAGE',
      );
      const att = await node.storeLocalAttachment({
        data: TINY_PNG,
        name: 'only-image.png',
        mimeType: 'image/png',
      });
      const msg = await node.sendHumanMessage(room.roomId, '', { attachments: [att] });
      assert.equal(msg.content, '');
      assert.equal(msg.attachments?.length, 1);
      assert.equal(msg.attachments[0].sha256, att.sha256);

      // Confirm zero Base64 payload exists inside SQLite messages table.
      const row = node.storage.db.prepare('SELECT attachments_json FROM messages WHERE message_id = ?').get(msg.messageId);
      assert.equal(row.attachments_json.includes('iVBORw0KGgo'), false);
    } finally {
      await node.stop();
      rmSync(nodeDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dbPath, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Signed cross-node blob pull on :7420: Ed25519 auth, nosniff/Content-Disposition, unauth/non-member/tamper rejection, and guest pre-join 403 vs post-join 200', async () => {
  const hostDir = tempDir('ta-v081-host-');
  const peerDir = tempDir('ta-v081-peer-');
  const guestDir = tempDir('ta-v081-guest-');
  const strangerDir = tempDir('ta-v081-stranger-');
  let host;
  let peer;
  let guest;
  try {
    host = new TailAgentNode({
      dataDir: hostDir,
      displayName: 'Host',
      agentHandle: 'host',
      pluginVersion: '0.8.1',
      peerHost: '127.0.0.1',
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    peer = new TailAgentNode({
      dataDir: peerDir,
      displayName: 'Peer',
      agentHandle: 'peer',
      pluginVersion: '0.8.1',
      peerHost: '127.0.0.1',
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    guest = new TailAgentNode({
      dataDir: guestDir,
      displayName: 'Guest',
      agentHandle: 'guest',
      pluginVersion: '0.8.1',
      peerHost: '127.0.0.1',
      peerPort: 0,
      enableMdns: false,
      enableTailnet: false,
    });
    const strangerId = loadOrCreateIdentity({ dataDir: strangerDir });

    await Promise.all([host.start(), peer.start(), guest.start()]);
    const peerId = loadOrCreateIdentity({ dataDir: peerDir });
    const guestId = loadOrCreateIdentity({ dataDir: guestDir });

    // Pair peer <-> host over LAN code.
    const pairCode = host.createPairingCode().code;
    await peer.matchLan({ endpoint: `127.0.0.1:${host.peerPort}`, code: pairCode });
    await waitFor(() => host.listMatchedPeers().some((p) => p.peerId === peer.peerId && p.connected), 'peer connected');

    const secretRoom = host.createRoom({ name: 'Secret Room', peerIds: [] });
    const sharedRoom = host.createRoom({ name: 'Shared Room', peerIds: [peer.peerId] });
    await waitFor(() => peer.listRooms().some((r) => r.roomId === sharedRoom.roomId), 'sharedRoom synced');

    const secretAtt = await host.storeLocalAttachment({
      data: Buffer.from('top secret'),
      name: 'secret.txt',
      mimeType: 'text/plain',
    });
    await host.sendHumanMessage(secretRoom.roomId, '', { attachments: [secretAtt] });

    const preJoinPng = await host.storeLocalAttachment({
      data: TINY_PNG,
      name: 'pre-join.png',
      mimeType: 'image/png',
    });
    await host.sendHumanMessage(sharedRoom.roomId, 'before guest', { attachments: [preJoinPng] });

    // 1. Trusted peer pulls preJoinPng via ensureAttachmentLocal (zero Base64 in WS/SQLite).
    await waitFor(() => peer.getRoomMessages(sharedRoom.roomId).some((m) => m.attachments?.length === 1), 'attachment msg synced');
    assert.equal(peer.hasLocalBlob(preJoinPng.sha256), false, 'WS sync must NOT send blob bytes');
    const localPath = await peer.ensureAttachmentLocal(sharedRoom.roomId, preJoinPng);
    assert.deepEqual(readFileSync(localPath), TINY_PNG);

    // 2. HTTP response headers & auth checks.
    const baseUrl = `http://127.0.0.1:${host.peerPort}/tailagent-peer/blob/${preJoinPng.sha256}?roomId=${encodeURIComponent(sharedRoom.roomId)}`;
    const noAuthRes = await fetch(baseUrl);
    assert.equal(noAuthRes.status, 401);

    const expiredHeaders = signBlobHeaders(peerId, preJoinPng.sha256, sharedRoom.roomId, Date.now() - 120_000);
    const expiredRes = await fetch(baseUrl, { headers: expiredHeaders });
    assert.equal(expiredRes.status, 401);

    const badSigHeaders = {
      ...signBlobHeaders(peerId, preJoinPng.sha256, sharedRoom.roomId),
      'x-tailagent-sig': Buffer.alloc(64, 1).toString('base64'),
    };
    const badSigRes = await fetch(baseUrl, { headers: badSigHeaders });
    assert.equal(badSigRes.status, 401);

    const strangerRes = await fetch(baseUrl, {
      headers: signBlobHeaders(strangerId, preJoinPng.sha256, sharedRoom.roomId),
    });
    assert.equal(strangerRes.status, 403);

    // Non-member peer cannot pull Secret Room blob.
    const secretUrl = `http://127.0.0.1:${host.peerPort}/tailagent-peer/blob/${secretAtt.sha256}?roomId=${encodeURIComponent(secretRoom.roomId)}`;
    const peerSecretRes = await fetch(secretUrl, {
      headers: signBlobHeaders(peerId, secretAtt.sha256, secretRoom.roomId),
    });
    assert.equal(peerSecretRes.status, 403);

    // Unreferenced blob sha256 inside sharedRoom returns 403.
    const wrongRefUrl = `http://127.0.0.1:${host.peerPort}/tailagent-peer/blob/${secretAtt.sha256}?roomId=${encodeURIComponent(sharedRoom.roomId)}`;
    const wrongRefRes = await fetch(wrongRefUrl, {
      headers: signBlobHeaders(peerId, secretAtt.sha256, sharedRoom.roomId),
    });
    assert.equal(wrongRefRes.status, 403);

    // Valid trusted peer GET checks headers for safe image (inline) vs svg/html (attachment).
    const okPngRes = await fetch(baseUrl, {
      headers: signBlobHeaders(peerId, preJoinPng.sha256, sharedRoom.roomId),
    });
    assert.equal(okPngRes.status, 200);
    assert.equal(okPngRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(okPngRes.headers.get('content-disposition') ?? '', /^inline;/);
    assert.deepEqual(Buffer.from(await okPngRes.arrayBuffer()), TINY_PNG);

    const svgAtt = await host.storeLocalAttachment({
      data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      name: 'vector.svg',
      mimeType: 'image/svg+xml',
    });
    await host.sendHumanMessage(sharedRoom.roomId, 'svg check', { attachments: [svgAtt] });
    const svgRes = await fetch(
      `http://127.0.0.1:${host.peerPort}/tailagent-peer/blob/${svgAtt.sha256}?roomId=${encodeURIComponent(sharedRoom.roomId)}`,
      { headers: signBlobHeaders(peerId, svgAtt.sha256, sharedRoom.roomId) },
    );
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(svgRes.headers.get('content-disposition') ?? '', /^attachment;/);

    // 3. Tampered remote blob bytes MUST be rejected without committing to peer CAS.
    const tamperAtt = await host.storeLocalAttachment({
      data: Buffer.from('authentic payload'),
      name: 'authentic.txt',
      mimeType: 'text/plain',
    });
    await host.sendHumanMessage(sharedRoom.roomId, 'tamper check', { attachments: [tamperAtt] });
    writeFileSync(host.getLocalBlobPath(tamperAtt.sha256), Buffer.from('CORRUPTED BYTES!!'));
    await assert.rejects(
      () => peer.ensureAttachmentLocal(sharedRoom.roomId, tamperAtt),
      (err) => err.code === 'BLOB_HASH_MISMATCH',
    );
    assert.equal(peer.hasLocalBlob(tamperAtt.sha256), false);

    // 4. LAN room-guest isolation (historyBackfill: 0): 403 cross-room, 403 pre-join, 200 post-join.
    const inv = host.createRoomInvite({
      roomId: sharedRoom.roomId,
      ttlSeconds: 300,
      maxGuests: 1,
      historyBackfill: 0,
      guestAgentPolicy: 'h2h_only',
      requireKnock: true,
    });
    const knock = await guest.joinLanRoom({ target: inv.shareLink, guestAlias: 'Visitor', inviteId: inv.inviteId });
    host.approveRoomKnock(knock.knockId);
    await waitFor(() => guest.listRooms().some((r) => r.roomId === sharedRoom.roomId), 'guest joined sharedRoom');

    // Cross-room -> 403.
    const guestSecretRes = await fetch(secretUrl, {
      headers: signBlobHeaders(guestId, secretAtt.sha256, secretRoom.roomId),
    });
    assert.equal(guestSecretRes.status, 403);

    // Pre-join blob (seq < minVisibleSeq) -> 403.
    const guestPreJoinRes = await fetch(baseUrl, {
      headers: signBlobHeaders(guestId, preJoinPng.sha256, sharedRoom.roomId),
    });
    assert.equal(guestPreJoinRes.status, 403);

    // Post-join blob (seq >= minVisibleSeq) -> 200 byte-exact.
    const postPayload = Buffer.from('post-join guest visible bytes');
    const postAtt = await host.storeLocalAttachment({
      data: postPayload,
      name: 'post-join.txt',
      mimeType: 'text/plain',
    });
    await host.sendHumanMessage(sharedRoom.roomId, 'for guest', { attachments: [postAtt] });
    const postUrl = `http://127.0.0.1:${host.peerPort}/tailagent-peer/blob/${postAtt.sha256}?roomId=${encodeURIComponent(sharedRoom.roomId)}`;
    const guestPostRes = await fetch(postUrl, {
      headers: signBlobHeaders(guestId, postAtt.sha256, sharedRoom.roomId),
    });
    assert.equal(guestPostRes.status, 200);
    assert.deepEqual(Buffer.from(await guestPostRes.arrayBuffer()), postPayload);
  } finally {
    await Promise.allSettled([host?.stop(), peer?.stop(), guest?.stop()]);
    rmSync(hostDir, { recursive: true, force: true });
    rmSync(peerDir, { recursive: true, force: true });
    rmSync(guestDir, { recursive: true, force: true });
    rmSync(strangerDir, { recursive: true, force: true });
  }
});

test('@agent wake materialization: text-only model receives local paths; multimodal model receives real image block', async () => {
  const dir = tempDir('ta-v081-wake-');
  const node = new TailAgentNode({
    dataDir: dir,
    displayName: 'Studio',
    agentHandle: 'studio',
    pluginVersion: '0.8.1',
    peerHost: '127.0.0.1',
    peerPort: 0,
    enableMdns: false,
    enableTailnet: false,
  });
  try {
    await node.start();
    const room = node.createRoom({ name: 'Wake Files', peerIds: [] });
    const pngAtt = await node.storeLocalAttachment({ data: TINY_PNG, name: 'diagram.png', mimeType: 'image/png' });
    const txtAtt = await node.storeLocalAttachment({ data: Buffer.from('hello log'), name: 'notes.txt', mimeType: 'text/plain' });

    // Direct prompt formatter check.
    const formatted = formatWakePrompt(
      {
        room,
        targetAgent: room.members.find((m) => m.kind === 'agent'),
        triggerMessage: {
          messageId: 'msg_1',
          roomId: room.roomId,
          seq: 2,
          senderPeerId: node.peerId,
          senderMemberId: room.members.find((m) => m.kind === 'human').memberId,
          senderHandle: 'human',
          senderKind: 'human',
          content: '@studio check files',
          attachments: [pngAtt, txtAtt],
          chainId: 'ch_1',
          hop: 0,
          maxHops: 6,
          createdAt: Date.now(),
        },
        deltaMessages: [
          {
            messageId: 'msg_1',
            roomId: room.roomId,
            seq: 2,
            senderPeerId: node.peerId,
            senderMemberId: room.members.find((m) => m.kind === 'human').memberId,
            senderHandle: 'human',
            senderKind: 'human',
            content: '@studio check files',
            attachments: [pngAtt, txtAtt],
            chainId: 'ch_1',
            hop: 0,
            maxHops: 6,
            createdAt: Date.now(),
          },
        ],
        chainId: 'ch_1',
        hop: 0,
      },
      {
        materializedAttachments: [
          { seq: 2, attachment: pngAtt, localPath: '/tmp/room-files/rm/2-diagram.png' },
          { seq: 2, attachment: txtAtt, localPath: '/tmp/room-files/rm/2-notes.txt' },
        ],
      },
    );
    assert.ok(formatted.includes('[Attached files saved locally]'));
    assert.ok(formatted.includes('/tmp/room-files/rm/2-diagram.png'));
    assert.ok(formatted.includes('/tmp/room-files/rm/2-notes.txt'));

    // 1. Text-only model: receives text block with materialized paths, zero image blocks.
    const textOnly = makeFakeWakeContext({ inputModalities: ['text'], withAttachmentsService: false });
    const bridge1 = new DshAgentWakeBridge(textOnly.ctx, node);
    node.setAgentWakeHandler((req) => bridge1.handleWake(req));
    await node.sendHumanMessage(room.roomId, '@studio inspect text only', { attachments: [pngAtt, txtAtt] });
    await waitFor(() => textOnly.followupCalls.length === 1, 'text-only wake followup');
    const blocks1 = textOnly.followupCalls[0].content;
    assert.equal(blocks1.some((b) => b.type === 'image'), false);
    assert.ok(blocks1[0].text.includes('[Attached files saved locally]'));
    assert.ok(blocks1[0].text.includes(join(dir, 'room-files', room.roomId)));
    await bridge1.dispose();

    // 2. Multimodal model with attachments service: receives text + real image block for PNG.
    const mm = makeFakeWakeContext({ inputModalities: ['text', 'image'], withAttachmentsService: true });
    const bridge2 = new DshAgentWakeBridge(mm.ctx, node);
    node.setAgentWakeHandler((req) => bridge2.handleWake(req));
    await node.sendHumanMessage(room.roomId, '@studio inspect multimodal', { attachments: [pngAtt, txtAtt] });
    await waitFor(() => mm.followupCalls.length === 1, 'multimodal wake followup');
    const blocks2 = mm.followupCalls[0].content;
    assert.equal(mm.savedImages.length, 1);
    assert.equal(blocks2.some((b) => b.type === 'image'), true);
    assert.ok(blocks2[0].text.includes('[Attached files saved locally]'));
    await bridge2.dispose();
  } finally {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Orphan blob GC keeps referenced old blobs & fresh unreferenced blobs, deletes stale unreferenced blobs', async () => {
  const dir = tempDir('ta-v081-gc-');
  const node = new TailAgentNode({
    dataDir: dir,
    displayName: 'GC Host',
    agentHandle: 'gc-host',
    pluginVersion: '0.8.1',
    peerHost: '127.0.0.1',
    peerPort: 0,
    enableMdns: false,
    enableTailnet: false,
  });
  try {
    await node.start();
    const room = node.createRoom({ name: 'GC Room', peerIds: [] });
    const referencedOld = await node.storeLocalAttachment({ data: Buffer.from('referenced-old'), name: 'ref.txt', mimeType: 'text/plain' });
    const unreferencedOld = await node.storeLocalAttachment({ data: Buffer.from('unreferenced-old'), name: 'stale.txt', mimeType: 'text/plain' });
    const unreferencedFresh = await node.storeLocalAttachment({ data: Buffer.from('unreferenced-fresh'), name: 'fresh.txt', mimeType: 'text/plain' });

    await node.sendHumanMessage(room.roomId, '', { attachments: [referencedOld] });

    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
    utimesSync(node.getLocalBlobPath(referencedOld.sha256), twoDaysAgo, twoDaysAgo);
    utimesSync(node.getLocalBlobPath(unreferencedOld.sha256), twoDaysAgo, twoDaysAgo);

    const res = node.pruneOrphanBlobs({ graceMs: 24 * 60 * 60 * 1000 });
    assert.equal(res.removed.length, 1);
    assert.equal(res.removed[0], unreferencedOld.sha256);
    assert.equal(res.kept, 2);
    assert.equal(existsSync(node.getLocalBlobPath(referencedOld.sha256)), true);
    assert.equal(existsSync(node.getLocalBlobPath(unreferencedFresh.sha256)), true);
    assert.equal(existsSync(node.getLocalBlobPath(unreferencedOld.sha256)), false);
  } finally {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
