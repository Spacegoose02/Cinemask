import fs from 'node:fs';

/**
 * Sizes of many files without holding up the server: each stat runs off the main thread, a few at
 * a time, so other requests are answered in between. Missing or unreadable files count as 0.
 */
export async function fileSizes(files: string[], concurrency = 8): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const f = files[next++]!;
      if (out.has(f)) continue;
      out.set(f, await fs.promises.stat(f).then((s) => s.size, () => 0));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  return out;
}
