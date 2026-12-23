import { and, eq } from 'drizzle-orm';
import type { Orm } from '../db/database.js';
import { apiKeys, users, type API_KEY_ACCESS, type API_KEY_SCOPES, type Role } from '../db/schema.js';
import { keyedSlowHash, randomToken } from '../security/crypto.js';
import { toSessionUser, type SessionUser } from './sessions.js';

export const API_KEY_HEADER = 'x-api-key';
const PREFIX = 'cmk_';
const TOUCH_INTERVAL = 60 * 1000;
const RANK: Record<Role, number> = { user: 1, manager: 2, admin: 3 };

export type ApiKeyAccess = (typeof API_KEY_ACCESS)[number];
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export interface ApiKeyInfo {
  id: number;
  name: string;
  access: ApiKeyAccess;
  /** The parts of the app this key may use, or null for all of them. */
  scopes: ApiKeyScope[] | null;
  /** The role it was limited to, or null for its owner's own. */
  role: Role | null;
}

/**
 * Which parts of the app each scope covers, by the first segment after /api/. A key limited to
 * some scopes reaches only those routes (plus ALWAYS_ALLOWED); the areas in UNSCOPED need a key
 * with no limits. test/mcp.test.ts fails when a route keys can reach is in none of these lists.
 */
export const SCOPE_AREAS: Record<ApiKeyScope, readonly string[]> = {
  library: ['search', 'media', 'people', 'discover', 'library', 'lists', 'recommendations', 'collections', 'home', 'airing', 'calendar', 'images', 'trailers', 'stats', 'playing'],
  requests: ['requests', 'issues'],
  family: ['ratings', 'watchlist', 'movie-nights', 'games', 'badges', 'wrapped'],
  downloads: ['monitored', 'downloads', 'manual-import', 'files', 'duplicates', 'notices', 'indexers', 'profiles', 'custom-formats', 'root-folders', 'storage', 'posters', 'watchmask', 'compat'],
  books: ['books', 'podcasts', 'music', 'youtube'],
};
/** Who the key belongs to, the API description and the AI assistant endpoint, which any key may use. */
export const ALWAYS_ALLOWED = new Set(['auth', 'health', 'openapi.json', 'mcp']);
/** Areas keys may reach that belong to no scope on purpose, so only a key with no limits can. */
export const UNSCOPED = new Set(['notifications', 'trakt', 'invites', 'setup', 'system']);

/** Whether a key limited to these scopes may call a route (by its registered URL). */
export function scopeAllows(scopes: ApiKeyScope[] | null, routeUrl: string): boolean {
  if (!scopes) return true;
  const area = routeUrl.split('/')[2] ?? '';
  return ALWAYS_ALLOWED.has(area) || scopes.some((s) => SCOPE_AREAS[s].includes(area));
}

declare module 'fastify' {
  interface FastifyRequest {
    apiKey: ApiKeyInfo | null;
  }
}

/** A new key. Only its hash is stored, so this is the one time anyone sees it. */
export function generateApiKey(secretKey: Buffer): { key: string; prefix: string; hash: string } {
  const key = `${PREFIX}${randomToken(30)}`;
  return { key, prefix: key.slice(0, PREFIX.length + 6), hash: hashApiKey(secretKey, key) };
}

// Hashing is slow on purpose, so recent results are kept in memory: a Home Assistant poll every few
// seconds shouldn't pay for scrypt each time. Keys are 240-bit random, so light scrypt settings are enough.
const hashCache = new Map<string, string>();
const CACHE_MAX = 200;

function hashApiKey(secretKey: Buffer, key: string): string {
  const hit = hashCache.get(key);
  if (hit) return hit;
  const hash = keyedSlowHash(secretKey, 'api-key', key);
  if (hashCache.size >= CACHE_MAX) hashCache.delete(hashCache.keys().next().value!);
  hashCache.set(key, hash);
  return hash;
}

/** The key from `X-Api-Key` or `Authorization: Bearer`. Query strings are never read, since they end up in logs. */
export function apiKeyFrom(headers: Record<string, string | string[] | undefined>): string | null {
  const direct = headers[API_KEY_HEADER];
  if (typeof direct === 'string' && direct) return direct.trim();
  const auth = headers.authorization;
  if (typeof auth === 'string' && /^Bearer cmk_/i.test(auth)) return auth.slice(7).trim();
  return null;
}

/** The user behind a key, or null if it's unknown, expired, or its user is disabled. */
export function loadApiKey(db: Orm, secretKey: Buffer, key: string): { user: SessionUser; apiKey: ApiKeyInfo } | null {
  if (!key.startsWith(PREFIX) || key.length > 100) return null;
  const row = db.select({ k: apiKeys, u: users }).from(apiKeys).innerJoin(users, eq(users.id, apiKeys.userId)).where(eq(apiKeys.keyHash, hashApiKey(secretKey, key))).get();
  if (!row || row.u.disabled) return null;
  const now = Date.now();
  if (row.k.expiresAt && row.k.expiresAt < now) return null;
  if (!row.k.lastUsedAt || now - row.k.lastUsedAt > TOUCH_INTERVAL) db.update(apiKeys).set({ lastUsedAt: now }).where(and(eq(apiKeys.id, row.k.id))).run();
  const user = toSessionUser(row.u);
  // A key limited to a lower role acts with that role (and never as the owner); it can never act above its user.
  const capped = row.k.role && RANK[row.k.role] < RANK[user.role] ? { ...user, role: row.k.role, isOwner: false } : user;
  const scopes = row.k.scopes ? (JSON.parse(row.k.scopes) as ApiKeyScope[]) : null;
  return { user: capped, apiKey: { id: row.k.id, name: row.k.name, access: row.k.access, scopes, role: row.k.role } };
}
