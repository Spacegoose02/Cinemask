import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, hasRole } from '../lib/api';
import { useAuth } from '../lib/auth';
import { mediaPath, poster, type MediaKind } from '../lib/media';
import { askBuster, AVATAR, useAssistantStatus } from './Assistant';
import { Modal } from './Modal';
import { Alert } from './ui';

/** One title on a movie night's shortlist. */
export interface NightPick {
  kind: MediaKind;
  tmdbId: number;
  title: string;
  year: number | null;
  posterPath: string | null;
  addedBy: number | null;
  addedByName: string | null;
  runtime: number | null;
  certification: string | null;
  genres: string[];
  rating: number | null;
  availability: string | null;
  familyStars: { average: number; count: number } | null;
  votes: string[];
  myVote: boolean;
}

/** What the shortlist needs to know about its night. */
export interface ShortlistNight {
  id: number;
  kind: MediaKind | null;
  tmdbId: number | null;
  startsAt: number;
  hostName: string | null;
  mine: boolean;
  rsvps: { name: string; answer: string }[];
  shortlist: NightPick[];
}

const SHORTLIST_MAX = 12;
const keyOf = (p: { kind: string; tmdbId: number }) => `${p.kind}:${p.tmdbId}`;
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' });

/** Runs a write, refreshes the movie nights, and hands back any error message. */
function useWrite() {
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    setBusy(true);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['movie-nights'] });
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, error, busy };
}

/** The shortlist and the ways to settle on one title, shown on an upcoming movie night. */
export function Shortlist({ night }: { night: ShortlistNight }) {
  const { me } = useAuth();
  const { run, error, busy } = useWrite();
  const [starters, setStarters] = useState(false);
  const canChoose = night.mine || hasRole(me, 'manager');
  const full = night.shortlist.length >= SHORTLIST_MAX;
  const choose = (p: NightPick) => run(() => api(`/api/movie-nights/${night.id}/choose`, { body: { kind: p.kind, tmdbId: p.tmdbId } }));

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          Shortlist <span className="text-sm font-normal text-muted">({night.shortlist.length}/{SHORTLIST_MAX})</span>
        </h3>
        {!full && (
          <button className="btn-secondary text-sm" onClick={() => setStarters(true)}>
            Start from a list
          </button>
        )}
      </div>
      {night.shortlist.length === 0 && <p className="text-sm text-muted">Everyone can add what they'd like to watch: type a title below or start from a ready-made list.</p>}
      <ul className="space-y-2">
        {night.shortlist.map((p) => (
          <PickRow
            key={keyOf(p)}
            pick={p}
            chosen={night.kind === p.kind && night.tmdbId === p.tmdbId}
            canRemove={canChoose || p.addedBy === me?.id}
            canChoose={canChoose}
            busy={busy}
            onVote={() => run(() => (p.myVote ? api(`/api/movie-nights/${night.id}/vote`, { method: 'DELETE' }) : api(`/api/movie-nights/${night.id}/vote`, { method: 'PUT', body: { kind: p.kind, tmdbId: p.tmdbId } })))}
            onRemove={() => run(() => api(`/api/movie-nights/${night.id}/picks/${p.kind}/${p.tmdbId}`, { method: 'DELETE' }))}
            onChoose={() => choose(p)}
          />
        ))}
      </ul>
      {!full && <AddTitle nightId={night.id} have={new Set(night.shortlist.map(keyOf))} />}
      {error && <Alert>{error}</Alert>}
      {night.shortlist.length >= 2 && <Decide night={night} canChoose={canChoose} onChoose={choose} busy={busy} />}
      {starters && <Starters nightId={night.id} have={new Set(night.shortlist.map(keyOf))} room={SHORTLIST_MAX - night.shortlist.length} onClose={() => setStarters(false)} />}
    </div>
  );
}

