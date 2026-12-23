import { sqliteTable, text, integer, index, primaryKey, real, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const ROLES = ['user', 'manager', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  displayName: text('display_name'),
  email: text('email'),
  passwordHash: text('password_hash'),
  role: text('role', { enum: ROLES }).notNull().default('user'),
  isOwner: integer('is_owner', { mode: 'boolean' }).notNull().default(false),
  disabled: integer('disabled', { mode: 'boolean' }).notNull().default(false),
  oidcSubject: text('oidc_subject').unique(),
  plexId: text('plex_id').unique(),
  failedLogins: integer('failed_logins').notNull().default(0),
  lockedUntil: integer('locked_until'),
  createdAt: integer('created_at').notNull(),
  lastLoginAt: integer('last_login_at'),
  homeLayout: text('home_layout'), // JSON HomeRow[]; null means the default layout
  theme: text('theme'), // null means the browser's last choice (dark by default)
  // A user's requests of that kind download without a manager's approval.
  autoApproveMovies: integer('auto_approve_movies', { mode: 'boolean' }).notNull().default(false),
  autoApproveShows: integer('auto_approve_shows', { mode: 'boolean' }).notNull().default(false),
  /** Movies this user may request per period (Settings → Requests). Null uses the default; 0 means no limit. */
  movieRequestLimit: integer('movie_request_limit'),
  /** Show seasons this user may request per period. Null uses the default; 0 means no limit. */
  seasonRequestLimit: integer('season_request_limit'),
  /** May ask for titles in 4K (managers always can). */
  canRequest4k: integer('can_request_4k', { mode: 'boolean' }).notNull().default(false),
  /** JSON NotifyPrefs (notify/personal.ts): push, email and the events turned off. Null means the defaults. */
  notifyPrefs: text('notify_prefs'),
  /** The user's own plex.tv token (sealed), kept from Plex sign-in or linking, to read their watchlist. */
  plexToken: text('plex_token'),
  /** The Jellyfin user whose favourites count as this user's watchlist (set by an admin). */
  jellyfinUserId: text('jellyfin_user_id'),
  /** Turn watchlist items into requests automatically. */
  watchlistSync: integer('watchlist_sync', { mode: 'boolean' }).notNull().default(false),
  watchlistSyncedAt: integer('watchlist_synced_at'),
  watchlistError: text('watchlist_error'),
  /** Kids profile: the oldest age rating this user may see and request (such as 12). Null means no limit. */
  maxAge: integer('max_age'),
  /** Interface language (src/web/lib/i18n.ts). Null follows the browser. */
  language: text('language'),
  /** Only show TMDB titles originally in this language while browsing (library/language.ts). Null follows the server default; 'any' shows all. */
  titleLanguage: text('title_language'),
  /** Authenticator app secret (sealed with the instance key); null when not set up. See auth/twofactor.ts. */
  totpSecret: text('totp_secret'),
  /** The last 30-second step a code was accepted for, so a code can't be used twice. */
  totpLastStep: integer('totp_last_step'),
  /** JSON string[] of sha256 hashes of unused recovery codes. */
  recoveryCodes: text('recovery_codes'),
  /** The person's Trakt tokens (sealed JSON) and username, from linking in Account. */
  traktToken: text('trakt_token'),
  traktUser: text('trakt_user'),
});

/** Invite links that let someone make their own account (auth/invites.ts). Only a hash of the code is kept. */
export const invites = sqliteTable('invites', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  codeHash: text('code_hash').notNull().unique(),
  /** The code itself, sealed, so the link can be copied again later. */
  code: text('code').notNull(),
  label: text('label'),
  role: text('role', { enum: ROLES }).notNull().default('user'),
  maxAge: integer('max_age'),
  canRequest4k: integer('can_request_4k', { mode: 'boolean' }).notNull().default(false),
  /** How many accounts it can still make; null means no limit. */
  usesLeft: integer('uses_left'),
  used: integer('used').notNull().default(0),
  expiresAt: integer('expires_at'),
  /** Share the Plex server with people who join with Plex: null libraries means all of them (JSON string[] of section keys). */
  plexShare: integer('plex_share', { mode: 'boolean' }).notNull().default(false),
  plexSections: text('plex_sections'),
  /** Also make a Jellyfin account with the same name and password. */
  jellyfinAccount: integer('jellyfin_account', { mode: 'boolean' }).notNull().default(false),
  /** Also make a BingeBandit account (never an admin) with the same name and password. */
  bingebanditAccount: integer('bingebandit_account', { mode: 'boolean' }).notNull().default(false),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull(),
});

