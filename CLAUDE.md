# Notes for contributors and coding agents

The app is called **Cinemask** (raccoon mascot). The head logo is the app icon (`src/web/public/icon-*.png`, `docs/icon.png`); the couch scene is `docs/logo.png` and `src/web/public/hero.png`.

## Layout

- `src/server`: Fastify API (TypeScript, ESM, Node 22).
  - `app.ts` builds the app; `index.ts` starts it. Tests use `buildApp` directly.
  - `db/`: SQLite via better-sqlite3 + Drizzle ORM. `schema.ts` holds table definitions; `migrations.ts` holds the SQL. **Add a new migration for every schema change and never edit a released one.** `test/schema.test.ts` fails if the two drift.
  - `auth/`: sessions, the access guard, local login, OIDC and Plex sign-in.
  - `settings/`: every setting is defined in `definitions.ts` (zod schema + list of secret fields). Secrets are encrypted with `/config/secret.key`.
  - `backup/`: archive creation, retention, remote copies and restore.
  - `library/` and `integrations/`: Plex/Jellyfin sync, TMDB/mdblist metadata, availability statuses.
  - `arr/`: the download engine (release parser, quality profiles, indexers, download clients, search, tracker, importer, naming).
  - `files/`: rename, rescan and delete for monitored titles. **Every file operation goes through `insideRoot()`** so nothing outside the configured media folders can be touched.
  - `books/`: book and audiobook requests (Open Library metadata), downloads through Shelfmark or the indexers, imports as `Author/Title (Year)`, and the Audiobookshelf mirror (`abs_items`) plus podcasts (Apple directory, subscribed through Audiobookshelf).
  - `api/`: `/api/openapi.json` (generated from the registered routes) and `/api/stats`. `notify/`: webhook events. `auth/apikeys.ts`: API keys; the guard decides which routes accept them (`config.apiKey`, default no for admin/owner and all of `/api/auth/*`).
  - `calendar/` and `health/`: the calendar feed and the Settings → Health checks.
  - `notices/`: the notification center. `outcomes.ts` records why each automatic search grabbed nothing (per episode, in `search_outcomes`) and raises a title's size limit when only bigger releases keep turning up; `service.ts` works out the notices fresh from stored state (no notices table, only `notice_dismissals`).
  - `fun/`: household ratings and reviews, movie nights (RSVPs and reminders), the trivia and scene games (answers never leave the server until a round is scored), Wrapped and badges (worked out from activity, no table).
  - `assistant/`: Buster, the chat assistant (Claude or Ollama). Its tools (`tools.ts`) call Cinemask's own API through `app.inject` with the person's session, so the guard, validation and audit log apply; a tool is offered only when the person's role may call its route, and anything that isn't a GET waits for a Confirm click. New tools go in `tools.ts`.
  - `mcp/`: `/api/mcp`, Cinemask as an MCP server for outside AI assistants. It serves Buster's tools (`assistant/tools.ts`) to API keys and passes each call on with the same key, so the guard applies; keys can be limited to scopes (`SCOPE_AREAS` in `auth/apikeys.ts`, add a new route area there) or a lower role.
  - `live/`: live updates over Server-Sent Events (`/api/events`). Successful writes and finished background jobs publish a topic (never data) to tabs whose role can see it; `src/web/lib/live.ts` maps topics to the queries to refetch. Add new query keys there.
  - `jobs/scheduler.ts`: all background jobs (backups, library sync, download tracking, RSS, health).
- `src/web`: React + Vite + TanStack Query + Tailwind v4. Theme colours are CSS variables in `styles.css`; new themes only redefine them (add the name to `lib/theme.ts` and `THEME_NAMES` in `auth/apikey-routes.ts`). Don't start client routes with `/api`, which the server reserves. Pages are loaded on first open with `lazyPage()` in `App.tsx`; add new ones the same way. The app is installable (`public/sw.js`, `lib/pwa.ts`); the service worker must never cache `/api`. Bump its `VERSION` when changing its caching rules.
- `docs/guide/`: the user guide. Its screenshots in `docs/screenshots/` come from `scripts/demo/` (a demo server with a made-up catalog, and a Playwright script); retake the affected ones when you change a page they show.
- `test/`: Vitest. `helpers.ts` has a browser-like `Client` that keeps cookies and sends CSRF headers.

## Rules that keep the app secure

1. **Every `/api` route declares `config: { access }`** (`public`, `user`, `manager`, `admin` or `owner`). The app refuses to start otherwise, and `test/access.test.ts` calls every route as each level to prove the guard holds. Prefer the lowest level that works, and never `public` unless the route must work signed out.
2. **Validate all input with zod** via `parse()` from `lib/validate.ts`.
3. **Integration credentials go in settings as secret fields**, never in plain columns or logs.
4. **No SQL built from strings.** Use Drizzle or prepared statements.
5. **Write an audit entry** (`audit()`) for anything an admin would want to trace.
6. **The browser sends `x-requested-with: fetch` and `x-csrf-token`** on every write (see `src/web/lib/api.ts`). Don't add endpoints that change state on GET, except OAuth redirects.
7. Add a test for each new permission rule.

## Roles

- `user`: browse and request.
- `manager`: approve requests, download, manage files, posters and collections.
- `admin`: settings, integrations and users. Only the owner can manage other admins.
- The owner (`is_owner`) is the first admin. It can't be demoted, disabled or deleted, can always use password sign-in, and alone can download or restore backups.

## Roadmap

`docs/ROADMAP.md` lists the phases. Work through them in order; later phases assume earlier ones.
