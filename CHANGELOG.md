# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.53.1] - 2026-12-23

### Fixed
- **Import all matches and importing a single file no longer end in "Gateway Time-out".** Behind a reverse proxy, copying big files to another disk outlasted the proxy's wait (often 60 seconds) and the page showed an error while the import carried on unseen. Both now answer straight away when the copy takes longer than a few seconds, keep importing in the background, and the page shows the result when it's done. Import all matches also shows that it is still running if you leave Downloads → Import and come back.
- **Poster cards no longer say "On server" for titles that aren't.** Cards in Home's **Upcoming** and **My requests** rows had no availability and fell back to "On server". Upcoming now shows the same badge as the title's page, My requests only says "On server" once a request is available, and a card that doesn't know shows no badge instead of guessing.

### Changed
- **Movies showing in theaters say "In theaters".** A movie that isn't on the server, is out in cinemas and isn't on streaming or disc yet shows "In theaters" on its card and page instead of "Not on server". With no streaming or disc date known it counts for 60 days after the theatrical date.

## [0.53.0] - 2026-12-23

**Update soon if you use Overseerr, Jellyseerr or LunaSea:** removing a title from them could delete its files from disk. See the first fix below.

### Fixed
- **Removing a title from Overseerr, Jellyseerr or LunaSea no longer deletes its files.** The Radarr- and Sonarr-compatible API read `deleteFiles=false` as yes and deleted the title's folder. Yes/no query values (`false`, `0`, `no`, `off`) are now read as written everywhere, and anything else is refused.
- **Remove on the Downloads page no longer always blocklists the release.** It only does when you pick Blocklist.
- **A Buster chat keeps working after an answer is cut short.** When Claude's answer stopped in the middle of a tool call, every later message in that chat failed.

### Added
- **Pick the quality when adding a movie or show.** **Download**, **Request** and **Monitor only** on title cards and pages now ask which quality profile to use, starting on the default. A person's pick is kept on their request and preselected when a manager approves it, and 4K profiles need the 4K permission.
- **For you: recommendations from what you love.** A new **For you** page recommends movies and shows starting from your favorites (titles you rated four or five stars, plus your watchlist), titles you pick yourself (up to 12, remembered on that device), or one of the shared lists. Titles several favorites point to come first, and each card says which favorites it's because of. Pick movies, shows or both, and hide what's already on the server. **More like this** on every title's page starts from that title.
- **Ask Buster for picks.** With the assistant turned on (Settings → Assistant), For you can hand the same starting point to Claude or your Ollama model, with an optional line about what you're in the mood for. Buster chooses titles with a reason for each, starting from TMDB's candidates, and every pick is matched to a real TMDB title before it shows, so made-up titles never appear. Age limits, the language setting and the assistant's lowest role all apply, and asks are rate limited. Buster's chat can also recommend from favorites, a list or named titles, and list the shared lists.
- **Use Cinemask from Claude and other AI assistants.** Claude Desktop, Claude Code and any assistant that speaks MCP can connect to `/api/mcp` with an API key and use Buster's tools: search, request, movie nights, and for managers the download and import tools. An assistant only sees the tools its key could use, every call goes through the same permission checks as the rest of the API, and changes it makes show in the activity log with the key's name. **Account → Connect an AI assistant** has copy-ready setup, admins can turn it off in Settings → API, and [docs/ai-assistants.md](docs/ai-assistants.md) explains it all.
- **API keys with limits.** A new key can be kept to some parts of Cinemask (library and discover, requests and issues, family, downloads and files, books, music and YouTube), and a manager's or admin's key can act as a lower role. Settings → API shows each key's limits.

### Changed
- Dependencies updated to their latest minor and patch versions.

## [0.52.0] - 2026-12-19

### Added
- **Theater copies say so on your media servers.** When the file Cinemask has for a movie is a CAM, telesync (TS), telecine or screener copy, each library sync labels it **Theater copy** in Plex and BingeBandit and tags it in Jellyfin and Emby. BingeBandit also shows it as the edition beside the title, like "Theater copy (Telesync)", keeping any edition you typed yourself. Once a proper release replaces the file, the next sync takes the label off again.

## [0.51.0] - 2026-12-15

### Added
- **Take the best available quality when a title never comes in its profile's quality.** Some shows (Rocket Power, say) only exist in 480p or on DVD, so every search used to reject every release under an HD profile. After a number of searches in a row that found only lower-quality releases (Settings → Media management, default 3, the first at least a day earlier), the title takes the best of them. Its profile is unchanged, so a better copy still upgrades it. The Rejected notice offers **Take the best available** to do it right away, a notice says when it happened with Undo, and each title can choose auto, now or never.

## [0.50.0] - 2026-12-15

### Added
- **Only show shows and movies in one language.** Settings → Metadata has **Only show shows and movies originally in**, which hides titles in other original languages (English only, say) from Home rows, Search, Discover and recommendations for everyone. Each person can follow that default, pick another language or see every language under Account → Shows and movies. Discover asks TMDB for that language directly so pages stay full, and picking a language in its filters, including **Any language**, wins. Search says how many matches in other languages were hidden. Titles already on the server, in lists and in collections always show.

## [0.49.0] - 2026-12-12

### Added
- **A user guide with screenshots** in [docs/guide](docs/guide/README.md): every page for the family, managers and admins, with 26 current screenshots (desktop, phone and two themes). The README has a screenshot gallery.
- **A demo server for screenshots** (`scripts/demo/`): runs Cinemask with a made-up family, library and catalog, with no API keys and no real artwork, and retakes every screenshot in the guide with one command.
- **Size on disk in the Library.** Sort the Library by **Size on disk** (biggest first), and see how much room each title takes under its poster, on its page, and for each season of a show. Sizes come from what Plex, Jellyfin, Emby and BingeBandit already report during library sync, so nothing walks the disk; they fill in after the next sync. A title on two servers counts once.
- **Freezes are logged with their cause.** If anything holds the server up for more than a second, the log says how long and which requests and background jobs were running then, so a freeze can be traced from the container log.
- **Mark broken.** A movie or episode file that won't play can be marked broken. Cinemask blocklists that copy, opens or joins a problem report so it shows in Problems, and grabs a different copy that replaces the file when it's imported. Episode rows show their open problem reports.
- **Summary, poster and backdrop for titles with no metadata.** YouTube shows on Plex, and anything else TMDB has nothing for, used to show an empty card. Managers can now set a summary, poster and backdrop from a link or an upload. Matched titles can get a summary and backdrop too. Uploads are checked, re-encoded as JPEG and capped at 10 MB, and what you set survives metadata refreshes and library syncs.

### Changed
- The README and install guide no longer quote old version numbers (0.10 and 0.11).

### Fixed
- **Library pages that look through every title no longer freeze Cinemask.** Finding titles split over two folders (Library → Duplicates) compared every title with every library folder name, about 14 ms per title with a few thousand folders, all in one go: tens of seconds with a large library, during which no page could load. Folder names are now matched from a prepared list (about 1 ms per title), and this check, the duplicate finder and the Storage page's size totals go through the library one title at a time and read file sizes in the background, so the app keeps answering while they run.
- **Files ffprobe can't read are marked unreadable.** They used to stay "Not read yet" and were retried forever, which held up file details for other titles.

## [0.48.3] - 2026-12-10

### Changed
- **Cinemask opens faster.** Pages now load when they're first opened, not all at once, so the first visit downloads about 40% less (the main script went from 860 kB to 500 kB). App files are sent compressed (Brotli or gzip), and the browser keeps them until the next update instead of checking again on every visit.