export const inviteUses = sqliteTable(
  'invite_uses',
  {
    inviteId: integer('invite_id')
      .notNull()
      .references(() => invites.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    usedAt: integer('used_at').notNull(),
    /** Anything that didn't work out (a Plex share or Jellyfin account), for the admin. */
    note: text('note'),
  },
  (t) => [primaryKey({ columns: [t.inviteId, t.userId] })],
);

/** Passkeys (WebAuthn credentials) people sign in with. See auth/twofactor.ts. */
export const passkeys = sqliteTable(
  'passkeys',
  {
    /** The credential id, base64url. */
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    publicKey: text('public_key').notNull(), // base64url COSE key
    counter: integer('counter').notNull().default(0),
    transports: text('transports'), // JSON string[]
    name: text('name').notNull(),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [index('passkeys_user_idx').on(t.userId)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(), // sha256 of the cookie token; the raw token is never stored
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(), // JSON; secret leaves are encrypted strings
  updatedAt: integer('updated_at').notNull(),
});

export const authStates = sqliteTable('auth_states', {
  state: text('state').primaryKey(),
  kind: text('kind').notNull(), // 'oidc' | 'plex'
  data: text('data').notNull(), // JSON
  expiresAt: integer('expires_at').notNull(),
});

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id'),
    username: text('username'),
    action: text('action').notNull(),
    target: text('target'),
    details: text('details'),
    ip: text('ip'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('audit_created_idx').on(t.createdAt)],
);

export const MEDIA_KINDS = ['movie', 'show'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export const SERVERS = ['plex', 'jellyfin', 'bingebandit', 'emby'] as const;
export type ServerType = (typeof SERVERS)[number];

/** Metadata for a movie or show, keyed by TMDB id. Filled from TMDB and cached. */
export const media = sqliteTable(
  'media',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    tvdbId: integer('tvdb_id'),
    imdbId: text('imdb_id'),
    title: text('title').notNull(),
    year: integer('year'),
    overview: text('overview'),
    posterPath: text('poster_path'),
    backdropPath: text('backdrop_path'),
    releaseDate: text('release_date'),
    digitalRelease: text('digital_release'),
    physicalRelease: text('physical_release'),
    nextAirDate: text('next_air_date'),
    tmdbStatus: text('tmdb_status'),
    runtime: integer('runtime'),
    genres: text('genres'),
    network: text('network'),
    rating: real('rating'),
    trailerKey: text('trailer_key'),
    posterOverride: text('poster_override'), // poster chosen in the app; pushed to Plex/Jellyfin
    /** Summary and backdrop written in the app. Shown instead of TMDB's; metadata refreshes leave them alone. */
    overviewOverride: text('overview_override'),
    backdropOverride: text('backdrop_override'),
    metadataUpdatedAt: integer('metadata_updated_at'),
    /** Age rating such as "PG-13" or "TV-14"; '' when TMDB has none, null when not looked up yet. */
    certification: text('certification'),
    /** The age that rating is for (PG-13 → 13), used by kids profiles. Null when unrated. */
    minAge: integer('min_age'),
  },
  (t) => [uniqueIndex('media_kind_tmdb').on(t.kind, t.tmdbId)],
);

/** What is actually on a media server, refreshed by library sync. */
export const libraryItems = sqliteTable(
  'library_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    server: text('server', { enum: SERVERS }).notNull(),
    externalKey: text('external_key').notNull(),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    tmdbId: integer('tmdb_id'),
    tvdbId: integer('tvdb_id'),
    imdbId: text('imdb_id'),
    resolution: text('resolution'),
    addedAt: integer('added_at'),
    mediaId: integer('media_id').references(() => media.id, { onDelete: 'set null' }),
    /** Times played by the server's own account, and when last. Null when the server doesn't say. */
    viewCount: integer('view_count'),
    lastViewedAt: integer('last_viewed_at'),
    /** Plex labels, Jellyfin tags or BingeBandit labels. JSON string[]. */
    labels: text('labels'),
    /** The Plex or BingeBandit library the item is in ("Movies", "Kids Movies"); null for Jellyfin. */
    library: text('library'),
    /** Bytes its files take, as the server reports them (a show adds up its episodes). Null when the server doesn't say. */
    sizeBytes: integer('size_bytes'),
  },
  (t) => [uniqueIndex('library_server_key').on(t.server, t.externalKey), index('library_items_media_idx').on(t.mediaId)],
);

export const libraryEpisodes = sqliteTable(
  'library_episodes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    libraryItemId: integer('library_item_id')
      .notNull()
      .references(() => libraryItems.id, { onDelete: 'cascade' }),
    season: integer('season').notNull(),
    episode: integer('episode').notNull(),
    title: text('title'),
    resolution: text('resolution'),
    viewCount: integer('view_count'),
    lastViewedAt: integer('last_viewed_at'),
    sizeBytes: integer('size_bytes'),
  },
  (t) => [index('library_episodes_item_idx').on(t.libraryItemId, t.season, t.episode)],
);

/**
 * Summary and artwork written in the app for a library title with no TMDB match (a YouTube channel
 * on Plex, home videos). Keyed like match_overrides, so it survives library sync replacing the rows.
 */
export const itemMetadata = sqliteTable(
  'item_metadata',
  {
    server: text('server', { enum: SERVERS }).notNull(),
    externalKey: text('external_key').notNull(),
    overview: text('overview'),
    poster: text('poster'),
    backdrop: text('backdrop'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.server, t.externalKey] })],
);

