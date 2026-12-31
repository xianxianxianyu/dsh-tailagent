import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { isRecord, TailAgentError, type RoomId, type TaskId } from './types.ts';

export type TailAgentToolRole = 'mouth' | 'brain-ro' | 'hand-ro' | 'hand-rw';

export interface TailAgentToolCallContext {
  readonly role: TailAgentToolRole;
  readonly roomId?: RoomId;
  readonly taskId?: TaskId;
  readonly planId?: string;
}

export interface TailAgentToolSchemaProp {
  readonly type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';
  readonly description: string;
  readonly enum?: readonly string[];
  readonly items?: { readonly type: string };
}

export interface TailAgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly roles: readonly TailAgentToolRole[];
  readonly parameters: Readonly<Record<string, TailAgentToolSchemaProp>>;
  readonly required?: readonly string[];
  readonly maxBytes: number;
  execute(args: Readonly<Record<string, unknown>>, ctx: TailAgentToolCallContext): Promise<unknown> | unknown;
}

export interface BoundedJsonResult {
  readonly json: string;
  readonly value: unknown;
  readonly bytes: number;
  readonly truncated: boolean;
}

function truncateStringsDeep(value: unknown, maxStrLen: number): unknown {
  if (typeof value === 'string') {
    return value.length > maxStrLen ? `${value.slice(0, Math.max(16, maxStrLen - 1))}…` : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => truncateStringsDeep(item, maxStrLen));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = truncateStringsDeep(v, maxStrLen);
      }
    }
    return out;
  }
  return value;
}

/**
 * Serializes any tool output as compact single-line JSON (zero pretty indentation)
 * strictly bounded by `maxBytes`.
 */
export function compactBoundJson(raw: unknown, maxBytes: number): BoundedJsonResult {
  const safeRaw = raw === undefined ? {} : raw;
  let json = JSON.stringify(safeRaw);
  let bytes = Buffer.byteLength(json, 'utf8');
  if (bytes <= maxBytes) {
    return { json, value: JSON.parse(json), bytes, truncated: false };
  }

  for (const strCap of [1200, 600, 320, 160, 80]) {
    const shrunk = truncateStringsDeep(safeRaw, strCap);
    const tagged = isRecord(shrunk) ? { ...shrunk, trunc: true } : { data: shrunk, trunc: true };
    json = JSON.stringify(tagged);
    bytes = Buffer.byteLength(json, 'utf8');
    if (bytes <= maxBytes) {
      return { json, value: JSON.parse(json), bytes, truncated: true };
    }
  }

  const head = json.slice(0, Math.max(64, maxBytes - 48));
  const fallbackObj = { trunc: true, preview: head };
  const finalJson = JSON.stringify(fallbackObj);
  return {
    json: finalJson,
    value: fallbackObj,
    bytes: Buffer.byteLength(finalJson, 'utf8'),
    truncated: true,
  };
}

export class TailAgentToolKernel {
  private readonly tools = new Map<string, TailAgentToolDefinition>();

  register(def: TailAgentToolDefinition): void {
    this.tools.set(def.name, def);
  }

  list(role?: TailAgentToolRole): readonly TailAgentToolDefinition[] {
    const all = [...this.tools.values()];
    if (!role) return all;
    return all.filter((tool) => tool.roles.includes(role));
  }

  get(name: string): TailAgentToolDefinition | undefined {
    return this.tools.get(name);
  }

  async call(
    name: string,
    args: unknown,
    ctx: TailAgentToolCallContext,
  ): Promise<BoundedJsonResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new TailAgentError('TOOL_NOT_FOUND', `Unknown TailAgent tool: ${name}`, 404);
    }
    if (!tool.roles.includes(ctx.role)) {
      throw new TailAgentError(
        'TOOL_FORBIDDEN',
        `Tool "${name}" is not allowed for role "${ctx.role}"`,
        403,
      );
    }
    const cleanArgs: Record<string, unknown> = isRecord(args) ? args : {};
    const rawResult = await tool.execute(cleanArgs, ctx);
    return compactBoundJson(rawResult, tool.maxBytes);
  }
}

const TAILAGENT_CTL_SCRIPT = `#!/usr/bin/env node
const url = process.env.TAILAGENT_CTL_URL;
const token = process.env.TAILAGENT_CTL_TOKEN;
const [tool, rawArgs] = process.argv.slice(2);
if (!url || !token || !tool) {
  console.error('Usage: tailagent-ctl <tool_name> [json_args]');
  process.exit(2);
}
let args = {};
if (rawArgs && rawArgs.trim()) {
  try {
    args = JSON.parse(rawArgs);
  } catch (err) {
    console.error('Invalid JSON args:', err.message);
    process.exit(2);
  }
}
const res = await fetch(url.replace(/\\/+$/, '') + '/call', {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'authorization': 'Bearer ' + token,
  },
  body: JSON.stringify({ tool, args }),
});
const text = await res.text();
process.stdout.write(text + '\\n');
process.exit(res.ok ? 0 : 1);
`;

function toJsonSchema(def: TailAgentToolDefinition): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(def.parameters)) {
    properties[key] = {
      type: prop.type,
      description: prop.description,
      ...(prop.enum ? { enum: [...prop.enum] } : {}),
      ...(prop.items ? { items: prop.items } : {}),
    };
  }
  return {
    type: 'object',
    properties,
    ...(def.required && def.required.length > 0 ? { required: [...def.required] } : {}),
    additionalProperties: false,
  };
}