### Fixed
- **Pages full of posters no longer hold up the server.** Each poster asks whether its title is already in the library, and with thousands of folders in the library each answer took about 100 ms of the server's full attention, one after another, so a page of 20 posters refreshing every few seconds kept Cinemask busy most of the time. The library folder names are now matched from a prepared list (about 1 ms each), an old list is refreshed in the background instead of making a request wait for the network share, and the app doesn't ask again for 30 seconds unless something changed.
- **Imported usenet downloads no longer pile up in the downloads folder.** Once a usenet download is in the library, Cinemask deletes what's left of it: the RAR or 7z archives it was unpacked from, and the episodes of a season pack the library already had. The downloads folder sweep clears out ones imported earlier too, an hour after they last changed. Torrents are left alone so they can keep seeding. Turn it off with **Clean up usenet downloads after importing** in Settings → Media management.
- **Full Blu-ray disc copies are no longer grabbed.** Releases named as a whole disc (BDMV, BD25/BD50, COMPLETE BLURAY, or a Blu-ray with the disc's own AVC/VC-1 video and no encode) are rejected in search, since Cinemask can only import video files. One that slips through is recognised when it finishes (a BDMV folder or .m2ts files), blocklisted and searched for again instead of failing with "No video files found".
- **A page that crashes no longer leaves a blank screen.** It shows a Reload button, and opening another page from the menu still works.

## [0.48.2] - 2026-12-08

### Security
- **Fixed a sign-in bypass on the API.** The access check decided whether a request was an API call from its raw address, but the router decodes percent-encoded characters first, so an address such as `/%61pi/users` reached the `/api/users` handler without any sign-in, role or CSRF check. Anyone who could reach Cinemask could read and change data that way. The check now goes by the route that actually matched, and a test calls every route through encoded addresses at each level. Update right away if Cinemask is reachable from outside your home network.

## [0.48.1] - 2026-12-07

### Fixed
- **Cinemask no longer locks up while it imports.** Importing copied each video synchronously, so while a file was copied from the downloads share to the library share (minutes for a large episode over the network) nothing else could run: pages hung, the app showed it couldn't reach the server, and the downloads folder sweep could keep it that way for hours working through a backlog. Copies, moves and links now run in the background so the app keeps answering, the sweep pauses between releases, and only one sweep runs at a time. Copies are written as `.partial` and renamed when complete, so Plex and Jellyfin never pick up half a file.

## [0.48.0] - 2026-12-06

### Added
- **Family night shortlists.** Plan a movie night before you've picked the film with **Plan a family night**, then everyone adds what they'd like to watch: type a title ("The Santa Clause", "The Grinch") or start from a ready-made list of what's on the server (Family favorites, Holiday movies, Not watched yet, Short and sweet, Fine for little ones, Just added). Each title shows its runtime, age rating, genres, the family's stars and its votes. Kids profiles can only add titles rated for their age.
- **Ways to decide.** One 👍 vote each, a random **Spin**, a **Knockout** where everyone coming takes turns crossing one off, or **Ask Buster**: he reads the shortlist, asks about the mood, the youngest viewer and how late it can run, suggests a pick and a runner-up, and offers to lock it in (with a Confirm click). The host or a manager taps **Lock it in** to settle the night.

## [0.47.1] - 2026-12-06

### Fixed
- **Shows filed by year stay filed by year.** TMDB numbers some long-running shows 1, 2, 3… (Looney Tunes, for one) while TheTVDB, Plex and most libraries file them by year (`Season 1936`, `S1936E05`). Cinemask now notices when a show's folder or media server goes by year and keeps it that way: imports go into the year folder and are named `S1936E05`, releases and files named by year are matched to the right episode, episodes already in year folders are found by Rescan, and the media server's year-numbered episodes count as already there, so they aren't downloaded again. Searches for these shows ask indexers for the year numbering too.
- **Fix season folders.** A show filed by year whose episodes were put in numbered folders (`Season 01`…`Season 13`) gets a **Fix season folders** button in its Files section. It shows each move first, then moves the episodes (with their subtitles) into their year folders and removes the numbered folders left empty. Where the year folder already had a copy of the episode, the larger file stays and the other goes to the recycle bin.

## [0.47.0] - 2026-12-06

### Added
- **Buster, the chat assistant.** Tap the raccoon in the corner to ask for something to watch, look up titles, see what's new and request movies and shows. Managers can also ask why a download is stuck: Buster reads the queue, Notifications and the files in Downloads → Import (Needs review included), then offers to retry the import, import a file as the right episodes, run the downloads sweep or search again. He only gets the tools the person's role already has, acts with their own session (so everything lands in the audit log under their name), and anything that changes something waits for a **Confirm** click. Chats are private to each person. Turn it on in **Settings → Assistant** with an Anthropic API key (Claude Opus 5.5 by default; Sonnet 5.5 and Haiku 5.5 cost less) or an Ollama server on your network, and choose who can chat.

## [0.46.0] - 2026-12-06

### Added
- **Finished downloads left in the downloads folder are imported.** Every 10 minutes Cinemask looks through the downloads folder and its category folders (such as `tv` or `completed`) for finished releases that match a movie or show it monitors, including ones whose import failed, ones the download client dropped before they were imported, and ones grabbed by another app. Multi-episode files, season packs and show names with a year (`Wild.Kratts.2018.S05E17`) are matched. Episodes Cinemask doesn't know go to Needs review as before, and anything that matches nothing it monitors stays for Downloads → Import. **Import all matches** on Downloads → Import runs it at once, and it can be turned off in Settings → Media management.
- **Emptied release folders are cleaned up.** After an import that moves the files, and during the sweep, a release folder holding only leftovers (.nfo, artwork, subtitles, nothing at all) is removed. Category folders and anything with a video or archive in it are never removed.

### Fixed
- **Manual import shows progress when you pick a title.** While the server looks the show up on TMDB and copies the file, the title you picked says it's importing and the others dim, so a slow import no longer looks like a click that did nothing. The guessed title now comes from the release folder the file is in, not the top folder (a client's "completed" folder, say), and long file names no longer push the dialog's close button out of view.

## [0.45.1] - 2026-12-02

### Changed
- **Changing a title's folder rescans the media server.** When a new root folder in Folder, size and more moves the files, Cinemask now asks Plex or Jellyfin to rescan and records the move in the audit log, as Move to folder does. Move to folder is now hidden for monitored titles and stays for titles Cinemask only found on disk.
- **Manual and RSS searches feed Notifications.** A manual search records why nothing fit (too big, rejected or not found) for episodes that are still wanted, so the Notifications page matches what the search showed. RSS sync does the same when it matches a release it can't grab, such as one over the size limit.

### Fixed
- **The hourly missing search could stall.** It took the 30 titles searched longest ago and then dropped those with nothing wanted. Complete titles are never searched, so they stayed at the top and the hourly search could end up searching nothing. It now skips past them until it has a full batch.

### Security
- **tar updated to version 8.** Older tar versions had several high-severity flaws where a crafted archive could create symlinks outside the extraction folder. Cinemask uses tar for backups and restores.

### Dependencies
- @fastify/static moved to version 11, and 9 other packages got minor and patch updates, including vite 8.4 and vitest 5.1.2.

## [0.45.0] - 2026-11-30

### Added
- **Notification center.** A new Notifications page for managers (with a badge for what needs you) gathers everything standing between you and a full season or a complete collection: releases that were found but are all over the size limit, big downloads waiting for a yes, searches where every release was rejected (with the main reason, such as no seeders or the wrong quality), searches that found nothing, failed and stalled downloads, files waiting for review, seasons with gaps, and collections missing a movie. Each one has a quick action where it makes sense: Grab anyway, Raise limit for this show, Search again, Download it, Import again, Get missing movies, or Dismiss. A dismissed notice comes back when its problem changes (a new episode joins it, say).
- **Size limits that adapt.** When big releases are set to "Ask me first" or "Don't download it" and a title's searches keep finding only releases over its limit (2 searches in a row by default), its own limit is raised to fit the smallest one, rounded up to the next 0.5 GB and never past a cap (10 GB per episode, 40 GB per movie). That search then grabs it, and later episodes come in by themselves. Each raise shows in the notification center with an Undo, which also stops that title being raised again. Set it up in Settings → Media management, or turn it off per title under Folder, size and more.
- **Search tolerates small typos.** When exact hits come up short, Library search falls back to close matches that allow for small misspellings, word starts and spacing. TMDB only matches whole words and word starts, so when it finds little, search asks again with looser queries and the closest library title, keeping only close matches. The page says when it is showing close spellings.

## [0.44.0] - 2026-11-28

### Added
- **Person pages for cast members.** Clicking a face in a title's Cast row opens a page with their photo, bio, birth and death dates, birthplace, a Known for row and the full filmography, acting and crew, filterable by movies or TV. Every credit is a normal title card with its on-server status and Request button, plus the role played. Talk show and news guest spots and adult titles are left out, and kids profiles only see titles their age limit allows.
- **Holiday filter in Discover.** Discover can filter by holiday, such as Christmas or Halloween, alongside any channel, service, genre or sort. In the weeks before Christmas or Halloween, a one-tap "New Christmas movies" (or Halloween) pick appears.

### Changed
- **Card Download asks which library.** A manager with several library folders gets the same "Which library?" prompt as on the title page, right on the card, instead of being sent to the title page. The Request and Download buttons on cards are now always visible instead of waiting for hover.
- **Newest in Discover stops at today.** It now opens on titles that are already out, not ones announced for years ahead.