/** A title fixed by hand to the right TMDB entry. Library sync applies it every time. */
export const matchOverrides = sqliteTable(
  'match_overrides',
  {
    server: text('server', { enum: SERVERS }).notNull(),
    externalKey: text('external_key').notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.server, t.externalKey] })],
);

export const httpCache = sqliteTable('http_cache', {
  key: text('key').primaryKey(),
  body: text('body').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

export const qualityProfiles = sqliteTable('quality_profiles', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  qualities: text('qualities').notNull(), // JSON QualityId[]
  cutoff: text('cutoff').notNull(),
  upgradesAllowed: integer('upgrades_allowed', { mode: 'boolean' }).notNull().default(true),
  /** 'any', or an ISO 639-1 code such as 'en'. Releases in other languages are skipped. */
  language: text('language').notNull().default('any'),
  createdAt: integer('created_at').notNull(),
  /** JSON { [customFormatId]: score }. */
  formatScores: text('format_scores').notNull().default('{}'),
  /** Releases scoring below this are not grabbed automatically. */
  minFormatScore: integer('min_format_score').notNull().default(0),
  /** Keep upgrading a file at the cutoff quality until its format score reaches this. 0 turns it off. */
  upgradeUntilFormatScore: integer('upgrade_until_format_score').notNull().default(0),
  /** A TRaSH Guides profile this one follows (arr/trash.ts): 'radarr' or 'sonarr', its guide id, and the last sync. */
  trashApp: text('trash_app', { enum: ['radarr', 'sonarr'] }),
  trashId: text('trash_id'),
  trashSyncedAt: integer('trash_synced_at'),
});

/** Named release rules (HDR, Atmos, a release group…) that quality profiles score. See arr/formats.ts. */
export const customFormats = sqliteTable('custom_formats', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  rules: text('rules').notNull(), // JSON FormatRule[]
  createdAt: integer('created_at').notNull(),
  /** The TRaSH Guides id of a format synced from the guides; null for formats made here. */
  trashId: text('trash_id'),
});

/** A movie or show the app keeps an eye on: searches for it, downloads and upgrades it. */
export const SERIES_TYPES = ['standard', 'daily', 'anime'] as const;
export type SeriesType = (typeof SERIES_TYPES)[number];

export const monitored = sqliteTable(
  'monitored',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    profileId: integer('profile_id')
      .notNull()
      .references(() => qualityProfiles.id),
    monitored: integer('monitored', { mode: 'boolean' }).notNull().default(true),
    seasons: text('seasons'), // JSON number[]; null means every season
    path: text('path'),
    filePath: text('file_path'),
    fileQuality: text('file_quality'),
    addedBy: integer('added_by').references(() => users.id, { onDelete: 'set null' }),
    addedAt: integer('added_at').notNull(),
    lastSearchAt: integer('last_search_at'),
    /** Which root folder (Settings → Media management) new files go to; null is the default one. */
    rootId: text('root_id'),
    /** Largest wanted release in MB, per movie or per episode. Null uses the default from settings; 0 means no limit. */
    maxSizeMb: integer('max_size_mb'),
    /** Doubles the default size limit for this title (when maxSizeMb is null). */
    largerFiles: integer('larger_files', { mode: 'boolean' }).notNull().default(false),
    /** The release the file came from, and its custom format score when it was imported. */
    fileRelease: text('file_release'),
    fileFormatScore: integer('file_format_score'),
    /** JSON FileInfo (files/mediainfo.ts): what ffprobe found in the movie's file. */
    fileInfo: text('file_info'),
    /** Shows: "anime" releases are numbered by absolute episode, "daily" ones by air date. */
    seriesType: text('series_type', { enum: SERIES_TYPES }).notNull().default('standard'),
    /** Kept on purpose: the storage manager never suggests or deletes it. */
    keep: integer('keep', { mode: 'boolean' }).notNull().default(false),
    /** Searches in a row that found only releases over the size limit (see autoRaiseSizeAfter). */
    oversizeStrikes: integer('oversize_strikes').notNull().default(0),
    /** When the size limit was last raised automatically, and what it was before (MB; null was the default). */
    sizeRaisedAt: integer('size_raised_at'),
    sizeRaisedFrom: integer('size_raised_from'),
    /** Off once someone undoes an automatic raise: this title's limit is then left as set. */
    autoSize: integer('auto_size', { mode: 'boolean' }).notNull().default(true),
    /** Searches in a row that found only releases below the profile's qualities (see acceptLowerQualityAfter), and when the first was. */
    lowQualityStrikes: integer('low_quality_strikes').notNull().default(0),
    lowQualitySince: integer('low_quality_since'),
    /** When this title started taking the best release below its profile, since nothing better turned up. Null: it doesn't. */
    lowerQualityAt: integer('lower_quality_at'),
    /** Off once someone undoes that: lower qualities are then never taken by themselves. */
    autoQuality: integer('auto_quality', { mode: 'boolean' }).notNull().default(true),
  },
  (t) => [uniqueIndex('monitored_kind_tmdb').on(t.kind, t.tmdbId)],
);

