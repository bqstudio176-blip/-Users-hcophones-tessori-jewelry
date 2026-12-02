import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addMember, asService, asUser, createUser, createWorkspace, pool, sql, upgradePlan, type TestUser } from "./helpers";
import { createScript, createVideo } from "./video-helpers";

/**
 * Analytics database layer: published posts become tracked media, the
 * planner schedules snapshots / daily / weekly jobs only for accounts that
 * can read insights, append-only measurements, the facts view, deletion and
 * workspace isolation.
 */
let owner: TestUser;
let admin: TestUser;
let outsider: TestUser;
let ws: { id: string };
let accountId: string;
const RUN = String(Date.now()).slice(-9);
const mid = (n: number) => `18${RUN}${String(n).padStart(4, "0")}`;

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? "error";
  }
};

async function connect(workspaceId: string, user: TestUser, scopes: string[]) {
  const { rows } = await sql(
    "insert into public.social_accounts (workspace_id, status, external_account_id, username, scopes, connected_by, connected_at) values ($1, 'connected', '17841400000000099', 'brand', $2, $3, now()) returning id",
    [workspaceId, scopes, user.id],
  );
  return rows[0].id as string;
}

/** A published post (setup shortcut through real tables). */
async function publishedPost(mediaId: string, publishedAt = new Date()) {
  const scriptId = await createScript(owner, ws.id);
  const v = await createVideo(owner, scriptId);
  const { rows: r } = await sql(
    `insert into public.video_renders (workspace_id, project_id, kind, status, timeline_version, timeline, duration_seconds, output_path, requested_by)
     values ($1, $2, 'final', 'completed', 1, $3, 24, 'x', $4) returning id`,
    [ws.id, v.id, JSON.stringify(v.timeline), owner.id],
  );
  const { rows: p } = await sql("insert into public.publish_posts (workspace_id, project_id, render_id, social_account_id, caption, status) values ($1, $2, $3, $4, 'Caption #a', 'publishing') returning id", [ws.id, v.id, r[0].id, accountId]);
  await sql("update public.publish_posts set status = 'published', media_id = $2, published_at = $3, permalink = $4 where id = $1", [p[0].id, mediaId, publishedAt.toISOString(), `https://www.instagram.com/reel/${mediaId}/`]);
  return p[0].id as string;
}

const tracked = async (mediaId: string) => (await sql("select * from public.tracked_media where workspace_id = $1 and media_id = $2", [ws.id, mediaId])).rows[0];
const plan = async () => (await asService((q) => q("select public.plan_analytics_jobs() as n"))).rows[0].n as number;
const jobs = async (kind: string) => (await sql("select * from public.analytics_jobs where workspace_id = $1 and kind = $2 and status = 'queued'", [ws.id, kind])).rows;

beforeAll(async () => {
  owner = await createUser();
  admin = await createUser();
  outsider = await createUser();
  ws = await createWorkspace(owner, "Analytics WS");
  await upgradePlan(ws.id);
  await addMember(ws.id, owner, admin, "admin");
  accountId = await connect(ws.id, owner, ["instagram_business_basic", "instagram_business_content_publish", "instagram_business_manage_insights"]);
});
afterAll(() => pool.end());
beforeEach(() => sql("update public.analytics_jobs set status = 'canceled' where status in ('queued', 'running')"));

