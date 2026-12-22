import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { MediaGrid } from "../components/media";
import { Alert, Field, Toggle } from "../components/ui";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import type { MediaCardData, MediaKind } from "../lib/media";

type From = "favorites" | "list" | "titles";
interface Seed {
  kind: MediaKind;
  tmdbId: number;
  title: string;
  year: number | null;
}
type Rec = MediaCardData & {
  tmdbId: number;
  because?: string[];
  reason?: string;
};
interface Result {
  seeds: Seed[];
  results: Rec[];
}
interface Pick {
  kind: MediaKind;
  tmdbId: number;
  title: string;
  year: number | string | null;
}

const MAX_PICKS = 12;
/** Picked titles are kept on this device, so the page opens on them next time. */
const PICKS_KEY = "cinemask-for-you-picks";
const ref = (p: { kind: MediaKind; tmdbId: number }) => `${p.kind}:${p.tmdbId}`;

function storedPicks(): Pick[] {
  try {
    const v = JSON.parse(localStorage.getItem(PICKS_KEY) ?? "[]") as Pick[];
    return Array.isArray(v)
      ? v
          .filter(
            (p) =>
              (p.kind === "movie" || p.kind === "show") &&
              Number.isInteger(p.tmdbId),
          )
          .slice(0, MAX_PICKS)
      : [];
  } catch {
    return [];
  }
}

