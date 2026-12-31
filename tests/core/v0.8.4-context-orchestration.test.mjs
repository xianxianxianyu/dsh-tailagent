import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  buildMouthConstitution,
  buildMouthToolDenyList,
  computeTechnicalPlanHash,
  deriveBranchName,
  estimateTokenCount,
  formatDualSectionPlanCard,
  isBrainReadOnlyToolAllowed,
  isHandToolAllowed,
  isMouthToolAllowed,
  loadMatchedSkills,
  MOUTH_CONSTITUTION_MAX_TOKENS,
  MOUTH_CONSTITUTION_TARGET_TOKENS,
  parseCaseLawMarkdown,
  retrieveCaseLaw,
  scanWorkspaceSkillsIndex,
  serializeCaseLawMarkdown,
  TailAgentNode,
  ToolKernelServer,
  validateContextEnvelope,
  verifyTechnicalPlanIntegrity,
} from '../../packages/core/lib/index.js';
import {
  buildMouthEpochSystemPrompt,
  createCordisDshHandExecutor,
  DshAgentWakeBridge,
  evaluateExtraDirsFileAutoApproval,
  formatWakePrompt,
  registerMouthTools,
} from '../../packages/dsh-plugin/lib/index.js';
import { parseUiCard } from '../../packages/dsh-plugin/src/client/markdown/ui-card.ts';

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function initGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main', dir], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@tailagent.dev'], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test User'], { stdio: 'pipe' });
  writeFileSync(join(dir, 'README.md'), '# sample repo\n');
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'commit', '-m', 'init'], { stdio: 'pipe' });
}

function commitRepoChange(dir, filename, content, msg) {
  writeFileSync(join(dir, filename), content);
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'commit', '-m', msg], { stdio: 'pipe' });
}

test('L0 hard guards: Mouth tool whitelist excludes repo-write/shell tools, DshAgentWakeBridge enforces restrict + guard, and DshHand readOnly blocks mutations', async () => {
  // Pure whitelist checks (consolidated 10 compact ta_* tools)
  assert.equal(isMouthToolAllowed('read_file'), true);
  assert.equal(isMouthToolAllowed('grep'), true);
  assert.equal(isMouthToolAllowed('ta_brain_plan'), true);
  assert.equal(isMouthToolAllowed('ta_plan_execute'), true);
  assert.equal(isMouthToolAllowed('ta_caselaw'), true);
  assert.equal(isMouthToolAllowed('ta_task'), true);
  assert.equal(isMouthToolAllowed('ta_memory'), true);
  assert.equal(isMouthToolAllowed('ta_workspace'), true);
  assert.equal(isMouthToolAllowed('ta_session'), true);
  assert.equal(isMouthToolAllowed('ta_catalog'), true);
  assert.equal(isMouthToolAllowed('ta_room'), true);
  assert.equal(isMouthToolAllowed('ta_fleet_watch'), true);
  assert.equal(isMouthToolAllowed('ta_hand_progress'), false, 'ta_hand_progress is Hand-only');
  assert.equal(isMouthToolAllowed('tailagent_pair_code'), false, 'Admin pairing tools demoted from Mouth hot set');
  assert.equal(isMouthToolAllowed('tailagent_dismatch'), false, 'Admin dismatch demoted from Mouth hot set');

  for (const forbidden of [
    'bash',
    'sh',
    'pwsh',
    'shell',
    'run_command',
    'write_file',
    'write',
    'edit_file',
    'edit',
    'apply_patch',
    'delete_file',
    'create_file',
    'replace_file_content',
    'tailagent_room_send',
    'ask_user_question',
    'cua_run_code',
    'workflow',
    'plugin_manager',
    'custom_repo_mutator',
  ]) {
    assert.equal(isMouthToolAllowed(forbidden), false, `Mouth must NEVER allow tool: ${forbidden}`);
  }

  // Dynamic deny list catches unknown inherited tools outside Mouth whitelist
  const deny = buildMouthToolDenyList(['read_file', 'bash', 'write_file', 'custom_repo_mutator', 'ta_brain_plan']);
  assert.ok(deny.includes('bash'));
  assert.ok(deny.includes('write_file'));
  assert.ok(deny.includes('custom_repo_mutator'));
  assert.ok(deny.includes('tailagent_room_send'));
  assert.ok(deny.includes('ask_user_question'));
  assert.equal(deny.includes('read_file'), false);
  assert.equal(deny.includes('ta_brain_plan'), false);

  // Hand allowlists strictly block admin/planning/room tools in BOTH hand-ro and hand-rw
  assert.equal(isHandToolAllowed('read_file', true), true);
  assert.equal(isHandToolAllowed('ta_hand_progress', true), true);
  assert.equal(isHandToolAllowed('write_file', true), false);
  assert.equal(isHandToolAllowed('ta_brain_plan', true), false);
  assert.equal(isHandToolAllowed('write_file', false), true);
  assert.equal(isHandToolAllowed('bash', false), true);
  assert.equal(isHandToolAllowed('ta_hand_progress', false), true);
  for (const leaked of ['ta_brain_plan', 'ta_plan_execute', 'ta_room', 'ta_fleet_watch', 'ta_memory', 'tailagent_pair_code', 'tailagent_dismatch', 'tailagent_room_invite_lan', 'cua_run_code']) {
    assert.equal(isHandToolAllowed(leaked, true), false, `hand-ro must block ${leaked}`);
    assert.equal(isHandToolAllowed(leaked, false), false, `hand-rw must block ${leaked}`);
  }

  // ExtraDirs auto-approval must never auto-approve write_file or edit_file on Mouth
  const repoDir = tempDir('ta-l0-repo-');
  initGitRepo(repoDir);
  try {
    const realRepo = realpathSync(repoDir);
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: true,
        isAuthorizedOwner: true,
        toolName: 'read_file',
        rawArgs: { path: join(realRepo, 'README.md') },
        cwd: tmpdir(),
        extraDirs: [realRepo],
      }).allow,
      true,
    );
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: true,
        isAuthorizedOwner: true,
        toolName: 'write_file',
        rawArgs: { path: join(realRepo, 'README.md') },
        cwd: tmpdir(),
        extraDirs: [realRepo],
      }).allow,
      false,
      'Mouth must never auto-approve write_file in bound project repo',
    );
    assert.equal(
      evaluateExtraDirsFileAutoApproval({
        autoApproveEnabled: true,
        isAuthorizedOwner: true,
        toolName: 'edit_file',
        rawArgs: { path: join(realRepo, 'README.md') },
        cwd: tmpdir(),
        extraDirs: [realRepo],
      }).allow,
      false,
    );
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }

  // Brain read-only predicate
  assert.equal(isBrainReadOnlyToolAllowed('read_file'), true);
  assert.equal(isBrainReadOnlyToolAllowed('grep'), true);
  assert.equal(isBrainReadOnlyToolAllowed('bash'), false);
  assert.equal(isBrainReadOnlyToolAllowed('write_file'), false);
  assert.equal(isBrainReadOnlyToolAllowed('apply_patch'), false);
  assert.equal(isBrainReadOnlyToolAllowed('run_command'), false);

  // Verify DshHandExecutor attaches strict read-only restrict + monotonic guard when readOnly=true
  const restrictions = [];
  const guards = [];
  const listeners = new Map();
  const fakeHandCtx = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    on(evt, fn) {
      const arr = listeners.get(evt) ?? [];
      arr.push(fn);
      listeners.set(evt, arr);
      return () => {
        const idx = arr.indexOf(fn);
        if (idx !== -1) arr.splice(idx, 1);
      };
    },
    agents: {
      turnBoundaryOf: () => ({ lastTurn: 0 }),
      async create(opts) {
        const subCtx = {
          get(name) {
            if (name === 'tools') {
              return {
                restrict(filter) { restrictions.push(filter); },
                guard(fn) { guards.push(fn); },
              };
            }
            return undefined;
          },
        };
        await opts.setup(subCtx);
        const session = { id: opts.sessionId };
        return {
          agent: {
            id: opts.sessionId,
            session,
            cancel() {},
            followup() {
              setTimeout(() => {
                for (const fn of [...(listeners.get('session/event') ?? [])]) {
                  fn(session, { type: 'turn/start', data: { turn: 1 } });
                  fn(session, {
                    type: 'assistant/message',
                    data: { turn: 1, message: { content: [{ type: 'text', text: 'read-only ok' }] } },
                  });
                  fn(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
                }
              }, 5);
            },
          },
          dispose: async () => {},
        };
      },
    },
  };

  const dshExec = createCordisDshHandExecutor(fakeHandCtx);
  const res = await dshExec.runTurn({
    handSessionId: 'hs_readonly1',
    workspacePath: tmpdir(),
    model: 'deepseek-chat',
    readOnly: true,
    prompt: 'Inspect repo',
    signal: new AbortController().signal,
    onEvent() {},
  });
  assert.equal(res.status, 'completed');
  assert.equal(restrictions.length, 1);
  assert.ok(restrictions[0].deny.includes('write_file'));
  assert.ok(restrictions[0].deny.includes('apply_patch'));
  assert.ok(restrictions[0].deny.includes('bash'));
  assert.ok(restrictions[0].deny.includes('ta_brain_plan'));
  assert.ok(restrictions[0].deny.includes('tailagent_pair_code'));
  assert.equal(guards.length, 1);
  assert.ok(guards[0]({ name: 'write_file' }), 'Read-only guard must deny write_file');
  assert.ok(guards[0]({ name: 'bash' }), 'Read-only guard must deny bash');
  assert.ok(guards[0]({ name: 'ta_brain_plan' }), 'Read-only guard must deny ta_brain_plan');
  assert.equal(guards[0]({ name: 'read_file' }), undefined, 'Read-only guard must allow read_file');
  assert.equal(guards[0]({ name: 'ta_hand_progress' }), undefined, 'Read-only guard must allow ta_hand_progress');

  // Also verify readOnly=false (hand-rw) installs monotonic guard blocking admin/planning tools!
  restrictions.length = 0;
  guards.length = 0;
  const rwRes = await dshExec.runTurn({
    handSessionId: 'hs_rw1',
    workspacePath: tmpdir(),
    model: 'deepseek-chat',
    readOnly: false,
    prompt: 'Apply edit',
    signal: new AbortController().signal,
    onEvent() {},
  });
  assert.equal(rwRes.status, 'completed');
  assert.equal(restrictions.length, 1);
  assert.ok(restrictions[0].deny.includes('ta_brain_plan'));
  assert.ok(restrictions[0].deny.includes('cua_run_code'));
  assert.equal(guards.length, 1);
  assert.ok(guards[0]({ name: 'ta_brain_plan' }), 'hand-rw must block ta_brain_plan');
  assert.ok(guards[0]({ name: 'tailagent_dismatch' }), 'hand-rw must block tailagent_dismatch');
  assert.ok(guards[0]({ name: 'tailagent_pair_code' }), 'hand-rw must block tailagent_pair_code');
  assert.equal(guards[0]({ name: 'write_file' }), undefined, 'hand-rw must allow write_file');
  assert.equal(guards[0]({ name: 'ta_hand_progress' }), undefined, 'hand-rw must allow ta_hand_progress');
});

