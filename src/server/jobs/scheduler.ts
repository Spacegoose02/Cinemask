import { probeMissing } from '../files/mediainfo.js';
import { syncAllWatchlists } from '../watchlist/service.js';
import { storageJob } from '../storage/service.js';
import { weeklyDigest } from '../notify/digest.js';
import { syncLinkedProfiles } from '../arr/trash.js';
import { checkFollowedArtists } from '../music/service.js';
import { trackPlays } from '../playing/service.js';
import cron, { type ScheduledTask } from 'node-cron';
import type { FastifyInstance } from 'fastify';
import { lt } from 'drizzle-orm';
import { purgeExpiredSessions } from '../auth/sessions.js';
import { pruneAuditLog } from '../audit/routes.js';
import { audit } from '../audit/log.js';
import { authStates } from '../db/schema.js';
import type { BackupService } from '../backup/service.js';
import { rssSync, searchMissing } from '../arr/rss.js';
import { cleanUpSeeding, trackDownloads } from '../arr/tracker.js';
import { scanWatchFolder } from '../arr/watch.js';
import { sweepDownloads } from '../arr/sweep.js';
import { refreshMonitored } from '../calendar/service.js';
import { remindMovieNights } from '../fun/nights.js';
import { pollReadMeABook, pollShelfmark, syncAudiobookshelf, syncBookBandit } from '../books/service.js';
import { mergeDuplicateCollections, syncCollections } from '../collections/service.js';
import { syncDueLists } from '../lists/service.js';
import { purgeHttpCache } from '../integrations/tmdb.js';
import { sweepTrailers } from '../trailers/service.js';
import { checkDueChannels, downloadWanted, requeueInterrupted } from '../youtube/service.js';
import type { LibrarySync } from '../library/service.js';
import { JOB_TOPICS, PROGRESS_EVENT, QUIET_JOBS, type LiveEvent } from '../live/bus.js';
import { applyOverlays } from '../posters/overlays.js';

/** Background jobs. Kept in-process: a household install doesn't need a separate worker. */
export class Scheduler {
  private backupTask: ScheduledTask | null = null;
  private housekeeping: ScheduledTask | null = null;
  private libraryTask: ScheduledTask | null = null;
  private downloadTasks: ScheduledTask[] = [];
  private maintenance: ScheduledTask[] = [];
  private busy = new Set<string>();

  constructor(
    private readonly app: FastifyInstance,
    private readonly backups: BackupService,
    private readonly librarySync: LibrarySync,
  ) {}

  start(): void {
    // Copies of one collection imported from several servers become one, without waiting for the nightly run.
    try {
      const merged = mergeDuplicateCollections(this.app.ctx);
      if (merged) this.app.log.info({ merged }, 'Merged duplicate collections');
    } catch (err) {
      this.app.log.warn({ err }, 'Merging duplicate collections failed');
    }
    this.housekeeping = cron.schedule('17 * * * *', () => {
      purgeExpiredSessions(this.app.ctx.db);
      this.app.ctx.db.delete(authStates).where(lt(authStates.expiresAt, Date.now())).run();
      pruneAuditLog(this.app);
      purgeHttpCache(this.app.ctx.db);
    });
    this.maintenance = [
      // Hourly health checks so problems show in the nav without opening Settings.
      cron.schedule('45 * * * *', this.once('health', () => this.app.runHealth())),
      // New episodes and changed release dates for the calendar.
      cron.schedule('20 */12 * * *', this.once('refresh-monitored', () => refreshMonitored(this.app.ctx))),
      // Lists sync on their own interval (checked hourly); collections follow their sources nightly.
      cron.schedule('10 * * * *', this.once('lists', () => syncDueLists(this.app.ctx))),
      // Posters and details for library titles that a sync couldn't fill (TMDB down, or added since),
      // then any library titles auto-monitor hasn't reached yet.
      cron.schedule(
        '35 * * * *',
        this.once('metadata', async () => {
          await this.librarySync.backfillMetadata();
          const { monitorLibrary } = await import('../arr/monitor.js');
          await monitorLibrary(this.app.ctx);
        }),
      ),
      cron.schedule('40 4 * * *', this.once('collections', () => syncCollections(this.app.ctx))),
      // Audiobookshelf's library every few hours, BookBandit's hourly; Shelfmark's queue every couple of minutes while books download.
      cron.schedule('25 */4 * * *', this.once('audiobookshelf', async () => (this.app.ctx.settings.get('audiobookshelf').enabled ? syncAudiobookshelf(this.app.ctx) : null))),
      cron.schedule('55 * * * *', this.once('bookbandit', async () => (this.app.ctx.settings.get('bookbandit').enabled ? syncBookBandit(this.app.ctx) : null))),
      cron.schedule('*/2 * * * *', this.once('shelfmark', () => pollShelfmark(this.app.ctx))),
      cron.schedule('*/2 * * * *', this.once('readmeabook', () => pollReadMeABook(this.app.ctx))),
      // YouTube channels are checked on their own interval (looked at hourly); the queue drains every few minutes.
      // Trailers for managed titles that don't have one yet, one at a time.
      cron.schedule('50 * * * *', this.once('trailers', () => sweepTrailers(this.app.ctx))),
      cron.schedule('5 * * * *', this.once('youtube-check', () => checkDueChannels(this.app.ctx))),
      cron.schedule('*/5 * * * *', this.once('youtube-download', () => downloadWanted(this.app.ctx))),
      // "Movie night soon" goes out within the hour before it starts.
      cron.schedule('*/5 * * * *', this.once('movie-nights', async () => remindMovieNights(this.app.ctx))),
      // What's really in files imported before file details existed, a few titles an hour.
      cron.schedule('35 * * * *', this.once('file-details', () => probeMissing(this.app.ctx))),
      // Plex watchlists and Jellyfin favourites become requests.
      cron.schedule('*/30 * * * *', this.once('watchlists', () => syncAllWatchlists(this.app.ctx))),
      // Torrents that have seeded enough leave the download client.
      cron.schedule('*/15 * * * *', this.once('seeding', () => cleanUpSeeding(this.app.ctx))),
      // Profiles that follow the TRaSH Guides pick up the guides' changes once a week.
      cron.schedule('15 4 * * 0', this.once('trash-guides', () => syncLinkedProfiles(this.app.ctx))),
      // What's playing on the media servers, for Now playing and watch stats.
      cron.schedule('* * * * *', this.once('now-playing', () => trackPlays(this.app.ctx))),
      // The weekly email, at the day and hour in Settings → Notifications.
      cron.schedule('0 * * * *', this.once('digest', async () => weeklyDigest(this.app.ctx))),
      // Empties the old part of the recycle bin and applies the delete rules (Settings → Storage).
      cron.schedule('50 3 * * *', this.once('storage', async () => storageJob(this.app.ctx))),
      // Poster badges, after the night's library sync; "New" wears off, so this runs daily.
      cron.schedule('20 5 * * *', this.once('overlays', () => applyOverlays(this.app.ctx))),
      // New albums by followed artists.
      cron.schedule('30 6 * * *', this.once('music-artists', () => checkFollowedArtists(this.app.ctx))),
    ];
    requeueInterrupted(this.app.ctx);
    // First health run shortly after start, so the nav badge is right without waiting an hour.
    setTimeout(() => void this.once('health', () => this.app.runHealth())(), 30_000).unref();
    this.rescheduleBackups();
    this.rescheduleLibrarySync();
    this.rescheduleDownloading();
  }

