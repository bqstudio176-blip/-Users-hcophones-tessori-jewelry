import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, asService, asUser, createUser, createWorkspace, pool, sql, upgradePlan, type TestUser } from "./helpers";
import { createScript, createVideo } from "./video-helpers";

/**
 * Publish database layer: post creation from ready videos, render locking,
 * caption limits, approval roles, scheduling window, idempotency, cancel,
 * worker-only functions, missed slots, token refresh queueing, D7 and
 * workspace isolation.
 */
let owner: TestUser;
let member: TestUser;
let outsider: TestUser;
let ws: { id: string };
let other: { id: string };

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? "error";
  }
};

/** A video marked ready with a completed final render (setup shortcut). */
async function readyVideo(user: TestUser, workspaceId: string) {
  const scriptId = await createScript(user, workspaceId);
  const v = await createVideo(user, scriptId);
  const { rows } = await sql(
    `insert into public.video_renders (workspace_id, project_id, kind, status, timeline_version, timeline, duration_seconds, output_path, checks, requested_by)
     values ($1, $2, 'final', 'completed', 1, $3, 6, $4, '{"overall":"pass","items":[]}', $5) returning id`,
    [workspaceId, v.id, JSON.stringify(v.timeline), `${workspaceId}/renders/x/video.mp4`, user.id],
  );
  await sql("update public.video_projects set status = 'ready', ready_render_id = $2 where id = $1", [v.id, rows[0].id]);
  return { projectId: v.id, renderId: rows[0].id as string };
}

async function connect(workspaceId: string, user: TestUser, scopes = ["instagram_business_basic", "instagram_business_content_publish"]) {
  const { rows } = await sql(
    "insert into public.social_accounts (workspace_id, status, external_account_id, username, scopes, connected_by, connected_at) values ($1, 'connected', '17841400000000000', 'brand', $2, $3, now()) returning id",
    [workspaceId, scopes, user.id],
  );
  await sql("insert into public.social_account_credentials (social_account_id, workspace_id, encrypted_access_token, token_expires_at) values ($1, $2, 'enc', now() + interval '3 days')", [rows[0].id, workspaceId]);
  return rows[0].id as string;
}

const newPost = async (user: TestUser, projectId: string) => (await asUser(user, (q) => q("select public.create_publish_post($1) as id", [projectId]))).rows[0].id as string;
const post = async (id: string) => (await sql("select * from public.publish_posts where id = $1", [id])).rows[0];
const update = (user: TestUser, id: string, caption: string, offset = 0) =>
  asUser(user, (q) => q("select public.update_publish_post($1, $2, true, false, $3, null) as s", [id, caption, offset]));
const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

let accountId: string;
beforeAll(async () => {
  owner = await createUser();
  member = await createUser();
  outsider = await createUser();
  ws = await createWorkspace(owner, "Publish WS");
  await upgradePlan(ws.id);
  await addMember(ws.id, owner, member, "member");
  other = await createWorkspace(outsider, "Other publish WS");
  accountId = await connect(ws.id, owner);
});
afterAll(() => pool.end());

describe("posts", () => {
  it("can only be created from a video marked ready, and lock its ready render", async () => {
    const scriptId = await createScript(owner, ws.id);
    const draftVideo = await createVideo(owner, scriptId);
    expect(await code(asUser(member, (q) => q("select public.create_publish_post($1)", [draftVideo.id])))).toBe("22023");
    const { projectId, renderId } = await readyVideo(owner, ws.id);
    const id = await newPost(member, projectId);
    const p = await post(id);
    expect([p.status, p.render_id, p.social_account_id]).toEqual(["draft", renderId, accountId]);
    expect(await code(asUser(outsider, (q) => q("select public.create_publish_post($1)", [projectId])))).toBe("P0002");
  });

  it("enforces Instagram caption limits and keeps the cover frame inside the video", async () => {
    const { projectId } = await readyVideo(owner, ws.id);
    const id = await newPost(member, projectId);
    expect(await code(update(member, id, "x".repeat(2201)))).toBe("22023");
    expect(await code(update(member, id, Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(" ")))).toBe("22023");
    expect(await code(update(member, id, Array.from({ length: 21 }, (_, i) => `@user${i}`).join(" ")))).toBe("22023");
    expect(await code(update(member, id, "ok", 7000))).toBe("22023");
    expect((await update(member, id, "Great caption #reels @friend", 1500)).rows[0].s).toBe("draft");
    expect((await post(id)).thumb_offset_ms).toBe(1500);
    // Clients cannot write posts directly.
    expect(await code(asUser(member, (q) => q("update public.publish_posts set status = 'published' where id = $1", [id])))).toBe("42501");
  });
});

