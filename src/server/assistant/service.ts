import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hasRole, CSRF_HEADER, REQUESTED_WITH_HEADER } from '../auth/guard.js';
import { assistantChats } from '../db/schema.js';
import { audit } from '../audit/log.js';
import { AssistantError, anthropicProvider, ollamaProvider, type ChatProvider, type ToolCall, type ToolResult } from './providers.js';
import { ASSISTANT_TOOLS, compactResult, needsConfirm, TOOLS_BY_NAME, type AssistantTool } from './tools.js';

export const ASSISTANT_NAME = 'Buster';
/** Model calls per message, so a confused model can't loop (and spend) forever. */
const MAX_STEPS = 10;

export type DisplayItem =
  | { type: 'user'; text: string }
  | { type: 'assistant'; text: string }
  | { type: 'notice'; text: string }
  | { type: 'action'; id: string; tool: string; summary: string; status: 'waiting' | 'done' | 'cancelled' | 'failed'; result?: string };

interface Pending {
  /** Results of the calls in this batch that are already settled. */
  results: ToolResult[];
  /** Calls waiting for Confirm or Cancel. */
  waiting: (ToolCall & { summary: string })[];
}

type ChatRow = typeof assistantChats.$inferSelect;

export interface ChatView {
  id: number;
  title: string;
  provider: string;
  items: DisplayItem[];
  waiting: boolean;
  updatedAt: number;
}

export function chatView(row: ChatRow): ChatView {
  return { id: row.id, title: row.title, provider: row.provider, items: JSON.parse(row.display) as DisplayItem[], waiting: row.pending ? (JSON.parse(row.pending) as Pending).waiting.length > 0 : false, updatedAt: row.updatedAt };
}

/** The provider set up in Settings → Assistant, or why there isn't one. */
export function currentProvider(app: FastifyInstance): ChatProvider {
  const s = app.ctx.settings.get('assistant');
  if (!s.enabled) throw new AssistantError('The assistant is turned off. An admin can turn it on in Settings → Assistant.');
  if (s.provider === 'anthropic') {
    if (!s.anthropicApiKey) throw new AssistantError('No Anthropic API key is set. An admin can add one in Settings → Assistant.');
    return anthropicProvider(s.anthropicApiKey, s.anthropicModel);
  }
  if (!s.ollamaUrl) throw new AssistantError('No Ollama address is set. An admin can add one in Settings → Assistant.');
  return ollamaProvider(s.ollamaUrl, s.ollamaModel);
}

/** The tools this person's role may use: the same access level as the route each one calls. */
export function toolsFor(app: FastifyInstance, user: { role: 'user' | 'manager' | 'admin'; isOwner: boolean }): AssistantTool[] {
  return ASSISTANT_TOOLS.filter((t) => {
    const route = app.apiRoutes.find((r) => r.method === t.route.method && r.url === t.route.url);
    if (!route || route.access === 'public') return Boolean(route);
    if (route.access === 'owner') return user.isOwner;
    return hasRole(user.role, route.access);
  });
}

function systemPrompt(user: { displayName: string | null; username: string; role: string }, tools: AssistantTool[]): string {
  const manager = tools.some((t) => t.name === 'list_downloads');
  return [
    `You are ${ASSISTANT_NAME}, the raccoon mascot and helper inside Cinemask, a family's self-hosted media manager for Plex and Jellyfin.`,
    `You're talking with ${user.displayName || user.username} (role: ${user.role}).`,
    '',
    'What you help with:',
    '- Picking something to watch: recommend from what is already on the server first (results say so), then new titles worth requesting. Give a short reason for each pick.',
    '- Finding and requesting movies and shows.',
    '- Helping the family decide on a movie night film from its shortlist. Read the night with get_movie_night, then ask one or two quick questions if you need to (the mood tonight, the youngest viewer, how late it can run). Weigh runtime, age rating against any kids profile coming (maxAge), family star ratings, votes, and whether it is on the server. Recommend one title with a short reason, plus a runner-up, then offer to lock it in with choose_movie_night_film.',
    manager ? '- Fixing downloads and imports that are stuck: look at the queue, the notification center and the files waiting in Downloads → Import (including the Needs review folder), work out what went wrong, and fix it.' : '',
    '',
    'How to work:',
    '- Use your tools for anything about this server, its library, requests or downloads. Never guess ids, statuses or file paths; look them up.',
    '- Tools that change something (requests, imports, deletes, searches) are shown to the person as a Confirm button and only run if they click it. Just call the tool; do not ask "shall I?" in text first. Say in one line what it will do.',
    '- If the person cancels an action, accept it and move on.',
    manager
      ? '- For a stuck import: check list_downloads (failed or importing ones and their error), list_notices, and list_importable_files. A file that matched no episode waits in Needs review; find the right show with search_titles and import it with import_file using the season and episode numbers from its name. Prefer retry_import for a failed download still in its client. Only suggest delete_importable_file for junk or a wrong release.'
      : '',
    '- When you mention a title, link it like [Title (Year)](/movie/123) or [Title (Year)](/tv/123) using its tmdbId.',
    '- Keep replies short and friendly, in plain language. Use short lists for several picks. No tables.',
    `- You can only do what ${user.role === 'user' ? 'a regular user' : `a ${user.role}`} can do in Cinemask. If something needs more access, say who can do it.`,
  ]
    .filter((l) => l !== '')
    .join('\n');
}

