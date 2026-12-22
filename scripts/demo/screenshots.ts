/**
 * Takes the documentation screenshots (WebP) from a running demo server (scripts/demo/server.ts) into docs/screenshots/.
 *
 *   npx tsx scripts/demo/screenshots.ts            # every shot
 *   npx tsx scripts/demo/screenshots.ts home calendar   # only these
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { demoImage } from './catalog.js';

const BASE = process.env.DEMO_URL ?? 'http://localhost:7979';
const OUT = path.resolve('docs/screenshots');
const USERS: Record<string, string> = { alex: 'demo-password-123', maya: 'correct-horse-battery-user-1' };

interface Shot {
  name: string;
  url: string;
  as?: keyof typeof USERS;
  mobile?: boolean;
  /** Scroll the whole page instead of one screen. */
  full?: boolean;
  theme?: string;
  /** Runs after the page loads, before the shot. */
  prepare?: (page: Page) => Promise<void>;
}


const SHOTS: Shot[] = [
  { name: 'home', url: '/' },
  { name: 'discover', url: '/discover' },
  { name: 'for-you', url: '/for-you' },
  { name: 'movie', url: '/movie/9105' },
  { name: 'show', url: '/tv/9205' },
  { name: 'requests', url: '/requests' },
  { name: 'request-user', url: '/requests', as: 'maya' },
  { name: 'library', url: '/library' },
  { name: 'calendar', url: '/calendar' },
  { name: 'monitored', url: '/monitored' },
  { name: 'missing', url: '/missing' },
  { name: 'downloads', url: '/downloads' },
  { name: 'now-playing', url: '/now-playing' },
  { name: 'movie-nights', url: '/movie-nights' },
  { name: 'games', url: '/games' },
  { name: 'wrapped', url: '/wrapped' },
  { name: 'notifications', url: '/notifications' },
  { name: 'account', url: '/account' },
  { name: 'settings-media-servers', url: '/settings/media-servers' },
  { name: 'settings-health', url: '/settings/health' },
  { name: 'settings-profiles', url: '/settings/profiles' },
  { name: 'settings-users', url: '/settings/users' },
  { name: 'api-docs', url: '/developer' },
  { name: 'theme-retro', url: '/', theme: 'retro' },
  { name: 'theme-light', url: '/', theme: 'light' },
  { name: 'mobile-home', url: '/', mobile: true },
  { name: 'mobile-show', url: '/tv/9202', mobile: true },
];

async function main() {
  const only = process.argv.slice(2);
  fs.mkdirSync(OUT, { recursive: true });
  // CHROMIUM_PATH points at a browser other than the one this Playwright version downloads.
  // Sign in once per person: sign-in is rate limited.
  const sessions = new Map<string, Awaited<ReturnType<BrowserContext['storageState']>>>();
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  for (const shot of SHOTS.filter((s) => !only.length || only.includes(s.name))) {
    const context = await browser.newContext(
      shot.mobile
        ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
        : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
    );
    // TMDB images are drawn from the demo catalog, so no real artwork is fetched or shown.
    await context.route('https://image.tmdb.org/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: demoImage(new URL(route.request().url()).pathname) }));
    await context.route(/youtube|ytimg|googlevideo/, (route) => route.abort());
    const user = shot.as ?? 'alex';
    const saved = sessions.get(user);
    if (saved) await context.addCookies(saved.cookies);
    else {
      const login = await context.request.post(`${BASE}/api/auth/login`, { data: { username: user, password: USERS[user] }, headers: { 'x-requested-with': 'fetch' } });
      if (!login.ok()) throw new Error(`Sign-in as ${user} failed: ${await login.text()}`);
      sessions.set(user, await context.storageState());
    }
    const page = await context.newPage();
    await page.goto(`${BASE}${shot.url}`, { waitUntil: 'networkidle' });
    if (shot.theme) {
      // The theme is an account setting: set it the way the theme picker does.
      const csrf = await page.evaluate(async () => (await (await fetch('/api/auth/me')).json()).csrfToken as string);
      await page.evaluate(async ([t, token]) => {
        await fetch('/api/auth/theme', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', 'x-csrf-token': token! }, body: JSON.stringify({ theme: t }) });
      }, [shot.theme, csrf]);
      await page.reload({ waitUntil: 'networkidle' });
    }
    if (shot.prepare) await shot.prepare(page);
    await page.waitForTimeout(700);
    // Shot at 2x for sharp text, saved as WebP at 1.5x so the repository stays small.
    const png = await page.screenshot({ fullPage: shot.full ?? false });
    const width = Math.round((shot.mobile ? 390 : 1440) * 1.5);
    await sharp(png).resize({ width }).webp({ quality: 82 }).toFile(path.join(OUT, `${shot.name}.webp`));
    if (shot.theme) {
      await page.evaluate(async () => {
        const token = (await (await fetch('/api/auth/me')).json()).csrfToken as string;
        await fetch('/api/auth/theme', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', 'x-csrf-token': token }, body: JSON.stringify({ theme: 'dark' }) });
      });
    }
    console.log(`${shot.name}.webp`);
    await context.close();
  }
  await browser.close();
}

await main();