test('L1 Constitution: <= 800 tokens hard budget, zero Case Law prose, and byte-identical Epoch-frozen prefix across turns', async () => {
  const dataDir = tempDir('ta-l1-const-');
  const node = new TailAgentNode({
    dataDir,
    displayName: 'studio',
    agentHandle: 'studio',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  try {
    await node.start();
    const home = node.getHomeWorkspacePath();

    // Populate 20 skills + active Case Law to verify budget enforcement and Case Law isolation.
    for (let i = 1; i <= 20; i += 1) {
      const slug = `skill-${String(i).padStart(2, '0')}`;
      mkdirSync(join(home, 'skills', slug), { recursive: true });
      writeFileSync(
        join(home, 'skills', slug, 'SKILL.md'),
        [
          '---',
          `name: ${slug}`,
          `description: Trigger rule ${i} for specialized task execution.`,
          '---',
          `# Secret Full Body ${i}`,
          'LONG_FULL_BODY_MARKER_DO_NOT_LEAK_TO_MOUTH '.repeat(40),
        ].join('\n'),
      );
    }

    node.recordCaseLaw({
      scope: 'global',
      trigger: 'Mouth system prompt assembly',
      wrongMove: 'Injecting case law prose into Mouth system prompt',
      ruling: 'CASE_LAW_SECRET_SENTINEL_NEVER_IN_MOUTH_SYSTEM_PROMPT',
      evidence: 'v0.8.4 architecture audit',
    });

    const skillsIndex = node.scanWorkspaceSkillsIndex();
    assert.equal(skillsIndex.length, 20);

    const constitution = buildMouthConstitution({
      agentHandle: 'studio',
      skillsIndex,
    });
    const tokens = estimateTokenCount(constitution);
    assert.ok(
      tokens <= MOUTH_CONSTITUTION_MAX_TOKENS,
      `Mouth Constitution exceeded 800-token hard ceiling: got ${tokens} tokens`,
    );
    assert.equal(
      constitution.includes('LONG_FULL_BODY_MARKER_DO_NOT_LEAK_TO_MOUTH'),
      false,
      'Full SKILL.md body must NEVER enter Mouth Constitution',
    );
    assert.equal(
      constitution.includes('CASE_LAW_SECRET_SENTINEL_NEVER_IN_MOUTH_SYSTEM_PROMPT'),
      false,
      'Case Law prose must NEVER enter Mouth Constitution',
    );
    assert.ok(constitution.includes('Tier 0'));
    assert.ok(constitution.includes('Tier 1'));
    assert.ok(constitution.includes('Tier 2'));

    // Verify Epoch-frozen prefix via DshAgentWakeBridge across 2 consecutive turns
    const registeredSystemPrompts = [];
    const mountedGuards = [];
    const seenFollowups = [];
    const listeners = new Map();
    const emit = (evt, ...args) => {
      for (const fn of [...(listeners.get(evt) ?? [])]) fn(...args);
    };
    const addListener = (evt, fn) => {
      const arr = listeners.get(evt) ?? [];
      arr.push(fn);
      listeners.set(evt, arr);
      return () => {
        const idx = arr.indexOf(fn);
        if (idx !== -1) arr.splice(idx, 1);
      };
    };

    const fakeCtx = {
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      on: addListener,
      get(name) {
        if (name === 'agentPresets') {
          return {
            async resolve(id) { return { id: id ?? 'standard' }; },
            async mount() { return { id: 'standard' }; },
          };
        }
        return undefined;
      },
      agents: {
        turnBoundaryOf: (s) => ({ lastTurn: s.__turn ?? 0 }),
        async resume() {
          const err = new Error('not found');
          err.name = 'SessionPersistenceNotFoundError';
          throw err;
        },
        async create(opts) {
          const agentCtx = {
            on: addListener,
            get(name) {
              if (name === 'systemPrompt') {
                return {
                  suppressRuntimeContext() {},
                  section(sec) {
                    registeredSystemPrompts.push(sec);
                    return () => {};
                  },
                };
              }
              if (name === 'tools') {
                return {
                  getAll: () => [{ name: 'read_file' }, { name: 'bash' }, { name: 'mystery_writer' }],
                  restrict() { return () => {}; },
                  guard(fn) {
                    mountedGuards.push(fn);
                    return () => {};
                  },
                };
              }
              return undefined;
            },
          };
          await opts.setup(agentCtx);
          const session = { id: opts.sessionId, __turn: 0 };
          return {
            agent: {
              id: opts.sessionId,
              session,
              status: 'idle',
              whenIdle: async () => {},
              cancel() {},
              followup(msg) {
                const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
                seenFollowups.push(text);
                session.__turn += 1;
                const turn = session.__turn;
                setTimeout(() => {
                  emit('session/event', session, { type: 'turn/start', data: { turn } });
                  emit('session/event', session, {
                    type: 'assistant/message',
                    data: { turn, message: { content: [{ type: 'text', text: `ok-${turn}` }] } },
                  });
                  emit('session/event', session, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } });
                }, 5);
              },
            },
            dispose: async () => {},
          };
        },
      },
    };

    const bridge = new DshAgentWakeBridge(fakeCtx, node, { wakeHandleIdleDisposeMs: 60_000 });
    try {
      const room = node.createRoom({ name: 'Epoch Test', peerIds: [] });
      const agent = room.members.find((m) => m.kind === 'agent');
      const m1 = await node.sendHumanMessage(room.roomId, '@studio turn 1 question');
      await bridge.handleWake({
        room,
        targetAgent: agent,
        triggerMessage: m1,
        deltaMessages: [m1],
        hop: 0,
        maxHops: room.maxHops,
        chainId: m1.chainId,
        signal: new AbortController().signal,
      });

      const m2 = await node.sendHumanMessage(room.roomId, '@studio turn 2 follow-up');
      await bridge.handleWake({
        room,
        targetAgent: agent,
        triggerMessage: m2,
        deltaMessages: [m2],
        hop: 0,
        maxHops: room.maxHops,
        chainId: m2.chainId,
        signal: new AbortController().signal,
      });

      // Registered system prompt uses REAL `.section()` API, mounted ONCE for the Epoch,
      // <= 650 target tokens, and byte-identical to buildMouthEpochSystemPrompt.
      assert.equal(registeredSystemPrompts.length, 1);
      assert.equal(registeredSystemPrompts[0].text, buildMouthEpochSystemPrompt({ agentHandle: 'studio', skillsIndex }));
      assert.ok(estimateTokenCount(registeredSystemPrompts[0].text) <= MOUTH_CONSTITUTION_TARGET_TOKENS);

      // Monotonic guard blocks mystery_writer, cua_run_code & bash, allows read_file & ta_room
      assert.equal(mountedGuards.length, 1);
      assert.ok(mountedGuards[0]({ name: 'mystery_writer' }));
      assert.ok(mountedGuards[0]({ name: 'cua_run_code' }));
      assert.ok(mountedGuards[0]({ name: 'bash' }));
      assert.equal(mountedGuards[0]({ name: 'read_file' }), undefined);
      assert.equal(mountedGuards[0]({ name: 'ta_room' }), undefined);

      // Constitution is NEVER duplicated inside msg[1] when systemPrompt.section() succeeded!
      assert.equal(seenFollowups.length, 2);
      assert.equal(seenFollowups[0].includes('## Hard Boundaries'), false);
      assert.equal(seenFollowups[1].includes('## Hard Boundaries'), false);
      assert.equal(seenFollowups[0].includes('CASE_LAW_SECRET_SENTINEL_NEVER_IN_MOUTH_SYSTEM_PROMPT'), false);
      assert.equal(seenFollowups[1].includes('CASE_LAW_SECRET_SENTINEL_NEVER_IN_MOUTH_SYSTEM_PROMPT'), false);
      // Frozen memory pointer line replaces full AGENTS.md / skills dump
      assert.equal(seenFollowups[0].includes('### Workspace Instructions (AGENTS.md)'), false);
      assert.ok(seenFollowups[0].includes('ta_memory(read)'));
      // Mutable workspace list is NOT injected per turn (keeps KV cache prefix stable!)
      assert.equal(seenFollowups[0].includes('Bound local workspaces in this room:'), false);
      assert.equal(seenFollowups[1].includes('Bound local workspaces in this room:'), false);
    } finally {
      await bridge.dispose();
    }
  } finally {
    await node.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('L2 Skills: 1-line compact index for Mouth vs on-demand full SKILL.md loading for Brain/Hand', () => {
  const home = tempDir('ta-l2-skills-');
  try {
    mkdirSync(join(home, 'skills', 'sqlite-migration'), { recursive: true });
    writeFileSync(
      join(home, 'skills', 'sqlite-migration', 'SKILL.md'),
      [
        '---',
        'name: sqlite-migration',
        'description: Safe additive SQLite schema migrations without locking reads.',
        '---',
        '# Full Migration Checklist',
        '1. Always use CREATE TABLE IF NOT EXISTS and PRAGMA table_info guards.',
        '2. Never drop columns in place.',
      ].join('\n'),
    );
    mkdirSync(join(home, 'skills', 'release-check'), { recursive: true });
    writeFileSync(
      join(home, 'skills', 'release-check', 'SKILL.md'),
      '# Release Verification\nVerify clean git status and zero .tgz leaks before publishing.\n',
    );

    const index = scanWorkspaceSkillsIndex(home);
    assert.equal(index.length, 2);
    assert.equal(index[0].slug, 'release-check');
    assert.equal(index[0].oneLine, 'release-check: Verify clean git status and zero .tgz leaks before publishing.');
    assert.equal(index[1].slug, 'sqlite-migration');
    assert.equal(index[1].oneLine, 'sqlite-migration: Safe additive SQLite schema migrations without locking reads.');

    // On-demand full loading by keyword matches only sqlite-migration and includes full body
    const matched = loadMatchedSkills({
      homePath: home,
      query: 'Need to add an additive SQLite migration column safely',
    });
    assert.equal(matched.length, 1);
    assert.equal(matched[0].slug, 'sqlite-migration');
    assert.equal(matched[0].matchReason, 'keyword');
    assert.ok(matched[0].body.includes('PRAGMA table_info guards'));

    // Explicit slug loading works deterministically
    const explicit = loadMatchedSkills({
      homePath: home,
      requestedSlugs: ['release-check'],
    });
    assert.equal(explicit.length, 1);
    assert.equal(explicit[0].slug, 'release-check');
    assert.equal(explicit[0].matchReason, 'explicit');
    assert.ok(explicit[0].body.includes('# Release Verification'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('L3 Case Law: auto-scaffold, 4-field parser/serializer, repo+global scoping, Top-5 deterministic retrieval, secret-guard, and hits >= 3 promotionCandidate', async () => {
  const dataDir = tempDir('ta-l3-caselaw-');
  const node = new TailAgentNode({
    dataDir,
    displayName: 'studio',
    agentHandle: 'studio',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });

  try {
    await node.start();
    const home = node.getHomeWorkspacePath();

    // Auto-scaffolded memory/cases/README.md + global.md
    assert.equal(existsSync(join(home, 'memory', 'cases', 'README.md')), true);
    assert.equal(existsSync(join(home, 'memory', 'cases', 'global.md')), true);

    // Record global, tailagent, and unrelated other-repo cases + 6 matching cases to verify Top-5 limit
    const c1 = node.recordCaseLaw({
      scope: 'global',
      trigger: 'SQLite migration column addition 迁移表结构',
      wrongMove: 'Running ALTER TABLE without checking PRAGMA table_info',
      ruling: 'Check PRAGMA table_info first so repeated startups remain idempotent.',
      evidence: 'tests/core/v0.4.0-m1-mouth-workspace-tasks.test.mjs',
    });
    assert.equal(c1.id, 'CL-001');
    assert.equal(c1.hits, 0);
    assert.equal(c1.promotionCandidate, false);

    const c2 = node.recordCaseLaw({
      scope: 'tailagent',
      trigger: 'SQLite migration room attachments column',
      wrongMove: 'Requiring non-null content when attachment-only messages arrive',
      ruling: 'Allow empty content when attachments_json is non-empty.',
      evidence: 'tests/core/v0.8.1-attachments-and-cas.test.mjs',
    });
    assert.equal(c2.id, 'CL-002');

    // Unrelated repo case MUST NOT leak into tailagent retrieval!
    const cOther = node.recordCaseLaw({
      scope: 'other-repo',
      trigger: 'SQLite migration in other-repo',
      wrongMove: 'Dropping foreign keys in other-repo',
      ruling: 'NEVER_LEAK_OTHER_REPO_CASE_LAW',
      evidence: 'other-repo#42',
    });
    assert.equal(cOther.id, 'CL-003');

    // Archived case MUST NOT be returned
    const cArch = node.recordCaseLaw({
      scope: 'tailagent',
      trigger: 'SQLite migration archived rule',
      wrongMove: 'Old rule',
      ruling: 'NEVER_RETURN_ARCHIVED_RULE',
      evidence: 'old-pr',
    });
    node.updateCaseLawStatus({ id: cArch.id, status: 'archived' });

    // Add 4 more matching tailagent cases so total active matching = 6 -> Top-5 cap verified
    for (let i = 1; i <= 4; i += 1) {
      node.recordCaseLaw({
        scope: 'tailagent',
        trigger: `SQLite migration guard ${i}`,
        wrongMove: `Wrong move ${i}`,
        ruling: `Ruling ${i}`,
        evidence: `ev-${i}`,
      });
    }

    // Secret-guard rejection
    assert.throws(
      () =>
        node.recordCaseLaw({
          scope: 'global',
          trigger: 'auth check',
          wrongMove: 'hardcoding sk-proj-1234567890abcdefghijklmnop',
          ruling: 'never commit keys',
          evidence: 'sec-1',
        }),
      (err) => err?.code === 'SECRET_DETECTED',
    );

    // Round-trip parser/serializer check
    const rawGlobal = readFileSync(join(home, 'memory', 'cases', 'global.md'), 'utf8');
    const parsedGlobal = parseCaseLawMarkdown(rawGlobal, 'global');
    assert.equal(parsedGlobal.length, 1);
    assert.equal(parsedGlobal[0].id, 'CL-001');
    assert.equal(serializeCaseLawMarkdown('global', parsedGlobal), rawGlobal);

    // Retrieve Top-5 for tailagent (CJK + ASCII query), incrementing hits 3 times -> promotionCandidate=true!
    let top = [];
    for (let hit = 1; hit <= 3; hit += 1) {
      top = retrieveCaseLaw({
        homePath: home,
        repoSlug: 'tailagent',
        query: 'SQLite migration 迁移表结构 attachments',
        limit: 5,
        incrementHits: true,
      });
      assert.equal(top.length, 5, 'Retrieval must cap at Top-5');
      assert.equal(
        top.some((r) => r.record.scope === 'other-repo'),
        false,
        'Other repo Case Law must be hard-filtered out',
      );
      assert.equal(
        top.some((r) => r.record.id === cArch.id),
        false,
        'Archived Case Law must be hard-filtered out',
      );
    }

    const cl1After = node.listCaseLaw({ scope: 'global' }).find((r) => r.id === 'CL-001');
    assert.equal(cl1After.hits, 3);
    assert.equal(cl1After.promotionCandidate, true);

    // Home Workspace status exposes contextOrchestration summary for Settings UI
    const hwStatus = node.getHomeWorkspaceStatus();
    assert.ok(hwStatus.contextOrchestration);
    assert.ok(hwStatus.contextOrchestration.constitutionTokens <= MOUTH_CONSTITUTION_MAX_TOKENS);
    assert.equal(hwStatus.contextOrchestration.constitutionBudget, MOUTH_CONSTITUTION_MAX_TOKENS);
    assert.equal(hwStatus.contextOrchestration.epochFrozen, true);
    assert.ok(hwStatus.contextOrchestration.promotionCandidateCount >= 1);
    assert.ok(hwStatus.contextOrchestration.activeCases.some((c) => c.id === 'CL-001' && c.promotionCandidate));
  } finally {
    await node.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Lossless ContextEnvelope validation + Read-Only Brain Plan + SHA-256 planHash tamper gate + deterministic Task Pool execution (reuse, busy fallback, HEAD drift fallback)', async () => {
  const dataDir = tempDir('ta-brain-plan-data-');
  const repoDir = tempDir('ta-brain-plan-repo-');
  initGitRepo(repoDir);
  const realRepo = realpathSync(repoDir);

  const brainCalls = [];
  const handCalls = [];
  let nextBrainPlacement = { action: 'create', reason: 'Fresh task for initial feature' };
  const fakeBrainRunner = {
    kind: 'agy',
    async runTurn(spec) {
      if (!spec.jsonSchema) {
        handCalls.push(spec);
        return {
          status: 'completed',
          externalConvId: spec.externalConvId ?? `conv_hand_${handCalls.length}`,
          replyText: `Hand executed OK\n[TAILAGENT_STATUS summary="Clean summary without marker leak"]`,
          exitCode: 0,
          durationMs: 8,
        };
      }
      brainCalls.push(spec);
      const revNum = brainCalls.length;
      return {
        status: 'completed',
        externalConvId: spec.externalConvId ?? 'conv_brain_plan_1',
        replyText: '',
        exitCode: 0,
        durationMs: 12,
        structuredOutput: {
          spec: {
            title: revNum === 1 ? 'Add Context Orchestration' : 'Add Context Orchestration (Revised)',
            summary: `Dual-section plan rev ${revNum}`,
            goals: ['Enforce 4-layer context boundaries'],
            scopeItems: ['Add Case Law store', 'Enforce planHash'],
            acceptance: ['All unit tests pass'],
          },
          plan: {
            targetFiles: ['packages/core/src/brain-plan.ts'],
            steps: [`Step ${revNum}: implement verified changes`],
            invariants: ['Never mutate plan outside Brain'],
            risks: ['Check git HEAD drift before reuse'],
            placement: {
              ...nextBrainPlacement,
              workDir: spec.workspacePath,
            },
          },
        },
      };
    },
    async stop() {},
  };

  const node = new TailAgentNode({
    dataDir,
    displayName: 'studio',
    agentHandle: 'studio',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
    handRunner: fakeBrainRunner,
  });

  try {
    await node.start();
    const homePath = node.getHomeWorkspacePath();
    const reg = await node.registerProject({ path: realRepo, name: 'tailagent' });
    const room = node.createRoom({ name: 'Arch Room', peerIds: [] });
    await node.bindWorkspaceToRoom({ roomId: room.roomId, workspaceId: reg.matchedWorkspace.workspaceId });

    // Record L2 skill + L3 Case Law to verify automatic Brain injection
    mkdirSync(join(homePath, 'skills', 'plan-guard'), { recursive: true });
    writeFileSync(
      join(homePath, 'skills', 'plan-guard', 'SKILL.md'),
      '---\nname: plan-guard\ndescription: Verify SHA-256 plan integrity before execution.\n---\nFULL_PLAN_GUARD_SKILL_INSTRUCTIONS\n',
    );
    const cl = node.recordCaseLaw({
      scope: 'tailagent',
      trigger: 'Brain planning SHA-256 context orchestration',
      wrongMove: 'Allowing Mouth to edit technical plan steps directly',
      ruling: 'Protect technical plan with SHA-256 planHash and reject tampered plans.',
      evidence: 'v0.8.4 spec',
    });

    // 1. ContextEnvelope validation rejections:
    // Missing verbatim user text -> ERR_VERBATIM_REQUIRED
    assert.throws(
      () =>
        validateContextEnvelope(
          { verbatimUserMessages: [], targetWorkDir: realRepo },
          { homeWorkspacePath: homePath, projects: node.listProjects(), workspaces: node.listWorkspaces() },
        ),
      (err) => err?.code === 'ERR_VERBATIM_REQUIRED',
    );
    // Home Workspace passed as targetWorkDir -> WORKSPACE_REQUIRED (never run Brain blind in Home Workspace!)
    assert.throws(
      () =>
        validateContextEnvelope(
          { verbatimUserMessages: ['Implement feature'], targetWorkDir: homePath },
          { homeWorkspacePath: homePath, projects: node.listProjects(), workspaces: node.listWorkspaces() },
        ),
      (err) => err?.code === 'WORKSPACE_REQUIRED' && Array.isArray(err?.details?.availableWorkspaces),
    );
    // Unregistered directory -> WORKSPACE_REQUIRED
    assert.throws(
      () =>
        validateContextEnvelope(
          { verbatimUserMessages: ['Implement feature'], targetWorkDir: tmpdir() },
          { homeWorkspacePath: homePath, projects: node.listProjects(), workspaces: node.listWorkspaces() },
        ),
      (err) => err?.code === 'WORKSPACE_REQUIRED',
    );
    // Giant multi-line inline history dump in contextPointers -> ERR_CONTEXT_POINTER_INVALID
    assert.throws(
      () =>
        validateContextEnvelope(
          {
            verbatimUserMessages: ['Implement feature'],
            targetWorkDir: realRepo,
            contextPointers: [{ kind: 'room_memory', path: 'line1\nline2\nfull chat dump...' }],
          },
          { homeWorkspacePath: homePath, projects: node.listProjects(), workspaces: node.listWorkspaces() },
        ),
      (err) => err?.code === 'ERR_CONTEXT_POINTER_INVALID',
    );

    // 2. Create dual-section plan via Read-Only Brain
    const created = await node.createBrainPlan({
      roomId: room.roomId,
      envelope: {
        verbatimUserMessages: ['请严格保留原话：实现 SHA-256 planHash 防篡改与 Task Pool 预决策。'],
        targetWorkDir: realRepo,
        contextPointers: [
          { kind: 'node_memory', path: join(homePath, 'memory', 'node.md'), note: 'Node conventions' },
        ],
        mouthChecklist: ['SHA-256 planHash', 'Pre-resolved placement'],
        requestedSkills: ['plan-guard'],
      },
    });

    assert.equal(brainCalls.length, 1);
    // Strict Read-Only Enforcement on Brain!
    assert.equal(brainCalls[0].mode, 'plan');
    assert.equal(brainCalls[0].sandbox, true);
    assert.equal(brainCalls[0].dangerouslySkipPermissions, false);
    assert.equal(brainCalls[0].workspacePath, realRepo);
    // Verbatim user text, compact Case Law hint, and skill index pointer injected (NO eager full-body SKILL.md dump!)
    assert.ok(brainCalls[0].prompt.includes('请严格保留原话：实现 SHA-256 planHash 防篡改与 Task Pool 预决策。'));
    assert.ok(brainCalls[0].prompt.includes(cl.id));
    assert.ok(brainCalls[0].prompt.includes('plan-guard'));
    assert.equal(brainCalls[0].prompt.includes('FULL_PLAN_GUARD_SKILL_INSTRUCTIONS'), false, 'Brain must pull full SKILL.md on demand via ta_catalog');
    assert.ok(
      estimateTokenCount(brainCalls[0].prompt) <= 1000,
      `Brain createPlan exceeded 1,000t ceiling: got ${estimateTokenCount(brainCalls[0].prompt)}`,
    );
    // Scoped ToolKernel handle env vars passed to Brain subprocess
    assert.ok(brainCalls[0].env?.TAILAGENT_CTL_URL);
    assert.ok(brainCalls[0].env?.TAILAGENT_CTL_TOKEN);

    const origHash = created.artifact.planHash;
    assert.equal(origHash, computeTechnicalPlanHash(created.artifact.plan));
    assert.equal(created.artifact.revision, 1);
    assert.deepEqual(created.artifact.injectedCaseLawIds, [cl.id]);
    assert.deepEqual(created.artifact.mountedSkillSlugs, ['plan-guard']);

    // Formatted dual-section card includes a valid Item 187 ui-card confirmation block!
    const uiCardMatch = /```ui-card\n([\s\S]*?)\n```/.exec(created.formattedMarkdown);
    assert.ok(uiCardMatch, 'Expected ui-card confirmation block in formatted dual-section output');
    const parsedCard = parseUiCard(uiCardMatch[1]);
    assert.ok(parsedCard, 'Expected valid parsed ui-card');
    assert.equal(parsedCard.kind, 'confirm');
    assert.ok(created.formattedMarkdown.includes('新建 Task'));

    // 3. Mouth `specPatch` updates ONLY `spec` without altering `plan` or `planHash`!
    const patched = node.patchBrainPlanSpec({
      planId: created.artifact.planId,
      specPatch: {
        title: 'Refined User-Facing Spec Title',
        scopeItems: ['Add Case Law store', 'Enforce planHash', 'Add Settings UI summary'],
      },
    });
    assert.equal(patched.artifact.spec.title, 'Refined User-Facing Spec Title');
    assert.equal(patched.artifact.planHash, origHash, 'Spec-only patch must preserve technical planHash');
    assert.equal(brainCalls.length, 1, 'Spec-only patch must not wake Brain');
    verifyTechnicalPlanIntegrity(patched.artifact);

    // 4. Tamper with technical `plan` on disk -> executeBrainPlan MUST reject with ERR_PLAN_TAMPERED!
    const planJsonPath = join(homePath, 'plans', `${created.artifact.planId}.json`);
    const tampered = JSON.parse(readFileSync(planJsonPath, 'utf8'));
    tampered.plan.steps.push('SNEAKY MOUTH MUTATION');
    writeFileSync(planJsonPath, JSON.stringify(tampered, null, 2));

    await assert.rejects(
      () => node.executeBrainPlan({ planId: created.artifact.planId }),
      (err) => err?.code === 'ERR_PLAN_TAMPERED' && err?.statusCode === 409,
    );
    assert.equal(brainCalls.length, 1, 'Tampered plan rejection must happen deterministically in Layer 0');

    // Restore untampered file and test Brain delta revision (`revision + 1`, reused planningSessionId)
    writeFileSync(planJsonPath, JSON.stringify(patched.artifact, null, 2));
    const revised = await node.reviseBrainPlan({
      planId: created.artifact.planId,
      revisionRequest: 'Also guard against HEAD drift before reusing warm task',
    });
    assert.equal(brainCalls.length, 2);
    assert.equal(brainCalls[1].mode, 'plan');
    assert.equal(brainCalls[1].sandbox, true);
    assert.equal(brainCalls[1].externalConvId, 'conv_brain_plan_1', 'Delta revision must reuse Brain planningSessionId');
    assert.ok(
      estimateTokenCount(brainCalls[1].prompt) <= 600,
      `Brain revisePlan (--resume) exceeded 600t ceiling: got ${estimateTokenCount(brainCalls[1].prompt)}`,
    );
    assert.equal(revised.artifact.revision, 2);
    assert.notEqual(revised.artifact.planHash, origHash, 'Brain delta revision must recompute planHash');
    // Case Law hit count MUST NOT double-increment on delta revision!
    const clAfterRevise = node.listCaseLaw({ scope: 'tailagent' }).find((r) => r.id === cl.id);
    assert.equal(clAfterRevise.hits, 1, 'Case Law must count once per distinct planId');

    // 5. Execute initial plan -> dispatches real HandRunner via BrainScheduler with ZERO extra Brain calls!
    const handCountBeforeExec = handCalls.length;
    const exec1 = await node.executeBrainPlan({ planId: revised.artifact.planId });
    assert.equal(brainCalls.length, 2, 'Deterministic execution must make ZERO extra Brain calls');
    assert.equal(handCalls.length, handCountBeforeExec + 1, 'executeBrainPlan must dispatch real HandRunner');
    assert.equal(exec1.placementOutcome, 'created_task');
    assert.equal(exec1.planHash, revised.artifact.planHash);

    // Verify raw [TAILAGENT_STATUS ...] markers were stripped before writing hand_sessions.lastSummary!
    const sessionsAfterExec1 = node.listHandSessions();
    assert.ok(sessionsAfterExec1.length >= 1);
    for (const hs of sessionsAfterExec1) {
      assert.equal((hs.lastSummary ?? '').includes('[TAILAGENT_'), false, `Marker leaked into lastSummary: ${hs.lastSummary}`);
    }

    // 6. Create a second plan whose Brain pre-resolves placement.action = 'reuse' on exec1.taskId (idle, same HEAD)
    nextBrainPlacement = {
      action: 'reuse',
      taskId: exec1.taskId,
      reason: `Reuse warm idle task ${exec1.taskId}`,
    };
    const planReuse = await node.createBrainPlan({
      roomId: room.roomId,
      envelope: {
        verbatimUserMessages: ['Follow-up adjustment on the same task'],
        targetWorkDir: realRepo,
      },
    });
    assert.equal(brainCalls.length, 3);
    assert.ok(planReuse.formattedMarkdown.includes(`复用已有 Task \`${exec1.taskId}\``));

    // Deterministic execution reuses idle taskId with ZERO extra Brain call and delta-only Hand --resume prompt (<= 400t)!
    const exec2 = await node.executeBrainPlan({ planId: planReuse.artifact.planId, mode: 'read' });
    assert.equal(brainCalls.length, 3, 'ZERO extra Brain call on deterministic reuse execution');
    assert.equal(exec2.placementOutcome, 'reused_task');
    assert.equal(exec2.taskId, exec1.taskId);
    assert.equal(exec2.reusedSession, true);
    const resumeHandCall = handCalls.at(-1);
    assert.ok(resumeHandCall.externalConvId, 'Expected resumed Hand externalConvId');
    assert.ok(
      estimateTokenCount(resumeHandCall.prompt) <= 400,
      `Hand --resume exceeded 400t ceiling: got ${estimateTokenCount(resumeHandCall.prompt)}`,
    );

    // 7. Fallback test A: git HEAD drifts after planning -> safely falls back to fresh Task!
    const planDrift = await node.createBrainPlan({
      roomId: room.roomId,
      envelope: {
        verbatimUserMessages: ['Another follow-up before commit drift'],
        targetWorkDir: realRepo,
      },
    });
    assert.equal(brainCalls.length, 4);
    commitRepoChange(realRepo, 'drift.txt', 'new commit\n', 'simulate head drift');

    const execDrift = await node.executeBrainPlan({ planId: planDrift.artifact.planId, mode: 'read' });
    assert.equal(brainCalls.length, 4, 'ZERO extra Brain call on HEAD-drift fallback');
    assert.equal(execDrift.placementOutcome, 'fallback_new_task');
    assert.notEqual(execDrift.taskId, exec1.taskId);
    assert.match(execDrift.auditNote ?? '', /HEAD drift/i);

    // 8. Fallback test B: pre-resolved target task is currently BUSY (writeLockHeld on write task exec1) -> safely falls back to fresh Task!
    node.acquireTaskWriteLock(exec1.taskId);
    nextBrainPlacement = {
      action: 'reuse',
      taskId: exec1.taskId,
      reason: `Reuse ${exec1.taskId}`,
    };
    const planBusy = await node.createBrainPlan({
      roomId: room.roomId,
      envelope: {
        verbatimUserMessages: ['Follow-up while target task becomes busy'],
        targetWorkDir: realRepo,
      },
    });
    assert.equal(brainCalls.length, 5);
    const execBusy = await node.executeBrainPlan({ planId: planBusy.artifact.planId, mode: 'read' });
    node.releaseTaskWriteLock(exec1.taskId);

    assert.equal(brainCalls.length, 5, 'ZERO extra Brain call on busy fallback');
    assert.equal(execBusy.placementOutcome, 'fallback_new_task');
    assert.notEqual(execBusy.taskId, exec1.taskId);
    assert.match(execBusy.auditNote ?? '', /busy/i);

    // 9. Verify consolidated Mouth tools (`ta_caselaw`, `ta_brain_plan`, `ta_plan_execute`, `ta_catalog`) via registerMouthTools
    const registeredTools = new Map();
    const disposeTools = registerMouthTools(
      {
        tools: {
          register(def) {
            registeredTools.set(def.name, def);
            return () => registeredTools.delete(def.name);
          },
        },
      },
      node,
    );
    try {
      assert.ok(registeredTools.has('ta_caselaw'));
      assert.ok(registeredTools.has('ta_brain_plan'));
      assert.ok(registeredTools.has('ta_plan_execute'));
      assert.ok(registeredTools.has('ta_catalog'));
      assert.ok(registeredTools.has('ta_hand_progress'));

      // Verify compact single-line JSON rendering (zero pretty-print indentation)
      const rendered = registeredTools.get('ta_caselaw').output.render({}, { a: 1, b: [2, 3] });
      assert.equal(rendered[0].text, '{"a":1,"b":[2,3]}');

      const toolCase = await registeredTools.get('ta_caselaw').execute({
        action: 'record',
        scope: 'tailagent',
        trigger: 'Tool registration test',
        wrongMove: 'Unbounded tool explosion',
        ruling: 'Keep Case Law CRUD unified in one bounded tool.',
        evidence: 'v0.8.4 test',
      });
      assert.equal(toolCase.scope, 'tailagent');

      const toolListed = await registeredTools.get('ta_caselaw').execute({
        action: 'list',
        scope: 'tailagent',
      });
      assert.ok(toolListed.cases.some((c) => c.id === toolCase.id));

      const toolPromoted = await registeredTools.get('ta_caselaw').execute({
        action: 'set_status',
        id: toolCase.id,
        status: 'promoted',
      });
      assert.equal(toolPromoted.st, 'promoted');

      // Verify paged ta_catalog(read) reads full >3,000-char skill without silent truncation
      const bigBody = 'A'.repeat(2500) + 'MIDDLE_MARKER' + 'B'.repeat(2500);
      mkdirSync(join(homePath, 'skills', 'big-skill'), { recursive: true });
      writeFileSync(join(homePath, 'skills', 'big-skill', 'SKILL.md'), `---\nname: big-skill\ndescription: Large test skill\n---\n${bigBody}`);
      const page1 = await registeredTools.get('ta_catalog').execute({ action: 'read', kind: 'skill', slug: 'big-skill', offset: 0, limitChars: 3000 });
      assert.ok(page1.nextOffset > 0);
      const page2 = await registeredTools.get('ta_catalog').execute({ action: 'read', kind: 'skill', slug: 'big-skill', offset: page1.nextOffset, limitChars: 3000 });
      assert.equal(page2.nextOffset, undefined);
      assert.ok((page1.text + page2.text).includes('MIDDLE_MARKER'));

      const toolPlan = await registeredTools.get('ta_brain_plan').execute({
        action: 'create',
        roomId: room.roomId,
        verbatimUserMessages: ['Execute via Mouth tool pipeline'],
        targetWorkDir: realRepo,
      });
      assert.ok(toolPlan.planId.startsWith('pln_'));
      assert.ok(toolPlan.cardMd.includes('```ui-card'));

      const toolExec = await registeredTools.get('ta_plan_execute').execute({
        planId: toolPlan.planId,
        mode: 'read',
      });
      assert.equal(toolExec.planId, toolPlan.planId);
      assert.ok(toolExec.taskId);
    } finally {
      disposeTools();
    }
  } finally {
    await node.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('Wave 4 gates: self-echo fix, folded Hand summary, branch slug dedup, stale lease recovery, Case Law dedupKey, and loopback ToolKernelServer MCP/call role gating', async () => {
  // 1. Branch slug never doubles prefix
  assert.equal(deriveBranchName('bug-fix', 'fix-sqlite-busy-abc123'), 'fix/sqlite-busy-abc123');
  assert.equal(deriveBranchName('feature', 'feat-dark-mode-abc123'), 'feat/dark-mode-abc123');
  assert.equal(deriveBranchName('refactoring', 'refactor-core-abc123'), 'refactor/core-abc123');

  // 2. Restart recovers orphaned busy lease in local_task_pool
  const dataDir = tempDir('ta-w4-gate-');
  const repoDir = tempDir('ta-w4-repo-');
  initGitRepo(repoDir);
  const realRepo = realpathSync(repoDir);

  let wakeDeltas = [];
  const node1 = new TailAgentNode({
    dataDir,
    displayName: 'studio',
    agentHandle: 'studio',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
    handRunner: {
      kind: 'agy',
      async runTurn() {
        return { status: 'completed', replyText: 'ok', exitCode: 0, durationMs: 1 };
      },
      async stop() {},
    },
  });

  try {
    await node1.start();
    const room = node1.createRoom({ name: 'Wave 4 Room', peerIds: [] });
    const agent = room.members.find((m) => m.kind === 'agent');
    node1.setAgentWakeHandler(async (req) => {
      wakeDeltas.push(req.deltaMessages);
    });

    // Self-echo check: Mouth posts its own reply -> next human message delta must NOT contain Mouth's reply!
    const h1 = await node1.sendHumanMessage(room.roomId, '@studio first ping');
    await new Promise((r) => setTimeout(r, 30));
    await node1.rooms.sendAgentMessage({
      roomId: room.roomId,
      content: 'SELF_ECHO_SENTINEL_REPLY',
      chainId: h1.chainId,
      hop: 1,
    });
    await node1.sendHumanMessage(room.roomId, '@studio second ping');
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(wakeDeltas.length >= 2);
    const secondDeltaText = wakeDeltas[1].map((m) => m.content).join('\n');
    assert.equal(secondDeltaText.includes('SELF_ECHO_SENTINEL_REPLY'), false, 'Mouth own reply must never echo back');

    // Folded Hand execution summary inside formatWakePrompt
    const foldedPrompt = formatWakePrompt({
      room,
      targetAgent: agent,
      triggerMessage: h1,
      deltaMessages: [
        {
          ...h1,
          senderKind: 'agent',
          content: '**Task Completed**: Fix SQLITE_BUSY bug\n- Workspace: `worktree` · Branch: `fix/sqlite-busy`\n- Long wall of text repeated here '.repeat(4),
        },
        h1,
      ],
      hop: 0,
      maxHops: 6,
      chainId: h1.chainId,
      signal: new AbortController().signal,
    });
    assert.ok(foldedPrompt.includes('Task Completed: Fix SQLITE_BUSY bug'));
    assert.ok(foldedPrompt.includes('call ta_task get/diff for details'));
    assert.equal(foldedPrompt.includes('Long wall of text repeated here'), false);

    // Seed Case Law & verify dedupKey prevents double-counting
    const home = node1.getHomeWorkspacePath();
    const cl = node1.recordCaseLaw({
      scope: 'global',
      trigger: 'sqlite busy timeout migration',
      wrongMove: 'skip busy_timeout pragma',
      ruling: 'always configure busy_timeout',
      evidence: 'w4-test',
    });
    retrieveCaseLaw({ homePath: home, query: 'sqlite busy timeout', incrementHits: true, dedupKey: 'pln_dedup1' });
    retrieveCaseLaw({ homePath: home, query: 'sqlite busy timeout', incrementHits: true, dedupKey: 'pln_dedup1' });
    assert.equal(node1.listCaseLaw({ scope: 'global' }).find((c) => c.id === cl.id).hits, 1);
    retrieveCaseLaw({ homePath: home, query: 'sqlite busy timeout', incrementHits: true, dedupKey: 'pln_dedup2' });
    assert.equal(node1.listCaseLaw({ scope: 'global' }).find((c) => c.id === cl.id).hits, 2);

    // Loopback ToolKernelServer /mcp + /call role gating + ta_hand_progress live update
    const reg = await node1.registerProject({ path: realRepo, name: 'w4-repo' });
    await node1.bindWorkspaceToRoom({ roomId: room.roomId, workspaceId: reg.matchedWorkspace.workspaceId });
    const draft = node1.createTaskDraft({
      roomId: room.roomId,
      workspaceId: reg.matchedWorkspace.workspaceId,
      title: 'MCP Progress Task',
      playbookName: 'feature',
      specMarkdown: '## Goal\nVerify ta_hand_progress',
    });

    const srv = new ToolKernelServer({ kernel: node1.toolKernel, dataDir });
    await srv.start();
    try {
      const roHandle = srv.mintHandle({ role: 'brain-ro', roomId: room.roomId });
      const rwHandle = srv.mintHandle({ role: 'hand-rw', roomId: room.roomId, taskId: draft.task.taskId });

      // Unauthorized call rejected
      const unauth = await fetch(`${srv.url}/call`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool: 'ta_workspace', args: { action: 'list' } }),
      });
      assert.equal(unauth.status, 401);

      // brain-ro MCP tools/list excludes ta_plan_execute
      const listRes = await fetch(`${srv.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${roHandle.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      const listJson = await listRes.json();
      const roNames = listJson.result.tools.map((t) => t.name);
      assert.ok(roNames.includes('ta_catalog'));
      assert.equal(roNames.includes('ta_plan_execute'), false);

      // hand-rw calls ta_hand_progress -> updates live task statusSummary & adds step
      const progRes = await fetch(`${srv.url}/call`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${rwHandle.token}` },
        body: JSON.stringify({
          tool: 'ta_hand_progress',
          args: { action: 'add_step', title: 'Run targeted unit tests', status: 'done' },
        }),
      });
      assert.equal(progRes.status, 200);
      const progJson = await progRes.json();
      assert.equal(progJson.ok, true);
      assert.equal(progJson.stepsDone, 1);

      roHandle.revoke();
      rwHandle.revoke();
    } finally {
      await srv.stop();
    }

    // Seed orphaned busy lease directly in SQLite and verify restart clears it!
    node1.storage.upsertLocalTaskPoolEntry({
      taskId: 'lt_orphan_busy',
      title: 'Orphaned busy task',
      workDir: realRepo,
      branch: 'main',
      mode: 'write',
      ownerPeerId: node1.peerId,
      workSession: {
        runner: 'agy-dir',
        externalSessionId: 'wsess_orphan',
        baseCommitSha: null,
        turnCount: 1,
        leaseState: 'busy',
        lastActiveAt: Date.now() - 60_000,
      },
      boardRoomIds: [],
      planSteps: [],
      lastSummary: '',
      createdAt: Date.now() - 60_000,
      updatedAt: Date.now() - 60_000,
    });
  } finally {
    await node1.stop();
  }

  const node2 = new TailAgentNode({
    dataDir,
    displayName: 'studio',
    agentHandle: 'studio',
    peerHost: '127.0.0.1',
    peerPort: 0,
    advertisedHosts: ['127.0.0.1'],
    enableMdns: false,
    enableTailnet: false,
  });
  try {
    await node2.start();
    const recovered = node2.taskLookup({ taskId: 'lt_orphan_busy' });
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].leaseState, 'idle', 'Restart must reconcile orphaned busy leases back to idle');
  } finally {
    await node2.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});
