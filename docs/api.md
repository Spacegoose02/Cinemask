# API

Everything the web app does goes through the same JSON API, so scripts can do it too.

- **Reference:** open **Account → API keys → API reference** in the app (the `/developer` page), or import `/api/openapi.json` into Postman, Insomnia or Swagger UI. The description is generated from the running server, so it always matches your version.
- **Base URL:** your Cinemask address, for example `https://media.example.com`.

## Authentication

Create a key under **Account → API keys** and send it in a header:

```bash
curl -H "X-Api-Key: cmk_..." https://media.example.com/api/stats
# or
curl -H "Authorization: Bearer cmk_..." https://media.example.com/api/stats
```

Keys are never accepted in the query string, since URLs end up in logs.

| Rule | Why |
|---|---|
| A key acts as its owner, with the owner's **current** role. | Demote or disable someone and their keys follow at once. |
| **Read-only** keys can only send `GET`. | Safe for dashboards. |
| A key can be kept to **some parts** of the app (`scopes`: `library`, `requests`, `family`, `downloads`, `books`) or **act as a lower role** (`role`). Elsewhere it gets `403`. | Give a script or an AI assistant only what it needs. |
| Keys never reach account, session, key, settings, user or backup endpoints. Each endpoint's reference entry says whether keys can use it. | A leaked key can't take over the install. |
| Only a hash of each key is stored. A new key is shown once. | A database leak doesn't leak working keys. |
| Admins see and revoke every key in **Settings → API**, and can turn keys off entirely. | One switch stops all scripts. |

To make a limited key from a script of your own, `POST /api/auth/api-keys` (signed in, not with a key) takes `{"name", "access": "read" | "full", "expiresDays", "scopes": [...] | null, "role": "user" | "manager" | "admin" | null}`. Which routes each scope covers is in `SCOPE_AREAS` in `src/server/auth/apikeys.ts`; `/api/auth/me`, `/api/health`, `/api/openapi.json` and `/api/mcp` work with any key.

## AI assistants

Claude Desktop, Claude Code and other MCP assistants connect to `/api/mcp` with a key. See [AI assistants](ai-assistants.md).

## Examples

Request a movie (a full-access key):

```bash
curl -X POST -H "X-Api-Key: cmk_..." -H "Content-Type: application/json" \
  -d '{"kind":"movie","tmdbId":116149}' https://media.example.com/api/requests
```

Approve every pending request (a manager's full-access key):

```bash
for id in $(curl -s -H "X-Api-Key: $KEY" "$URL/api/requests?status=pending" | jq '.[].id'); do
  curl -s -X POST -H "X-Api-Key: $KEY" -H "Content-Type: application/json" -d '{}' "$URL/api/requests/$id/approve"
done
```

What's coming out this week:

```bash
curl -H "X-Api-Key: $KEY" "$URL/api/calendar?start=$(date +%F)&end=$(date -d '+7 days' +%F)"
```

## Radarr and Sonarr apps

Apps made for Radarr or Sonarr (Overseerr and Jellyseerr, LunaSea, nzb360, Home Assistant's Radarr and Sonarr integrations) can use Cinemask instead. In the app, add a Radarr or Sonarr server with:

- **Host and port**: Cinemask's.
- **URL base**: `/api/compat/radarr` for Radarr, `/api/compat/sonarr` for Sonarr.
- **API key**: a Cinemask API key of a manager or admin (Settings → API). A read-only key can look but not add.

What's there: system status, quality profiles, root folders, tags, the queue, movies and series (list, look up by `tmdb:`, `imdb:` or `tvdb:` or by name, add, update, delete), episodes, the calendar, and the search commands (`MoviesSearch`, `SeriesSearch`, `SeasonSearch`, `EpisodeSearch`). Anything added this way skips request approval, like a manager adding it in Cinemask, and is in the activity log. Ids are Cinemask's own, so an app that remembered Radarr's or Sonarr's ids needs the server set up again.

## Errors

Errors are JSON `{"error": "message"}` with the usual status codes: `400` invalid input, `401` missing or bad key, `403` not allowed for this user or key, `404` not found, `409` conflict (for example, already requested), `429` rate limited, `502` an outside service (TMDB, Plex…) failed.
