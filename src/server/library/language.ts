import { eq } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { users } from '../db/schema.js';

/**
 * "Only show titles in": hides shows and movies whose original language (from TMDB) isn't the chosen one
 * while browsing (Home rows, Search, Discover, recommendations). Admins set a default for everyone in
 * Settings → Metadata; each person can follow it, pick their own language or see every language.
 * Titles already on the server, in lists or in collections carry no language and are never hidden.
 */

/** What a person picks: null follows the server default, 'any' shows everything, otherwise a two-letter code. */
export const TITLE_LANGUAGE_CHOICE = /^(any|[a-z]{2})$/;

/** The language this person sees titles in, or null for every language. */
export function titleLanguageOf(ctx: AppContext, userId: number): string | null {
  const u = ctx.db.select({ titleLanguage: users.titleLanguage }).from(users).where(eq(users.id, userId)).get();
  const choice = u?.titleLanguage ?? ctx.settings.get('metadata').onlyLanguage;
  return choice && choice !== 'any' ? choice : null;
}

/** Drops cards in another original language. Items that don't say (library items, lists) always stay. */
export function inLanguage<T>(items: T[], language: string | null): T[] {
  if (!language) return items;
  return items.filter((i) => {
    const l = (i as { originalLanguage?: string | null }).originalLanguage;
    return !l || l === language;
  });
}
