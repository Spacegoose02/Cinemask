import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { API_KEY_HEADER, scopeAllows } from '../auth/apikeys.js';
import { callTool, needsConfirm, TOOLS_BY_NAME, type AssistantTool } from '../assistant/tools.js';
import { toolsFor } from '../assistant/service.js';
import { audit } from '../audit/log.js';
import { forbidden, unauthorized } from '../lib/errors.js';

/**
 * Cinemask as an MCP server, so Claude Desktop, Claude Code and other AI assistants can use it.
 *
 * It serves Buster's tools (assistant/tools.ts) over Streamable HTTP at /api/mcp, signed in with an
 * API key. Each tool call is passed on to the route it wraps with that same key, so everything that
 * limits a key applies there too: its owner's role (or the lower role the key was limited to),
 * read-only, the parts of the app it may use, and the routes keys can never reach. tools/list only
 * offers the tools that would pass those checks. The server keeps no state between requests.
 *
 * Both protocol eras are spoken: 2026-07-28 (every request carries its version in _meta, with
 * server/discover) and the initialize-based 2025 versions most clients still use.
 */

const MODERN = ['2026-07-28'];
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SUPPORTED = [...MODERN, ...LEGACY];
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

type Id = string | number | null;
interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: Record<string, unknown>;
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly status = 200,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

const header = (req: FastifyRequest, name: string) => {
  const v = req.headers[name];
  return typeof v === 'string' ? v : undefined;
};

/** Mcp-Name may be sent as =?base64?…?= when the name isn't plain ASCII. */
function decodeHeaderValue(v: string): string {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(v);
  return m ? Buffer.from(m[1]!, 'base64').toString('utf8') : v;
}

/** What tools/list says about a tool, including hints the client uses to decide when to ask the person. */
function describe(t: AssistantTool) {
  const writes = needsConfirm(t);
  return {
    name: t.name,
    title: t.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
    description: t.description,
    inputSchema: t.parameters,
    annotations: {
      readOnlyHint: !writes,
      destructiveHint: writes && /delete/.test(t.name),
      idempotentHint: !writes,
      openWorldHint: false,
    },
  };
}

