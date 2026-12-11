/**
 * A made-up catalog for the demo server and the documentation screenshots. Every title, person and
 * network here is fictional, so the screenshots show no real artwork. Posters are drawn by
 * `posterSvg()` and served in place of TMDB images while the screenshots are taken.
 */

export interface DemoTitle {
  id: number;
  kind: 'movie' | 'tv';
  title: string;
  year: number;
  /** Release date (movies) or first air date (shows), YYYY-MM-DD. */
  date: string;
  genres: number[];
  overview: string;
  rating: number;
  /** On the demo Plex server. */
  onPlex: boolean;
  /** Two colours for the poster gradient. */
  colors: [string, string];
  /** A big glyph drawn on the poster. */
  glyph: string;
  runtime?: number;
  /** Shows: episodes per season, newest last. */
  seasons?: number[];
  network?: string;
  status?: string;
  collection?: number;
}

export const GENRES: Record<number, string> = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime', 99: 'Documentary', 18: 'Drama',
  10751: 'Family', 36: 'History', 37: 'Western', 14: 'Fantasy', 27: 'Horror', 9648: 'Mystery', 10749: 'Romance', 878: 'Science Fiction', 53: 'Thriller',
  10759: 'Action & Adventure', 10762: 'Kids', 10765: 'Sci-Fi & Fantasy',
};

const m = (id: number, title: string, date: string, genres: number[], rating: number, onPlex: boolean, colors: [string, string], glyph: string, overview: string, extra: Partial<DemoTitle> = {}): DemoTitle => ({
  id, kind: 'movie', title, year: Number(date.slice(0, 4)), date, genres, rating, onPlex, colors, glyph, overview, runtime: 88 + (id % 5) * 11, ...extra,
});
const s = (id: number, title: string, date: string, genres: number[], rating: number, onPlex: boolean, colors: [string, string], glyph: string, seasons: number[], network: string, overview: string, extra: Partial<DemoTitle> = {}): DemoTitle => ({
  id, kind: 'tv', title, year: Number(date.slice(0, 4)), date, genres, rating, onPlex, colors, glyph, seasons, network, overview, status: 'Returning Series', ...extra,
});

