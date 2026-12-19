import { connectError, fetchJson, IntegrationError, normalizeResolution } from './http.js';
import type { MediaKind } from '../db/schema.js';
import { rollUpViews, sumSizes, type LiveSession, type MediaServerClient, type ServerFile, type ServerItem } from './mediaserver.js';

type JfStream = { Type: string; Height?: number; Width?: number };

interface JfItem {
  Id: string;
  Type: string;
  Name: string;
  ProductionYear?: number;
  DateCreated?: string;
  ProviderIds?: Record<string, string>;
  MediaStreams?: JfStream[];
  /** Each version of the item: its size, and its streams (the same as MediaStreams for the first). */
  MediaSources?: { Size?: number; MediaStreams?: JfStream[] }[];
  SeriesId?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  Tags?: string[];
  UserData?: { PlayCount?: number; Played?: boolean; LastPlayedDate?: string };
}

const plays = (i: JfItem) => ({
  viewCount: i.UserData ? Math.max(i.UserData.PlayCount ?? 0, i.UserData.Played ? 1 : 0) : null,
  lastViewedAt: i.UserData?.LastPlayedDate ? Date.parse(i.UserData.LastPlayedDate) : null,
});

/**
 * The video's height as its resolution class goes: a widescreen 1080p film is 1920×800, so the
 * width counts too (as 16:9), or it would pass for 720p, and a cropped 720p one for SD.
 */
function height(item: JfItem): number | undefined {
  const v = (item.MediaStreams ?? item.MediaSources?.[0]?.MediaStreams)?.find((s) => s.Type === 'Video');
  if (!v?.Height && !v?.Width) return undefined;
  return Math.max(v.Height ?? 0, Math.round(((v.Width ?? 0) * 9) / 16));
}

const jfSize = (item: JfItem) => sumSizes((item.MediaSources ?? []).map((s) => s.Size));

export class JellyfinClient implements MediaServerClient {
  /** The name errors use. */
  protected readonly service: string = 'Jellyfin';

  constructor(
    protected readonly url: string,
    protected readonly apiKey: string,
  ) {}

  /** How the API key is sent. Emby reads its own header. */
  protected auth(): Record<string, string> {
    return { Authorization: `MediaBrowser Token="${this.apiKey}"` };
  }

  protected get<T>(path: string) {
    const base = this.url.replace(/\/+$/, '');
    return fetchJson<T>(this.service, `${base}${path}`, { headers: { ...this.auth(), Accept: 'application/json' } }, 60_000);
  }

  /** Every account on the server, with its admin flag. */
  protected listUsers(): Promise<{ Id: string; Name: string; Policy?: { IsAdministrator?: boolean } }[]> {
    return this.get('/Users');
  }

  async test() {
    const info = await this.get<{ ServerName: string; Version: string; Id: string }>('/System/Info');
    return { name: info.ServerName, version: info.Version, machineId: info.Id };
  }

  async refresh() {
    const base = this.url.replace(/\/+$/, '');
    await fetch(`${base}/Library/Refresh`, { method: 'POST', headers: this.auth(), signal: AbortSignal.timeout(10_000) });
  }

  /** Jellyfin's user accounts, for linking one to a Cinemask user (its favourites are their watchlist). */
  async users(): Promise<{ id: string; name: string }[]> {
    const users = await this.listUsers();
    return users.map((u) => ({ id: u.Id, name: u.Name }));
  }

  /** A user's favourite movies and shows, with their TMDB ids when Jellyfin knows them. */
  async favorites(userId: string): Promise<{ kind: 'movie' | 'show'; title: string; tmdbId: number | null }[]> {
    const r = await this.get<{ Items: { Name: string; Type: string; ProviderIds?: Record<string, string> }[] }>(
      `/Users/${encodeURIComponent(userId)}/Items?Recursive=true&Filters=IsFavorite&IncludeItemTypes=Movie,Series&Fields=ProviderIds&Limit=500`,
    );
    return r.Items.map((i) => {
      const tmdb = Number(i.ProviderIds?.Tmdb ?? i.ProviderIds?.tmdb);
      return { kind: i.Type === 'Movie' ? ('movie' as const) : ('show' as const), title: i.Name, tmdbId: Number.isInteger(tmdb) && tmdb > 0 ? tmdb : null };
    });
  }

