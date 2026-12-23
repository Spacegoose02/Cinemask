import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, createUser, makeApp, setupOwner } from './helpers.js';
import { fakeFetch, plexRoutes, tmdbRoutes } from './fakes.js';

const OLLAMA = 'http://ollama.local:11434';
const PADDINGTON = 116149;

let t: Awaited<ReturnType<typeof makeApp>>;
let owner: Client;
let kid: Client;
let sib: Client;
let manager: Client;
/** What the fake model says next, one entry per call; each call's request body is kept. */
let script: unknown[];
let seen: { messages: { role: string; content: string; tool_name?: string }[]; tools: { function: { name: string } }[] }[];

const say = (content: string) => ({ message: { role: 'assistant', content }, done_reason: 'stop' });
const call = (name: string, args: unknown) => ({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done_reason: 'stop' });

beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t.app);
  script = [];
  seen = [];
  fakeFetch({
    ...plexRoutes,
    ...tmdbRoutes,
    [`${OLLAMA}/api/chat`]: (_url, init) => {
      seen.push(JSON.parse(String(init?.body)));
      return script.shift() ?? say('(no more script)');
    },
  });
  await owner.req('PUT', '/api/settings/metadata', { tmdbApiKey: 'k' });
  for (const [name, role, set] of [
    ['kid', 'user', (c: Client) => (kid = c)],
    ['sib', 'user', (c: Client) => (sib = c)],
    ['mgr', 'manager', (c: Client) => (manager = c)],
  ] as const) {
    const u = await createUser(owner, name, role);
    const c = new Client(t.app);
    await c.login(name, u.password);
    set(c);
  }
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

const enable = (extra: Record<string, unknown> = {}) => owner.req('PUT', '/api/settings/assistant', { enabled: true, provider: 'ollama', ollamaUrl: OLLAMA, ...extra });

describe('assistant access', () => {
  it('is unavailable until an admin turns it on', async () => {
    expect((await kid.req('GET', '/api/assistant/status')).json()).toMatchObject({ name: 'Buster', available: false });
    expect((await kid.req('POST', '/api/assistant/chats', { text: 'hi' })).statusCode).toBe(403);
    await enable();
    expect((await kid.req('GET', '/api/assistant/status')).json()).toMatchObject({ available: true });
  });

  it('can be limited to managers', async () => {
    await enable({ minRole: 'manager' });
    expect((await kid.req('GET', '/api/assistant/status')).json()).toMatchObject({ available: false });
    expect((await kid.req('POST', '/api/assistant/chats', { text: 'hi' })).statusCode).toBe(403);
    script.push(say('Hello!'));
    expect((await manager.req('POST', '/api/assistant/chats', { text: 'hi' })).statusCode).toBe(200);
  });

  it("only offers the tools the person's role already allows", async () => {
    await enable();
    const names = async (c: Client) => (await c.req('GET', '/api/assistant/tools')).json().map((x: { name: string }) => x.name);
    const user = await names(kid);
    expect(user).toContain('request_title');
    // Everyone can get help choosing a movie night film; locking it in still checks host or manager on the route.
    expect(user).toEqual(expect.arrayContaining(['get_movie_night', 'add_to_movie_night_shortlist', 'choose_movie_night_film']));
    expect(user).not.toContain('list_downloads');
    expect(user).not.toContain('import_file');
    expect(await names(manager)).toEqual(expect.arrayContaining(['list_downloads', 'import_file', 'retry_import']));
    // The model is only told about those tools.
    script.push(say('Hi'));
    await kid.req('POST', '/api/assistant/chats', { text: 'hi' });
    expect(seen[0]!.tools.map((x) => x.function.name)).toEqual(user);
  });

  it("refuses a tool the person's role can't use, even if the model asks for it", async () => {
    await enable();
    script.push(call('list_downloads', {}), say('Sorry, I cannot see downloads.'));
    const chat = (await kid.req('POST', '/api/assistant/chats', { text: 'whats downloading' })).json();
    expect(chat.items.at(-1)).toMatchObject({ type: 'assistant', text: 'Sorry, I cannot see downloads.' });
    const toolMsg = seen[1]!.messages.find((m) => m.role === 'tool');
    expect(toolMsg).toMatchObject({ tool_name: 'list_downloads' });
    expect(toolMsg!.content).toMatch(/no tool called list_downloads/);
  });

  it('never sends the API key back to the browser', async () => {
    await owner.req('PUT', '/api/settings/assistant', { anthropicApiKey: 'sk-ant-secret-value' });
    const res = await owner.req('GET', '/api/settings/assistant');
    expect(res.body).not.toContain('sk-ant-secret-value');
    expect(res.json().secretsSet.anthropicApiKey).toBe(true);
  });
});

