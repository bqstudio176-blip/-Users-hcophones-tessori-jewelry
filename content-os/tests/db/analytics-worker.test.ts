import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { InsightsClient } from "@/server/analytics/insights-api";
import { loadPerformanceInsights } from "@/server/analytics/script-lab";
import { claimAnalyticsJob, planAnalyticsJobs, processAnalyticsJob, type AnalyticsWorkerDeps } from "@/server/analytics/worker";
import { pgCreativeDb } from "./creative-helpers";
import { createUser, createWorkspace, pool, sql, upgradePlan, type TestUser } from "./helpers";
import { createScript, createVideo } from "./video-helpers";

/**
 * Analytics worker against the REAL Postgres queue and a FAKE Instagram
 * Insights API. Live insights are not available in this environment.
 */
let owner: TestUser;
let ws: { id: string };
let accountId: string;
const IG = "17841400000000111";
const RUN = String(Date.now()).slice(-9);
const mid = (n: number) => `18${RUN}${String(n).padStart(4, "0")}`;

class FakeInsights {
  calls: { path: string; query: Record<string, string>; auth: string | null }[] = [];
  mediaValues = new Map<string, Record<string, number>>();
  unsupported = new Set<string>(); // metrics that make a combined request fail with code 100
  failure: { status: number; body: unknown } | null = null;
  recent: { id: string; caption?: string; media_product_type: string; timestamp: string; permalink?: string }[] = [];
  followers = 1234;
  get fetch(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
      const query = Object.fromEntries(url.searchParams.entries());
      this.calls.push({ path, query, auth: (init?.headers as Record<string, string>)?.Authorization ?? null });
      const json = (status: number, d: unknown) => new Response(JSON.stringify(d), { status });
      if (this.failure) return json(this.failure.status, this.failure.body);
      let m: RegExpExecArray | null;
      if ((m = /^(\d+)\/insights$/.exec(path)) && m[1] !== IG) {
        const metrics = query.metric!.split(",");
        if (metrics.length > 1 && metrics.some((x) => this.unsupported.has(x))) return json(400, { error: { message: "(#100) metric not supported", code: 100 } });
        if (metrics.length === 1 && this.unsupported.has(metrics[0]!)) return json(400, { error: { message: "(#100) metric not supported", code: 100 } });
        const vals = this.mediaValues.get(m[1]!) ?? {};
        return json(200, { data: metrics.filter((x) => x in vals).map((x) => ({ name: x, period: "lifetime", values: [{ value: vals[x] }] })) });
      }
      if (path === `${IG}/insights`) {
        if (query.metric === "follows_and_unfollows") return json(200, { data: [{ name: "follows_and_unfollows", total_value: { breakdowns: [{ dimension_keys: ["follow_type"], results: [{ dimension_values: ["FOLLOWER"], value: 7 }, { dimension_values: ["NON_FOLLOWER"], value: 2 }] }] } }] });
        if (query.metric?.includes("demographics")) return json(200, { data: [{ name: query.metric, total_value: { breakdowns: [{ dimension_keys: [query.breakdown], results: [{ dimension_values: ["ES"], value: 40 }, { dimension_values: ["MX"], value: 25 }] }] } }] });
        const day = Number(query.since) / 86400;
        return json(200, { data: query.metric!.split(",").map((x) => ({ name: x, period: "day", total_value: { value: Math.round(day) % 100 + x.length } })) });
      }
      if (path === IG && query.fields === "followers_count") return json(200, { followers_count: this.followers, id: IG });
      if (path === `${IG}/media`) return json(200, { data: this.recent });
      return json(404, { error: { message: `no fake route ${path}` } });
    }) as typeof fetch;
  }
}

beforeAll(async () => {
  owner = await createUser();
  ws = await createWorkspace(owner, "Analytics worker WS");
  await upgradePlan(ws.id);
  const { rows } = await sql(
    "insert into public.social_accounts (workspace_id, status, external_account_id, username, scopes, connected_by, connected_at) values ($1, 'connected', $2, 'brand', $3, $4, now()) returning id",
    [ws.id, IG, ["instagram_business_basic", "instagram_business_content_publish", "instagram_business_manage_insights"], owner.id],
  );
  accountId = rows[0].id;
  await sql("insert into public.social_account_credentials (social_account_id, workspace_id, encrypted_access_token, token_expires_at) values ($1, $2, 'enc:TOKEN', now() + interval '50 days')", [accountId, ws.id]);
  await sql("update public.workspace_settings set timezone = 'Europe/Madrid' where workspace_id = $1", [ws.id]);
});
afterAll(() => pool.end());
beforeEach(async () => {
  await sql("update public.analytics_jobs set status = 'canceled' where status in ('queued', 'running')");
  await sql("update public.social_accounts set status = 'connected', analytics_paused_reason = null where id = $1", [accountId]);
});