describe("tracking and planning", () => {
  it("tracks a post when it is published, with the first snapshot one hour later", async () => {
    const at = new Date(Date.now() - 2 * 3600_000);
    const postId = await publishedPost(mid(1), at);
    const t = await tracked(mid(1));
    expect([t.source, t.publish_post_id]).toEqual(["content_os", postId]);
    expect(new Date(t.next_snapshot_at).getTime()).toBe(at.getTime() + 3600_000);
    // A baseline row for the same media is converted, not duplicated.
    await sql("insert into public.tracked_media (workspace_id, media_id, source, published_at) values ($1, $2, 'outside', now())", [ws.id, mid(2)]);
    await publishedPost(mid(2));
    expect((await tracked(mid(2))).source).toBe("content_os");
    expect((await sql("select count(*)::int as n from public.tracked_media where media_id = $1", [mid(2)])).rows[0].n).toBe(1);
  });

  it("plans due snapshots, first account sync, demographics and baseline — once", async () => {
    await publishedPost(mid(3), new Date(Date.now() - 3 * 3600_000));
    await sql("update public.social_accounts set analytics_account_day = null, analytics_demographics_at = null, analytics_baseline_at = null where id = $1", [accountId]);
    await plan();
    expect((await jobs("media_snapshot")).length).toBeGreaterThanOrEqual(1);
    expect(await jobs("account_daily")).toHaveLength(1);
    expect(await jobs("demographics")).toHaveLength(1);
    expect(await jobs("baseline_import")).toHaveLength(1);
    await plan(); // no duplicates while jobs are active
    expect((await sql("select count(*)::int as n from public.analytics_jobs where workspace_id = $1 and status = 'queued' and kind <> 'media_snapshot'", [ws.id])).rows[0].n).toBe(3);
  });

  it("schedules the daily sync at 06:00 in the workspace timezone", async () => {
    const hourIn = (offset: number) => (new Date().getUTCHours() + offset + 24) % 24;
    // Etc/GMT-N is UTC+N.
    const late = [...Array(25).keys()].map((i) => i - 12).find((o) => hourIn(o) >= 7 && hourIn(o) <= 22)!;
    const early = [...Array(25).keys()].map((i) => i - 12).find((o) => hourIn(o) >= 1 && hourIn(o) <= 4)!;
    const tz = (o: number) => (o === 0 ? "Etc/GMT" : `Etc/GMT${o > 0 ? "-" : "+"}${Math.abs(o)}`);
    for (const [offset, expected] of [[early, 0], [late, 1]] as const) {
      await sql("update public.analytics_jobs set status = 'canceled' where status = 'queued'");
      await sql("update public.workspace_settings set timezone = $2 where workspace_id = $1", [ws.id, tz(offset)]);
      await sql("update public.social_accounts set analytics_account_day = ((now() at time zone $2)::date - 1), analytics_demographics_at = now(), analytics_baseline_at = now() where id = $1", [accountId, tz(offset)]);
      await plan();
      expect((await jobs("account_daily")).length, tz(offset)).toBe(expected);
    }
    await sql("update public.workspace_settings set timezone = 'UTC' where workspace_id = $1", [ws.id]);
  });

  it("plans nothing for accounts without the insights permission or when paused", async () => {
    await sql("update public.social_accounts set analytics_paused_reason = 'Missing permission' where id = $1", [accountId]);
    await sql("update public.tracked_media set next_snapshot_at = now() - interval '1 minute' where workspace_id = $1", [ws.id]);
    await plan();
    expect((await sql("select count(*)::int as n from public.analytics_jobs where workspace_id = $1 and status = 'queued'", [ws.id])).rows[0].n).toBe(0);
    await sql("update public.social_accounts set analytics_paused_reason = null where id = $1", [accountId]);
    const ws2 = await createWorkspace(owner, "No insights scope");
    const acc2 = await connect(ws2.id, owner, ["instagram_business_basic"]);
    expect((await sql("select can_read_insights from public.social_accounts where id = $1", [acc2])).rows[0].can_read_insights).toBe(false);
    await plan();
    expect((await sql("select count(*)::int as n from public.analytics_jobs where workspace_id = $1", [ws2.id])).rows[0].n).toBe(0);
  });

  it("moves a repeatedly failing snapshot to its next scheduled time", async () => {
    await sql("update public.tracked_media set next_snapshot_at = now() - interval '1 minute' where media_id = $2 and workspace_id = $1", [ws.id, mid(1)]);
    await plan();
    const job = (await sql("select j.id from public.analytics_jobs j join public.tracked_media t on t.id = j.tracked_media_id where t.media_id = $1 and j.status = 'queued'", [mid(1)])).rows[0];
    await sql("update public.analytics_jobs set max_attempts = 1, run_after = now() - interval '1 minute' where id = $1", [job.id]);
    await sql("update public.analytics_jobs set run_after = now() + interval '1 day' where status = 'queued' and id <> $1", [job.id]);
    const claimed = (await asService((q) => q("select * from public.claim_analytics_job('w')"))).rows[0];
    expect(claimed.id).toBe(job.id);
    expect((await asService((q) => q("select public.fail_analytics_job($1, 'w', 'boom', true) as r", [job.id]))).rows[0].r).toBe("failed");
    const t = await tracked(mid(1));
    expect(new Date(t.next_snapshot_at).getTime()).toBeGreaterThan(Date.now());
  });
});

