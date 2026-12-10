import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatBytes } from '../lib/api';
import { mediaPath, serverName, type MediaKind } from '../lib/media';
import { Modal } from './Modal';
import { Alert } from './ui';

interface DuplicateGroup {
  monitoredId: number;
  kind: MediaKind;
  tmdbId: number;
  title: string;
  year: number | null;
  episode: string | null;
  files: { path: string; size: number; quality: string; tracked: boolean }[];
}
interface Duplicates {
  files: DuplicateGroup[];
  servers: { server: string; kind: MediaKind; tmdbId: number; title: string; year: number | null; count: number }[];
}

interface FolderSplit {
  monitoredId: number;
  kind: MediaKind;
  tmdbId: number;
  title: string;
  year: number | null;
  keep: string;
  folders: { path: string; videos: number }[];
  seasons: { season: number; keep: string; others: { path: string; videos: number }[] }[];
}
interface MergeResult {
  folder: string;
  moved: number;
  conflicts: string[];
  removed: string[];
}

const videos = (n: number) => (n === 1 ? '1 video' : `${n} videos`);

/** Movies and episodes with more than one copy on disk, and titles the media servers list twice. */
export function DuplicatesDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['duplicates'], queryFn: () => api<Duplicates>('/api/duplicates') });
  const splits = useQuery({ queryKey: ['duplicates', 'folders'], queryFn: () => api<FolderSplit[]>('/api/duplicates/folders') });
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [merging, setMerging] = useState<number | null>(null);
  const merge = async (s: FolderSplit) => {
    setMsg(null);
    setMerging(s.monitoredId);
    try {
      const r = await api<MergeResult>('/api/duplicates/folders/merge', { body: { monitoredId: s.monitoredId } });
      const left = r.conflicts.length ? ` ${r.conflicts.length === 1 ? '1 file was' : `${r.conflicts.length} files were`} left where ${r.conflicts.length === 1 ? 'it was' : 'they were'} because a file of the same name is already there: ${r.conflicts.join(', ')}` : '';
      setMsg({ kind: r.conflicts.length ? 'error' : 'success', text: `Moved ${r.moved === 1 ? '1 file' : `${r.moved} files`} into ${r.folder}.${left}` });
      await qc.invalidateQueries({ queryKey: ['duplicates'] });
    } catch (err) {
      setMsg({ kind: 'error', text: (err as Error).message });
    } finally {
      setMerging(null);
    }
  };
  const remove = async (g: DuplicateGroup, file: string) => {
    if (!confirm(`Delete this copy of ${g.title}${g.episode ? ` ${g.episode}` : ''} from disk? This can't be undone.\n\n${file}`)) return;
    setMsg(null);
    try {
      const r = await api<{ freed: number }>('/api/duplicates/delete', { body: { monitoredId: g.monitoredId, path: file } });
      setMsg({ kind: 'success', text: `Deleted it and freed ${formatBytes(r.freed)}.` });
      await qc.invalidateQueries({ queryKey: ['duplicates'] });
    } catch (err) {
      setMsg({ kind: 'error', text: (err as Error).message });
    }
  };
  const label = (g: { title: string; year: number | null }) => `${g.title}${g.year ? ` (${g.year})` : ''}`;
  return (
    <Modal title="Duplicates" onClose={onClose} wide>
      <div className="space-y-4 text-sm">
        {q.isLoading && <p className="text-muted">Looking through your folders…</p>}
        {q.error && <Alert>{(q.error as Error).message}</Alert>}
        {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        {!!splits.data?.length && (
          <section className="space-y-2">
            <h3 className="font-semibold">Split across folders</h3>
            <p className="hint">
              One show or movie in two folders (usually because TMDB changed its year), or one season in two folders like "Season 01" and "Season 1". Merging moves
              the files into the first folder listed. Nothing is deleted: a file whose name is already taken stays where it is.
            </p>
            {splits.data.map((s) => (
              <div key={s.monitoredId} className="rounded border border-border p-2">
                <div className="flex items-center justify-between gap-2">
                  <Link to={mediaPath(s.kind, s.tmdbId)} className="font-medium hover:underline" onClick={onClose}>
                    {label(s)}
                  </Link>
                  <button className="btn-secondary shrink-0 text-xs" disabled={merging !== null} onClick={() => void merge(s)}>
                    {merging === s.monitoredId ? 'Merging…' : 'Merge'}
                  </button>
                </div>
                <ul className="mt-1 space-y-1 text-xs">
                  <li className="break-all">
                    Keep: {s.keep}
                  </li>
                  {s.folders.map((f) => (
                    <li key={f.path} className="break-all text-muted">
                      Also: {f.path} · {videos(f.videos)}
                    </li>
                  ))}
                  {s.seasons.map((x) =>
                    x.others.map((o) => (
                      <li key={o.path} className="break-all text-muted">
                        Season {x.season}: {o.path} · {videos(o.videos)} → {x.keep}
                      </li>
                    )),
                  )}
                </ul>
              </div>
            ))}
          </section>
        )}
        {q.data && splits.data && !q.data.files.length && !q.data.servers.length && !splits.data.length && <p className="text-muted">No duplicates found.</p>}
        {!!q.data?.files.length && (
          <section className="space-y-2">
            <h3 className="font-semibold">More than one file</h3>
            <p className="hint">Trailers and extras next to a movie aren't counted. Keep the copy you want and delete the others.</p>
            {q.data.files.map((g) => (
              <div key={`${g.monitoredId}-${g.episode ?? ''}`} className="rounded border border-border p-2">
                <Link to={mediaPath(g.kind, g.tmdbId)} className="font-medium hover:underline" onClick={onClose}>
                  {label(g)} {g.episode}
                </Link>
                <ul className="mt-1 space-y-1">
                  {g.files.map((f) => (
                    <li key={f.path} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 break-all text-xs">
                        {f.path}
                        <span className="text-muted"> · {[f.quality !== 'Unknown' ? f.quality : null, formatBytes(f.size), f.tracked ? 'the one Cinemask uses' : null].filter(Boolean).join(' · ')}</span>
                      </span>
                      <button className="btn-danger shrink-0 text-xs" onClick={() => void remove(g, f.path)}>
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        )}
        {!!q.data?.servers.length && (
          <section className="space-y-2">
            <h3 className="font-semibold">Listed more than once on a media server</h3>
            <p className="hint">Usually the same title in two libraries, or two versions Plex didn't merge. Remove the extra copy on the server, or merge them there.</p>
            <ul className="space-y-1">
              {q.data.servers.map((s) => (
                <li key={`${s.server}-${s.kind}-${s.tmdbId}`}>
                  <Link to={mediaPath(s.kind, s.tmdbId)} className="hover:underline" onClick={onClose}>
                    {label(s)}
                  </Link>
                  <span className="text-muted">
                    {' '}
                    · {s.count} times on {serverName(s.server)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Modal>
  );
}
