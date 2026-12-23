import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import { seedProfiles } from './arr/profiles.js';
import { bookRoutes } from './books/routes.js';
import { musicRoutes } from './music/routes.js';
import { calendarRoutes } from './calendar/routes.js';
import { collectionRoutes } from './collections/routes.js';
import { discoverRoutes } from './discover/routes.js';
import { recommendRoutes } from './recommend/routes.js';
import { gameRoutes } from './fun/games.js';
import { movieNightRoutes } from './fun/nights.js';
import { ratingRoutes } from './fun/ratings.js';
import { wrappedRoutes } from './fun/wrapped.js';
import { homeRoutes } from './home/routes.js';
import { listRoutes } from './lists/routes.js';
import { posterRoutes } from './posters/routes.js';
import { metadataRoutes } from './metadata/routes.js';
import { trailerRoutes } from './trailers/routes.js';
import { importRoutes } from './imports/routes.js';
import { youtubeRoutes } from './youtube/routes.js';
import { fileRoutes } from './files/routes.js';
import { healthRoutes } from './health/routes.js';
import { apiRoutes } from './api/routes.js';
import { notificationRoutes } from './notify/routes.js';
import { noticeRoutes } from './notices/routes.js';
import { issueRoutes } from './issues/routes.js';
import { mediaFileRoutes } from './files/media-routes.js';
import { watchlistRoutes } from './watchlist/routes.js';
import { watchmaskRoutes } from './watchmask/routes.js';
import { storageRoutes } from './storage/routes.js';
import { compatRoutes } from './compat/routes.js';
import { assistantRoutes } from './assistant/routes.js';
import { mcpRoutes } from './mcp/routes.js';
import { arrRoutes } from './arr/routes.js';
import { auditRoutes } from './audit/routes.js';
import { isApiRequest, registerGuard } from './auth/guard.js';
import { oidcRoutes } from './auth/oidc.js';
import { plexAuthRoutes } from './auth/plex.js';
import { authRoutes } from './auth/routes.js';
import { twoFactorRoutes } from './auth/twofactor.js';
import { inviteRoutes } from './auth/invites.js';
import { playingRoutes } from './playing/routes.js';
import { apiKeyRoutes } from './auth/apikey-routes.js';
import { backupRoutes } from './backup/routes.js';
import { BackupService, writeBackupArchive } from './backup/service.js';
import type { AppConfig } from './config.js';
import type { AppContext } from './context.js';
import { databasePath, migrate, openDatabase, pendingMigrations, schemaVersion } from './db/database.js';
import { integrationRoutes } from './integrations/routes.js';
import { Scheduler } from './jobs/scheduler.js';
import { libraryRoutes } from './library/routes.js';
import { LibrarySync } from './library/service.js';
import { HttpError } from './lib/errors.js';
import { loadOrCreateSecretKey } from './security/crypto.js';
import { settingsRoutes } from './settings/routes.js';
import { SettingsStore } from './settings/store.js';
import { userRoutes } from './users/routes.js';
import { LiveBus } from './live/bus.js';
import { registerLive } from './live/routes.js';
import { StallWatch } from './lib/stall.js';

export interface BuiltApp {
  app: FastifyInstance;
  backups: BackupService;
  scheduler: Scheduler;
  librarySync: LibrarySync;
}