const deps = (fake: FakeInsights, over: Partial<AnalyticsWorkerDeps> = {}): AnalyticsWorkerDeps => ({
  pool, workerId: "an-test", clientFor: (t) => new InsightsClient(t, fake.fetch), decrypt: (p) => p.replace(/^enc:/, ""), ...over,
});

/** Plan, keep only this workspace's jobs of `kind`, and run the next one. */
async function runKind(kind: string, fake: FakeInsights, over: Partial<AnalyticsWorkerDeps> = {}) {
  await planAnalyticsJobs(pool);
  await sql("update public.analytics_jobs set status = 'canceled' where status = 'queued' and (workspace_id <> $1 or kind <> $2)", [ws.id, kind]);
  const job = await claimAnalyticsJob(pool, "an-test");
  expect(job?.kind).toBe(kind);
  return processAnalyticsJob(job!, deps(fake, over));
}

async function publishedPost(mediaId: string, opts: { hoursAgo: number; format?: string; seconds?: number }) {
  const scriptId = await createScript(owner, ws.id);
  if (opts.format) await sql("update public.scripts set format = $2 where id = $1", [scriptId, opts.format]);
  const v = await createVideo(owner, scriptId);
  const { rows: r } = await sql("insert into public.video_renders (workspace_id, project_id, kind, status, timeline_version, timeline, duration_seconds, output_path, requested_by) values ($1, $2, 'final', 'completed', 1, $3, $4, 'x', $5) returning id", [ws.id, v.id, JSON.stringify(v.timeline), opts.seconds ?? 20, owner.id]);
  const { rows: p } = await sql("insert into public.publish_posts (workspace_id, project_id, render_id, social_account_id, caption, status) values ($1, $2, $3, $4, 'Caption', 'publishing') returning id", [ws.id, v.id, r[0].id, accountId]);
  await sql("update public.publish_posts set status = 'published', media_id = $2, published_at = now() - make_interval(hours => $3) where id = $1", [p[0].id, mediaId, opts.hoursAgo]);
  return (await sql("select id from public.tracked_media where media_id = $1", [mediaId])).rows[0].id as string;
}

