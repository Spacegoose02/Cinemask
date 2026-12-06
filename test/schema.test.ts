import Database from 'better-sqlite3';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/server/db/database.js';
import { MIGRATIONS } from '../src/server/db/migrations.js';
import * as schema from '../src/server/db/schema.js';
import { roleFromGroups } from '../src/server/auth/oidc.js';
import { SETTINGS } from '../src/server/settings/definitions.js';
import { makeApp } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => (t = await makeApp()));
afterAll(async () => t.close());

describe('schema', () => {
  it('drizzle table definitions match the migrated database', () => {
    const tables = Object.values(schema).filter((v): v is SQLiteTable => typeof v === 'object' && v !== null && 'getSQL' in v);
    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) {
      const cfg = getTableConfig(table);
      const cols = (t.app.ctx.dbHandle.sqlite.prepare(`PRAGMA table_info(${cfg.name})`).all() as { name: string }[]).map((c) => c.name);
      expect(cols.sort(), cfg.name).toEqual(cfg.columns.map((c) => c.name).sort());
    }
  });
});

describe('migration 18 (BingeBandit)', () => {
  it('keeps library items, their episodes and match fixes while allowing the new server', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.id < 18)) {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(m.id, m.name, 0);
    }
    db.exec("INSERT INTO library_items (id, server, external_key, kind, title, view_count, library) VALUES (7, 'plex', '20', 'show', 'Bluey', 2, 'TV')");
    db.exec("INSERT INTO library_episodes (library_item_id, season, episode, title) VALUES (7, 1, 1, 'Pilot')");
    db.exec("INSERT INTO match_overrides VALUES ('plex', '20', 82728, 1)");
    expect(migrate(db)).toBe(MIGRATIONS.length - 17);
    expect(db.prepare('SELECT id, title, view_count, library FROM library_items').all()).toEqual([{ id: 7, title: 'Bluey', view_count: 2, library: 'TV' }]);
    expect(db.prepare('SELECT library_item_id, title FROM library_episodes').all()).toEqual([{ library_item_id: 7, title: 'Pilot' }]);
    expect(db.prepare('SELECT tmdb_id FROM match_overrides').all()).toEqual([{ tmdb_id: 82728 }]);
    db.exec("INSERT INTO library_items (server, external_key, kind, title) VALUES ('bingebandit', '1', 'movie', 'Paddington')");
    db.exec("INSERT INTO match_overrides VALUES ('bingebandit', '1', 116149, 1)");
    // Episodes still follow their show when it goes.
    db.exec('DELETE FROM library_items WHERE id = 7');
    expect(db.prepare('SELECT count(*) AS n FROM library_episodes').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });
});

describe('migration 19 (BingeBandit collections)', () => {
  it('keeps collections and their items while allowing BingeBandit as a source', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.id < 19)) {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(m.id, m.name, 0);
    }
    db.exec("INSERT INTO collections (id, name, source, sync_plex, plex_key, library, created_at) VALUES (3, 'Bears', 'plex', 1, '77', 'Movies', 1)");
    db.exec("INSERT INTO collection_items VALUES (3, 'movie', 116149, 'Paddington', 2014, NULL, 0)");
    migrate(db);
    expect(db.prepare('SELECT id, name, sync_plex, plex_key, library, sync_bingebandit FROM collections').all()).toEqual([{ id: 3, name: 'Bears', sync_plex: 1, plex_key: '77', library: 'Movies', sync_bingebandit: 0 }]);
    expect(db.prepare('SELECT collection_id, tmdb_id FROM collection_items').all()).toEqual([{ collection_id: 3, tmdb_id: 116149 }]);
    db.exec("INSERT INTO collections (name, source, created_at) VALUES ('From BB', 'bingebandit', 1)");
    db.exec('DELETE FROM collections WHERE id = 3');
    expect(db.prepare('SELECT count(*) AS n FROM collection_items').get()).toEqual({ n: 0 });
    db.close();
  });
});

