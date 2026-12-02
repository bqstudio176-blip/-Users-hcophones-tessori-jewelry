import type { Pool } from "pg";
import { captionHash } from "./caption";
import { PUBLISH_TIMING, REELS_SPECS } from "./config";
import { GraphApiError, type InstagramPublisher } from "./instagram-api";

/**
 * Publish worker: Instagram Reels publishing state machine and token refresh.
 *
 *   preflight → quota → container (persisted before anything else) →
 *   status polling → media_publish → permalink
 *
 * Never publishes twice: an existing container is reused, and ambiguous
 * outcomes are reconciled against the container status (PUBLISHED) and the
 * account's recent media before any retry.
 */
export interface PublishJob {
  id: string;
  workspace_id: string;
  kind: "publish" | "token_refresh";
  post_id: string | null;
  social_account_id: string | null;
  attempts: number;
  max_attempts: number;
}

export interface PublishWorkerDeps {
  pool: Pool;
  workerId: string;
  publisherFor: (accessToken: string) => InstagramPublisher;
  refreshToken: (accessToken: string) => Promise<{ accessToken: string; expiresIn: number }>;
  signUrl: (objectPath: string, expiresInSeconds: number) => Promise<string>;
  decrypt: (payload: string, aad: string) => string;
  encrypt: (plaintext: string, aad: string) => { payload: string; version: number };
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  timing?: Partial<Record<keyof typeof PUBLISH_TIMING, number>>;
}

export type PublishOutcome = "published" | "failed" | "retry_scheduled" | "missed" | "skipped" | "refreshed";

class Permanent extends Error {}
class Retry extends Error {
  constructor(message: string, public backoffSeconds = 60) {
    super(message);
  }
}

interface PostRow {
  id: string;
  workspace_id: string;
  status: string;
  caption: string;
  share_to_feed: boolean;
  ai_disclosure: boolean;
  thumb_offset_ms: number;
  cover_asset_id: string | null;
  scheduled_at: Date | null;
  approved_at: Date | null;
  container_id: string | null;
  container_created_at: Date | null;
  caption_hash: string | null;
  render_output: string | null;
  render_stats: { durationSeconds?: number; width?: number; height?: number; videoCodec?: string | null; audioCodec?: string | null; fps?: number | null; bitRate?: number | null; sizeBytes?: number | null } | null;
  cover_path: string | null;
  account_id: string | null;
  account_status: string | null;
  can_publish: boolean | null;
  ig_user_id: string | null;
  encrypted_token: string | null;
  token_expires_at: Date | null;
}

export function reelsSpecProblems(stats: PostRow["render_stats"]): string[] {
  if (!stats) return ["The render has no measured stats"];
  const p: string[] = [];
  const d = stats.durationSeconds ?? 0;
  if (d < REELS_SPECS.minSeconds) p.push(`Reels must be at least ${REELS_SPECS.minSeconds}s (this video is ${d.toFixed(1)}s)`);
  if (d > REELS_SPECS.maxSeconds) p.push(`Reels can be at most ${REELS_SPECS.maxSeconds / 60} minutes`);
  if (stats.sizeBytes && stats.sizeBytes > REELS_SPECS.maxBytes) p.push("The video is larger than 300 MB");
  if (stats.width && stats.width > REELS_SPECS.maxWidth) p.push(`The video is wider than ${REELS_SPECS.maxWidth}px`);
  if (stats.videoCodec && !(REELS_SPECS.videoCodecs as readonly string[]).includes(stats.videoCodec)) p.push(`Video codec ${stats.videoCodec} is not supported (H.264 or HEVC)`);
  if (stats.audioCodec && !(REELS_SPECS.audioCodecs as readonly string[]).includes(stats.audioCodec)) p.push(`Audio codec ${stats.audioCodec} is not supported (AAC)`);
  if (stats.fps && (stats.fps < REELS_SPECS.minFps || stats.fps > REELS_SPECS.maxFps)) p.push(`Frame rate ${stats.fps} is outside ${REELS_SPECS.minFps}–${REELS_SPECS.maxFps} fps`);
  if (stats.bitRate && stats.bitRate > REELS_SPECS.maxVideoBitrate) p.push("Bitrate is above 25 Mbps");
  return p;
}

function decryptOrFail(deps: PublishWorkerDeps, payload: string, aad: string): string {
  try {
    return deps.decrypt(payload, aad);
  } catch {
    throw new Permanent("The stored Instagram token could not be decrypted (check TOKEN_ENCRYPTION_KEY on the worker), or reconnect the account");
  }
}