describe("media snapshots", () => {
  it("stores Meta's values as returned, records unavailable metrics as missing (not 0) and schedules the next snapshot", async () => {
    const fake = new FakeInsights();
    const tm = await publishedPost(mid(1), { hoursAgo: 2 });
    fake.mediaValues.set(mid(1), { views: 500, reach: 320, likes: 40, comments: 5, saved: 12, shares: 9, total_interactions: 66, ig_reels_avg_watch_time: 7400 });
    await sql("update public.social_accounts set analytics_account_day = current_date, analytics_baseline_at = now(), analytics_demographics_at = now() where id = $1", [accountId]);
    expect(await runKind("media_snapshot", fake)).toBe("succeeded");
    const s = (await sql("select * from public.media_metric_snapshots where tracked_media_id = $1", [tm])).rows[0];
    expect([s.views, s.reach, s.saved, s.avg_watch_time_ms]).toEqual(["500", "320", "12", "7400"]);
    expect(s.reposts).toBeNull();
    expect(s.skip_rate).toBeNull();
    expect(s.unavailable).toEqual(expect.arrayContaining(["reposts", "reels_skip_rate", "ig_reels_video_view_total_time"]));
    expect(Number(s.age_hours)).toBeCloseTo(2, 0);
    const t = (await sql("select snapshot_count, next_snapshot_at, published_at from public.tracked_media where id = $1", [tm])).rows[0];
    expect(t.snapshot_count).toBe(1);
    expect(new Date(t.next_snapshot_at).getTime() - new Date(t.published_at).getTime()).toBe(24 * 3600_000);
    expect(fake.calls[0]!.auth).toBe("Bearer TOKEN");
    expect(fake.calls.every((c) => !JSON.stringify(c.query).includes("TOKEN"))).toBe(true);
  });

  it("falls back to one request per metric when a metric is unsupported", async () => {
    const fake = new FakeInsights();
    const tm = await publishedPost(mid(2), { hoursAgo: 2 });
    fake.mediaValues.set(mid(2), { views: 90, reach: 70, reels_skip_rate: 31.5 });
    fake.unsupported.add("reposts");
    expect(await runKind("media_snapshot", fake)).toBe("succeeded");
    const s = (await sql("select views, skip_rate, unavailable from public.media_metric_snapshots where tracked_media_id = $1", [tm])).rows[0];
    expect([s.views, Number(s.skip_rate)]).toEqual(["90", 31.5]);
    expect(s.unavailable).toContain("reposts");
  });

  it("pauses analytics on permission errors and flags revoked tokens", async () => {
    const fake = new FakeInsights();
    await publishedPost(mid(3), { hoursAgo: 2 });
    fake.failure = { status: 403, body: { error: { message: "(#10) Application does not have permission for this action", code: 10 } } };
    expect(await runKind("media_snapshot", fake)).toBe("failed");
    expect((await sql("select analytics_paused_reason from public.social_accounts where id = $1", [accountId])).rows[0].analytics_paused_reason).toMatch(/Reconnect/);
    await sql("update public.social_accounts set analytics_paused_reason = null where id = $1", [accountId]);
    fake.failure = { status: 400, body: { error: { message: "Invalid OAuth access token", code: 190 } } };
    await sql("update public.tracked_media set next_snapshot_at = now() where media_id = $1", [mid(3)]);
    expect(await runKind("media_snapshot", fake)).toBe("failed");
    expect((await sql("select status from public.social_accounts where id = $1", [accountId])).rows[0].status).toBe("expired");
  });
});

describe("account, demographics and baseline", () => {
  it("backfills complete local days with follows and followers, then refreshes only recent days", async () => {
    const fake = new FakeInsights();
    await sql("update public.social_accounts set analytics_account_day = null where id = $1", [accountId]);
    await sql("update public.tracked_media set next_snapshot_at = null where workspace_id = $1", [ws.id]);
    expect(await runKind("account_daily", fake)).toBe("succeeded");
    const days = (await sql("select day::text, reach, follows, unfollows, followers_count from public.account_metric_days where social_account_id = $1 order by day", [accountId])).rows;
    expect(days).toHaveLength(28);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
    expect(days.at(-1)!.day < today).toBe(true); // today (incomplete) is never stored
    expect(days.at(-1)).toMatchObject({ follows: "7", unfollows: "2", followers_count: "1234" });
    const metricCall = fake.calls.find((c) => c.path === `${IG}/insights` && c.query.metric?.startsWith("reach"))!;
    expect(metricCall.query).toMatchObject({ period: "day", metric_type: "total_value" });
    expect((await sql("select followers_count from public.social_accounts where id = $1", [accountId])).rows[0].followers_count).toBe(1234);
    // Next run (pretend it is a day later): only the last few days are re-fetched.
    const before = fake.calls.length;
    await sql("update public.social_accounts set analytics_account_day = analytics_account_day - 1 where id = $1", [accountId]);
    // The planner only schedules this after 06:00 local time; enqueue it directly so the test is time-independent.
    await sql("update public.analytics_jobs set status = 'canceled' where status = 'queued'");
    await sql("insert into public.analytics_jobs (workspace_id, kind, social_account_id) values ($1, 'account_daily', $2)", [ws.id, accountId]);
    const job = await claimAnalyticsJob(pool, "an-test");
    expect(await processAnalyticsJob(job!, deps(fake))).toBe("succeeded");
    const dayCalls = fake.calls.slice(before).filter((c) => c.path === `${IG}/insights` && c.query.metric?.startsWith("reach")).length;
    expect(dayCalls).toBeLessThanOrEqual(4);
  });

  it("stores demographics buckets for followers and engaged audience", async () => {
    const fake = new FakeInsights();
    await sql("update public.social_accounts set analytics_demographics_at = null where id = $1", [accountId]);
    expect(await runKind("demographics", fake)).toBe("succeeded");
    const rows = (await sql("select audience, breakdown, data from public.audience_snapshots where social_account_id = $1", [accountId])).rows;
    expect(rows).toHaveLength(8);
    expect(rows[0].data).toEqual([{ key: "ES", value: 40 }, { key: "MX", value: 25 }]);
  });

  it("imports recent outside Reels only, skipping old media, non-Reels and Content OS posts", async () => {
    const fake = new FakeInsights();
    const now = Date.now();
    fake.recent = [
      { id: mid(10), caption: "Outside reel", media_product_type: "REELS", timestamp: new Date(now - 5 * 86400_000).toISOString(), permalink: `https://www.instagram.com/reel/${mid(10)}/` },
      { id: mid(11), media_product_type: "FEED", timestamp: new Date(now - 86400_000).toISOString() },
      { id: mid(12), media_product_type: "REELS", timestamp: new Date(now - 200 * 86400_000).toISOString() },
      { id: mid(1), media_product_type: "REELS", timestamp: new Date(now - 3600_000).toISOString() }, // published via Content OS
    ];
    await sql("update public.social_accounts set analytics_baseline_at = null where id = $1", [accountId]);
    expect(await runKind("baseline_import", fake)).toBe("succeeded");
    const rows = (await sql("select media_id, source, caption_excerpt from public.tracked_media where workspace_id = $1 and media_id = any($2)", [ws.id, [mid(10), mid(11), mid(12), mid(1)]])).rows;
    expect(rows.find((r) => r.media_id === mid(10))).toMatchObject({ source: "outside", caption_excerpt: "Outside reel" });
    expect(rows.find((r) => r.media_id === mid(1))?.source).toBe("content_os");
    expect(rows.map((r) => r.media_id).sort()).toEqual([mid(1), mid(10)].sort());
  });
});