export const TITLES: DemoTitle[] = [
  m(9101, 'The Lantern Keepers', '2023-03-17', [12, 10751, 14], 7.8, true, ['#1e3a8a', '#f59e0b'], '🏮', 'Two siblings inherit a lighthouse whose lamp can steer ships between worlds.', { collection: 9900 }),
  m(9102, 'The Lantern Keepers 2', '2025-06-20', [12, 10751, 14], 7.4, true, ['#312e81', '#fb923c'], '🏮', 'The lamp goes dark, and the siblings set out across the Sea of Echoes to relight it.', { collection: 9900 }),
  m(9103, 'Paper Moon Rising', '2024-05-02', [18, 10749], 7.1, false, ['#0f172a', '#e2e8f0'], '🌙', 'A night-shift radio host falls for the voice that calls in every evening at 3 a.m.'),
  m(9104, 'The Long Drive', '2022-05-02', [18, 35], 6.9, false, ['#7c2d12', '#fde68a'], '🚗', 'Three estranged brothers drive their late father\'s station wagon across the desert.'),
  m(9105, 'Orbit of Small Things', '2024-09-13', [878, 18], 8.1, true, ['#020617', '#38bdf8'], '🪐', 'A lone engineer aboard a cargo station befriends the maintenance robot she was told to scrap.'),
  m(9106, 'Midnight at the Marigold', '2023-10-27', [27, 9648], 6.8, true, ['#450a0a', '#f97316'], '🕯️', 'Guests at a seaside hotel keep checking in, but nobody ever checks out.'),
  m(9107, 'Biscuit and the Big Storm', '2024-11-22', [16, 10751, 35], 7.6, true, ['#0369a1', '#fde047'], '🐶', 'A scruffy terrier leads the neighbourhood pets to safety when the river floods.'),
  m(9108, 'Glass Harbor', '2022-08-19', [80, 53], 7.3, true, ['#134e4a', '#a7f3d0'], '⚓', 'A harbour detective follows a smuggling ring hidden inside a glassworks.'),
  m(9109, 'The Quiet Summit', '2021-02-12', [12, 18], 7.0, true, ['#1f2937', '#cbd5e1'], '🏔️', 'A mountain guide and a grieving widower attempt a peak neither of them should climb.'),
  m(9110, 'Neon Tigers', '2025-03-07', [28, 878], 6.6, true, ['#4c1d95', '#f472b6'], '🐯', 'A street racer is drafted into a hover-bike league run by a megacorporation.'),
  m(9111, 'Grandma\'s Secret Recipe', '2023-12-08', [35, 10751], 7.2, true, ['#9a3412', '#fef3c7'], '🥧', 'A family bake-off gets out of hand when the winning pie recipe goes missing.'),
  m(9112, 'The Cartographer', '2024-02-16', [18, 36, 12], 7.9, true, ['#78350f', '#fcd34d'], '🧭', 'A mapmaker charts a coastline that shifts every time she draws it.'),
  m(9113, 'Static', '2025-10-31', [27, 53], 6.4, true, ['#18181b', '#a1a1aa'], '📺', 'A family\'s old television starts broadcasting tomorrow\'s news.'),
  m(9114, 'Sunflower Season', '2022-07-01', [10749, 35], 6.9, true, ['#a16207', '#fef08a'], '🌻', 'Rival farm-stand owners are forced to share a booth at the county fair.'),
  m(9115, 'Iron Choir', '2024-04-12', [28, 12], 7.0, true, ['#374151', '#ef4444'], '⚔️', 'A disgraced knight trains a village choir to defend their valley.'),
  m(9116, 'The Velvet Heist', '2023-06-23', [80, 35], 7.5, true, ['#581c87', '#fbbf24'], '💎', 'Five retired magicians reunite to rob the casino that ruined them.'),
  m(9117, 'Polar Express Mail', '2021-12-03', [16, 10751], 7.1, true, ['#0c4a6e', '#e0f2fe'], '✉️', 'A penguin postal worker races to deliver one last letter before the ice melts.'),
  m(9118, 'Undertow', '2024-08-09', [53, 18], 7.4, true, ['#083344', '#22d3ee'], '🌊', 'A lifeguard suspects the drowning she witnessed was no accident.'),
  m(9119, 'The Clockmaker\'s Apprentice', '2025-11-21', [14, 10751], 7.7, true, ['#422006', '#d97706'], '⏱️', 'An apprentice discovers every clock in town is counting down to the same moment.'),
  m(9120, 'Ember Falls', '2026-12-18', [28, 53], 0, false, ['#7f1d1d', '#fb923c'], '🔥', 'A smokejumper crew is trapped on a ridge as two wildfires converge.'),
  m(9121, 'Moonlight Arcade', '2026-12-25', [35, 878], 0, false, ['#1e1b4b', '#22d3ee'], '🕹️', 'Teenagers discover the high scores at their local arcade change the future.'),
  m(9122, 'The Last Lighthouse', '2027-01-15', [18, 9648], 0, false, ['#0f172a', '#facc15'], '🗼', 'A keeper on a remote island receives letters dated fifty years from now.'),
  m(9123, 'Kite Day', '2026-12-12', [10751, 35], 0, false, ['#0284c7', '#fef9c3'], '🪁', 'A town\'s annual kite festival goes sideways when a storm rolls in early.'),
  m(9124, 'Snowbound Express', '2026-11-27', [12, 10751], 7.0, false, ['#1e40af', '#f8fafc'], '🚂', 'A holiday train gets stuck in a snowdrift, and the passengers must work together.'),
  m(9125, 'Copper Canyon', '2020-09-18', [37, 28], 6.7, true, ['#7c2d12', '#fdba74'], '🤠', 'A sheriff and an outlaw form an uneasy truce to stop a land grab.'),
  m(9126, 'Starlight Diner', '2022-10-14', [35, 10749], 6.5, true, ['#831843', '#67e8f9'], '🍔', 'A diner that only appears on cloudless nights serves exactly what you need.'),
  s(9201, 'Harbor Lights', '2022-01-09', [80, 18], 8.2, true, ['#0c4a6e', '#fbbf24'], '🚨', [8, 10, 10], 'Northwind', 'A small coastal police station handles crimes much bigger than the town.'),
  s(9202, 'Biscuit\'s Backyard', '2021-04-03', [16, 10762], 8.5, true, ['#16a34a', '#fde047'], '🐾', [26, 26, 13], 'KidBox', 'Biscuit the terrier and friends turn every backyard into an adventure.'),
  s(9203, 'Signal Lost', '2023-09-21', [10765, 9648], 7.9, true, ['#111827', '#34d399'], '📡', [10, 10], 'Orbitflix', 'The crew of a deep-space relay station stop hearing from Earth.'),
  s(9204, 'The Bake Off House', '2020-02-14', [35, 99], 7.3, true, ['#be185d', '#fde68a'], '🧁', [12, 12, 12, 12], 'Hearth TV', 'Amateur bakers share a house and a kitchen for one competitive summer.'),
  s(9205, 'Crown of Ash', '2024-03-03', [10759, 10765], 8.4, true, ['#1c1917', '#f59e0b'], '👑', [8, 8, 8], 'Northwind', 'Rival houses fight for a throne after the dragons return.'),
  s(9206, 'Lab Partners', '2025-09-12', [35], 7.1, true, ['#4338ca', '#a5f3fc'], '🧪', [12, 4], 'Orbitflix', 'Two rival grad students share a lab bench and a very strange discovery.'),
  s(9207, 'The Night Ferry', '2026-10-05', [9648, 18], 7.6, false, ['#0f172a', '#93c5fd'], '⛴️', [8], 'Hearth TV', 'Every passenger on the last ferry of the night has something to hide.'),
  s(9208, 'Wild Kingdoms', '2019-05-11', [99], 8.8, true, ['#14532d', '#bef264'], '🦁', [6, 6, 6], 'Earthwatch', 'A journey through the planet\'s last untouched wildernesses.'),
  s(9209, 'Garage Band', '2026-11-02', [35, 18], 7.0, false, ['#7f1d1d', '#fca5a5'], '🎸', [10], 'KidBox', 'Four middle-aged dads try to get their high school band back together.'),
  s(9210, 'Moonbase Kids', '2024-06-01', [16, 10762, 10765], 7.4, true, ['#1e3a8a', '#c7d2fe'], '🚀', [20, 20], 'KidBox', 'Children growing up on the first lunar colony learn what home means.'),
];

