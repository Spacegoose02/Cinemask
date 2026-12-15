import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert, LoadError } from '../components/ui';
import { api } from '../lib/api';
import { poster } from '../lib/media';

type NoticeType = 'oversize' | 'held' | 'size_raised' | 'quality_lowered' | 'rejected' | 'failed' | 'stalled' | 'review' | 'not_found' | 'partial_season' | 'collection_gap';
type NoticeAction = 'grab_anyway' | 'raise_limit' | 'undo_raise' | 'allow_lower' | 'undo_lower' | 'search' | 'confirm' | 'remove' | 'retry_import' | 'review' | 'get_missing' | 'manual';

export interface Notice {
  key: string;
  fingerprint: string;
  type: NoticeType;
  severity: 'action' | 'warning' | 'info';
  title: string;
  scope: string | null;
  message: string;
  at: number;
  link: string | null;
  posterPath: string | null;
  monitoredId: number | null;
  kind: 'movie' | 'show' | null;
  tmdbId: number | null;
  episodes: { season: number; episode: number }[] | null;
  downloadId: number | null;
  collectionId: number | null;
  sizes: { smallest: number; limit: number | null } | null;
  limitMb: number | null;
  actions: NoticeAction[];
  dismissed: boolean;
}

const LABEL: Record<NoticeType, string> = {
  oversize: 'Too big',
  held: 'Waiting for you',
  size_raised: 'Limit raised',
  quality_lowered: 'Lower quality',
  rejected: 'Rejected',
  failed: 'Failed',
  stalled: 'Stalled',
  review: 'Needs review',
  not_found: 'Not found',
  partial_season: 'Season gap',
  collection_gap: 'Collection gap',
};

/** The filter chips, and which notice types each one shows. */
const FILTERS: { id: string; label: string; types: NoticeType[] | null }[] = [
  { id: 'all', label: 'All', types: null },
  { id: 'size', label: 'Size limits', types: ['oversize', 'held', 'size_raised'] },
  { id: 'search', label: 'Search results', types: ['rejected', 'not_found', 'quality_lowered'] },
  { id: 'downloads', label: 'Downloads', types: ['failed', 'stalled', 'review', 'held'] },
  { id: 'gaps', label: 'Seasons and collections', types: ['partial_season', 'collection_gap'] },
];

