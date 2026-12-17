import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, formatAge, formatBytes, hasRole } from '../lib/api';
import { useAuth } from '../lib/auth';
import { t } from '../lib/i18n';
import type { MediaDetail } from '../pages/MediaDetail';
import { PosterPicker, useCreateSeriesCollection } from './Extras';
import { MetadataEditor } from './MetadataEditor';
import { Modal } from './Modal';
import { Alert } from './ui';
import { ReportProblem } from './ReportProblem';
import { WatchmaskButtons } from './WatchmaskLists';

interface Profile {
  id: number;
  name: string;
  qualities?: string[];
  cutoff?: string;
}

interface Lookup {
  monitored: {
    id: number;
    monitored: boolean;
    profileId?: number;
    wanted?: number;
    fileQuality?: string | null;
    seasons?: number[] | null;
    rootId?: string | null;
    maxSizeMb?: number | null;
    largerFiles?: boolean;
    autoSize?: boolean;
    autoQuality?: boolean;
    lowerQualityAt?: number | null;
    seriesType?: 'standard' | 'daily' | 'anime';
    keep?: boolean;
    defaultMaxSizeMb?: number | null;
    path?: string | null;
  } | null;
  /** The newest request for the title, declined ones included. */
  request: { id: number; status: string; requestedByName: string | null; reason: string | null } | null;
  /** Pending or approved requests: the seasons they cover between them, or 'all'. */
  openRequest: { seasons: number[] | 'all' } | null;
  /** An upgrade someone asked for that isn't done yet. */
  openUpgrade?: { status: string; requestedByName: string | null; mine: boolean } | null;
  /** Managers: the title's folder on disk and the root folder it's in. */
  folder?: string | null;
  folderRoot?: string;
}

interface ReleaseRow {
  guid: string;
  title: string;
  indexer: string;
  protocol: string;
  size: number;
  seeders: number | null;
  publishedAt: number | null;
  quality: string;
  languages: string[];
  accepted: boolean;
  rejections: string[];
  /** Size per movie or episode when over the size limit. */
  oversize: number | null;
  formatScore?: number;
  formats?: string[];
  /** The status of this release's download when it was already sent for this title. */
  grabbed: string | null;
}

/** How a sent release is doing, in a few words. */
const GRABBED_LABEL: Record<string, string> = {
  held: 'Waiting for confirmation',
  queued: 'Sent, queued',
  downloading: 'Downloading',
  paused: 'Paused',
  completed: 'Downloaded, importing',
  importing: 'Importing',
  imported: 'Downloaded',
  failed: 'Failed',
};

export interface RootFolder {
  id: string;
  name: string;
  kind: 'movie' | 'show';
  path: string;
}

export function useRootFolders(enabled: boolean) {
  return useQuery({ queryKey: ['root-folders'], queryFn: () => api<{ roots: RootFolder[]; destinations: { key: string; name: string; path: string }[] }>('/api/root-folders'), enabled });
}

