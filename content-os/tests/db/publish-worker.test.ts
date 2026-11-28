import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { InstagramPublisher, classifyGraphError } from "@/server/publish/instagram-api";
import { claimPublishJob, enqueueTokenRefreshes, processPublishJob, type PublishWorkerDeps } from "@/server/publish/worker";
import { FakeMeta } from "../fixtures/fake-meta";
import { asUser, createUser, createWorkspace, pool, sql, upgradePlan, type TestUser } from "./helpers";
import { createScript, createVideo } from "./video-helpers";

/**
 * Publish worker against the REAL Postgres queue/RPCs and a FAKE Meta API.
 * Live Instagram publishing is not possible in this environment.
 */
let owner: TestUser;
let ws: { id: string };
let accountId: string;
const IG = "17841400000000077";

beforeAll(async () => {
  owner = await createUser();
  ws = await createWorkspace(owner, "Publish worker WS");
  await upgradePlan(ws.id);
  const { rows } = await sql(
    "insert into public.social_accounts (workspace_id, status, external_account_id, username, scopes, connected_by, connected_at) values ($1, 'connected', $2, 'brand', $3, $4, now()) returning id",
    [ws.id, IG, ["instagram_business_basic", "instagram_business_content_publish"], owner.id],
  );
  accountId = rows[0].id;
  await sql("insert into public.social_account_credentials (social_account_id, workspace_id, encrypted_access_token, token_expires_at) values ($1, $2, 'enc:IGTOKEN', now() + interval '50 days')", [accountId, ws.id]);
});
afterAll(() => pool.end());
beforeEach(async () => {
  await sql("update public.publish_jobs set status = 'canceled' where status in ('queued', 'running')");
  await sql("update public.social_accounts set status = 'connected' where id = $1", [accountId]);
});

function deps(meta: FakeMeta, over: Partial<PublishWorkerDeps> = {}): PublishWorkerDeps {
  return {
    pool,
    workerId: "pub-test",
    publisherFor: (token) => new InstagramPublisher(token, meta.fetch),
    refreshToken: async () => ({ accessToken: "IGTOKEN2", expiresIn: 60 * 86400 }),
    signUrl: async (p) => `https://storage.test/${p}?token=signed`,
    decrypt: (payload) => payload.replace(/^enc:/, ""),
    encrypt: (t) => ({ payload: `enc:${t}`, version: 1 }),
    sleep: async () => undefined,
    timing: { statusPollIntervalMs: 0 },
    ...over,
  };
}

/** Ready video + post scheduled to publish now (owner skips approval). */
async function scheduledPost(caption = "New reel! #content") {
  const scriptId = await createScript(owner, ws.id);
  const v = await createVideo(owner, scriptId);
  const { rows } = await sql(
    `insert into public.video_renders (workspace_id, project_id, kind, status, timeline_version, timeline, duration_seconds, output_path, checks, stats, requested_by)
     values ($1, $2, 'final', 'completed', 1, $3, 6, $4, '{"overall":"pass","items":[]}', $5, $6) returning id`,
    [ws.id, v.id, JSON.stringify(v.timeline), `${ws.id}/renders/r1/video.mp4`, JSON.stringify({ durationSeconds: 6, width: 1080, height: 1920, videoCodec: "h264", audioCodec: "aac", fps: 30, bitRate: 4_000_000, sizeBytes: 3_000_000 }), owner.id],
  );
  await sql("update public.video_projects set status = 'ready', ready_render_id = $2 where id = $1", [v.id, rows[0].id]);
  const id = (await asUser(owner, (q) => q("select public.create_publish_post($1) as id", [v.id]))).rows[0].id as string;
  await asUser(owner, (q) => q("select public.update_publish_post($1, $2, true, false, 1500, null)", [id, caption]));
  await asUser(owner, (q) => q("select public.schedule_publish_post($1, null)", [id]));
  return { id, renderId: rows[0].id as string };
}

const post = async (id: string) => (await sql("select * from public.publish_posts where id = $1", [id])).rows[0];
const steps = async (id: string) => (await sql("select step, outcome from public.publish_attempts where post_id = $1 order by id", [id])).rows.map((r) => `${r.step}:${r.outcome}`);
const runNext = async (meta: FakeMeta, over: Partial<PublishWorkerDeps> = {}) => {
  const job = await claimPublishJob(pool, "pub-test");
  expect(job).not.toBeNull();
  return processPublishJob(job!, deps(meta, over));
};