describe("approval and scheduling", () => {
  it("members must submit for approval; owners review with a reason for rejections", async () => {
    const { projectId } = await readyVideo(owner, ws.id);
    const id = await newPost(member, projectId);
    await update(member, id, "Hello");
    expect(await code(asUser(member, (q) => q("select public.schedule_publish_post($1, null)", [id])))).toBe("42501");
    await asUser(member, (q) => q("select public.submit_publish_post($1, $2)", [id, inMinutes(120)]));
    expect((await post(id)).status).toBe("pending_approval");
    expect(await code(asUser(member, (q) => q("select public.review_publish_post($1, true)", [id])))).toBe("42501");
    expect(await code(asUser(owner, (q) => q("select public.review_publish_post($1, false, '')", [id])))).toBe("22023");
    await asUser(owner, (q) => q("select public.review_publish_post($1, false, 'Shorter caption please')", [id]));
    expect((await post(id)).status).toBe("draft");
    expect((await post(id)).rejected_reason).toBe("Shorter caption please");
    await asUser(member, (q) => q("select public.submit_publish_post($1, $2)", [id, inMinutes(120)]));
    await asUser(owner, (q) => q("select public.review_publish_post($1, true)", [id]));
    const p = await post(id);
    expect(p.status).toBe("scheduled");
    expect(new Date(p.scheduled_at).getTime()).toBeGreaterThan(Date.now() + 100 * 60_000);
    const jobs = await sql("select status, run_after from public.publish_jobs where post_id = $1", [id]);
    expect(jobs.rows).toHaveLength(1);
    expect(jobs.rows[0].status).toBe("queued");
  });

  it("lets members schedule directly when the owner turns approval off (owner/admin only setting)", async () => {
    const denied = await asUser(member, (q) => q("update public.workspace_settings set require_publish_approval = false where workspace_id = $1", [ws.id]));
    expect(denied.rowCount).toBe(0);
    await asUser(owner, (q) => q("update public.workspace_settings set require_publish_approval = false where workspace_id = $1", [ws.id]));
    try {
      const { projectId } = await readyVideo(owner, ws.id);
      const id = await newPost(member, projectId);
      await asUser(member, (q) => q("select public.schedule_publish_post($1, null)", [id]));
      expect((await post(id)).status).toBe("scheduled");
      await asUser(member, (q) => q("select public.cancel_publish_post($1)", [id]));
    } finally {
      await asUser(owner, (q) => q("update public.workspace_settings set require_publish_approval = true where workspace_id = $1", [ws.id]));
    }
  });

  it("schedules between 10 minutes and 60 days ahead, idempotently", async () => {
    const { projectId } = await readyVideo(owner, ws.id);
    const id = await newPost(owner, projectId);
    expect(await code(asUser(owner, (q) => q("select public.schedule_publish_post($1, $2)", [id, inMinutes(3)])))).toBe("22023");
    expect(await code(asUser(owner, (q) => q("select public.schedule_publish_post($1, $2)", [id, inMinutes(61 * 24 * 60)])))).toBe("22023");
    const key = `k-${Date.now()}`;
    await asUser(owner, (q) => q("select public.schedule_publish_post($1, $2, $3)", [id, inMinutes(30), key]));
    await asUser(owner, (q) => q("select public.schedule_publish_post($1, $2, $3)", [id, inMinutes(30), key]));
    expect((await sql("select count(*)::int as n from public.publish_jobs where post_id = $1", [id])).rows[0].n).toBe(1);
  });

  it("editing a scheduled post returns it to draft and cancels the job; cancel works before publishing starts", async () => {
    const { projectId } = await readyVideo(owner, ws.id);
    const id = await newPost(owner, projectId);
    await asUser(owner, (q) => q("select public.schedule_publish_post($1, $2)", [id, inMinutes(30)]));
    await update(owner, id, "Changed");
    expect((await post(id)).status).toBe("draft");
    expect((await sql("select status from public.publish_jobs where post_id = $1", [id])).rows.map((r) => r.status)).toEqual(["canceled"]);
    await asUser(owner, (q) => q("select public.schedule_publish_post($1, null)", [id]));
    await asUser(owner, (q) => q("select public.cancel_publish_post($1)", [id]));
    expect((await post(id)).status).toBe("canceled");
    const log = (await sql("select step from public.publish_attempts where post_id = $1 order by id", [id])).rows.map((r) => r.step);
    expect(log).toContain("cancel");
  });

  it("refuses to schedule without a publishing-capable connected account", async () => {
    const ws2 = await createWorkspace(owner, "No publish scope");
    await connect(ws2.id, owner, ["instagram_business_basic"]);
    const { projectId } = await readyVideo(owner, ws2.id);
    const id = await newPost(owner, projectId);
    expect((await sql("select can_publish from public.social_accounts where workspace_id = $1", [ws2.id])).rows[0].can_publish).toBe(false);
    expect(await code(asUser(owner, (q) => q("select public.schedule_publish_post($1, null)", [id])))).toBe("22023");
  });
});