export async function mcpRoutes(app: FastifyInstance) {
  const ctx = app.ctx;
  const serverInfo = { name: 'cinemask', title: 'Cinemask', version: ctx.config.version };

  /** The tools this key could actually use: its role, read-only or not, and its parts of the app. */
  const toolsForKey = (req: FastifyRequest): AssistantTool[] => {
    const key = req.apiKey!;
    return toolsFor(app, req.user!).filter((t) => {
      const route = app.apiRoutes.find((r) => r.method === t.route.method && r.url === t.route.url);
      if (!route?.apiKey) return false;
      if (key.access === 'read' && needsConfirm(t)) return false;
      return scopeAllows(key.scopes, t.route.url);
    });
  };

  const instructions = (req: FastifyRequest) => {
    const base = ctx.settings.get('general').baseUrl.replace(/\/$/, '');
    const key = req.apiKey!;
    return [
      "Cinemask is this family's self-hosted media manager for Plex and Jellyfin: the library, requests, movie nights and (for managers) downloads.",
      `You are acting for ${req.user!.displayName || req.user!.username} (role: ${req.user!.role}) through an API key${key.access === 'read' ? ' that is read-only' : ''}${key.scopes ? `, limited to: ${key.scopes.join(', ')}` : ''}.`,
      'Look ids, statuses and file paths up with the tools; never guess them. Find a tmdbId with search_titles before using it elsewhere.',
      'Tools that change something (requests, imports, deletes, searches) act at once, so say what you are about to do before calling one.',
      base ? `Link titles as ${base}/movie/<tmdbId> or ${base}/tv/<tmdbId>.` : '',
      'If a tool answers 403, the key or the person is not allowed to do that; say so rather than trying another way.',
    ]
      .filter(Boolean)
      .join('\n');
  };

  /** Answers one JSON-RPC request. `modern` adds the 2026-07-28 result fields. */
  const handle = async (req: FastifyRequest, method: string, params: Record<string, unknown>, modern: boolean): Promise<Record<string, unknown>> => {
    const done = (result: Record<string, unknown>) => (modern ? { ...result, resultType: 'complete', _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo } } : result);
    const cacheable = modern ? { ttlMs: 0, cacheScope: 'private' } : {};
    switch (method) {
      case 'initialize': {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        return { protocolVersion: LEGACY.includes(asked) ? asked : LEGACY[0], capabilities: { tools: { listChanged: false } }, serverInfo, instructions: instructions(req) };
      }
      case 'server/discover':
        return done({ supportedVersions: SUPPORTED, capabilities: { tools: { listChanged: false } }, instructions: instructions(req), ...cacheable });
      case 'ping':
        return done({});
      case 'tools/list':
        return done({ tools: toolsForKey(req).map(describe), ...cacheable });
      case 'tools/call': {
        const name = params.name;
        const tool = typeof name === 'string' ? TOOLS_BY_NAME.get(name) : undefined;
        if (!tool || !toolsForKey(req).includes(tool)) throw new RpcError(INVALID_PARAMS, `Unknown tool: ${String(name)}`);
        const parsed = tool.input.safeParse(params.arguments ?? {});
        if (!parsed.success) {
          const detail = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
          return done({ content: [{ type: 'text', text: `Invalid input: ${detail}` }], isError: true });
        }
        // The same key, so the guard checks this call exactly as if the assistant had sent it directly.
        const direct = header(req, API_KEY_HEADER);
        const headers: Record<string, string> = direct ? { [API_KEY_HEADER]: direct } : { authorization: header(req, 'authorization')! };
        const r = await callTool(app, tool, parsed.data, { headers, ip: req.ip });
        return done({ content: [{ type: 'text', text: r.content }], isError: !r.ok });
      }
      case 'resources/list':
        return done({ resources: [], ...cacheable });
      case 'prompts/list':
        return done({ prompts: [], ...cacheable });
      default:
        throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`, modern ? 404 : 200);
    }
  };

  /** Works out which protocol version a request speaks, and checks the 2026-07-28 request headers. */
  const versionOf = (req: FastifyRequest, msg: RpcMessage, method: string): { modern: boolean } => {
    const meta = msg.params?._meta as Record<string, unknown> | undefined;
    const metaVersion = typeof meta?.[META_VERSION] === 'string' ? (meta[META_VERSION] as string) : undefined;
    const headerVersion = header(req, 'mcp-protocol-version');
    const requested = metaVersion ?? headerVersion;
    if (requested !== undefined && !SUPPORTED.includes(requested)) {
      throw new RpcError(UNSUPPORTED_VERSION, `Unsupported protocol version: ${requested}`, 400, { supported: SUPPORTED, requested });
    }
    if (!metaVersion || !MODERN.includes(metaVersion)) {
      if (headerVersion && MODERN.includes(headerVersion)) throw new RpcError(HEADER_MISMATCH, `Header mismatch: _meta.${META_VERSION} is missing`, 400);
      return { modern: false };
    }
    if (headerVersion !== metaVersion) throw new RpcError(HEADER_MISMATCH, 'Header mismatch: MCP-Protocol-Version does not match the request body', 400);
    if (header(req, 'mcp-method') !== method) throw new RpcError(HEADER_MISMATCH, 'Header mismatch: Mcp-Method does not match the request body', 400);
    if (method === 'tools/call') {
      const name = header(req, 'mcp-name');
      if (name === undefined || decodeHeaderValue(name) !== msg.params?.name) throw new RpcError(HEADER_MISMATCH, 'Header mismatch: Mcp-Name does not match the request body', 400);
    }
    return { modern: true };
  };

  const send = (reply: FastifyReply, status: number, id: Id, body: { result: unknown } | { error: { code: number; message: string; data?: unknown } }) =>
    reply.code(status).header('content-type', 'application/json').send({ jsonrpc: '2.0', id, ...body });

  /** Only API keys connect here (Buster covers the browser), and an admin can switch it off. */
  const checkAccess = (req: FastifyRequest) => {
    if (!req.apiKey) throw unauthorized('Connect with an API key from Account → API keys');
    if (!ctx.settings.get('auth').mcpEnabled) throw forbidden('An admin has turned off AI assistant access');
    // DNS rebinding protection: a browser page on another site can't talk to this endpoint.
    const origin = header(req, 'origin');
    if (origin) {
      let host = '';
      try {
        host = new URL(origin).host;
      } catch {
        /* unparseable: refused below */
      }
      if (host !== req.headers.host) throw forbidden('Origin not allowed');
    }
  };

  const config = { access: 'user', apiKey: true, keyLimitsInside: true, keysOnly: true } as const;

  app.post('/api/mcp', { config }, async (req, reply) => {
    checkAccess(req);
    const msg = req.body as RpcMessage | null;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return send(reply, 400, null, { error: { code: Array.isArray(msg) ? INVALID_REQUEST : PARSE_ERROR, message: 'Send one JSON-RPC message per request' } });
    }
    const method = typeof msg.method === 'string' ? msg.method : undefined;
    const isRequest = msg.id !== undefined && msg.id !== null;
    const id: Id = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null;
    if (msg.jsonrpc !== '2.0' || !method) {
      // A response from the client (we never send requests) or something else entirely.
      return send(reply, 400, id, { error: { code: INVALID_REQUEST, message: 'Invalid JSON-RPC request' } });
    }
    if (!isRequest) return reply.code(202).send(); // notifications (initialized, cancelled…) need nothing
    if (msg.params !== undefined && (typeof msg.params !== 'object' || msg.params === null || Array.isArray(msg.params))) {
      return send(reply, 200, id, { error: { code: INVALID_PARAMS, message: 'params must be an object' } });
    }
    try {
      const { modern } = versionOf(req, msg, method);
      const result = await handle(req, method, msg.params ?? {}, modern);
      // Changes are in the activity log under the route's own entry too; this one says an assistant did it.
      const called = method === 'tools/call' ? TOOLS_BY_NAME.get(String(msg.params?.name)) : undefined;
      if (called && needsConfirm(called)) {
        audit(ctx.db, req, 'mcp.tool_called', { target: String(msg.params?.name), details: { apiKey: req.apiKey!.name, ok: !(result as { isError?: boolean }).isError } });
      }
      return send(reply, 200, id, { result });
    } catch (e) {
      if (e instanceof RpcError) return send(reply, e.status, id, { error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } });
      throw e;
    }
  });

  // No standalone stream or sessions: GET and DELETE are 405, as the spec asks of a stateless server.
  for (const method of ['GET', 'DELETE'] as const) {
    app.route({ method, url: '/api/mcp', config, handler: async (req, reply) => {
      checkAccess(req);
      return reply.code(405).header('allow', 'POST').send({ error: 'Send JSON-RPC messages with POST' });
    } });
  }
}