/** Runs a tool as the person chatting: their session, their permissions, their audit trail. */
async function runTool(app: FastifyInstance, req: FastifyRequest, tool: AssistantTool, input: unknown): Promise<ToolResult & { ok: boolean }> {
  const r = tool.request(input as never);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined && v !== '') qs.set(k, String(v));
  const headers: Record<string, string> = { [REQUESTED_WITH_HEADER]: 'fetch' };
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  if (req.session) headers[CSRF_HEADER] = req.session.csrfToken;
  const res = await app.inject({
    method: tool.route.method,
    url: `${r.url}${qs.size ? `?${qs}` : ''}`,
    headers: r.body !== undefined ? { ...headers, 'content-type': 'application/json' } : headers,
    payload: r.body !== undefined ? JSON.stringify(r.body) : undefined,
    remoteAddress: req.ip,
  });
  let body: unknown;
  try {
    body = res.json();
  } catch {
    body = res.body;
  }
  const ok = res.statusCode < 400;
  const content = ok ? compactResult(body ?? { ok: true }) : `${res.statusCode}: ${(body as { error?: string } | null)?.error ?? 'Request failed'}`;
  return { id: '', name: tool.name, content, isError: !ok, ok };
}

const errorResult = (call: ToolCall, content: string): ToolResult => ({ id: call.id, name: call.name, content, isError: true });

export class AssistantService {
  /** Chats with a turn in progress, so a double click can't run two at once. */
  private busy = new Set<number>();

  constructor(private app: FastifyInstance) {}

  private get db() {
    return this.app.ctx.db;
  }

  private load(id: number): ChatRow | undefined {
    return this.db.select().from(assistantChats).where(eq(assistantChats.id, id)).get();
  }

  private save(id: number, patch: Partial<ChatRow>) {
    this.db
      .update(assistantChats)
      .set({ ...patch, updatedAt: Date.now() })
      .where(eq(assistantChats.id, id))
      .run();
  }