describe("worker functions", () => {
  it("are service-role only; claim moves the post to publishing and it cannot be cancelled", async () => {
    expect(await code(asUser(owner, (q) => q("select * from public.claim_publish_job('w')")))).toBe("42501");
    await sql("update public.publish_jobs set status = 'canceled' where status in ('queued','running')");
    const { projectId } = await readyVideo(owner, ws.id);
    const id = await newPost(owner, projectId);
    await asUser(owner, (q) => q("select public.schedule_publish_post($1, null)", [id]));
    const job = (await asService((q) => q("select * from public.claim_publish_job('w1')"))).rows[0];
    expect(job.post_id).toBe(id);
    expect((await post(id)).status).toBe("publishing");
    expect(await code(asUser(owner, (q) => q("select public.cancel_publish_post($1)", [id])))).toBe("22023");
    expect(await code(update(owner, id, "nope"))).toBe("22023");
    // Retry keeps the post in "publishing"; the final failure marks it failed.
    await asService((q) => q("select public.fail_publish_job($1, 'w1', 'transient', true, 1)", [job.id]));
    expect((await post(id)).status).toBe("publishing");
    await sql("update public.publish_jobs set max_attempts = 1, run_after = now() - interval '1 minute' where id = $1", [job.id]);
    await asService((q) => q("select * from public.claim_publish_job('w1')"));
    await asService((q) => q("select public.fail_publish_job($1, 'w1', 'boom', true)", [job.id]));
    expect((await post(id)).status).toBe("failed");
    // Attempts are append-only, even for the service role.
    await asService((q) => q("select public.log_publish_attempt($1, 'container', 'error', 400, '100', 'bad', '{}')", [id]));
    expect(await code(asService((q) => q("delete from public.publish_attempts where post_id = $1", [id])))).toBe("42501");
  });

  it("marks missed slots without publishing, and queues token refreshes", async () => {
    await sql("update public.publish_jobs set status = 'canceled' where status in ('queued','running')");
    const { projectId } = await readyVideo(owner, ws.id);
    const id = await newPost(owner, projectId);
    await asUser(owner, (q) => q("select public.schedule_publish_post($1, null)", [id]));
    const job = (await asService((q) => q("select * from public.claim_publish_job('w2')"))).rows[0];
    await asService((q) => q("select public.miss_publish_job($1, 'w2')", [job.id]));
    expect((await post(id)).status).toBe("missed");
    await sql("update public.social_accounts set token_refreshed_at = now() - interval '2 days' where id = $1", [accountId]);
    const n = (await asService((q) => q("select public.enqueue_token_refreshes() as n"))).rows[0].n;
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await asService((q) => q("select public.enqueue_token_refreshes() as n"))).rows[0].n).toBe(0); // no duplicates
  });
});