  /** Watched state lives per user in Jellyfin; read it as the first administrator, like Plex's server account. */
  private async adminUserId(): Promise<string | null> {
    try {
      const users = await this.listUsers();
      return (users.find((u) => u.Policy?.IsAdministrator) ?? users[0])?.Id ?? null;
    } catch {
      return null;
    }
  }

  async fetchLibrary(): Promise<ServerItem[]> {
    // MediaSources carries each file's size and its streams, so MediaStreams isn't asked for as well.
    const fields = 'Fields=ProviderIds,MediaSources,DateCreated,ProductionYear,Tags';
    const userId = await this.adminUserId();
    const asUser = userId ? `&UserId=${encodeURIComponent(userId)}` : '';
    const top = await this.get<{ Items: JfItem[] }>(`/Items?Recursive=true&IncludeItemTypes=Movie,Series&${fields}${asUser}`);
    const byId = new Map<string, ServerItem>();
    const items: ServerItem[] = top.Items.map((i) => {
      const num = (v?: string) => (v && /^\d+$/.test(v) ? Number(v) : null);
      const item: ServerItem = {
        externalKey: i.Id,
        kind: i.Type === 'Movie' ? 'movie' : 'show',
        title: i.Name,
        year: i.ProductionYear ?? null,
        tmdbId: num(i.ProviderIds?.Tmdb),
        tvdbId: num(i.ProviderIds?.Tvdb),
        imdbId: i.ProviderIds?.Imdb ?? null,
        resolution: i.Type === 'Movie' ? normalizeResolution(height(i)) : null,
        addedAt: i.DateCreated ? Date.parse(i.DateCreated) : null,
        ...plays(i),
        labels: i.Tags ?? [],
        sizeBytes: i.Type === 'Movie' ? jfSize(i) : null,
        episodes: i.Type === 'Series' ? [] : undefined,
      };
      byId.set(i.Id, item);
      return item;
    });
    const eps = await this.get<{ Items: JfItem[] }>(`/Items?Recursive=true&IncludeItemTypes=Episode&Fields=MediaSources,DateCreated${asUser}`);
    for (const e of eps.Items) {
      const show = e.SeriesId ? byId.get(e.SeriesId) : undefined;
      if (!show || e.ParentIndexNumber === undefined || e.IndexNumber === undefined) continue;
      // A show counts as added when its newest episode was, so new episodes reach Recently added.
      if (e.DateCreated) show.addedAt = Math.max(show.addedAt ?? 0, Date.parse(e.DateCreated));
      show.episodes!.push({ season: e.ParentIndexNumber, episode: e.IndexNumber, title: e.Name, resolution: normalizeResolution(height(e)), ...plays(e), sizeBytes: jfSize(e) });
    }
    for (const item of items) rollUpViews(item);
    return items;
  }