### Security
- **Safer outgoing requests.** Ids placed into TMDB, mdblist and MusicBrainz request paths are now URL-encoded, and person ids must be whole numbers before they reach TMDB, so no input can change the path of an outgoing request.

## [0.43.0] - 2026-11-28

### Added
- **Request from poster cards.** Cards for titles that aren't on the server have a Request button, or Download for managers. On touch screens it is always visible. With a mouse it appears on hover or focus. It sends the usual request, so approval, limits, the streaming rule and "me too" all still apply. Managers with several library folders are taken to the title page to pick one. Cards show "Requested" using a new `GET /api/requests/open`, which lists titles only, no names, at user level.

### Fixed
- **Title pages stalled the whole server.** Each title lookup read every library root folder to find the title's folder. On a large network share that took about 650 ms and blocked everything else, so with several tabs open, requests and health checks timed out and the browser showed NetworkError. Read-only lookups now reuse the folder listing for 15 seconds. Anything that changes files still reads fresh.
- **"Can't reach Cinemask" during busy minutes.** The general rate limit also covered the app's own files, so the service worker could show the offline page. It now applies to `/api` only, and the limit went from 600 to 3,000 calls a minute per address, so opening many titles at once never trips it. Sign-in and other sensitive routes keep their own low limits, and proxied posters don't count.
- **Clearer connection errors.** The browser's bare "NetworkError when attempting to fetch resource" now says the server couldn't be reached.
- **Unhandled promise rejections no longer stop the server.** They are logged instead.

If Cinemask runs behind a reverse proxy, make sure `TRUST_PROXY=true` is set, otherwise every user shares the proxy's address for rate limits.

## [0.42.1] - 2026-11-27

### Fixed
- **Indexer priority from Prowlarr.** The Prowlarr sync never read Prowlarr's priority, so every synced indexer kept the default of 25. Each sync now copies the priority, kept within 1 to 50, including onto indexers that already exist.

## [0.42.0] - 2026-11-25

### Added
- **Recently watched API (`GET /api/playing/recent`).** Lists the movies and shows watched most recently (finished plays only, one row per show with its latest episode) with TMDB posters, who watched and when. Managers and API keys can read it, so dashboards like DashDen can show Recently watched without Tautulli. `limit` is 1 to 50 (default 12).

## [0.41.0] - 2026-11-23

### Added
- **Choose folder.** A title's Seasons (or Files) section has a Choose folder button that browses your media folders and points the title at the folder you pick, then links the episodes or movie file already in it. Only folders inside the configured root folders can be listed or chosen (symlinks out of them are refused), a folder another title uses can't be taken, and only managers and admins can use it. Each change is in the audit log.
- **Library import (Monitored → Library import).** Lists every folder in your TV or movie folders that no monitored title uses yet, with a suggested title for each (matched on words in the name, the year, or a `{tmdb-…}` tag). Tick the rows, fix any guesses, and import them all at once. Nothing is moved, renamed or downloaded.
- **Open library titles with no TMDB match.** Titles Plex, Jellyfin or Emby left unmatched (often the ones without posters) now open a library page with server details, episodes and Fix match. Managers also see the files as the media server reports them. Library sync also looks these titles up on TMDB by name and takes only a confident match (same title, year within one), so most get posters on their own.
- **Air date on every episode row.** Episodes that have aired show "Aired YYYY-MM-DD" next to their quality and size, or next to the Missing label, the way upcoming ones show "Airs YYYY-MM-DD".

### Fixed
- **Existing folders and episodes that weren't picked up.** A folder whose year is one off from TMDB's ("Show (2020)" for a show TMDB dates 2021) is now found. In season folders, episodes named "Episode 5", "E05" or "05 - Title" are matched, and "Specials", "S01" and "Series 1" folders count as seasons. Rescan folder now says when no folder was found instead of "Found 0 new files".
- **Fix match refused a TMDB entry held by an empty row.** If another monitored row already had that TMDB id but nothing on disk, that row is now merged into the title being fixed, and its requests and downloads move over. A row with its own files still blocks the rematch, and the error now names it.

## [0.40.0] - 2026-11-22

### Added
- **Missing page (Wanted → Missing).** Lists every monitored episode that has aired and every monitored movie that is out but has no file on disk and isn't on Plex or Jellyfin. Episodes are grouped by show, with counts. You can search one episode, a season, a whole show, or everything missing.
- **Library completeness filters.** The Library can show only complete titles, titles with missing episodes, or titles that aired in the last 60 days. A show counts as complete when every monitored episode that has aired is on disk or on a media server, the same rule the Missing page uses. A movie on a media server always counts as complete.
- **Age rating on title pages.** A badge next to the genre and runtime shows the certification, or "Not rated". When none is stored yet, it is worked out from TMDB.

### Changed
- **Dependency updates.** web-push moved to version 4 and @simplewebauthn/server to version 14, and 19 other packages got minor and patch updates. Passkey checks work as before.

## [0.39.0] - 2026-11-21

### Added
- **Invite links can also make a BingeBandit account.** Like the Jellyfin option, an invite can now create a BingeBandit account with the same username and password, using the admin API key from Settings. It is always a regular account, never an admin, and only for password sign-ups. If BingeBandit refuses, the Cinemask account is still made and the reason is noted on the invite.

## [0.38.0] - 2026-11-16

### Added
- **`GET /api/storage/disks` for dashboards.** Returns only each media folder's disk size and free space. `/api/storage` works out the size of every movie and episode file, which on a big library holds the whole server up for several seconds; a dashboard polling it made other requests (the health badge, movie night) time out.

## [0.37.0] - 2026-11-15

### Added
- **BookBandit as the ebook library.** Settings → Books has a BookBandit card: its address, an optional address for browser links, and a BookBandit account for Cinemask to sign in with (BookBandit has no API keys; the password is encrypted and never sent back to the browser, and the session token is kept in memory only). Books gets an **Ebooks** tab showing what's in BookBandit with covers and an Open in BookBandit link, synced hourly or with Sync with BookBandit. Search says "Ebook in BookBandit" and refuses a duplicate ebook request, a waiting ebook request is marked ready when the book turns up there, and an admin account lets Cinemask ask BookBandit to scan right after it imports an ebook. Settings → Health checks the connection.

## [0.36.1] - 2026-11-15

### Fixed
- **Calendar showed movies as missing when Plex or Jellyfin had them.** The calendar only looked at Cinemask's own movie file, so a movie the media server lists (in a separate Christmas library, say) showed as missing while its page said On server. It now checks the synced library, as the Monitored page does.

## [0.36.0] - 2026-11-13

### Changed
- **One collection across Plex, Jellyfin and BingeBandit.** Importing a collection now joins the one already linked to that server, or the one with the same name in the same library, instead of making a copy: Cinemask's name and titles stay, the server's titles are added, and it starts syncing there. Existing copies are merged when Cinemask starts, after each import and before the nightly sync, keeping every server link. Servers that are switched off are skipped instead of logging an error every night.
- **Faster Collections page.** The list loads its mosaic posters in one query, covers from Plex, Jellyfin, BingeBandit and Audiobookshelf are shrunk to grid size and cached on disk, and the list is reused for five minutes (live updates still refresh it when something changes).
- **Faster Monitored, Calendar and Airing on big libraries.** The Monitored page works out missing episodes inside the database instead of loading every episode from every media server first, and only reads the columns its grid shows. The Calendar looks up the shows of the month in one go instead of one by one. On a test library of 3,300 monitored titles and 96,000 server episodes, Monitored went from about 300 ms to 60 ms, a busy calendar month from 550 ms to 190 ms and Airing from 85 ms to under 1 ms. New indexes back these lookups.
- **Open tabs refetch less.** Background jobs that run every minute or few (download tracking, RSS, now playing, book queues, YouTube) only tell open tabs to refresh when they actually changed something, and a download that just moved along refreshes the download views instead of Monitored, Calendar and every title page. Tiles on the Monitored page skip layout while off screen, and posters on Requests, Issues, Calendar and other lists load as they scroll into view.

### Fixed
- **Collection covers stay up when a server is down.** Cached covers keep showing when Plex, Jellyfin or BingeBandit fails or is switched off, and a cover that won't load falls back to the poster mosaic.

## [0.35.3] - 2026-11-11

