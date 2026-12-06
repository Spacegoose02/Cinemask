import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';

type Item =
  | { type: 'user'; text: string }
  | { type: 'assistant'; text: string }
  | { type: 'notice'; text: string }
  | { type: 'action'; id: string; tool: string; summary: string; status: 'waiting' | 'done' | 'cancelled' | 'failed'; result?: string };

interface Chat {
  id: number;
  title: string;
  items: Item[];
  waiting: boolean;
}

export const AVATAR = '/logo-128.png';

const ASK_EVENT = 'cinemask:ask-buster';

/** Opens Buster's chat and starts a new conversation with this message, e.g. from movie night's "Ask Buster". */
export function askBuster(text: string) {
  window.dispatchEvent(new CustomEvent<string>(ASK_EVENT, { detail: text }));
}

/** Whether Buster is turned on for this person, and his name. */
export const useAssistantStatus = () => useQuery({ queryKey: ['assistant-status'], queryFn: () => api<{ name: string; available: boolean }>('/api/assistant/status'), staleTime: 60_000 });

/** The floating raccoon button and Buster's chat panel. Shown only when an admin turned Buster on for this person's role. */
export function AssistantLauncher() {
  const status = useAssistantStatus();
  const [open, setOpen] = useState(false);
  const [seed, setSeed] = useState<{ text: string; at: number } | null>(null);
  useEffect(() => {
    const onAsk = (e: Event) => {
      setSeed({ text: (e as CustomEvent<string>).detail, at: Date.now() });
      setOpen(true);
    };
    window.addEventListener(ASK_EVENT, onAsk);
    return () => window.removeEventListener(ASK_EVENT, onAsk);
  }, []);
  if (!status.data?.available) return null;
  return (
    <>
      {!open && (
        <button
          className="fixed right-4 bottom-20 z-20 flex h-14 w-14 items-center justify-center rounded-full border border-border bg-surface shadow-lg transition hover:scale-105 md:right-6 md:bottom-6"
          onClick={() => setOpen(true)}
          aria-label={`Chat with ${status.data.name}`}
          title={`Chat with ${status.data.name}`}
        >
          <img src={AVATAR} alt="" className="h-11 w-11" />
        </button>
      )}
      {open && (
        <AssistantPanel
          name={status.data.name}
          seed={seed}
          onClose={() => {
            setOpen(false);
            setSeed(null);
          }}
        />
      )}
    </>
  );
}