function readBodyText(req: IncomingMessage, maxBytes = 256 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        reject(new TailAgentError('PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function writeJson(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function tokensEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.byteLength !== bb.byteLength) return false;
  return timingSafeEqual(ab, bb);
}

export interface ToolKernelHandle {
  readonly url: string;
  readonly token: string;
  readonly ctlBinPath: string;
  readonly env: Readonly<Record<string, string>>;
  revoke(): void;
}

/**
 * Ephemeral loopback-only (`127.0.0.1:0`) server exposing `TailAgentToolKernel` to
 * external subprocesses (`agy`, `claude`, `codex`) via:
 * - `POST /mcp` (Streamable HTTP MCP JSON-RPC 2.0 scoped by role token)
 * - `POST /call` (compact single-line JSON RPC used by `<dataDir>/bin/tailagent-ctl.mjs`)
 */
export class ToolKernelServer {
  private readonly kernel: TailAgentToolKernel;
  private readonly dataDir: string;
  private readonly tokens = new Map<string, TailAgentToolCallContext>();
  private server: Server | null = null;
  private baseUrl: string | null = null;
  private ctlBinPath: string | null = null;

  constructor(options: { readonly kernel: TailAgentToolKernel; readonly dataDir: string }) {
    this.kernel = options.kernel;
    this.dataDir = options.dataDir;
  }

  get url(): string | null {
    return this.baseUrl;
  }

  get helperPath(): string | null {
    return this.ctlBinPath;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const binDir = join(this.dataDir, 'bin');
    mkdirSync(binDir, { recursive: true, mode: 0o700 });
    const ctlPath = join(binDir, 'tailagent-ctl.mjs');
    writeFileSync(ctlPath, TAILAGENT_CTL_SCRIPT, { encoding: 'utf8', mode: 0o700 });
    chmodSync(ctlPath, 0o700);
    this.ctlBinPath = ctlPath;

    const server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      server.close();
      throw new Error('Failed to bind ToolKernelServer on loopback port');
    }
    this.server = server;
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  async stop(): Promise<void> {
    this.tokens.clear();
    const srv = this.server;
    this.server = null;
    this.baseUrl = null;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  mintHandle(ctx: TailAgentToolCallContext): ToolKernelHandle | null {
    if (!this.baseUrl || !this.ctlBinPath) return null;
    const token = randomBytes(24).toString('base64url');
    this.tokens.set(token, ctx);
    const url = this.baseUrl;
    const ctlBinPath = this.ctlBinPath;
    return {
      url,
      token,
      ctlBinPath,
      env: {
        TAILAGENT_CTL_URL: url,
        TAILAGENT_CTL_TOKEN: token,
        TAILAGENT_CTL_BIN: ctlBinPath,
      },
      revoke: () => {
        this.tokens.delete(token);
      },
    };
  }

  private authenticate(req: IncomingMessage): TailAgentToolCallContext | null {
    const rawAuth = req.headers.authorization;
    if (typeof rawAuth !== 'string' || !rawAuth.startsWith('Bearer ')) {
      return null;
    }
    const candidate = rawAuth.slice('Bearer '.length).trim();
    if (!candidate) return null;
    for (const [stored, ctx] of this.tokens) {
      if (tokensEqual(stored, candidate)) {
        return ctx;
      }
    }
    return null;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (req.method !== 'POST') {
        writeJson(res, 405, JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
        return;
      }
      const ctx = this.authenticate(req);
      if (!ctx) {
        writeJson(res, 401, JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const bodyText = await readBodyText(req);
      const parsed: unknown = bodyText.trim() ? JSON.parse(bodyText) : {};
      const pathname = (req.url ?? '/').split('?')[0];

      if (pathname === '/call') {
        if (!isRecord(parsed) || typeof parsed.tool !== 'string') {
          writeJson(res, 400, JSON.stringify({ ok: false, error: 'tool name required' }));
          return;
        }
        const result = await this.kernel.call(parsed.tool, parsed.args, ctx);
        writeJson(res, 200, result.json);
        return;
      }

      if (pathname === '/mcp') {
        if (!isRecord(parsed)) {
          writeJson(res, 400, JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }));
          return;
        }
        const id = parsed.id ?? null;
        const method = typeof parsed.method === 'string' ? parsed.method : '';
        if (method === 'initialize') {
          writeJson(
            res,
            200,
            JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: {} },
                serverInfo: { name: 'tailagent-tool-kernel', version: '0.8.4' },
              },
            }),
          );
          return;
        }
        if (method === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
          return;
        }
        if (method === 'tools/list') {
          const tools = this.kernel.list(ctx.role).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: toJsonSchema(t),
          }));
          writeJson(res, 200, JSON.stringify({ jsonrpc: '2.0', id, result: { tools } }));
          return;
        }
        if (method === 'tools/call') {
          const params = isRecord(parsed.params) ? parsed.params : {};
          const toolName = typeof params.name === 'string' ? params.name : '';
          const toolArgs = params.arguments;
          try {
            const out = await this.kernel.call(toolName, toolArgs, ctx);
            writeJson(
              res,
              200,
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                result: {
                  content: [{ type: 'text', text: out.json }],
                  isError: false,
                },
              }),
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            writeJson(
              res,
              200,
              JSON.stringify({
                jsonrpc: '2.0',
                id,
                result: {
                  content: [{ type: 'text', text: JSON.stringify({ error: msg }) }],
                  isError: true,
                },
              }),
            );
          }
          return;
        }
        writeJson(
          res,
          200,
          JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }),
        );
        return;
      }

      writeJson(res, 404, JSON.stringify({ ok: false, error: 'Not Found' }));
    } catch (err) {
      if (err instanceof TailAgentError) {
        writeJson(res, err.statusCode, JSON.stringify({ ok: false, code: err.code, error: err.message }));
        return;
      }
      writeJson(res, 500, JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
  }
}
