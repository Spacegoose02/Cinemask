import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { poster, type MediaCardData, type MediaKind } from '../lib/media';
import { Modal } from './Modal';
import { Alert } from './ui';

/**
 * Fixes a wrong match: search TMDB (or paste a TMDB id) and pick the right title of the same kind.
 * `onPick` does the saving; an error it throws is shown in the dialog. While it runs, the picked
 * title says `busyText`, so a slow save (a manual import copying a big file) doesn't look like a
 * click that did nothing.
 */
export function MatchPicker({
  kind,
  title,
  heading,
  busyText = 'Saving…',
  onPick,
  onClose,
}: {
  kind: MediaKind;
  title: string;
  heading?: string;
  busyText?: string;
  onPick: (tmdbId: number) => Promise<unknown>;
  onClose: () => void;
}) {
  const [q, setQ] = useState(title);
  const [query, setQuery] = useState(title);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const busy = picked !== null;
  const found = useQuery({
    queryKey: ['match-search', query],
    queryFn: () => api<{ results: MediaCardData[]; error: string | null }>(`/api/search?q=${encodeURIComponent(query)}`),
    enabled: query.trim().length > 0,
  });
  const results = (found.data?.results ?? []).filter((r) => r.kind === kind && r.tmdbId);
  const pick = async (tmdbId: number) => {
    setPicked(tmdbId);
    setError('');
    try {
      await onPick(tmdbId);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPicked(null);
    }
  };
  const typedId = /^\d+$/.test(q.trim()) ? Number(q.trim()) : null;

  return (
    <Modal title={heading ?? `Fix the match for ${title}`} onClose={onClose}>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (typedId) void pick(typedId);
          else setQuery(q);
        }}
      >
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Title or TMDB id" aria-label="Title or TMDB id" />
        <button className="btn-primary" disabled={busy || !q.trim()}>
          {typedId ? 'Use this id' : 'Search'}
        </button>
      </form>
      {busy && !results.some((r) => r.tmdbId === picked) && <p className="mt-2 text-sm text-muted">{busyText}</p>}
      {error && <Alert>{error}</Alert>}
      {found.data?.error && <Alert>{found.data.error}</Alert>}
      <ul className="mt-3 max-h-96 space-y-1 overflow-y-auto">
        {results.map((r) => (
          <li key={r.tmdbId}>
            <button
              className={`flex w-full items-center gap-3 rounded p-1.5 text-left ${picked === r.tmdbId ? 'bg-surface-2' : 'hover:bg-surface-2 disabled:opacity-50 disabled:hover:bg-transparent'}`}
              disabled={busy}
              aria-busy={picked === r.tmdbId}
              onClick={() => void pick(r.tmdbId!)}
            >
              {poster(r.posterPath, 'w185') ? <img src={poster(r.posterPath, 'w185')!} alt="" className="h-14 w-10 rounded object-cover" /> : <div className="h-14 w-10 rounded bg-surface-2" />}
              <span className="text-sm">
                {r.title} <span className="text-muted">{r.year ?? ''}</span>
                <span className="block text-xs text-muted">TMDB {r.tmdbId}</span>
                {picked === r.tmdbId && <span className="block text-xs text-accent">{busyText}</span>}
              </span>
            </button>
          </li>
        ))}
        {found.data && !results.length && <li className="text-sm text-muted">No {kind === 'movie' ? 'movies' : 'shows'} found.</li>}
      </ul>
    </Modal>
  );
}