describe("measurements, view, deletion and isolation", () => {
  it("keeps snapshots append-only and exposes the latest one with creative attributes", async () => {
    const t = await tracked(mid(3));
    await sql("insert into public.media_metric_snapshots (workspace_id, tracked_media_id, age_hours, metrics, views, reach, total_interactions, unavailable) values ($1, $2, 1, '{\"views\":10}', 10, 8, 2, '{reels_skip_rate}')", [ws.id, t.id]);
    await sql("insert into public.media_metric_snapshots (workspace_id, tracked_media_id, captured_at, age_hours, metrics, views, reach, total_interactions) values ($1, $2, now() + interval '1 second', 24, '{\"views\":120}', 120, 90, 15)", [ws.id, t.id]);
    expect(await code(asService((q) => q("update public.media_metric_snapshots set views = 0 where tracked_media_id = $1", [t.id])))).toBe("42501");
    const fact = (await asUser(admin, (q) => q("select views, reach, script_format, duration_seconds, source from public.analytics_post_facts where tracked_media_id = $1", [t.id]))).rows[0];
    expect(fact).toMatchObject({ views: "120", reach: "90", script_format: "instagram_reel", source: "content_os" });
    expect(Number(fact.duration_seconds)).toBe(24);
  });

  it("hides analytics from other workspaces", async () => {
    for (const t of ["tracked_media", "media_metric_snapshots", "account_metric_days", "audience_snapshots", "analytics_jobs", "analytics_post_facts"]) {
      const { rows } = await asUser(outsider, (q) => q(`select count(*)::int as n from public.${t} where workspace_id = $1`, [ws.id]));
      expect(rows[0].n, t).toBe(0);
    }
    expect(await code(asUser(owner, (q) => q("select * from public.plan_analytics_jobs()")))).toBe("42501");
  });

  it("lets owners/admins toggle Script Lab use; only the owner deletes analytics data", async () => {
    await asUser(admin, (q) => q("update public.workspace_settings set use_performance_in_script_lab = false where workspace_id = $1", [ws.id]));
    expect((await sql("select use_performance_in_script_lab as v from public.workspace_settings where workspace_id = $1", [ws.id])).rows[0].v).toBe(false);
    await sql("update public.workspace_settings set use_performance_in_script_lab = true where workspace_id = $1", [ws.id]);
    await sql("insert into public.account_metric_days (workspace_id, social_account_id, day, reach) values ($1, $2, current_date, 5) on conflict do nothing", [ws.id, accountId]);
    expect(await code(asUser(admin, (q) => q("select public.delete_analytics_data($1)", [ws.id])))).toBe("42501");
    await asUser(owner, (q) => q("select public.delete_analytics_data($1)", [ws.id]));
    for (const t of ["tracked_media", "media_metric_snapshots", "account_metric_days"]) {
      expect((await sql(`select count(*)::int as n from public.${t} where workspace_id = $1`, [ws.id])).rows[0].n, t).toBe(0);
    }
  });
});