function PickRow(props: { pick: NightPick; chosen: boolean; canRemove: boolean; canChoose: boolean; busy: boolean; onVote: () => void; onRemove: () => void; onChoose: () => void }) {
  const { pick: p } = props;
  const img = poster(p.posterPath, 'w185');
  const facts = [p.runtime ? `${p.runtime} min` : null, p.certification, p.genres.slice(0, 2).join(', ') || null, p.familyStars ? `★ ${p.familyStars.average} from the family` : null].filter(Boolean);
  return (
    <li className={`flex items-center gap-3 rounded-lg border p-2 ${props.chosen ? 'border-accent' : 'border-border'}`}>
      <Link to={mediaPath(p.kind, p.tmdbId)} className="w-10 shrink-0 overflow-hidden rounded border border-border bg-surface-2">
        {img ? <img src={img} alt="" loading="lazy" decoding="async" className="w-full" /> : <div className="aspect-[2/3]" />}
      </Link>
      <div className="min-w-0 flex-1 text-sm">
        <Link to={mediaPath(p.kind, p.tmdbId)} className="font-medium hover:text-accent">
          {p.title} {p.year && <span className="text-muted">({p.year})</span>}
        </Link>
        {props.chosen && <span className="ml-2 rounded bg-accent px-1.5 py-0.5 text-xs text-accent-fg">Tonight's pick</span>}
        <div className="truncate text-xs text-muted">
          {facts.join(' · ')}
          {p.availability && p.availability !== 'on_server' && <span className="text-danger"> · not on the server</span>}
        </div>
        <div className="truncate text-xs text-muted">
          {p.votes.length ? `Votes: ${p.votes.join(', ')}` : 'No votes yet'}
          {p.addedByName && ` · added by ${p.addedByName}`}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1">
        <button className={p.myVote ? 'btn-primary px-2 py-1 text-xs' : 'btn-secondary px-2 py-1 text-xs'} disabled={props.busy} onClick={props.onVote} aria-pressed={p.myVote} title={p.myVote ? 'Take back your vote' : 'Vote for this one'}>
          👍 {p.votes.length || ''}
        </button>
        {props.canChoose && !props.chosen && (
          <button className="btn-secondary px-2 py-1 text-xs" disabled={props.busy} onClick={props.onChoose} title="Make this the film for the night">
            Lock in
          </button>
        )}
        {props.canRemove && (
          <button className="btn-secondary px-2 py-1 text-xs" disabled={props.busy} onClick={props.onRemove} aria-label={`Take ${p.title} off the shortlist`} title="Take it off the shortlist">
            ✕
          </button>
        )}
      </div>
    </li>
  );
}

interface SearchHit {
  kind: MediaKind;
  tmdbId: number | null;
  title: string;
  year: number | null;
  posterPath?: string | null;
}

/** Type a title ("The Santa Clause", "The Grinch") and add it. Titles on the server come first. */
function AddTitle({ nightId, have }: { nightId: number; have: Set<string> }) {
  const { run, error, busy } = useWrite();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(id);
  }, [text]);
  const res = useQuery({
    queryKey: ['search', q],
    queryFn: () => api<{ library: SearchHit[]; results: (SearchHit & { availability?: { status: string } })[] }>(`/api/search?q=${encodeURIComponent(q)}`),
    enabled: q.length > 1,
  });
  const hits = (() => {
    const seen = new Set<string>();
    const out: (SearchHit & { tmdbId: number; onServer: boolean })[] = [];
    for (const h of [...(res.data?.library ?? []).map((x) => ({ ...x, onServer: true })), ...(res.data?.results ?? []).map((x) => ({ ...x, onServer: x.availability?.status === 'on_server' }))]) {
      if (!h.tmdbId) continue;
      const k = keyOf({ kind: h.kind, tmdbId: h.tmdbId });
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ ...h, tmdbId: h.tmdbId });
    }
    return out.slice(0, 8);
  })();
  const add = async (h: { kind: MediaKind; tmdbId: number }) => {
    if (await run(() => api(`/api/movie-nights/${nightId}/picks`, { body: { kind: h.kind, tmdbId: h.tmdbId } }))) setText('');
  };
  return (
    <div className="space-y-1">
      <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a title, like The Santa Clause or The Grinch" aria-label="Add a title to the shortlist" maxLength={200} />
      {q.length > 1 && text.trim() && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {res.isLoading && <li className="p-2 text-sm text-muted">Searching…</li>}
          {res.data && !hits.length && <li className="p-2 text-sm text-muted">Nothing found for "{q}".</li>}
          {hits.map((h) => {
            const added = have.has(keyOf(h));
            return (
              <li key={keyOf(h)}>
                <button className="flex w-full items-center gap-2 p-2 text-left text-sm hover:bg-surface-2 disabled:opacity-60" disabled={busy || added} onClick={() => add(h)}>
                  <span className="min-w-0 flex-1 truncate">
                    {h.title} {h.year && <span className="text-muted">({h.year})</span>}
                    <span className="text-xs text-muted"> · {h.kind === 'movie' ? 'Movie' : 'Show'}</span>
                  </span>
                  <span className={`text-xs ${h.onServer ? 'text-success' : 'text-muted'}`}>{added ? 'On the list' : h.onServer ? 'On the server' : 'Add'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

interface Starter {
  id: string;
  label: string;
  description: string;
}

/** Ready-made lists (family favorites, holiday movies, …) to pick a few titles from. */
function Starters({ nightId, have, room, onClose }: { nightId: number; have: Set<string>; room: number; onClose: () => void }) {
  const list = useQuery({ queryKey: ['night-starters'], queryFn: () => api<Starter[]>('/api/movie-nights/starters'), staleTime: Infinity });
  const [starter, setStarter] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const items = useQuery({
    queryKey: ['night-starter', starter, round],
    queryFn: () => api<Starter & { items: (SearchHit & { tmdbId: number })[] }>(`/api/movie-nights/starters/${starter}`),
    enabled: starter !== null,
  });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { run, error, busy } = useWrite();
  const toggle = (k: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const add = async () => {
    const chosen = (items.data?.items ?? []).filter((i) => picked.has(keyOf(i))).map((i) => ({ kind: i.kind, tmdbId: i.tmdbId }));
    if (await run(() => api(`/api/movie-nights/${nightId}/picks/bulk`, { body: { items: chosen } }))) onClose();
  };
  return (
    <Modal title="Start from a list" onClose={onClose}>
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {(list.data ?? []).map((s) => (
            <button key={s.id} className={starter === s.id ? 'btn-primary text-sm' : 'btn-secondary text-sm'} onClick={() => {
                setStarter(s.id);
                setPicked(new Set());
              }} title={s.description}>
              {s.label}
            </button>
          ))}
        </div>
        {starter === null && <p className="text-sm text-muted">Pick a list to see some ideas from what's on the server, then tap the ones you want.</p>}
        {items.isLoading && <p className="text-sm text-muted">Finding ideas…</p>}
        {items.data && (
          <>
            <p className="text-sm text-muted">{items.data.description}</p>
            {!items.data.items.length ? (
              <p className="text-sm">Nothing on the server fits this one yet.</p>
            ) : (
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {items.data.items.map((i) => {
                  const k = keyOf(i);
                  const img = poster(i.posterPath, 'w185');
                  if (have.has(k))
                    return (
                      <li key={k} className="overflow-hidden rounded-lg border border-border text-xs opacity-50" title="Already on the shortlist">
                        {img ? <img src={img} alt="" loading="lazy" decoding="async" className="w-full" /> : <div className="aspect-[2/3] bg-surface-2" />}
                        <div className="truncate p-1">✓ {i.title}</div>
                      </li>
                    );
                  return (
                    <li key={k}>
                      <label className={`block cursor-pointer overflow-hidden rounded-lg border text-xs ${picked.has(k) ? 'border-accent ring-2 ring-accent' : 'border-border'}`}>
                        <input type="checkbox" className="sr-only" checked={picked.has(k)} onChange={() => toggle(k)} />
                        {img ? <img src={img} alt="" loading="lazy" decoding="async" className="w-full" /> : <div className="aspect-[2/3] bg-surface-2" />}
                        <div className="truncate p-1">{i.title}</div>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn-primary" disabled={busy || !picked.size || picked.size > room} onClick={add}>
                Add {picked.size || ''} to the shortlist
              </button>
              <button
                className="btn-secondary"
                onClick={() => {
                  setRound((r) => r + 1);
                  setPicked(new Set());
                }}
              >
                Shuffle
              </button>
              {picked.size > room && <span className="text-xs text-danger">Only room for {room} more.</span>}
            </div>
          </>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Modal>
  );
}

type Way = 'vote' | 'spin' | 'knockout' | 'buster';

/** Different ways to get from a shortlist to one film. */
function Decide({ night, canChoose, onChoose, busy }: { night: ShortlistNight; canChoose: boolean; onChoose: (p: NightPick) => void; busy: boolean }) {
  const buster = useAssistantStatus();
  const [way, setWay] = useState<Way>('vote');
  const ways: { id: Way; label: string }[] = [
    { id: 'vote', label: '👍 Family vote' },
    { id: 'spin', label: '🎡 Spin' },
    { id: 'knockout', label: '🥊 Knockout' },
    { id: 'buster', label: `🦝 Ask ${buster.data?.name ?? 'Buster'}` },
  ];
  /** The result of any way of deciding, with a Lock in button for whoever may. */
  const result: ResultView = (pick, lead) => (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 p-2 text-sm">
      <span>
        {lead} <strong>{pick.title}</strong>
      </span>
      {night.kind === pick.kind && night.tmdbId === pick.tmdbId ? (
        <span className="text-success">✓ Locked in</span>
      ) : canChoose ? (
        <button className="btn-primary ml-auto px-3 py-1 text-sm" disabled={busy} onClick={() => onChoose(pick)}>
          Lock it in
        </button>
      ) : (
        <span className="text-muted">Tell {night.hostName ?? 'the host'} to lock it in.</span>
      )}
    </div>
  );

  return (
    <div className="space-y-2 rounded-xl border border-border p-3">
      <div className="text-sm font-semibold">Can't decide?</div>
      <div className="flex flex-wrap gap-1" role="tablist">
        {ways.map((w) => (
          <button key={w.id} role="tab" aria-selected={way === w.id} className={way === w.id ? 'btn-primary px-2 py-1 text-xs' : 'btn-secondary px-2 py-1 text-xs'} onClick={() => setWay(w.id)}>
            {w.label}
          </button>
        ))}
      </div>
      {way === 'vote' && <Vote picks={night.shortlist} result={result} />}
      {way === 'spin' && <Spin picks={night.shortlist} result={result} />}
      {way === 'knockout' && <Knockout picks={night.shortlist} players={night.rsvps.filter((r) => r.answer === 'yes').map((r) => r.name)} result={result} />}
      {way === 'buster' &&
        (buster.data?.available ? (
          <div className="flex items-center gap-3 text-sm">
            <img src={AVATAR} alt="" className="h-12 w-12" />
            <div className="space-y-2">
              <p>{buster.data.name} looks at the shortlist, runtimes, age ratings, family stars and votes, asks what you're in the mood for, and suggests a pick.</p>
              <button
                className="btn-primary text-sm"
                onClick={() =>
                  askBuster(`Help us pick the film for our movie night on ${when(night.startsAt)} (movie night id ${night.id}). Look at our shortlist and ask us whatever you need to know.`)
                }
              >
                Help us decide
              </button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted">{buster.data?.name ?? 'Buster'}, the chat assistant, isn't turned on for you. An admin can set it up in Settings → Assistant.</p>
        ))}
    </div>
  );
}

type ResultView = (pick: NightPick, lead: string) => ReactNode;

function Vote({ picks, result }: { picks: NightPick[]; result: ResultView }) {
  const top = Math.max(...picks.map((p) => p.votes.length));
  if (top === 0) return <p className="text-sm text-muted">Nobody has voted yet. Everyone gets one 👍 on the shortlist above.</p>;
  const leaders = picks.filter((p) => p.votes.length === top);
  if (leaders.length > 1)
    return (
      <p className="text-sm">
        It's a tie between {leaders.map((p) => p.title).join(' and ')} with {top} vote{top === 1 ? '' : 's'} each. Try a spin or ask Buster to break it.
      </p>
    );
  return result(leaders[0]!, `The family voted (${top} of ${picks.reduce((a, p) => a + p.votes.length, 0)}):`);
}

/** A random pick, with a little suspense. */
function Spin({ picks, result }: { picks: NightPick[]; result: ResultView }) {
  const [at, setAt] = useState<number | null>(null);
  const [spinning, setSpinning] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const spin = () => {
    setSpinning(true);
    const end = Math.floor(Math.random() * picks.length);
    // Goes round a couple of times, slowing down, and stops on the random pick.
    const steps = picks.length * 2 + end + 1;
    let i = 0;
    const tick = () => {
      setAt(i % picks.length);
      i++;
      if (i < steps) timer.current = setTimeout(tick, 60 + (i / steps) ** 3 * 400);
      else setSpinning(false);
    };
    tick();
  };
  const current = at === null ? null : picks[at % picks.length];
  return (
    <div className="space-y-2">
      <ul className="flex flex-wrap gap-1" aria-live="polite">
        {picks.map((p, i) => (
          <li key={keyOf(p)} className={`rounded-full border px-2 py-0.5 text-xs transition ${at !== null && at % picks.length === i ? 'scale-110 border-accent bg-accent text-accent-fg' : 'border-border'}`}>
            {p.title}
          </li>
        ))}
      </ul>
      <button className="btn-secondary text-sm" disabled={spinning} onClick={spin}>
        {at === null ? 'Spin!' : 'Spin again'}
      </button>
      {current && !spinning && result(current, 'The wheel says')}
    </div>
  );
}

/** Take turns crossing one off until one is left, on one screen everyone can see. */
function Knockout({ picks, players, result }: { picks: NightPick[]; players: string[]; result: ResultView }) {
  const [out, setOut] = useState<string[]>([]);
  const left = picks.filter((p) => !out.includes(keyOf(p)));
  const turn = players.length ? players[out.length % players.length] : null;
  return (
    <div className="space-y-2">
      {left.length > 1 ? (
        <p className="text-sm">
          {turn ? <strong>{turn}'s turn:</strong> : 'Take turns:'} tap one to knock it out. The last one standing wins.
        </p>
      ) : null}
      <ul className="flex flex-wrap gap-1">
        {picks.map((p) => {
          const gone = out.includes(keyOf(p));
          return (
            <li key={keyOf(p)}>
              <button className={`rounded-full border px-2 py-0.5 text-xs ${gone ? 'border-border text-muted line-through' : 'border-accent hover:bg-danger hover:text-bg'}`} disabled={gone || left.length <= 1} onClick={() => setOut((o) => [...o, keyOf(p)])}>
                {p.title}
              </button>
            </li>
          );
        })}
      </ul>
      {left.length === 1 && result(left[0]!, 'Last one standing:')}
      {out.length > 0 && (
        <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setOut([])}>
          Start over
        </button>
      )}
    </div>
  );
}