  async itemFiles(id: string, kind: MediaKind): Promise<ServerFile[]> {
    type Stream = { Type: string; Codec?: string; Width?: number; Height?: number; Channels?: number };
    type Source = { Path?: string; Size?: number; Container?: string; Bitrate?: number; RunTimeTicks?: number; MediaStreams?: Stream[] };
    type Item = { ParentIndexNumber?: number; IndexNumber?: number; MediaSources?: Source[] };
    const q = kind === 'show' ? `ParentId=${encodeURIComponent(id)}&Recursive=true&IncludeItemTypes=Episode` : `Ids=${encodeURIComponent(id)}`;
    const r = await this.get<{ Items: Item[] }>(`/Items?${q}&Fields=MediaSources,Path`);
    const out: ServerFile[] = [];
    for (const i of r.Items ?? []) {
      for (const src of i.MediaSources ?? []) {
        if (!src.Path) continue;
        const video = src.MediaStreams?.find((s) => s.Type === 'Video');
        const audio = src.MediaStreams?.find((s) => s.Type === 'Audio');
        const h = video ? Math.max(video.Height ?? 0, Math.round(((video.Width ?? 0) * 9) / 16)) : 0;
        out.push({
          path: src.Path,
          size: src.Size ?? null,
          container: src.Container ?? null,
          resolution: h ? normalizeResolution(h) : null,
          width: video?.Width ?? null,
          height: video?.Height ?? null,
          videoCodec: video?.Codec ?? null,
          audioCodec: audio?.Codec ?? null,
          audioChannels: audio?.Channels ?? null,
          // Ticks are 100 ns.
          durationMin: src.RunTimeTicks ? Math.round(src.RunTimeTicks / 600_000_000) : null,
          bitrateKbps: src.Bitrate ? Math.round(src.Bitrate / 1000) : null,
          ...(kind === 'show' ? { season: i.ParentIndexNumber ?? null, episode: i.IndexNumber ?? null } : {}),
        });
      }
    }
    return out;
  }

  // ---------------- Writes: collections and posters ----------------

