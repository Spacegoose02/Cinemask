import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SORTS } from '../discover/service.js';

const SORT_NAMES = Object.keys(SORTS) as [keyof typeof SORTS, ...(keyof typeof SORTS)[]];

/**
 * Buster's tools. Each one is a call to Cinemask's own API, made as the person chatting (with their
 * session), so the access guard, validation, audit log and live updates all apply exactly as if they
 * had clicked the button themselves. A tool is only offered when the person's role may call its route.
 * Anything that isn't a GET changes something, so it waits for the person to click Confirm.
 */
export interface AssistantTool {
  name: string;
  description: string;
  /** JSON Schema for the model. */
  parameters: Record<string, unknown>;
  /** The same shape in zod; the model's input is checked against it before anything runs. */
  input: z.ZodType;
  /** The route this tool calls, as registered (for the access check). */
  route: { method: 'GET' | 'POST' | 'DELETE'; url: string };
  /** The concrete request for an input. */
  request: (input: never) => { url: string; query?: Record<string, string | number | boolean | undefined>; body?: unknown };
  /** One line for the Confirm card, for tools that change something. */
  summary?: (input: never) => string;
}

const kind = z.enum(['movie', 'show']);
const kindSchema = { type: 'string', enum: ['movie', 'show'], description: 'movie or show (TV series)' };
const tmdbIdSchema = { type: 'integer', minimum: 1, description: 'The TMDB id, from search or discover results' };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

function tool<S extends z.ZodType>(t: {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  input: S;
  route: AssistantTool['route'];
  request: (input: z.output<S>) => ReturnType<AssistantTool['request']>;
  summary?: (input: z.output<S>) => string;
}): AssistantTool {
  return t as unknown as AssistantTool;
}