/** Search for a movie or show and add it to the picks. */
function AddPick({
  onAdd,
  disabled,
}: {
  onAdd: (p: Pick) => void;
  disabled: boolean;
}) {
  const [q, setQ] = useState("");
  const res = useQuery({
    queryKey: ["search", q],
    queryFn: () =>
      api<{ results: (MediaCardData & { tmdbId: number })[] }>(
        `/api/search?q=${encodeURIComponent(q)}`,
      ),
    enabled: q.trim().length > 1,
  });
  return (
    <div className="space-y-2">
      <input
        className="input"
        value={q}
        disabled={disabled}
        onChange={(e) => setQ(e.target.value)}
        placeholder={
          disabled
            ? t("That’s the most titles at once")
            : t("Search for a movie or show you love")
        }
        aria-label={t("Add a favorite")}
      />
      {q.trim().length > 1 && res.data && (
        <ul className="max-h-60 overflow-auto rounded border border-border">
          {res.data.results
            .filter((r) => r.tmdbId)
            .slice(0, 8)
            .map((r) => (
              <li
                key={ref(r)}
                className="flex items-center justify-between gap-2 border-b border-border px-2 py-1.5 text-sm last:border-0"
              >
                <span className="truncate">
                  {r.title}{" "}
                  <span className="text-muted">
                    ({r.year ?? "?"}) ·{" "}
                    {r.kind === "movie" ? t("Movie") : t("Series")}
                  </span>
                </span>
                <button
                  className="btn-secondary px-2 py-1 text-xs"
                  onClick={() => {
                    onAdd({
                      kind: r.kind,
                      tmdbId: r.tmdbId,
                      title: r.title,
                      year: r.year,
                    });
                    setQ("");
                  }}
                >
                  {t("Add")}
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}

/** Under each card: why it was picked. */
function Why({ item }: { item: Rec }) {
  if (item.reason)
    return (
      <p className="mt-1 line-clamp-3 text-xs text-muted">{item.reason}</p>
    );
  if (!item.because?.length) return null;
  const names = item.because.slice(0, 2).join(", ");
  return (
    <p className="mt-1 line-clamp-2 text-xs text-muted">
      {t("Because you like {names}", {
        names:
          item.because.length > 2
            ? `${names} +${item.because.length - 2}`
            : names,
      })}
    </p>
  );
}

/**
 * Recommendations from what a person loves: their ratings and watchlist, one of the shared lists, or
 * titles they pick. TMDB's picks show straight away; with the assistant on, Buster can choose instead,
 * with a reason for each and room to say what they're in the mood for.
 */
export function ForYouPage() {
  const [params, setParams] = useSearchParams();
  const from =
    (["favorites", "list", "titles"] as const).find(
      (f) => f === params.get("from"),
    ) ?? "favorites";
  const listId = Number(params.get("list")) || null;
  const kind =
    params.get("kind") === "movie" || params.get("kind") === "show"
      ? (params.get("kind") as MediaKind)
      : null;
  const hideOnServer = params.get("hide") === "1";
  const update = (next: Record<string, string | null>) => {
    const q = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null) q.delete(k);
      else q.set(k, v);
    }
    setParams(q, { replace: true });
  };

  // "More like this" links bring titles in the address; otherwise the picks saved on this device.
  const [picks, setPicksState] = useState<Pick[]>(storedPicks);
  const linked = params.get("titles");
  const [seenLink, setSeenLink] = useState<string | null>(null);
  if (linked && linked !== seenLink) {
    // Adjusting state while rendering (no effect): React re-renders straight away with the link merged in.
    setSeenLink(linked);
    const refs = linked
      .split(",")
      .map((r) => r.split(":"))
      .filter(([k, id]) => (k === "movie" || k === "show") && Number(id) > 0)
      .map(([k, id]) => ({
        kind: k as MediaKind,
        tmdbId: Number(id),
        title: "",
        year: null,
      }));
    const have = new Set(picks.map(ref));
    setPicksState(
      [...refs.filter((r) => !have.has(ref(r))), ...picks].slice(0, MAX_PICKS),
    );
  }
  const setPicks = (next: Pick[]) => {
    setPicksState(next);
    try {
      localStorage.setItem(PICKS_KEY, JSON.stringify(next));
    } catch {
      /* private mode: picks last until the page closes */
    }
  };

  const [prompt, setPrompt] = useState("");
  const ai = useQuery({
    queryKey: ["recommendations-ai"],
    queryFn: () =>
      api<{ available: boolean; name: string }>("/api/recommendations/ai"),
  });
  const lists = useQuery({
    queryKey: ["lists"],
    queryFn: () =>
      api<{ id: number; name: string; itemCount: number }[]>("/api/lists"),
    enabled: from === "list",
  });

  const source = (): Record<string, string> | null => {
    if (from === "list") return listId ? { from, list: String(listId) } : null;
    if (from === "titles")
      return picks.length ? { from, titles: picks.map(ref).join(",") } : null;
    return { from };
  };
  const src = source();
  const qs = src
    ? new URLSearchParams({
        ...src,
        ...(kind ? { kind } : {}),
        ...(hideOnServer ? { hideOnServer: "true" } : {}),
      }).toString()
    : null;
  const pooled = useQuery({
    queryKey: ["recommendations", qs],
    queryFn: () => api<Result>(`/api/recommendations?${qs}`),
    enabled: qs !== null,
  });

  // Buster's picks belong to the starting point they were asked for; changing it shows quick picks again.
  const asked = useMutation({
    mutationFn: (_for: string | null) =>
      api<Result>("/api/recommendations/ai", {
        body: {
          from,
          ...(from === "list" ? { list: listId } : {}),
          ...(from === "titles"
            ? {
                titles: picks.map(({ kind: k, tmdbId }) => ({
                  kind: k,
                  tmdbId,
                })),
              }
            : {}),
          ...(kind ? { kind } : {}),
          hideOnServer,
          ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        },
      }),
  });
  /** Names for picks that came from a link, as the server looked them up. */
  const label = (p: Pick) =>
    p.title ||
    pooled.data?.seeds.find((x) => ref(x) === ref(p))?.title ||
    t("Loading…");
  const year = (p: Pick) =>
    p.year ?? pooled.data?.seeds.find((x) => ref(x) === ref(p))?.year ?? null;

  const name = ai.data?.name ?? "Buster";
  const aiResult =
    asked.data && asked.variables === qs ? asked.data : undefined;
  const shown = aiResult ?? pooled.data;
  // Buster can also go on a description alone, with no titles picked.
  const canAsk = Boolean(src) || (from === "titles" && Boolean(prompt.trim()));
  const tabs: [From, string][] = [
    ["favorites", t("My favorites")],
    ["titles", t("Titles I pick")],
    ["list", t("A list")],
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t("For you")}</h1>
          <p className="text-sm text-muted">
            {t("Recommendations from the movies and shows you love.")}
          </p>
        </div>
        <div className="flex overflow-hidden rounded-md border border-border">
          {([null, "movie", "show"] as const).map((k) => (
            <button
              key={k ?? "all"}
              onClick={() => update({ kind: k })}
              className={`px-3 py-1.5 text-sm ${kind === k ? "bg-accent text-accent-fg" : "bg-surface-2 text-muted"}`}
            >
              {t(k === "movie" ? "Movies" : k === "show" ? "TV shows" : "Both")}
            </button>
          ))}
        </div>
      </div>

      <div className="card space-y-4">
        <div>
          <div className="label">{t("Start from")}</div>
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {tabs.map(([f, label]) => (
              <button
                key={f}
                role="tab"
                aria-selected={from === f}
                onClick={() => update({ from: f })}
                className={`rounded-full border px-3 py-1 text-sm ${from === f ? "border-accent bg-accent text-accent-fg" : "border-border bg-surface-2 text-muted hover:text-text"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {from === "favorites" && (
          <p className="text-sm text-muted">
            {t(
              "Uses the titles you rated four or five stars, and what’s on your watchlist.",
            )}
          </p>
        )}

        {from === "titles" && (
          <div className="space-y-2">
            {picks.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {picks.map((p) => (
                  <span
                    key={ref(p)}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 py-0.5 pl-2.5 pr-1 text-xs"
                  >
                    {label(p)}
                    {year(p) ? (
                      <span className="text-muted">({year(p)})</span>
                    ) : null}
                    <button
                      className="rounded-full px-1 text-muted hover:text-danger"
                      aria-label={t("Remove {title}", { title: label(p) })}
                      onClick={() =>
                        setPicks(picks.filter((x) => ref(x) !== ref(p)))
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
                <button
                  className="px-1 text-xs text-muted hover:text-accent"
                  onClick={() => setPicks([])}
                >
                  {t("Clear")}
                </button>
              </div>
            )}
            <AddPick
              disabled={picks.length >= MAX_PICKS}
              onAdd={(p) =>
                !picks.some((x) => ref(x) === ref(p)) && setPicks([...picks, p])
              }
            />
          </div>
        )}

        {from === "list" && (
          <Field
            label={t("List")}
            hint={t("Up to 12 titles from across the list are used.")}
          >
            <select
              className="input"
              value={listId ?? ""}
              onChange={(e) => update({ list: e.target.value || null })}
            >
              <option value="">{t("Pick a list…")}</option>
              {(lists.data ?? []).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.itemCount})
                </option>
              ))}
            </select>
          </Field>
        )}

        <Toggle
          label={t("Hide what’s already on the server")}
          checked={hideOnServer}
          onChange={(v) => update({ hide: v ? "1" : null })}
        />

        {ai.data?.available && (
          <div className="space-y-2 border-t border-border pt-4">
            <Field
              label={t("Ask {name}", { name })}
              hint={t(
                "Optional: say what you’re in the mood for. {name} picks titles and says why.",
                { name },
              )}
            >
              <textarea
                className="input min-h-[4rem]"
                maxLength={500}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={t(
                  "Something funny and short for a family night, nothing scary",
                )}
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <button
                className="btn-primary"
                disabled={!canAsk || asked.isPending}
                onClick={() => asked.mutate(qs)}
              >
                {asked.isPending
                  ? t("{name} is thinking…", { name })
                  : t("Ask {name} for picks", { name })}
              </button>
              {aiResult && (
                <button className="btn-secondary" onClick={() => asked.reset()}>
                  {t("Back to quick picks")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {asked.error && asked.variables === qs && (
        <Alert>{(asked.error as Error).message}</Alert>
      )}
      {pooled.error && !aiResult && (
        <Alert>{(pooled.error as Error).message}</Alert>
      )}
      {!src && !aiResult && (
        <Alert kind="info">
          {from === "list"
            ? t("Pick a list to get recommendations from it.")
            : t("Add a few movies or shows you love to get started.")}
        </Alert>
      )}
      {src && pooled.data && !pooled.data.seeds.length && !aiResult && (
        <Alert kind="info">
          {from === "favorites"
            ? t(
                "Rate a few titles four or five stars, or add some to your watchlist, and recommendations show up here. You can also pick titles yourself.",
              )
            : t("Nothing to go on yet.")}
        </Alert>
      )}
      {shown && shown.seeds.length > 0 && shown.results.length === 0 && (
        <Alert kind="info">
          {t(
            "No recommendations turned up. Try other titles, or both movies and shows.",
          )}
        </Alert>
      )}

      {shown && shown.results.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-lg font-semibold">
            {aiResult ? t("{name}’s picks", { name }) : t("Recommended")}
          </h2>
          <MediaGrid items={shown.results} extra={(i) => <Why item={i} />} />
        </div>
      )}
      {(pooled.isFetching || asked.isPending) && !shown && (
        <div className="text-muted">{t("Loading…")}</div>
      )}
    </div>
  );
}