  protected async send(method: string, path: string, body?: string | Uint8Array, contentType?: string): Promise<Response> {
    const base = this.url.replace(/\/+$/, '');
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        body,
        headers: { ...this.auth(), Accept: 'application/json', ...(contentType ? { 'Content-Type': contentType } : {}) },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new IntegrationError(this.service, connectError(err));
    }
    if (!res.ok) throw new IntegrationError(this.service, `responded with HTTP ${res.status}`, res.status);
    return res;
  }

  async sessions(): Promise<LiveSession[]> {
    type S = {
      Id: string;
      UserName?: string;
      Client?: string;
      DeviceName?: string;
      RemoteEndPoint?: string;
      NowPlayingItem?: { Id: string; Name: string; Type: string; SeriesName?: string; SeriesId?: string; ParentIndexNumber?: number; IndexNumber?: number; ProductionYear?: number; RunTimeTicks?: number; Width?: number; Height?: number; MediaStreams?: { Type: string; Height?: number; Width?: number }[] };
      PlayState?: { PositionTicks?: number; IsPaused?: boolean; PlayMethod?: string };
      TranscodingInfo?: { IsVideoDirect?: boolean; IsAudioDirect?: boolean; Bitrate?: number };
    };
    const list = await this.get<S[]>('/Sessions?ActiveWithinSeconds=120');
    return list
      .filter((s) => s.NowPlayingItem)
      .map((s) => {
        const it = s.NowPlayingItem!;
        const kind = it.Type === 'Movie' ? 'movie' : it.Type === 'Episode' ? 'episode' : 'other';
        const method = s.PlayState?.PlayMethod;
        const t = s.TranscodingInfo;
        const decision = method === 'DirectPlay' ? 'direct' : method === 'Transcode' && !(t?.IsVideoDirect && t?.IsAudioDirect) ? 'transcode' : 'copy';
        const video = it.MediaStreams?.find((m) => m.Type === 'Video');
        const ip = (s.RemoteEndPoint ?? '').replace(/^::ffff:/, '');
        return {
          id: `${s.Id}:${it.Id}`,
          controlId: s.Id,
          user: s.UserName ?? 'Someone',
          kind,
          title: it.Name,
          show: kind === 'episode' ? (it.SeriesName ?? null) : null,
          season: kind === 'episode' ? (it.ParentIndexNumber ?? null) : null,
          episode: kind === 'episode' ? (it.IndexNumber ?? null) : null,
          year: it.ProductionYear ?? null,
          itemKey: kind === 'episode' ? (it.SeriesId ?? null) : it.Id,
          state: s.PlayState?.IsPaused ? 'paused' : 'playing',
          positionMs: Math.round((s.PlayState?.PositionTicks ?? 0) / 10_000),
          durationMs: Math.round((it.RunTimeTicks ?? 0) / 10_000),
          player: s.Client ?? null,
          platform: s.DeviceName ?? null,
          decision,
          quality: normalizeResolution(height({ MediaStreams: video ? [video] : [{ Type: 'Video', Width: it.Width, Height: it.Height }] } as JfItem)),
          bandwidthKbps: t?.Bitrate ? Math.round(t.Bitrate / 1000) : null,
          local: ip ? /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|fd|fe80)/.test(ip) : null,
        } satisfies LiveSession;
      });
  }

  async stopSession(controlId: string, reason: string) {
    await this.send('POST', `/Sessions/${encodeURIComponent(controlId)}/Message`, JSON.stringify({ Header: 'Cinemask', Text: reason, TimeoutMs: 10_000 }), 'application/json').catch(() => undefined);
    await this.send('POST', `/Sessions/${encodeURIComponent(controlId)}/Playing/Stop`);
  }

  /** Makes a Jellyfin account (for invites). Returns its id. */
  async createUser(name: string, password: string): Promise<string> {
    const r = (await (await this.send('POST', '/Users/New', JSON.stringify({ Name: name, Password: password }), 'application/json')).json()) as { Id: string };
    return r.Id;
  }

  async createCollection(name: string, ids: string[]): Promise<string> {
    const qs = new URLSearchParams({ Name: name, Ids: ids.join(',') });
    const r = (await (await this.send('POST', `/Collections?${qs.toString()}`)).json()) as { Id: string };
    return r.Id;
  }

  async collectionItems(id: string): Promise<string[]> {
    const r = await this.get<{ Items: { Id: string }[] }>(`/Items?ParentId=${encodeURIComponent(id)}`);
    return r.Items.map((i) => i.Id);
  }

  async addToCollection(id: string, ids: string[]) {
    if (ids.length) await this.send('POST', `/Collections/${encodeURIComponent(id)}/Items?Ids=${ids.map(encodeURIComponent).join(',')}`);
  }

  async removeFromCollection(id: string, ids: string[]) {
    if (ids.length) await this.send('DELETE', `/Collections/${encodeURIComponent(id)}/Items?Ids=${ids.map(encodeURIComponent).join(',')}`);
  }

  async renameItem(id: string, name: string) {
    const item = await this.get<Record<string, unknown>>(`/Items/${encodeURIComponent(id)}`);
    await this.send('POST', `/Items/${encodeURIComponent(id)}`, JSON.stringify({ ...item, Name: name }), 'application/json');
  }

  /** Adds or removes a tag on an item, keeping the rest of its details as they are. */
  async setTag(id: string, tag: string, remove = false) {
    const item = await this.get<Record<string, unknown> & { Tags?: string[] }>(`/Items/${encodeURIComponent(id)}`);
    const others = (item.Tags ?? []).filter((t) => t.toLowerCase() !== tag.toLowerCase());
    await this.send('POST', `/Items/${encodeURIComponent(id)}`, JSON.stringify({ ...item, Tags: remove ? others : [...others, tag] }), 'application/json');
  }

  async boxSets(): Promise<{ Id: string; Name: string; Overview?: string }[]> {
    const r = await this.get<{ Items: { Id: string; Name: string; Overview?: string }[] }>('/Items?Recursive=true&IncludeItemTypes=BoxSet&Fields=Overview');
    return r.Items;
  }

  async setPosterUrl(id: string, url: string) {
    await this.send('POST', `/Items/${encodeURIComponent(id)}/RemoteImages/Download?Type=Primary&ImageUrl=${encodeURIComponent(url)}`);
  }

  async uploadPoster(id: string, data: Buffer, contentType: string) {
    await this.send('POST', `/Items/${encodeURIComponent(id)}/Images/Primary`, data.toString('base64'), contentType);
  }

  async image(path: string): Promise<{ type: string; body: Buffer }> {
    const res = await this.send('GET', path);
    return { type: res.headers.get('content-type') ?? 'image/jpeg', body: Buffer.from(await res.arrayBuffer()) };
  }
}