const MB = 1024 ** 2;
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '')} GB`;
/** The smallest limit that fits a release, rounded up to the next 0.5 GB, the way the server does it. */
const fitMb = (bytes: number) => Math.ceil(bytes / MB / 512) * 512;
const ago = (ms: number) => {
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};

/** What a search for a notice covers: its one episode, its one season, or everything missing. */
function scopeOf(n: Notice): Record<string, unknown> {
  const eps = n.episodes ?? [];
  if (!eps.length) return n.kind === 'show' ? { missingOnly: true } : {};
  const seasons = new Set(eps.map((e) => e.season));
  if (eps.length === 1) return { season: eps[0]!.season, episode: eps[0]!.episode };
  if (seasons.size === 1) return { season: eps[0]!.season, missingOnly: true };
  return { missingOnly: true };
}

const SEVERITY_DOT = { action: 'bg-danger', warning: 'bg-warning', info: 'bg-muted' } as const;

function NoticeCard({ n, run, busy }: { n: Notice; run: (n: Notice, action: NoticeAction | 'dismiss' | 'restore') => void; busy: boolean }) {
  const src = poster(n.posterPath, 'w185');
  const btn = (action: NoticeAction | 'dismiss' | 'restore', label: string, primary = false) => (
    <button key={action} className={`${primary ? 'btn-primary' : 'btn-secondary'} text-xs disabled:opacity-50`} disabled={busy} onClick={() => run(n, action)}>
      {label}
    </button>
  );
  const buttons = n.actions.map((a) => {
    switch (a) {
      case 'grab_anyway':
        return btn(a, 'Grab anyway', true);
      case 'raise_limit':
        return n.sizes ? btn(a, `Raise limit to ${gb(fitMb(n.sizes.smallest) * MB)}${n.kind === 'show' ? ' for this show' : ''}`) : null;
      case 'undo_raise':
      case 'undo_lower':
        return btn(a, 'Undo');
      case 'allow_lower':
        return btn(a, 'Take the best available', true);
      case 'search':
        return btn(a, n.type === 'partial_season' ? 'Search missing' : 'Search again', n.type === 'failed' || n.type === 'stalled');
      case 'confirm':
        return btn(a, 'Download it', true);
      case 'remove':
        return btn(a, 'Remove');
      case 'retry_import':
        return btn(a, 'Import again');
      case 'get_missing':
        return btn(a, 'Get missing movies', true);
      case 'review':
        return (
          <Link key={a} to="/downloads?tab=import" className="btn-primary text-xs">
            Review files
          </Link>
        );
      case 'manual':
        return n.link ? (
          <Link key={a} to={n.link} className="btn-secondary text-xs">
            See releases
          </Link>
        ) : null;
      default:
        return null;
    }
  });
  return (
    <li className={`card flex gap-3 p-3 ${n.dismissed ? 'opacity-60' : ''}`}>
      <div className="hidden aspect-[2/3] w-12 shrink-0 self-start overflow-hidden rounded border border-border bg-surface-2 sm:block">
        {src && <img src={src} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
          <span className={`h-2 w-2 rounded-full ${SEVERITY_DOT[n.severity]}`} aria-hidden="true" />
          <span className="font-medium text-text">{LABEL[n.type]}</span>
          <span>· {ago(n.at)}</span>
        </div>
        <div className="font-medium">
          {n.link ? (
            <Link to={n.link} className="hover:text-accent">
              {n.title}
            </Link>
          ) : (
            n.title
          )}
          {n.scope && <span className="text-muted"> · {n.scope}</span>}
        </div>
        <p className="text-sm text-muted">{n.message}</p>
        <div className="flex flex-wrap gap-2 pt-1">
          {buttons}
          {n.dismissed ? btn('restore', 'Bring back') : btn('dismiss', 'Dismiss')}
        </div>
      </div>
    </li>
  );
}

/**
 * The notification center: everything standing between the household and full seasons and complete
 * collections, with a button to fix each one where there is one.
 */
export function NoticesPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const filter = FILTERS.find((f) => f.id === params.get('show')) ?? FILTERS[0]!;
  const [showDismissed, setShowDismissed] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const list = useQuery({ queryKey: ['notices'], queryFn: () => api<{ notices: Notice[] }>('/api/notices') });

  const all = list.data?.notices ?? [];
  const shown = all.filter((n) => (showDismissed || !n.dismissed) && (!filter.types || filter.types.includes(n.type)));
  const dismissedCount = all.filter((n) => n.dismissed).length;
  const countFor = (types: NoticeType[] | null) => all.filter((n) => !n.dismissed && (!types || types.includes(n.type))).length;

  const run = async (n: Notice, action: NoticeAction | 'dismiss' | 'restore') => {
    setBusy((b) => new Set(b).add(n.key));
    setMsg(null);
    try {
      let text: string | null = null;
      const search = async (extra: Record<string, unknown> = {}) => (await api<{ message: string }>(`/api/monitored/${n.monitoredId}/search`, { body: { ...scopeOf(n), ...extra } })).message;
      switch (action) {
        case 'grab_anyway':
          text = await search({ allowOversize: true });
          break;
        case 'raise_limit':
          await api(`/api/monitored/${n.monitoredId}`, { method: 'PATCH', body: { maxSizeMb: fitMb(n.sizes!.smallest) } });
          text = await search();
          break;
        case 'undo_raise':
          await api(`/api/notices/undo-size-raise/${n.monitoredId}`, { method: 'POST' });
          text = `${n.title} is back to its old size limit and won't be raised by itself again.`;
          break;
        case 'allow_lower':
          await api(`/api/monitored/${n.monitoredId}`, { method: 'PATCH', body: { lowerQuality: true } });
          text = await search();
          break;
        case 'undo_lower':
          await api(`/api/notices/undo-lower-quality/${n.monitoredId}`, { method: 'POST' });
          text = `${n.title} takes only its profile's qualities again, and won't switch to lower ones by itself.`;
          break;
        case 'search':
          text = await search();
          break;
        case 'confirm':
          await api(`/api/downloads/${n.downloadId}/confirm`, { method: 'POST' });
          text = 'Sent to the download client.';
          break;
        case 'remove':
          await api(`/api/downloads/${n.downloadId}`, { method: 'DELETE' });
          break;
        case 'retry_import':
          await api(`/api/downloads/${n.downloadId}/retry-import`, { method: 'POST' });
          text = 'It will be imported again in a minute.';
          break;
        case 'get_missing': {
          const r = await api<{ added: number }>(`/api/collections/${n.collectionId}/download-missing`, { method: 'POST' });
          text = r.added ? `Monitoring and searching for ${r.added} movie${r.added === 1 ? '' : 's'}.` : 'Nothing new to search for.';
          break;
        }
        case 'dismiss':
          await api('/api/notices/dismiss', { body: { key: n.key } });
          break;
        case 'restore':
          await api('/api/notices/restore', { body: { key: n.key } });
          break;
      }
      if (text) setMsg({ kind: 'success', text });
    } catch (err) {
      setMsg({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        next.delete(n.key);
        return next;
      });
      void qc.invalidateQueries({ queryKey: ['notices'] });
      void qc.invalidateQueries({ queryKey: ['notice-count'] });
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Notifications</h1>
        <p className="text-sm text-muted">What's keeping seasons and collections from being complete, and a quick way to fix each one.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => {
          const n = countFor(f.types);
          return (
            <button
              key={f.id}
              className={`rounded-full border px-3 py-1 text-sm ${f.id === filter.id ? 'border-accent text-accent' : 'border-border text-muted hover:text-text'}`}
              onClick={() => {
                const next = new URLSearchParams(params);
                if (f.id === 'all') next.delete('show');
                else next.set('show', f.id);
                setParams(next, { replace: true });
              }}
            >
              {f.label}
              {n ? <span className="ml-1 tabular-nums">{n}</span> : null}
            </button>
          );
        })}
        {dismissedCount > 0 && (
          <label className="ml-auto flex items-center gap-2 text-sm text-muted">
            <input type="checkbox" checked={showDismissed} onChange={(e) => setShowDismissed(e.target.checked)} />
            Show {dismissedCount} dismissed
          </label>
        )}
      </div>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <LoadError queries={[list]} />
      {list.isLoading && <p className="text-sm text-muted">Loading…</p>}
      {list.data && !shown.length && (
        <div className="card p-6 text-center text-sm text-muted">{filter.types ? 'Nothing here right now.' : 'All caught up. Nothing is standing in the way of a full season or collection.'}</div>
      )}
      <ul className="space-y-2">
        {shown.map((n) => (
          <NoticeCard key={n.key} n={n} run={run} busy={busy.has(n.key)} />
        ))}
      </ul>
    </div>
  );
}