  async withChat<T>(id: number, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(id)) throw new AssistantError(`${ASSISTANT_NAME} is still answering the last message.`);
    this.busy.add(id);
    try {
      return await fn();
    } finally {
      this.busy.delete(id);
    }
  }

  /** A new message from the person. Actions still waiting are treated as cancelled. */
  async send(req: FastifyRequest, chat: ChatRow, text: string): Promise<ChatView> {
    const provider = currentProvider(this.app);
    if (provider.name !== chat.provider) throw new AssistantError('The assistant was switched to another AI provider since this chat began. Start a new chat.');
    const transcript = JSON.parse(chat.transcript) as unknown[];
    const display = JSON.parse(chat.display) as DisplayItem[];
    let results: ToolResult[] = [];
    if (chat.pending) {
      const pending = JSON.parse(chat.pending) as Pending;
      results = [...pending.results, ...pending.waiting.map((c) => errorResult(c, 'Not confirmed: the person sent a new message instead.'))];
      for (const item of display) if (item.type === 'action' && item.status === 'waiting') item.status = 'cancelled';
    }
    transcript.push(...provider.userMessage(text, results));
    display.push({ type: 'user', text });
    return this.run(req, chat.id, provider, transcript, display);
  }

  /** The person clicked Confirm or Cancel on an action card. */
  async decide(req: FastifyRequest, chat: ChatRow, callId: string, approve: boolean): Promise<ChatView> {
    if (!chat.pending) throw new AssistantError('Nothing is waiting for confirmation.');
    const pending = JSON.parse(chat.pending) as Pending;
    const call = pending.waiting.find((c) => c.id === callId);
    if (!call) throw new AssistantError('That action is no longer waiting.');
    const display = JSON.parse(chat.display) as DisplayItem[];
    const card = display.find((d): d is Extract<DisplayItem, { type: 'action' }> => d.type === 'action' && d.id === callId);
    const tool = TOOLS_BY_NAME.get(call.name)!;
    let result: ToolResult;
    if (approve) {
      // Checked again: the person's role may have changed since the card was shown.
      if (!toolsFor(this.app, req.user!).includes(tool)) result = errorResult(call, 'Not allowed for this person.');
      else {
        const r = await runTool(this.app, req, tool, call.input);
        result = { ...r, id: call.id };
        audit(this.db, req, 'assistant.action', { target: call.summary, details: { tool: call.name, ok: r.ok } });
      }
      if (card) {
        card.status = result.isError ? 'failed' : 'done';
        if (result.isError) card.result = result.content.replace(/^\d+: /, '');
      }
    } else {
      result = errorResult(call, 'The person clicked Cancel, so this was not done.');
      if (card) card.status = 'cancelled';
    }
    pending.results.push(result);
    pending.waiting = pending.waiting.filter((c) => c.id !== callId);
    // Saved before going on, so an action that ran is never offered (or run) again if the model then fails.
    this.save(chat.id, { display: JSON.stringify(display), pending: JSON.stringify(pending) });
    if (pending.waiting.length) return chatView(this.load(chat.id)!);
    const provider = currentProvider(this.app);
    if (provider.name !== chat.provider) throw new AssistantError('The assistant was switched to another AI provider since this chat began. Start a new chat.');
    const transcript = JSON.parse(chat.transcript) as unknown[];
    transcript.push(...provider.userMessage('', pending.results));
    return this.run(req, chat.id, provider, transcript, display);
  }

  /** Lets the model work until it answers, or stops at actions that need a click. */
  private async run(req: FastifyRequest, chatId: number, provider: ChatProvider, transcript: unknown[], display: DisplayItem[]): Promise<ChatView> {
    const user = req.user!;
    const tools = toolsFor(this.app, user);
    const system = systemPrompt(user, tools);
    const persist = (pending: Pending | null) => this.save(chatId, { transcript: JSON.stringify(transcript), display: JSON.stringify(display), pending: pending ? JSON.stringify(pending) : null });

    for (let step = 0; step < MAX_STEPS; step++) {
      let out;
      try {
        out = await provider.step(system, tools, transcript);
      } catch (err) {
        // Only what was shown is kept. The stored transcript and any settled action results stay as
        // they were, so the next message picks up from there (and no action runs twice).
        display.push({ type: 'notice', text: (err as Error).message });
        this.save(chatId, { display: JSON.stringify(display) });
        throw err;
      }
      transcript.push(out.message);
      if (out.text) display.push({ type: 'assistant', text: out.text });
      if (out.problem === 'refused') display.push({ type: 'notice', text: `${ASSISTANT_NAME} can't help with that one.` });
      if (out.problem === 'too_long') display.push({ type: 'notice', text: 'That answer ran too long and was cut short.' });
      if (!out.calls.length) {
        // Calls in an answer that stopped early never run, but their results go with the next message.
        const unanswered = (out.unanswered ?? []).map((c) => errorResult(c, 'Not run: the answer stopped before this call was finished.'));
        persist(unanswered.length ? { results: unanswered, waiting: [] } : null);
        return chatView(this.load(chatId)!);
      }

      const results: ToolResult[] = [];
      const waiting: Pending['waiting'] = [];
      for (const call of out.calls) {
        const tool = TOOLS_BY_NAME.get(call.name);
        if (!tool || !tools.includes(tool)) {
          results.push(errorResult(call, `There is no tool called ${call.name} for this person.`));
          continue;
        }
        const parsed = tool.input.safeParse(call.input ?? {});
        if (!parsed.success) {
          results.push(errorResult(call, `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'} ${i.message}`).join('; ')}`));
          continue;
        }
        if (needsConfirm(tool)) {
          const summary = tool.summary ? tool.summary(parsed.data as never) : tool.name;
          waiting.push({ ...call, input: parsed.data, summary });
          display.push({ type: 'action', id: call.id, tool: call.name, summary, status: 'waiting' });
        } else {
          const r = await runTool(this.app, req, tool, parsed.data);
          results.push({ ...r, id: call.id });
        }
      }
      if (waiting.length) {
        persist({ results, waiting });
        return chatView(this.load(chatId)!);
      }
      transcript.push(...provider.userMessage('', results));
    }
    display.push({ type: 'notice', text: `${ASSISTANT_NAME} took too many steps on that one and stopped. Try asking a narrower question.` });
    // End on a short assistant answer so the transcript stays valid for the next message.
    transcript.push(...closingMessage(provider));
    persist(null);
    return chatView(this.load(chatId)!);
  }
}

/** A stand-in answer after the step limit, since the last entry is a tool result the model never saw. */
function closingMessage(provider: ChatProvider): unknown[] {
  return provider.name === 'anthropic'
    ? [{ role: 'assistant', content: [{ type: 'text', text: 'I stopped there because that took too many steps.' }] }]
    : [{ role: 'assistant', content: 'I stopped there because that took too many steps.' }];
}