/** Titles removed from monitoring by hand, so library sync doesn't add them back. */
export const monitorExclusions = sqliteTable(
  'monitor_exclusions',
  {
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.tmdbId] })],
);

export const monitoredEpisodes = sqliteTable(
  'monitored_episodes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    monitoredId: integer('monitored_id')
      .notNull()
      .references(() => monitored.id, { onDelete: 'cascade' }),
    season: integer('season').notNull(),
    episode: integer('episode').notNull(),
    title: text('title'),
    airDate: text('air_date'),
    monitored: integer('monitored', { mode: 'boolean' }).notNull().default(true),
    filePath: text('file_path'),
    fileQuality: text('file_quality'),
    /** TMDB's episode_type: "standard", "mid_season" or "finale". */
    episodeType: text('episode_type'),
    fileRelease: text('file_release'),
    fileFormatScore: integer('file_format_score'),
    fileInfo: text('file_info'),
    /** Position counting every regular episode from the first (anime numbering). */
    absoluteNumber: integer('absolute_number'),
  },
  (t) => [uniqueIndex('monitored_episode_key').on(t.monitoredId, t.season, t.episode), index('monitored_episodes_air_idx').on(t.airDate)],
);

export const REQUEST_STATUSES = ['pending', 'approved', 'declined', 'available'] as const;

export const requests = sqliteTable(
  'requests',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    posterPath: text('poster_path'),
    seasons: text('seasons'),
    status: text('status', { enum: REQUEST_STATUSES }).notNull(),
    requestedBy: integer('requested_by').references(() => users.id, { onDelete: 'set null' }),
    requestedByName: text('requested_by_name'),
    decidedByName: text('decided_by_name'),
    decidedAt: integer('decided_at'),
    reason: text('reason'),
    monitoredId: integer('monitored_id').references(() => monitored.id, { onDelete: 'set null' }),
    createdAt: integer('created_at').notNull(),
    /** Asked for in 4K: approval uses the 4K profile and folder from Settings → Requests. */
    fourK: integer('four_k', { mode: 'boolean' }).notNull().default(false),
    /** A short note from the requester, such as "the 2005 one, not the remake". */
    note: text('note'),
    /** Asks for a better copy of something already on the server; approval runs an upgrade search. */
    upgrade: integer('upgrade', { mode: 'boolean' }).notNull().default(false),
    /** For upgrades: the quality profile the requester asked for (the manager can pick another). */
    profileId: integer('profile_id'),
  },
  (t) => [index('requests_status_idx').on(t.status), index('requests_user_idx').on(t.requestedBy, t.createdAt)],
);

/** People who want the same title as an open request ("me too"); they hear when it's ready. */
export const requestFollowers = sqliteTable(
  'request_followers',
  {
    requestId: integer('request_id')
      .notNull()
      .references(() => requests.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.requestId, t.userId] }), index('request_followers_user_idx').on(t.userId)],
);

export const indexers = sqliteTable('indexers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  type: text('type', { enum: ['newznab', 'torznab'] }).notNull(),
  url: text('url').notNull(),
  apiKey: text('api_key'), // encrypted
  categories: text('categories').notNull().default('[]'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  priority: integer('priority').notNull().default(25),
  source: text('source', { enum: ['manual', 'prowlarr'] }).notNull().default('manual'),
  prowlarrId: integer('prowlarr_id').unique(),
});

export const DOWNLOAD_CLIENT_TYPES = ['qbittorrent', 'transmission', 'deluge', 'rtorrent', 'flood', 'utorrent', 'sabnzbd', 'nzbget'] as const;
export type DownloadClientType = (typeof DOWNLOAD_CLIENT_TYPES)[number];

export const downloadClients = sqliteTable('download_clients', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  type: text('type', { enum: DOWNLOAD_CLIENT_TYPES }).notNull(),
  protocol: text('protocol', { enum: ['torrent', 'usenet'] }).notNull(),
  url: text('url').notNull(),
  username: text('username'),
  password: text('password'), // encrypted
  category: text('category').notNull().default('media-manager'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  priority: integer('priority').notNull().default(1),
});

export const DOWNLOAD_STATUSES = ['held', 'queued', 'downloading', 'paused', 'completed', 'importing', 'imported', 'failed', 'removed'] as const;
export type DownloadStatus = (typeof DOWNLOAD_STATUSES)[number];

