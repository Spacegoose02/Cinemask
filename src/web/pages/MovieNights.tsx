import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { toLocalInput } from '../components/FamilyPanel';
import { Shortlist, type NightPick } from '../components/NightPicker';
import { Modal } from '../components/Modal';
import { Alert, Field } from '../components/ui';
import { api, hasRole } from '../lib/api';
import { useAuth } from '../lib/auth';
import { mediaPath, poster, type MediaKind } from '../lib/media';
import { t } from '../lib/i18n';

type Answer = 'yes' | 'maybe' | 'no';

export interface MovieNight {
  id: number;
  /** The film, once it's picked. Null while the family chooses from the shortlist. */
  kind: MediaKind | null;
  tmdbId: number | null;
  title: string | null;
  year: number | null;
  posterPath: string | null;
  startsAt: number;
  note: string | null;
  hostName: string | null;
  mine: boolean;
  myAnswer: Answer | null;
  rsvps: { userId: number; name: string; answer: Answer }[];
  decided: boolean;
  shortlist: NightPick[];
}

// Still "coming up" until a few hours after it starts.
const split = (nights: MovieNight[], now = Date.now()) => ({
  upcoming: nights.filter((n) => n.startsAt > now - 3 * 60 * 60 * 1000),
  past: nights.filter((n) => n.startsAt <= now - 3 * 60 * 60 * 1000).reverse(),
});

export const useMovieNights = () => useQuery({ queryKey: ['movie-nights'], queryFn: () => api<MovieNight[]>('/api/movie-nights'), select: split });

export const nightWhen = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const ANSWERS: { id: Answer; label: string }[] = [
  { id: 'yes', label: "I'm in" },
  { id: 'maybe', label: 'Maybe' },
  { id: 'no', label: "Can't make it" },
];

