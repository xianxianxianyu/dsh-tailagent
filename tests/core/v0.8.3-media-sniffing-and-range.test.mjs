import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  contentDispositionFor,
  parseByteRangeHeader,
  sniffMimeFromMagicBytes,
  TailAgentNode,
} from '../../packages/core/lib/index.js';
import { mountTailAgentApiRoutes } from '../../packages/dsh-plugin/lib/index.js';

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

// Valid 1x1 PNG (67 bytes)
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// Minimal ISO BMFF MP4 header with ftyp isom brand + 100 bytes payload
function makeSyntheticMp4(payloadText = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  const ftyp = Buffer.from([
    0x00, 0x00, 0x00, 0x18, // box size 24
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // major brand 'isom'
    0x00, 0x00, 0x02, 0x00, // minor version
    0x69, 0x73, 0x6f, 0x6d, // compat 'isom'
    0x6d, 0x70, 0x34, 0x31, // compat 'mp41'
  ]);
  return Buffer.concat([ftyp, Buffer.from(payloadText, 'utf8')]);
}

function makeFakeConnectionContext() {
  const routes = new Map();
  const ctx = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    connection: {
      fetch: {
        register(spec) {
          routes.set(spec.path, spec);
          return () => routes.delete(spec.path);
        },
      },
    },
  };
  return { ctx, routes };
}