### Changed
- **Unmatched episodes wait for review instead of failing the download.** When a finished download has a file Cinemask can't match to a known episode (the episode isn't synced yet, or the file is misnamed), the file now goes to a **Needs review** folder inside the downloads folder (hardlinked by default, so torrents keep seeding) and the download is marked imported with a note saying what's waiting. Downloads → Import lists these files first, already guessed as an episode of the right show. Pick the season and episode and it moves into the library (the show's review folder goes once it's empty), or delete it.

### Fixed
- **New episodes show up without a rescan.** Opening a season that TMDB lists more episodes for than Cinemask has synced now syncs it on its own, instead of asking you to press Rescan folder. When the twice-daily refresh adds episodes it also scans the folder, so files already on disk are matched before the missing search would download them again.

## [0.35.2] - 2026-11-11

### Fixed
- **Missing episodes in Seasons.** Shows managed with "Manage this show" but not monitored never picked up episodes TMDB added later, so those episodes were missing from the Seasons section and their files on disk weren't matched. The twice-daily refresh now updates every managed show's episode list (unmonitored shows still never search), Rescan folder updates it first so new files match right away, and an open season also lists episodes and seasons TMDB has that haven't been synced yet.

## [0.35.1] - 2026-11-11

### Changed
- **One Seasons section on show pages.** Managers no longer see a show's seasons twice (Seasons, then Files) plus a separate "What's in the files" list. Folder actions (Read files, Fetch subtitles…) sit at the top of Seasons, each season has its Search, Manual, Upgrade and Delete buttons, and each episode shows its file, what's in it and whether it's been watched. Everyone else, shows that aren't managed, and movies look the same as before.

## [0.35.0] - 2026-11-10

### Added
- **Watchmask.** Connect your Watchmask in Settings → Metadata with an app token that has only the lists:read and lists:write permissions (it can be locked to the lists Cinemask may change). Managers then get "Add to <your default list>" and a Watchmask lists picker on every movie and show page, so a new Lifetime movie can go straight onto your Watchmask Lifetime list. Managers can also follow a Watchmask list on Lists by pasting its link, such as track.example.com/list/68, with the same scheduled sync and optional auto-download as other lists. Adds and removals are in the audit log, and only links on the connected Watchmask address are followed.

### Fixed
- **Cinemask freezing with several tabs open.** Each open tab (and the installed app) kept its own live-updates connection, and a browser opens at most six connections to a server reached over plain HTTP. With six or more Cinemask tabs open, every page waited forever and the app looked locked up until tabs were closed. Now one tab holds the live connection and shares what it hears with the others, and another tab takes over when it closes. The live connection also reconnects by itself after a reverse proxy errors while Cinemask restarts.

## [0.34.1] - 2026-11-08

### Fixed
- **YouTube downloads.** Every YouTube video (channel subscriptions and trailers) could fail with "This video is not available". YouTube now only serves most videos, made-for-kids ones especially, to players that can run its JavaScript, and yt-dlp only looks for Deno by itself. Cinemask now hands yt-dlp the Node that already runs it.

## [0.34.0] - 2026-11-08

