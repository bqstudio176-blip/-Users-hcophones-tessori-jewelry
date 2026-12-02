/**
 * In-memory stand-in for graph.instagram.com publishing endpoints, used as
 * the fetch implementation of InstagramPublisher in tests. It records every
 * request so tests can assert that nothing was published twice.
 */
export interface FakeMetaOptions {
  quota?: { used: number; total?: number };
  /** Status sequence returned by GET /{container}?fields=status_code (last value repeats). */
  statuses?: string[];
  /** Make POST /media_publish fail: "network" (ambiguous) or an error body with HTTP status. */
  publishFailure?: "network" | { status: number; body: unknown };
  /** Error for POST /media (container creation). */
  containerFailure?: { status: number; body: unknown };
  /** If true, a "network" publish failure still publishes (Meta applied the request). */
  publishAppliesOnNetworkError?: boolean;
}

export class FakeMeta {
  calls: { method: string; path: string; body: Record<string, unknown> | null; auth: string | null; query: string }[] = [];
  published: { mediaId: string; caption: string; containerId: string }[] = [];
  private containers = new Map<string, { caption: string; polls: number; published: boolean }>();
  private seq = 0;
  /** Unique per instance so ids never collide across tests sharing one database. */
  private base = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

  constructor(public opts: FakeMetaOptions = {}) {}

  get fetch(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
      const path = url.pathname.replace(/^\/v\d+\.\d+\//, "/");
      this.calls.push({ method, path, body, auth, query: url.search });
      const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

      let m: RegExpExecArray | null;
      if ((m = /^\/(\d+)\/content_publishing_limit$/.exec(path)) && method === "GET") {
        const q = this.opts.quota ?? { used: 0, total: 50 };
        return json(200, { data: [{ quota_usage: q.used, ...(q.total !== undefined ? { config: { quota_total: q.total, quota_duration: 86400 } } : {}) }] });
      }
      if ((m = /^\/(\d+)\/media$/.exec(path)) && method === "POST") {
        if (this.opts.containerFailure) return json(this.opts.containerFailure.status, this.opts.containerFailure.body);
        const id = `17${this.base}${String(++this.seq).padStart(4, "0")}`;
        this.containers.set(id, { caption: String(body?.caption ?? ""), polls: 0, published: false });
        return json(200, { id });
      }
      if ((m = /^\/(\d+)\/media_publish$/.exec(path)) && method === "POST") {
        const cid = String(body?.creation_id);
        const c = this.containers.get(cid);
        const doPublish = () => {
          const mediaId = `18${this.base}${String(++this.seq).padStart(4, "0")}`;
          c!.published = true;
          this.published.push({ mediaId, caption: c!.caption, containerId: cid });
          return mediaId;
        };
        if (this.opts.publishFailure === "network") {
          if (this.opts.publishAppliesOnNetworkError) doPublish();
          throw new TypeError("fetch failed: socket hang up");
        }
        if (this.opts.publishFailure) return json(this.opts.publishFailure.status, this.opts.publishFailure.body);
        if (!c) return json(400, { error: { message: "Invalid creation_id", code: 100 } });
        return json(200, { id: doPublish() });
      }
      if ((m = /^\/(\d+)\/media$/.exec(path)) && method === "GET") {
        return json(200, { data: [...this.published].reverse().map((p) => ({ id: p.mediaId, caption: p.caption, timestamp: new Date().toISOString(), permalink: `https://www.instagram.com/reel/${p.mediaId}/`, media_product_type: "REELS" })) });
      }
      if ((m = /^\/(\d+)$/.exec(path)) && method === "GET") {
        const id = m[1]!;
        const c = this.containers.get(id);
        if (c) {
          if (c.published) return json(200, { status_code: "PUBLISHED" });
          const seq = this.opts.statuses ?? ["FINISHED"];
          const s = seq[Math.min(c.polls, seq.length - 1)]!;
          c.polls++;
          return json(200, { status_code: s, ...(s === "ERROR" ? { status: "Error: video format not supported" } : {}) });
        }
        const p = this.published.find((x) => x.mediaId === id);
        if (p) return json(200, { id, permalink: `https://www.instagram.com/reel/${id}/`, caption: p.caption });
        return json(404, { error: { message: "Unsupported get request", code: 100 } });
      }
      return json(404, { error: { message: `No fake route for ${method} ${path}` } });
    }) as typeof fetch;
  }

  count(method: string, pattern: RegExp) {
    return this.calls.filter((c) => c.method === method && pattern.test(c.path)).length;
  }
}
