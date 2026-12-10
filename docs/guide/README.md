# Cinemask user guide

A tour of Cinemask 0.48 for everyone in the house, and for whoever runs it. The screenshots come from a demo server with a made-up family and made-up titles (see [Refreshing the screenshots](#refreshing-the-screenshots)).

![The home page](../screenshots/home.webp)

| Guide | For | What it covers |
|---|---|---|
| [Watching and requesting](watching-and-requesting.md) | Everyone | Home, Discover, title pages, requests, the calendar, the library, themes, your account and the phone layout |
| [Family time](family-time.md) | Everyone | Ratings and reviews, movie nights, games, Wrapped and Buster the assistant |
| [Running downloads](managing-downloads.md) | Managers | Approving requests, Monitored, Missing, Downloads, Notifications and Now playing |
| [Settings](settings.md) | Admins | Media servers, quality profiles, users and invites, health checks and the API |

Setting Cinemask up for the first time? Start with [Installing Cinemask](../install.md), then come back here.

## Who can do what

Everyone gets one of three roles. Each page in this guide says which role it needs.

- **User**: browse, search, request, rate, plan movie nights, play games.
- **Manager**: everything a user can do, plus approving requests, downloads, files, posters and collections.
- **Admin**: everything, plus settings, integrations and users. The first admin is the **owner**, who can't be locked out and alone can download or restore backups.

A user's sidebar is shorter than a manager's or admin's, because pages they can't use aren't shown.

## Refreshing the screenshots

The pictures in this guide are made by two scripts in `scripts/demo/`, so they can be taken again after the interface changes:

```bash
npm run build:web
npx tsx scripts/demo/server.ts           # a demo Cinemask on http://localhost:7979
npx tsx scripts/demo/screenshots.ts      # in a second terminal; writes docs/screenshots/*.webp
```

The demo server answers TMDB and Plex itself from `scripts/demo/catalog.ts` and draws its own posters, so it needs no API keys and no real artwork appears. Pass shot names (`npx tsx scripts/demo/screenshots.ts home calendar`) to take only some. If Playwright can't find its browser, set `CHROMIUM_PATH` to a Chromium binary.
