/**
 * Schema migrations, applied in order at startup. Never edit a released migration;
 * add a new one. Keep src/server/db/schema.ts in step (test/schema.test.ts checks this).
 */
export const MIGRATIONS: { id: number; name: string; sql: string }[] = [
  {
    id: 1,
    name: 'init',
    sql: `
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT,
        email TEXT,
        password_hash TEXT,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','manager','admin')),
        is_owner INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0,
        oidc_subject TEXT UNIQUE,
        plex_id TEXT UNIQUE,
        failed_logins INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER,
        created_at INTEGER NOT NULL,
        last_login_at INTEGER
      );
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        csrf_token TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ip TEXT,
        user_agent TEXT
      );
      CREATE INDEX sessions_user_idx ON sessions(user_id);
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE auth_states (
        state TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        data TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        username TEXT,
        action TEXT NOT NULL,
        target TEXT,
        details TEXT,
        ip TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX audit_created_idx ON audit_log(created_at);
    `,
  },
  {
    id: 2,
    name: 'media_library',
    sql: `
      CREATE TABLE media (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        tvdb_id INTEGER,
        imdb_id TEXT,
        title TEXT NOT NULL,
        year INTEGER,
        overview TEXT,
        poster_path TEXT,
        backdrop_path TEXT,
        release_date TEXT,
        digital_release TEXT,
        physical_release TEXT,
        next_air_date TEXT,
        tmdb_status TEXT,
        runtime INTEGER,
        genres TEXT,
        network TEXT,
        rating REAL,
        trailer_key TEXT,
        metadata_updated_at INTEGER,
        UNIQUE (kind, tmdb_id)
      );
      CREATE TABLE library_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server TEXT NOT NULL CHECK (server IN ('plex','jellyfin')),
        external_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        title TEXT NOT NULL,
        year INTEGER,
        tmdb_id INTEGER,
        tvdb_id INTEGER,
        imdb_id TEXT,
        resolution TEXT,
        added_at INTEGER,
        media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
        UNIQUE (server, external_key)
      );
      CREATE INDEX library_items_media_idx ON library_items(media_id);
      CREATE INDEX library_items_tmdb_idx ON library_items(kind, tmdb_id);
      CREATE TABLE library_episodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        library_item_id INTEGER NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
        season INTEGER NOT NULL,
        episode INTEGER NOT NULL,
        title TEXT,
        resolution TEXT
      );
      CREATE INDEX library_episodes_item_idx ON library_episodes(library_item_id);
      CREATE TABLE http_cache (
        key TEXT PRIMARY KEY,
        body TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `,
  },
  {
    id: 3,
    name: 'requests_and_downloads',
    sql: `
      CREATE TABLE quality_profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        qualities TEXT NOT NULL,
        cutoff TEXT NOT NULL,
        upgrades_allowed INTEGER NOT NULL DEFAULT 1,
        language TEXT NOT NULL DEFAULT 'any',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE monitored (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        year INTEGER,
        profile_id INTEGER NOT NULL REFERENCES quality_profiles(id),
        monitored INTEGER NOT NULL DEFAULT 1,
        seasons TEXT,
        path TEXT,
        file_path TEXT,
        file_quality TEXT,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        added_at INTEGER NOT NULL,
        last_search_at INTEGER,
        UNIQUE (kind, tmdb_id)
      );
      CREATE TABLE monitored_episodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        monitored_id INTEGER NOT NULL REFERENCES monitored(id) ON DELETE CASCADE,
        season INTEGER NOT NULL,
        episode INTEGER NOT NULL,
        title TEXT,
        air_date TEXT,
        monitored INTEGER NOT NULL DEFAULT 1,
        file_path TEXT,
        file_quality TEXT,
        UNIQUE (monitored_id, season, episode)
      );
      CREATE TABLE requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        year INTEGER,
        poster_path TEXT,
        seasons TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','declined','available')),
        requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        requested_by_name TEXT,
        decided_by_name TEXT,
        decided_at INTEGER,
        reason TEXT,
        monitored_id INTEGER REFERENCES monitored(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX requests_status_idx ON requests(status);
      CREATE TABLE indexers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('newznab','torznab')),
        url TEXT NOT NULL,
        api_key TEXT,
        categories TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        priority INTEGER NOT NULL DEFAULT 25,
        source TEXT NOT NULL DEFAULT 'manual',
        prowlarr_id INTEGER UNIQUE
      );
      CREATE TABLE download_clients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        protocol TEXT NOT NULL CHECK (protocol IN ('torrent','usenet')),
        url TEXT NOT NULL,
        username TEXT,
        password TEXT,
        category TEXT NOT NULL DEFAULT 'media-manager',
        enabled INTEGER NOT NULL DEFAULT 1,
        priority INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE downloads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id INTEGER REFERENCES download_clients(id) ON DELETE SET NULL,
        download_id TEXT,
        monitored_id INTEGER REFERENCES monitored(id) ON DELETE SET NULL,
        episodes TEXT,
        title TEXT NOT NULL,
        quality TEXT,
        size INTEGER,
        protocol TEXT NOT NULL,
        indexer TEXT,
        status TEXT NOT NULL,
        progress REAL NOT NULL DEFAULT 0,
        error TEXT,
        output_path TEXT,
        source_url TEXT,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        added_at INTEGER NOT NULL,
        completed_at INTEGER,
        imported_at INTEGER
      );
      CREATE INDEX downloads_status_idx ON downloads(status);
      CREATE TABLE blocklist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        monitored_id INTEGER REFERENCES monitored(id) ON DELETE CASCADE,
        release_title TEXT NOT NULL,
        indexer TEXT,
        reason TEXT,
        created_at INTEGER NOT NULL
      );
    `,
  },
  {
    id: 4,
    name: 'lists, collections, home layout and posters',
    sql: `
      CREATE TABLE lists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('mdblist','tmdb_list','tmdb_discover','csv')),
        config TEXT NOT NULL DEFAULT '{}',
        kind TEXT CHECK (kind IN ('movie','show')),
        auto_add INTEGER NOT NULL DEFAULT 0,
        profile_id INTEGER REFERENCES quality_profiles(id) ON DELETE SET NULL,
        search_on_add INTEGER NOT NULL DEFAULT 1,
        sync_hours INTEGER NOT NULL DEFAULT 12,
        last_sync_at INTEGER,
        last_error TEXT,
        item_count INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE list_items (
        list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        year INTEGER,
        poster_path TEXT,
        position INTEGER NOT NULL,
        PRIMARY KEY (list_id, kind, tmdb_id)
      );
      CREATE TABLE collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        poster TEXT,
        source TEXT NOT NULL CHECK (source IN ('manual','tmdb','list','plex','jellyfin')),
        source_id TEXT,
        sync_plex INTEGER NOT NULL DEFAULT 0,
        sync_jellyfin INTEGER NOT NULL DEFAULT 0,
        plex_key TEXT,
        jellyfin_id TEXT,
        last_push_at INTEGER,
        last_error TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE collection_items (
        collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        year INTEGER,
        poster_path TEXT,
        position INTEGER NOT NULL,
        PRIMARY KEY (collection_id, kind, tmdb_id)
      );
      ALTER TABLE users ADD COLUMN home_layout TEXT;
      ALTER TABLE media ADD COLUMN poster_override TEXT;
    `,
  },
  {
    id: 5,
    name: 'books, audiobooks and Audiobookshelf',
    sql: `
      CREATE TABLE books (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        work_key TEXT NOT NULL,
        format TEXT NOT NULL CHECK (format IN ('audiobook','ebook')),
        title TEXT NOT NULL,
        author TEXT,
        year INTEGER,
        cover_id INTEGER,
        isbn TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','declined','downloading','available','failed')),
        requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        requested_by_name TEXT,
        decided_by_name TEXT,
        decided_at INTEGER,
        reason TEXT,
        external_id TEXT,
        path TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE (work_key, format)
      );
      CREATE INDEX books_status_idx ON books(status);
      CREATE TABLE abs_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        abs_id TEXT NOT NULL UNIQUE,
        library_id TEXT NOT NULL,
        media_type TEXT NOT NULL CHECK (media_type IN ('book','podcast')),
        title TEXT NOT NULL,
        author TEXT,
        asin TEXT,
        isbn TEXT,
        added_at INTEGER
      );
      ALTER TABLE downloads ADD COLUMN book_id INTEGER REFERENCES books(id) ON DELETE SET NULL;
    `,
  },
  {
    id: 6,
    name: 'api keys and per-user theme',
    sql: `
      CREATE TABLE api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        access TEXT NOT NULL CHECK (access IN ('read','full')),
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        expires_at INTEGER
      );
      CREATE INDEX api_keys_user_idx ON api_keys(user_id);
      ALTER TABLE users ADD COLUMN theme TEXT;
    `,
  },
  {
    id: 7,
    name: 'root folders, size limits and link destinations',
    sql: `
      ALTER TABLE monitored ADD COLUMN root_id TEXT;
      ALTER TABLE monitored ADD COLUMN max_size_mb INTEGER;
      ALTER TABLE downloads ADD COLUMN category TEXT;
      ALTER TABLE downloads ADD COLUMN warning TEXT;
      ALTER TABLE downloads ADD COLUMN destination TEXT;
      CREATE TABLE monitor_exclusions (
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (kind, tmdb_id)
      );
    `,
  },
  {
    id: 8,
    name: 'watch history, labels and manual matches',
    sql: `
      ALTER TABLE library_items ADD COLUMN view_count INTEGER;
      ALTER TABLE library_items ADD COLUMN last_viewed_at INTEGER;
      ALTER TABLE library_items ADD COLUMN labels TEXT;
      ALTER TABLE library_episodes ADD COLUMN view_count INTEGER;
      ALTER TABLE library_episodes ADD COLUMN last_viewed_at INTEGER;
      CREATE TABLE match_overrides (
        server TEXT NOT NULL CHECK (server IN ('plex','jellyfin')),
        external_key TEXT NOT NULL,
        tmdb_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (server, external_key)
      );
      ALTER TABLE collections ADD COLUMN plex_label TEXT;
      ALTER TABLE collections ADD COLUMN from_label TEXT;
    `,
  },
  {
    id: 9,
    name: 'youtube channels',
    sql: `
      CREATE TABLE youtube_channels (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        channel_id TEXT,
        name TEXT NOT NULL,
        description TEXT,
        mode TEXT NOT NULL CHECK (mode IN ('new','all','playlists')),
        playlists TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_checked_at INTEGER,
        last_error TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE youtube_videos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id INTEGER NOT NULL REFERENCES youtube_channels(id) ON DELETE CASCADE,
        video_id TEXT NOT NULL,
        title TEXT NOT NULL,
        playlist_id TEXT,
        published_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('wanted','skipped','downloading','done','failed')),
        path TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE (channel_id, video_id)
      );
      CREATE INDEX youtube_videos_status_idx ON youtube_videos(status);
    `,
  },
  {
    id: 10,
    name: 'youtube pick videos',
    sql: `
      ALTER TABLE youtube_channels ADD COLUMN pick INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 11,
    name: 'collection library',
    sql: `
      ALTER TABLE collections ADD COLUMN library TEXT;
    `,
  },
  {
    id: 12,
    name: 'held downloads',
    sql: `
      ALTER TABLE downloads ADD COLUMN held_release TEXT;
    `,
  },
  {
    id: 13,
    name: 'user auto approve',
    sql: `
      ALTER TABLE users ADD COLUMN auto_approve_movies INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN auto_approve_shows INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 14,
    name: 'episode type',
    sql: `
      ALTER TABLE monitored_episodes ADD COLUMN episode_type TEXT;
    `,
  },
  {
    id: 15,
    name: 'library item section',
    sql: `
      ALTER TABLE library_items ADD COLUMN library TEXT;
    `,
  },
  {
    id: 16,
    name: 'larger files per title',
    sql: `
      ALTER TABLE monitored ADD COLUMN larger_files INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 17,
    name: 'english profiles',
    // Profiles were "any language", which grabbed dubbed releases; English is what was meant. Settings → Profiles changes it back.
    sql: `
      UPDATE quality_profiles SET language = 'en' WHERE language = 'any';
    `,
  },
  {
    id: 18,
    name: 'bingebandit server',
    // SQLite can't change a CHECK, so both tables are rebuilt. Dropping library_items cascades to its
    // episodes (foreign keys stay on inside a migration), so those are set aside and put back.
    sql: `
      CREATE TABLE library_episodes_keep AS SELECT * FROM library_episodes;
      CREATE TABLE library_items_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server TEXT NOT NULL CHECK (server IN ('plex','jellyfin','bingebandit')),
        external_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        title TEXT NOT NULL,
        year INTEGER,
        tmdb_id INTEGER,
        tvdb_id INTEGER,
        imdb_id TEXT,
        resolution TEXT,
        added_at INTEGER,
        media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
        view_count INTEGER,
        last_viewed_at INTEGER,
        labels TEXT,
        library TEXT,
        UNIQUE (server, external_key)
      );
      INSERT INTO library_items_new (id, server, external_key, kind, title, year, tmdb_id, tvdb_id, imdb_id, resolution, added_at, media_id, view_count, last_viewed_at, labels, library)
        SELECT id, server, external_key, kind, title, year, tmdb_id, tvdb_id, imdb_id, resolution, added_at, media_id, view_count, last_viewed_at, labels, library FROM library_items;
      DROP TABLE library_items;
      ALTER TABLE library_items_new RENAME TO library_items;
      CREATE INDEX library_items_media_idx ON library_items(media_id);
      CREATE INDEX library_items_tmdb_idx ON library_items(kind, tmdb_id);
      INSERT INTO library_episodes (id, library_item_id, season, episode, title, resolution, view_count, last_viewed_at)
        SELECT id, library_item_id, season, episode, title, resolution, view_count, last_viewed_at FROM library_episodes_keep;
      DROP TABLE library_episodes_keep;
      CREATE TABLE match_overrides_new (
        server TEXT NOT NULL CHECK (server IN ('plex','jellyfin','bingebandit')),
        external_key TEXT NOT NULL,
        tmdb_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (server, external_key)
      );
      INSERT INTO match_overrides_new SELECT server, external_key, tmdb_id, created_at FROM match_overrides;
      DROP TABLE match_overrides;
      ALTER TABLE match_overrides_new RENAME TO match_overrides;
    `,
  },
  {
    id: 19,
    name: 'bingebandit collections',
    // Rebuilt for the source CHECK, like migration 18; collection_items would cascade away, so they're set aside.
    sql: `
      CREATE TABLE collection_items_keep AS SELECT * FROM collection_items;
      CREATE TABLE collections_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT,
        poster TEXT,
        source TEXT NOT NULL CHECK (source IN ('manual','tmdb','list','plex','jellyfin','bingebandit')),
        source_id TEXT,
        sync_plex INTEGER NOT NULL DEFAULT 0,
        sync_jellyfin INTEGER NOT NULL DEFAULT 0,
        plex_key TEXT,
        jellyfin_id TEXT,
        last_push_at INTEGER,
        last_error TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL,
        plex_label TEXT,
        from_label TEXT,
        library TEXT,
        sync_bingebandit INTEGER NOT NULL DEFAULT 0,
        bingebandit_ids TEXT
      );
      INSERT INTO collections_new (id, name, description, poster, source, source_id, sync_plex, sync_jellyfin, plex_key, jellyfin_id, last_push_at, last_error, created_by, created_at, plex_label, from_label, library)
        SELECT id, name, description, poster, source, source_id, sync_plex, sync_jellyfin, plex_key, jellyfin_id, last_push_at, last_error, created_by, created_at, plex_label, from_label, library FROM collections;
      DROP TABLE collections;
      ALTER TABLE collections_new RENAME TO collections;
      INSERT INTO collection_items (collection_id, kind, tmdb_id, title, year, poster_path, position)
        SELECT collection_id, kind, tmdb_id, title, year, poster_path, position FROM collection_items_keep;
      DROP TABLE collection_items_keep;
    `,
  },
  {
    id: 20,
    name: 'ratings, movie nights and games',
    sql: `
      CREATE TABLE ratings (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
        review TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, kind, tmdb_id)
      );
      CREATE INDEX ratings_title_idx ON ratings(kind, tmdb_id);
      CREATE TABLE movie_nights (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        year INTEGER,
        poster_path TEXT,
        starts_at INTEGER NOT NULL,
        note TEXT,
        host_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        host_name TEXT,
        reminded_at INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX movie_nights_starts_idx ON movie_nights(starts_at);
      CREATE TABLE movie_night_rsvps (
        night_id INTEGER NOT NULL REFERENCES movie_nights(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        answer TEXT NOT NULL CHECK (answer IN ('yes','maybe','no')),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (night_id, user_id)
      );
      CREATE TABLE game_rounds (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        game TEXT NOT NULL CHECK (game IN ('trivia','scene')),
        questions TEXT NOT NULL,
        total INTEGER NOT NULL,
        score INTEGER,
        created_at INTEGER NOT NULL,
        finished_at INTEGER
      );
      CREATE INDEX game_rounds_user_idx ON game_rounds(user_id, finished_at);
    `,
  },
  {
    id: 21,
    name: 'request limits, 4K requests, notes and followers',
    sql: `
      ALTER TABLE users ADD COLUMN movie_request_limit INTEGER;
      ALTER TABLE users ADD COLUMN season_request_limit INTEGER;
      ALTER TABLE users ADD COLUMN can_request_4k INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE requests ADD COLUMN four_k INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE requests ADD COLUMN note TEXT;
      CREATE TABLE request_followers (
        request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (request_id, user_id)
      );
      CREATE INDEX request_followers_user_idx ON request_followers(user_id);
      CREATE INDEX requests_user_idx ON requests(requested_by, created_at);
    `,
  },
  {
    id: 22,
    name: 'push subscriptions and notification choices',
    sql: `
      ALTER TABLE users ADD COLUMN notify_prefs TEXT;
      CREATE TABLE push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        device TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
      CREATE INDEX push_subscriptions_user_idx ON push_subscriptions(user_id);
    `,
  },
  {
    id: 23,
    name: 'custom formats',
    sql: `
      CREATE TABLE custom_formats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        rules TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      ALTER TABLE quality_profiles ADD COLUMN format_scores TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE quality_profiles ADD COLUMN min_format_score INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE quality_profiles ADD COLUMN upgrade_until_format_score INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE monitored ADD COLUMN file_release TEXT;
      ALTER TABLE monitored ADD COLUMN file_format_score INTEGER;
      ALTER TABLE monitored_episodes ADD COLUMN file_release TEXT;
      ALTER TABLE monitored_episodes ADD COLUMN file_format_score INTEGER;
    `,
  },
  {
    id: 24,
    name: 'upgrades and upgrade requests',
    sql: `
      ALTER TABLE requests ADD COLUMN upgrade INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE requests ADD COLUMN profile_id INTEGER;
      ALTER TABLE downloads ADD COLUMN replace_file INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    id: 25,
    name: 'file details, problem reports and replacement downloads',
    sql: `
      ALTER TABLE monitored ADD COLUMN file_info TEXT;
      ALTER TABLE monitored_episodes ADD COLUMN file_info TEXT;
      ALTER TABLE downloads ADD COLUMN issue_id INTEGER;
      CREATE TABLE issues (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        year INTEGER,
        poster_path TEXT,
        season INTEGER,
        episode INTEGER,
        type TEXT NOT NULL CHECK (type IN ('audio','subtitles','video','playback','wrong','other')),
        message TEXT,
        status TEXT NOT NULL CHECK (status IN ('open','fixing','resolved')),
        reported_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reported_by_name TEXT,
        resolved_by_name TEXT,
        resolution TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX issues_status_idx ON issues(status);
      CREATE INDEX issues_title_idx ON issues(kind, tmdb_id);
    `,
  },
  {
    id: 26,
    name: 'watchlists, kids profiles, series types, seeding and the storage manager',
    sql: `
      ALTER TABLE users ADD COLUMN plex_token TEXT;
      ALTER TABLE users ADD COLUMN jellyfin_user_id TEXT;
      ALTER TABLE users ADD COLUMN watchlist_sync INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN watchlist_synced_at INTEGER;
      ALTER TABLE users ADD COLUMN watchlist_error TEXT;
      ALTER TABLE users ADD COLUMN max_age INTEGER;
      ALTER TABLE media ADD COLUMN certification TEXT;
      ALTER TABLE media ADD COLUMN min_age INTEGER;
      ALTER TABLE monitored ADD COLUMN series_type TEXT NOT NULL DEFAULT 'standard' CHECK (series_type IN ('standard','daily','anime'));
      ALTER TABLE monitored ADD COLUMN keep INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE monitored_episodes ADD COLUMN absolute_number INTEGER;
      ALTER TABLE downloads ADD COLUMN seeding INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE downloads ADD COLUMN progress_at INTEGER;
      CREATE TABLE watchlist_items (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('plex','jellyfin')),
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        result TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, source, kind, tmdb_id)
      );
      CREATE TABLE recycle_bin (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER,
        title TEXT NOT NULL,
        original_path TEXT NOT NULL,
        bin_path TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        deleted_by_name TEXT,
        deleted_at INTEGER NOT NULL
      );
    `,
  },
  {
    id: 27,
    name: 'interface language',
    sql: `
      ALTER TABLE users ADD COLUMN language TEXT;
    `,
  },
  {
    id: 28,
    name: 'trash guides',
    sql: `
      ALTER TABLE custom_formats ADD COLUMN trash_id TEXT;
      ALTER TABLE quality_profiles ADD COLUMN trash_app TEXT CHECK (trash_app IN ('radarr','sonarr'));
      ALTER TABLE quality_profiles ADD COLUMN trash_id TEXT;
      ALTER TABLE quality_profiles ADD COLUMN trash_synced_at INTEGER;
    `,
  },
  {
    id: 29,
    name: 'two-factor sign-in',
    sql: `
      ALTER TABLE users ADD COLUMN totp_secret TEXT;
      ALTER TABLE users ADD COLUMN totp_last_step INTEGER;
      ALTER TABLE users ADD COLUMN recovery_codes TEXT;
      CREATE TABLE passkeys (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        public_key TEXT NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
      CREATE INDEX passkeys_user_idx ON passkeys(user_id);
    `,
  },
  {
    id: 30,
    name: 'trakt',
    // lists and watchlist_items are rebuilt for their source CHECKs; list_items would cascade away, so they're set aside.
    sql: `
      ALTER TABLE users ADD COLUMN trakt_token TEXT;
      ALTER TABLE users ADD COLUMN trakt_user TEXT;
      CREATE TABLE list_items_keep AS SELECT * FROM list_items;
      CREATE TABLE lists_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('mdblist','tmdb_list','tmdb_discover','csv','trakt')),
        config TEXT NOT NULL DEFAULT '{}',
        kind TEXT CHECK (kind IN ('movie','show')),
        auto_add INTEGER NOT NULL DEFAULT 0,
        profile_id INTEGER REFERENCES quality_profiles(id) ON DELETE SET NULL,
        search_on_add INTEGER NOT NULL DEFAULT 1,
        sync_hours INTEGER NOT NULL DEFAULT 12,
        last_sync_at INTEGER,
        last_error TEXT,
        item_count INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO lists_new SELECT * FROM lists;
      DROP TABLE lists;
      ALTER TABLE lists_new RENAME TO lists;
      INSERT INTO list_items SELECT * FROM list_items_keep;
      DROP TABLE list_items_keep;
      CREATE TABLE watchlist_items_new (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('plex','jellyfin','trakt')),
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        result TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, source, kind, tmdb_id)
      );
      INSERT INTO watchlist_items_new SELECT * FROM watchlist_items;
      DROP TABLE watchlist_items;
      ALTER TABLE watchlist_items_new RENAME TO watchlist_items;
    `,
  },
  {
    id: 31,
    name: 'invites',
    sql: `
      CREATE TABLE invites (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code_hash TEXT NOT NULL UNIQUE,
        code TEXT NOT NULL,
        label TEXT,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','manager','admin')),
        max_age INTEGER,
        can_request_4k INTEGER NOT NULL DEFAULT 0,
        uses_left INTEGER,
        used INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER,
        plex_share INTEGER NOT NULL DEFAULT 0,
        plex_sections TEXT,
        jellyfin_account INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE invite_uses (
        invite_id INTEGER NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        used_at INTEGER NOT NULL,
        note TEXT,
        PRIMARY KEY (invite_id, user_id)
      );
    `,
  },
  {
    id: 32,
    name: 'now playing',
    sql: `
      CREATE TABLE plays (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server TEXT NOT NULL CHECK (server IN ('plex','jellyfin','bingebandit','emby')),
        session_id TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        user TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('movie','episode','other')),
        title TEXT NOT NULL,
        show TEXT,
        season INTEGER,
        episode INTEGER,
        year INTEGER,
        tmdb_id INTEGER,
        state TEXT NOT NULL,
        position_ms INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        watched_ms INTEGER NOT NULL DEFAULT 0,
        player TEXT,
        platform TEXT,
        decision TEXT NOT NULL,
        quality TEXT,
        bandwidth_kbps INTEGER,
        local INTEGER,
        control_id TEXT,
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        stopped_at INTEGER
      );
      CREATE UNIQUE INDEX plays_session_idx ON plays(server, session_id);
      CREATE INDEX plays_started_idx ON plays(started_at);
    `,
  },
  {
    id: 33,
    name: 'emby server',
    // Rebuilt for the server CHECK, as in migration 18.
    sql: `
      CREATE TABLE library_episodes_keep AS SELECT * FROM library_episodes;
      CREATE TABLE library_items_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server TEXT NOT NULL CHECK (server IN ('plex','jellyfin','bingebandit','emby')),
        external_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        title TEXT NOT NULL,
        year INTEGER,
        tmdb_id INTEGER,
        tvdb_id INTEGER,
        imdb_id TEXT,
        resolution TEXT,
        added_at INTEGER,
        media_id INTEGER REFERENCES media(id) ON DELETE SET NULL,
        view_count INTEGER,
        last_viewed_at INTEGER,
        labels TEXT,
        library TEXT,
        UNIQUE (server, external_key)
      );
      INSERT INTO library_items_new (id, server, external_key, kind, title, year, tmdb_id, tvdb_id, imdb_id, resolution, added_at, media_id, view_count, last_viewed_at, labels, library)
        SELECT id, server, external_key, kind, title, year, tmdb_id, tvdb_id, imdb_id, resolution, added_at, media_id, view_count, last_viewed_at, labels, library FROM library_items;
      DROP TABLE library_items;
      ALTER TABLE library_items_new RENAME TO library_items;
      CREATE INDEX library_items_media_idx ON library_items(media_id);
      CREATE INDEX library_items_tmdb_idx ON library_items(kind, tmdb_id);
      INSERT INTO library_episodes (id, library_item_id, season, episode, title, resolution, view_count, last_viewed_at)
        SELECT id, library_item_id, season, episode, title, resolution, view_count, last_viewed_at FROM library_episodes_keep;
      DROP TABLE library_episodes_keep;
      CREATE TABLE match_overrides_new (
        server TEXT NOT NULL CHECK (server IN ('plex','jellyfin','bingebandit','emby')),
        external_key TEXT NOT NULL,
        tmdb_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (server, external_key)
      );
      INSERT INTO match_overrides_new SELECT server, external_key, tmdb_id, created_at FROM match_overrides;
      DROP TABLE match_overrides;
      ALTER TABLE match_overrides_new RENAME TO match_overrides;
    `,
  },
  {
    id: 34,
    name: 'poster overlays',
    sql: `
      CREATE TABLE poster_overlays (
        server TEXT NOT NULL CHECK (server IN ('plex','jellyfin','bingebandit','emby')),
        external_key TEXT NOT NULL,
        hash TEXT NOT NULL,
        applied_at INTEGER NOT NULL,
        PRIMARY KEY (server, external_key)
      );
    `,
  },
  {
    id: 35,
    name: 'music',
    sql: `
      CREATE TABLE albums (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mbid TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        artist TEXT NOT NULL,
        artist_mbid TEXT,
        year INTEGER,
        type TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','declined','downloading','available','failed')),
        requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        requested_by_name TEXT,
        decided_by_name TEXT,
        decided_at INTEGER,
        reason TEXT,
        path TEXT,
        error TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX albums_status_idx ON albums(status);
      CREATE TABLE music_artists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mbid TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        added_at INTEGER NOT NULL,
        checked_at INTEGER
      );
      ALTER TABLE downloads ADD COLUMN album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL;
    `,
  },
  {
    id: 36,
    name: 'watchmask lists',
    // lists is rebuilt for its source CHECK; list_items would cascade away, so they're set aside.
    sql: `
      CREATE TABLE list_items_keep AS SELECT * FROM list_items;
      CREATE TABLE lists_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('mdblist','tmdb_list','tmdb_discover','csv','trakt','watchmask')),
        config TEXT NOT NULL DEFAULT '{}',
        kind TEXT CHECK (kind IN ('movie','show')),
        auto_add INTEGER NOT NULL DEFAULT 0,
        profile_id INTEGER REFERENCES quality_profiles(id) ON DELETE SET NULL,
        search_on_add INTEGER NOT NULL DEFAULT 1,
        sync_hours INTEGER NOT NULL DEFAULT 12,
        last_sync_at INTEGER,
        last_error TEXT,
        item_count INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO lists_new SELECT * FROM lists;
      DROP TABLE lists;
      ALTER TABLE lists_new RENAME TO lists;
      INSERT INTO list_items SELECT * FROM list_items_keep;
      DROP TABLE list_items_keep;
    `,
  },
  {
    id: 37,
    name: 'performance indexes',
    // Episode lookups by season and number (Monitored, Calendar), the calendar's date range, and a title's downloads.
    sql: `
      DROP INDEX IF EXISTS library_episodes_item_idx;
      CREATE INDEX library_episodes_item_idx ON library_episodes(library_item_id, season, episode);
      CREATE INDEX monitored_episodes_air_idx ON monitored_episodes(air_date);
      CREATE INDEX downloads_monitored_idx ON downloads(monitored_id);
    `,
  },
  {
    id: 38,
    name: 'bookbandit items',
    sql: `
      CREATE TABLE bookbandit_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bb_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        author TEXT,
        year INTEGER,
        has_cover INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    id: 39,
    name: 'invite bingebandit accounts',
    sql: `ALTER TABLE invites ADD COLUMN bingebandit_account INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    id: 40,
    name: 'notification center',
    sql: `
      CREATE TABLE search_outcomes (
        monitored_id INTEGER NOT NULL REFERENCES monitored(id) ON DELETE CASCADE,
        season INTEGER NOT NULL,
        episode INTEGER NOT NULL,
        reason TEXT NOT NULL,
        detail TEXT,
        found INTEGER NOT NULL DEFAULT 0,
        smallest INTEGER,
        size_limit INTEGER,
        searched_at INTEGER NOT NULL,
        PRIMARY KEY (monitored_id, season, episode)
      );
      CREATE TABLE notice_dismissals (
        key TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        dismissed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        dismissed_at INTEGER NOT NULL
      );
      ALTER TABLE monitored ADD COLUMN oversize_strikes INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE monitored ADD COLUMN size_raised_at INTEGER;
      ALTER TABLE monitored ADD COLUMN size_raised_from INTEGER;
      ALTER TABLE monitored ADD COLUMN auto_size INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    id: 41,
    name: 'assistant chats',
    sql: `
      CREATE TABLE assistant_chats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        provider TEXT NOT NULL,
        transcript TEXT NOT NULL,
        display TEXT NOT NULL,
        pending TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX assistant_chats_user_idx ON assistant_chats (user_id, updated_at);
    `,
  },
  {
    id: 42,
    name: 'movie night shortlists',
    // A night can be planned before the film is picked, so kind, tmdb_id and title become optional.
    // SQLite can't drop NOT NULL, so the table is rebuilt; RSVPs would cascade away, so they're set aside.
    sql: `
      CREATE TABLE movie_night_rsvps_keep AS SELECT * FROM movie_night_rsvps;
      CREATE TABLE movie_nights_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER,
        title TEXT,
        year INTEGER,
        poster_path TEXT,
        starts_at INTEGER NOT NULL,
        note TEXT,
        host_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        host_name TEXT,
        reminded_at INTEGER,
        created_at INTEGER NOT NULL
      );
      INSERT INTO movie_nights_new (id, kind, tmdb_id, title, year, poster_path, starts_at, note, host_id, host_name, reminded_at, created_at)
        SELECT id, kind, tmdb_id, title, year, poster_path, starts_at, note, host_id, host_name, reminded_at, created_at FROM movie_nights;
      DROP TABLE movie_nights;
      ALTER TABLE movie_nights_new RENAME TO movie_nights;
      CREATE INDEX movie_nights_starts_idx ON movie_nights(starts_at);
      INSERT INTO movie_night_rsvps (night_id, user_id, answer, updated_at) SELECT night_id, user_id, answer, updated_at FROM movie_night_rsvps_keep;
      DROP TABLE movie_night_rsvps_keep;
      CREATE TABLE movie_night_picks (
        night_id INTEGER NOT NULL REFERENCES movie_nights(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('movie','show')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        year INTEGER,
        poster_path TEXT,
        added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        added_by_name TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (night_id, kind, tmdb_id)
      );
      CREATE TABLE movie_night_votes (
        night_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        tmdb_id INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (night_id, user_id),
        FOREIGN KEY (night_id, kind, tmdb_id) REFERENCES movie_night_picks(night_id, kind, tmdb_id) ON DELETE CASCADE
      );
    `,
  },
  {
    id: 43,
    name: 'library sizes on disk',
    // Filled by the next library sync from what the media server reports, so nothing walks the disk.
    sql: `
      ALTER TABLE library_items ADD COLUMN size_bytes INTEGER;
      ALTER TABLE library_episodes ADD COLUMN size_bytes INTEGER;
    `,
  },
  {
    id: 44,
    name: 'custom summaries and artwork',
    // For titles TMDB knows nothing useful about (YouTube shows, home videos). Library sync and
    // metadata refreshes never write these.
    sql: `
      ALTER TABLE media ADD COLUMN overview_override TEXT;
      ALTER TABLE media ADD COLUMN backdrop_override TEXT;
      CREATE TABLE item_metadata (
        server TEXT NOT NULL,
        external_key TEXT NOT NULL,
        overview TEXT,
        poster TEXT,
        backdrop TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (server, external_key)
      );
    `,
  },
  {
    id: 45,
    name: 'title language preference',
    sql: `ALTER TABLE users ADD COLUMN title_language TEXT;`,
  },
  {
    id: 46,
    name: 'accept lower quality when nothing better exists',
    sql: `
      ALTER TABLE monitored ADD COLUMN low_quality_strikes INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE monitored ADD COLUMN low_quality_since INTEGER;
      ALTER TABLE monitored ADD COLUMN lower_quality_at INTEGER;
      ALTER TABLE monitored ADD COLUMN auto_quality INTEGER NOT NULL DEFAULT 1;
    `,
  },
  {
    id: 47,
    name: 'api keys limited to parts of the app or a lower role',
    sql: `
      ALTER TABLE api_keys ADD COLUMN scopes TEXT;
      ALTER TABLE api_keys ADD COLUMN role TEXT;
    `,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.id;
