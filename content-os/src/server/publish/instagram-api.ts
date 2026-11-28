import { IG_GRAPH } from "./config";

/**
 * Typed client for the Instagram API with Instagram Login (graph.instagram.com)
 * content publishing endpoints. The access token travels only in the
 * Authorization header and is never included in errors or logs.
 */
export class GraphApiError extends Error {
  constructor(
    message: string,
    public readonly info: { status: number | null; code: string | null; subcode: string | null; retryable: boolean; tokenInvalid: boolean; quota: boolean; ambiguous: boolean },
  ) {
    super(message);
    this.name = "GraphApiError";
  }
}

export type ContainerStatus = "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";

export interface ReelContainerInput {
  videoUrl: string;
  caption: string;
  shareToFeed: boolean;
  coverUrl?: string | null;
  thumbOffsetMs?: number | null;
  aiGenerated?: boolean;
}

export interface MediaItem {
  id: string;
  caption?: string;
  timestamp?: string;
  permalink?: string;
  media_product_type?: string;
}

type FetchLike = typeof fetch;

/** Maps a Graph API error to retry/permanent semantics (codes from Meta's error reference). */
export function classifyGraphError(status: number | null, body: unknown): GraphApiError {
  const e = (body as { error?: { message?: string; code?: number | string; error_subcode?: number | string; error_user_msg?: string } } | null)?.error;
  const code = e?.code !== undefined ? String(e.code) : null;
  const subcode = e?.error_subcode !== undefined ? String(e.error_subcode) : null;
  const raw = (e?.error_user_msg || e?.message || (status ? `HTTP ${status}` : "network error")).replace(/access_token=[^&\s]+/g, "access_token=[redacted]");
  const tokenInvalid = code === "190";
  const quota = subcode === "2207042" || (code === "9" && /limit/i.test(raw));
  const rateLimited = ["4", "17", "32", "613"].includes(code ?? "");
  const transient = ["1", "2"].includes(code ?? "") || (status !== null && status >= 500);
  const retryable = !tokenInvalid && (quota || rateLimited || transient || status === null);
  return new GraphApiError(raw.slice(0, 500), { status, code, subcode, retryable, tokenInvalid, quota, ambiguous: status === null });
}

export class InstagramPublisher {
  constructor(
    private readonly accessToken: string,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly opts: { timeoutMs?: number } = {},
  ) {}

  private url(path: string, query?: Record<string, string>) {
    const u = new URL(`${IG_GRAPH.host}/${IG_GRAPH.version}/${path}`);
    for (const [k, v] of Object.entries(query ?? {})) u.searchParams.set(k, v);
    return u;
  }

  private async call<T>(method: "GET" | "POST", url: URL, body?: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${this.accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
      });
    } catch (err) {
      // Timeouts and network errors: the request may or may not have been applied.
      throw classifyGraphError(null, { error: { message: err instanceof Error ? `Network error: ${err.message}` : "Network error" } });
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) throw classifyGraphError(res.status, json);
    return json as T;
  }

  /** POST /{ig-user-id}/media with media_type=REELS. Returns the container id. */
  async createReelContainer(igUserId: string, input: ReelContainerInput): Promise<string> {
    const body: Record<string, unknown> = { media_type: "REELS", video_url: input.videoUrl, caption: input.caption, share_to_feed: input.shareToFeed };
    // If both are given Meta uses cover_url and ignores thumb_offset; send one.
    if (input.coverUrl) body.cover_url = input.coverUrl;
    else if (input.thumbOffsetMs) body.thumb_offset = input.thumbOffsetMs;
    if (input.aiGenerated) body.is_ai_generated = true;
    const r = await this.call<{ id?: string }>("POST", this.url(`${igUserId}/media`), body);
    if (!r?.id) throw new GraphApiError("Meta did not return a container id", { status: 200, code: null, subcode: null, retryable: false, tokenInvalid: false, quota: false, ambiguous: true });
    return String(r.id);
  }

  async containerStatus(containerId: string): Promise<{ status: ContainerStatus; detail: string | null }> {
    const r = await this.call<{ status_code?: string; status?: string }>("GET", this.url(containerId, { fields: "status_code,status" }));
    return { status: (r?.status_code ?? "IN_PROGRESS") as ContainerStatus, detail: r?.status ?? null };
  }

  /** POST /{ig-user-id}/media_publish. Returns the published media id. */
  async publish(igUserId: string, containerId: string): Promise<string> {
    const r = await this.call<{ id?: string }>("POST", this.url(`${igUserId}/media_publish`), { creation_id: containerId });
    if (!r?.id) throw new GraphApiError("Meta did not return a media id", { status: 200, code: null, subcode: null, retryable: true, tokenInvalid: false, quota: false, ambiguous: true });
    return String(r.id);
  }

  async media(mediaId: string): Promise<MediaItem> {
    return this.call<MediaItem>("GET", this.url(mediaId, { fields: "id,permalink,timestamp,caption,media_product_type" }));
  }

  async recentMedia(igUserId: string, limit = 10): Promise<MediaItem[]> {
    const r = await this.call<{ data?: MediaItem[] }>("GET", this.url(`${igUserId}/media`, { fields: "id,caption,timestamp,permalink,media_product_type", limit: String(limit) }));
    return r?.data ?? [];
  }

  async publishingLimit(igUserId: string): Promise<{ used: number; total: number | null }> {
    const r = await this.call<{ data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>("GET", this.url(`${igUserId}/content_publishing_limit`, { fields: "quota_usage,config" }));
    const d = r?.data?.[0];
    return { used: Number(d?.quota_usage ?? 0), total: d?.config?.quota_total !== undefined ? Number(d.config.quota_total) : null };
  }
}

/** GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token (token ≥ 24 h old, unexpired). */
export async function refreshLongLivedToken(token: string, fetchImpl: FetchLike = fetch): Promise<{ accessToken: string; expiresIn: number }> {
  const u = new URL(`${IG_GRAPH.host}/refresh_access_token`);
  u.searchParams.set("grant_type", "ig_refresh_token");
  u.searchParams.set("access_token", token);
  let res: Response;
  try {
    res = await fetchImpl(u, { cache: "no-store", signal: AbortSignal.timeout(30_000) });
  } catch (err) {
    throw classifyGraphError(null, { error: { message: err instanceof Error ? err.message : "network error" } });
  }
  const json = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !json?.access_token) throw classifyGraphError(res.status, json);
  return { accessToken: String(json.access_token), expiresIn: Number(json.expires_in ?? 0) };
}