describe("publishing", () => {
  it("creates a Reels container from a signed URL, waits for FINISHED, publishes once and stores the permalink", async () => {
    const { id } = await scheduledPost();
    const meta = new FakeMeta({ statuses: ["IN_PROGRESS", "IN_PROGRESS", "FINISHED"] });
    expect(await runNext(meta)).toBe("published");
    const p = await post(id);
    expect(p.status).toBe("published");
    expect(p.media_id).toMatch(/^18/);
    expect(p.permalink).toBe(`https://www.instagram.com/reel/${p.media_id}/`);
    const create = meta.calls.find((c) => c.method === "POST" && /\/media$/.test(c.path))!;
    expect(create.body).toMatchObject({ media_type: "REELS", video_url: `https://storage.test/${ws.id}/renders/r1/video.mp4?token=signed`, caption: "New reel! #content", share_to_feed: true, thumb_offset: 1500 });
    expect(create.auth).toBe("Bearer IGTOKEN");
    expect(meta.calls.every((c) => !c.query.includes("IGTOKEN"))).toBe(true); // token never in URLs
    expect(meta.published).toHaveLength(1);
    expect(await steps(id)).toEqual(expect.arrayContaining(["preflight:ok", "quota:ok", "container:ok", "status:ok", "publish:ok", "permalink:ok"]));
    expect((await sql("select publish_quota_used, publish_quota_total from public.social_accounts where id = $1", [accountId])).rows[0]).toEqual({ publish_quota_used: 0, publish_quota_total: 50 });
  });

  it("never publishes twice when the publish call's response is lost", async () => {
    const { id } = await scheduledPost("Ambiguous publish");
    const meta = new FakeMeta({ publishFailure: "network", publishAppliesOnNetworkError: true });
    expect(await runNext(meta)).toBe("published");
    expect(meta.published).toHaveLength(1);
    expect(meta.count("POST", /media_publish$/)).toBe(1);
    const p = await post(id);
    expect(p.status).toBe("published");
    expect(p.media_id).toBe(meta.published[0]!.mediaId);
    expect(await steps(id)).toContain("reconcile:ok");
  });

  it("reconciles to the right post when the same caption was published before", async () => {
    const first = await scheduledPost("Same caption twice");
    const meta = new FakeMeta();
    expect(await runNext(meta)).toBe("published");
    const second = await scheduledPost("Same caption twice");
    meta.opts.publishFailure = "network";
    meta.opts.publishAppliesOnNetworkError = true;
    expect(await runNext(meta)).toBe("published");
    const [a, b] = [await post(first.id), await post(second.id)];
    expect(b.media_id).not.toBe(a.media_id);
    expect(b.media_id).toBe(meta.published[1]!.mediaId);
  });

  it("retries a lost publish that did not apply, reusing the same container", async () => {
    const { id } = await scheduledPost("Retry me");
    const meta = new FakeMeta({ publishFailure: "network" });
    expect(await runNext(meta)).toBe("retry_scheduled");
    const first = await post(id);
    expect(first.status).toBe("publishing");
    expect(first.container_id).toBeTruthy();
    meta.opts.publishFailure = undefined;
    await sql("update public.publish_jobs set run_after = now() where post_id = $1", [id]);
    expect(await runNext(meta)).toBe("published");
    expect(meta.count("POST", /\/media$/)).toBe(1); // one container only
    expect(meta.published).toHaveLength(1);
  });

  it("keeps waiting while Instagram processes, then fails permanently on container ERROR", async () => {
    const { id } = await scheduledPost("Still processing");
    const meta = new FakeMeta({ statuses: ["IN_PROGRESS"] });
    expect(await runNext(meta)).toBe("retry_scheduled");
    expect(meta.count("GET", /^\/\d+$/)).toBe(5); // at most 5 polls per attempt
    meta.opts.statuses = ["ERROR"];
    await sql("update public.publish_jobs set run_after = now() where post_id = $1", [id]);
    expect(await runNext(meta)).toBe("failed");
    const p = await post(id);
    expect(p.status).toBe("failed");
    expect(p.error).toMatch(/could not process the video/);
    expect(meta.published).toHaveLength(0);
  });

  it("recreates an expired container", async () => {
    const { id } = await scheduledPost("Expired");
    const meta = new FakeMeta({ statuses: ["EXPIRED"] });
    expect(await runNext(meta)).toBe("retry_scheduled");
    expect((await post(id)).container_id).toBeNull();
    meta.opts.statuses = ["FINISHED"];
    await sql("update public.publish_jobs set run_after = now() where post_id = $1", [id]);
    expect(await runNext(meta)).toBe("published");
    expect(meta.count("POST", /\/media$/)).toBe(2);
  });

  it("waits when the publishing limit is reached instead of failing", async () => {
    const { id } = await scheduledPost("Quota");
    const meta = new FakeMeta({ quota: { used: 50, total: 50 } });
    expect(await runNext(meta)).toBe("retry_scheduled");
    expect(meta.count("POST", /\/media$/)).toBe(0);
    const job = (await sql("select run_after from public.publish_jobs where post_id = $1 and status = 'queued'", [id])).rows[0];
    expect(new Date(job.run_after).getTime()).toBeGreaterThan(Date.now() + 25 * 60_000);
  });

  it("stops and flags the account when the token is invalid", async () => {
    const { id } = await scheduledPost("Token");
    const meta = new FakeMeta({ containerFailure: { status: 400, body: { error: { message: "Error validating access token", code: 190 } } } });
    expect(await runNext(meta)).toBe("failed");
    expect((await post(id)).error).toMatch(/Reconnect/);
    expect((await sql("select status from public.social_accounts where id = $1", [accountId])).rows[0].status).toBe("expired");
  });

  it("marks a slot missed after the grace period and never posts late", async () => {
    const { id } = await scheduledPost("Late");
    const meta = new FakeMeta();
    const later = new Date(Date.now() + 3 * 3600_000);
    expect(await runNext(meta, { now: () => later })).toBe("missed");
    expect((await post(id)).status).toBe("missed");
    expect(meta.calls).toHaveLength(0);
  });

  it("refuses renders that break Reels specs (e.g. under 3 seconds)", async () => {
    const { id, renderId } = await scheduledPost("Too short");
    await sql("update public.video_renders set stats = jsonb_set(stats, '{durationSeconds}', '2') where id = $1", [renderId]);
    const meta = new FakeMeta();
    expect(await runNext(meta)).toBe("failed");
    expect((await post(id)).error).toMatch(/at least 3s/);
    expect(meta.calls).toHaveLength(0);
  });
});