  /** Rows written on the app's database connection so far (SQLite's total_changes()). */
  private dbChanges(): number {
    return (this.app.ctx.dbHandle.sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  }

  /** Runs a job unless the previous run of the same job is still going. */
  private once(name: string, fn: () => Promise<unknown>) {
    return async () => {
      if (this.busy.has(name)) return;
      this.busy.add(name);
      const done = this.app.ctx.stall?.begin(`job ${name}`);
      try {
        const before = this.dbChanges();
        const result = await fn();
        let live: LiveEvent | undefined = JOB_TOPICS[name];
        // A quiet job that wrote nothing has nothing to announce.
        if (QUIET_JOBS.has(name) && this.dbChanges() === before) live = undefined;
        // The tracker says false when downloads only moved along, with nothing finished, failed or imported.
        if (live && name === 'track' && result === false) live = PROGRESS_EVENT;
        if (live) this.app.ctx.live.publish(live);
      } catch (err) {
        this.app.log.error({ err }, `Job ${name} failed`);
      } finally {
        done?.();
        this.busy.delete(name);
      }
    };
  }

  rescheduleDownloading(): void {
    for (const t of this.downloadTasks) void t.destroy();
    const s = this.app.ctx.settings.get('downloading');
    const rss = s.rssSyncMinutes >= 60 ? `0 */${Math.min(23, Math.round(s.rssSyncMinutes / 60))} * * *` : `*/${s.rssSyncMinutes} * * * *`;
    this.downloadTasks = [
      cron.schedule('* * * * *', this.once('track', () => trackDownloads(this.app.ctx))),
      cron.schedule('*/5 * * * *', this.once('watch-folder', () => scanWatchFolder(this.app.ctx))),
      // Finished downloads left behind (failed imports, client paths that didn't match, grabbed elsewhere).
      cron.schedule('2-59/10 * * * *', this.once('downloads-sweep', () => sweepDownloads(this.app.ctx))),
      cron.schedule(rss, this.once('rss', () => rssSync(this.app.ctx))),
      cron.schedule('30 * * * *', this.once('missing', () => searchMissing(this.app.ctx, s.searchMissingHours))),
    ];
  }

  rescheduleLibrarySync(): void {
    void this.libraryTask?.destroy();
    this.libraryTask = null;
    const s = this.app.ctx.settings.get('library');
    if (!s.syncEnabled) return;
    const hours = s.syncIntervalHours >= 24 ? '3' : `*/${s.syncIntervalHours}`;
    this.libraryTask = cron.schedule(`5 ${hours} * * *`, async () => {
      await this.librarySync.run();
      await this.librarySync.backfillMetadata();
    });
  }

  rescheduleBackups(): void {
    void this.backupTask?.destroy();
    this.backupTask = null;
    const s = this.app.ctx.settings.get('backup');
    if (!s.scheduleEnabled) return;
    if (!cron.validate(s.cron)) {
      this.app.log.error({ cron: s.cron }, 'Invalid backup schedule; scheduled backups are off');
      return;
    }
    this.backupTask = cron.schedule(s.cron, async () => {
      try {
        const info = await this.backups.create('scheduled');
        audit(this.app.ctx.db, null, 'backup.created', { target: info.name, user: null, details: { scheduled: true } });
      } catch (err) {
        this.app.log.error({ err }, 'Scheduled backup failed');
      }
    });
  }

  nextBackup(): Date | null {
    return this.backupTask?.getNextRun() ?? null;
  }

  async stop(): Promise<void> {
    await this.backupTask?.destroy();
    await this.housekeeping?.destroy();
    await this.libraryTask?.destroy();
    for (const t of [...this.downloadTasks, ...this.maintenance]) await t.destroy();
  }
}
