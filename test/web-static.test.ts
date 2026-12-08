import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuiltApp } from '../src/server/app.js';
import { loadConfig } from '../src/server/config.js';

let built: BuiltApp;
let dir: string;
const script = 'console.log("cinemask");'.repeat(100);

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-web-'));
  const web = path.join(dir, 'web');
  fs.mkdirSync(path.join(web, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><div id="root"></div>');
  fs.writeFileSync(path.join(web, 'sw.js'), '// worker');
  fs.writeFileSync(path.join(web, 'assets', 'index-abc123.js'), script);
  fs.writeFileSync(path.join(web, 'assets', 'index-abc123.js.br'), zlib.brotliCompressSync(script));
  fs.writeFileSync(path.join(web, 'assets', 'index-abc123.js.gz'), zlib.gzipSync(script));
  built = await buildApp({ ...loadConfig({}), configDir: path.join(dir, 'config'), webDir: web }, { logger: false });
});
afterAll(async () => {
  await built.app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('web files', () => {
  it('sends the compressed copy of a built script and lets the browser keep it', async () => {
    const res = await built.app.inject({ method: 'GET', url: '/assets/index-abc123.js', headers: { 'accept-encoding': 'br, gzip' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(zlib.brotliDecompressSync(res.rawPayload).toString()).toBe(script);
  });

  it('sends the plain file to browsers that take no compression', async () => {
    const res = await built.app.inject({ method: 'GET', url: '/assets/index-abc123.js' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body).toBe(script);
  });

  it('has the page and the service worker checked on every load', async () => {
    for (const url of ['/', '/sw.js', '/movie/603']) {
      const res = await built.app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['cache-control'], url).toBe('no-cache');
    }
  });
});
