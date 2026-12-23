import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client, createUser, makeApp, setupOwner } from './helpers.js';
import { fakeFetch, tmdbRoutes } from './fakes.js';
import { ALWAYS_ALLOWED, SCOPE_AREAS, UNSCOPED } from '../src/server/auth/apikeys.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let owner: Client;
let kid: Client;
const keys: Record<string, string> = {};

const withKey = (key: string, method: string, url: string, body?: unknown) =>
  t.app.inject({ method: method as 'GET', url, payload: body as never, headers: { 'x-api-key': key } });

let nextId = 1;
/** A 2025-era (initialize-based) MCP request, the way most clients send them today. */
const rpc = (key: string, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  t.app.inject({ method: 'POST', url: '/api/mcp', payload: { jsonrpc: '2.0', id: nextId++, method, params }, headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream', ...headers } });

/** A 2026-07-28 request: version in _meta and mirrored into the headers. */
const modern = (key: string, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  rpc(key, method, { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } }, {
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
    ...(method === 'tools/call' ? { 'mcp-name': String(params.name) } : {}),
    ...headers,
  });

const toolNames = async (key: string) => ((await rpc(key, 'tools/list')).json().result.tools as { name: string }[]).map((x) => x.name);

beforeAll(async () => {
  t = await makeApp();
  owner = await setupOwner(t.app);
  const u = await createUser(owner, 'kid', 'user');
  kid = new Client(t.app);
  await kid.login('kid', u.password);
  const make = async (c: Client, name: string, body: Record<string, unknown>) => {
    const r = await c.req('POST', '/api/auth/api-keys', { name, ...body });
    expect(r.statusCode, `${name}: ${r.body}`).toBe(200);
    keys[name] = r.json().key;
  };
  await make(owner, 'owner-full', { access: 'full' });
  await make(owner, 'owner-as-user', { access: 'full', role: 'user' });
  await make(owner, 'owner-library', { access: 'full', scopes: ['library'] });
  await make(kid, 'kid-read', { access: 'read' });
  await make(kid, 'kid-full', { access: 'full' });
  await make(kid, 'kid-requests', { access: 'full', scopes: ['requests'] });
});
afterAll(async () => t.close());

describe('API keys limited to parts of the app', () => {
  it('cover every route keys can reach, so a new area is placed on purpose', () => {
    const known = new Set([...ALWAYS_ALLOWED, ...UNSCOPED, ...Object.values(SCOPE_AREAS).flat()]);
    const missing = t.app.apiRoutes.filter((r) => r.apiKey && !known.has(r.url.split('/')[2]!)).map((r) => r.url);
    expect(missing, 'Add these to SCOPE_AREAS or UNSCOPED in src/server/auth/apikeys.ts').toEqual([]);
  });

  it('reach only their parts, plus who they belong to', async () => {
    expect((await withKey(keys['owner-library']!, 'GET', '/api/library/recent')).statusCode).toBe(200);
    expect((await withKey(keys['owner-library']!, 'GET', '/api/auth/me')).statusCode).toBe(200);
    const refused = await withKey(keys['owner-library']!, 'GET', '/api/requests');
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe("This API key isn't allowed in this part of Cinemask");
    expect((await withKey(keys['owner-library']!, 'GET', '/api/downloads')).statusCode).toBe(403);
    expect((await withKey(keys['kid-requests']!, 'GET', '/api/requests')).statusCode).toBe(200);
    // Notification settings belong to no part, so only a key with no limits reaches them.
    expect((await withKey(keys['kid-requests']!, 'GET', '/api/notifications/me')).statusCode).toBe(403);
    expect((await withKey(keys['kid-full']!, 'GET', '/api/notifications/me')).statusCode).toBe(200);
  });

  it('can act with a lower role, never a higher one', async () => {
    expect((await withKey(keys['owner-full']!, 'GET', '/api/downloads')).statusCode).toBe(200);
    expect((await withKey(keys['owner-as-user']!, 'GET', '/api/downloads')).statusCode).toBe(403);
    expect((await withKey(keys['owner-as-user']!, 'GET', '/api/auth/me')).json().user.role).toBe('user');
    const r = await kid.req('POST', '/api/auth/api-keys', { name: 'sneaky', role: 'admin' });
    expect(r.statusCode).toBe(400);
    expect((await kid.req('POST', '/api/auth/api-keys', { name: 'none', scopes: [] })).statusCode).toBe(400);
    expect((await kid.req('POST', '/api/auth/api-keys', { name: 'bad', scopes: ['settings'] })).statusCode).toBe(400);
  });

  it('are listed with their limits', async () => {
    const listed = (await owner.req('GET', '/api/auth/api-keys')).json() as { name: string; scopes: string[] | null; role: string | null }[];
    expect(listed.find((k) => k.name === 'owner-library')).toMatchObject({ scopes: ['library'], role: null });
    expect(listed.find((k) => k.name === 'owner-as-user')).toMatchObject({ scopes: null, role: 'user' });
    expect(listed.find((k) => k.name === 'owner-full')).toMatchObject({ scopes: null, role: null });
  });
});

describe('MCP endpoint', () => {
  it('needs an API key; a browser session is not enough', async () => {
    expect((await t.app.inject({ method: 'POST', url: '/api/mcp', payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).statusCode).toBe(401);
    const viaSession = await kid.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(viaSession.statusCode).toBe(401);
    expect((await rpc('cmk_not-a-real-key-000000000000000000', 'tools/list')).statusCode).toBe(401);
  });

  it('speaks the initialize handshake of the 2025 versions', async () => {
    const init = await rpc(keys['kid-read']!, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.statusCode).toBe(200);
    expect(init.json().result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'cinemask' } });
    expect(init.json().result.instructions).toContain('read-only');
    expect((await rpc(keys['kid-read']!, 'initialize', { protocolVersion: '1999-01-01' })).json().result.protocolVersion).toBe('2025-11-25');
    const note = await t.app.inject({ method: 'POST', url: '/api/mcp', payload: { jsonrpc: '2.0', method: 'notifications/initialized' }, headers: { 'x-api-key': keys['kid-read']! } });
    expect(note.statusCode).toBe(202);
    expect((await rpc(keys['kid-read']!, 'ping')).json().result).toEqual({});
  });

  it("lists only the tools the key could use", async () => {
    const read = await toolNames(keys['kid-read']!);
    expect(read).toContain('search_titles');
    expect(read).toContain('list_requests');
    expect(read).not.toContain('request_title'); // read-only
    expect(read).not.toContain('list_downloads'); // kid is a user
    expect(await toolNames(keys['kid-full']!)).toContain('request_title');
    const requestsOnly = await toolNames(keys['kid-requests']!);
    expect(requestsOnly).toEqual(expect.arrayContaining(['list_requests', 'request_title']));
    expect(requestsOnly).not.toContain('search_titles');
    expect(await toolNames(keys['owner-full']!)).toContain('delete_importable_file');
    expect(await toolNames(keys['owner-as-user']!)).not.toContain('list_downloads');
    const described = (await rpc(keys['owner-full']!, 'tools/list')).json().result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean }; inputSchema: { type: string } }[];
    expect(described.find((x) => x.name === 'search_titles')).toMatchObject({ annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: { type: 'object' } });
    expect(described.find((x) => x.name === 'delete_importable_file')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it('runs tools through the API with the same key', async () => {
    const r = await rpc(keys['kid-read']!, 'tools/call', { name: 'list_requests', arguments: {} });
    expect(r.json().result).toMatchObject({ isError: false, content: [{ type: 'text', text: '[]' }] });
    // A read-only key can't call a tool that changes something, even by name.
    const write = await rpc(keys['kid-read']!, 'tools/call', { name: 'request_title', arguments: { kind: 'movie', tmdbId: 116149, title: 'Paddington' } });
    expect(write.json().error.code).toBe(-32602);
    // Nor a tool outside its parts of the app.
    expect((await rpc(keys['kid-requests']!, 'tools/call', { name: 'search_titles', arguments: { query: 'x' } })).json().error.code).toBe(-32602);
    const bad = await rpc(keys['kid-read']!, 'tools/call', { name: 'get_title', arguments: { kind: 'book', tmdbId: 1 } });
    expect(bad.json().result.isError).toBe(true);
    expect(bad.json().result.content[0].text).toMatch(/^Invalid input/);
  });

  it('makes changes as the key, and logs that an assistant did', async () => {
    fakeFetch(tmdbRoutes);
    await owner.req('PUT', '/api/settings/metadata', { tmdbApiKey: 'k' });
    const r = await rpc(keys['kid-full']!, 'tools/call', { name: 'request_title', arguments: { kind: 'movie', tmdbId: 116149, title: 'Paddington' } });
    expect(r.json().result.isError, r.body).toBe(false);
    const mine = (await kid.req('GET', '/api/requests')).json() as { tmdbId: number }[];
    expect(mine.map((x) => x.tmdbId)).toContain(116149);
    const log = (await owner.req('GET', '/api/audit')).json();
    expect(JSON.stringify(log)).toContain('request_title');
    vi.unstubAllGlobals();
  });

  it('speaks 2026-07-28: server/discover, _meta versions and header checks', async () => {
    const d = await modern(keys['kid-read']!, 'server/discover');
    expect(d.statusCode).toBe(200);
    expect(d.json().result).toMatchObject({ resultType: 'complete', supportedVersions: expect.arrayContaining(['2026-07-28', '2025-06-18']), ttlMs: 0, cacheScope: 'private' });
    expect(d.json().result._meta['io.modelcontextprotocol/serverInfo'].name).toBe('cinemask');
    const list = await modern(keys['kid-read']!, 'tools/list');
    expect(list.json().result).toMatchObject({ resultType: 'complete', cacheScope: 'private' });
    const call = await modern(keys['kid-read']!, 'tools/call', { name: 'list_requests', arguments: {} });
    expect(call.json().result).toMatchObject({ resultType: 'complete', isError: false });

    const mismatch = await modern(keys['kid-read']!, 'tools/call', { name: 'list_requests', arguments: {} }, { 'mcp-name': 'search_titles' });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.json().error.code).toBe(-32020);
    expect((await modern(keys['kid-read']!, 'tools/list', {}, { 'mcp-method': 'tools/call' })).json().error.code).toBe(-32020);
    expect((await modern(keys['kid-read']!, 'tools/list', {}, { 'mcp-protocol-version': '2025-06-18' })).statusCode).toBe(400);

    const future = await rpc(keys['kid-read']!, 'tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } }, { 'mcp-protocol-version': '2099-01-01' });
    expect(future.statusCode).toBe(400);
    expect(future.json().error).toMatchObject({ code: -32022, data: { requested: '2099-01-01', supported: expect.arrayContaining(['2026-07-28']) } });

    const unknown = await modern(keys['kid-read']!, 'resources/subscribe');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe(-32601);
  });

  it('refuses other sites, GET streams, batches, and works only while allowed', async () => {
    expect((await rpc(keys['kid-read']!, 'tools/list', {}, { origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/mcp', headers: { 'x-api-key': keys['kid-read']! } })).statusCode).toBe(405);
    const batch = await t.app.inject({ method: 'POST', url: '/api/mcp', payload: [{ jsonrpc: '2.0', id: 1, method: 'ping' }], headers: { 'x-api-key': keys['kid-read']! } });
    expect(batch.statusCode).toBe(400);
    await owner.req('PUT', '/api/settings/auth', { mcpEnabled: false });
    expect((await rpc(keys['kid-read']!, 'tools/list')).statusCode).toBe(403);
    await owner.req('PUT', '/api/settings/auth', { mcpEnabled: true });
    expect((await rpc(keys['kid-read']!, 'tools/list')).statusCode).toBe(200);
  });
});
