import assert from 'node:assert/strict';
import test from 'node:test';

import { hasRichMarkdown } from '../../packages/dsh-plugin/src/client/utils.ts';
import { extractMessageMentions } from '../../packages/dsh-plugin/src/client/markdown/mentions.ts';
import {
  FenceRegistry,
  shouldRenderHtmlFenceAsArtifact,
} from '../../packages/dsh-plugin/src/client/markdown/fence-registry.ts';
import { sanitizeSvg } from '../../packages/dsh-plugin/src/client/markdown/sanitize-svg.ts';
import {
  parseTabularJson,
  tableDataToCsv,
  tableDataToMarkdown,
} from '../../packages/dsh-plugin/src/client/markdown/table-export.ts';
import {
  buildUiCardStorageKey,
  formatUiCardSubmission,
  parseUiCard,
} from '../../packages/dsh-plugin/src/client/markdown/ui-card.ts';
import {
  ARTIFACT_IFRAME_SANDBOX,
  ARTIFACT_MAX_ACTIVE_FRAMES,
  ARTIFACT_MAX_HEIGHT,
  ARTIFACT_MIN_HEIGHT,
  ARTIFACT_RESIZE_MSG_TYPE,
  ARTIFACT_STRICT_CSP,
  ArtifactFramePool,
  buildArtifactSrcdoc,
  clampArtifactHeight,
  createDefaultThemeTokens,
  generateArtifactFrameToken,
  isHtmlAttachment,
  parseArtifactResizeMessage,
  shouldDefaultCollapseArtifact,
} from '../../packages/dsh-plugin/src/client/markdown/sandbox-artifact.ts';

const SAMPLE_MEMBERS = [
  {
    memberId: 'mem_human_1',
    peerId: 'peer_self',
    handle: 'moyu',
    displayName: 'Moyu',
    kind: 'human',
    joinedAt: 1,
  },
  {
    memberId: 'mem_agent_1',
    peerId: 'peer_mini',
    handle: 'mac-mini-agent',
    displayName: 'Mac Mini Agent',
    kind: 'agent',
    joinedAt: 1,
  },
  {
    memberId: 'mem_agent_2',
    peerId: 'peer_self',
    handle: 'studio-agent',
    displayName: 'Studio Agent',
    kind: 'agent',
    joinedAt: 1,
  },
];

test('root-cause fix: hasRichMarkdown recognizes multi-column GFM tables and alignment separators', () => {
  const repoTable = [
    '以下是本地整理的 14 个仓库：',
    '',
    '| 项目 | 路径 | GitHub |',
    '| --- | --- | --- |',
    '| **tailagent** | `/Volumes/NVMe2T/project/tailagent` | `xianxianxianyu/tailagent` |',
    '| **front-taste** | `/Volumes/NVMe2T/project/front-taste` | `xianxianxianyu/front-taste` |',
  ].join('\n');

  assert.equal(hasRichMarkdown(repoTable), true);

  const alignedTable = [
    '| Name | Count | Notes |',
    '| :--- | :---: | ---: |',
    '| alpha | 12 | ok |',
  ].join('\n');
  assert.equal(hasRichMarkdown(alignedTable), true);

  const singleColTable = '| Item |\n| --- |\n| one |';
  assert.equal(hasRichMarkdown(singleColTable), true);

  assert.equal(hasRichMarkdown('plain text with a | single pipe character'), false);
});

test('Layer 0: extractMessageMentions preserves GFM tables, lists, and ignores code blocks', () => {
  const tableAfterMention = [
    '@mac-mini-agent',
    '| 项目 | 路径 | GitHub |',
    '| --- | --- | --- |',
    '| tailagent | /a | repo |',
  ].join('\n');

  const res1 = extractMessageMentions(tableAfterMention, SAMPLE_MEMBERS);
  assert.deepEqual(res1.leadingMentions.map((m) => m.handle), ['mac-mini-agent']);
  assert.equal(res1.bodyText.startsWith('| 项目 | 路径 | GitHub |'), true);

  const inlineMentionInTable = [
    '| Owner | Repo |',
    '| --- | --- |',
    '| @mac-mini-agent | tailagent |',
  ].join('\n');
  const res2 = extractMessageMentions(inlineMentionInTable, SAMPLE_MEMBERS);
  assert.equal(res2.leadingMentions.length, 0);
  assert.deepEqual(res2.inlineMentions.map((m) => m.handle), ['mac-mini-agent']);
  assert.equal(res2.bodyText, inlineMentionInTable);

  const codeOnlyMention = [
    'Look at this snippet:',
    '```ts',
    'const target = "@mac-mini-agent";',
    '```',
    'and inline `@studio-agent` token.',
  ].join('\n');
  const res3 = extractMessageMentions(codeOnlyMention, SAMPLE_MEMBERS);
  assert.equal(res3.allMentions.length, 0);
  assert.equal(res3.bodyText, codeOnlyMention);

  const bothMentions = '@mac-mini-agent please sync with @studio-agent now';
  const res4 = extractMessageMentions(bothMentions, SAMPLE_MEMBERS);
  assert.deepEqual(res4.allMentions.map((m) => m.handle), ['mac-mini-agent', 'studio-agent']);
  assert.equal(res4.bodyText, 'please sync with @studio-agent now');
});