describe('assistant chats', () => {
  it('runs lookups by itself but waits for Confirm before making a request', async () => {
    await enable();
    script.push(call('get_title', { kind: 'movie', tmdbId: PADDINGTON }), call('request_title', { kind: 'movie', tmdbId: PADDINGTON, title: 'Paddington' }));
    const chat = (await kid.req('POST', '/api/assistant/chats', { text: 'request paddington' })).json();
    // The lookup ran as the person and its result went back to the model.
    expect(seen[1]!.messages.find((m) => m.role === 'tool')!.content).toContain('Paddington');
    // The request did not happen yet.
    expect(chat.waiting).toBe(true);
    const card = chat.items.find((i: { type: string }) => i.type === 'action');
    expect(card).toMatchObject({ summary: 'Request Paddington', status: 'waiting' });
    expect((await kid.req('GET', '/api/requests')).json()).toEqual([]);

    // Someone else can't see or confirm it.
    expect((await sib.req('GET', `/api/assistant/chats/${chat.id}`)).statusCode).toBe(404);
    expect((await sib.req('POST', `/api/assistant/chats/${chat.id}/actions/${card.id}`, { approve: true })).statusCode).toBe(404);

    script.push(say('Requested! 🐻'));
    const after = (await kid.req('POST', `/api/assistant/chats/${chat.id}/actions/${card.id}`, { approve: true })).json();
    expect(after.items.find((i: { type: string }) => i.type === 'action')).toMatchObject({ status: 'done' });
    expect(after.items.at(-1)).toMatchObject({ type: 'assistant', text: 'Requested! 🐻' });
    expect(after.waiting).toBe(false);
    const reqs = (await kid.req('GET', '/api/requests')).json();
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ tmdbId: PADDINGTON, kind: 'movie' });
    // Confirming twice does nothing more.
    expect((await kid.req('POST', `/api/assistant/chats/${chat.id}/actions/${card.id}`, { approve: true })).statusCode).toBe(502);
    expect((await kid.req('GET', '/api/requests')).json()).toHaveLength(1);
  });

  it('tells the model when an action is cancelled, or skipped by a new message', async () => {
    await enable();
    script.push(call('request_title', { kind: 'movie', tmdbId: PADDINGTON, title: 'Paddington' }));
    const chat = (await kid.req('POST', '/api/assistant/chats', { text: 'request paddington' })).json();
    const card = chat.items.find((i: { type: string }) => i.type === 'action');
    script.push(say('Okay, I left it.'));
    const after = (await kid.req('POST', `/api/assistant/chats/${chat.id}/actions/${card.id}`, { approve: false })).json();
    expect(after.items.find((i: { type: string }) => i.type === 'action')).toMatchObject({ status: 'cancelled' });
    expect(seen.at(-1)!.messages.find((m) => m.role === 'tool')!.content).toMatch(/Cancel/);

    script.push(call('request_title', { kind: 'movie', tmdbId: PADDINGTON, title: 'Paddington' }));
    const again = (await kid.req('POST', `/api/assistant/chats/${chat.id}/messages`, { text: 'actually yes' })).json();
    expect(again.waiting).toBe(true);
    script.push(say('Never mind then.'));
    const moved = (await kid.req('POST', `/api/assistant/chats/${chat.id}/messages`, { text: 'no wait, forget it' })).json();
    expect(moved.waiting).toBe(false);
    expect(moved.items.filter((i: { type: string; status?: string }) => i.type === 'action').map((i: { status: string }) => i.status)).toEqual(['cancelled', 'cancelled']);
    expect((await kid.req('GET', '/api/requests')).json()).toEqual([]);
  });

  it('keeps chats private and lets their owner delete them', async () => {
    await enable();
    script.push(say('Hi there'));
    const chat = (await kid.req('POST', '/api/assistant/chats', { text: 'hello' })).json();
    expect((await kid.req('GET', '/api/assistant/chats')).json()).toEqual([expect.objectContaining({ id: chat.id, title: 'hello' })]);
    expect((await sib.req('GET', '/api/assistant/chats')).json()).toEqual([]);
    expect((await sib.req('DELETE', `/api/assistant/chats/${chat.id}`)).statusCode).toBe(404);
    expect((await kid.req('DELETE', `/api/assistant/chats/${chat.id}`)).statusCode).toBe(200);
    expect((await kid.req('GET', `/api/assistant/chats/${chat.id}`)).statusCode).toBe(404);
  });

  it('says what went wrong when the model server fails', async () => {
    await enable();
    script.push(new Response(JSON.stringify({ error: 'model "qwen3:8b" not found' }), { status: 404, headers: { 'content-type': 'application/json' } }));
    const res = await kid.req('POST', '/api/assistant/chats', { text: 'hello' });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/not found/);
  });
});

