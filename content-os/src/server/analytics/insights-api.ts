import { IG_GRAPH } from "@/server/publish/config";
import { classifyGraphError, GraphApiError } from "@/server/publish/instagram-api";

/**
 * Read-only client for Instagram insights (Instagram API with Instagram
 * Login). Token only in the Authorization header. Missing metrics are
 * reported as unavailable — never coerced to 0.
 */
type FetchLike = typeof fetch;

interface InsightRow {
  name?: string;
  values?: { value?: unknown; end_time?: string }[];
  total_value?: { value?: unknown; breakdowns?: { dimension_keys?: string[]; results?: { dimension_values?: string[]; value?: unknown }[] }[] };
}

export function readInsightValue(row: InsightRow): number | null {
  const raw = row.total_value?.value ?? row.values?.[0]?.value;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function readBreakdown(row: InsightRow): { key: string; value: number }[] {
  const results = row.total_value?.breakdowns?.[0]?.results ?? [];
  return results
    .map((r) => ({ key: (r.dimension_values ?? []).join(" · "), value: Number(r.value) }))
    .filter((r) => r.key && Number.isFinite(r.value));
}

export class InsightsClient {
  constructor(private readonly token: string, private readonly fetchImpl: FetchLike = fetch) {}

  private async get<T>(path: string, query: Record<string, string>): Promise<T> {
    const u = new URL(`${IG_GRAPH.host}/${IG_GRAPH.version}/${path}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    let res: Response;
    try {
      res = await this.fetchImpl(u, { headers: { Authorization: `Bearer ${this.token}` }, cache: "no-store", signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      throw classifyGraphError(null, { error: { message: err instanceof Error ? `Network error: ${err.message}` : "Network error" } });
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw classifyGraphError(res.status, json);
    return json as T;
  }

  /** All metrics in one call; if Meta rejects the set (e.g. one unsupported metric) fall back to one call per metric. */
  async mediaInsights(mediaId: string, metrics: readonly string[]): Promise<{ values: Record<string, number>; unavailable: string[] }> {
    const parse = (rows: InsightRow[]) => Object.fromEntries(rows.map((r) => [r.name, readInsightValue(r)]).filter(([n, v]) => n && v !== null)) as Record<string, number>;
    try {
      const r = await this.get<{ data?: InsightRow[] }>(`${mediaId}/insights`, { metric: metrics.join(",") });
      const values = parse(r.data ?? []);
      return { values, unavailable: metrics.filter((m) => !(m in values)) };
    } catch (e) {
      if (!(e instanceof GraphApiError) || e.info.retryable || e.info.tokenInvalid || metrics.length === 1 || e.info.code !== "100") throw e;
    }
    const values: Record<string, number> = {};
    const unavailable: string[] = [];
    for (const m of metrics) {
      try {
        const r = await this.get<{ data?: InsightRow[] }>(`${mediaId}/insights`, { metric: m });
        const v = parse(r.data ?? [])[m];
        if (v === undefined) unavailable.push(m);
        else values[m] = v;
      } catch (e) {
        if (e instanceof GraphApiError && (e.info.retryable || e.info.tokenInvalid)) throw e;
        unavailable.push(m);
      }
    }
    if (Object.keys(values).length === 0) throw new GraphApiError("No insights are available for this media", { status: 400, code: "100", subcode: null, retryable: false, tokenInvalid: false, quota: false, ambiguous: false });
    return { values, unavailable };
  }

  /** Account metrics for one range (period=day, metric_type=total_value). */
  async accountTotals(igUserId: string, metrics: readonly string[], since: Date, until: Date): Promise<Record<string, number>> {
    const r = await this.get<{ data?: InsightRow[] }>(`${igUserId}/insights`, {
      metric: metrics.join(","), period: "day", metric_type: "total_value",
      since: String(Math.floor(since.getTime() / 1000)), until: String(Math.floor(until.getTime() / 1000)),
    });
    return Object.fromEntries((r.data ?? []).map((row) => [row.name, readInsightValue(row)]).filter(([n, v]) => n && v !== null)) as Record<string, number>;
  }

  /** follows_and_unfollows split by follow_type. [assumption] FOLLOWER = follows, NON_FOLLOWER = unfollows. */
  async followsAndUnfollows(igUserId: string, since: Date, until: Date): Promise<{ follows: number | null; unfollows: number | null; raw: { key: string; value: number }[] }> {
    const r = await this.get<{ data?: InsightRow[] }>(`${igUserId}/insights`, {
      metric: "follows_and_unfollows", period: "day", metric_type: "total_value", breakdown: "follow_type",
      since: String(Math.floor(since.getTime() / 1000)), until: String(Math.floor(until.getTime() / 1000)),
    });
    const raw = r.data?.[0] ? readBreakdown(r.data[0]) : [];
    const pick = (k: string) => raw.find((x) => x.key === k)?.value ?? null;
    return { follows: pick("FOLLOWER"), unfollows: pick("NON_FOLLOWER"), raw };
  }

  /** [assumption] followers_count is readable on the IG user node with instagram_business_basic. */
  async followersCount(igUserId: string): Promise<number | null> {
    const r = await this.get<{ followers_count?: number }>(igUserId, { fields: "followers_count" });
    return typeof r.followers_count === "number" ? r.followers_count : null;
  }

  async demographics(igUserId: string, metric: string, breakdown: string, timeframe: string): Promise<{ key: string; value: number }[]> {
    const r = await this.get<{ data?: InsightRow[] }>(`${igUserId}/insights`, { metric, period: "lifetime", metric_type: "total_value", timeframe, breakdown });
    return r.data?.[0] ? readBreakdown(r.data[0]) : [];
  }

  async recentMedia(igUserId: string, limit: number): Promise<{ id: string; caption?: string; media_product_type?: string; timestamp?: string; permalink?: string }[]> {
    const r = await this.get<{ data?: { id: string; caption?: string; media_product_type?: string; timestamp?: string; permalink?: string }[] }>(`${igUserId}/media`, {
      fields: "id,caption,media_product_type,timestamp,permalink", limit: String(limit),
    });
    return r.data ?? [];
  }
}
