import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/log.js';
import { API_KEY_ACCESS, API_KEY_SCOPES, apiKeys, ROLES, users } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { generateApiKey } from './apikeys.js';
import { hasRole } from './guard.js';
import { TITLE_LANGUAGE_CHOICE, titleLanguageOf } from '../library/language.js';

const MAX_KEYS = 20;
const DAY = 24 * 60 * 60 * 1000;
const idParam = z.object({ id: z.coerce.number().int().positive() });
/** Every theme in src/web/lib/theme.ts (test/themes.test.ts checks they match). */
// prettier-ignore
/** Every interface language in src/web/lib/i18n.ts (test/themes.test.ts checks they match). */
export const LANGUAGE_CODES = ['en', 'es', 'fr', 'de', 'nl'] as const;

export const THEME_NAMES = [
  'dark', 'midnight', 'oled', 'forest', 'plum',
  'light', 'paper', 'mint', 'sky', 'rose',
  'retro', 'drivein', 'vhs', 'technicolor', 'kodachrome',
  'futuristic', 'synthwave', 'terminal', 'ice', 'mars',
  '16bit', 'pocket', 'arcade', 'dungeon', 'island',
  'velvet', 'artdeco', 'multiplex', 'arthouse', 'silver',
  'blockbuster',
] as const;

const view = (k: typeof apiKeys.$inferSelect) => ({ id: k.id, name: k.name, prefix: k.prefix, access: k.access, scopes: k.scopes ? (JSON.parse(k.scopes) as string[]) : null, role: k.role, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, expiresAt: k.expiresAt, expired: k.expiresAt !== null && k.expiresAt < Date.now() });

/** Personal API keys (Account → API keys) and the admin overview. Keys themselves can't reach any of these. */
export async function apiKeyRoutes(app: FastifyInstance) {
  const db = () => app.ctx.db;

  app.get('/api/auth/api-keys', { config: { access: 'user' } }, async (req) =>
    db().select().from(apiKeys).where(eq(apiKeys.userId, req.user!.id)).orderBy(desc(apiKeys.createdAt)).all().map(view),
  );

  app.post('/api/auth/api-keys', { config: { access: 'user' } }, async (req) => {
    if (!app.ctx.settings.get('auth').apiKeysEnabled) throw badRequest('An admin has turned API keys off');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(100),
        access: z.enum(API_KEY_ACCESS).default('read'),
        expiresDays: z.number().int().min(1).max(3650).nullable().default(null),
        // Leave out (or null) for every part of the app.
        scopes: z.array(z.enum(API_KEY_SCOPES)).min(1, 'Pick at least one part of Cinemask').max(API_KEY_SCOPES.length).nullable().default(null),
        // Act with a lower role than yours, e.g. a manager's key that can only request like a regular user.
        role: z.enum(ROLES).nullable().default(null),
      }),
      req.body,
    );
    if (body.role && !hasRole(req.user!.role, body.role)) throw badRequest("A key can't have a higher role than you");
    const role = body.role === req.user!.role ? null : body.role;
    const scopes = body.scopes ? JSON.stringify([...new Set(body.scopes)].sort()) : null;
    if (db().select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.userId, req.user!.id)).all().length >= MAX_KEYS) throw badRequest(`You can have up to ${MAX_KEYS} keys. Delete one first.`);
    const { key, prefix, hash } = generateApiKey(app.ctx.secretKey);
    const now = Date.now();
    const row = db()
      .insert(apiKeys)
      .values({ userId: req.user!.id, name: body.name, prefix, keyHash: hash, access: body.access, scopes, role, createdAt: now, expiresAt: body.expiresDays ? now + body.expiresDays * DAY : null })
      .returning()
      .get();
    audit(db(), req, 'api_key.created', { target: body.name, details: { access: body.access, prefix, scopes: body.scopes, role } });
    return { ...view(row), key };
  });

  app.delete('/api/auth/api-keys/:id', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const row = db().select().from(apiKeys).where(and(eq(apiKeys.id, id), eq(apiKeys.userId, req.user!.id))).get();
    if (!row) throw notFound('Key not found');
    db().delete(apiKeys).where(eq(apiKeys.id, id)).run();
    audit(db(), req, 'api_key.deleted', { target: row.name, details: { prefix: row.prefix } });
    return { ok: true };
  });

  app.put('/api/auth/language', { config: { access: 'user' } }, async (req) => {
    const { language } = parse(z.object({ language: z.enum(LANGUAGE_CODES).nullable() }), req.body);
    db().update(users).set({ language }).where(eq(users.id, req.user!.id)).run();
    return { ok: true };
  });

  /** "Only show titles in": this person's choice, the server default and what applies (library/language.ts). */
  app.get('/api/auth/title-language', { config: { access: 'user' } }, async (req) => {
    const u = db().select({ titleLanguage: users.titleLanguage }).from(users).where(eq(users.id, req.user!.id)).get();
    return { choice: u?.titleLanguage ?? null, serverDefault: app.ctx.settings.get('metadata').onlyLanguage || null, effective: titleLanguageOf(app.ctx, req.user!.id) };
  });

  app.put('/api/auth/title-language', { config: { access: 'user' } }, async (req) => {
    const { choice } = parse(z.object({ choice: z.string().regex(TITLE_LANGUAGE_CHOICE).nullable() }), req.body);
    db().update(users).set({ titleLanguage: choice }).where(eq(users.id, req.user!.id)).run();
    return { ok: true, effective: titleLanguageOf(app.ctx, req.user!.id) };
  });

  app.put('/api/auth/theme', { config: { access: 'user' } }, async (req) => {
    const { theme } = parse(z.object({ theme: z.enum(THEME_NAMES) }), req.body);
    db().update(users).set({ theme }).where(eq(users.id, req.user!.id)).run();
    return { ok: true };
  });

  /** Every key in the app, so admins can see what has access and revoke it. */
  app.get('/api/api-keys', { config: { access: 'admin' } }, async () =>
    db()
      .select({ k: apiKeys, username: users.username, role: users.role })
      .from(apiKeys)
      .innerJoin(users, eq(users.id, apiKeys.userId))
      .orderBy(asc(users.username), desc(apiKeys.createdAt))
      .all()
      .map((r) => ({ ...view(r.k), username: r.username, userRole: r.role })),
  );

  app.delete('/api/api-keys/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const row = db().select().from(apiKeys).where(eq(apiKeys.id, id)).get();
    if (!row) throw notFound('Key not found');
    db().delete(apiKeys).where(eq(apiKeys.id, id)).run();
    audit(db(), req, 'api_key.revoked', { target: row.name, details: { prefix: row.prefix, userId: row.userId } });
    return { ok: true };
  });
}
