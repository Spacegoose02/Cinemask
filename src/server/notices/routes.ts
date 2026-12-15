import { eq, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/log.js';
import { monitored, noticeDismissals } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { buildNotices } from './service.js';

const keySchema = z.string().regex(/^[a-z_]+(:[^\s]{0,300})?$/).max(320);

/** The notification center: what needs doing to get seasons and collections complete. Managers and up. */
export async function noticeRoutes(app: FastifyInstance) {
  const ctx = app.ctx;

  app.get('/api/notices', { config: { access: 'manager' } }, async () => ({ notices: buildNotices(ctx) }));

  /** For the badge: notices not dismissed, and how many of them need someone to act. */
  app.get('/api/notices/count', { config: { access: 'manager' } }, async () => {
    const open = buildNotices(ctx).filter((n) => !n.dismissed);
    return { open: open.length, action: open.filter((n) => n.severity === 'action').length };
  });

  app.post('/api/notices/dismiss', { config: { access: 'manager' } }, async (req) => {
    const body = parse(z.object({ key: keySchema }), req.body);
    // The fingerprint is taken from the notice as it is now, never from the caller.
    const notice = buildNotices(ctx).find((n) => n.key === body.key);
    if (!notice) throw notFound('That notification is gone already');
    const values = { fingerprint: notice.fingerprint, dismissedBy: req.user!.id, dismissedAt: Date.now() };
    ctx.db.insert(noticeDismissals).values({ key: notice.key, ...values }).onConflictDoUpdate({ target: noticeDismissals.key, set: values }).run();
    // Dismissals of problems long gone only take up room.
    ctx.db.delete(noticeDismissals).where(lt(noticeDismissals.dismissedAt, Date.now() - 180 * 24 * 60 * 60 * 1000)).run();
    audit(ctx.db, req, 'notice.dismissed', { target: notice.title, details: { key: notice.key } });
    return { ok: true };
  });

  app.post('/api/notices/restore', { config: { access: 'manager' } }, async (req) => {
    const body = parse(z.object({ key: keySchema }), req.body);
    ctx.db.delete(noticeDismissals).where(eq(noticeDismissals.key, body.key)).run();
    return { ok: true };
  });

  /**
   * Puts back the size limit a title had before it was raised automatically, and stops raising it
   * again by itself (it can be turned back on from the title's settings).
   */
  app.post('/api/notices/undo-size-raise/:id', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const row = ctx.db.select().from(monitored).where(eq(monitored.id, id)).get();
    if (!row) throw notFound();
    if (row.sizeRaisedAt === null) throw badRequest("This title's size limit wasn't raised automatically");
    ctx.db.update(monitored).set({ maxSizeMb: row.sizeRaisedFrom, sizeRaisedAt: null, sizeRaisedFrom: null, oversizeStrikes: 0, autoSize: false }).where(eq(monitored.id, id)).run();
    audit(ctx.db, req, 'monitored.size_raise_undone', { target: row.title, details: { fromMb: row.maxSizeMb, toMb: row.sizeRaisedFrom } });
    return { ok: true, maxSizeMb: row.sizeRaisedFrom };
  });

  /**
   * Stops a title taking releases below its profile, and stops it starting again by itself (it can be
   * turned back on from the title's settings). Files already downloaded stay.
   */
  app.post('/api/notices/undo-lower-quality/:id', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const row = ctx.db.select().from(monitored).where(eq(monitored.id, id)).get();
    if (!row) throw notFound();
    if (row.lowerQualityAt === null) throw badRequest("This title doesn't take lower qualities");
    ctx.db.update(monitored).set({ lowerQualityAt: null, lowQualityStrikes: 0, lowQualitySince: null, autoQuality: false }).where(eq(monitored.id, id)).run();
    audit(ctx.db, req, 'monitored.lower_quality_undone', { target: row.title });
    return { ok: true };
  });
}