export const downloads = sqliteTable(
  'downloads',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    clientId: integer('client_id').references(() => downloadClients.id, { onDelete: 'set null' }),
    downloadId: text('download_id'),
    monitoredId: integer('monitored_id').references(() => monitored.id, { onDelete: 'set null' }),
    episodes: text('episodes'), // JSON {season, episodes[]} for TV grabs
    title: text('title').notNull(),
    quality: text('quality'),
    size: integer('size'),
    protocol: text('protocol', { enum: ['torrent', 'usenet', 'direct'] }).notNull(),
    indexer: text('indexer'),
    status: text('status', { enum: DOWNLOAD_STATUSES }).notNull(),
    progress: real('progress').notNull().default(0),
    error: text('error'),
    outputPath: text('output_path'),
    sourceUrl: text('source_url'),
    addedBy: integer('added_by').references(() => users.id, { onDelete: 'set null' }),
    addedAt: integer('added_at').notNull(),
    completedAt: integer('completed_at'),
    importedAt: integer('imported_at'),
    bookId: integer('book_id'), // set for audiobook/ebook grabs instead of monitoredId
    albumId: integer('album_id'), // set for music grabs (music/service.ts)
    /** Download-client category or label it was sent with. */
    category: text('category'),
    /** Something worth knowing that didn't stop the download, e.g. bigger than the size limit. */
    warning: text('warning'),
    /** For links: where the finished download goes, as a destination key (see arr/roots.ts), with an optional name. JSON. */
    destination: text('destination'),
    /** A release over the size limit waiting for someone to confirm it (status "held"): the release, sealed, since its link can carry an indexer key. */
    heldRelease: text('held_release'),
    /** Replaces the file on disk even if it looks as good (an Upgrade, or a fix for a problem report). */
    replaceFile: integer('replace_file', { mode: 'boolean' }).notNull().default(false),
    /** The problem report this download fixes; it's marked fixed once the download is imported. */
    issueId: integer('issue_id'),
    /** Imported, but left in the torrent client until the seeding goal is met. */
    seeding: integer('seeding', { mode: 'boolean' }).notNull().default(false),
    /** When the progress last moved, for spotting stalled downloads. */
    progressAt: integer('progress_at'),
  },
  (t) => [index('downloads_status_idx').on(t.status), index('downloads_monitored_idx').on(t.monitoredId)],
);

/**
 * Why the last automatic search of a title didn't get something it wants: one row per episode still
 * wanted (season and episode -1 for a movie). Rows go when a search grabs it; the notification center
 * only shows rows for things still missing.
 */
export const SEARCH_OUTCOMES = ['oversize', 'rejected', 'not_found'] as const;
export type SearchOutcome = (typeof SEARCH_OUTCOMES)[number];

export const searchOutcomes = sqliteTable(
  'search_outcomes',
  {
    monitoredId: integer('monitored_id')
      .notNull()
      .references(() => monitored.id, { onDelete: 'cascade' }),
    season: integer('season').notNull(),
    episode: integer('episode').notNull(),
    reason: text('reason', { enum: SEARCH_OUTCOMES }).notNull(),
    /** The most common rejection, for "rejected". */
    detail: text('detail'),
    /** Releases the search found for this episode or movie. */
    found: integer('found').notNull().default(0),
    /** For "oversize": the smallest release found (bytes per episode or movie) and the limit then. */
    smallest: integer('smallest'),
    sizeLimit: integer('size_limit'),
    searchedAt: integer('searched_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.monitoredId, t.season, t.episode] })],
);

/** Notification center items a manager dismissed; one comes back when its fingerprint changes. */
export const noticeDismissals = sqliteTable('notice_dismissals', {
  key: text('key').primaryKey(),
  fingerprint: text('fingerprint').notNull(),
  dismissedBy: integer('dismissed_by').references(() => users.id, { onDelete: 'set null' }),
  dismissedAt: integer('dismissed_at').notNull(),
});

export const blocklist = sqliteTable('blocklist', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  monitoredId: integer('monitored_id').references(() => monitored.id, { onDelete: 'cascade' }),
  releaseTitle: text('release_title').notNull(),
  indexer: text('indexer'),
  reason: text('reason'),
  createdAt: integer('created_at').notNull(),
});

export const LIST_SOURCES = ['mdblist', 'tmdb_list', 'tmdb_discover', 'csv', 'trakt', 'watchmask'] as const;
export type ListSource = (typeof LIST_SOURCES)[number];

export const lists = sqliteTable('lists', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  source: text('source', { enum: LIST_SOURCES }).notNull(),
  config: text('config').notNull().default('{}'), // JSON, depends on source
  kind: text('kind', { enum: MEDIA_KINDS }),
  autoAdd: integer('auto_add', { mode: 'boolean' }).notNull().default(false),
  profileId: integer('profile_id').references(() => qualityProfiles.id, { onDelete: 'set null' }),
  searchOnAdd: integer('search_on_add', { mode: 'boolean' }).notNull().default(true),
  syncHours: integer('sync_hours').notNull().default(12),
  lastSyncAt: integer('last_sync_at'),
  lastError: text('last_error'),
  itemCount: integer('item_count').notNull().default(0),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull(),
});

export const listItems = sqliteTable(
  'list_items',
  {
    listId: integer('list_id')
      .notNull()
      .references(() => lists.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    posterPath: text('poster_path'),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.listId, t.kind, t.tmdbId] })],
);