describe('migration 36 (Watchmask lists)', () => {
  it('keeps lists and their items while allowing Watchmask as a source', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.id < 36)) {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(m.id, m.name, 0);
    }
    db.exec("INSERT INTO lists (id, name, source, config, auto_add, sync_hours, item_count, created_at) VALUES (4, 'Trending', 'trakt', '{}', 1, 6, 1, 1)");
    db.exec("INSERT INTO list_items VALUES (4, 'movie', 116149, 'Paddington', 2014, NULL, 0)");
    migrate(db);
    expect(db.prepare('SELECT id, name, source, auto_add, sync_hours, item_count FROM lists').all()).toEqual([{ id: 4, name: 'Trending', source: 'trakt', auto_add: 1, sync_hours: 6, item_count: 1 }]);
    expect(db.prepare('SELECT list_id, tmdb_id FROM list_items').all()).toEqual([{ list_id: 4, tmdb_id: 116149 }]);
    db.prepare('INSERT INTO lists (name, source, config, created_at) VALUES (?, ?, ?, 1)').run('Lifetime', 'watchmask', '{"ref":"68"}');
    expect(() => db.exec("INSERT INTO lists (name, source, created_at) VALUES ('Bad', 'nope', 1)")).toThrow();
    db.exec('DELETE FROM lists WHERE id = 4');
    expect(db.prepare('SELECT count(*) AS n FROM list_items').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });
});

describe('OIDC group mapping', () => {
  const base = SETTINGS.auth.schema.parse({}).oidc;
  it('leaves roles alone when no groups are configured', () => {
    expect(roleFromGroups(base, ['anything'])).toBeNull();
  });
  it('maps admin and manager groups', () => {
    const s = { ...base, adminGroups: ['media-admins'], managerGroups: ['media-managers'] };
    expect(roleFromGroups(s, ['media-admins'])).toBe('admin');
    expect(roleFromGroups(s, ['media-managers'])).toBe('manager');
    expect(roleFromGroups(s, ['family'])).toBe('user');
  });
  it('denies users outside the allowed groups', () => {
    const s = { ...base, userGroups: ['family'] };
    expect(roleFromGroups(s, ['strangers'])).toBeUndefined();
    expect(roleFromGroups(s, ['family'])).toBeNull();
  });
});

describe('migration 42 (movie night shortlists)', () => {
  it('keeps movie nights and their RSVPs while letting the film wait', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
    for (const m of MIGRATIONS.filter((m) => m.id < 42)) {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(m.id, m.name, 0);
    }
    db.exec("INSERT INTO users (id, username, created_at) VALUES (1, 'mum', 0)");
    db.exec("INSERT INTO movie_nights (id, kind, tmdb_id, title, starts_at, host_id, created_at) VALUES (3, 'movie', 8871, 'The Grinch', 10, 1, 0)");
    db.exec("INSERT INTO movie_night_rsvps VALUES (3, 1, 'yes', 0)");
    expect(migrate(db)).toBe(MIGRATIONS.length - 41);
    expect(db.prepare('SELECT id, title, host_id FROM movie_nights').all()).toEqual([{ id: 3, title: 'The Grinch', host_id: 1 }]);
    expect(db.prepare('SELECT night_id, answer FROM movie_night_rsvps').all()).toEqual([{ night_id: 3, answer: 'yes' }]);
    db.exec('INSERT INTO movie_nights (starts_at, created_at) VALUES (20, 0)');
    db.exec("INSERT INTO movie_night_picks (night_id, kind, tmdb_id, title, created_at) VALUES (3, 'movie', 10719, 'Elf', 0)");
    db.exec("INSERT INTO movie_night_votes VALUES (3, 1, 'movie', 10719, 0)");
    db.exec("DELETE FROM movie_night_picks WHERE tmdb_id = 10719");
    expect(db.prepare('SELECT count(*) AS n FROM movie_night_votes').get()).toEqual({ n: 0 });
    db.exec('DELETE FROM movie_nights WHERE id = 3');
    expect(db.prepare('SELECT count(*) AS n FROM movie_night_rsvps').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });
});