describe('Claude provider', () => {
  it('sends the tools and replays thinking blocks unchanged', async () => {
    const bodies: { model: string; tools: { name: string }[]; messages: { role: string; content: { type: string }[] }[]; fallbacks?: string }[] = [];
    const headers: Record<string, string>[] = [];
    const replies = [
      { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'tool_use', id: 'toolu_1', name: 'get_title', input: { kind: 'movie', tmdbId: PADDINGTON } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Paddington is a lovely pick.' }] },
    ];
    fakeFetch({
      ...tmdbRoutes,
      'https://api.anthropic.com/v1/messages': (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        headers.push(Object.fromEntries(new Headers(init?.headers).entries()));
        const r = replies.shift()!;
        return { id: `msg_${bodies.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, ...r };
      },
    });
    await owner.req('PUT', '/api/settings/assistant', { enabled: true, provider: 'anthropic', anthropicApiKey: 'sk-ant-test' });
    const chat = (await kid.req('POST', '/api/assistant/chats', { text: 'is paddington good?' })).json();
    expect(chat.items.at(-1)).toMatchObject({ type: 'assistant', text: 'Paddington is a lovely pick.' });
    expect(bodies[0]!.model).toBe('claude-opus-5-5');
    expect(bodies[0]!.fallbacks).toBe('default');
    expect(JSON.stringify(headers[0])).toContain('sk-ant-test');
    expect(headers[0]!['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
    expect(bodies[0]!.tools.map((x) => x.name)).toContain('request_title');
    // Second call: the assistant turn with its thinking block, then the tool result.
    const [, assistant, results] = bodies[1]!.messages;
    expect(assistant!.content[0]).toMatchObject({ type: 'thinking', signature: 'sig-1' });
    expect(results!.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_1' });
  });
  it('keeps a chat working after an answer is cut off in the middle of a tool call', async () => {
    const bodies: { messages: { role: string; content: { type: string; tool_use_id?: string; is_error?: boolean; text?: string }[] }[] }[] = [];
    const replies = [
      { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'Let me look' }, { type: 'tool_use', id: 'toolu_cut', name: 'get_title', input: {} }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sorry, here it is.' }] },
    ];
    fakeFetch({
      ...tmdbRoutes,
      'https://api.anthropic.com/v1/messages': (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return { id: `msg_${bodies.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, ...replies.shift()! };
      },
    });
    await owner.req('PUT', '/api/settings/assistant', { enabled: true, provider: 'anthropic', anthropicApiKey: 'sk-ant-test' });
    const chat = (await kid.req('POST', '/api/assistant/chats', { text: 'is paddington good?' })).json();
    expect(chat.waiting).toBe(false);
    expect(chat.items.at(-1)).toMatchObject({ type: 'notice', text: expect.stringMatching(/cut short/) });
    const next = await kid.req('POST', `/api/assistant/chats/${chat.id}/messages`, { text: 'go on' });
    expect(next.statusCode).toBe(200);
    // The unfinished call gets an error result in the next message, so Claude accepts the transcript.
    const last = bodies[1]!.messages.at(-1)!;
    expect(last.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_cut', is_error: true });
    expect(last.content.at(-1)).toMatchObject({ type: 'text', text: 'go on' });
  });
});
