import cron from 'node-cron';
import { z } from 'zod';
import { NOTIFY_EVENTS } from '../notify/service.js';

// New SSO accounts can never start as admin; admin comes only from the owner or an admin group mapping.
const newAccountRole = z.enum(['user', 'manager']);
const groupList = z.array(z.string().trim().min(1).max(200)).max(50);
/** A download-client category or label. Clients disagree on what's allowed, so keep it simple. */
const category = z.string().trim().max(60).regex(/^[\w .-]*$/, 'Letters, numbers, spaces, dots, dashes and underscores only');
/** Claude models the assistant can use; Opus is the default, Sonnet and Haiku cost less. */
export const ASSISTANT_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
const httpUrl = z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(2000)]);

/**
 * Every setting lives in one of these sections. Fields listed in `secrets` are encrypted at rest
 * with the instance key and are never sent back to the browser, only whether they are set.
 */
export const SETTINGS = {
  general: {
    schema: z.object({
      /** Public URL users reach the app on, e.g. https://media.example.com. Used for SSO redirects. */
      baseUrl: httpUrl.default(''),
    }),
    secrets: [],
  },
  auth: {
    schema: z.object({
      localLoginEnabled: z.boolean().default(true),
      sessionDays: z.number().int().min(1).max(365).default(30),
      /** Let people create API keys (Account → API keys) for scripts and Home Assistant. */
      apiKeysEnabled: z.boolean().default(true),
      /** Whether AI assistants (Claude Desktop, Claude Code…) may connect to /api/mcp with an API key. */
      mcpEnabled: z.boolean().default(true),
      oidc: z
        .object({
          enabled: z.boolean().default(false),
          buttonLabel: z.string().trim().max(50).default('Single sign-on'),
          issuer: httpUrl.default(''),
          clientId: z.string().trim().max(500).default(''),
          clientSecret: z.string().max(2000).default(''),
          scopes: z.string().trim().max(500).default('openid profile email groups'),
          groupsClaim: z.string().trim().max(100).default('groups'),
          adminGroups: groupList.default([]),
          managerGroups: groupList.default([]),
          /** If non-empty, only members of these (or the admin/manager groups) may sign in. */
          userGroups: groupList.default([]),
          autoCreateUsers: z.boolean().default(true),
          defaultRole: newAccountRole.default('user'),
        })
        .prefault({}),
      plex: z
        .object({
          enabled: z.boolean().default(false),
          /** Only Plex accounts with access to this server may sign in. */
          serverMachineId: z.string().trim().max(200).default(''),
          autoCreateUsers: z.boolean().default(true),
          defaultRole: newAccountRole.default('user'),
        })
        .prefault({}),
    }),
    secrets: ['oidc.clientSecret'],
  },
  backup: {
    schema: z.object({
      scheduleEnabled: z.boolean().default(true),
      cron: z.string().trim().max(100).refine((v) => cron.validate(v), 'Not a valid cron schedule').default('0 3 * * *'),
      retention: z.number().int().min(1).max(365).default(7),
      /** Optional passphrase. When set, backup archives are encrypted with it. */
      passphrase: z.string().max(500).default(''),
      remote: z
        .object({
          type: z.enum(['none', 'path', 's3']).default('none'),
          path: z.string().trim().max(1000).default(''),
          retention: z.number().int().min(1).max(365).default(14),
          s3: z
            .object({
              endpoint: httpUrl.default(''),
              region: z.string().trim().max(100).default('us-east-1'),
              bucket: z.string().trim().max(255).default(''),
              prefix: z.string().trim().max(500).default('cinemask/'),
              accessKeyId: z.string().trim().max(500).default(''),
              secretAccessKey: z.string().max(2000).default(''),
              forcePathStyle: z.boolean().default(true),
            })
            .prefault({}),
        })
        .prefault({}),
    }),
    secrets: ['passphrase', 'remote.s3.secretAccessKey'],
  },
  plex: {
    schema: z.object({
      enabled: z.boolean().default(false),
      name: z.string().trim().max(100).default(''),
      /** e.g. http://192.168.1.10:32400 */
      url: httpUrl.default(''),
      token: z.string().max(500).default(''),
      machineId: z.string().trim().max(200).default(''),
    }),
    secrets: ['token'],
  },
  jellyfin: {
    schema: z.object({
      enabled: z.boolean().default(false),
      name: z.string().trim().max(100).default(''),
      url: httpUrl.default(''),
      apiKey: z.string().max(500).default(''),
    }),
    secrets: ['apiKey'],
  },
  emby: {
    schema: z.object({
      enabled: z.boolean().default(false),
      name: z.string().trim().max(100).default(''),
      url: httpUrl.default(''),
      apiKey: z.string().max(500).default(''),
    }),
    secrets: ['apiKey'],
  },
  bingebandit: {
    schema: z.object({
      enabled: z.boolean().default(false),
      name: z.string().trim().max(100).default(''),
      url: httpUrl.default(''),
      /** An admin's key (BingeBandit Settings → API keys), so Cinemask can ask for scans and set posters. */
      apiKey: z.string().max(500).default(''),
    }),
    secrets: ['apiKey'],
  },
  metadata: {
    schema: z.object({
      /** TMDB v3 API key or v4 read access token. */
      tmdbApiKey: z.string().max(1000).default(''),
      mdblistApiKey: z.string().max(500).default(''),
      language: z.string().trim().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Use a code like en-US').default('en-US'),
      region: z.string().trim().regex(/^[A-Z]{2}$/, 'Use a country code like US').default('US'),
      /** Only show titles originally in this language (two-letter code) while browsing; '' shows every language. People can override it in Account. */
      onlyLanguage: z.string().trim().regex(/^([a-z]{2})?$/, 'Use a two-letter code like en').default(''),
    }),
    secrets: ['tmdbApiKey', 'mdblistApiKey'],
  },
  /** A Trakt app (trakt.tv/oauth/applications) so people can link Trakt for watchlists and lists. */
  trakt: {
    schema: z.object({
      clientId: z.string().trim().max(200).regex(/^[\w-]*$/, 'The client id from your Trakt app').default(''),
      clientSecret: z.string().max(200).default(''),
    }),
    secrets: ['clientSecret'],
  },
  library: {
    schema: z.object({
      /** Periodically scan Plex/Jellyfin/BingeBandit to learn what is on the server. */
      syncEnabled: z.boolean().default(true),
      syncIntervalHours: z.number().int().min(1).max(24).default(6),
      /**
       * Monitor what the sync finds. "new": shows get new episodes as they air, nothing already out is
       * searched, movies are tracked without searching. "all": also fill gaps and upgrade by the profile.
       */
      autoMonitor: z.enum(['off', 'new', 'all']).default('new'),
    }),
    secrets: [],
  },
  media: {
    schema: z.object({
      /** Where download clients put finished files, as seen inside this container. */
      downloadsPath: z.string().trim().max(1000).default('/downloads'),
      moviesPath: z.string().trim().max(1000).default('/media/movies'),
      tvPath: z.string().trim().max(1000).default('/media/tv'),
      audiobooksPath: z.string().trim().max(1000).default('/media/audiobooks'),
      booksPath: z.string().trim().max(1000).default('/media/books'),
      musicPath: z.string().trim().max(1000).default('/media/music'),
      /** hardlink keeps torrents seeding without using extra space (needs the same disk/share). */
      importMode: z.enum(['hardlink', 'copy', 'move']).default('hardlink'),
      /** Translate paths a download client reports (its own container) into paths here. */
      remotePathMappings: z
        .array(z.object({ remote: z.string().trim().min(1).max(1000), local: z.string().trim().min(1).max(1000) }))
        .max(20)
        .default([]),
      removeCompletedDownloads: z.boolean().default(false),
      /** Unpack RAR, 7z and zip downloads that arrive with no video beside them (needs unar, which the image has). */
      unpackArchives: z.boolean().default(true),
      /** Once a usenet download is imported, delete what's left of it in the downloads folder (archives, episodes the library already had). */
      cleanUpImported: z.boolean().default(true),
      /** Movies and shows dropped here are matched on TMDB and moved into the library. Empty turns it off. */
      watchFolder: z.string().trim().max(1000).default(''),
      /** Every few minutes, import finished downloads left in the downloads folder for titles Cinemask monitors, and clear out emptied release folders. */
      sweepDownloads: z.boolean().default(true),
      /** Download-client category for movies and TV in the main folders. Empty uses each client's own category. */
      moviesCategory: category.default(''),
      tvCategory: category.default(''),
      /** More root folders, such as Kids Movies or 4K. Each title picks one; the main folders stay the default. */
      extraFolders: z
        .array(
          z.object({
            id: z.string().regex(/^[a-z0-9-]{1,40}$/, 'Use lowercase letters, numbers and dashes'),
            name: z.string().trim().min(1).max(60),
            kind: z.enum(['movie', 'show']),
            path: z.string().trim().min(1).max(1000),
            category: category.default(''),
          }),
        )
        .max(20)
        .default([])
        .refine((f) => new Set(f.map((x) => x.id)).size === f.length && !f.some((x) => x.id === 'default'), 'Each folder needs its own id'),
    }),
    secrets: [],
  },
  naming: {
    schema: z.object({
      renameFiles: z.boolean().default(true),
      movieFolder: z.string().max(300).default('{Movie Title} ({Year})'),
      movieFile: z.string().max(300).default('{Movie Title} ({Year}) - {Quality}'),
      seriesFolder: z.string().max(300).default('{Series Title} ({Year})'),
      seasonFolder: z.string().max(300).default('Season {season}'),
      episodeFile: z.string().max(300).default('{Series Title} - S{season:00}E{episode:00} - {Episode Title}'),
    }),
    secrets: [],
  },
  prowlarr: {
    schema: z.object({
      url: httpUrl.default(''),
      apiKey: z.string().max(200).default(''),
    }),
    secrets: ['apiKey'],
  },
  /** Radarr, Sonarr and Overseerr, for importing what they manage (Settings → Import). */
  radarr: {
    schema: z.object({ url: httpUrl.default(''), apiKey: z.string().max(200).default('') }),
    secrets: ['apiKey'],
  },
  sonarr: {
    schema: z.object({ url: httpUrl.default(''), apiKey: z.string().max(200).default('') }),
    secrets: ['apiKey'],
  },
  overseerr: {
    schema: z.object({ url: httpUrl.default(''), apiKey: z.string().max(200).default('') }),
    secrets: ['apiKey'],
  },
  downloading: {
    schema: z.object({
      rssSyncMinutes: z.number().int().min(10).max(1440).default(15),
      searchMissingHours: z.number().int().min(1).max(168).default(12),
      /** Allow direct URL downloads from LAN/private addresses. Off by default to prevent SSRF. */
      allowPrivateDirectUrls: z.boolean().default(false),
      defaultMovieProfile: z.number().int().positive().nullable().default(null),
      defaultShowProfile: z.number().int().positive().nullable().default(null),
      /** Never grab CAM, telesync, telecine or screener copies recorded in cinemas. */
      skipCamReleases: z.boolean().default(true),
      // Off: nothing already downloaded is replaced by a better release, whatever the profiles say.
      upgrades: z.boolean().default(true),
      /** Largest release to grab automatically, in GB. 0 means no limit. Titles can override it. */
      maxMovieSizeGb: z.number().min(0).max(1000).default(0),
      maxEpisodeSizeGb: z.number().min(0).max(1000).default(0),
      /**
       * When only releases over the size limit are found: grab one anyway with a warning, hold it
       * until a manager confirms it on Downloads, or grab nothing.
       */
      oversize: z.enum(['warn', 'ask', 'skip']).default('warn'),
      /**
       * When a title's searches keep finding only releases over its limit (with oversize on "ask" or
       * "skip"), raise that title's own limit to fit the smallest one after this many searches in a
       * row, so later episodes come in on their own. 0 turns it off.
       */
      autoRaiseSizeAfter: z.number().int().min(0).max(20).default(2),
      /**
       * When a title's searches keep finding only releases below every quality its profile allows (a
       * 90s cartoon that only exists in 480p or on DVD), take the best of them after this many searches
       * in a row, at least a day apart from the first. Better copies still replace it later, when the
       * profile allows upgrades. 0 turns it off.
       */
      acceptLowerQualityAfter: z.number().int().min(0).max(20).default(3),
      /** The most an automatic raise may set a title's limit to, in GB per episode or per movie. */
      autoRaiseMaxEpisodeGb: z.number().min(0.5).max(1000).default(10),
      autoRaiseMaxMovieGb: z.number().min(0.5).max(1000).default(40),
      /**
       * Episode limits by runtime, such as 0.8 GB up to 30 minutes and 1.5 GB up to 60. The first
       * row whose minutes cover the episode applies; longer episodes use the last row. Used when the
       * show's runtime is known, ahead of maxEpisodeSizeGb. Empty means only maxEpisodeSizeGb.
       */
      episodeSizeByRuntime: z
        .array(z.object({ minutes: z.number().int().min(1).max(600), gb: z.number().min(0.1).max(1000) }))
        .max(10)
        .default([]),
      /**
       * Seeding goals for torrents when finished downloads are removed after import: keep seeding
       * until the ratio or the time is reached, whichever comes first. 0 turns each one off.
       */
      seedRatio: z.number().min(0).max(100).default(0),
      seedMinutes: z.number().int().min(0).max(525_600).default(0),
      /** A download whose progress hasn't moved for this long is given up on and another release tried. 0 is off. */
      stalledMinutes: z.number().int().min(0).max(10_080).default(0),
      /** Delay profile: which protocol wins when both have a fitting release. */
      preferredProtocol: z.enum(['any', 'usenet', 'torrent']).default('any'),
      /** Wait this long after a release appears before grabbing it automatically, so a better one can turn up. */
      usenetDelayMinutes: z.number().int().min(0).max(10080).default(0),
      torrentDelayMinutes: z.number().int().min(0).max(10080).default(0),
      /** Grab straight away, delay or not, when the release already meets the profile's cutoff. */
      bypassDelayAtCutoff: z.boolean().default(true),
    }),
    secrets: [],
  },
  subtitles: {
    schema: z.object({
      enabled: z.boolean().default(false),
      /** An OpenSubtitles.com API consumer key (opensubtitles.com → API consumers). */
      apiKey: z.string().max(200).default(''),
      /** An OpenSubtitles.com account raises the daily download limit. */
      username: z.string().trim().max(100).default(''),
      password: z.string().max(200).default(''),
      languages: z.array(z.string().regex(/^[a-z]{2}(-[a-z]{2})?$/)).min(1).max(5).default(['en']),
      /** Fetch missing subtitles after each import. */
      auto: z.boolean().default(true),
      /** Subtitles for the deaf and hard of hearing (with sound descriptions). */
      hearingImpaired: z.enum(['prefer_not', 'include', 'only']).default('prefer_not'),
    }),
    secrets: ['apiKey', 'password'],
  },
  storage: {
    schema: z.object({
      /** Deleted files wait in a hidden folder for this many days before they're gone for good. */
      recycleBin: z.boolean().default(true),
      recycleDays: z.number().int().min(1).max(365).default(30),
      /** Suggest removing titles everyone finished this many days ago. 0 turns the suggestion off. */
      watchedDays: z.number().int().min(0).max(3650).default(180),
      /** Suggest removing titles nobody has played since they arrived this many days ago. 0 turns it off. */
      unwatchedDays: z.number().int().min(0).max(3650).default(365),
      /** Remove the suggestions automatically every night (into the recycle bin). */
      autoDelete: z.boolean().default(false),
    }),
    secrets: [],
  },
  issues: {
    schema: z.object({
      /**
       * Fix wrong-language, bad-picture and won't-play reports straight away (blocklist the copy and
       * find another, or fetch subtitles) instead of waiting for a manager.
       */
      autoFix: z.boolean().default(false),
    }),
    secrets: [],
  },
  requests: {
    schema: z.object({
      /** How many movies and show seasons each user may request per period. 0 means no limit. Managers have none. */
      movieLimit: z.number().int().min(0).max(1000).default(0),
      seasonLimit: z.number().int().min(0).max(1000).default(0),
      limitDays: z.number().int().min(1).max(90).default(7),
      /** Profile and library folder an approved 4K request uses. Null and '' fall back to the defaults. */
      fourKMovieProfile: z.number().int().positive().nullable().default(null),
      fourKShowProfile: z.number().int().positive().nullable().default(null),
      fourKMovieRoot: z.string().regex(/^([a-z0-9-]{1,40})?$/).default(''),
      fourKShowRoot: z.string().regex(/^([a-z0-9-]{1,40})?$/).default(''),
      /**
       * Titles already on a streaming service the household has: say so before a request ("warn"),
       * refuse requests from users ("block"), or say nothing ("off").
       */
      streaming: z.enum(['off', 'warn', 'block']).default('warn'),
      /** TMDB provider ids of the household's services. Empty means any subscription service counts. */
      streamingProviders: z.array(z.number().int().positive()).max(50).default([]),
    }),
    secrets: [],
  },
  audiobookshelf: {
    schema: z.object({
      enabled: z.boolean().default(false),
      url: httpUrl.default(''),
      /** API token from Audiobookshelf → Settings → Users → your user. */
      apiKey: z.string().max(2000).default(''),
      audiobookLibraryId: z.string().max(100).default(''),
      podcastLibraryId: z.string().max(100).default(''),
    }),
    secrets: ['apiKey'],
  },
  shelfmark: {
    schema: z.object({
      enabled: z.boolean().default(false),
      url: httpUrl.default(''),
      username: z.string().max(200).default(''),
      password: z.string().max(500).default(''),
      /** Shelfmark's download folder as seen inside this container; finished books are imported from here. */
      ingestPath: z.string().trim().max(1000).default('/downloads/books'),
      /** Which book requests go to Shelfmark first. The rest use your indexers. */
      useFor: z.enum(['ebooks', 'both']).default('ebooks'),
    }),
    secrets: ['password'],
  },
  /** BookBandit (github.com/Spacegoose02/bookbandit), the family's ebook library and reader. */
  bookbandit: {
    schema: z.object({
      enabled: z.boolean().default(false),
      /** Where Cinemask reaches it, e.g. http://bookbandit:8080 */
      url: httpUrl.default(''),
      /** The address people open in their browser, for "Open in BookBandit" links. Empty uses the address above. */
      publicUrl: httpUrl.default(''),
      /** A BookBandit grown-up account Cinemask signs in as. An admin's lets it ask for a library scan after imports. */
      username: z.string().trim().max(40).regex(/^[\w.-]*$/, 'Letters, numbers, dots, dashes or underscores, as in BookBandit').default(''),
      password: z.string().max(200).default(''),
    }),
    secrets: ['password'],
  },
  readmeabook: {
    schema: z.object({
      enabled: z.boolean().default(false),
      url: httpUrl.default(''),
      /** A ReadMeABook API token (Profile → API Tokens), starting rmab_. */
      apiToken: z.string().max(500).default(''),
    }),
    secrets: ['apiToken'],
  },
  /** Watchmask (self-hosted tracker): add titles to its lists, and follow its lists on Lists. */
  watchmask: {
    schema: z.object({
      enabled: z.boolean().default(false),
      /** e.g. https://track.example.com */
      url: httpUrl.default(''),
      /** A Watchmask app token (flp_…) with lists:read and lists:write. */
      token: z.string().max(500).default(''),
      /** The list the one-tap "Add to Watchmask" button uses, e.g. a Lifetime movies list. */
      defaultListId: z.number().int().positive().nullable().default(null),
    }),
    secrets: ['token'],
  },
  notifications: {
    schema: z.object({
      /** Sends the chosen events to the shared channels below. Personal push and email are set per person. */
      enabled: z.boolean().default(false),
      /** Where events are POSTed as JSON, e.g. a Home Assistant webhook: http://homeassistant:8123/api/webhook/<id> */
      webhookUrl: httpUrl.default(''),
      /** A Discord channel webhook (Channel settings → Integrations → Webhooks). */
      discordWebhookUrl: httpUrl.default(''),
      /** A Telegram bot token from @BotFather, and the chat (or group) id it posts to. */
      telegramBotToken: z.string().trim().max(200).default(''),
      telegramChatId: z.string().trim().max(100).regex(/^(-?\d+|@[\w]{3,})?$/, 'A chat id like 123456789 or -100…, or @channelname').default(''),
      /** A full ntfy topic URL, such as https://ntfy.sh/cinemask-family, with an optional access token. */
      ntfyUrl: httpUrl.default(''),
      ntfyToken: z.string().max(500).default(''),
      /** A Gotify server and an application token. */
      gotifyUrl: httpUrl.default(''),
      gotifyToken: z.string().max(500).default(''),
      /** Pushover: your user (or group) key and an application token. */
      pushoverUser: z.string().trim().max(100).default(''),
      pushoverToken: z.string().max(100).default(''),
      events: z.array(z.enum(NOTIFY_EVENTS)).max(NOTIFY_EVENTS.length).default(['request.created', 'request.available', 'download.failed', 'download.warning', 'health.problem', 'movie_night.created', 'movie_night.reminder', 'issue.created']),
    }),
    // URLs with ids in them (webhooks, ntfy topics) are what authorise calls, so they're secrets too.
    secrets: ['webhookUrl', 'discordWebhookUrl', 'telegramBotToken', 'ntfyUrl', 'ntfyToken', 'gotifyToken', 'pushoverUser', 'pushoverToken'],
  },
  email: {
    schema: z.object({
      /** Lets people get their notifications by email (Account → Notifications). */
      enabled: z.boolean().default(false),
      host: z.string().trim().max(255).regex(/^[\w.-]*$/, 'A host name like smtp.example.com').default(''),
      port: z.number().int().min(1).max(65535).default(587),
      /** "starttls" upgrades a plain connection (port 587); "tls" is encrypted from the start (port 465). */
      security: z.enum(['starttls', 'tls', 'none']).default('starttls'),
      username: z.string().max(255).default(''),
      password: z.string().max(500).default(''),
      from: z.union([z.literal(''), z.email().max(254)]).default(''),
      fromName: z.string().trim().max(100).default('Cinemask'),
      /** The weekly "new this week and coming up" email people can turn on in Account → Notifications. */
      digestEnabled: z.boolean().default(true),
      /** Day of the week (0 is Sunday) and hour (0–23, in TZ) it goes out. */
      digestDay: z.number().int().min(0).max(6).default(0),
      digestHour: z.number().int().min(0).max(23).default(9),
    }),
    secrets: ['password'],
  },
  /** The keys browsers use to check that push notifications come from this server. Made on first start. */
  webpush: {
    schema: z.object({
      publicKey: z.string().max(200).default(''),
      privateKey: z.string().max(200).default(''),
    }),
    secrets: ['privateKey'],
  },
  music: {
    schema: z.object({
      /** Which releases to prefer: lossless (FLAC), lossy (MP3/AAC), or whichever is best seeded. */
      format: z.enum(['any', 'lossless', 'lossy']).default('any'),
      /** Followed artists' new albums are requested and downloaded by themselves. */
      followNewReleases: z.boolean().default(true),
    }),
    secrets: [],
  },
  overlays: {
    schema: z.object({
      /** Draws badges on posters and pushes them to the media servers (posters/overlays.ts). */
      enabled: z.boolean().default(false),
      resolution: z.boolean().default(true),
      rating: z.boolean().default(true),
      /** "New" on titles added (or with episodes added) in this many days; 0 turns it off. */
      newDays: z.number().int().min(0).max(90).default(14),
      /** Returning, Ended or Canceled on shows. */
      showStatus: z.boolean().default(false),
      /** Age rating (PG-13, TV-Y7…). */
      certification: z.boolean().default(false),
    }),
    secrets: [],
  },
  extras: {
    schema: z.object({
      /** yt-dlp downloads trailers into media folders, where Plex and Jellyfin pick them up. */
      trailersEnabled: z.boolean().default(true),
      ytDlpPath: z.string().trim().max(500).default('/usr/local/bin/yt-dlp'),
      trailerMaxHeight: z.union([z.literal(720), z.literal(1080), z.literal(2160)]).default(1080),
      /** Fetch a trailer automatically for titles Cinemask manages: after an import, when added, and hourly for any without one. */
      autoDownloadTrailers: z.boolean().default(true),
      /** YouTube channel subscriptions: where videos go, best quality, how often channels are checked. */
      youtubePath: z.string().trim().max(1000).default('/media/youtube'),
      /** Where yt-dlp works on a video before it's moved into the YouTube folder. Empty downloads straight into it. */
      youtubeDownloadPath: z.string().trim().max(1000).default(''),
      youtubeMaxHeight: z.union([z.literal(720), z.literal(1080), z.literal(2160)]).default(1080),
      youtubeCheckHours: z.number().int().min(1).max(168).default(6),
      /** Also offer posters from ThePosterDB (scraped from its website, so it may break). */
      thePosterDb: z.boolean().default(false),
    }),
    secrets: [],
  },
  /** Buster, the in-app chat assistant: recommendations, requests and help with stuck imports. */
  assistant: {
    schema: z.object({
      enabled: z.boolean().default(false),
      /** Claude through the Anthropic API, or a model on an Ollama server on your network. */
      provider: z.enum(['anthropic', 'ollama']).default('anthropic'),
      anthropicApiKey: z.string().max(500).default(''),
      anthropicModel: z.enum(ASSISTANT_MODELS).default('claude-opus-5-5'),
      ollamaUrl: httpUrl.default(''),
      ollamaModel: z.string().trim().max(200).regex(/^[\w.:/-]*$/, 'A model name like qwen3:8b').default('qwen3:8b'),
      /** The lowest role that may chat. Buster only ever gets the tools that person's role already allows. */
      minRole: z.enum(['user', 'manager', 'admin']).default('user'),
    }),
    secrets: ['anthropicApiKey'],
  },
} as const satisfies Record<string, { schema: z.ZodObject; secrets: readonly string[] }>;

export type SectionName = keyof typeof SETTINGS;
export type SectionValue<S extends SectionName> = z.output<(typeof SETTINGS)[S]['schema']>;
export const SECTION_NAMES = Object.keys(SETTINGS) as SectionName[];