test('v0.8.3: magic-byte MIME sniffing normalizes blank/octet-stream PNG and MP4 ftyp while keeping SVG/HTML attachment', async () => {
  assert.equal(sniffMimeFromMagicBytes(TINY_PNG, 'clip.bin', ''), 'image/png');
  assert.equal(sniffMimeFromMagicBytes(makeSyntheticMp4(), 'video.bin', 'application/octet-stream'), 'video/mp4');
  assert.equal(
    sniffMimeFromMagicBytes(Buffer.from([0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20]), 'clip.mov', ''),
    'video/quicktime',
  );
  assert.equal(
    sniffMimeFromMagicBytes(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]), 'clip.webm', ''),
    'video/webm',
  );
  assert.equal(
    sniffMimeFromMagicBytes(Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'), 'sound.bin', ''),
    'audio/wav',
  );
  assert.equal(
    sniffMimeFromMagicBytes(Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'latin1'), 'track.bin', ''),
    'audio/mpeg',
  );
  assert.equal(
    sniffMimeFromMagicBytes(Buffer.from('%PDF-1.7\n', 'latin1'), 'doc.bin', ''),
    'application/pdf',
  );

  // Strict XSS guardrails: inline only for safe raster images, web videos, web audio; SVG/HTML/JS forced attachment.
  assert.ok(contentDispositionFor('image/png', 'a.png').startsWith('inline;'));
  assert.ok(contentDispositionFor('video/mp4', 'a.mp4').startsWith('inline;'));
  assert.ok(contentDispositionFor('video/webm', 'a.webm').startsWith('inline;'));
  assert.ok(contentDispositionFor('video/quicktime', 'a.mov').startsWith('inline;'));
  assert.ok(contentDispositionFor('audio/mpeg', 'a.mp3').startsWith('inline;'));
  assert.ok(contentDispositionFor('audio/wav', 'a.wav').startsWith('inline;'));
  assert.ok(contentDispositionFor('image/svg+xml', 'xss.svg').startsWith('attachment;'));
  assert.ok(contentDispositionFor('text/html', 'xss.html').startsWith('attachment;'));
  assert.ok(contentDispositionFor('application/xhtml+xml', 'xss.xhtml').startsWith('attachment;'));
  assert.ok(contentDispositionFor('application/javascript', 'xss.js').startsWith('attachment;'));

  const dir = tempDir('ta-v083-sniff-');
  const node = new TailAgentNode({
    dataDir: dir,
    displayName: 'MediaHost',
    agentHandle: 'media-host',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  try {
    await node.start();

    // Blank / octet-stream PNG gets sniffed as image/png with kind='image' & dimensions 1x1.
    const pngAtt = await node.storeLocalAttachment({
      data: TINY_PNG,
      name: 'untitled',
      mimeType: 'application/octet-stream',
    });
    assert.equal(pngAtt.mimeType, 'image/png');
    assert.equal(pngAtt.kind, 'image');
    assert.equal(pngAtt.width, 1);
    assert.equal(pngAtt.height, 1);

    // Blank / octet-stream MP4 ftyp gets sniffed as video/mp4 with kind='video' & durationSec.
    const mp4Bytes = makeSyntheticMp4();
    const mp4Att = await node.storeLocalAttachment({
      data: mp4Bytes,
      name: 'screen-recording',
      mimeType: '',
      width: 1280,
      height: 720,
      durationSec: 4.25,
    });
    assert.equal(mp4Att.mimeType, 'video/mp4');
    assert.equal(mp4Att.kind, 'video');
    assert.equal(mp4Att.width, 1280);
    assert.equal(mp4Att.height, 720);
    assert.equal(mp4Att.durationSec, 4.25);

    // SVG stays image/svg+xml with kind='file' (never inline image).
    const svgAtt = await node.storeLocalAttachment({
      data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      name: 'diagram.svg',
      mimeType: 'image/svg+xml',
    });
    assert.equal(svgAtt.mimeType, 'image/svg+xml');
    assert.equal(svgAtt.kind, 'file');
  } finally {
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v0.8.3: /api/tailagent.blob supports Accept-Ranges: bytes, HTTP 206 Partial Content slicing, and 416 on out-of-range', async () => {
  // Unit-check range parser edge cases
  assert.deepEqual(parseByteRangeHeader(null, 100), { kind: 'none' });
  assert.deepEqual(parseByteRangeHeader('bytes=0-9', 100), { kind: 'valid', start: 0, end: 9 });
  assert.deepEqual(parseByteRangeHeader('bytes=90-', 100), { kind: 'valid', start: 90, end: 99 });
  assert.deepEqual(parseByteRangeHeader('bytes=-10', 100), { kind: 'valid', start: 90, end: 99 });
  assert.deepEqual(parseByteRangeHeader('bytes=50-500', 100), { kind: 'valid', start: 50, end: 99 });
  assert.deepEqual(parseByteRangeHeader('bytes=100-110', 100), { kind: 'invalid' });
  assert.deepEqual(parseByteRangeHeader('bytes=20-10', 100), { kind: 'invalid' });
  assert.deepEqual(parseByteRangeHeader('bytes=-0', 100), { kind: 'invalid' });
  assert.deepEqual(parseByteRangeHeader('items=0-5', 100), { kind: 'invalid' });

  const dir = tempDir('ta-v083-range-');
  const node = new TailAgentNode({
    dataDir: dir,
    displayName: 'RangeHost',
    agentHandle: 'range-host',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  const { ctx, routes } = makeFakeConnectionContext();
  const disposeRoutes = mountTailAgentApiRoutes(ctx, node);

  try {
    await node.start();
    const room = node.createRoom({ name: 'media-room', peerIds: [] });
    const mp4Bytes = makeSyntheticMp4('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');

    // Upload via /api/tailagent.upload with octet-stream + duration header
    const uploadRoute = routes.get('/api/tailagent.upload');
    assert.ok(uploadRoute);
    const uploadReq = new Request('http://127.0.0.1/api/tailagent.upload', {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-tailagent-filename': encodeURIComponent('demo-clip.mp4'),
        'x-tailagent-width': '640',
        'x-tailagent-height': '360',
        'x-tailagent-duration': '3.5',
      },
      body: mp4Bytes,
    });
    const uploadRes = await uploadRoute.fetch(uploadReq);
    assert.equal(uploadRes.status, 200);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.ok, true);
    const att = uploadJson.attachment;
    assert.equal(att.mimeType, 'video/mp4');
    assert.equal(att.kind, 'video');
    assert.equal(att.durationSec, 3.5);

    await node.sendHumanMessage(room.roomId, 'here is the demo clip', { attachments: [att] });

    const blobRoute = routes.get('/api/tailagent.blob');
    assert.ok(blobRoute);
    const baseUrl = `http://127.0.0.1/api/tailagent.blob?roomId=${room.roomId}&sha256=${att.sha256}&name=${encodeURIComponent(att.name)}`;

    // 1. HEAD announces Accept-Ranges: bytes & inline disposition for video/mp4
    const headRes = await blobRoute.fetch(new Request(baseUrl, { method: 'HEAD' }));
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(headRes.headers.get('content-type'), 'video/mp4');
    assert.equal(headRes.headers.get('content-length'), String(mp4Bytes.byteLength));
    assert.equal(headRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(headRes.headers.get('content-disposition')?.startsWith('inline;'));

    // 2. Range bytes=4-15 returns 206 Partial Content with exact slice ('ftypisom...')
    const rangeRes = await blobRoute.fetch(new Request(baseUrl, {
      method: 'GET',
      headers: { range: 'bytes=4-15' },
    }));
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(rangeRes.headers.get('content-range'), `bytes 4-15/${mp4Bytes.byteLength}`);
    assert.equal(rangeRes.headers.get('content-length'), '12');
    const slicedBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.deepEqual(slicedBuf, mp4Bytes.subarray(4, 16));

    // 3. Suffix range bytes=-10 returns last 10 bytes
    const suffixRes = await blobRoute.fetch(new Request(baseUrl, {
      method: 'GET',
      headers: { range: 'bytes=-10' },
    }));
    assert.equal(suffixRes.status, 206);
    assert.equal(
      suffixRes.headers.get('content-range'),
      `bytes ${mp4Bytes.byteLength - 10}-${mp4Bytes.byteLength - 1}/${mp4Bytes.byteLength}`,
    );
    const suffixBuf = Buffer.from(await suffixRes.arrayBuffer());
    assert.deepEqual(suffixBuf, mp4Bytes.subarray(mp4Bytes.byteLength - 10));

    // 4. Out-of-range returns 416 Range Not Satisfiable
    const invalidRes = await blobRoute.fetch(new Request(baseUrl, {
      method: 'GET',
      headers: { range: `bytes=${mp4Bytes.byteLength}-${mp4Bytes.byteLength + 10}` },
    }));
    assert.equal(invalidRes.status, 416);
    assert.equal(invalidRes.headers.get('content-range'), `bytes */${mp4Bytes.byteLength}`);
    assert.equal(invalidRes.headers.get('accept-ranges'), 'bytes');

    // 5. SVG uploaded and served via /api/tailagent.blob remains forced attachment + nosniff
    const svgAtt = await node.storeLocalAttachment({
      data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      name: 'vector.svg',
      mimeType: 'image/svg+xml',
    });
    await node.sendHumanMessage(room.roomId, 'svg file', { attachments: [svgAtt] });
    const svgUrl = `http://127.0.0.1/api/tailagent.blob?roomId=${room.roomId}&sha256=${svgAtt.sha256}&name=vector.svg`;
    const svgRes = await blobRoute.fetch(new Request(svgUrl, { method: 'GET' }));
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(svgRes.headers.get('content-disposition')?.startsWith('attachment;'));
  } finally {
    disposeRoutes();
    await node.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