async function log(deps: PublishWorkerDeps, postId: string, step: string, outcome: "ok" | "retry" | "error" | "info", message: string, extra: { http?: number | null; code?: string | null; data?: Record<string, unknown> } = {}) {
  await deps.pool.query("select public.log_publish_attempt($1, $2, $3, $4, $5, $6, $7)", [postId, step, outcome, extra.http ?? null, extra.code ?? null, message.slice(0, 1000), JSON.stringify(extra.data ?? {})]);
}

async function heartbeat(deps: PublishWorkerDeps, job: PublishJob) {
  await deps.pool.query("select public.heartbeat_publish_job($1, $2)", [job.id, deps.workerId]);
}

async function loadPost(deps: PublishWorkerDeps, postId: string): Promise<PostRow | undefined> {
  const { rows } = await deps.pool.query(
    `select p.id, p.workspace_id, p.status, p.caption, p.share_to_feed, p.ai_disclosure, p.thumb_offset_ms, p.cover_asset_id,
            p.scheduled_at, p.approved_at, p.container_id, p.container_created_at, p.caption_hash,
            r.output_path as render_output, r.stats as render_stats, m.proxy_path as cover_path,
            a.id as account_id, a.status as account_status, a.can_publish, a.external_account_id as ig_user_id,
            c.encrypted_access_token as encrypted_token, c.token_expires_at
     from public.publish_posts p
     join public.video_renders r on r.id = p.render_id
     left join public.media_assets m on m.id = p.cover_asset_id
     left join public.social_accounts a on a.workspace_id = p.workspace_id
     left join public.social_account_credentials c on c.social_account_id = a.id
     where p.id = $1`,
    [postId],
  );
  return rows[0];
}

async function markPublished(deps: PublishWorkerDeps, post: PostRow, api: InstagramPublisher, mediaId: string | null, permalink: string | null) {
  let link = permalink;
  if (mediaId && !link) {
    try {
      link = (await api.media(mediaId)).permalink ?? null;
    } catch (e) {
      await log(deps, post.id, "permalink", "info", `Published, but the link could not be fetched yet: ${(e as Error).message}`);
    }
  }
  const safeLink = link && /^https:\/\/(www\.)?instagram\.com\//.test(link) ? link : null;
  await deps.pool.query("update public.publish_posts set status = 'published', media_id = $2, permalink = $3, published_at = now(), error = null where id = $1", [post.id, mediaId, safeLink]);
  await log(deps, post.id, "permalink", "ok", safeLink ? `Published: ${safeLink}` : "Published", { data: { media_id: mediaId } });
}

/** The container says PUBLISHED but we have no media id: find our post among recent media. */
async function reconcile(deps: PublishWorkerDeps, post: PostRow, api: InstagramPublisher): Promise<void> {
  const hash = post.caption_hash ?? captionHash(post.caption);
  const since = post.container_created_at ? new Date(post.container_created_at).getTime() - 60_000 : 0;
  const recent = await api.recentMedia(post.ig_user_id!, 25);
  // Ignore media already linked to another post (e.g. the same caption published before).
  const { rows: taken } = await deps.pool.query("select media_id from public.publish_posts where media_id = any($1::text[]) and id <> $2", [recent.map((m) => m.id), post.id]);
  const used = new Set(taken.map((r) => r.media_id as string));
  const match = recent.find((m) => !used.has(m.id) && captionHash(m.caption ?? "") === hash && (!m.timestamp || new Date(m.timestamp).getTime() >= since));
  await log(deps, post.id, "reconcile", "ok", match ? "Found the published post on the account; not publishing again" : "Instagram reports the container as published; the post could not be matched among recent media", { data: { media_id: match?.id ?? null } });
  await markPublished(deps, post, api, match?.id ?? null, match?.permalink ?? null);
}