/** Picks a root folder; renders nothing when there is only the main one. An empty value asks for a choice. */
export function RootPicker({ roots, value, onChange }: { roots: RootFolder[]; value: string; onChange: (id: string) => void }) {
  if (roots.length < 2) return null;
  return (
    <select className="input w-auto" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Folder">
      {!value && (
        <option value="" disabled>
          Choose a library…
        </option>
      )}
      {roots.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </select>
  );
}

/** What the "only lower qualities exist" choice sends. */
const LOWER_BODY = {
  never: { autoQuality: false },
  auto: { autoQuality: true, lowerQuality: false },
  now: { autoQuality: true, lowerQuality: true },
} as const;

/** Where a monitored title lives and how big a release may be. */
function FolderAndSize({ mon, kind, roots, onClose, onSaved }: { mon: NonNullable<Lookup['monitored']>; kind: 'movie' | 'show'; roots: RootFolder[]; onClose: () => void; onSaved: () => void }) {
  const [rootId, setRootId] = useState(mon.rootId ?? 'default');
  const [mode, setMode] = useState<'default' | 'double' | 'none' | 'custom'>(mon.maxSizeMb === null || mon.maxSizeMb === undefined ? (mon.largerFiles ? 'double' : 'default') : mon.maxSizeMb === 0 ? 'none' : 'custom');
  const [gb, setGb] = useState(mon.maxSizeMb ? String(Math.round((mon.maxSizeMb / 1024) * 10) / 10) : '');
  const [seriesType, setSeriesType] = useState(mon.seriesType ?? 'standard');
  const [keep, setKeep] = useState(Boolean(mon.keep));
  const [autoSize, setAutoSize] = useState(mon.autoSize ?? true);
  const lowerWas = mon.lowerQualityAt ? 'now' : (mon.autoQuality ?? true) ? 'auto' : 'never';
  const [lower, setLower] = useState<'never' | 'auto' | 'now'>(lowerWas);
  const [msg, setMsg] = useState<string | null>(null);
  const save = async () => {
    setMsg(null);
    try {
      const maxSizeMb = mode === 'default' || mode === 'double' ? null : mode === 'none' ? 0 : Math.round(Number(gb) * 1024);
      if (mode === 'custom' && !(maxSizeMb && maxSizeMb > 0)) throw new Error('Enter a size in GB');
      await api(`/api/monitored/${mon.id}`, { method: 'PATCH', body: { rootId, maxSizeMb, largerFiles: mode === 'double', keep, ...(autoSize !== (mon.autoSize ?? true) ? { autoSize } : {}), ...(lower !== lowerWas ? LOWER_BODY[lower] : {}), ...(kind === 'show' ? { seriesType } : {}) } });
      onSaved();
      onClose();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const per = kind === 'show' ? 'per episode' : 'for the movie';
  const limit = (mb: number) => `${Math.round((mb / 1024) * 10) / 10} GB`;
  const def = mon.defaultMaxSizeMb;
  return (
    <Modal title="Folder, size and more" onClose={onClose}>
      <div className="space-y-4">
        {msg && <Alert>{msg}</Alert>}
        {roots.length > 1 && (
          <label className="block">
            <span className="label">Folder</span>
            <RootPicker roots={roots} value={rootId} onChange={setRootId} />
            {mon.path && rootId !== (mon.rootId ?? 'default') && <span className="hint block">The whole folder moves there when you save, and Plex/Jellyfin are asked to rescan.</span>}
          </label>
        )}
        <fieldset className="space-y-1">
          <legend className="label">Largest release {per}</legend>
          {(
            [
              ['default', def ? `Use the default, ${limit(def)} (Settings → Media management)` : 'Use the default (Settings → Media management)'],
              ['double', def ? `Allow larger files: twice the default, ${limit(def * 2)}` : 'Allow larger files: twice the default'],
              ['none', 'No limit'],
              ['custom', 'Up to'],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className="flex items-center gap-2 text-sm">
              <input type="radio" name="size" checked={mode === v} onChange={() => setMode(v)} />
              {label}
              {v === 'custom' && (
                <>
                  <input className="input w-24" type="number" min={0.1} step={0.1} value={gb} onChange={(e) => (setGb(e.target.value), setMode('custom'))} aria-label="Size in GB" /> GB
                </>
              )}
            </label>
          ))}
          <p className="hint">Bigger releases are only grabbed when nothing smaller is found, and you get a warning when that happens.</p>
          <label className="flex items-center gap-2 pt-1 text-sm">
            <input type="checkbox" checked={autoSize} onChange={(e) => setAutoSize(e.target.checked)} />
            Raise this limit by itself when searches keep finding only bigger releases
          </label>
        </fieldset>
        <label className="block">
          <span className="label">When only lower qualities exist</span>
          <select className="input" value={lower} onChange={(e) => setLower(e.target.value as typeof lower)}>
            <option value="auto">Take the best of them once searches keep finding nothing better</option>
            <option value="now">Take the best of them now</option>
            <option value="never">Never: only the quality profile's qualities</option>
          </select>
          <span className="hint block">For titles that were never released in the profile's quality, like an old cartoon that only exists in 480p. A better copy still replaces the file when one turns up.</span>
        </label>
        {kind === 'show' && (
          <label className="block">
            <span className="label">Episode numbering</span>
            <select className="input" value={seriesType} onChange={(e) => setSeriesType(e.target.value as typeof seriesType)}>
              <option value="standard">Seasons and episodes (S01E05)</option>
              <option value="anime">Anime: counted from the first episode (Show - 112)</option>
              <option value="daily">Daily: by air date (Show 2025-03-14)</option>
            </select>
            <span className="hint block">Anime is also searched by its absolute number. Japanese animation is set to anime automatically.</span>
          </label>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep: never suggest or delete it to free up space
        </label>
        <button className="btn-primary" onClick={save}>
          Save
        </button>
      </div>
    </Modal>
  );
}

/** Moves a title's folder to another root folder, such as Movies → Kids Movies. */
function MoveFolder({ kind, tmdbId, folder, current, roots, onClose, onMoved }: { kind: 'movie' | 'show'; tmdbId: number; folder: string; current: string; roots: RootFolder[]; onClose: () => void; onMoved: (to: string) => void }) {
  const [rootId, setRootId] = useState(roots.find((r) => r.id !== current)?.id ?? current);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const move = async () => {
    setMsg(null);
    setBusy(true);
    try {
      await api(`/api/files/${kind}/${tmdbId}/move`, { body: { rootId } });
      onMoved(roots.find((r) => r.id === rootId)?.name ?? rootId);
      onClose();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Move to another folder" onClose={onClose}>
      <div className="space-y-4">
        {msg && <Alert>{msg}</Alert>}
        <p className="text-sm">
          Now in <span className="font-medium">{roots.find((r) => r.id === current)?.name ?? 'its folder'}</span>
          <span className="block break-all text-xs text-muted">{folder}</span>
        </p>
        <label className="block">
          <span className="label">Move to</span>
          <RootPicker roots={roots} value={rootId} onChange={setRootId} />
        </label>
        <p className="hint">The whole folder moves, and Plex/Jellyfin are asked to rescan. It shows up in the other library once they have.</p>
        <button className="btn-primary" disabled={busy || rootId === current} onClick={move}>
          {busy ? 'Moving…' : 'Move'}
        </button>
      </div>
    </Modal>
  );
}

function SeasonPicker({ seasons, value, onChange, requested = [] }: { seasons: MediaDetail['seasons']; value: number[]; onChange: (v: number[]) => void; requested?: number[] }) {
  const real = seasons.filter((s) => s.seasonNumber > 0);
  return (
    <div className="space-y-1">
      {real.map((s) => (
        <label key={s.seasonNumber} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            disabled={requested.includes(s.seasonNumber)}
            checked={value.includes(s.seasonNumber) || requested.includes(s.seasonNumber)}
            onChange={(e) => onChange(e.target.checked ? [...value, s.seasonNumber] : value.filter((x) => x !== s.seasonNumber))}
          />
          {s.name}{' '}
          <span className="text-xs text-muted">
            ({s.onServer}/{s.episodeCount} on server{requested.includes(s.seasonNumber) ? ', already requested' : ''})
          </span>
        </label>
      ))}
    </div>
  );
}

type ReleaseColumn = 'title' | 'quality' | 'size' | 'age' | 'peers';

/** Column sort for manual search. Null keeps the server's order (best first). Undated or peerless releases go last either way. */
function sortRows(rows: ReleaseRow[], sort: { by: ReleaseColumn; desc: boolean } | null): ReleaseRow[] {
  if (!sort) return rows;
  const value = (r: ReleaseRow): string | number | null =>
    sort.by === 'title' ? r.title.toLowerCase() : sort.by === 'quality' ? qualityOrder(r.quality) : sort.by === 'size' ? r.size : sort.by === 'age' ? (r.publishedAt === null ? null : -r.publishedAt) : r.seeders;
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const c = x < y ? -1 : x > y ? 1 : 0;
    return sort.desc ? -c : c;
  });
}

/** Rough rank of a quality name ("WEBDL-1080p") by its resolution, for sorting. */
function qualityOrder(q: string): number {
  const res = /(\d{3,4})p/.exec(q)?.[1];
  return (res ? Number(res) : 0) + (/remux/i.test(q) ? 2 : /bluray/i.test(q) ? 1 : 0);
}

/** A column header that sorts the table: first click sorts one way, the second the other, the third goes back to best first. */
function SortHeader({ label, col, sort, onSort, first = 'asc' }: { label: string; col: ReleaseColumn; sort: { by: ReleaseColumn; desc: boolean } | null; onSort: (s: { by: ReleaseColumn; desc: boolean } | null) => void; first?: 'asc' | 'desc' }) {
  const active = sort?.by === col;
  const startDesc = first === 'desc';
  const next = () => onSort(!active ? { by: col, desc: startDesc } : sort.desc === startDesc ? { by: col, desc: !startDesc } : null);
  return (
    <th className="p-2" aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button className={`flex items-center gap-1 hover:text-text ${active ? 'text-text' : ''}`} onClick={next}>
        {label}
        <span aria-hidden className={active ? '' : 'opacity-40'}>
          {active ? (sort.desc ? '▼' : '▲') : '↕'}
        </span>
      </button>
    </th>
  );
}

/** Marks a release that was sent for this title: just now from this list, or earlier. */
function GrabbedNote({ now, before }: { now?: { status: string; error?: string }; before: string | null }) {
  if (now?.status === 'error') return <div className="text-xs text-danger">Couldn't send it: {now.error}</div>;
  if (now?.status === 'sending') return <div className="text-xs text-muted">Sending…</div>;
  if (now?.status === 'queued') return <div className="text-xs font-medium text-success">✓ Sent to the download client. Follow it on Downloads.</div>;
  if (!before) return null;
  return <div className={`text-xs font-medium ${before === 'failed' ? 'text-danger' : 'text-success'}`}>{before === 'failed' ? '✕' : '✓'} Grabbed before: {GRABBED_LABEL[before] ?? before}</div>;
}

export function ManualSearch({ monitoredId, onClose, initialSeason, episode }: { monitoredId: number; onClose: () => void; initialSeason?: number; episode?: number }) {
  const [season, setSeason] = useState<string>(initialSeason !== undefined ? String(initialSeason) : '');
  const params = new URLSearchParams();
  if (season) params.set('season', season);
  if (season && episode !== undefined) params.set('episode', String(episode));
  const qs = params.size ? `?${params}` : '';
  const res = useQuery({ queryKey: ['releases', monitoredId, season, episode], queryFn: () => api<{ releases: ReleaseRow[]; errors: string[] }>(`/api/monitored/${monitoredId}/releases${qs}`) });
  const [sort, setSort] = useState<{ by: ReleaseColumn; desc: boolean } | null>(null);
  const header = (label: string, col: ReleaseColumn, first?: 'asc' | 'desc') => <SortHeader label={label} col={col} sort={sort} onSort={setSort} first={first} />;
  // Grabs made here are marked on their own row, not in a message at the top.
  const [sentNow, setSentNow] = useState<Record<string, { status: string; error?: string }>>({});
  const grab = async (r: ReleaseRow) => {
    if (r.oversize !== null && !confirm(`"${r.title}" is ${formatBytes(r.size)}, over the size limit. Download it anyway?`)) return;
    setSentNow((s) => ({ ...s, [r.guid]: { status: 'sending' } }));
    try {
      await api(`/api/monitored/${monitoredId}/grab`, { body: { guid: r.guid } });
      setSentNow((s) => ({ ...s, [r.guid]: { status: 'queued' } }));
    } catch (e) {
      setSentNow((s) => ({ ...s, [r.guid]: { status: 'error', error: (e as Error).message } }));
    }
  };
  return (
    <Modal title={episode !== undefined ? `Manual search: S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : 'Manual search'} onClose={onClose} wide>
      <div className="mb-3 flex items-center gap-2">
        <label className="text-sm text-muted">
          Season{' '}
          <input className="input inline-block w-20" type="number" min={0} value={season} onChange={(e) => setSeason(e.target.value)} placeholder="all" />
        </label>
      </div>
      {res.isLoading && <p className="text-muted">Searching indexers…</p>}
      {res.data?.errors.map((e) => (
        <Alert key={e}>{e}</Alert>
      ))}
      <div className="max-h-[60vh] overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-surface text-left text-muted">
            <tr>
              {header('Release', 'title')}
              {header('Quality', 'quality', 'desc')}
              {header('Size', 'size', 'desc')}
              {header('Age', 'age')}
              {header('Peers', 'peers', 'desc')}
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {sortRows(res.data?.releases ?? [], sort).map((r) => (
              <tr key={r.guid} className="border-t border-border align-top">
                <td className="p-2">
                  <div className="break-all">{r.title}</div>
                  <div className="text-xs text-muted">
                    {r.indexer} · {r.protocol} · {r.languages.join(', ')}
                  </div>
                  {!!r.formats?.length && (
                    <div className="text-xs text-muted">
                      {r.formats.join(' · ')} {r.formatScore ? `(${r.formatScore > 0 ? '+' : ''}${r.formatScore})` : ''}
                    </div>
                  )}
                  {!r.accepted && <div className="text-xs text-danger">{r.rejections.join('; ')}</div>}
                  {r.oversize !== null && <div className="text-xs text-warning">Over the size limit ({formatBytes(r.oversize)}{season ? ' per episode' : ''})</div>}
                  <GrabbedNote now={sentNow[r.guid]} before={r.grabbed} />
                </td>
                <td className="whitespace-nowrap p-2">{r.quality}</td>
                <td className="whitespace-nowrap p-2">{formatBytes(r.size)}</td>
                <td className="whitespace-nowrap p-2" title={r.publishedAt ? new Date(r.publishedAt).toLocaleString() : undefined}>
                  {r.publishedAt ? (
                    <>
                      {formatAge(r.publishedAt)}
                      <div className="text-xs text-muted">{new Date(r.publishedAt).toLocaleDateString()}</div>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="p-2">{r.seeders ?? '—'}</td>
                <td className="p-2">
                  <button className={r.accepted && !r.grabbed && !sentNow[r.guid] ? 'btn-primary' : 'btn-secondary'} disabled={sentNow[r.guid]?.status === 'sending' || sentNow[r.guid]?.status === 'queued'} onClick={() => grab(r)}>
                    {sentNow[r.guid]?.status === 'queued' ? 'Sent' : r.grabbed && r.grabbed !== 'failed' ? 'Grab again' : 'Grab'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {res.data && !res.data.releases.length && <p className="p-2 text-muted">No releases found.</p>}
      </div>
    </Modal>
  );
}

interface QuotaPart {
  limit: number;
  used: number;
  remaining: number | null;
}

interface RequestQuota {
  days: number;
  movies: QuotaPart;
  seasons: QuotaPart;
  exempt: boolean;
  canRequest4k: boolean;
}

interface StreamingHit {
  providers: { id: number; name: string; logoPath: string | null }[];
  region: string;
  link: string | null;
}

/** "3 of 5 movie requests left this week", when there's a limit. */
function QuotaLine({ quota, kind }: { quota: RequestQuota; kind: 'movie' | 'show' }) {
  const part = kind === 'movie' ? quota.movies : quota.seasons;
  if (quota.exempt || !part.limit) return null;
  const vars = { left: part.remaining ?? 0, limit: part.limit, days: quota.days };
  const text =
    kind === 'movie'
      ? quota.days === 7 ? t('{left} of {limit} movie requests left this week.', vars) : t('{left} of {limit} movie requests left in {days} days.', vars)
      : quota.days === 7 ? t('{left} of {limit} season requests left this week.', vars) : t('{left} of {limit} season requests left in {days} days.', vars);
  return <p className={`mt-3 text-xs ${part.remaining ? 'text-muted' : 'text-danger'}`}>{text}</p>;
}

const REQUEST_STATUS: Record<string, string> = { pending: 'Waiting for approval', approved: 'Approved', available: 'Available', declined: 'Declined' };

/** "Streaming on Netflix", with the services' logos. */
function StreamingNote({ hit }: { hit: StreamingHit }) {
  return (
    <span className="flex items-center gap-1.5 self-center text-sm text-muted">
      {hit.providers.slice(0, 3).map((p) => p.logoPath && <img key={p.id} src={`https://image.tmdb.org/t/p/w45${p.logoPath}`} alt="" className="h-5 w-5 rounded" />)}
      {t('Streaming on {services}', { services: hit.providers.map((p) => p.name).join(', ') })}
    </span>
  );
}

/**
 * The quality a new title is downloaded in. Empty means the default profile for the kind (Settings → Downloading),
 * which a manager can still change when approving. 4K profiles only show for people allowed to ask for 4K.
 */
export function QualityPicker({ kind, value, onChange }: { kind: 'movie' | 'show'; value: number | ''; onChange: (id: number | '') => void }) {
  const profiles = useQuery({ queryKey: ['profiles'], queryFn: () => api<Profile[]>('/api/profiles') });
  const defaults = useQuery({ queryKey: ['profile-defaults'], queryFn: () => api<{ movie: number; show: number }>('/api/profiles/defaults') });
  const quota = useQuery({ queryKey: ['request-quota'], queryFn: () => api<RequestQuota>('/api/requests/quota') });
  const { me } = useAuth();
  const all4k = hasRole(me, 'manager') || !!quota.data?.canRequest4k;
  const list = (profiles.data ?? []).filter((p) => all4k || !p.qualities?.some((q) => q.endsWith('2160p')));
  const fallback = profiles.data?.find((p) => p.id === defaults.data?.[kind])?.name;
  return (
    <label className="block">
      <span className="label">{t('Quality')}</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')} aria-label={t('Quality wanted')}>
        <option value="">{fallback ? t('Default ({name})', { name: fallback }) : t('Default')}</option>
        {list
          .filter((p) => p.id !== defaults.data?.[kind])
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
      </select>
    </label>
  );
}

/** Asks which quality a new title is downloaded in and, with several library folders, which one it goes in. */
export function AddOptions({
  title,
  kind,
  action,
  roots,
  onClose,
  onChosen,
}: {
  title: string;
  kind: 'movie' | 'show';
  action: string;
  roots: RootFolder[];
  onClose: () => void;
  onChosen: (o: { rootId?: string; profileId?: number }) => void;
}) {
  const [rootId, setRootId] = useState('');
  const [profileId, setProfileId] = useState<number | ''>('');
  const needsRoot = roots.length > 1;
  return (
    <Modal title={t('{action} {title}', { action, title })} onClose={onClose}>
      <div className="space-y-3">
        <QualityPicker kind={kind} value={profileId} onChange={setProfileId} />
        {needsRoot && (
          <fieldset className="space-y-2">
            <legend className="label">{t('Library')}</legend>
            {roots.map((r) => (
              <label key={r.id} className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 hover:bg-surface-2">
                <input type="radio" name="root" checked={rootId === r.id} onChange={() => setRootId(r.id)} />
                <span className="font-medium">{r.name}</span>
                <span className="truncate text-xs text-muted">{r.path}</span>
              </label>
            ))}
          </fieldset>
        )}
      </div>
      <button className="btn-primary mt-4" disabled={needsRoot && !rootId} onClick={() => onChosen({ ...(rootId ? { rootId } : {}), ...(profileId ? { profileId } : {}) })}>
        {action}
      </button>
    </Modal>
  );
}

/** A user's ask for a better copy of something on the server, in a quality profile they pick. */
function RequestUpgrade({ m, profiles, onClose, onSent }: { m: MediaDetail; profiles: Profile[]; onClose: () => void; onSent: (r: unknown) => void }) {
  const [profileId, setProfileId] = useState<number | ''>('');
  const onServerSeasons = m.seasons.filter((s) => s.seasonNumber > 0 && s.onServer > 0);
  const [seasons, setSeasons] = useState<number[]>(onServerSeasons.map((s) => s.seasonNumber));
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setError(null);
    setBusy(true);
    try {
      const body = { kind: m.kind, tmdbId: m.tmdbId, upgrade: true, ...(profileId ? { profileId } : {}), ...(m.kind === 'show' ? { seasons } : {}), note: note.trim() || undefined };
      onSent(await api('/api/requests', { body }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const current = m.availability.resolution;
  return (
    <Modal title={t('Request a better copy of {title}', { title: m.title })} onClose={onClose}>
      <div className="space-y-3">
        {error && <Alert>{error}</Alert>}
        <p className="text-sm text-muted">
          {current ? `${t("It's on the server in {quality}.", { quality: current })} ` : ''}
          {t('A manager approves it, then a better release replaces the file.')}
        </p>
        <label className="block">
          <span className="label">{t('Quality')}</span>
          <select className="input" value={profileId} onChange={(e) => setProfileId(e.target.value ? Number(e.target.value) : '')} aria-label={t('Quality wanted')}>
            <option value="">{t('Let the manager choose')}</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {m.kind === 'show' && onServerSeasons.length > 0 && (
          <fieldset className="space-y-1">
            <legend className="label">{t('Seasons')}</legend>
            {onServerSeasons.map((s) => (
              <label key={s.seasonNumber} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={seasons.includes(s.seasonNumber)} onChange={(e) => setSeasons(e.target.checked ? [...seasons, s.seasonNumber] : seasons.filter((x) => x !== s.seasonNumber))} />
                {s.name}
              </label>
            ))}
          </fieldset>
        )}
        <label className="block">
          <span className="label">{t('Note for the manager (optional)')}</span>
          <input className="input" maxLength={300} value={note} placeholder={t("Like: it's blurry, or the sound is out of sync")} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button className="btn-primary" disabled={busy || (m.kind === 'show' && onServerSeasons.length > 0 && !seasons.length)} onClick={send}>
          {t(busy ? 'Sending…' : 'Request upgrade')}
        </button>
      </div>
    </Modal>
  );
}

export function MediaActions({ m }: { m: MediaDetail }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const isManager = hasRole(me, 'manager');
  // Kept 30 s: a page of posters remounting (or a tab refocusing) shouldn't ask again for each one. Live updates still refetch it when something changes.
  const lookup = useQuery({ queryKey: ['lookup', m.kind, m.tmdbId], queryFn: () => api<Lookup>(`/api/monitored/lookup/${m.kind}/${m.tmdbId}`), staleTime: 30_000 });
  const profiles = useQuery({ queryKey: ['profiles'], queryFn: () => api<Profile[]>('/api/profiles') });
  const [askingUpgrade, setAskingUpgrade] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [seasons, setSeasons] = useState<number[] | null>(null);
  const [fourK, setFourK] = useState(false);
  const [profileId, setProfileId] = useState<number | ''>('');
  const [note, setNote] = useState('');
  const quota = useQuery({ queryKey: ['request-quota'], queryFn: () => api<RequestQuota>('/api/requests/quota') });
  const streaming = useQuery({ queryKey: ['streaming', m.kind, m.tmdbId], queryFn: () => api<{ mode: string; hit: StreamingHit | null }>(`/api/requests/streaming/${m.kind}/${m.tmdbId}`), staleTime: 60 * 60 * 1000 });
  const [manual, setManual] = useState(false);
  const [posters, setPosters] = useState(false);
  const [editing, setEditing] = useState(false);
  const [folderSize, setFolderSize] = useState(false);
  const [moving, setMoving] = useState(false);
  const rootQuery = useRootFolders(isManager);
  const roots = rootQuery.data?.roots.filter((r) => r.kind === m.kind) ?? [];
  // Empty until chosen: with several library folders, a manager is asked which one (unless it's already on disk in one).
  const [rootId, setRootId] = useState('');
  // Monitor only: asks for the quality (and library) first.
  const [asking, setAsking] = useState(false);
  const createSeries = useCreateSeriesCollection();
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['lookup', m.kind, m.tmdbId] });

  const run = async (fn: () => Promise<unknown>, success: string | ((result: unknown) => string)) => {
    setMsg(null);
    try {
      const result = await fn();
      setMsg({ kind: 'success', text: typeof success === 'string' ? success : success(result) });
      await refresh();
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message });
    }
  };

  // A user an admin trusts with this kind gets an approved request straight away.
  const requested = (r: unknown) => {
    const row = r as { status?: string; following?: boolean } | null;
    if (row?.following) return t("Someone already asked for this, so you've been added to their request. You'll hear when it's ready.");
    return t(row?.status === 'approved' ? 'Added and searching.' : 'Requested. A manager will review it.');
  };
  const hit = streaming.data?.hit ?? null;
  const blocked = !isManager && streaming.data?.mode === 'block' && !!hit;
  const mon = lookup.data?.monitored;
  const req = lookup.data?.request;
  const fullyAvailable = m.availability.status === 'on_server';
  // Something is there to upgrade: on a media server (even partly), or a file Cinemask imported.
  const onServer = fullyAvailable || m.availability.status === 'partial' || !!mon?.fileQuality || (m.kind === 'show' && m.seasons.some((s) => s.onServer > 0));
  const upgradeAsk = lookup.data?.openUpgrade ?? null;
  const open = lookup.data?.openRequest ?? null;
  const requestedSeasons = open && open.seasons !== 'all' ? open.seasons : [];
  // Seasons someone could still ask for: not all on a server yet, and not already asked for.
  const missingSeasons = m.seasons
    .filter((s) => s.seasonNumber > 0 && (s.onServer < s.episodeCount || s.episodeCount === 0) && !requestedSeasons.includes(s.seasonNumber))
    .map((s) => s.seasonNumber);
  const picked = seasons ?? missingSeasons;
  const canRequest =
    m.kind === 'movie' ? !open && !fullyAvailable : m.seasons.length ? open?.seasons !== 'all' && missingSeasons.length > 0 : !open;
  const chosenRoot = rootId || lookup.data?.folderRoot || (roots.length > 1 ? '' : 'default');
  const monitorOnly = (root: string, profile?: number) =>
    run(() => api('/api/monitored', { body: { kind: m.kind, tmdbId: m.tmdbId, search: false, rootId: root, ...(profile ? { profileId: profile } : {}) } }), fullyAvailable ? 'Monitoring. Better releases will replace the file when the profile allows an upgrade.' : 'Monitoring. Nothing was searched now; new releases and the regular missing search will download it.');

  return (
    <>
      {/* Users can ask for a title even when it's already monitored but not on the server yet. */}
      {(!mon || !isManager) && canRequest && (
        <>
          <button
            className="btn-primary"
            disabled={blocked}
            title={blocked ? t("On {services}, so it can't be requested", { services: hit!.providers.map((p) => p.name).join(', ') }) : undefined}
            onClick={() => (setSeasons(null), setFourK(false), setProfileId(''), setNote(''), setRequesting(true))}
          >
            {t(isManager ? 'Download' : open || req?.status === 'available' ? 'Request more seasons' : 'Request')}
          </button>
        </>
      )}
      {!mon && isManager && (
        <button
          className="btn-secondary"
          title="Adds it to monitoring without searching now. Search, upgrades and the missing-file search take it from there."
          onClick={() => setAsking(true)}
        >
          {fullyAvailable ? 'Monitor for upgrades' : 'Monitor only'}
        </button>
      )}
      {!isManager && onServer && !upgradeAsk && (
        <button className="btn-secondary" title={t('Ask a manager for a better copy, such as 1080p instead of SD')} onClick={() => setAskingUpgrade(true)}>
          {t('Request upgrade')}
        </button>
      )}
      {!isManager && upgradeAsk && (
        <span className="self-center text-sm text-muted">
          {t(upgradeAsk.status === 'pending' ? 'Upgrade requested' : 'Upgrade on its way')}
          {upgradeAsk.requestedByName && !upgradeAsk.mine ? ` ${t('by {name}', { name: upgradeAsk.requestedByName })}` : ''}
        </span>
      )}
      {isManager && upgradeAsk?.status === 'pending' && <span className="self-center text-sm text-muted">Upgrade requested by {upgradeAsk.requestedByName}</span>}
      {hit && <StreamingNote hit={hit} />}
      {req && req.status !== 'declined' && (!mon || !isManager) && <span className="self-center text-sm text-muted">{t('Requested by {name}', { name: req.requestedByName ?? '' })} · {t(REQUEST_STATUS[req.status] ?? req.status)}</span>}
      {req?.status === 'declined' && !open && <span className="self-center text-sm text-danger">{t('Request declined')}{req.reason ? `: ${req.reason}` : ''}</span>}
      {mon && isManager && 'profileId' in mon && (
        <>
          <select
            className="input w-auto"
            value={mon.profileId}
            aria-label="Quality profile"
            onChange={async (e) => {
              const res = await api<{ upgradeCandidates: number }>(`/api/monitored/${mon.id}`, { method: 'PATCH', body: { profileId: Number(e.target.value) } });
              await refresh();
              // Ask before searching; if nothing better turns up, nothing changes.
              if (res.upgradeCandidates > 0 && confirm(`${res.upgradeCandidates} file(s) could be upgraded under this profile. Search for better releases now?`)) {
                await run(() => api<{ message: string }>(`/api/monitored/${mon.id}/upgrade`, { body: {} }), (r) => (r as { message: string }).message);
              }
            }}
          >
            {profiles.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button className="btn-secondary" onClick={() => run(() => api<{ message: string }>(`/api/monitored/${mon.id}/search`, { body: {} }), (r) => (r as { message: string }).message)}>
            Search now
          </button>
          {onServer && (
            <button
              className="btn-secondary"
              title="Finds a better release for the quality profile picked here and replaces the file on disk when it's downloaded"
              onClick={() => run(() => api<{ message: string }>(`/api/monitored/${mon.id}/upgrade`, { body: {} }), (r) => (r as { message: string }).message)}
            >
              Upgrade
            </button>
          )}
          <button className="btn-secondary" onClick={() => setManual(true)}>
            Manual search
          </button>
          <button className="btn-secondary" onClick={() => run(() => api(`/api/monitored/${mon.id}`, { method: 'PATCH', body: { monitored: !mon.monitored } }), mon.monitored ? 'Stopped monitoring.' : 'Monitoring.')}>
            {mon.monitored ? 'Unmonitor' : 'Monitor'}
          </button>
          <button className="btn-secondary" onClick={() => setFolderSize(true)}>
            {roots.length > 1 ? 'Folder, size and more' : 'Size and more'}
            {'largerFiles' in mon && mon.largerFiles && !mon.maxSizeMb && mon.maxSizeMb !== 0 ? ' (2×)' : ''}
          </button>
        </>
      )}
      {/* Monitored titles change folder under "Folder, size and more"; this is for the ones Cinemask only found on disk. */}
      {isManager && !(mon && 'profileId' in mon) && roots.length > 1 && lookup.data?.folder && (
        <button className="btn-secondary" onClick={() => setMoving(true)}>
          Move to folder
        </button>
      )}
      {isManager && (
        <>
          <button className="btn-secondary" onClick={() => setPosters(true)}>
            Change poster
          </button>
          <button className="btn-secondary" title={t('Write your own summary or set a backdrop, kept through metadata refreshes')} onClick={() => setEditing(true)}>
            {t('Edit details')}
          </button>
        </>
      )}
      {isManager && <WatchmaskButtons m={m} />}
      {isManager && m.collection && (
        <button className="btn-secondary" onClick={() => run(() => createSeries(m.collection!), '')}>
          Add {m.collection.name} to your media servers
        </button>
      )}
      {(fullyAvailable || mon) && <ReportProblem m={m} />}
      {msg && msg.text && <Alert kind={msg.kind}>{msg.text}</Alert>}
      {posters && <PosterPicker kind={m.kind} tmdbId={m.tmdbId} onClose={() => setPosters(false)} />}
      {editing && <MetadataEditor base={`/api/media/${m.kind}/${m.tmdbId}/details`} title={m.title} withPoster={false} onClose={() => setEditing(false)} />}
      {requesting && (
        <Modal title={t('Request {title}', { title: m.title })} onClose={() => setRequesting(false)}>
          {m.kind === 'show' && (
            <>
              <p className="mb-3 text-sm text-muted">{t('Pick the seasons you want.')}</p>
              <SeasonPicker seasons={m.seasons} value={picked} onChange={setSeasons} requested={requestedSeasons} />
            </>
          )}
          {hit && (
            <p className="mt-3 rounded-md border border-border bg-surface-2 p-2 text-sm">
              {t('Already on {services}. You may not need to request it.', { services: hit.providers.map((p) => p.name).join(', ') })}
            </p>
          )}
          {!fourK && (
            <div className="mt-3">
              <QualityPicker kind={m.kind} value={profileId} onChange={setProfileId} />
            </div>
          )}
          {isManager && roots.length > 1 && (
            <label className="mt-3 block">
              <span className="label">Library</span>
              <RootPicker roots={roots} value={chosenRoot} onChange={setRootId} />
            </label>
          )}
          {!isManager && quota.data?.canRequest4k && (
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={fourK} onChange={(e) => (setFourK(e.target.checked), setProfileId(''))} /> {t('Request in 4K')}
            </label>
          )}
          {!isManager && (
            <label className="mt-3 block">
              <span className="label">{t('Note for the manager (optional)')}</span>
              <input className="input" maxLength={300} value={note} placeholder={t('Like: the 2005 one, not the remake')} onChange={(e) => setNote(e.target.value)} />
            </label>
          )}
          {quota.data && <QuotaLine quota={quota.data} kind={m.kind} />}
          <button
            className="btn-primary mt-4"
            disabled={(m.kind === 'show' && !picked.length) || (isManager && !chosenRoot)}
            onClick={async () => {
              const body = {
                kind: m.kind,
                tmdbId: m.tmdbId,
                ...(m.kind === 'show' ? { seasons: picked } : {}),
                ...(profileId ? { profileId } : {}),
                ...(isManager ? { rootId: chosenRoot } : { fourK, note: note.trim() || undefined }),
              };
              await run(() => api('/api/requests', { body }), requested);
              await qc.invalidateQueries({ queryKey: ['request-quota'] });
              setRequesting(false);
            }}
          >
            {isManager
              ? t('Download')
              : m.kind === 'show'
                ? picked.length === 1
                  ? t('Request 1 season')
                  : t('Request {n} seasons', { n: picked.length })
                : t('Request')}
            {isManager && m.kind === 'show' ? ` (${picked.length})` : ''}
            {fourK ? ` · 4K` : ''}
          </button>
        </Modal>
      )}
      {moving && lookup.data?.folder && (
        <MoveFolder kind={m.kind} tmdbId={m.tmdbId} folder={lookup.data.folder} current={lookup.data.folderRoot ?? 'default'} roots={roots} onClose={() => setMoving(false)} onMoved={(to) => (refresh(), setMsg({ kind: 'success', text: `Moved to ${to}.` }))} />
      )}
      {asking && (
        <AddOptions
          title={m.title}
          kind={m.kind}
          action={t('Monitor')}
          roots={chosenRoot ? [] : roots}
          onClose={() => setAsking(false)}
          onChosen={(o) => {
            setAsking(false);
            const root = o.rootId ?? chosenRoot;
            setRootId(root);
            void monitorOnly(root, o.profileId);
          }}
        />
      )}
      {askingUpgrade && (
        <RequestUpgrade
          m={m}
          profiles={(profiles.data ?? []).filter((p) => quota.data?.canRequest4k || !p.qualities?.some((q) => q.endsWith('2160p')))}
          onClose={() => setAskingUpgrade(false)}
          onSent={async (r) => {
            setAskingUpgrade(false);
            const row = r as { following?: boolean } | null;
            setMsg({ kind: 'success', text: row?.following ? "Someone already asked for an upgrade, so you've been added to their request." : 'Upgrade requested. A manager will review it.' });
            await refresh();
            await qc.invalidateQueries({ queryKey: ['request-quota'] });
          }}
        />
      )}
      {manual && mon && <ManualSearch monitoredId={mon.id} onClose={() => setManual(false)} />}
      {folderSize && mon && <FolderAndSize mon={mon} kind={m.kind} roots={roots} onClose={() => setFolderSize(false)} onSaved={() => (refresh(), setMsg({ kind: 'success', text: 'Saved.' }))} />}
    </>
  );
}