### Added
- **Specials.** A show's specials (season 0) are now listed with its episodes, unmonitored. Monitor them one at a time, or pick season 0 with the show's seasons, and they're searched for, downloaded and imported like any other episode.
- **Weekly email.** With email set up, people can turn on a weekly email in Account → Notifications: what arrived on the servers this week, what's coming out in the next, and any movie nights. Kids profiles only hear about titles for their age. Settings → Notifications picks the day and hour, and "Send me this week's" shows what it looks like.
- **TRaSH Guides.** Settings → Quality can make a profile from one of the TRaSH Guides' recommended profiles (for movies or shows), with their qualities, custom formats and scores, or bring an existing profile in line with one. Profiles that follow the guides are synced every Sunday (or with Sync now), so new release groups and formats arrive by themselves. Formats Cinemask can't check, such as "original language", are left out and listed.
- **Two-factor sign-in.** Account → Two-factor sign-in sets up an authenticator app (scan the QR code) and passkeys (Face ID, Touch ID, Windows Hello, a phone or a security key), with ten one-time recovery codes. A password then needs a second step; a passkey can also sign in on its own ("Sign in with a passkey"). Codes can't be reused, and five wrong codes end the attempt. Admins can reset someone's two-factor in Settings → Users (only the owner can for admins). Single sign-on and Plex leave the second step to them.
- **Trakt.** With a Trakt app in Settings → Metadata, people can link Trakt in Account → Watchlist (type a code at trakt.tv/activate) so what they add to their Trakt watchlist becomes a request, like Plex watchlists. Managers can add Trakt lists and charts (trending, popular, anticipated…) on Lists by pasting their trakt.tv link.
- **Invite links.** Settings → Users makes invite links: whoever opens one makes their own account, with a password or with Plex. Each link sets the role and age limit, can be used once or many times and can expire, and can share the Plex server (all libraries or chosen ones) with people who join with Plex, or make them a Jellyfin account with the same username and password. The list shows who joined with each link.
- **Now playing.** A new Now playing page for managers shows who's watching what on Plex and Jellyfin right now: progress, device, quality, bandwidth, whether it's away from home, and whether it's played directly or transcoded. Admins can stop a stream with a message. Watch stats cover the last week, month, quarter or year: plays and hours per person, most watched titles, plays per day, players, and how much was transcoded, with a history of recent plays.
- **Emby.** Settings → Media servers can connect an Emby server next to Plex and Jellyfin. Its titles count as available, it's rescanned after imports, it shows in Now playing and Settings → Health. Collections, posters, invites and watchlists stay Plex and Jellyfin only for now.
- **Poster overlays.** Settings → Media servers can put badges on posters, Kometa-style: the resolution (4K, 1080p…), the TMDB score, a "New" or "New episodes" banner for recent additions, a show's status and the age rating. They're drawn on the poster chosen in Cinemask (or TMDB's), so badges never stack, and uploaded to Plex, Jellyfin, Emby and BingeBandit every night; only titles whose badges changed are redone. There's a preview, an "Update posters now" button, and "Remove all badges" puts the clean posters back.
- **Music.** A new Music page finds artists and albums on MusicBrainz (covers from the Cover Art Archive). Albums are requested and approved like books, downloaded from the indexers' audio categories (Settings → Media management picks lossless, lossy or either) and imported as Artist/Album (Year)/ into the new music folder, with covers and cue sheets, then the media servers rescan. Managers can follow an artist so their new studio albums are requested and downloaded by themselves.
- **More of the app in Spanish, French, German and Dutch.** Signing in, search, requests, the library, Discover, title pages (requesting, upgrades, problem reports), the calendar, movie nights, books and music now follow the chosen language, not just the menu. Admin settings stay in English for now.
- **Change a YouTube subscription's mode.** Each channel on the YouTube page has a **Change mode** button to move it between new videos only, every video, picking by hand and chosen playlists. Moving to every video queues what was skipped; moving to picking by hand takes back queued videos that haven't started; moving to new videos only leaves what was listed for you to fetch one at a time. Downloaded videos stay. (It replaces the "Get every video" button.)

## [0.33.0] - 2026-11-05

### Added
- **Report a problem.** Anyone can report a problem with a title, season or episode from its page: wrong language, missing subtitles, poor picture, won't play, wrong episode, or something else. Reporting something already reported joins that report. Managers get a new **Problems** page with a count in the menu; people see their own reports there and hear when they're fixed, and can say "Still not right".
- **One-click fixes.** On Problems, "Find a different copy" blocklists the copy that's there and downloads another (which replaces the file even if it looks no better), and the report is marked fixed when it's imported. "Fetch subtitles" gets subtitles for it. Settings → Requests can fix reports automatically as soon as they're made.
- **What's really in the files.** After each import Cinemask reads the file with ffprobe: resolution, codec, HDR or Dolby Vision, length, audio tracks and their languages, and subtitles inside it or next to it. Title pages show this to managers and flag files sold as a higher resolution than they are, or with no audio in the profile's language. Files imported earlier are read a few titles an hour.
- **Subtitles.** Settings → Media management → Subtitles fetches subtitles from OpenSubtitles.com in your languages after each download (or with Fetch subtitles on a title's page), matching your exact copy first, and saves them next to the video for Plex, Jellyfin and BingeBandit.
- **Watchlist sync.** Account → Watchlist turns what you add to your Plex watchlist (once you've signed in with or linked Plex) or mark as a favourite in Jellyfin (an admin links your Jellyfin account in Settings → Users) into requests, every 30 minutes or with Check now. They follow the usual rules: approval, request limits and kids profiles. Each title is asked for once; one stopped by a request limit is tried again later.
- **Kids profiles.** Settings → Users can give a user an age limit (up to 7, 9, 12, 14 or 16). They then only see and can request titles rated for that age or younger in search, Discover, lists, collections, the library and recently added; titles with no rating are hidden too. Ratings come from TMDB for your metadata region, then the US. Titles already in Cinemask get their ratings in the background.
- **Anime numbering.** Shows can be set to standard, daily (by air date) or anime numbering, under "Size and more" on a title page; Japanese animation is set to anime automatically. Anime releases like "[Group] Show - 112 [1080p]" are matched to the right season and episode, searched for by their number, and imported.
- **Seeding goals and stalled downloads.** With "Remove finished downloads" on, torrents can keep seeding until a ratio or a time (Settings → Media management) before they're removed. Downloads that make no progress for a set time are given up on, blocklisted, and another release is tried.
- **Storage.** A new Storage page for managers shows how full each disk is, the biggest titles, and titles that could go (watched long ago, or never watched since they arrived; never ones marked Keep, still requested or with an open problem). Removing them stops them being downloaded again. Deleted and replaced files go to a recycle bin (a hidden `.cinemask-recycle` folder in the media folder) for 30 days, and can be restored. Admins can turn on nightly delete rules, which only run while the recycle bin is on.
- **Move over in one pass.** Settings → Import has a dry run that shows, without changing anything, what Radarr, Sonarr and Overseerr would bring: titles to add, update and skip, how their quality profiles map, which download clients and indexers to set up by hand, and which Overseerr users would become Cinemask users. "Move everything" then brings Overseerr's people over (they sign in with Plex and keep their request limits), followed by Radarr's movies, Sonarr's shows and Overseerr's requests.
- **Works with apps made for Radarr and Sonarr.** Overseerr, Jellyseerr, LunaSea, nzb360 and Home Assistant can use Cinemask as their Radarr and Sonarr, with the URL base `/api/compat/radarr` or `/api/compat/sonarr` and a manager's API key (see docs/api.md).
- **Interface languages.** Account → Language picks English, Español, Français, Deutsch or Nederlands (or follows the browser), saved to the account. The menu, the settings tabs and the Account page are translated so far; everything else still shows in English until it's translated, one screen at a time (`src/web/locales`).

## [0.32.0] - 2026-11-04

### Added
- **Upgrade button.** Movie and show pages have **Upgrade** next to the quality profile (and each season has one under Files): it finds a better release for the profile picked there and replaces the file on disk once it's downloaded. It works even with automatic upgrades turned off, and judges the file by what it really is: the worst of the recorded quality, its release name and what Plex or Jellyfin report, so a file the server shows as SD is upgraded even if it was recorded as 1080p.
- **Request upgrade.** Users without download rights get **Request upgrade** on titles already on the server: they can pick a quality profile (4K ones only with the 4K permission), the seasons for a show, and a note. It goes to Requests marked "Upgrade" for a manager to approve, counts toward request limits, and others asking for the same thing follow it. Approving it moves the title to the chosen profile and runs the upgrade.

### Fixed
- **SD releases taken for 1080p.** A release with no resolution in its name ("Movie.2026.WEB.h264-GRP", which scene rules use for SD) was read as 1080p, so HD profiles grabbed SD copies. It's now read as SD (remuxes stay 1080p).
- **Widescreen films on Jellyfin** were reported a step too low (a 1920×800 film as 720p, a cropped 720p one as SD), since only the height was read. The width now counts too.

## [0.31.0] - 2026-11-01

### Changed
- The webhook moved from Settings → API and webhooks (now **API**) to the new **Settings → Notifications**. The "send events" switch there now covers every shared channel.

### Added
- **Request limits.** Settings → Requests sets how many movies and show seasons each user can request every so many days (declined requests don't count, managers have no limit), and Settings → Users can give anyone their own limit. The request dialog shows "3 of 5 left this week", and going over says how many are left.
- **See how a request is doing.** Approved requests on Requests say where they've got to: not out yet (with the expected date), looking for a copy, downloading with a progress bar and time left, adding to the library, or how many episodes are ready.
- **4K requests.** People an admin allows (Settings → Users → Can request 4K) can tick "Request in 4K". An approved 4K request uses the 4K profile and folder from Settings → Requests; a title already on the server moves to the 4K profile so it's upgraded.
- **"Already streaming".** Title pages say when a title is on a streaming service, and the request dialog mentions it. Settings → Requests can pick the household's services and stop users requesting titles already on them.
- **Delay profile.** Settings → Media management can prefer Usenet or torrents and wait a while after a release appears before grabbing it automatically, so a better one has time to turn up (releases already at the cutoff can skip the wait). Manual search still grabs at once.
- **Notifications on your phone and computer.** Account → Notifications turns on notifications for each device (on iPhone, once Cinemask is on the Home Screen), with a test button and a list of devices. Everyone picks what they hear about: their requests approved, declined or ready (people who said "me too" hear too), movie nights, and for managers and admins new requests, failed downloads and health problems.
- **Email notifications.** With an SMTP server in Settings → Notifications, people can also get their notifications by email, at an address they set themselves.
- **Discord, Telegram, ntfy, Gotify and Pushover**, alongside the webhook, in the new Settings → Notifications tab, each with its own test button. Messages link back to the title in Cinemask when Settings → General has the public URL.
- **Custom formats and release scores.** Settings → Quality has custom formats: rules on the release name, release group, indexer, language, protocol or size that pick out things like HDR, Dolby Vision, Atmos, lossless audio, a streaming service or a low-quality group. Each profile scores each format; releases are ranked by quality first and then by score, a profile can refuse anything under a minimum score, and can keep upgrading a file at the cutoff quality until its score reaches a target (files imported before this aren't touched). Fourteen ready-made formats can be added in one go, with suggested scores. Manual search shows each release's formats and score.
- **Request notes and "me too".** Users can add a short note to a request. Asking for something someone else already requested adds you to their request instead of making a second one: it shows on your Requests with "Stop following", and the request shows how many others want it.

### Fixed
- **Back goes back to where you were.** Back restores the scroll position of the page you left (once its data has loaded), and new pages open at the top. Discover keeps its filters in the address, and the status filters on Requests and book requests stay as you left them.

## [0.30.0] - 2026-10-31

### Added
- **Install Cinemask as an app.** Browsers offer "Install app" (on iPhone, Add to Home Screen help shows how). The app never stores anything from `/api` offline, so nothing private is cached. It shows an offline banner, a "can't reach the server" screen, and a "new version ready" prompt to reload.
- **Live updates.** Pages refresh by themselves when something changes (a request approved, a download finished, a library sync done) instead of waiting for a reload. Each signed-in tab only hears about changes its role can see, and only that something changed, never the data itself.
- **Phone tab bar** at the bottom: Home, Library, Discover, Requests and More.

### Fixed
- **Sign out on phones.** The phone menu now has your name and a Sign out button; before, only the desktop sidebar had one.
- **Ended sessions.** When a session expires or is signed out from another device, the app goes to the sign-in page ("You were signed out") instead of showing empty pages, and Sign out works even then. Data from the last account is cleared from the tab.
- **Links survive signing in.** Opening a link while signed out (a title, Requests…) goes back to it after signing in, not to Home.
- **Pages say when they can't load.** Library, Requests, Account, Games, the API reference and the Settings tabs show the error with Try again instead of a blank page. "Not found" and similar answers are no longer retried three times, so the title page shows its error at once instead of after about seven seconds.
- **Show requests.** Users can request seasons a show is still missing after an earlier request ("Request more seasons"); seasons already asked for show as such. New seasons are added to your own waiting request, or make a new request when the earlier one was approved, instead of being dropped. A show request is only marked ready (and "ready to watch" sent) once every aired episode of the requested seasons is on a server, not as soon as any episode is.
- **Declined requests** show on the title page with the reason, and can be requested again.
- **Cancel cancels.** Cancel on the decline reason box no longer declines the request (movies, shows and books), and Cancel on the passphrase box no longer restores a backup. The same backup file can be picked again after a cancel.
- **Games.** A double tap no longer answers the next question or replaces your score with "already scored", and an expired round or failed scoring offers Start a new round.
- **Dates follow your time zone.** Episodes airing tomorrow no longer show as missing in the evening in the Americas, Home's upcoming row keeps today's releases, and the server stops counting episodes as aired (and searching for them) up to a day early. Server dates use `TZ`.
- Plan a movie night suggests 8 pm today until 7:30 pm, and Change won't save an empty time.
- A failed "Sign out" of another device on the Account page now says why.
- Two Settings pages (Media servers, Media management) no longer scroll sideways on phones.
- The version shown without `APP_VERSION` (npm start, development) comes from package.json instead of 0.10.2.

## [0.29.0] - 2026-10-31

### Added
- **Family ratings.** Everyone can give a title one to five stars and a review on its page, which shows the household's average next to everyone's reviews. Managers can remove someone's review (audited). New homepage rows: **Family favorites** and **Because you liked…** (TMDB recommendations for the last title you loved).
- **Movie nights.** Plan one from any title's page ("Plan a movie night"), and everyone can answer I'm in, Maybe or Can't make it on the new Movie nights page or the homepage row. Only the host or a manager can change or cancel it. Webhooks get `movie_night.created` and a `movie_night.reminder` within the hour before it starts.
- **Games.** Trivia (years, plots with the title blanked out, ratings, genres, runtimes) and Guess the scene (a still from a title), five questions made from what's on your servers. Answers stay on the server until a round is scored. A weekly leaderboard and daily streaks.
- **Cinemask Wrapped.** A recap of a year or a month: your raccoon persona from the genres you request and rate, your requests, ratings, movie nights and game points, and the household's hours watched, movies, episodes, most-binged show, top genres and busiest month (from the servers' play history).
- **Badges** for requests, ratings, reviews, movie nights, perfect rounds and game streaks, shown on Wrapped with progress towards the next ones.

## [0.28.0] - 2026-10-30

### Added
- Settings → Media management → **Add BingeBandit libraries** adds each BingeBandit movie and show library (Kids Movies, Kids TV, 4K, …) as a folder, found where Cinemask sees it, so Download and Monitor ask which library a title goes in instead of always using Movies. Libraries Cinemask can't see are listed with BingeBandit's path. Needs a BingeBandit admin's key.

### Fixed
- A title moved to another library outside Cinemask (BingeBandit's Move, say Movies → Kids Movies) is followed: library sync and the next import find its folder in the new root folder, so its folder, root and files point there and upgrades land beside it instead of recreating it in the old folder.

## [0.27.1] - 2026-10-28

### Fixed
- The build: TypeScript is back on 5.9, since 7.0 can't be installed alongside the linter (typescript-eslint supports up to 6.0). Nothing changes in the app itself.

## [0.27.0] - 2026-10-28

### Added
- BingeBandit collections. Collections → Import from BingeBandit copies its collections (with their covers) into Cinemask; hand-picked ones stay in sync both ways, while smart and list collections come over as copies BingeBandit keeps managing. A collection set to "Sync to BingeBandit" is made in each BingeBandit library that has its titles (or just its own library), titles join and leave it as they do here, renames and descriptions follow, and its cover replaces BingeBandit's.
- Library sync reads BingeBandit's quality from its file list in a few requests, when BingeBandit has it (`GET /api/admin/files`, BingeBandit PR #120), instead of opening every movie and episode.

### Changed
- The collection library picker lists BingeBandit libraries too.

## [0.26.0] - 2026-10-26

### Added
- BingeBandit as a media server (Settings → Media servers), alongside or instead of Plex and Jellyfin. Library sync reads its movies and shows with episodes, quality, plays, labels and which library each is in; imports ask it to scan; poster changes are pushed to it; and Settings → Health checks the connection. Use an admin's API key (BingeBandit Settings → API keys) so scans and posters work.

## [0.25.0] - 2026-10-26

### Added
- Cast on every movie and show page, in library titles and new ones alike: up to 20 people in billing order with their photo and character, and for shows how many episodes each one is in.

## [0.24.0] - 2026-10-22

### Fixed
- Dateline, 20/20 and other news shows: releases named without the network ("Dateline" for "Dateline NBC") or with it ("ABC 20/20") now match, and when nothing numbered fits, the search also looks by air date even if some episodes do have SxxEyy names. Titles with a slash are searched as words ("20 20"), which indexers understand.
- Foreign-language releases: quality profiles that allowed "any language" now want English (change it back per profile in Settings → Profiles), and more language tags are recognised (Hungarian, Czech, Turkish, Hebrew, Ukrainian, Greek, Nordic and others). A language word in a title ("The French Dispatch") no longer counts as the release's language.
- New files showed on a show or movie page only after Rescan folder. The page now follows its downloads and refreshes the files as soon as one is imported.

### Added
- Each episode (and a movie) shows its download as it happens: queued, downloading with a progress bar and time left, importing, waiting for a size confirmation, or failed with the reason.
- Manual search marks releases already sent for that title on their own row (downloading, downloaded, failed), and a grab made from the list is confirmed on its row instead of at the top.

### Changed
- A Search result lists indexer problems (such as rate limits) on their own lines under the result, instead of one long sentence.

## [0.23.0] - 2026-10-22

### Added
- "Allow larger files" on a movie or show (Size limit, or Folder and size): doubles the default size limit for that title only, so a 4 GB movie limit becomes 8 GB without opening the door to 30 GB remuxes. The Size limit button shows "(2×)" while it's on.

## [0.22.0] - 2026-10-22

### Added
- "Search missing" on a show's Files section searches every monitored episode that has aired and has no file, without looking for upgrades of the ones already there.
- Monitored page: "Search all missing episodes" and "Search all missing movies" search every monitored show or movie with something missing. They run in the background one title at a time, with a short pause between titles so the indexers aren't flooded, and anything found shows up on Downloads.

### Changed
- "Search now" on a show leaves out episodes that are unmonitored. The Search buttons on a season or an episode still search it either way.

## [0.21.1] - 2026-10-22

### Added
- Manual search shows each release's age and upload date, and its column headers sort the list: click Release, Quality, Size, Age or Peers once to sort, again to reverse, and a third time to go back to best first.

## [0.21.0] - 2026-10-22

### Fixed
- A Search button that grabbed nothing just said "Nothing found", even when Manual search listed good releases. It now says why: no releases at all, every release rejected (with the most common reason), the episode already downloading (naming the download, which Downloads can remove), the download client refusing the release (with its error), or nothing to search for. Indexer errors such as HTTP 429 are listed too.
- Searching one episode by hand skipped episodes TMDB hadn't dated yet. They are searched now.

### Changed
- On a show page, a season's or episode's Search result appears under that row instead of at the top of Files.
- With more than one library folder for movies or shows, Download and "Monitor only" ask which library to use (unless the title is already on disk in one), the show Download dialog needs a library picked, and approving a request has a library picker.

## [0.20.0] - 2026-10-22

### Fixed
- Recently added missed shows: a show counted as added when it first appeared in Plex/Jellyfin, so new episodes never moved it up. It now counts its newest episode.
- Recently added waited for the next library sync (every 6 hours by default). What Cinemask imports shows up at once, and the library is synced again a couple of minutes after each import, move or delete, once Plex/Jellyfin have rescanned.

### Added
- Calendar: clicking an episode or movie shows Search and Manual search buttons (managers). Search grabs the best release for that episode; Manual search lists every release to pick from. A day with several episodes of one show has the buttons on each episode.
- "Move to folder" on a movie or show page (managers): moves its folder to another root folder, such as Movies → Kids Movies or TV → Kids TV, and asks Plex/Jellyfin to rescan. It works for titles Cinemask doesn't manage too (ones that are only in Plex), finding their folder by name.
- Recently added on Home is split into movies and shows by default, and Customize can add a row per Plex library (Recently added in Kids Movies, Kids TV and so on).
- Calendar: a "Missing only" view shows just what has aired or been released, is monitored, and has no file (the red entries).

## [0.19.1] - 2026-10-21

### Fixed
- "Invalid CSRF token" when saving a setting in a tab left open after signing in again elsewhere (another tab, or after the session was replaced). The page now fetches the current token and retries once; if you were signed out, it says so.

## [0.19.0] - 2026-10-21

### Added
- Downloads that arrive packed (a RAR, 7z or zip with no video beside it, as when SABnzbd leaves a .7z unextracted) are unpacked before the import, into an `_unpacked` folder that's removed once the video is in the library. Password-protected archives fail with a clear message. It's on by default; turn it off in Settings → Media management → "Unpack archives". The Docker image now includes `unar`.
- Downloads → History: "Retry import" on a failed download that's still in the download client, so a fixed problem (a path mapping, an archive) doesn't need a new download.

## [0.18.0] - 2026-10-21

### Added
- Library has a library filter: pick one of your Plex libraries (Movies, Kids Movies, Kids Shows, 4K Movies and so on) to see only what's in it. It follows the Type filter, and only appears when there's more than one library. Jellyfin titles carry no library name, so they show under "All libraries" only.

## [0.17.0] - 2026-10-21

### Added
- "Airing next" and "Recently aired" rows on Home and at the top of Library: each followed show's next episode this week (tonight first) and its latest one, with the day it airs and whether it's downloaded. Home layouts you've customized can add them under Customize.

### Changed
- Monitored is a poster grid, like Sonarr. Under each poster: a bar with episodes on disk out of those aired (red when a monitored title is missing something, orange when an unmonitored one is, green or blue when complete), "Monitored · quality profile", and when the next episode airs. It can be sorted by next airing.

## [0.16.0] - 2026-10-21

### Added
- A Monitored page (managers) lists every movie and show Cinemask follows: monitored or unmonitored, and what's missing ("Missing", "3 of 40 episodes missing", "Not released yet"). It has filters, Monitor/Unmonitor, and a Search button for titles with something missing.
- Downloads → Search indexers: sort the results by release date (newest or oldest first), seeders or size. The choice is remembered.
- News and talk shows filed by air date (20/20, 48 Hours, nightly shows) are found and imported: a release or file named like `20.20.2025.10.17` counts as the episode that aired that day. When a show's search finds nothing by season and episode, it searches by air date for the newest wanted episodes.

### Changed
- Title pages have one "Watch trailer" button for everyone. It plays the trailer file on the server when there is one, and the YouTube trailer otherwise. The separate "Trailer on YouTube" and numbered trailer buttons are gone.
- Importing from Radarr or Sonarr again brings titles already in Cinemask (from library sync, say) in line with them: they take Radarr's or Sonarr's monitored state, and Sonarr's monitored seasons. Their files and profiles are left alone.
- Downloads → Search indexers lists releases of exactly what you typed first, so "48 hours" shows 48 Hours ahead of "Travel Man: 48 Hours In…".

## [0.15.1] - 2026-10-21

### Fixed
- Plex collections stay in their own library. A Kids Movies collection no longer tags the same films in Movies, which made Plex grow a matching collection there. Collections now have a "Plex library" choice (new ones default to the library you're viewing). Leaving it empty keeps the old behaviour: every library that has the titles.
- A finished download whose folder the client reports at a path Cinemask can't see (no remote path mapping) is now found by name in the downloads folder and its category folders, the watch folder, or the library folders. When it still can't be found, the message names the client folder to map.
- The watch folder no longer adds the same failure to History again after a restart. A copy of something already in the library says so and points to Downloads → Import.
- Plex and Jellyfin rescan after watch-folder imports, as they already did after other imports.

## [0.15.0] - 2026-10-21

### Added
- Downloads → History: "Clear history" and "Clear failed and removed". Only the list is cleared; the queue and files on disk aren't touched.
- Downloads → Import: a Delete button removes a file from the downloads or watch folder, with its release folder's leftovers once its last video is gone.
- Library → Find duplicates: movies and episodes with more than one video in their folder (trailers and extras don't count), with a Delete button for each extra copy, plus titles Plex or Jellyfin list more than once.
- Calendar: a "Premieres only" or "Premieres and finales" view, a Movies or Shows filter, and badges for series premieres, season premieres, season finales and series finales. Finales come from TMDB, so they appear once a show's episodes are refreshed (every 12 hours).

### Fixed
- Finding a movie's file in its folder no longer picks a trailer or featurette that happens to be bigger.

## [0.14.0] - 2026-10-20

### Added
- Downloads → Import: every video in the downloads and watch folders, with what its name suggests. Pick a file, say whether it's a movie or which episode it is, pick the title on TMDB, and it's renamed into your library (moved, copied or hardlinked). A manual import replaces the file the title or episode already has.

### Fixed
- Downloads stuck at "completed" forever. When the client finished a download but never said where the files were, or dropped it before Cinemask imported it, the download now fails after 30 minutes with a note to import it from Downloads → Import.
- "No video files found" now points to remote path mappings, the usual cause.

## [0.13.0] - 2026-10-20

### Added
- A watch folder (Settings → Media management). Movies and shows dropped there are matched on TMDB, monitored, and moved into your Movies or TV folder with the naming format, checked every 5 minutes. A drop is left alone until its files have stopped changing for 2 minutes, so nothing half-copied is moved. Anything that can't be matched stays where it is and shows as a failed import on Downloads.

## [0.12.1] - 2026-10-20

### Added
- Settings → Media management: "Upgrade files automatically". Turn it off and nothing already downloaded is replaced by a better release, whatever the quality profiles allow. Missing movies and episodes are still searched for.

## [0.12.0] - 2026-10-20

### Added
- Settings → Users: "Downloads without approval" lets an admin trust a user with movies, shows or both. That user's requests of that kind are approved and searched straight away.

### Fixed
- Users had no Request button on a movie or show that's monitored but not on the server yet. They can now request it, and approving the request keeps the title's quality profile and adds the requested seasons to the ones already monitored.
- Collections copied from Plex or Jellyfin showed titles without posters. Their items now use each title's TMDB poster.

## [0.11.2] - 2026-10-20

### Added
- Settings → Media management: "When only bigger releases are found" decides what happens when every release is over the size limit. Download it anyway with a warning (as before), ask first, or don't download it. With "ask first", the release waits on Downloads with "Download anyway" and "Don't download" buttons, and you're notified.
- Downloads shows the percentage done and the time left beside each progress bar. When the client gives no estimate, it's worked out from the size and speed.
- Manual search asks before grabbing a release that's over the size limit.

### Fixed
- Torrents and NZBs that never reached the download client. Cinemask passed the indexer's link to qBittorrent, Transmission or SABnzbd to fetch, which fails silently when the client can't reach the indexer or Prowlarr (for example behind a VPN). Cinemask now fetches the .torrent or .nzb file itself and uploads it, as Sonarr and Radarr do. Magnet links are still passed on, and a qBittorrent refusal is now shown as an error.

## [0.11.1] - 2026-10-20

### Changed
- The home page's Collections row shows only your Movies library's collections, so a collection in both Movies and Kids Movies appears once, and "See all" opens Collections on Movies.
- Plex collections imported before 0.11.0 are sorted into their libraries automatically; there's no need to import them again.
- When Cinemask can't reach an indexer, download client, Shelfmark, Plex, Jellyfin or Audiobookshelf, the message now says why: the connection was refused, the host name doesn't resolve from the Cinemask container, the address isn't reachable, the HTTPS certificate isn't trusted, or it timed out.

## [0.11.0] - 2026-10-20

### Added
- Import from Radarr, Sonarr and Overseerr (Settings → Import). Radarr movies and Sonarr shows are added with the quality profile of the same name and the seasons Sonarr monitors, and their files are found where they already are; nothing is downloaded or moved. Overseerr (or Jellyseerr) requests come over with their status and who asked, matched to Cinemask users by email or username.
- Downloads: "Search indexers" searches Prowlarr and your other indexers for anything, and sends a result to the download client with the folder it should go to when it finishes (the downloads folder, any movie or TV folder, audiobooks or books).
- Collections: a Library picker, starting at Movies, so a collection that's in both Movies and Kids Movies on Plex no longer shows twice. Import from Plex again to sort collections imported before this version.
- YouTube: an optional download folder (Settings → Media management), so videos download there and only move into the YouTube folder when finished. Videos already in the YouTube folder, named the yt-dlp way with `[video id]`, count as downloaded when you subscribe, and "Import from folder" on a channel finds them again.

### Fixed
- SABnzbd downloads stuck in the queue after they finished. Cinemask only looked for jobs under its own category, so a job SABnzbd filed elsewhere (an unknown category becomes the default one) or that fell past the first 100 history entries was never seen finishing. Jobs are now also looked up by their id, and a job being verified or unpacked shows as downloaded instead of 0%.
- SABnzbd: the job name no longer carries `{{…}}`, which SABnzbd reads as an archive password.
- "Remove completed downloads" no longer deletes a link download left in the downloads folder, or one that couldn't be delivered: the download client's copy was the only one.
- YouTube: a `%` in a video title no longer breaks its download.

### Security
- Link downloads: addresses like `http://[::ffff:127.0.0.1]` got past the check for local and private addresses, because the URL parser writes the IPv4 part in hex. IPv4 inside IPv6 is now checked in every form.
- Search results no longer send an indexer's guid to the browser, since some indexers put their API key or passkey in it. Results carry an opaque id instead.

## [0.10.4] - 2026-10-20

### Added
- Episode size by length (Settings → Media management → Searching): set a largest size for each episode length, such as 800 MB up to 30 minutes, 1.5 GB up to an hour, 2 GB up to 1½ hours and 2.5 GB up to 2 hours. A show uses the first row that fits its usual episode length, and the flat limit still applies when no rows are set or a title has its own limit.
- YouTube: subscribe with "Let me pick from the channel's videos". Every video is listed and nothing downloads on its own; tick videos (or select all), search titles, page through older videos, and download the ones you picked. New uploads join the list for you to pick from.
- Discover: more channels and networks, including Lifetime, Hallmark, Great American Family, USA Network, TNT, TBS, A&E, Syfy, Bravo, Freeform, Paramount Network, Comedy Central, Adult Swim, TLC, HGTV, Food Network, Tubi, The Roku Channel, Pluto TV, Freevee, MGM+ and BET+. On the Movies tab, the channel filter finds movies those channels made, such as Lifetime and Hallmark movies.
- Discover: "Originals only" next to Streaming on shows just the shows or movies a picked service made itself, such as Netflix or Tubi originals.
- Discover lists every streaming service TMDB knows for your region (Tubi was cut off before), with a search box on long filter lists.

## [0.10.2] - 2026-10-20

0.10.1 was tagged before its version bump, so no image was built for it. 0.10.2 carries everything meant for 0.10.1, along with more fixes.

### Added
- Managers can add a title to monitoring without searching ("Monitor only"), and can monitor a movie that's already on the server so it gets upgraded ("Monitor for upgrades").
- "Manage files" on any title that's on Plex or Jellyfin but not managed by Cinemask yet: it finds the title's folder, so its files can be deleted, renamed and upgraded. Nothing is downloaded.
- The Files card shows where a title is on disk, including titles Cinemask doesn't manage yet, and its button reads "Manage this movie" or "Manage this show".
- Automatic trailers are on by default, and cover every managed title that has files: after an import, when files are found, and hourly for any title still without one.

### Fixed
- Movies and shows on the server couldn't be deleted: the Files panel only appeared for titles Cinemask monitored, auto-monitor added only 50 titles per sync, and a folder was only found when named exactly as Cinemask would name it. Folders like `Paddington.2014.1080p` or `Paddington {tmdb-116149}` are now found in any root folder, and auto-monitor works through the whole library.
- Trailers already beside a movie played from YouTube instead: only a file named after the video file counted. Any `…-trailer` file next to the movie, or any video in a `Trailers` folder, now plays, also for titles Cinemask doesn't manage.
- qBittorrent behind a reverse proxy (such as `https://torrent.example.com`): "login was rejected" with the right password, because Cinemask sent a Referer that qBittorrent's cross-site check refused. It no longer sends one, and a sign-in blocked by a proxy in front of qBittorrent now says so.
- Releases made on GitHub's Releases page build even if `package.json` wasn't bumped first; the image takes its version from the tag.
- qBittorrent 5.2 and later: "login was rejected" although the password was right (it now answers a good sign-in with an empty 204). A blocked address after too many failed sign-ins now says so.
- Library posters missing for most titles on large libraries: a sync filled TMDB details for only 200 titles, and titles that kept failing were retried first and held up the rest. Every title is now filled after each sync, and anything left over is retried hourly.

## [0.10.0] - 2026-10-20

### Added
- The Downloads queue shows totals (how many, total size, what's left, speed and time left), and each download shows its speed and time left.
- CAM, telesync, telecine and screener copies are skipped by default (Settings → Media management → Searching).
- "Add … to Plex/Jellyfin" on a movie adds its film series as a collection on whichever servers are connected and pushes it straight away.
- `HANDOFF.md`: where the project stands and how to pick it up.
- More root folders (Kids Movies, Kids TV, 4K…) in Settings → Media management, each with its own download-client category. Pick the folder when downloading; moving a title to another folder moves its files.
- Size limits for movies and episodes, with a per-title override. Releases within the limit win; a bigger one is only grabbed when nothing smaller exists, and the download is marked with a warning (also sent as the `download.warning` webhook event).
- Download from a link: magnet and .torrent links go to the torrent client, and any link can be given a name and a folder to land in when it finishes.
- Library sync can monitor what it finds (Settings → Media servers): new episodes only (default), everything, or nothing. Titles removed by hand stay removed.
- Trailers already in a title's folder play on its page. The trailer manager plays them, replaces them with the best online trailer, takes a pasted YouTube or Vimeo link, and automatic trailers now cover shows too.
- Fix a wrong match by hand: on a library item, a monitored title (Files → Fix match) or a book request. Library fixes are remembered through later syncs.
- Watched status and play counts from Plex and Jellyfin: a Watched badge and filter in the Library, plays on the title page, and per-episode marks.
- Collections can fill themselves from a Plex label or Jellyfin tag, and can put a label on their items in Plex for smart collections and sharing restrictions.
- YouTube channel subscriptions (YouTube in the menu, for managers): new videos only, every video, or chosen playlists. Videos are saved as `Channel/Season YYYY/Channel - YYYY-MM-DD - Title [id].mkv` with a thumbnail, an episode `.nfo` and a `tvshow.nfo`, so Plex and Jellyfin show each channel as a series. Folder, quality and how often to check are in Settings → Media management.
- ReadMeABook: approved audiobook requests can be sent to ReadMeABook (Settings → Books), which downloads and imports them; Cinemask follows each request and marks it ready.
- 26 new themes, for 31 in all: five each in Dark, Light, Retro, Futuristic, 16-bit and the new Cinemas style, plus Blockbuster. The theme picker (Account) groups them by style.

### Fixed
- Status badges were hard to read on light themes (black text on dark green).
- YouTube trailers showed "Video player configuration error": the app told browsers to send no referrer, which YouTube now refuses.
- A manual search result can only be grabbed for the title it was found for, with the episodes it was judged to cover.
- Manual search of a season with nothing missing judged every release against episode 1 only.
- The yt-dlp setting only runs a program named `yt-dlp`, so it can't be pointed at another program in the container.

## [0.9.0] - 2026-10-20

The first public beta. Every phase of the roadmap is in.

### Accounts and security
- First-run owner setup with no default password; User, Manager and Admin roles checked on every request.
- Password sign-in (Argon2id, lockout, rate limits), single sign-on with any OpenID Connect provider, and Sign in with Plex.
- Encrypted integration secrets, CSRF protection, strict Content Security Policy, and an activity log.
- Personal API keys (read-only or full, optional expiry) that act as their owner and never reach account, settings or user management.

### Backups
- Nightly and on-demand backups, a backup before every upgrade and restore, optional passphrase encryption, and copies to a folder or S3-compatible storage.

### Library, requests and downloads
- Plex and Jellyfin library sync, TMDB metadata, search and requests with approval.
- Indexers (Newznab, Torznab, Prowlarr sync), quality profiles, automatic and manual search, RSS, and nine download clients.
- Imports with hardlinks, renaming, remote path mappings, failed-download retries and a blocklist.
- File management: rescan, rename, delete, per-season and per-episode monitoring.
- A release calendar and health checks for every connection, disk space, hardlinks and backups.

### Discovery and collections
- Discover with filters, trending and popular rows, and a customizable home page.
- Lists from mdblist, TMDB, saved searches and CSV exports (Yamtrack, IMDb, Letterboxd), with optional auto-download.
- Collections synced to Plex and Jellyfin, poster changes pushed to servers, and trailer downloads with yt-dlp.

### Books, audiobooks and podcasts
- Audiobookshelf integration: library view, cover proxy, rescans after imports, podcast subscriptions.
- Book and audiobook requests with Open Library metadata, downloads through Shelfmark or indexers, imports as `Author/Title (Year)`.

### Polish and integrations
- Five themes (Dark, Light, Retro, Futuristic, 16-bit), saved per account, and a phone-friendly layout installable as an app.
- OpenAPI description and an in-app API reference.
- Home Assistant: `/api/stats` for sensors and webhook events for automations.
- Docker image for amd64 and arm64, and an Unraid template.

[Unreleased]: https://github.com/Spacegoose02/cinemask/compare/v0.10.2...HEAD
[0.10.2]: https://github.com/Spacegoose02/cinemask/compare/v0.10.0...v0.10.2
[0.10.0]: https://github.com/Spacegoose02/cinemask/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/Spacegoose02/cinemask/releases/tag/v0.9.0
