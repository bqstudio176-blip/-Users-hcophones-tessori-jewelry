import type { Pool } from "pg";
import { isValidTimeZone, zonedLocalToUtc } from "@/lib/time";
import { GraphApiError } from "@/server/publish/instagram-api";
import { ACCOUNT_DAY_METRICS, ANALYTICS_LIMITS, DEMOGRAPHIC_BREAKDOWNS, DEMOGRAPHIC_METRICS, MEDIA_METRICS } from "./config";
import type { InsightsClient } from "./insights-api";

/**
 * Analytics sync jobs. Planned by plan_analytics_jobs() (call it every few
 * minutes) and claimed with SKIP LOCKED. Values are stored as returned by
 * Meta; anything Meta does not return is recorded as unavailable.
 */
export interface AnalyticsJob {
  id: string;
  workspace_id: string;
  kind: "media_snapshot" | "account_daily" | "demographics" | "baseline_import";
  tracked_media_id: string | null;
  social_account_id: string | null;
  attempts: number;
  max_attempts: number;
}

export interface AnalyticsWorkerDeps {
  pool: Pool;
  workerId: string;
  clientFor: (accessToken: string) => InsightsClient;
  decrypt: (payload: string, aad: string) => string;
  now?: () => Date;
}

export type AnalyticsOutcome = "succeeded" | "failed" | "retry_scheduled";

class Permanent extends Error {}

interface AccountRow {
  id: string;
  workspace_id: string;
  status: string;
  can_read_insights: boolean;
  analytics_paused_reason: string | null;
  analytics_account_day: string | null;
  external_account_id: string | null;
  encrypted_access_token: string | null;
  timezone: string | null;
}

async function loadAccount(deps: AnalyticsWorkerDeps, workspaceId: string): Promise<AccountRow> {
  const { rows } = await deps.pool.query(
    `select a.id, a.workspace_id, a.status, a.can_read_insights, a.analytics_paused_reason, a.analytics_account_day::text, a.external_account_id,
            c.encrypted_access_token, ws.timezone
     from public.social_accounts a
     left join public.social_account_credentials c on c.social_account_id = a.id
     left join public.workspace_settings ws on ws.workspace_id = a.workspace_id
     where a.workspace_id = $1`,
    [workspaceId],
  );
  const a = rows[0] as AccountRow | undefined;
  if (!a || a.status !== "connected" || !a.external_account_id || !a.encrypted_access_token) throw new Permanent("The Instagram account is not connected");
  if (!a.can_read_insights) throw new Permanent("Reconnect Instagram to grant the insights permission");
  if (a.analytics_paused_reason) throw new Permanent(a.analytics_paused_reason);
  return a;
}

function client(deps: AnalyticsWorkerDeps, a: AccountRow): InsightsClient {
  let token: string;
  try {
    token = deps.decrypt(a.encrypted_access_token!, a.workspace_id);
  } catch {
    throw new Permanent("The stored Instagram token could not be decrypted (check TOKEN_ENCRYPTION_KEY on the worker), or reconnect the account");
  }
  return deps.clientFor(token);
}

