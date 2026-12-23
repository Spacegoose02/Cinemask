# Settings

For admins. [← Back to the guide](README.md) · For first-time setup, follow the order in [Installing Cinemask](../install.md#first-run).

Settings are grouped in tabs along the top, roughly in the order you'll need them: General, Media servers, Metadata, Media management, Quality, Indexers, Download clients, Books, Import, Requests, Users, Sign-in, Notifications, Assistant, API, Backups, Health and Activity log. Passwords, tokens and API keys are encrypted and never sent back to the browser: a saved one shows as "(saved)".

## Media servers

![Media servers](../screenshots/settings-media-servers.webp)

Connect Plex (use **Find my Plex servers** after pasting your token), Jellyfin, Emby or BingeBandit, then **Sync now**. Cinemask reads what you already have, so requests and Missing know what's there. A sync runs by itself on a schedule after that.

When the file Cinemask has for a movie is a theater copy (CAM, telesync, telecine or screener), each sync labels it **Theater copy** on your servers (a label in Plex and BingeBandit, a tag in Jellyfin and Emby), and BingeBandit also shows it as the edition beside the title, like "Theater copy (Telesync)". Once a proper release replaces the file, the next sync takes the label off again.

## Quality

![Quality profiles](../screenshots/settings-profiles.webp)

Quality profiles say which releases are good enough and which to prefer. The defaults suit most families. Profiles and custom formats can follow the **TRaSH Guides** and stay in sync with them every week. Size limits for movies and episodes, and what happens when only bigger releases turn up, are in Media management.

## Users and invites

![Users](../screenshots/settings-users.webp)

**Make an invite link** for someone and they create their own account, with a password or with Plex. You choose their role and age limit, how many times the link works and when it expires, and whether joining also shares your Plex server or makes them a Jellyfin or BingeBandit account.

For each person you can change the role, let them skip approval for movies or shows, allow 4K requests, set request limits, reset their password, or disable or delete the account. Only the owner can manage other admins. Sign-in has single sign-on (OpenID Connect) and Sign in with Plex, covered in [Single sign-on](../sso.md).

## Only English titles (or another language)

Settings → Metadata → **Only show shows and movies originally in** hides TMDB titles in other languages from Home rows, Search, Discover and recommendations for everyone. Each person can follow that default, choose another language or see every language under Account → Shows and movies. Titles already on the server, in lists and in collections always show.

## Health

![Health](../screenshots/settings-health.webp)

Health checks every connection, the media and downloads folders, disk space, hardlinks, failed downloads and backups, and puts a **Fix** button next to anything that needs one. In the demo above the folders don't exist and no indexer is set up, so those show as problems. Problems also raise a dot on Settings in the sidebar.

## API and Home Assistant

![API reference](../screenshots/api-docs.webp)

Each person can make API keys under Account → API keys, and admins see them all under Settings → API. The full reference, generated from the app itself, is at **/developer** (and `/api/openapi.json` for Postman or Swagger). See [API](../api.md) and [Home Assistant](../home-assistant.md). **Allow AI assistants** lets Claude Desktop, Claude Code and other MCP assistants connect with someone's key (see [AI assistants](../ai-assistants.md)).

## Backups

Cinemask backs itself up every night and before every upgrade. Set a passphrase to encrypt the archives and a second location (a folder or S3) for copies off the server. Only the owner can download or restore a backup.
