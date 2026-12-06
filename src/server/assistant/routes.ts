import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/log.js';
import { hasRole } from '../auth/guard.js';
import { assistantChats } from '../db/schema.js';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { AssistantError } from './providers.js';
import { ASSISTANT_NAME, AssistantService, chatView, currentProvider, toolsFor } from './service.js';

const idParam = z.object({ id: z.coerce.number().int().positive() });

/**
 * Buster, the chat assistant. Chats are private to the person who started them. Session-only
 * (no API keys): Buster acts with the person's own session, and every action needs a click.
 */
export async function assistantRoutes(app: FastifyInstance) {
  const ctx = app.ctx;
  const service = new AssistantService(app);

  /** Whether this person may chat; the role floor is set in Settings → Assistant. */
  const allowed = (req: FastifyRequest) => {
    const s = ctx.settings.get('assistant');
    return s.enabled && hasRole(req.user!.role, s.minRole);
  };
  const requireAllowed = (req: FastifyRequest) => {
    if (!allowed(req)) throw forbidden(`${ASSISTANT_NAME} isn't available to you`);
  };
  const ownChat = (req: FastifyRequest) => {
    const { id } = parse(idParam, req.params);
    const row = ctx.db
      .select()
      .from(assistantChats)
      .where(and(eq(assistantChats.id, id), eq(assistantChats.userId, req.user!.id)))
      .get();
    if (!row) throw notFound();
    return row;
  };
  const wrap = async <T>(fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof AssistantError) throw new HttpError(502, err.message, 'assistant');
      throw err;
    }
  };

  app.get('/api/assistant/status', { config: { access: 'user', apiKey: false } }, async (req) => {
    const s = ctx.settings.get('assistant');
    return { name: ASSISTANT_NAME, available: allowed(req), provider: s.provider, model: s.provider === 'anthropic' ? s.anthropicModel : s.ollamaModel };
  });

  app.get('/api/assistant/chats', { config: { access: 'user', apiKey: false } }, async (req) => {
    requireAllowed(req);
    return ctx.db
      .select({ id: assistantChats.id, title: assistantChats.title, updatedAt: assistantChats.updatedAt })
      .from(assistantChats)
      .where(eq(assistantChats.userId, req.user!.id))
      .orderBy(desc(assistantChats.updatedAt))
      .limit(50)
      .all();
  });

  app.get('/api/assistant/chats/:id', { config: { access: 'user', apiKey: false } }, async (req) => {
    requireAllowed(req);
    return chatView(ownChat(req));
  });

  app.delete('/api/assistant/chats/:id', { config: { access: 'user', apiKey: false } }, async (req) => {
    const row = ownChat(req);
    ctx.db.delete(assistantChats).where(eq(assistantChats.id, row.id)).run();
    return { ok: true };
  });

  // Starts a chat with its first message.
  app.post('/api/assistant/chats', { config: { access: 'user', apiKey: false, rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    requireAllowed(req);
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(4000) }), req.body);
    return wrap(async () => {
      const provider = currentProvider(app);
      const now = Date.now();
      const row = ctx.db
        .insert(assistantChats)
        .values({ userId: req.user!.id, title: text.length > 60 ? `${text.slice(0, 57)}…` : text, provider: provider.name, transcript: '[]', display: '[]', pending: null, createdAt: now, updatedAt: now })
        .returning()
        .get();
      return service.withChat(row.id, () => service.send(req, row, text));
    });
  });

  app.post('/api/assistant/chats/:id/messages', { config: { access: 'user', apiKey: false, rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    requireAllowed(req);
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(4000) }), req.body);
    const chat = ownChat(req);
    return wrap(() => service.withChat(chat.id, () => service.send(req, ownChat(req), text)));
  });

  // Confirm or Cancel on an action card. Only the chat's owner can, and only with their own session.
  app.post('/api/assistant/chats/:id/actions/:callId', { config: { access: 'user', apiKey: false, rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    requireAllowed(req);
    const { callId } = parse(z.object({ id: z.string(), callId: z.string().min(1).max(200) }), req.params);
    const { approve } = parse(z.object({ approve: z.boolean() }), req.body);
    const chat = ownChat(req);
    return wrap(() => service.withChat(chat.id, () => service.decide(req, ownChat(req), callId, approve)));
  });

  // Settings → Assistant → Save and test: a one-line question, no tools.
  app.post('/api/assistant/test', { config: { access: 'admin', rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    try {
      const provider = currentProvider(app);
      const out = await provider.step('Reply with one short friendly sentence.', [], provider.userMessage('Say hello as Buster the raccoon.'));
      audit(ctx.db, req, 'assistant.tested', { details: { provider: provider.name } });
      return { ok: true, message: out.text || 'Connected.' };
    } catch (err) {
      if (err instanceof AssistantError) return { ok: false, message: err.message };
      throw badRequest((err as Error).message);
    }
  });

  /** Which tools this person's role gets, for the settings page and tests. */
  app.get('/api/assistant/tools', { config: { access: 'user', apiKey: false } }, async (req) => {
    requireAllowed(req);
    return toolsFor(app, req.user!).map((t) => ({ name: t.name, confirm: t.route.method !== 'GET' }));
  });
}