export const ASSISTANT_TOOLS: AssistantTool[] = [
  // ---- Finding things to watch ----
  tool({
    name: 'search_titles',
    description: 'Search movies and shows by name. Returns titles on the server and matches from TMDB, with kind and tmdbId.',
    parameters: obj({ query: { type: 'string', minLength: 1, maxLength: 200 } }, ['query']),
    input: z.object({ query: z.string().trim().min(1).max(200) }),
    route: { method: 'GET', url: '/api/search' },
    request: (i) => ({ url: '/api/search', query: { q: i.query } }),
  }),
  tool({
    name: 'get_title',
    description: 'Details of one movie or show: overview, genres, rating, cast, seasons, and whether it is on the server or requested.',
    parameters: obj({ kind: kindSchema, tmdbId: tmdbIdSchema }, ['kind', 'tmdbId']),
    input: z.object({ kind, tmdbId: z.number().int().positive() }),
    route: { method: 'GET', url: '/api/media/:kind/:tmdbId' },
    request: (i) => ({ url: `/api/media/${i.kind}/${i.tmdbId}` }),
  }),
  tool({
    name: 'discover',
    description:
      'Browse TMDB with filters, like the Discover page. Use genre ids from discover_options. Results say whether each title is already on the server.',
    parameters: obj({
      kind: { type: 'string', enum: ['movie', 'tv'] },
      genres: { type: 'array', items: { type: 'integer' }, maxItems: 10 },
      providers: { type: 'array', items: { type: 'integer' }, maxItems: 10, description: 'Streaming service ids from discover_options' },
      yearFrom: { type: 'integer', minimum: 1870, maximum: 2200 },
      yearTo: { type: 'integer', minimum: 1870, maximum: 2200 },
      ratingMin: { type: 'number', minimum: 0, maximum: 10 },
      language: { type: 'string', pattern: '^[a-z]{2}$', description: 'Original language, e.g. en, ko' },
      sort: { type: 'string', enum: SORT_NAMES },
      page: { type: 'integer', minimum: 1, maximum: 20 },
    }),
    input: z.object({
      kind: z.enum(['movie', 'tv']).default('movie'),
      genres: z.array(z.number().int()).max(10).optional(),
      providers: z.array(z.number().int()).max(10).optional(),
      yearFrom: z.number().int().optional(),
      yearTo: z.number().int().optional(),
      ratingMin: z.number().optional(),
      language: z.string().optional(),
      sort: z.enum(SORT_NAMES).optional(),
      page: z.number().int().min(1).max(20).optional(),
    }),
    route: { method: 'GET', url: '/api/discover' },
    request: (i) => ({
      url: '/api/discover',
      query: { ...i, genres: i.genres?.join(','), providers: i.providers?.join(',') },
    }),
  }),
  tool({
    name: 'discover_options',
    description: 'The genre ids, streaming services and sort names that discover accepts.',
    parameters: obj({ kind: { type: 'string', enum: ['movie', 'tv'] } }),
    input: z.object({ kind: z.enum(['movie', 'tv']).default('movie') }),
    route: { method: 'GET', url: '/api/discover/options' },
    request: (i) => ({ url: '/api/discover/options', query: { kind: i.kind } }),
  }),
  tool({
    name: 'trending',
    description: 'What is trending this week on TMDB.',
    parameters: obj({ kind: { type: 'string', enum: ['all', 'movie', 'tv'] } }),
    input: z.object({ kind: z.enum(['all', 'movie', 'tv']).default('all') }),
    route: { method: 'GET', url: '/api/discover/trending' },
    request: (i) => ({ url: '/api/discover/trending', query: { kind: i.kind } }),
  }),
  tool({
    name: 'because_you_liked',
    description: "Recommendations based on the title this person most recently rated four or five stars.",
    parameters: obj({}),
    input: z.object({}),
    route: { method: 'GET', url: '/api/ratings/because' },
    request: () => ({ url: '/api/ratings/because' }),
  }),
  tool({
    name: 'list_lists',
    description: 'The shared lists (from mdblist, TMDB, Trakt, Watchmask or saved Discover searches), with their ids and names.',
    parameters: obj({}),
    input: z.object({}),
    route: { method: 'GET', url: '/api/lists' },
    request: () => ({ url: '/api/lists' }),
  }),
  tool({
    name: 'recommend',
    description:
      'Titles similar to a set of favorites, pooled from TMDB and ranked by how many of them agree. from "favorites" uses what this person rated 4-5 stars and their watchlist; "list" uses one of the shared lists (listId); "titles" uses up to 12 titles found with search_titles. Each result says which favorites it is "because" of.',
    parameters: obj(
      {
        from: { type: 'string', enum: ['favorites', 'list', 'titles'] },
        listId: { type: 'integer', minimum: 1, description: 'For from "list": the list id from list_lists' },
        titles: { type: 'array', maxItems: 12, items: obj({ kind: kindSchema, tmdbId: tmdbIdSchema }, ['kind', 'tmdbId']), description: 'For from "titles"' },
        kind: { ...kindSchema, description: 'Only movies or only shows' },
        hideOnServer: { type: 'boolean', description: 'Leave out titles already on the server' },
      },
      ['from'],
    ),
    input: z.object({
      from: z.enum(['favorites', 'list', 'titles']),
      listId: z.number().int().positive().optional(),
      titles: z.array(z.object({ kind, tmdbId: z.number().int().positive() })).max(12).optional(),
      kind: kind.optional(),
      hideOnServer: z.boolean().optional(),
    }),
    route: { method: 'GET', url: '/api/recommendations' },
    request: (i) => ({
      url: '/api/recommendations',
      query: {
        from: i.from,
        list: i.from === 'list' ? i.listId : undefined,
        titles: i.from === 'titles' ? (i.titles ?? []).map((t) => `${t.kind}:${t.tmdbId}`).join(',') : undefined,
        kind: i.kind,
        hideOnServer: i.hideOnServer,
      },
    }),
  }),
  tool({
    name: 'family_favorites',
    description: "The household's best-rated titles.",
    parameters: obj({}),
    input: z.object({}),
    route: { method: 'GET', url: '/api/ratings/favorites' },
    request: () => ({ url: '/api/ratings/favorites' }),
  }),
  tool({
    name: 'recently_added',
    description: 'Titles most recently added to the media server.',
    parameters: obj({ kind: kindSchema }),
    input: z.object({ kind: kind.optional() }),
    route: { method: 'GET', url: '/api/library/recent' },
    request: (i) => ({ url: '/api/library/recent', query: { kind: i.kind } }),
  }),
  tool({
    name: 'title_status',
    description: 'Whether a title is requested or monitored (for managers: its monitoredId, missing episodes and folder on disk).',
    parameters: obj({ kind: kindSchema, tmdbId: tmdbIdSchema }, ['kind', 'tmdbId']),
    input: z.object({ kind, tmdbId: z.number().int().positive() }),
    route: { method: 'GET', url: '/api/monitored/lookup/:kind/:tmdbId' },
    request: (i) => ({ url: `/api/monitored/lookup/${i.kind}/${i.tmdbId}` }),
  }),
  tool({
    name: 'list_requests',
    description: 'Requests and their status. People see their own; managers see everyone\'s.',
    parameters: obj({ status: { type: 'string', enum: ['pending', 'approved', 'declined', 'available', 'all'] } }),
    input: z.object({ status: z.enum(['pending', 'approved', 'declined', 'available', 'all']).default('all') }),
    route: { method: 'GET', url: '/api/requests' },
    request: (i) => ({ url: '/api/requests', query: { status: i.status } }),
  }),
  tool({
    name: 'request_title',
    description: 'Request a movie or show. For shows, pass the season numbers wanted, or leave seasons out for all of them.',
    parameters: obj(
      {
        kind: kindSchema,
        tmdbId: tmdbIdSchema,
        title: { type: 'string', description: 'The title, shown on the confirm button' },
        seasons: { type: 'array', items: { type: 'integer', minimum: 0 }, maxItems: 200 },
        note: { type: 'string', maxLength: 300 },
      },
      ['kind', 'tmdbId', 'title'],
    ),
    input: z.object({ kind, tmdbId: z.number().int().positive(), title: z.string().max(300), seasons: z.array(z.number().int().min(0)).max(200).optional(), note: z.string().max(300).optional() }),
    route: { method: 'POST', url: '/api/requests' },
    request: (i) => ({ url: '/api/requests', body: { kind: i.kind, tmdbId: i.tmdbId, seasons: i.seasons ?? null, note: i.note } }),
    summary: (i) => `Request ${i.title}${i.seasons?.length ? ` (season${i.seasons.length > 1 ? 's' : ''} ${i.seasons.join(', ')})` : ''}`,
  }),

  // ---- Movie night: helping the family choose from their shortlist ----
  tool({
    name: 'list_movie_nights',
    description: 'Planned movie nights (and the past week\'s), each with its id, time, whether the film is decided, who is coming, and its shortlist with votes.',
    parameters: obj({}),
    input: z.object({}),
    route: { method: 'GET', url: '/api/movie-nights' },
    request: () => ({ url: '/api/movie-nights' }),
  }),
  tool({
    name: 'get_movie_night',
    description:
      'One movie night in full: who is coming (with any kids profile age limit as maxAge), and every title on its shortlist with runtime, age rating, genres, overview, TMDB rating, family star ratings by person, votes, and whether it is on the server.',
    parameters: obj({ nightId: { type: 'integer', minimum: 1 } }, ['nightId']),
    input: z.object({ nightId: z.number().int().positive() }),
    route: { method: 'GET', url: '/api/movie-nights/:id' },
    request: (i) => ({ url: `/api/movie-nights/${i.nightId}` }),
  }),
  tool({
    name: 'add_to_movie_night_shortlist',
    description: 'Add a movie or show to a movie night\'s shortlist (find its tmdbId with search_titles first).',
    parameters: obj({ nightId: { type: 'integer', minimum: 1 }, kind: kindSchema, tmdbId: tmdbIdSchema, title: { type: 'string', description: 'The title, shown on the confirm button' } }, ['nightId', 'kind', 'tmdbId', 'title']),
    input: z.object({ nightId: z.number().int().positive(), kind, tmdbId: z.number().int().positive(), title: z.string().max(300) }),
    route: { method: 'POST', url: '/api/movie-nights/:id/picks' },
    request: (i) => ({ url: `/api/movie-nights/${i.nightId}/picks`, body: { kind: i.kind, tmdbId: i.tmdbId } }),
    summary: (i) => `Add ${i.title} to the movie night shortlist`,
  }),
  tool({
    name: 'choose_movie_night_film',
    description: 'Lock in the film for a movie night. It must be on that night\'s shortlist. Only the host or a manager can.',
    parameters: obj({ nightId: { type: 'integer', minimum: 1 }, kind: kindSchema, tmdbId: tmdbIdSchema, title: { type: 'string', description: 'The title, shown on the confirm button' } }, ['nightId', 'kind', 'tmdbId', 'title']),
    input: z.object({ nightId: z.number().int().positive(), kind, tmdbId: z.number().int().positive(), title: z.string().max(300) }),
    route: { method: 'POST', url: '/api/movie-nights/:id/choose' },
    request: (i) => ({ url: `/api/movie-nights/${i.nightId}/choose`, body: { kind: i.kind, tmdbId: i.tmdbId } }),
    summary: (i) => `Make it ${i.title} for movie night`,
  }),

  // ---- Downloads and stuck imports (managers) ----
  tool({
    name: 'list_downloads',
    description: 'The download queue with status and errors, or with history=true the finished, failed and removed ones.',
    parameters: obj({ history: { type: 'boolean' } }),
    input: z.object({ history: z.boolean().default(false) }),
    route: { method: 'GET', url: '/api/downloads' },
    request: (i) => ({ url: '/api/downloads', query: { history: i.history || undefined } }),
  }),
  tool({
    name: 'list_notices',
    description: 'The notification center: problems that need attention, such as failed imports, searches that found nothing, or files in Needs review.',
    parameters: obj({}),
    input: z.object({}),
    route: { method: 'GET', url: '/api/notices' },
    request: () => ({ url: '/api/notices' }),
  }),
  tool({
    name: 'list_importable_files',
    description:
      "Video files sitting in the downloads and watch folders (Downloads → Import), with what each file name suggests (title, season, episodes). review=true means it is in the Needs review folder because it matched no known episode.",
    parameters: obj({}),
    input: z.object({}),
    route: { method: 'GET', url: '/api/manual-import' },
    request: () => ({ url: '/api/manual-import' }),
  }),
  tool({
    name: 'title_activity',
    description: 'Recent search, grab and import history for a monitored title, to see why it is stuck.',
    parameters: obj({ monitoredId: { type: 'integer', minimum: 1 } }, ['monitoredId']),
    input: z.object({ monitoredId: z.number().int().positive() }),
    route: { method: 'GET', url: '/api/monitored/:id/activity' },
    request: (i) => ({ url: `/api/monitored/${i.monitoredId}/activity` }),
  }),
  tool({
    name: 'retry_import',
    description: 'Try the import of a failed download again (only for a failed download still in its download client).',
    parameters: obj({ downloadId: { type: 'integer', minimum: 1 }, title: { type: 'string' } }, ['downloadId', 'title']),
    input: z.object({ downloadId: z.number().int().positive(), title: z.string().max(500) }),
    route: { method: 'POST', url: '/api/downloads/:id/retry-import' },
    request: (i) => ({ url: `/api/downloads/${i.downloadId}/retry-import` }),
    summary: (i) => `Retry the import of ${i.title}`,
  }),
  tool({
    name: 'import_file',
    description:
      'Import one file from list_importable_files into the library as a movie, or as specific episodes of a show. Check the right tmdbId with search_titles first. mode defaults to the Media management setting.',
    parameters: obj(
      {
        path: { type: 'string', description: 'The path exactly as list_importable_files gave it' },
        kind: kindSchema,
        tmdbId: tmdbIdSchema,
        title: { type: 'string', description: 'The movie or show title, for the confirm button' },
        season: { type: 'integer', minimum: 0 },
        episodes: { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 1, maxItems: 50 },
        mode: { type: 'string', enum: ['hardlink', 'copy', 'move'] },
      },
      ['path', 'kind', 'tmdbId', 'title'],
    ),
    input: z.object({
      path: z.string().min(1).max(4000),
      kind,
      tmdbId: z.number().int().positive(),
      title: z.string().max(300),
      season: z.number().int().min(0).optional(),
      episodes: z.array(z.number().int().min(0)).min(1).max(50).optional(),
      mode: z.enum(['hardlink', 'copy', 'move']).optional(),
    }),
    route: { method: 'POST', url: '/api/manual-import' },
    request: (i) => ({ url: '/api/manual-import', body: { path: i.path, kind: i.kind, tmdbId: i.tmdbId, season: i.season, episodes: i.episodes, mode: i.mode } }),
    summary: (i) =>
      `Import ${i.path.split(/[\\/]/).pop()} as ${i.title}${i.season !== undefined && i.episodes ? ` S${String(i.season).padStart(2, '0')}${i.episodes.map((e) => `E${String(e).padStart(2, '0')}`).join('')}` : ''}${i.mode ? ` (${i.mode})` : ''}`,
  }),
  tool({
    name: 'import_finished_downloads',
    description: 'Run the downloads sweep now: imports finished downloads left in the downloads folder that match monitored titles. Answers with the counts, or with running: true when big copies keep it going in the background (the result then shows in Downloads → Import).',
    parameters: obj({}),
    input: z.object({}),
    route: { method: 'POST', url: '/api/manual-import/sweep' },
    request: () => ({ url: '/api/manual-import/sweep' }),
    summary: () => 'Import finished downloads now',
  }),
  tool({
    name: 'delete_importable_file',
    description: 'Delete a file from the downloads or Needs review folder, for junk or a wrong release. Permanent.',
    parameters: obj({ path: { type: 'string' } }, ['path']),
    input: z.object({ path: z.string().min(1).max(4000) }),
    route: { method: 'POST', url: '/api/manual-import/delete' },
    request: (i) => ({ url: '/api/manual-import/delete', body: { path: i.path } }),
    summary: (i) => `Delete ${i.path.split(/[\\/]/).pop()} from disk`,
  }),
  tool({
    name: 'search_title_now',
    description: 'Search the indexers now for a monitored title\'s missing movie or episodes.',
    parameters: obj({ monitoredId: { type: 'integer', minimum: 1 }, title: { type: 'string' } }, ['monitoredId', 'title']),
    input: z.object({ monitoredId: z.number().int().positive(), title: z.string().max(300) }),
    route: { method: 'POST', url: '/api/monitored/:id/search' },
    request: (i) => ({ url: `/api/monitored/${i.monitoredId}/search` }),
    summary: (i) => `Search the indexers for ${i.title}`,
  }),
];