export const COLLECTION_SOURCES = ['manual', 'tmdb', 'list', 'plex', 'jellyfin', 'bingebandit'] as const;

export const collections = sqliteTable('collections', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  description: text('description'),
  poster: text('poster'), // TMDB path, https URL, or plex:/jellyfin:/bingebandit: image path
  source: text('source', { enum: COLLECTION_SOURCES }).notNull(),
  sourceId: text('source_id'),
  syncPlex: integer('sync_plex', { mode: 'boolean' }).notNull().default(false),
  syncJellyfin: integer('sync_jellyfin', { mode: 'boolean' }).notNull().default(false),
  plexKey: text('plex_key'),
  jellyfinId: text('jellyfin_id'),
  lastPushAt: integer('last_push_at'),
  lastError: text('last_error'),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull(),
  /** Label put on every item of this collection in Plex, for smart filters and other tools. */
  plexLabel: text('plex_label'),
  /** Keep the items in step with everything on the server carrying this label (Plex) or tag (Jellyfin). */
  fromLabel: text('from_label'),
  /** The Plex library a collection came from ("Movies", "Kids Movies"); null for collections not tied to one. */
  library: text('library'),
  syncBingebandit: integer('sync_bingebandit', { mode: 'boolean' }).notNull().default(false),
  /** The BingeBandit collections this one is pushed to or came from, one per library. JSON number[]. */
  bingebanditIds: text('bingebandit_ids'),
});

export const collectionItems = sqliteTable(
  'collection_items',
  {
    collectionId: integer('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    posterPath: text('poster_path'),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.kind, t.tmdbId] })],
);

export const BOOK_FORMATS = ['audiobook', 'ebook'] as const;
export type BookFormat = (typeof BOOK_FORMATS)[number];
export const BOOK_STATUSES = ['pending', 'approved', 'declined', 'downloading', 'available', 'failed'] as const;

export const books = sqliteTable(
  'books',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    workKey: text('work_key').notNull(), // Open Library work, e.g. /works/OL45804W
    format: text('format', { enum: BOOK_FORMATS }).notNull(),
    title: text('title').notNull(),
    author: text('author'),
    year: integer('year'),
    coverId: integer('cover_id'),
    isbn: text('isbn'),
    status: text('status', { enum: BOOK_STATUSES }).notNull(),
    requestedBy: integer('requested_by').references(() => users.id, { onDelete: 'set null' }),
    requestedByName: text('requested_by_name'),
    decidedByName: text('decided_by_name'),
    decidedAt: integer('decided_at'),
    reason: text('reason'),
    externalId: text('external_id'), // Shelfmark download id
    path: text('path'),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [uniqueIndex('books_work_key_format_unique').on(t.workKey, t.format), index('books_status_idx').on(t.status)],
);

export const absItems = sqliteTable('abs_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  absId: text('abs_id').notNull().unique(),
  libraryId: text('library_id').notNull(),
  mediaType: text('media_type', { enum: ['book', 'podcast'] }).notNull(),
  title: text('title').notNull(),
  author: text('author'),
  asin: text('asin'),
  isbn: text('isbn'),
  addedAt: integer('added_at'),
});

/** What's in BookBandit (the ebook library), mirrored so search can say "in BookBandit" without asking it. */
export const bookbanditItems = sqliteTable('bookbandit_items', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  bbId: text('bb_id').notNull().unique(),
  title: text('title').notNull(),
  author: text('author'),
  year: integer('year'),
  hasCover: integer('has_cover', { mode: 'boolean' }).notNull().default(false),
  /** Order BookBandit listed it in (newest first), so the grid shows recent additions first. */
  position: integer('position').notNull().default(0),
});

export const API_KEY_ACCESS = ['read', 'full'] as const;
/** Parts of the app a key can be limited to (auth/apikeys.ts says which routes each covers). */
export const API_KEY_SCOPES = ['library', 'requests', 'family', 'downloads', 'books'] as const;

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(), // first characters, shown so people can tell keys apart
    keyHash: text('key_hash').notNull().unique(), // scrypt of the key, salted from the instance key; the key itself is never stored
    access: text('access', { enum: API_KEY_ACCESS }).notNull(),
    scopes: text('scopes'), // JSON array of API_KEY_SCOPES the key is limited to; null means every part of the app
    role: text('role', { enum: ROLES }), // the highest role the key acts with; null means its owner's current role
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
    expiresAt: integer('expires_at'),
  },
  (t) => [index('api_keys_user_idx').on(t.userId)],
);

export const YOUTUBE_MODES = ['new', 'all', 'playlists'] as const;
export const YOUTUBE_VIDEO_STATUSES = ['wanted', 'skipped', 'downloading', 'done', 'failed'] as const;