async function publishPost(job: PublishJob, deps: PublishWorkerDeps): Promise<PublishOutcome> {
  const t = { ...PUBLISH_TIMING, ...deps.timing };
  const now = () => (deps.now ? deps.now() : new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const post = await loadPost(deps, job.post_id!);
  if (!post || post.status !== "publishing") {
    await deps.pool.query("select public.fail_publish_job($1, $2, $3, false)", [job.id, deps.workerId, "Post is no longer scheduled"]);
    return "skipped";
  }

  // D6: never post late automatically.
  const due = post.scheduled_at ?? post.approved_at;
  if (!post.container_id && due && now().getTime() - new Date(due).getTime() > t.missedGraceMinutes * 60_000) {
    await log(deps, post.id, "missed", "error", `The scheduled time passed more than ${t.missedGraceMinutes} minutes ago; not publishing late`);
    await deps.pool.query("select public.miss_publish_job($1, $2)", [job.id, deps.workerId]);
    return "missed";
  }

  // Preflight
  if (!post.account_id || post.account_status !== "connected" || !post.ig_user_id || !post.encrypted_token) throw new Permanent("The Instagram account is not connected");
  if (!post.can_publish) throw new Permanent("Reconnect Instagram to grant publishing permission");
  if (post.token_expires_at && new Date(post.token_expires_at).getTime() < now().getTime()) throw new Permanent("The Instagram access token expired; reconnect the account");
  if (!post.render_output || !post.render_output.startsWith(`${post.workspace_id}/`)) throw new Permanent("The render file is missing");
  const spec = reelsSpecProblems(post.render_stats);
  if (spec.length) throw new Permanent(spec.join("; "));
  await log(deps, post.id, "preflight", "ok", "Account, token, render and Reels specs checked");

  const token = decryptOrFail(deps, post.encrypted_token, post.workspace_id);
  const api = deps.publisherFor(token);
  let containerId = post.container_id;

  // A container older than its 24 h lifetime cannot be published.
  if (containerId && post.container_created_at && now().getTime() - new Date(post.container_created_at).getTime() > (t.containerTtlHours - 1) * 3600_000) {
    await log(deps, post.id, "container", "info", "Previous container is about to expire; creating a new one");
    await deps.pool.query("update public.publish_posts set container_id = null, container_created_at = null where id = $1", [post.id]);
    containerId = null;
  }

  if (!containerId) {
    const quota = await api.publishingLimit(post.ig_user_id);
    const total = quota.total ?? t.defaultQuotaTotal;
    await deps.pool.query("update public.social_accounts set publish_quota_used = $2, publish_quota_total = $3, publish_quota_checked_at = now() where id = $1", [post.account_id, quota.used, total]);
    if (quota.used >= total) {
      await log(deps, post.id, "quota", "retry", `Publishing limit reached (${quota.used}/${total} in 24 h); will retry`);
      throw new Retry("Instagram publishing limit reached", 30 * 60);
    }
    await log(deps, post.id, "quota", "ok", `${quota.used}/${total} posts used in the last 24 h`);

    const videoUrl = await deps.signUrl(post.render_output, t.signedUrlSeconds);
    const coverUrl = post.cover_path ? await deps.signUrl(post.cover_path, t.signedUrlSeconds) : null;
    const hash = captionHash(post.caption);
    containerId = await api.createReelContainer(post.ig_user_id, {
      videoUrl, caption: post.caption, shareToFeed: post.share_to_feed, coverUrl, thumbOffsetMs: coverUrl ? null : post.thumb_offset_ms, aiGenerated: post.ai_disclosure,
    });
    // Persist immediately so a crash or retry reuses this container instead of creating another.
    await deps.pool.query("update public.publish_posts set container_id = $2, container_created_at = now(), caption_hash = $3 where id = $1", [post.id, containerId, hash]);
    post.container_id = containerId;
    post.container_created_at = new Date();
    post.caption_hash = hash;
    await log(deps, post.id, "container", "ok", "Media container created; Instagram is processing the video", { data: { container_id: containerId } });
  }

  // Poll: once per interval, at most statusMaxPolls times (Meta's guidance).
  let status: Awaited<ReturnType<InstagramPublisher["containerStatus"]>> | null = null;
  for (let i = 0; i < t.statusMaxPolls; i++) {
    status = await api.containerStatus(containerId);
    if (status.status !== "IN_PROGRESS") break;
    await heartbeat(deps, job);
    if (i < t.statusMaxPolls - 1) await sleep(t.statusPollIntervalMs);
  }
  if (!status || status.status === "IN_PROGRESS") {
    await log(deps, post.id, "status", "retry", "Instagram is still processing the video; will check again");
    throw new Retry("Instagram is still processing the video", 120);
  }
  if (status.status === "PUBLISHED") {
    await reconcile(deps, post, api);
    return "published";
  }
  if (status.status === "EXPIRED") {
    await deps.pool.query("update public.publish_posts set container_id = null, container_created_at = null where id = $1", [post.id]);
    await log(deps, post.id, "status", "retry", "The container expired; a new one will be created");
    throw new Retry("Container expired", 30);
  }
  if (status.status === "ERROR") {
    await log(deps, post.id, "status", "error", `Instagram could not process the video${status.detail ? `: ${status.detail}` : ""}`);
    throw new Permanent(`Instagram could not process the video${status.detail ? `: ${status.detail}` : ""}`);
  }
  await log(deps, post.id, "status", "ok", "Video processed; publishing");

  let mediaId: string;
  try {
    mediaId = await api.publish(post.ig_user_id, containerId);
  } catch (e) {
    if (e instanceof GraphApiError && e.info.ambiguous) {
      // The publish call may have succeeded. Check before ever retrying.
      const after = await api.containerStatus(containerId).catch(() => null);
      if (after?.status === "PUBLISHED") {
        await reconcile(deps, post, api);
        return "published";
      }
    }
    throw e;
  }
  await log(deps, post.id, "publish", "ok", "Published to Instagram", { data: { media_id: mediaId } });
  await markPublished(deps, post, api, mediaId, null);
  return "published";
}

async function refreshAccountToken(job: PublishJob, deps: PublishWorkerDeps): Promise<PublishOutcome> {
  const { rows } = await deps.pool.query(
    `select a.id, a.workspace_id, a.status, c.encrypted_access_token, c.token_expires_at
     from public.social_accounts a join public.social_account_credentials c on c.social_account_id = a.id where a.id = $1`,
    [job.social_account_id],
  );
  const a = rows[0];
  if (!a || a.status !== "connected") throw new Permanent("Account is not connected");
  const token = decryptOrFail(deps, a.encrypted_access_token, a.workspace_id);
  const fresh = await deps.refreshToken(token);
  const enc = deps.encrypt(fresh.accessToken, a.workspace_id);
  const expires = fresh.expiresIn > 0 ? new Date(Date.now() + fresh.expiresIn * 1000).toISOString() : null;
  await deps.pool.query("update public.social_account_credentials set encrypted_access_token = $2, key_version = $3, token_expires_at = $4 where social_account_id = $1", [a.id, enc.payload, enc.version, expires]);
  await deps.pool.query("update public.social_accounts set token_refreshed_at = now(), last_error = null where id = $1", [a.id]);
  return "refreshed";
}

export async function claimPublishJob(pool: Pool, workerId: string): Promise<PublishJob | null> {
  const { rows } = await pool.query("select id, workspace_id, kind, post_id, social_account_id, attempts, max_attempts from public.claim_publish_job($1)", [workerId]);
  return rows[0] ?? null;
}

export async function processPublishJob(job: PublishJob, deps: PublishWorkerDeps): Promise<PublishOutcome> {
  try {
    const outcome = job.kind === "publish" ? await publishPost(job, deps) : await refreshAccountToken(job, deps);
    if (outcome === "published" || outcome === "refreshed") await deps.pool.query("select public.finish_publish_job($1, $2)", [job.id, deps.workerId]);
    return outcome;
  } catch (err) {
    let retryable = true;
    let backoff = Math.min(60 * 2 ** Math.max(0, job.attempts - 1), 15 * 60);
    let message = err instanceof Error ? err.message : String(err);
    if (err instanceof Permanent) retryable = false;
    if (err instanceof Retry) backoff = err.backoffSeconds;
    if (err instanceof GraphApiError) {
      retryable = err.info.retryable;
      if (err.info.quota) backoff = 30 * 60;
      message = `Instagram: ${err.message}`;
      if (err.info.tokenInvalid) {
        const accountId = job.kind === "token_refresh" ? job.social_account_id : (await deps.pool.query("select id from public.social_accounts where workspace_id = $1", [job.workspace_id])).rows[0]?.id;
        if (accountId) await deps.pool.query("update public.social_accounts set status = 'expired', last_error = $2 where id = $1", [accountId, "Access token is no longer valid. Reconnect Instagram."]);
        message = "Instagram access is no longer valid. Reconnect the account and publish again.";
      }
      if (job.post_id) await log(deps, job.post_id, "publish", retryable ? "retry" : "error", message, { http: err.info.status, code: err.info.code });
    } else if (job.post_id && !(err instanceof Retry)) {
      await log(deps, job.post_id, "preflight", retryable ? "retry" : "error", message).catch(() => undefined);
    }
    const { rows } = await deps.pool.query("select public.fail_publish_job($1, $2, $3, $4, $5) as r", [job.id, deps.workerId, message, retryable, backoff]);
    return rows[0].r as PublishOutcome;
  }
}

/** Queues token refreshes; call periodically from the worker loop. */
export async function enqueueTokenRefreshes(pool: Pool): Promise<number> {
  const { rows } = await pool.query("select public.enqueue_token_refreshes() as n");
  return Number(rows[0].n);
}