test('Layer 0/1: FenceRegistry routes custom renderers, DSH slot passthrough, and unknown fallback cleanly', () => {
  const registry = new FenceRegistry();
  registry.register(['ui-card', 'tailagent-card'], (fence) => {
    if (fence.streaming) return null;
    return `CARD:${fence.code}`;
  });
  registry.register('broken', () => {
    throw new Error('boom');
  });

  const dummyCtx = {
    messageId: 'm1',
    roomId: 'r1',
    senderHandle: 'mac-mini-agent',
    isSameAccountSender: true,
    members: SAMPLE_MEMBERS,
    markdownLabels: { code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' },
    t: (k) => String(k),
  };

  // Custom TailAgent fence wins.
  assert.equal(
    registry.resolve(
      { lang: 'UI-CARD', code: '{"title":"hi"}', streaming: false },
      dummyCtx,
      {
        passthrough: () => 'SLOT',
        fallback: () => 'FALLBACK',
      },
    ),
    'CARD:{"title":"hi"}',
  );

  // Streaming custom fence returning null falls through to passthrough / fallback.
  assert.equal(
    registry.resolve(
      { lang: 'ui-card', code: '{"title":', streaming: true },
      dummyCtx,
      {
        passthrough: () => undefined,
        fallback: (f) => `FALLBACK:${f.lang}`,
      },
    ),
    'FALLBACK:ui-card',
  );

  // Unknown language delegates to DSH slot passthrough first.
  assert.equal(
    registry.resolve(
      { lang: 'diff', code: '+added', streaming: false },
      dummyCtx,
      {
        passthrough: (f) => (f.lang === 'diff' ? 'DSH_SLOT_DIFF' : undefined),
        fallback: () => 'FALLBACK',
      },
    ),
    'DSH_SLOT_DIFF',
  );

  // Throwing custom renderer never crashes; safely falls back.
  assert.equal(
    registry.resolve(
      { lang: 'broken', code: 'x', streaming: false },
      dummyCtx,
      {
        fallback: (f) => `SAFE:${f.lang}`,
      },
    ),
    'SAFE:broken',
  );

  // HTML artifact meta discrimination.
  assert.equal(shouldRenderHtmlFenceAsArtifact({ lang: 'html-artifact', code: '<p/>', streaming: false }), true);
  assert.equal(shouldRenderHtmlFenceAsArtifact({ lang: 'html', meta: 'artifact', code: '<p/>', streaming: false }), true);
  assert.equal(shouldRenderHtmlFenceAsArtifact({ lang: 'html', meta: 'preview title="Demo"', code: '<p/>', streaming: false }), true);
  assert.equal(shouldRenderHtmlFenceAsArtifact({ lang: 'html', code: '<div>plain snippet</div>', streaming: false }), false);
});

test('Layer 1: sanitizeSvg strips XSS vectors while keeping safe vector shapes & internal refs', () => {
  const malicious = [
    '<svg viewBox="0 0 100 100" onload="alert(1)">',
    '  <defs><linearGradient id="g1"><stop offset="0%" stop-color="#3b66f5"/></linearGradient></defs>',
    '  <script>alert("xss")</script>',
    '  <foreignObject width="50" height="50"><div>evil</div></foreignObject>',
    '  <rect x="0" y="0" width="80" height="80" fill="url(#g1)" onclick="steal()" />',
    '  <a href="javascript:alert(2)"><circle cx="40" cy="40" r="10"/></a>',
    '  <use xlink:href="https://evil.example/a.svg#x" />',
    '  <use href="#g1" />',
    '</svg>',
  ].join('\n');

  const safe = sanitizeSvg(malicious);
  assert.ok(safe);
  assert.equal(/<script/i.test(safe), false);
  assert.equal(/<foreignObject/i.test(safe), false);
  assert.equal(/\bonload\s*=/i.test(safe), false);
  assert.equal(/\bonclick\s*=/i.test(safe), false);
  assert.equal(/javascript:/i.test(safe), false);
  assert.equal(/evil\.example/i.test(safe), false);
  assert.equal(safe.includes('url(#g1)'), true);
  assert.equal(safe.includes('href="#g1"'), true);
  assert.equal(sanitizeSvg('<div>not svg</div>'), null);
});

test('Layer 1: table CSV/Markdown export and tabular JSON parsing', () => {
  const csv = tableDataToCsv({
    headers: ['Project', 'Notes'],
    rows: [
      ['tailagent', 'fast, "quoted"'],
      ['front-taste', 'clean'],
    ],
  });
  assert.equal(csv, 'Project,Notes\ntailagent,"fast, ""quoted"""\nfront-taste,clean');

  const md = tableDataToMarkdown({
    headers: ['A', 'B'],
    rows: [['x|y', 'z']],
  });
  assert.equal(md, '| A | B |\n| --- | --- |\n| x\\|y | z |');

  const tab = parseTabularJson([
    { name: 'tailagent', stars: 42 },
    { name: 'moyu', stars: 19 },
  ]);
  assert.deepEqual(tab, {
    columns: ['name', 'stars'],
    rows: [
      ['tailagent', '42'],
      ['moyu', '19'],
    ],
  });
});

test('Layer 2: ui-card schema validation, malformed fallback, and structured submit payload', () => {
  // Valid multi-select card
  const selectCard = parseUiCard(JSON.stringify({
    kind: 'select',
    title: 'Select repositories to archive',
    subtitle: 'Local workspace audit',
    multiple: true,
    targetPeer: '@mac-mini-agent',
    items: [
      { id: 'tailagent', label: 'tailagent', meta: 'main', checked: true },
      { id: 'front-taste', label: 'front-taste', meta: 'clean' },
    ],
  }));
  assert.ok(selectCard && selectCard.kind === 'select');
  assert.equal(selectCard.targetPeer, 'mac-mini-agent');
  assert.equal(selectCard.multiple, true);

  const submitted = formatUiCardSubmission({
    card: selectCard,
    submission: { kind: 'select', selectedIds: ['tailagent', 'front-taste'] },
    senderHandle: 'studio-agent',
    members: SAMPLE_MEMBERS,
  });
  assert.equal(submitted.message.startsWith('@mac-mini-agent [Select repositories to archive]'), true);
  assert.equal(submitted.message.includes('`tailagent`'), true);
  assert.equal(submitted.message.includes('`front-taste`'), true);

  // Confirm card defaults routing to card author agent when targetPeer omitted
  const confirmCard = parseUiCard(JSON.stringify({
    kind: 'confirm',
    title: 'Deploy staging preview',
    actions: [
      { id: 'approve', label: 'Approve', tone: 'primary' },
      { id: 'cancel', label: 'Cancel', tone: 'secondary' },
    ],
  }));
  assert.ok(confirmCard && confirmCard.kind === 'confirm');
  const confirmMsg = formatUiCardSubmission({
    card: confirmCard,
    submission: { kind: 'confirm', actionId: 'approve' },
    senderHandle: 'mac-mini-agent',
    members: SAMPLE_MEMBERS,
  });
  assert.equal(confirmMsg.message, '@mac-mini-agent [Deploy staging preview] `approve` — Approve');

  // KV card & Form card
  const kvCard = parseUiCard(JSON.stringify({
    kind: 'kv',
    title: 'Build Summary',
    rows: [{ key: 'Commit', value: 'abc1234', mono: true }],
  }));
  assert.ok(kvCard && kvCard.kind === 'kv');

  const formCard = parseUiCard(JSON.stringify({
    kind: 'form',
    title: 'Release Config',
    fields: [
      { id: 'branch', label: 'Branch', type: 'text', defaultValue: 'main', required: true },
      { id: 'mode', label: 'Mode', type: 'select', options: ['preview', 'release'] },
      { id: 'dryRun', label: 'Dry run', type: 'checkbox', defaultValue: true },
    ],
  }));
  assert.ok(formCard && formCard.kind === 'form');
  const formMsg = formatUiCardSubmission({
    card: formCard,
    submission: { kind: 'form', values: { branch: 'main', mode: 'preview', dryRun: true } },
    senderHandle: 'studio-agent',
    members: SAMPLE_MEMBERS,
  });
  assert.equal(formMsg.message.includes('@studio-agent [Release Config]'), true);
  assert.equal(formMsg.message.includes('`branch`'), true);
  assert.equal(formMsg.message.includes('`true`'), true);

  // Malformed / invalid schemas gracefully return null
  assert.equal(parseUiCard('{ broken json'), null);
  assert.equal(parseUiCard(JSON.stringify({ kind: 'unknown', title: 'X' })), null);
  assert.equal(parseUiCard(JSON.stringify({ kind: 'select', title: 'Empty', items: [] })), null);
  assert.equal(parseUiCard(JSON.stringify({ kind: 'select', title: 'Dup', items: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] })), null);

  assert.equal(buildUiCardStorageKey('room1', 'msg9', 42), 'tailagent:ui-card:v1:room1:msg9:42');
});