describe("Script Lab performance insights", () => {
  it("are produced only from groups of 5+ Reels at their 7-day snapshot, and respect the workspace toggle", async () => {
    const fresh = await createWorkspace(owner, "Insights WS");
    await upgradePlan(fresh.id);
    const db = pgCreativeDb(owner);
    expect(await loadPerformanceInsights(db, fresh.id)).toEqual([]);
    const add = async (n: number, format: string, er: number) => {
      const scriptId = await createScript(owner, fresh.id);
      await sql("update public.scripts set format = $2 where id = $1", [scriptId, format]);
      const v = await createVideo(owner, scriptId);
      const { rows: r } = await sql("insert into public.video_renders (workspace_id, project_id, kind, status, timeline_version, timeline, duration_seconds, output_path, requested_by) values ($1, $2, 'final', 'completed', 1, $3, 20, 'x', $4) returning id", [fresh.id, v.id, JSON.stringify(v.timeline), owner.id]);
      const { rows: p } = await sql("insert into public.publish_posts (workspace_id, project_id, render_id, caption, status, media_id, published_at) values ($1, $2, $3, 'c', 'published', $4, now() - interval '10 days') returning id", [fresh.id, v.id, r[0].id, `19${RUN}${String(n).padStart(4, "0")}`]);
      const { rows: t } = await sql("insert into public.tracked_media (workspace_id, media_id, publish_post_id, source, published_at) values ($1, $2, $3, 'content_os', now() - interval '10 days') returning id", [fresh.id, `19${RUN}${String(n).padStart(4, "0")}`, p[0].id]);
      await sql("insert into public.media_metric_snapshots (workspace_id, tracked_media_id, age_hours, views, reach, total_interactions) values ($1, $2, 24, 10, 100, 1), ($1, $2, 170, 1000, 1000, $3)", [fresh.id, t[0].id, Math.round(er * 1000)]);
    };
    for (let i = 0; i < 5; i++) await add(i, "tutorial", 0.1);
    for (let i = 5; i < 11; i++) await add(i, "opinion", 0.03);
    const insights = await loadPerformanceInsights(db, fresh.id);
    expect(insights.length).toBeGreaterThan(0);
    const tut = insights.find((x) => x.statement.includes("“tutorial”"))!;
    expect(tut).toMatchObject({ sourceId: expect.stringMatching(/^P\d$/), n: 5 });
    expect(tut.statement).toMatch(/median engagement rate .*× your workspace median \(n = 5 of 11\)/);
    expect(tut.statement).not.toMatch(/\b(will|causes?|guarantee)/i);
    await sql("update public.workspace_settings set use_performance_in_script_lab = false where workspace_id = $1", [fresh.id]);
    expect(await loadPerformanceInsights(db, fresh.id)).toEqual([]);
  });
});