function AssistantPanel({ name, seed, onClose }: { name: string; seed: { text: string; at: number } | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [chatId, setChatId] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const chats = useQuery({ queryKey: ['assistant-chats'], queryFn: () => api<{ id: number; title: string; updatedAt: number }[]>('/api/assistant/chats') });
  const chat = useQuery({ queryKey: ['assistant-chat', chatId], queryFn: () => api<Chat>(`/api/assistant/chats/${chatId}`), enabled: chatId !== null });

  const settle = (c: Chat) => {
    qc.setQueryData(['assistant-chat', c.id], c);
    setChatId(c.id);
    void qc.invalidateQueries({ queryKey: ['assistant-chats'] });
  };
  const onFail = (e: Error) => {
    setError(e.message);
    // The server keeps a note of what went wrong in the chat itself.
    if (chatId !== null) void qc.invalidateQueries({ queryKey: ['assistant-chat', chatId] });
  };

  const send = useMutation({
    // A fresh message (from "Ask Buster" elsewhere in the app) always starts a new chat.
    mutationFn: ({ text, fresh }: { text: string; fresh?: boolean }) =>
      chatId === null || fresh ? api<Chat>('/api/assistant/chats', { body: { text } }) : api<Chat>(`/api/assistant/chats/${chatId}/messages`, { body: { text } }),
    onMutate: ({ text }) => {
      setError(null);
      setOptimistic(text);
      setDraft('');
    },
    onSuccess: settle,
    onError: (e: Error, { text }) => {
      setDraft(text);
      onFail(e);
    },
    onSettled: () => setOptimistic(null),
  });
  const decide = useMutation({
    mutationFn: (v: { id: string; approve: boolean }) => api<Chat>(`/api/assistant/chats/${chatId}/actions/${encodeURIComponent(v.id)}`, { body: { approve: v.approve } }),
    onMutate: () => setError(null),
    onSuccess: settle,
    onError: onFail,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/assistant/chats/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setChatId(null);
      void qc.invalidateQueries({ queryKey: ['assistant-chats'] });
    },
  });

  const busy = send.isPending || decide.isPending;
  const items = chatId === null ? [] : (chat.data?.items ?? []);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' });
  }, [items.length, optimistic, busy]);

  // Asked from elsewhere in the app: start a new chat with that message, once.
  const seeded = useRef(0);
  useEffect(() => {
    if (!seed || seeded.current === seed.at) return;
    seeded.current = seed.at;
    setChatId(null);
    send.mutate({ text: seed.text, fresh: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = () => {
    const text = draft.trim();
    if (text && !busy) send.mutate({ text });
  };

  return (
    <div
      className="fixed inset-x-2 bottom-20 z-30 flex h-[min(42rem,calc(100vh-7rem))] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl md:inset-x-auto md:right-6 md:bottom-6 md:w-[26rem]"
      role="dialog"
      aria-label={`Chat with ${name}`}
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <img src={AVATAR} alt="" className="h-8 w-8" />
        <span className="font-semibold">{name}</span>
        <select
          className="input ml-auto w-36 py-1 text-xs"
          value={chatId ?? ''}
          onChange={(e) => {
            setError(null);
            setChatId(e.target.value ? Number(e.target.value) : null);
          }}
          aria-label="Earlier chats"
        >
          <option value="">New chat</option>
          {(chats.data ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        {chatId !== null && (
          <button className="btn-secondary px-2 py-1 text-xs" onClick={() => remove.mutate(chatId)} title="Delete this chat" aria-label="Delete this chat">
            🗑
          </button>
        )}
        <button className="btn-secondary px-2 py-1 text-xs" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>

      <div ref={scroller} className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        {items.length === 0 && !optimistic && <Welcome name={name} onPick={(t) => send.mutate({ text: t })} disabled={busy} />}
        {items.map((it, i) => (
          <ChatItem key={i} item={it} busy={busy} onDecide={(approve) => it.type === 'action' && decide.mutate({ id: it.id, approve })} />
        ))}
        {optimistic && <Bubble mine>{optimistic}</Bubble>}
        {busy && (
          <div className="flex items-center gap-2 text-muted">
            <img src={AVATAR} alt="" className="h-6 w-6 animate-pulse" />
            {name} is thinking…
          </div>
        )}
        {error && <p className="rounded-md border border-danger/50 px-3 py-2 text-danger">{error}</p>}
      </div>

      <form
        className="flex gap-2 border-t border-border p-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          className="input max-h-32 min-h-10 flex-1 resize-none"
          rows={1}
          value={draft}
          placeholder={`Ask ${name}…`}
          maxLength={4000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button className="btn-primary" disabled={busy || !draft.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}

const STARTERS = ['Find us a good family movie for tonight', "What's new on the server?", 'Something like the last show I rated highly', 'Why is my download stuck?'];

function Welcome({ name, onPick, disabled }: { name: string; onPick: (t: string) => void; disabled: boolean }) {
  return (
    <div className="space-y-3 py-4 text-center">
      <img src={AVATAR} alt="" className="mx-auto h-20 w-20" />
      <p>
        Hi, I'm {name}! I can find something to watch, request movies and shows, and help sort out stuck downloads. I'll always ask before I change anything.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {STARTERS.map((s) => (
          <button key={s} className="btn-secondary text-xs" disabled={disabled} onClick={() => onPick(s)}>
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

function Bubble({ mine, children }: { mine?: boolean; children: ReactNode }) {
  return (
    <div className={`flex gap-2 ${mine ? 'justify-end' : ''}`}>
      {!mine && <img src={AVATAR} alt="" className="mt-1 h-6 w-6 shrink-0" />}
      <div className={`max-w-[85%] rounded-2xl px-3 py-2 wrap-anywhere ${mine ? 'bg-accent text-accent-fg whitespace-pre-wrap' : 'bg-bg'}`}>{children}</div>
    </div>
  );
}

function ChatItem({ item, busy, onDecide }: { item: Item; busy: boolean; onDecide: (approve: boolean) => void }) {
  if (item.type === 'user') return <Bubble mine>{item.text}</Bubble>;
  if (item.type === 'assistant')
    return (
      <Bubble>
        <Markdown text={item.text} />
      </Bubble>
    );
  if (item.type === 'notice') return <p className="text-center text-xs text-muted">{item.text}</p>;
  const label = { waiting: null, done: '✓ Done', cancelled: 'Cancelled', failed: '✕ Failed' }[item.status];
  return (
    <div className="ml-8 space-y-2 rounded-xl border border-border p-3">
      <p className="font-medium">{item.summary}</p>
      {item.status === 'waiting' ? (
        <div className="flex gap-2">
          <button className="btn-primary" disabled={busy} onClick={() => onDecide(true)}>
            Confirm
          </button>
          <button className="btn-secondary" disabled={busy} onClick={() => onDecide(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <p className={`text-xs ${item.status === 'done' ? 'text-success' : item.status === 'failed' ? 'text-danger' : 'text-muted'}`}>
          {label}
          {item.result ? `: ${item.result}` : ''}
        </p>
      )}
    </div>
  );
}

/** Just enough Markdown for chat replies: paragraphs, bullet lists, **bold**, *italics* and in-app links. Never raw HTML. */
function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul className="list-disc space-y-1 pl-5" key={blocks.length}>{list.map((l, i) => <li key={i}>{inline(l)}</li>)}</ul>);
    list = [];
  };
  for (const line of text.split('\n')) {
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      list.push(bullet[1]!);
      continue;
    }
    flush();
    if (line.trim()) {
      const heading = /^#{1,6}\s+(.*)$/.exec(line);
      blocks.push(
        <p key={blocks.length} className={heading ? 'font-semibold' : undefined}>
          {inline(heading ? heading[1]! : line)}
        </p>,
      );
    }
  }
  flush();
  return <div className="space-y-2">{blocks}</div>;
}

function inline(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const k = out.length;
    if (m[1] !== undefined) {
      const href = m[2]!;
      // Only links inside the app (never /api) or to ordinary websites.
      if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/api')) out.push(<Link key={k} to={href} className="text-accent underline">{m[1]}</Link>);
      else if (/^https:\/\//i.test(href)) out.push(<a key={k} href={href} target="_blank" rel="noreferrer noopener" className="text-accent underline">{m[1]}</a>);
      else out.push(m[1]);
    } else if (m[3] !== undefined) out.push(<strong key={k}>{m[3]}</strong>);
    else if (m[4] !== undefined) out.push(<em key={k}>{m[4]}</em>);
    else out.push(<code key={k} className="rounded bg-surface px-1 font-mono text-xs">{m[5]}</code>);
    last = re.lastIndex;
  }
  if (last < s.length) out.push(s.slice(last));
  return out.map((n, i) => <Fragment key={i}>{n}</Fragment>);
}