export async function buildApp(config: AppConfig, opts: { logger?: boolean } = {}): Promise<BuiltApp> {
  fs.mkdirSync(config.configDir, { recursive: true, mode: 0o700 });
  const secretKey = loadOrCreateSecretKey(config.configDir);
  const dbHandle = openDatabase(databasePath(config.configDir));

  // Snapshot an existing database before changing its schema, so a bad upgrade can be rolled back.
  if (schemaVersion(dbHandle.sqlite) > 0 && pendingMigrations(dbHandle.sqlite).length > 0) {
    await writeBackupArchive(config.configDir, dbHandle.sqlite, { reason: 'pre-upgrade', version: config.version });
  }
  migrate(dbHandle.sqlite);

  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.logLevel, redact: ['req.headers.cookie', 'req.headers["x-csrf-token"]', 'req.headers["x-backup-passphrase"]'] },
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
  });

  const ctx: AppContext = {
    config,
    dbHandle,
    get db() {
      return this.dbHandle.orm;
    },
    secretKey,
    settings: undefined as unknown as SettingsStore,
    live: new LiveBus(),
  };
  ctx.settings = new SettingsStore(() => ctx.db, () => ctx.secretKey);
  seedProfiles(ctx);
  app.decorate('ctx', ctx);

  // A freeze (something slow done synchronously) is logged with the requests and jobs running then.
  ctx.stall = new StallWatch((s) => app.log.warn({ blockedMs: s.blockedMs, during: s.during }, `The server was frozen for ${(s.blockedMs / 1000).toFixed(1)} s; nothing else could run. Running then: ${s.during.map((d) => `${d.what} (${(d.ms / 1000).toFixed(1)} s)`).join(', ') || 'nothing tracked'}`));
  ctx.stall.start();
  app.addHook('onRequest', async (req) => {
    (req as { stallDone?: () => void }).stallDone = ctx.stall!.begin(`${req.method} ${req.url.split('?')[0]}`);
  });
  app.addHook('onResponse', async (req) => {
    (req as { stallDone?: () => void }).stallDone?.();
  });
  app.addHook('onClose', async () => ctx.stall!.stop());

  const backups = new BackupService(ctx);
  const librarySync = new LibrarySync(ctx);
  // Plex/Jellyfin are told to rescan after an import; the library is read again once they've had time to.
  ctx.onMediaChanged = () => librarySync.runSoon();
  app.addHook('onClose', async () => librarySync.cancelSoon());
  const scheduler = new Scheduler(app, backups, librarySync);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    if (err instanceof ZodError) {
      const detail = err.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
      return reply.code(400).send({ error: detail, code: 'validation' });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: (err as Error).message });
    req.log.error({ err }, 'Unhandled error');
    return reply.code(500).send({ error: 'Something went wrong. Check the server logs.' });
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameSrc: ['https://www.youtube-nocookie.com', 'https://player.vimeo.com'],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
    // Many home setups serve over plain HTTP on the LAN; HSTS is the reverse proxy's job.
    strictTransportSecurity: false,
    crossOriginEmbedderPolicy: false,
    // YouTube refuses embeds that arrive with no referrer ("Video player configuration error"), so send
    // the origin (never the path) to other sites, and the full URL only to our own.
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
  await app.register(cookie);
  // A ceiling against runaway clients, not a login guard: sign-in, 2FA, invites and other sensitive
  // routes set their own much lower limits. One movie page makes a few dozen API calls, so opening
  // 20 titles in tabs must fit comfortably. Only the API counts; the app's own files (scripts, icons,
  // the service worker) and posters (cached, signed-in only) don't count: a poster grid alone is
  // dozens of calls, and limiting the app's files shows a "can't reach Cinemask" screen.
  await app.register(rateLimit, { global: true, max: 3000, timeWindow: '1 minute', allowList: (req) => !isApiRequest(req.url, req.routeOptions.url) || req.routeOptions.url === '/api/images' });
  registerGuard(app);
  registerLive(app);

  app.get('/api/health', { config: { access: 'public' } }, async () => ({ status: 'ok' }));
  await app.register(authRoutes);
  await app.register(twoFactorRoutes);
  await app.register(inviteRoutes);
  await app.register(playingRoutes);
  await app.register(apiKeyRoutes);
  await app.register(oidcRoutes);
  await app.register(plexAuthRoutes);
  await app.register(userRoutes);
  await app.register(auditRoutes);
  await app.register(settingsRoutes, {
    onChange: (section: string) => {
      if (section === 'backup') scheduler.rescheduleBackups();
      if (section === 'library') scheduler.rescheduleLibrarySync();
      if (section === 'downloading') scheduler.rescheduleDownloading();
    },
  });
  await app.register(backupRoutes, { backups, nextRun: () => scheduler.nextBackup() });
  await app.register(integrationRoutes);
  await app.register(libraryRoutes, { sync: librarySync });
  await app.register(metadataRoutes);
  await app.register(arrRoutes);
  await app.register(fileRoutes);
  await app.register(calendarRoutes);
  await app.register(healthRoutes, { backups, librarySync });
  await app.register(discoverRoutes);
  await app.register(recommendRoutes);
  await app.register(listRoutes);
  await app.register(collectionRoutes);
  await app.register(posterRoutes);
  await app.register(trailerRoutes);
  await app.register(youtubeRoutes);
  await app.register(importRoutes);
  await app.register(homeRoutes);
  await app.register(ratingRoutes);
  await app.register(movieNightRoutes);
  await app.register(gameRoutes);
  await app.register(wrappedRoutes);
  await app.register(bookRoutes);
  await app.register(musicRoutes);
  await app.register(apiRoutes);
  await app.register(notificationRoutes);
  await app.register(noticeRoutes);
  await app.register(issueRoutes);
  await app.register(mediaFileRoutes);
  await app.register(watchlistRoutes);
  await app.register(watchmaskRoutes);
  await app.register(storageRoutes);
  await app.register(compatRoutes);
  await app.register(assistantRoutes);
  await app.register(mcpRoutes);

  if (config.webDir && fs.existsSync(config.webDir)) {
    const webRoot = path.resolve(config.webDir);
    const assetsDir = path.join(webRoot, 'assets') + path.sep;
    await app.register(fastifyStatic, {
      root: webRoot,
      wildcard: false,
      // The build writes .br/.gz copies (scripts/compress-web.mjs); send those to browsers that take them.
      preCompressed: true,
      setHeaders: (reply, file) => {
        // Built scripts and styles have a content hash in their name, so they never change: let the browser keep them.
        // Everything else (the page, the service worker, icons) is checked again on each load.
        reply.header('cache-control', file.startsWith(assetsDir) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api') || !config.webDir || req.method !== 'GET') {
      return reply.code(404).send({ error: 'Not found', code: 'not_found' });
    }
    return reply.sendFile('index.html');
  });

  app.addHook('onClose', async () => {
    await scheduler.stop();
    ctx.dbHandle.sqlite.close();
  });

  return { app, backups, scheduler, librarySync };
}