export const TOOLS_BY_NAME = new Map(ASSISTANT_TOOLS.map((t) => [t.name, t]));

export const needsConfirm = (t: AssistantTool) => t.route.method !== 'GET';

/** Images and other bulky fields the model doesn't need, dropped to keep tool results small. */
const DROP = /^(poster|backdrop|still|logo|profile)(Path|Url|Override)?$|^(images|videos|posterPath|backdropPath|logoPath|profilePath|stillPath|sourceUrl)$/;
const MAX_ITEMS = 40;
const MAX_CHARS = 16_000;

/** A compact JSON string of an API result for the model. */
export function compactResult(value: unknown): string {
  const prune = (v: unknown, depth: number): unknown => {
    if (Array.isArray(v)) {
      const items = v.slice(0, MAX_ITEMS).map((x) => prune(x, depth + 1));
      return v.length > MAX_ITEMS ? [...items, `… ${v.length - MAX_ITEMS} more`] : items;
    }
    if (v && typeof v === 'object') {
      if (depth > 6) return '…';
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        if (DROP.test(k) || x === null || x === undefined) continue;
        out[k] = prune(x, depth + 1);
      }
      return out;
    }
    if (typeof v === 'string' && v.length > 1500) return `${v.slice(0, 1500)}…`;
    return v;
  };
  const text = JSON.stringify(prune(value, 0));
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}… (cut short)` : text;
}

/**
 * Calls a tool's route through app.inject with the caller's own credentials (a session cookie and
 * CSRF token for Buster, an API key for MCP), so the guard, validation and audit log all apply.
 */
export async function callTool(
  app: FastifyInstance,
  tool: AssistantTool,
  input: unknown,
  auth: { headers: Record<string, string>; ip: string },
): Promise<{ ok: boolean; status: number; content: string }> {
  const r = tool.request(input as never);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined && v !== '') qs.set(k, String(v));
  const res = await app.inject({
    method: tool.route.method,
    url: `${r.url}${qs.size ? `?${qs}` : ''}`,
    headers: r.body !== undefined ? { ...auth.headers, 'content-type': 'application/json' } : auth.headers,
    payload: r.body !== undefined ? JSON.stringify(r.body) : undefined,
    remoteAddress: auth.ip,
  });
  let body: unknown;
  try {
    body = res.json();
  } catch {
    body = res.body;
  }
  const ok = res.statusCode < 400;
  const content = ok ? compactResult(body ?? { ok: true }) : `${res.statusCode}: ${(body as { error?: string } | null)?.error ?? 'Request failed'}`;
  return { ok, status: res.statusCode, content };
}