describe("token refresh", () => {
  it("refreshes tokens close to expiry and stores the new encrypted token", async () => {
    await sql("update public.social_account_credentials set token_expires_at = now() + interval '3 days' where social_account_id = $1", [accountId]);
    await sql("update public.social_accounts set token_refreshed_at = now() - interval '2 days' where id = $1", [accountId]);
    expect(await enqueueTokenRefreshes(pool)).toBeGreaterThanOrEqual(1);
    // Other test files share the database: keep only this account's refresh job.
    await sql("update public.publish_jobs set status = 'canceled' where kind = 'token_refresh' and status = 'queued' and social_account_id <> $1", [accountId]);
    expect(await runNext(new FakeMeta())).toBe("refreshed");
    const c = (await sql("select encrypted_access_token, token_expires_at from public.social_account_credentials where social_account_id = $1", [accountId])).rows[0];
    expect(c.encrypted_access_token).toBe("enc:IGTOKEN2");
    expect(new Date(c.token_expires_at).getTime()).toBeGreaterThan(Date.now() + 59 * 86400_000);
    await sql("update public.social_account_credentials set encrypted_access_token = 'enc:IGTOKEN' where social_account_id = $1", [accountId]);
  });

  it("classifies Graph errors for retry decisions", () => {
    expect(classifyGraphError(400, { error: { code: 190, message: "bad token" } }).info).toMatchObject({ tokenInvalid: true, retryable: false });
    expect(classifyGraphError(400, { error: { code: 9, error_subcode: 2207042, message: "limit" } }).info).toMatchObject({ quota: true, retryable: true });
    expect(classifyGraphError(500, {}).info.retryable).toBe(true);
    expect(classifyGraphError(400, { error: { code: 100, message: "Invalid parameter" } }).info.retryable).toBe(false);
    expect(classifyGraphError(null, { error: { message: "timeout" } }).info).toMatchObject({ ambiguous: true, retryable: true });
    expect(classifyGraphError(400, { error: { message: "x access_token=SECRET&y" } }).message).not.toContain("SECRET");
  });
});

describe("AI caption suggestions (mock model)", () => {
  it("returns 3 validated captions within Instagram limits, charges 1 credit and rejects virality promises", async () => {
    const { pgCreativeDb } = await import("./creative-helpers");
    const { MockCreativeModel } = await import("../fixtures/creative-mock-model");
    const { generateCaptionSuggestions } = await import("@/server/creative/orchestrator");
    await sql("select public.apply_credit_transaction($1, 'grant', 20, 'test')", [ws.id]);
    const scriptId = await createScript(owner, ws.id);
    const v = await createVideo(owner, scriptId);
    const before = (await sql("select balance from public.usage_credits where workspace_id = $1", [ws.id])).rows[0].balance;
    const model = new MockCreativeModel();
    const ok = await generateCaptionSuggestions({ db: pgCreativeDb(owner), model, workspaceId: ws.id, userId: owner.id }, { projectId: v.id });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.captions).toHaveLength(3);
      expect(ok.captions[0]!.text).toMatch(/\n\n#budgeting #moneytips/);
      expect(ok.creditsCharged).toBe(1);
    }
    expect(model.calls[0]!.text).toContain('kind="script"'); // script passed as untrusted data
    expect((await sql("select balance from public.usage_credits where workspace_id = $1", [ws.id])).rows[0].balance).toBe(before - 1);
    await sql("update public.ai_agent_runs set created_at = created_at - interval '2 minutes' where workspace_id = $1", [ws.id]);
    const bad = new MockCreativeModel((purpose) => (purpose === "caption" ? { captions: [1, 2, 3].map(() => ({ text: "This will go viral, guaranteed views!", hashtags: ["#viral"], rationale: "x" })) } : undefined));
    const r = await generateCaptionSuggestions({ db: pgCreativeDb(owner), model: bad, workspaceId: ws.id, userId: owner.id }, { projectId: v.id });
    expect(r.ok).toBe(false);
    expect((await sql("select balance from public.usage_credits where workspace_id = $1", [ws.id])).rows[0].balance).toBe(before - 1);
  });
});