const tzOf = (a: AccountRow) => (a.timezone && isValidTimeZone(a.timezone) ? a.timezone : "UTC");
const localDate = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Job processors
// ---------------------------------------------------------------------------
async function mediaSnapshot(job: AnalyticsJob, deps: AnalyticsWorkerDeps) {
  const now = deps.now ? deps.now() : new Date();
  const { rows } = await deps.pool.query("select id, media_id, published_at from public.tracked_media where id = $1 and workspace_id = $2", [job.tracked_media_id, job.workspace_id]);
  const tm = rows[0];
  if (!tm) throw new Permanent("Tracked media no longer exists");
  const a = await loadAccount(deps, job.workspace_id);
  let result: Awaited<ReturnType<InsightsClient["mediaInsights"]>>;
  try {
    result = await client(deps, a).mediaInsights(tm.media_id, MEDIA_METRICS);
  } catch (e) {
    // The Reel was deleted or never had insights: stop tracking it instead of retrying forever.
    if (e instanceof GraphApiError && e.info.code === "100" && !e.info.retryable) {
      await deps.pool.query("update public.tracked_media set next_snapshot_at = null where id = $1", [tm.id]);
    }
    throw e;
  }
  const v = result.values;
  const ageHours = Math.max(0, (now.getTime() - new Date(tm.published_at).getTime()) / 3600_000);
  await deps.pool.query(
    `insert into public.media_metric_snapshots (workspace_id, tracked_media_id, captured_at, age_hours, metrics, unavailable, views, reach, likes, comments, saved, shares, reposts, total_interactions, avg_watch_time_ms, total_watch_time_ms, skip_rate)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [job.workspace_id, tm.id, now.toISOString(), ageHours.toFixed(2), JSON.stringify(v), result.unavailable,
     v.views ?? null, v.reach ?? null, v.likes ?? null, v.comments ?? null, v.saved ?? null, v.shares ?? null, v.reposts ?? null, v.total_interactions ?? null,
     v.ig_reels_avg_watch_time ?? null, v.ig_reels_video_view_total_time ?? null, v.reels_skip_rate ?? null],
  );
  await deps.pool.query(
    "update public.tracked_media set last_snapshot_at = $2, snapshot_count = snapshot_count + 1, next_snapshot_at = public.analytics_next_snapshot(published_at, $3) where id = $1",
    [tm.id, now.toISOString(), ageHours],
  );
}

async function accountDaily(job: AnalyticsJob, deps: AnalyticsWorkerDeps) {
  const now = deps.now ? deps.now() : new Date();
  const a = await loadAccount(deps, job.workspace_id);
  const api = client(deps, a);
  const tz = tzOf(a);
  const today = localDate(now, tz);
  const yesterday = addDays(today, -1);
  // First sync: backfill; afterwards refresh the last few days (Meta data can lag up to 48 h).
  const first = a.analytics_account_day ? addDays(a.analytics_account_day, -ANALYTICS_LIMITS.refreshRecentDays) : addDays(today, -ANALYTICS_LIMITS.backfillDays);
  const days: string[] = [];
  for (let d = first; d <= yesterday; d = addDays(d, 1)) days.push(d);
  const followers = await api.followersCount(a.external_account_id!).catch(() => null);
  for (const day of days) {
    const since = zonedLocalToUtc(`${day}T00:00`, tz)!;
    const until = zonedLocalToUtc(`${addDays(day, 1)}T00:00`, tz)!;
    const totals = await api.accountTotals(a.external_account_id!, ACCOUNT_DAY_METRICS, since, until);
    // Not returned for accounts under 100 followers; that is not an error.
    const follows = await api.followsAndUnfollows(a.external_account_id!, since, until).catch((e) => {
      if (e instanceof GraphApiError && (e.info.retryable || e.info.tokenInvalid)) throw e;
      return { follows: null, unfollows: null, raw: [] };
    });
    await deps.pool.query(
      `insert into public.account_metric_days (workspace_id, social_account_id, day, metrics, reach, views, accounts_engaged, total_interactions, likes, comments, shares, saves, follows, unfollows, followers_count, fetched_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now())
       on conflict (social_account_id, day) do update set metrics = excluded.metrics, reach = excluded.reach, views = excluded.views, accounts_engaged = excluded.accounts_engaged,
         total_interactions = excluded.total_interactions, likes = excluded.likes, comments = excluded.comments, shares = excluded.shares, saves = excluded.saves,
         follows = excluded.follows, unfollows = excluded.unfollows, followers_count = coalesce(excluded.followers_count, public.account_metric_days.followers_count), fetched_at = now()`,
      [job.workspace_id, a.id, day, JSON.stringify({ ...totals, follows_and_unfollows: follows.raw }), totals.reach ?? null, totals.views ?? null, totals.accounts_engaged ?? null,
       totals.total_interactions ?? null, totals.likes ?? null, totals.comments ?? null, totals.shares ?? null, totals.saves ?? null, follows.follows, follows.unfollows,
       day === yesterday ? followers : null],
    );
  }
  await deps.pool.query("update public.social_accounts set analytics_account_day = $2, followers_count = coalesce($3, followers_count), analytics_synced_at = now() where id = $1", [a.id, today, followers]);
}

async function demographics(job: AnalyticsJob, deps: AnalyticsWorkerDeps) {
  const a = await loadAccount(deps, job.workspace_id);
  const api = client(deps, a);
  for (const [audience, metric] of Object.entries(DEMOGRAPHIC_METRICS)) {
    for (const breakdown of DEMOGRAPHIC_BREAKDOWNS) {
      const data = await api.demographics(a.external_account_id!, metric, breakdown, ANALYTICS_LIMITS.demographicsTimeframe).catch((e) => {
        if (e instanceof GraphApiError && (e.info.retryable || e.info.tokenInvalid)) throw e;
        return []; // e.g. small accounts: stored as "no data", not as zeros
      });
      await deps.pool.query("insert into public.audience_snapshots (workspace_id, social_account_id, audience, breakdown, timeframe, data) values ($1, $2, $3, $4, $5, $6)",
        [job.workspace_id, a.id, audience, breakdown, ANALYTICS_LIMITS.demographicsTimeframe, JSON.stringify(data)]);
    }
  }
  await deps.pool.query("update public.social_accounts set analytics_demographics_at = now(), analytics_synced_at = now() where id = $1", [a.id]);
}

async function baselineImport(job: AnalyticsJob, deps: AnalyticsWorkerDeps) {
  const now = deps.now ? deps.now() : new Date();
  const a = await loadAccount(deps, job.workspace_id);
  const media = await client(deps, a).recentMedia(a.external_account_id!, ANALYTICS_LIMITS.baselineLimit);
  const cutoff = now.getTime() - ANALYTICS_LIMITS.baselineDays * 86400_000;
  let added = 0;
  for (const m of media) {
    if (m.media_product_type !== "REELS" || !m.timestamp || new Date(m.timestamp).getTime() < cutoff || !/^[0-9]{1,40}$/.test(m.id)) continue;
    const permalink = m.permalink && /^https:\/\/(www\.)?instagram\.com\//.test(m.permalink) ? m.permalink : null;
    // Reels published through Content OS are linked by the publish trigger; never mark them "outside".
    const r = await deps.pool.query(
      `insert into public.tracked_media (workspace_id, social_account_id, media_id, source, permalink, caption_excerpt, media_product_type, published_at, next_snapshot_at)
       select $1, $2, $3, 'outside', $4, $5, 'REELS', $6, now()
       where not exists (select 1 from public.publish_posts p where p.workspace_id = $1 and p.media_id = $3)
       on conflict (workspace_id, media_id) do nothing`,
      [job.workspace_id, a.id, m.id, permalink, (m.caption ?? "").slice(0, 300) || null, m.timestamp],
    );
    added += r.rowCount ?? 0;
  }
  await deps.pool.query("update public.social_accounts set analytics_baseline_at = now(), analytics_synced_at = now() where id = $1", [a.id]);
  return added;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------
export async function planAnalyticsJobs(pool: Pool): Promise<number> {
  const { rows } = await pool.query("select public.plan_analytics_jobs() as n");
  return Number(rows[0].n);
}

export async function claimAnalyticsJob(pool: Pool, workerId: string): Promise<AnalyticsJob | null> {
  const { rows } = await pool.query("select id, workspace_id, kind, tracked_media_id, social_account_id, attempts, max_attempts from public.claim_analytics_job($1)", [workerId]);
  return rows[0] ?? null;
}

export async function processAnalyticsJob(job: AnalyticsJob, deps: AnalyticsWorkerDeps): Promise<AnalyticsOutcome> {
  try {
    if (job.kind === "media_snapshot") await mediaSnapshot(job, deps);
    else if (job.kind === "account_daily") await accountDaily(job, deps);
    else if (job.kind === "demographics") await demographics(job, deps);
    else await baselineImport(job, deps);
    await deps.pool.query("select public.finish_analytics_job($1, $2)", [job.id, deps.workerId]);
    return "succeeded";
  } catch (err) {
    let retryable = !(err instanceof Permanent);
    let backoff = Math.min(300 * 2 ** Math.max(0, job.attempts - 1), 6 * 3600);
    let message = err instanceof Error ? err.message : String(err);
    if (err instanceof GraphApiError) {
      retryable = err.info.retryable;
      message = `Instagram: ${err.message}`;
      if (["4", "17", "32", "613"].includes(err.info.code ?? "")) backoff = Math.max(backoff, 3600); // rate limited
      if (err.info.tokenInvalid) {
        await deps.pool.query("update public.social_accounts set status = 'expired', last_error = $2 where workspace_id = $1", [job.workspace_id, "Access token is no longer valid. Reconnect Instagram."]);
        message = "Instagram access is no longer valid. Reconnect the account.";
      } else if (["10", "200"].includes(err.info.code ?? "") || (err.info.code !== null && /^2\d\d$/.test(err.info.code))) {
        // Permission errors pause analytics until the account is reconnected.
        await deps.pool.query("update public.social_accounts set analytics_paused_reason = $2 where workspace_id = $1", [job.workspace_id, "Instagram denied access to insights. Reconnect Instagram to grant the insights permission."]);
        retryable = false;
      }
    }
    const { rows } = await deps.pool.query("select public.fail_analytics_job($1, $2, $3, $4, $5) as r", [job.id, deps.workerId, message, retryable, backoff]);
    return rows[0].r as AnalyticsOutcome;
  }
}
