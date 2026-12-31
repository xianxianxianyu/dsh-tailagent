import type { Context } from '@deepseek-ai/cordis';
import { HarnessError } from '@deepseek-ai/dsh-error';
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  isRoomId,
  TailAgentError,
  type RoomId,
  type TailAgentNode,
  type TailAgentToolRole,
  type TailAgentToolSchemaProp,
  type TaskId,
} from '@tailagent/core';

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

class MouthToolError extends HarnessError {
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, code, options);
  }
}

function rethrowMouthToolError(err: unknown): never {
  if (err instanceof TailAgentError) {
    throw new MouthToolError(err.code, err.message, { cause: err });
  }
  if (err instanceof HarnessError) {
    throw err;
  }
  throw new MouthToolError('TAILAGENT_ERROR', err instanceof Error ? err.message : String(err), {
    cause: err instanceof Error ? err : undefined,
  });
}

function extractWakeRoomId(sessionId: string | undefined): RoomId | undefined {
  if (!sessionId || !sessionId.startsWith('tailagent-')) return undefined;
  const body = sessionId.slice('tailagent-'.length).replace(/-e[1-9]\d*$/, '');
  return isRoomId(body) ? body : undefined;
}

function toDshParamSpec(prop: TailAgentToolSchemaProp, required: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: prop.type === 'object' ? 'json' : prop.type,
    description: prop.description,
    ...(required ? { required: true } : {}),
    ...(prop.enum ? { enum: [...prop.enum] } : {}),
    ...(prop.items ? { items: { type: prop.items.type === 'object' ? 'json' : prop.items.type } } : {}),
  };
  return out;
}

/**
 * Registers the consolidated compact `TailAgentToolKernel` tools (`ta_*`) onto DSH.
 * All outputs render as compact single-line JSON (zero pretty-print indentation) and are
 * role-gated by Layer 0 allowlists (`tailagent-mouth` for Mouth; `hand-ro`/`hand-rw` for DSH Hand).
 */
export function registerMouthTools(ctx: Context, node: TailAgentNode): () => void {
  const defs = node.toolKernel.list();
  const disposers = defs.map((def) => {
    const requiredSet = new Set(def.required ?? []);
    const parameters: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(def.parameters)) {
      parameters[key] = toDshParamSpec(prop, requiredSet.has(key));
    }

    return ctx.tools.register(
      defineTool({
        name: def.name,
        description: def.description,
        host: 'independent',
        parameters: parameters as Record<string, never>,
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        async execute(args, exec) {
          try {
            const callerSessionId = exec?.agent?.id ?? (typeof ctx.get === 'function' ? ctx.get('agents')?.currentInitiator()?.id : undefined);
            const roomId = extractWakeRoomId(callerSessionId);
            const isHandSession = typeof callerSessionId === 'string' && callerSessionId.startsWith('tailagent-hand-');
            const role: TailAgentToolRole = def.name === 'ta_hand_progress'
              ? 'hand-rw'
              : (isHandSession ? 'hand-rw' : 'mouth');
            const rawArgs = args as Readonly<Record<string, unknown>>;
            const bounded = await node.toolKernel.call(def.name, rawArgs, {
              role,
              ...(roomId ? { roomId } : {}),
              ...(isHandSession && typeof rawArgs.taskId === 'string'
                ? { taskId: rawArgs.taskId as TaskId }
                : {}),
            });
            return bounded.value as JsonValue;
          } catch (err) {
            rethrowMouthToolError(err);
          }
        },
      }),
    );
  });

  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}
