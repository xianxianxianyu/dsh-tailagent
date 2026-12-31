import { randomBytes } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { installModelSelection, type AgentHandle, type AgentSetup } from '@deepseek-ai/dsh-agent';
import { brandString } from '@deepseek-ai/dsh-brand';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionId } from '@deepseek-ai/dsh-session';
import {
  buildHandToolDenyList,
  isHandToolAllowed,
  type AgyTokenUsage,
  type DshHandExecutor,
} from '@tailagent/core';
import { classifySessionResumeError } from './session-errors.ts';

const HAND_SESSION_PREFIX = 'tailagent-hand-';

function makeDshHandSessionId(): string {
  return `${HAND_SESSION_PREFIX}${randomBytes(8).toString('base64url')}`;
}

function extractText(content: readonly { readonly type: string; readonly text?: string }[]): string {
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

/**
 * Cordis adapter connecting `DshHandRunner` to local in-process `ctx.agents`,
 * enabling nodes without `agy` installed (or configured with `handCli: 'dsh'`)
 * to execute tasks with the exact same `HandRunner` contract.
 */
export function createCordisDshHandExecutor(agentCtx: Context): DshHandExecutor {
  const activeHandles = new Map<string, AgentHandle>();

  return {
    async runTurn(request) {
      let convId = request.externalConvId?.trim() || makeDshHandSessionId();
      let sessionId = brandString<SessionId>(convId);

      const setup: AgentSetup = async (subCtx) => {
        try {
          if (typeof installModelSelection === 'function') {
            installModelSelection(subCtx);
          }
        } catch {
          // Optional helper under lightweight test mocks.
        }
        const tools = subCtx.get('tools') as
          | {
              getAll?: () => readonly { readonly name: string }[];
              setRoot?: (registry: {
                register: (def: { readonly name: string }) => () => void;
                include: (source: {
                  get: (name: string, scope?: unknown) => unknown;
                  getAll: (scope?: unknown) => readonly { readonly name: string }[];
                }) => () => void;
                get: (name: string, scope?: unknown) => unknown;
                getAll: (scope?: unknown) => readonly { readonly name: string }[];
              }) => (() => void) | void;
              restrict?: (filter: { readonly deny?: readonly string[] }) => (() => void) | void;
              guard?: (
                fn: (exec: { readonly name?: string; readonly tool?: { readonly name?: string } }) => { readonly reason: string } | string | undefined,
              ) => (() => void) | void;
            }
          | undefined;
        const isReadOnly = Boolean(request.readOnly);
        if (tools) {
          if (typeof tools.setRoot === 'function') {
            try {
              let upstream: {
                get: (name: string, scope?: unknown) => unknown;
                getAll: (scope?: unknown) => readonly { readonly name: string }[];
              } | undefined;
              tools.setRoot({
                register: () => () => {},
                include: (source) => {
                  upstream = source;
                  return () => {
                    if (upstream === source) upstream = undefined;
                  };
                },
                get: (name, scope) => (isHandToolAllowed(name, isReadOnly) ? upstream?.get(name, scope) : undefined),
                getAll: (scope) => (upstream ? upstream.getAll(scope).filter((t) => isHandToolAllowed(t.name, isReadOnly)) : []),
              });
            } catch {
              // Fall through to restrict() + guard() if a root is already installed on this scope.
            }
          }
          let inheritedNames: string[] | undefined;
          if (typeof tools.getAll === 'function') {
            try {
              inheritedNames = tools.getAll().map((t) => t.name);
            } catch {
              inheritedNames = undefined;
            }
          }
          if (typeof tools.restrict === 'function') {
            const fullDeny = buildHandToolDenyList(isReadOnly, inheritedNames);
            const effectiveDeny = inheritedNames
              ? fullDeny.filter((name) => inheritedNames!.includes(name))
              : fullDeny;
            if (effectiveDeny.length > 0) {
              tools.restrict({ deny: [...effectiveDeny] });
            }
          }
          if (typeof tools.guard === 'function') {
            tools.guard((exec) => {
              const toolName = typeof exec.name === 'string'
                ? exec.name
                : (typeof exec.tool?.name === 'string' ? exec.tool.name : '');
              if (!isHandToolAllowed(toolName, isReadOnly)) {
                return {
                  reason: isReadOnly
                    ? `Layer 0 Hand Read-Only Policy: "${toolName}" is blocked in hand-ro sessions.`
                    : `Layer 0 Hand Write Policy: "${toolName}" is blocked in hand-rw sessions (no admin/planning/room tools).`,
                };
              }
              return undefined;
            });
          }
        }
      };

      let handle: AgentHandle | undefined;
      if (request.externalConvId?.trim() && typeof agentCtx.agents.resume === 'function') {
        try {
          handle = await agentCtx.agents.resume({
            resumeSessionId: sessionId,
            setup,
          });
        } catch (err) {
          const kind = classifySessionResumeError(err);
          if (kind === 'already_owned') {
            const lockedConvId = convId;
            convId = makeDshHandSessionId();
            sessionId = brandString<SessionId>(convId);
            agentCtx.logger?.warn?.('TailAgent DshHand session is already owned; allocating fresh side session', {
              handSessionId: request.handSessionId,
              lockedConvId,
              nextConvId: convId,
              error: err instanceof Error ? err.message : String(err),
            });
          } else if (kind !== 'not_found') {
            throw err;
          }
        }
      }
      if (!handle) {
        handle = await agentCtx.agents.create({
          sessionId,
          meta: { cwd: request.workspacePath, origin: 'side' },
          setup,
        });
      }

      activeHandles.set(request.handSessionId, handle);
      request.onEvent({
        kind: 'init',
        externalConvId: convId,
        pid: process.pid,
        model: request.model,
        cwd: request.workspacePath,
      });
      let replyText = '';
      let aborted = false;
      let toolStepIdx = 0;
      const activeToolNames = new Map<string, string>();
      let accInputTokens = 0;
      let accOutputTokens = 0;
      let accThinkingTokens = 0;
      let accCacheReadTokens = 0;
      const extractUsageFromRecord = (raw: unknown): AgyTokenUsage | null => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const r = raw as Record<string, unknown>;
        const readNum = (...keys: string[]): number => {
          for (const k of keys) {
            const v = r[k];
            if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v);
          }
          return 0;
        };
        const inputTokens = readNum('inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens');
        const outputTokens = readNum('outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens');
        const thinkingTokens = readNum('thinkingTokens', 'thinking_tokens', 'reasoningTokens', 'reasoning_tokens');
        const cacheReadTokens = readNum('cacheReadTokens', 'cache_read_tokens', 'cachedTokens', 'cached_tokens', 'cacheReadInputTokens');
        if (inputTokens === 0 && outputTokens === 0 && thinkingTokens === 0 && cacheReadTokens === 0) return null;
        return {
          inputTokens,
          outputTokens,
          thinkingTokens,
          cacheReadTokens,
          totalTokens: readNum('totalTokens', 'total_tokens') || (inputTokens + outputTokens + thinkingTokens + cacheReadTokens),
        };
      };
      const summarizeToolArgs = (rawArgs: unknown): string | undefined => {
        if (typeof rawArgs === 'string') {
          const clean = rawArgs.replace(/\s+/g, ' ').trim();
          return clean ? (clean.length > 110 ? `${clean.slice(0, 109)}…` : clean) : undefined;
        }
        if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
          const rec = rawArgs as Record<string, unknown>;
          for (const key of ['command', 'CommandLine', 'path', 'Path', 'file_path', 'query']) {
            if (typeof rec[key] === 'string' && rec[key].trim()) {
              const clean = rec[key].replace(/\s+/g, ' ').trim();
              return clean.length > 110 ? `${clean.slice(0, 109)}…` : clean;
            }
          }
        }
        return undefined;
      };
      const onAbort = () => {
        aborted = true;
        try {
          handle?.agent.cancel({ kind: 'user' });
        } catch {
          // Ignore cancel race.
        }
      };
      request.signal.addEventListener('abort', onAbort, { once: true });

      try {
        request.onEvent({ kind: 'thinking' });
        const baselineTurn = agentCtx.agents.turnBoundaryOf?.(handle.agent.session)?.lastTurn ?? null;

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          let sawTurnStart = false;
          let expectedTurn: number | null = null;
          let unsub = () => {};
          const finish = (err?: unknown) => {
            if (settled) return;
            settled = true;
            unsub();
            if (err) reject(err);
            else resolve();
          };

          unsub = agentCtx.on('session/event', (session, event) => {
            if (String(session.id) !== convId) return;
            if (event.type === 'turn/start') {
              const turn = typeof event.data.turn === 'number' ? event.data.turn : null;
              if (!sawTurnStart && (baselineTurn === null || (turn !== null && turn > baselineTurn))) {
                sawTurnStart = true;
                expectedTurn = turn;
              }
              return;
            }
            if (!sawTurnStart) return;
            const eventTurn =
              typeof (event.data as { readonly turn?: unknown } | undefined)?.turn === 'number'
                ? (event.data as { readonly turn: number }).turn
                : null;
            if (expectedTurn !== null && eventTurn !== null && eventTurn !== expectedTurn) return;

            if (event.type === 'step/start') {
              request.onEvent({ kind: 'thinking' });
              return;
            }
            if (event.type === 'tool/call') {
              toolStepIdx += 1;
              const toolName = typeof event.data.name === 'string' ? event.data.name.trim() || 'tool' : 'tool';
              const callId = typeof event.data.callId === 'string' ? event.data.callId : undefined;
              if (callId) activeToolNames.set(callId, toolName);
              const detail = summarizeToolArgs(event.data.arguments);
              request.onEvent({
                kind: 'tool_call',
                stepIndex: toolStepIdx,
                toolName,
                ...(detail !== undefined ? { detail } : {}),
              });
              return;
            }
            if (event.type === 'tool/result') {
              const rawToolCallId = event.data.message && typeof event.data.message === 'object' && 'toolCallId' in event.data.message
                ? event.data.message.toolCallId
                : undefined;
              const toolCallId = typeof rawToolCallId === 'string' ? rawToolCallId : undefined;
              const toolName = (toolCallId ? activeToolNames.get(toolCallId) : undefined) ?? 'tool';
              if (toolCallId) activeToolNames.delete(toolCallId);
              const rawIsError = event.data.message && typeof event.data.message === 'object' && 'isError' in event.data.message
                ? event.data.message.isError
                : false;
              const isErr = Boolean(rawIsError) || Boolean(event.data.error);
              const errMsg = event.data.error
                ? (event.data.error instanceof Error ? event.data.error.message : String(event.data.error))
                : undefined;
              request.onEvent({
                kind: 'tool_result',
                stepIndex: Math.max(1, toolStepIdx),
                toolName,
                ok: !isErr,
                ...(errMsg ? { errorMessage: errMsg } : {}),
              });
              return;
            }
            if (event.type === 'assistant/message') {
              const msgObj = event.data.message as unknown as Record<string, unknown>;
              const usage = extractUsageFromRecord(msgObj.usage ?? (event.data as unknown as Record<string, unknown>).usage);
              if (usage) {
                accInputTokens += usage.inputTokens;
                accOutputTokens += usage.outputTokens;
                accThinkingTokens += usage.thinkingTokens;
                accCacheReadTokens += usage.cacheReadTokens;
                request.onEvent({ kind: 'thinking', usage });
              }
              const txt = extractText(event.data.message.content).trim();
              if (txt) {
                replyText = txt;
                request.onEvent({ kind: 'text_delta', stepIndex: 1, text: txt });
              }
              return;
            }
            if (event.type === 'turn/end') {
              const turnUsage = extractUsageFromRecord((event.data as unknown as Record<string, unknown>).usage);
              if (turnUsage) {
                accInputTokens = Math.max(accInputTokens, turnUsage.inputTokens);
                accOutputTokens = Math.max(accOutputTokens, turnUsage.outputTokens);
                accThinkingTokens = Math.max(accThinkingTokens, turnUsage.thinkingTokens);
                accCacheReadTokens = Math.max(accCacheReadTokens, turnUsage.cacheReadTokens);
              }
              if (event.data.reason.kind === 'error') {
                finish(new Error(event.data.reason.error?.message || 'DSH Hand model error'));
                return;
              }
              finish();
            }
          });

          if (aborted) {
            finish();
            return;
          }

          const message = createUserMessage({
            content: [{ type: 'text', text: request.prompt }],
            source: { kind: 'user' },
          });
          try {
            handle!.agent.followup(message);
          } catch (err) {
            finish(err);
          }
        });

        if (aborted) {
          return { status: 'stopped', externalConvId: convId, replyText };
        }
        const totalUsage: AgyTokenUsage | undefined =
          accInputTokens + accOutputTokens + accThinkingTokens + accCacheReadTokens > 0
            ? {
                inputTokens: accInputTokens,
                outputTokens: accOutputTokens,
                thinkingTokens: accThinkingTokens,
                cacheReadTokens: accCacheReadTokens,
                totalTokens: accInputTokens + accOutputTokens + accThinkingTokens + accCacheReadTokens,
              }
            : undefined;
        request.onEvent({
          kind: 'result',
          status: 'SUCCESS',
          response: replyText,
          numTurns: 1,
          ...(totalUsage ? { usage: totalUsage } : {}),
        });
        return {
          status: 'completed',
          externalConvId: convId,
          replyText,
          numTurns: 1,
          ...(totalUsage ? { usage: totalUsage } : {}),
        };
      } catch (err) {
        if (aborted) {
          return { status: 'stopped', externalConvId: convId, replyText };
        }
        return {
          status: 'error',
          externalConvId: convId,
          replyText,
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      } finally {
        request.signal.removeEventListener('abort', onAbort);
        if (handle) {
          await handle.dispose().catch(() => {});
        }
        if (activeHandles.get(request.handSessionId) === handle) {
          activeHandles.delete(request.handSessionId);
        }
      }
    },

    async stop(handSessionId) {
      const handle = activeHandles.get(handSessionId);
      if (handle) {
        try {
          handle.agent.cancel({ kind: 'user' });
        } catch {
          // Ignore cancel error.
        }
      }
    },

    async dispose() {
      const handles = [...activeHandles.values()];
      activeHandles.clear();
      await Promise.allSettled(handles.map((h) => h.dispose()));
    },
  };
}