test('Layer 3: SandboxedArtifactFrame hard security invariants, theme injection, resize nonce, guest gate, LRU pool', () => {
  // 1. Sandbox MUST be strictly allow-scripts (no allow-same-origin, no allow-top-navigation, no allow-popups)
  assert.equal(ARTIFACT_IFRAME_SANDBOX, 'allow-scripts');
  assert.equal(ARTIFACT_IFRAME_SANDBOX.includes('allow-same-origin'), false);
  assert.equal(ARTIFACT_IFRAME_SANDBOX.includes('allow-top-navigation'), false);
  assert.equal(ARTIFACT_IFRAME_SANDBOX.includes('allow-popups'), false);

  // 2. Strict CSP checks
  for (const directive of [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "script-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    "connect-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ]) {
    assert.equal(ARTIFACT_STRICT_CSP.includes(directive), true, `CSP missing: ${directive}`);
  }

  // 3. srcdoc injection strips author CSP/base overrides & injects Light/Dark tokens + nonce
  const token = generateArtifactFrameToken();
  assert.ok(token.length >= 16);
  const darkTokens = createDefaultThemeTokens(true);
  const srcdoc = buildArtifactSrcdoc({
    html: '<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://evil.com"></head><body><div id="app">Hi</div></body></html>',
    token,
    theme: darkTokens,
  });
  assert.equal(srcdoc.includes(`content="${ARTIFACT_STRICT_CSP}"`), true);
  assert.equal(srcdoc.includes('default-src *'), false);
  assert.equal(srcdoc.includes('https://evil.com'), false);
  assert.equal(srcdoc.includes('color-scheme: dark;'), true);
  assert.equal(srcdoc.includes('--dsw-alias-label-primary'), true);
  assert.equal(srcdoc.includes(token), true);

  // 4. Nonce-verified resize message parsing and clamping
  assert.equal(parseArtifactResizeMessage({ type: ARTIFACT_RESIZE_MSG_TYPE, token, height: 320 }, token), 320);
  assert.equal(parseArtifactResizeMessage({ type: ARTIFACT_RESIZE_MSG_TYPE, token, height: 12 }, token), ARTIFACT_MIN_HEIGHT);
  assert.equal(parseArtifactResizeMessage({ type: ARTIFACT_RESIZE_MSG_TYPE, token, height: 9999 }, token), ARTIFACT_MAX_HEIGHT);
  assert.equal(parseArtifactResizeMessage({ type: ARTIFACT_RESIZE_MSG_TYPE, token: 'wrong-token', height: 320 }, token), null);
  assert.equal(parseArtifactResizeMessage({ type: 'other:event', token, height: 320 }, token), null);
  assert.equal(clampArtifactHeight(Number.NaN), 240);

  // 5. Guest default collapse gate
  assert.equal(shouldDefaultCollapseArtifact({ isSameAccountSender: false }), true);
  assert.equal(shouldDefaultCollapseArtifact({ isSameAccountSender: true }), false);

  // 6. HTML attachment detection
  assert.equal(isHtmlAttachment({ mimeType: 'text/html; charset=utf-8', name: 'report.dat' }), true);
  assert.equal(isHtmlAttachment({ mimeType: 'application/octet-stream', name: 'dashboard.html' }), true);
  assert.equal(isHtmlAttachment({ mimeType: 'image/png', name: 'shot.png' }), false);

  // 7. LRU active iframe cap (max 4)
  assert.equal(ARTIFACT_MAX_ACTIVE_FRAMES, 4);
  const pool = new ArtifactFramePool(4);
  const evicted = [];
  for (const id of ['f1', 'f2', 'f3', 'f4']) {
    pool.acquire(id, () => evicted.push(id));
  }
  assert.equal(pool.size(), 4);
  assert.deepEqual(evicted, []);

  // Touch f1 so f2 becomes least recently used
  pool.acquire('f1', () => evicted.push('f1'));
  pool.acquire('f5', () => evicted.push('f5'));
  assert.equal(pool.size(), 4);
  assert.deepEqual(evicted, ['f2']);
  assert.equal(pool.isActive('f2'), false);
  assert.equal(pool.isActive('f1'), true);
  assert.equal(pool.isActive('f5'), true);

  pool.release('f5');
  assert.equal(pool.size(), 3);
});