describe("isolation and D7", () => {
  it("hides posts, attempts and jobs from other workspaces", async () => {
    for (const t of ["publish_posts", "publish_attempts", "publish_jobs"]) {
      const { rows } = await asUser(outsider, (q) => q(`select count(*)::int as n from public.${t} where workspace_id = $1`, [ws.id]));
      expect(rows[0].n, t).toBe(0);
    }
    const { projectId } = await readyVideo(owner, ws.id);
    const id = await newPost(owner, projectId);
    for (const s of [`select public.update_publish_post('${id}', 'x', true, false, 0, null)`, `select public.schedule_publish_post('${id}', null)`, `select public.cancel_publish_post('${id}')`]) {
      expect(await code(asUser(outsider, (q) => q(s))), s).toBe("P0002");
    }
    void other;
  });

  it("blocks deleting a video with published posts, but drafts are deleted with it", async () => {
    const a = await readyVideo(owner, ws.id);
    const pid = await newPost(owner, a.projectId);
    await sql("update public.publish_posts set status = 'published', media_id = '1790000000001' where id = $1", [pid]);
    const del = await asUser(owner, (q) => q("delete from public.video_projects where id = $1", [a.projectId]));
    expect(del.rowCount).toBe(0);
    const b = await readyVideo(owner, ws.id);
    const draft = await newPost(owner, b.projectId);
    const del2 = await asUser(owner, (q) => q("delete from public.video_projects where id = $1", [b.projectId]));
    expect(del2.rowCount).toBe(1);
    expect(await post(draft)).toBeUndefined();
  });

  it("blocks deleting a video while a render runs, and a voiceover take the timeline uses (Phase 4 policy fix)", async () => {
    const a = await readyVideo(owner, ws.id);
    await sql("insert into public.video_renders (workspace_id, project_id, kind, status, timeline_version, timeline, duration_seconds) select workspace_id, id, 'draft', 'processing', 1, timeline, 6 from public.video_projects where id = $1", [a.projectId]);
    expect((await asUser(owner, (q) => q("delete from public.video_projects where id = $1", [a.projectId]))).rowCount).toBe(0);
    const { rows: asset } = await sql("insert into public.media_assets (workspace_id, kind, title, storage_path, mime, size_bytes, status, rights_confirmed_at) values ($1, 'audio', 'vo', $2, 'audio/mp4', 10, 'ready', now()) returning id", [ws.id, `${ws.id}/assets/${crypto.randomUUID()}/a.m4a`]);
    const take = async () => (await sql("insert into public.voiceover_takes (workspace_id, project_id, asset_id) values ($1, $2, $3) returning id", [ws.id, a.projectId, asset[0].id])).rows[0].id as string;
    const used = await take();
    await sql("update public.video_projects set timeline = jsonb_set(timeline, '{voiceover}', $2::jsonb) where id = $1", [a.projectId, JSON.stringify({ asset_id: asset[0].id, take_id: used, volume: 1, offset: 0 })]);
    expect((await asUser(owner, (q) => q("delete from public.voiceover_takes where id = $1", [used]))).rowCount).toBe(0);
    const unused = await take();
    expect((await asUser(owner, (q) => q("delete from public.voiceover_takes where id = $1", [unused]))).rowCount).toBe(1);
  });
});
