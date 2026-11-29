/**
 * Typo-tolerant title matching for search. "abbot elmentary" should still find "Abbott Elementary".
 *
 * Each word of the query is matched against the closest word of the title: exactly, as the start of a
 * word ("padd" → "Paddington"), or within a small edit distance that grows with the word's length
 * (one typo up to 6 letters, two beyond). Swapped neighbouring letters count as one typo.
 */

/** Lower case, accents dropped, "&" read as "and", punctuation turned into spaces. */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function words(text: string): string[] {
  const n = normalize(text);
  return n ? n.split(' ') : [];
}

/** Words that may go unmatched without sinking a result ("the matrix" still finds "Matrix"). */
const FILLER = new Set(['the', 'a', 'an', 'and', 'of', 'in', 'on', 'to', 'la', 'le', 'el', 'der', 'die', 'das']);

/** Typos allowed in a word of this length. */
function allowed(len: number) {
  return len <= 3 ? 0 : len <= 6 ? 1 : 2;
}

/**
 * Optimal string alignment distance (Levenshtein plus adjacent swaps), giving up early once it is
 * certain to exceed `max`. Returns max + 1 in that case.
 */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length]!;
}

/** How well one query word matches one title word, 0 (not at all) to 1 (the same). */
function wordScore(q: string, t: string): number {
  if (q === t) return 1;
  if (q.length >= 2 && t.startsWith(q)) return 0.9 + 0.1 * (q.length / t.length);
  const max = allowed(Math.max(q.length, Math.min(t.length, q.length + 2)));
  if (max === 0) return 0;
  const d = editDistance(q, t, max);
  if (d <= max) return 1 - d / Math.max(q.length, t.length);
  // A typo in a word that is still being typed: "elemn" → "elementary".
  if (q.length >= 4 && t.length > q.length) {
    const head = t.slice(0, q.length);
    const dh = editDistance(q, head, allowed(q.length));
    if (dh <= allowed(q.length)) return 0.85 - dh / (2 * q.length);
  }
  return 0;
}

/**
 * How closely a title matches what was typed, 0 to 1. Every meaningful word typed has to find a
 * match; scores of 0.75 and up are worth showing.
 */
export function similarity(query: string, title: string): number {
  return scoreWords(words(query), title);
}

/** Titles split into words, kept between searches since library titles rarely change. */
const titleWords = new Map<string, string[]>();
function wordsOfTitle(title: string): string[] {
  let w = titleWords.get(title);
  if (!w) {
    if (titleWords.size >= 50_000) titleWords.clear();
    w = words(title);
    titleWords.set(title, w);
  }
  return w;
}

function scoreWords(qw: string[], title: string): number {
  const tw = wordsOfTitle(title);
  if (!qw.length || !tw.length) return 0;
  const qs = qw.join('');
  const ts = tw.join('');
  // Spacing typos: "spiderman" → "Spider-Man", "bat man" → "Batman".
  let joined = 0;
  if (qs === ts) joined = 1;
  else if (qs.length >= 4) {
    const max = allowed(qs.length);
    const d = editDistance(qs, ts, max);
    if (d <= max) joined = 1 - d / Math.max(qs.length, ts.length);
    else if (qs.length >= 5 && ts.startsWith(qs)) joined = 0.85;
  }
  let total = 0;
  let counted = 0;
  for (const q of qw) {
    let best = 0;
    for (const t of tw) best = Math.max(best, wordScore(q, t));
    if (best === 0) {
      if (FILLER.has(q) || q.length === 1) continue;
      return joined;
    }
    total += best;
    counted++;
  }
  if (!counted) return joined;
  // A little penalty when the title has many more words than were typed, so close titles rank first.
  const extra = Math.max(0, tw.filter((w) => !FILLER.has(w)).length - counted);
  return Math.max(joined, total / counted - 0.02 * extra);
}

export const FUZZY_THRESHOLD = 0.75;

/** Items whose title is close to the query, best first. */
export function fuzzyFilter<T>(query: string, items: T[], titleOf: (item: T) => (string | null | undefined)[], limit = Infinity): { item: T; score: number }[] {
  const qw = words(query);
  const out: { item: T; score: number }[] = [];
  for (const item of items) {
    let score = 0;
    for (const title of titleOf(item)) if (title) score = Math.max(score, scoreWords(qw, title));
    if (score >= FUZZY_THRESHOLD) out.push({ item, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Extra queries for a search service that only matches whole words or word starts (like TMDB): the
 * first three letters of each word ("abb ele" finds "Abbott Elementary" when "abbot elmentary"
 * doesn't), and the longest words on their own.
 */
export function relaxedQueries(query: string, limit = 3): string[] {
  const qw = words(query).filter((w) => !FILLER.has(w));
  const out: string[] = [];
  const add = (q: string) => {
    if (q && q !== normalize(query) && !out.includes(q)) out.push(q);
  };
  if (qw.length > 1) add(qw.map((w) => (w.length > 3 ? w.slice(0, 3) : w)).join(' '));
  else if (qw[0] && qw[0].length >= 5) add(qw[0].slice(0, 3));
  for (const w of [...qw].sort((a, b) => b.length - a.length)) if (w.length >= 4) add(w);
  return out.slice(0, limit);
}
