import { describe, expect, it } from 'vitest';
import { StallWatch, type Stall } from '../src/server/lib/stall.js';
import { makeApp } from './helpers.js';

describe('freeze watch', () => {
  it('reports how long the server was frozen and what was running then', () => {
    let now = 0;
    const seen: Stall[] = [];
    const w = new StallWatch((s) => seen.push(s), 1000, () => now);
    w.start();
    w.stop();
    now = 250;
    w.tick();
    // An earlier request, done before the freeze: not named.
    w.begin('GET /api/home/layout')();
    const doneScan = w.begin('GET /api/duplicates/folders');
    const job = w.begin('job track');
    now = 4250; // the scan held everything up for 4 s
    doneScan();
    w.tick();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.blockedMs).toBe(3750);
    expect(seen[0]!.during.map((d) => d.what)).toEqual(['GET /api/duplicates/folders', 'job track']);
    expect(seen[0]!.during[1]).toMatchObject({ running: true });
    // An ordinary tick says nothing.
    job();
    now = 4500;
    w.tick();
    expect(seen).toHaveLength(1);
  });

  it('runs in the app and tracks requests', async () => {
    const t = await makeApp();
    try {
      expect(t.app.ctx.stall).toBeDefined();
      expect((await t.app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    } finally {
      await t.close();
    }
  });
});
