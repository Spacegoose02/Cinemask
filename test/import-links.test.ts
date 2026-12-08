import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { importOverseerrUsers } from '../src/server/imports/plan.js';
import { Client, createUser, makeApp, setupOwner } from './helpers.js';
import { fakeFetch } from './fakes.js';

const OVERSEERR = 'http://overseerr.local:5055';
let t: Awaited<ReturnType<typeof makeApp>>;
let owner: Client;

beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t.app);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

// Overseerr users choose their own username and email, so a match by either must not hand them an account.
it('never links an Overseerr Plex account onto an account someone can already sign in to', async () => {
  const kid = await createUser(owner, 'kid', 'user');
  const db = t.app.ctx.dbHandle.sqlite;
  db.prepare("INSERT INTO users (username, role, is_owner, created_at) VALUES ('nan', 'user', 0, 0)").run();
  fakeFetch({
    [`${OVERSEERR}/api/v1/user`]: () => ({
      results: [
        { id: 1, plexUsername: 'owner', plexId: 111 },
        { id: 2, plexUsername: 'mallory', plexId: 222, email: 'KID@example.com' },
        { id: 3, plexUsername: 'nan', plexId: 333 },
      ],
    }),
  });
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run('kid@example.com', kid.id);
  await owner.req('PUT', '/api/settings/overseerr', { url: OVERSEERR, apiKey: 'o' });
  await importOverseerrUsers(t.app.ctx);
  const plexIdOf = (name: string) => (db.prepare('SELECT plex_id AS p FROM users WHERE username = ?').get(name) as { p: string | null }).p;
  expect(plexIdOf('owner')).toBeNull();
  expect(plexIdOf('kid')).toBeNull();
  // An account with no way in yet (made by an earlier import) still gets its Plex sign-in.
  expect(plexIdOf('nan')).toBe('333');
});
