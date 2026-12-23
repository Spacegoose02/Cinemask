import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDate } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Field } from './ui';

type Role = 'user' | 'manager' | 'admin';
type Scope = 'library' | 'requests' | 'family' | 'downloads' | 'books';

/** The parts of Cinemask a key can be limited to (SCOPE_AREAS in src/server/auth/apikeys.ts). */
const SCOPES: { id: Scope; label: string; hint: string; minRole?: Role }[] = [
  { id: 'library', label: 'Library and discover', hint: 'Search, titles, Discover, lists, For you, the calendar' },
  { id: 'requests', label: 'Requests and issues', hint: 'Ask for titles, see requests, report problems' },
  { id: 'family', label: 'Family', hint: 'Ratings, watchlist, movie nights, games, Wrapped' },
  { id: 'downloads', label: 'Downloads and files', hint: 'Monitored titles, the queue, imports, files, storage', minRole: 'manager' },
  { id: 'books', label: 'Books, music and YouTube', hint: 'Book, audiobook, podcast, music and YouTube pages' },
];
const RANK: Record<Role, number> = { user: 1, manager: 2, admin: 3 };
const ROLE_NAMES: Record<Role, string> = { user: 'a regular user', manager: 'a manager', admin: 'an admin' };

interface ApiKeyRow {
  id: number;
  name: string;
  prefix: string;
  access: 'read' | 'full';
  scopes: Scope[] | null;
  role: Role | null;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  expired: boolean;
}