export const COLLECTIONS = [{ id: 9900, name: 'The Lantern Keepers Collection', parts: [9101, 9102] }];

export const PEOPLE = [
  { id: 9501, name: 'Mara Ellison' }, { id: 9502, name: 'Theo Vance' }, { id: 9503, name: 'Priya Ramesh' }, { id: 9504, name: 'Jonah Okafor' },
  { id: 9505, name: 'Lucía Ortega' }, { id: 9506, name: 'Felix Brandt' }, { id: 9507, name: 'Ada Nakamura' }, { id: 9508, name: 'Owen Castellano' },
];

export const PROVIDERS = [
  { provider_id: 9801, provider_name: 'Orbitflix', logo_path: '/prov-orbitflix.jpg', display_priority: 1 },
  { provider_id: 9802, provider_name: 'Hearth TV', logo_path: '/prov-hearth.jpg', display_priority: 2 },
  { provider_id: 9803, provider_name: 'KidBox', logo_path: '/prov-kidbox.jpg', display_priority: 3 },
];

export const byId = (id: number) => TITLES.find((t) => t.id === id);

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;');

/** Splits a title into lines of about `max` characters for the poster. */
function wrap(text: string, max: number) {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && (line + ' ' + word).length > max) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Draws a poster, backdrop, face or logo for an image path the demo catalog hands out:
 * /p9101.jpg (poster), /b9101.jpg (backdrop), /s9201-1-3.jpg (episode still), /f9501.jpg (face), /prov-*.jpg (logo).
 */
export function demoImage(file: string): string {
  const name = file.split('/').pop()!.replace(/\.\w+$/, '');
  const kind = name[0];
  const id = Number(name.slice(1).split('-')[0]);
  const t = byId(id);
  if (name.startsWith('prov-')) {
    const p = PROVIDERS.find((x) => x.logo_path.includes(name))!;
    const hue = (p.provider_id * 47) % 360;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 92 92"><rect width="92" height="92" rx="18" fill="hsl(${hue} 70% 45%)"/><text x="46" y="60" font-family="sans-serif" font-size="40" font-weight="700" fill="#fff" text-anchor="middle">${esc(p.provider_name[0]!)}</text></svg>`;
  }
  if (kind === 'f') {
    const hue = (id * 37) % 360;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 185 278"><rect width="185" height="278" fill="hsl(${hue} 35% 55%)"/><circle cx="92" cy="105" r="48" fill="hsl(${hue} 30% 82%)"/><path d="M12 278c6-70 46-100 80-100s74 30 80 100z" fill="hsl(${hue} 30% 82%)"/></svg>`;
  }
  const [a, b] = t?.colors ?? ['#334155', '#94a3b8'];
  if (kind === 'b' || kind === 's') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1280" height="720" fill="url(#g)"/><circle cx="980" cy="260" r="220" fill="#fff" opacity=".08"/><circle cx="260" cy="620" r="320" fill="#000" opacity=".12"/><text x="960" y="330" font-size="220" text-anchor="middle" opacity=".55">${t?.glyph ?? ''}</text></svg>`;
  }
  const title = t?.title ?? '';
  const lines = wrap(title.toUpperCase(), 14);
  const text = lines.map((l, i) => `<tspan x="171" dy="${i ? 38 : 0}">${esc(l)}</tspan>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 342 513"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${b}"/><stop offset=".55" stop-color="${a}"/><stop offset="1" stop-color="#05060a"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/><circle cx="171" cy="190" r="120" fill="#fff" opacity=".12"/><text x="171" y="235" font-size="120" text-anchor="middle">${t?.glyph ?? ''}</text><text y="${430 - (lines.length - 1) * 19}" font-family="Georgia, serif" font-size="32" font-weight="700" letter-spacing="1" fill="#fff" text-anchor="middle">${text}</text><text x="171" y="490" font-family="sans-serif" font-size="14" letter-spacing="4" fill="#fff" opacity=".7" text-anchor="middle">${t?.year ?? ''}</text></svg>`;
}