export const youtubeChannels = sqliteTable('youtube_channels', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  url: text('url').notNull().unique(), // canonical channel or playlist URL
  channelId: text('channel_id'),
  name: text('name').notNull(),
  description: text('description'),
  mode: text('mode', { enum: YOUTUBE_MODES }).notNull(),
  playlists: text('playlists'), // JSON [{ id, title }] followed in "playlists" mode
  /** Nothing downloads on its own: the channel's videos are listed and someone picks which to get. */
  pick: integer('pick', { mode: 'boolean' }).notNull().default(false),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  lastCheckedAt: integer('last_checked_at'),
  lastError: text('last_error'),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull(),
});

export const youtubeVideos = sqliteTable(
  'youtube_videos',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    channelId: integer('channel_id')
      .notNull()
      .references(() => youtubeChannels.id, { onDelete: 'cascade' }),
    videoId: text('video_id').notNull(),
    title: text('title').notNull(),
    playlistId: text('playlist_id'),
    publishedAt: text('published_at'), // YYYY-MM-DD, known once the video's details are read
    status: text('status', { enum: YOUTUBE_VIDEO_STATUSES }).notNull(),
    path: text('path'),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [uniqueIndex('youtube_videos_channel_video_unique').on(t.channelId, t.videoId), index('youtube_videos_status_idx').on(t.status)],
);

/** A household member's stars (1 to 5) and optional review of a title. */
export const ratings = sqliteTable(
  'ratings',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    stars: integer('stars').notNull(),
    review: text('review'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.tmdbId] }), index('ratings_title_idx').on(t.kind, t.tmdbId)],
);

export const movieNights = sqliteTable(
  'movie_nights',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The film, once picked. Null while the family is still choosing from the shortlist. */
    kind: text('kind', { enum: MEDIA_KINDS }),
    tmdbId: integer('tmdb_id'),
    title: text('title'),
    year: integer('year'),
    posterPath: text('poster_path'),
    startsAt: integer('starts_at').notNull(),
    note: text('note'),
    hostId: integer('host_id').references(() => users.id, { onDelete: 'set null' }),
    hostName: text('host_name'),
    /** When the "starting soon" notification went out. */
    remindedAt: integer('reminded_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('movie_nights_starts_idx').on(t.startsAt)],
);

export const RSVP_ANSWERS = ['yes', 'maybe', 'no'] as const;

export const movieNightRsvps = sqliteTable(
  'movie_night_rsvps',
  {
    nightId: integer('night_id')
      .notNull()
      .references(() => movieNights.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    answer: text('answer', { enum: RSVP_ANSWERS }).notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.nightId, t.userId] })],
);

/** The titles the family is choosing between for a movie night. */
export const movieNightPicks = sqliteTable(
  'movie_night_picks',
  {
    nightId: integer('night_id')
      .notNull()
      .references(() => movieNights.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    posterPath: text('poster_path'),
    addedBy: integer('added_by').references(() => users.id, { onDelete: 'set null' }),
    addedByName: text('added_by_name'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.nightId, t.kind, t.tmdbId] })],
);

/** One vote per person per night, for a title on its shortlist (goes when the pick does). */
export const movieNightVotes = sqliteTable(
  'movie_night_votes',
  {
    nightId: integer('night_id').notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.nightId, t.userId] })],
);

export const GAMES = ['trivia', 'scene'] as const;
export type Game = (typeof GAMES)[number];

/** One round of a game. The questions (answers included) stay on the server; the player only sees the choices. */
export const gameRounds = sqliteTable(
  'game_rounds',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    game: text('game', { enum: GAMES }).notNull(),
    questions: text('questions').notNull(), // JSON GameQuestion[]
    total: integer('total').notNull(),
    score: integer('score'),
    createdAt: integer('created_at').notNull(),
    finishedAt: integer('finished_at'),
  },
  (t) => [index('game_rounds_user_idx').on(t.userId, t.finishedAt)],
);

/** A browser or phone where someone turned on notifications (Web Push). */
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    /** A label for Account, like "Chrome on Android". */
    device: text('device'),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
  },
  (t) => [index('push_subscriptions_user_idx').on(t.userId)],
);

export const ISSUE_TYPES = ['audio', 'subtitles', 'video', 'playback', 'wrong', 'other'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];
export const ISSUE_STATUSES = ['open', 'fixing', 'resolved'] as const;

/** "Report a problem" on a movie, show, season or episode. */
export const issues = sqliteTable(
  'issues',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    year: integer('year'),
    posterPath: text('poster_path'),
    season: integer('season'),
    episode: integer('episode'),
    type: text('type', { enum: ISSUE_TYPES }).notNull(),
    message: text('message'),
    status: text('status', { enum: ISSUE_STATUSES }).notNull(),
    reportedBy: integer('reported_by').references(() => users.id, { onDelete: 'set null' }),
    reportedByName: text('reported_by_name'),
    resolvedByName: text('resolved_by_name'),
    /** What was done about it, shown to the person who reported it. */
    resolution: text('resolution'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('issues_status_idx').on(t.status), index('issues_title_idx').on(t.kind, t.tmdbId)],
);