function Edit({ night, onClose }: { night: MovieNight; onClose: () => void }) {
  const qc = useQueryClient();
  const [at, setAt] = useState(toLocalInput(night.startsAt));
  const [note, setNote] = useState(night.note ?? '');
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['movie-nights'] });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title={`Change ${night.title ?? 'movie night'}`} onClose={onClose}>
      <div className="space-y-3">
        <Field label={t('When')}>
          <input type="datetime-local" className="input" value={at} onChange={(e) => setAt(e.target.value)} />
        </Field>
        <Field label={t('Note')}>
          <input className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-between">
          <button className="btn-primary" disabled={!at} title={at ? undefined : 'Pick a time'} onClick={() => run(() => api(`/api/movie-nights/${night.id}`, { method: 'PATCH', body: { startsAt: new Date(at).getTime(), note: note || null } }))}>
            {t('Save')}
          </button>
          <button className="btn-danger" onClick={() => confirm('Call off this movie night?') && run(() => api(`/api/movie-nights/${night.id}`, { method: 'DELETE' }))}>
            {t('Call it off')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function NightCard({ night, past }: { night: MovieNight; past: boolean }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const img = poster(night.posterPath, 'w185');
  const rsvp = async (answer: Answer) => {
    setError('');
    try {
      await api(`/api/movie-nights/${night.id}/rsvp`, { method: 'PUT', body: { answer } });
      await qc.invalidateQueries({ queryKey: ['movie-nights'] });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const going = night.rsvps.filter((r) => r.answer === 'yes');
  const maybe = night.rsvps.filter((r) => r.answer === 'maybe');
  const film = night.kind && night.tmdbId ? mediaPath(night.kind, night.tmdbId) : null;
  return (
    <li className={`card space-y-3 ${past ? 'opacity-70' : ''}`}>
      <div className="flex gap-4">
        {film ? (
          <Link to={film} className="w-20 shrink-0 overflow-hidden rounded-md border border-border bg-surface-2 sm:w-24">
            {img ? <img src={img} alt="" loading="lazy" decoding="async" className="w-full" /> : <div className="aspect-[2/3]" />}
          </Link>
        ) : (
          <div className="flex aspect-[2/3] w-20 shrink-0 items-center justify-center rounded-md border border-dashed border-border bg-surface-2 text-3xl sm:w-24" aria-hidden>
            🍿
          </div>
        )}
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <div className="text-xs uppercase tracking-wider text-accent">{nightWhen(night.startsAt)}</div>
            {film ? (
              <Link to={film} className="text-lg font-semibold hover:text-accent">
                {night.title} {night.year && <span className="font-normal text-muted">({night.year})</span>}
              </Link>
            ) : (
              <div className="text-lg font-semibold">Film to be picked</div>
            )}
            <div className="text-sm text-muted">Hosted by {night.hostName ?? 'someone'}</div>
            {night.note && <p className="mt-1 text-sm">{night.note}</p>}
          </div>
          <div className="text-sm">
            <span className="text-success">{going.length ? `Going: ${going.map((r) => r.name).join(', ')}` : 'Nobody going yet'}</span>
            {maybe.length > 0 && <span className="text-muted"> · Maybe: {maybe.map((r) => r.name).join(', ')}</span>}
          </div>
          {!past && (
            <div className="flex flex-wrap gap-2">
              {ANSWERS.map((a) => (
                <button key={a.id} className={night.myAnswer === a.id ? 'btn-primary' : 'btn-secondary'} onClick={() => rsvp(a.id)} aria-pressed={night.myAnswer === a.id}>
                  {a.label}
                </button>
              ))}
              {(night.mine || hasRole(me, 'manager')) && (
                <button className="btn-secondary ml-auto" onClick={() => setEditing(true)}>
                  {t('Change')}
                </button>
              )}
            </div>
          )}
          {error && <Alert>{error}</Alert>}
        </div>
      </div>
      {!past && (night.shortlist.length > 0 || !night.decided ? <Shortlist night={night} /> : <OpenShortlist night={night} />)}
      {editing && <Edit night={night} onClose={() => setEditing(false)} />}
    </li>
  );
}

/** A night planned around one film can still get a shortlist, if the family wants to choose after all. */
function OpenShortlist({ night }: { night: MovieNight }) {
  const [open, setOpen] = useState(false);
  if (open) return <Shortlist night={night} />;
  return (
    <button className="btn-secondary text-sm" onClick={() => setOpen(true)}>
      Not sure? Make a shortlist
    </button>
  );
}

/** Plans a night before anyone has picked the film; the family builds a shortlist to choose from. */
function PlanFamilyNight({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [at, setAt] = useState(() => {
    const d = new Date();
    d.setHours(19, 0, 0, 0);
    if (d.getTime() - Date.now() < 30 * 60 * 1000) d.setDate(d.getDate() + 1);
    return toLocalInput(d.getTime());
  });
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    setError('');
    try {
      await api('/api/movie-nights', { body: { startsAt: new Date(at).getTime(), note: note || null } });
      await qc.invalidateQueries({ queryKey: ['movie-nights'] });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title="Plan a family night" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-muted">Pick a time now and choose the film later: everyone adds ideas to the shortlist, then vote, spin, knock them out, or ask Buster.</p>
        <Field label={t('When')}>
          <input type="datetime-local" className="input" value={at} onChange={(e) => setAt(e.target.value)} />
        </Field>
        <Field label={t('Note')}>
          <input className="input" maxLength={500} placeholder="Pizza at 6, film at 7" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error && <Alert>{error}</Alert>}
        <button className="btn-primary" disabled={!at} onClick={save}>
          Plan it
        </button>
      </div>
    </Modal>
  );
}

export function MovieNightsPage() {
  const q = useMovieNights();
  const { upcoming, past } = q.data ?? { upcoming: [], past: [] };
  const [planning, setPlanning] = useState(false);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('Movie nights')}</h1>
          <p className="text-sm text-muted">Plan one around a film from its page, or plan a family night now and choose the film together.</p>
        </div>
        <button className="btn-primary" onClick={() => setPlanning(true)}>
          Plan a family night
        </button>
      </div>
      {planning && <PlanFamilyNight onClose={() => setPlanning(false)} />}
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {q.data && !upcoming.length && (
        <div className="card text-sm text-muted">
          Nothing planned yet. Plan a family night and choose the film together, or find something on the <Link to="/library" className="text-accent">{t('Library')}</Link> or <Link to="/discover" className="text-accent">{t('Discover')}</Link> page and plan a night around it.
        </div>
      )}
      <ul className="space-y-3">
        {upcoming.map((n) => (
          <NightCard key={n.id} night={n} past={false} />
        ))}
      </ul>
      {past.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{t('Last week')}</h2>
          <ul className="space-y-3">
            {past.map((n) => (
              <NightCard key={n.id} night={n} past />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