/** Personal API keys for scripts and Home Assistant. A new key is shown once and never again. */
export function ApiKeys() {
  const qc = useQueryClient();
  const myRole = (useAuth().me?.role ?? 'user') as Role;
  const [limited, setLimited] = useState(false);
  const [scopes, setScopes] = useState<Scope[]>(['library', 'requests']);
  const [role, setRole] = useState<Role | ''>('');
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: () => api<ApiKeyRow[]>('/api/auth/api-keys') });
  const [name, setName] = useState('');
  const [access, setAccess] = useState<'read' | 'full'>('read');
  const [expires, setExpires] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState('');

  const create = async () => {
    setError('');
    try {
      const r = await api<ApiKeyRow & { key: string }>('/api/auth/api-keys', {
        body: { name, access, expiresDays: expires ? Number(expires) : null, scopes: limited ? scopes : null, role: role || null },
      });
      setCreated(r.key);
      setName('');
      await qc.invalidateQueries({ queryKey: ['api-keys'] });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const remove = async (k: ApiKeyRow) => {
    if (!confirm(`Delete "${k.name}"? Anything using it stops working.`)) return;
    await api(`/api/auth/api-keys/${k.id}`, { method: 'DELETE' });
    await qc.invalidateQueries({ queryKey: ['api-keys'] });
  };

  return (
    <section className="card space-y-4">
      <div>
        <h2 className="font-semibold">API keys</h2>
        <p className="text-sm text-muted">
          For scripts, Home Assistant and AI assistants. A key acts as you, with your role unless you pick a lower one. Read-only keys can look but not change anything, and a key can be kept to some parts of Cinemask. See the{' '}
          <Link to="/developer" className="text-accent">
            API reference
          </Link>
          .
        </p>
      </div>
      {error && <Alert>{error}</Alert>}
      {created && (
        <Alert kind="success">
          <div className="space-y-2">
            <div>Copy this key now. It won't be shown again.</div>
            <code className="block break-all rounded bg-surface-2 p-2 text-xs text-text">{created}</code>
            <div className="flex gap-2">
              <button className="btn-secondary px-2 py-1 text-xs" onClick={() => void navigator.clipboard?.writeText(created)}>
                Copy
              </button>
              <button className="btn-secondary px-2 py-1 text-xs" onClick={() => setCreated(null)}>
                Done
              </button>
            </div>
          </div>
        </Alert>
      )}
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Home Assistant" maxLength={100} />
        </Field>
        <Field label="Access">
          <select className="input" value={access} onChange={(e) => setAccess(e.target.value as 'read' | 'full')}>
            <option value="read">Read-only</option>
            <option value="full">Read and write</option>
          </select>
        </Field>
        <Field label="Expires">
          <select className="input" value={expires} onChange={(e) => setExpires(e.target.value)}>
            <option value="">Never</option>
            <option value="30">In 30 days</option>
            <option value="90">In 90 days</option>
            <option value="365">In a year</option>
          </select>
        </Field>
        <button className="btn-primary mb-[1px]" disabled={!name.trim() || (limited && !scopes.length)} onClick={create}>
          Create key
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <fieldset className="space-y-1 text-sm">
          <legend className="mb-1 text-xs font-medium text-muted">Can use</legend>
          <label className="flex items-center gap-2">
            <input type="radio" checked={!limited} onChange={() => setLimited(false)} /> All of Cinemask that you can
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={limited} onChange={() => setLimited(true)} /> Only these parts:
          </label>
          {limited && (
            <div className="space-y-1 pl-6">
              {SCOPES.filter((sc) => !sc.minRole || RANK[myRole] >= RANK[sc.minRole]).map((sc) => (
                <label key={sc.id} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={scopes.includes(sc.id)}
                    onChange={(e) => setScopes(e.target.checked ? [...scopes, sc.id] : scopes.filter((x) => x !== sc.id))}
                  />
                  <span>
                    {sc.label}
                    <span className="block text-xs text-muted">{sc.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
        </fieldset>
        {myRole !== 'user' && (
          <Field label="Acts as">
            <select className="input" value={role} onChange={(e) => setRole(e.target.value as Role | '')}>
              <option value="">You ({ROLE_NAMES[myRole]})</option>
              {(['user', 'manager'] as const)
                .filter((r) => RANK[r] < RANK[myRole])
                .map((r) => (
                  <option key={r} value={r}>
                    {ROLE_NAMES[r].replace(/^an? /, 'A ')}
                  </option>
                ))}
            </select>
          </Field>
        )}
      </div>
      {keys.data?.length ? (
        <ul className="divide-y divide-border text-sm">
          {keys.data.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium">
                  {k.name} <span className="text-xs text-muted">({keyLimits(k)})</span>
                </div>
                <div className="text-xs text-muted">
                  <code>{k.prefix}…</code> · created {formatDate(k.createdAt)} · {k.lastUsedAt ? `last used ${formatDate(k.lastUsedAt)}` : 'never used'}
                  {k.expiresAt ? ` · ${k.expired ? 'expired' : 'expires'} ${formatDate(k.expiresAt)}` : ''}
                </div>
              </div>
              <button className="btn-danger px-2 py-1 text-xs" onClick={() => remove(k)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No keys yet.</p>
      )}
    </section>
  );
}

/** "read-only · library, requests · as a regular user" */
export function keyLimits(k: { access: string; scopes: string[] | null; role: string | null }): string {
  const parts = [k.access === 'read' ? 'read-only' : 'read and write'];
  if (k.scopes) parts.push(`only ${k.scopes.map((id) => SCOPES.find((sc) => sc.id === id)?.label.toLowerCase() ?? id).join(', ')}`);
  if (k.role) parts.push(`as ${ROLE_NAMES[k.role as Role] ?? k.role}`);
  return parts.join(' · ');
}

/** How to connect Claude Desktop, Claude Code and other MCP clients to /api/mcp with a key. */
export function ConnectAssistant() {
  const url = `${window.location.origin}/api/mcp`;
  const claudeCode = `claude mcp add --transport http cinemask ${url} --header "Authorization: Bearer cmk_YOUR_KEY"`;
  const desktop = JSON.stringify(
    { mcpServers: { cinemask: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${CINEMASK_AUTH}'], env: { CINEMASK_AUTH: 'Bearer cmk_YOUR_KEY' } } } },
    null,
    2,
  );
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Connect an AI assistant</h2>
        <p className="text-sm text-muted">
          Claude Desktop, Claude Code and other assistants that speak MCP can use Cinemask with one of your keys: search, request, check on requests and movie nights, and (for managers) sort out stuck downloads.
          They get only what the key allows, so make one just for them. A read-only key kept to <em>Library and discover</em> is a safe start.
        </p>
      </div>
      <Field label="Address">
        <div className="flex gap-2">
          <code className="input flex-1 overflow-x-auto whitespace-nowrap">{url}</code>
          <button className="btn-secondary px-2 text-xs" onClick={() => copy(url)}>
            Copy
          </button>
        </div>
      </Field>
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs font-medium text-muted">
          Claude Code
          <button className="btn-secondary px-2 py-0.5 text-xs" onClick={() => copy(claudeCode)}>
            Copy
          </button>
        </div>
        <pre className="overflow-x-auto rounded bg-surface-2 p-2 text-xs">{claudeCode}</pre>
      </div>
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs font-medium text-muted">
          Claude Desktop (Settings → Developer → Edit config)
          <button className="btn-secondary px-2 py-0.5 text-xs" onClick={() => copy(desktop)}>
            Copy
          </button>
        </div>
        <pre className="overflow-x-auto rounded bg-surface-2 p-2 text-xs">{desktop}</pre>
      </div>
      <p className="text-xs text-muted">
        Replace <code>cmk_YOUR_KEY</code> with your key. Changes an assistant makes show in the activity log with the key's name. See the{' '}
        <a className="text-accent" href="https://github.com/Spacegoose02/cinemask/blob/main/docs/ai-assistants.md" target="_blank" rel="noreferrer">
          AI assistants guide
        </a>
        .
      </p>
    </section>
  );
}