export const WATCHLIST_SOURCES = ['plex', 'jellyfin', 'trakt'] as const;

/** Titles seen on a user's Plex watchlist or Jellyfin favourites, so each is only requested once. */
export const watchlistItems = sqliteTable(
  'watchlist_items',
  {
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: text('source', { enum: WATCHLIST_SOURCES }).notNull(),
    kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
    tmdbId: integer('tmdb_id').notNull(),
    title: text('title').notNull(),
    /** What happened: "requested", "following", "on_server", or why it couldn't be requested. */
    result: text('result'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.source, t.kind, t.tmdbId] })],
);

/** Deleted files kept for a while (Settings → Storage) so a mistake can be undone. */
export const recycleBin = sqliteTable('recycle_bin', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind', { enum: MEDIA_KINDS }).notNull(),
  tmdbId: integer('tmdb_id'),
  title: text('title').notNull(),
  originalPath: text('original_path').notNull(),
  binPath: text('bin_path').notNull(),
  size: integer('size').notNull().default(0),
  reason: text('reason'),
  deletedByName: text('deleted_by_name'),
  deletedAt: integer('deleted_at').notNull(),
});

/** Plays seen on the media servers' session lists (playing/service.ts): Now playing and watch stats. */
export const plays = sqliteTable(
  'plays',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    server: text('server', { enum: SERVERS }).notNull(),
    sessionId: text('session_id').notNull(),
    /** Still in the server's session list. */
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    user: text('user').notNull(),
    kind: text('kind', { enum: ['movie', 'episode', 'other'] }).notNull(),
    title: text('title').notNull(),
    show: text('show'),
    season: integer('season'),
    episode: integer('episode'),
    year: integer('year'),
    /** The movie's or show's TMDB id, when the library sync knows the item. */
    tmdbId: integer('tmdb_id'),
    state: text('state').notNull(),
    positionMs: integer('position_ms').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    /** Time actually spent playing (not paused), added up between checks. */
    watchedMs: integer('watched_ms').notNull().default(0),
    player: text('player'),
    platform: text('platform'),
    decision: text('decision').notNull(),
    quality: text('quality'),
    bandwidthKbps: integer('bandwidth_kbps'),
    local: integer('local', { mode: 'boolean' }),
    controlId: text('control_id'),
    startedAt: integer('started_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    stoppedAt: integer('stopped_at'),
  },
  (t) => [uniqueIndex('plays_session_idx').on(t.server, t.sessionId), index('plays_started_idx').on(t.startedAt)],
);

/** Posters with badges (posters/overlays.ts): what was last put on each server item, so unchanged ones are skipped. */
export const posterOverlays = sqliteTable(
  'poster_overlays',
  {
    server: text('server', { enum: SERVERS }).notNull(),
    externalKey: text('external_key').notNull(),
    /** Hash of the badges and the clean poster they were drawn on. */
    hash: text('hash').notNull(),
    appliedAt: integer('applied_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.server, t.externalKey] })],
);

export const ALBUM_STATUSES = ['pending', 'approved', 'declined', 'downloading', 'available', 'failed'] as const;
export type AlbumStatus = (typeof ALBUM_STATUSES)[number];

/** Album requests (music/service.ts): a MusicBrainz release group, downloaded from the indexers into the music folder. */
export const albums = sqliteTable(
  'albums',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    mbid: text('mbid').notNull().unique(),
    title: text('title').notNull(),
    artist: text('artist').notNull(),
    artistMbid: text('artist_mbid'),
    year: integer('year'),
    type: text('type'),
    status: text('status', { enum: ALBUM_STATUSES }).notNull(),
    requestedBy: integer('requested_by').references(() => users.id, { onDelete: 'set null' }),
    requestedByName: text('requested_by_name'),
    decidedByName: text('decided_by_name'),
    decidedAt: integer('decided_at'),
    reason: text('reason'),
    path: text('path'),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('albums_status_idx').on(t.status)],
);

/** Artists whose new albums are requested by themselves, like Lidarr's monitored artists. */
export const musicArtists = sqliteTable('music_artists', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  mbid: text('mbid').notNull().unique(),
  name: text('name').notNull(),
  addedBy: integer('added_by').references(() => users.id, { onDelete: 'set null' }),
  addedAt: integer('added_at').notNull(),
  checkedAt: integer('checked_at'),
});

/** Conversations with Buster, the chat assistant. Each belongs to one person and only they can open it. */
export const assistantChats = sqliteTable(
  'assistant_chats',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** The provider the transcript was written for; a chat can't switch providers part way. */
    provider: text('provider').notNull(),
    /** The provider's own message list (JSON), replayed as-is on each turn. */
    transcript: text('transcript').notNull(),
    /** What the chat panel shows (JSON): messages, and actions with their outcome. */
    display: text('display').notNull(),
    /** Actions waiting for a Confirm or Cancel click (JSON), or null. */
    pending: text('pending'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('assistant_chats_user_idx').on(t.userId, t.updatedAt)],
);
