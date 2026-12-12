import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { poster, serverName } from "../lib/media";
import { Modal } from "./Modal";
import { Alert } from "./ui";

interface Custom {
  overview: string | null;
  poster: string | null;
  backdrop: string | null;
}

type Saved = Custom & {
  servers: { server: string; ok: boolean; error?: string }[];
};
type ImageField = "poster" | "backdrop";

const ACCEPT = "image/jpeg,image/png,image/webp";
const MAX_BYTES = 10 * 1024 * 1024;

/** One picture: what's set now, a link to paste, an upload, and going back to the provider's. */
function ImageInput({
  field,
  label,
  value,
  busy,
  onLink,
  onUpload,
  onReset,
}: {
  field: ImageField;
  label: string;
  value: string | null;
  busy: boolean;
  onLink: (url: string) => void;
  onUpload: (f: File) => void;
  onReset: () => void;
}) {
  const [url, setUrl] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const src = poster(value, field === "poster" ? "w185" : "w500");
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">{label}</div>
      <div className="flex items-start gap-3">
        <div
          className={`shrink-0 overflow-hidden rounded border border-border bg-surface-2 ${field === "poster" ? "aspect-[2/3] w-20" : "aspect-video w-36"}`}
        >
          {src ? (
            <img src={src} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center p-1 text-center text-[11px] text-muted">
              {t("None set")}
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex gap-2">
            <input
              className="input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t("https:// link to an image")}
              aria-label={t("{label} link", { label })}
            />
            <button
              className="btn-secondary shrink-0"
              disabled={!url.startsWith("https://") || busy}
              onClick={() => {
                onLink(url.trim());
                setUrl("");
              }}
            >
              {t("Use link")}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <label
              className={`btn-secondary cursor-pointer ${busy ? "pointer-events-none opacity-50" : ""}`}
            >
              {t("Upload…")}
              <input
                ref={file}
                type="file"
                accept={ACCEPT}
                className="hidden"
                onChange={() => {
                  const f = file.current?.files?.[0];
                  if (f) onUpload(f);
                  if (file.current) file.current.value = "";
                }}
              />
            </label>
            {value && (
              <button
                className="btn-secondary"
                disabled={busy}
                onClick={onReset}
              >
                {t("Remove")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SummaryField({
  saved,
  busy,
  onSave,
}: {
  saved: string | null;
  busy: boolean;
  onSave: (text: string | null) => void;
}) {
  const [overview, setOverview] = useState(saved ?? "");
  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium" htmlFor="custom-overview">
        {t("Summary")}
      </label>
      <textarea
        id="custom-overview"
        className="input min-h-32"
        maxLength={5000}
        value={overview}
        onChange={(e) => setOverview(e.target.value)}
        placeholder={t("What is this show or movie about?")}
      />
      <div className="flex gap-2">
        <button
          className="btn-primary"
          disabled={busy || overview.trim() === (saved ?? "")}
          onClick={() => onSave(overview.trim() || null)}
        >
          {t("Save summary")}
        </button>
        {saved && (
          <button
            className="btn-secondary"
            disabled={busy}
            onClick={() => onSave(null)}
          >
            {t("Remove")}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Write a title's summary and set its poster and backdrop, for titles TMDB has nothing for (YouTube
 * shows on Plex, home videos). What's written here stays through metadata refreshes and library syncs.
 * `base` is the title's details endpoint; `withPoster` is off where the page has its own poster picker.
 */
export function MetadataEditor({
  base,
  title,
  withPoster = true,
  onClose,
}: {
  base: string;
  title: string;
  withPoster?: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["custom-metadata", base],
    queryFn: () => api<Custom>(base),
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{
    kind: "error" | "success";
    text: string;
  } | null>(null);
  const run = async (fn: () => Promise<Saved>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      qc.setQueryData(["custom-metadata", base], {
        overview: r.overview,
        poster: r.poster,
        backdrop: r.backdrop,
      });
      const servers = r.servers
        .map((s) => `${serverName(s.server)}: ${s.ok ? t("updated") : s.error}`)
        .join(" · ");
      setMsg({
        kind: r.servers.some((s) => !s.ok) ? "error" : "success",
        text: [done, servers].filter(Boolean).join(" "),
      });
      await qc.invalidateQueries({
        predicate: (x) =>
          ["media", "library", "home-row", "search"].includes(
            x.queryKey[0] as string,
          ),
      });
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const patch = (body: Partial<Custom>, done: string) =>
    run(() => api<Saved>(base, { method: "PATCH", body }), done);
  const upload = (field: ImageField, f: File) => {
    if (f.size > MAX_BYTES)
      return setMsg({ kind: "error", text: t("That image is over 10 MB.") });
    if (!ACCEPT.split(",").includes(f.type))
      return setMsg({
        kind: "error",
        text: t("Upload a JPEG, PNG or WebP image"),
      });
    void run(
      () =>
        api<Saved>(`${base}/${field}`, {
          method: "PUT",
          raw: f,
          headers: { "content-type": f.type },
        }),
      t("Saved."),
    );
  };
  const image = (field: ImageField, label: string) => (
    <ImageInput
      field={field}
      label={label}
      value={q.data?.[field] ?? null}
      busy={busy}
      onLink={(url) => void patch({ [field]: url }, t("Saved."))}
      onUpload={(f) => upload(field, f)}
      onReset={() => void patch({ [field]: null }, t("Removed."))}
    />
  );

  return (
    <Modal title={t("Edit details for {title}", { title })} onClose={onClose}>
      {q.error && <Alert>{(q.error as Error).message}</Alert>}
      {q.data && (
        <div className="space-y-5">
          {/* Keyed on the saved text, so saving or removing it starts the box over from what's stored. */}
          <SummaryField
            key={q.data.overview ?? ""}
            saved={q.data.overview}
            busy={busy}
            onSave={(text) =>
              void patch(
                { overview: text },
                text ? t("Summary saved.") : t("Summary removed."),
              )
            }
          />
          {withPoster && image("poster", t("Poster"))}
          {image("backdrop", t("Backdrop"))}
          <p className="text-xs text-muted">
            {t(
              "JPEG, PNG or WebP, up to 10 MB. Metadata refreshes and library syncs keep what you set here.",
            )}
          </p>
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
        </div>
      )}
    </Modal>
  );
}
