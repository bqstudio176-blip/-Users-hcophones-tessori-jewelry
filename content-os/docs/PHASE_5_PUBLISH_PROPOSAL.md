# Phase 5 Proposal — Publish

> **Status: APPROVED on 2026-11-28 with the recommended decisions D1–D7, and IMPLEMENTED.** The [verify] items below were checked against Meta's documentation on 2026-11-28; see §12 for the verified values and the resulting changes.
> No Phase 5 brief exists. This scope follows the product sequence (… → Video Studio → **Publish** → Analytics), the Phase 1 Instagram connection foundation and the Phase 4 "ready to publish" hand-off. Open decisions are in §10.
>
> **Verification note:** Meta's developer documentation (developers.facebook.com) could not be reached from the build environment. Every Instagram API detail below marked **[verify]** comes from prior knowledge of the Instagram Content Publishing API. It must be checked against the current docs before or while implementing. These values will live in one config module so a correction is a one-line change.

## 1. Goal

Publish videos marked **Ready to publish** in Video Studio to the workspace's connected Instagram professional account as **Reels**, immediately or at a scheduled time. Track every post's status honestly and never publish anything twice.

## 2. Principles (carried over)

- **Nothing posts without an explicit human action.** AI may suggest captions; it never publishes.
- **Never publish twice.** Every publish has an idempotency key, the container id is persisted before publishing, and ambiguous outcomes are reconciled against the account's recent media before any retry.
- **Honest status.** Only states reported by Meta are shown: container `IN_PROGRESS`/`FINISHED`/`ERROR`/`EXPIRED`, then published media id and permalink. No invented progress.
- **Tokens stay server-side** (existing token vault). Publishing runs on the worker with the decrypted token, and the token is never sent to the browser.
- **Database authoritative**: RLS, `SECURITY DEFINER` RPCs, append-only audit of publish actions.

## 3. Scope

### 3.1 Connection upgrade
- Request the additional scope `instagram_business_content_publish` **[verify]** in the existing OAuth flow. Accounts connected in Phase 1 (basic scope only) see "Reconnect to enable publishing".
- **Token refresh:** long-lived Instagram tokens last about 60 days and can be refreshed once they are at least 24 hours old **[verify]**. A worker job refreshes tokens about 7 days before expiry and flags the account `expired` if refresh fails, so publishing stops with a clear message.
- Show the account's publishing quota (posts used in the last 24 hours) from `content_publishing_limit` **[verify]**.

### 3.2 Post composer
- Starts from a video in **Ready to publish** status, which locks the exact final render used.
- **Caption:** editor with a live character counter and limit checks: 2,200 characters, ≤ 30 hashtags, ≤ 20 @mentions **[verify]**.
- **Optional AI caption suggestions** (decision D3): 3 variants from the script, strategy and approved preferences, using the Phase 3 agent pipeline (schema validation, no virality promises, untrusted-data handling). Suggestions go into the editor only when the user picks one.
- **Cover:** pick a frame from the render (time offset), or upload a cover image (JPEG) **[verify `thumb_offset` / `cover_url`]**.
- **"Also share to feed"** toggle **[verify `share_to_feed`]**.
- **Preflight checks** before queuing:
  - render specs vs Reels requirements (container, codecs, duration and size limits **[verify]**)
  - caption limits
  - account connected with the publish scope and a valid token
  - remaining quota

### 3.3 Publish now or schedule
- **Publish now**, or **schedule** for a date and time in the workspace timezone.
- Scheduling is done by Content OS: the worker publishes at the scheduled time, because the Instagram API does not offer native scheduling for this flow **[verify]**.
- Scheduled posts can be rescheduled or cancelled until publishing starts.
- **Missed slots:** if the worker could not publish within the grace window (decision D6), the post becomes **Missed** and is not published late automatically.

### 3.4 Approval workflow (decision D1)
- Workspace setting "Require approval before publishing". When it is on, members submit posts, and owners or admins approve or reject them with a reason.
- Approving a scheduled post keeps its time. Approving a "publish now" post queues it immediately.
- Editing an approved post sends it back to *pending approval*.

### 3.5 Publishing pipeline (worker)
States: `draft → pending_approval → approved/scheduled → publishing → published` or `failed | canceled | missed`.

1. **Preflight again** (account, token, quota, render still the ready render).
2. **Create the media container:** `POST /{ig-user-id}/media` with `media_type=REELS`, `video_url`, `caption`, `share_to_feed`, and cover options **[verify]**. `video_url` is a **short-lived signed Storage URL** of the render, because Meta fetches the file from a public URL **[verify]**. The container id is stored immediately.
3. **Poll the container status** with backoff until `FINISHED` (or `ERROR`/`EXPIRED`), up to a time limit. Containers expire after about 24 hours **[verify]**.
4. **Publish:** `POST /{ig-user-id}/media_publish` with `creation_id`. Then store the media id, fetch the **permalink**, and record an audit log entry.
5. **Ambiguous failures** (timeouts after the publish call): before retrying, reconcile by listing the account's recent media and matching the container or caption hash, so a post is never duplicated.
6. **Retries:** transient errors are retried with backoff (3 attempts). Permanent errors (permissions, invalid media, quota) fail with Meta's message translated into plain language.

### 3.6 Calendar and history
- **Publish dashboard:** upcoming scheduled posts, pending approvals, recent posts with status, permalink and error.
- **Calendar** (month and week) of scheduled and published posts in the workspace timezone.
- **Post detail:** caption, cover, render used, full status timeline (container created → finished → published), who scheduled or approved it, and the Meta error if any.
- The video page shows its posts. A published video cannot be deleted (decision D7).

### 3.7 Notifications
- In-app status only: dashboard and post detail, plus a badge for pending approvals. Email and push are out of scope.

## 4. Out of scope (Phase 5)

- Feed images, carousels and Stories (decision D5 recommends Reels only).
- Other platforms (TikTok, YouTube Shorts).
- Deleting or editing posts after publishing. The Instagram API offers no deletion for this flow **[verify]**; users manage published posts in Instagram.
- Post analytics and insights (Analytics phase).
- Collaborators, location tags, product tags, music from Instagram's library.
- Email notifications.

## 5. Data model (new migrations)

| Table | Purpose |
|---|---|
| `social_accounts` (+columns) | `can_publish` (scope present), `token_refreshed_at`, quota snapshot (`publish_quota_used`, `publish_quota_checked_at`) |
| `workspace_settings` (+column) | `require_publish_approval boolean` |
| `publish_posts` | workspace, video project, **locked render id**, caption, cover (offset or asset), `share_to_feed`, `scheduled_at` (UTC) plus display timezone, status, `approval` (by, at, reason), `idempotency_key`, container id, media id, permalink, error, created_by |
| `publish_attempts` | Append-only log per post: step (preflight, container, poll, publish, reconcile), Meta response code and message (sanitised, no tokens), timestamps |
| `publish_jobs` (or reuse `video_jobs` with a new kind) | Queue for publish and token-refresh jobs, with `run_after = scheduled_at`. Same claim, heartbeat, retry and cancel semantics. |

RPCs: `create_publish_post`, `update_publish_post` (resets approval), `submit_for_approval`, `approve_post` / `reject_post` (owner/admin), `schedule_post` / `publish_now` (enqueue, idempotent), `cancel_post`, plus worker-only functions.

## 6. Architecture

- `src/server/publish/instagram-publisher.ts`: typed client for container create, status, publish, permalink and quota, with injectable `fetch`. **All endpoint paths, field names and limits sit in one config object marked [verify].**
- `src/server/publish/worker.ts`: the publish state machine, reconciliation and token refresh, run by the existing worker (`WORKER_QUEUES` gains `publish`).
- `src/server/publish/caption.ts`: limit checks (characters, hashtags, mentions) and the optional AI suggestion agent (prompt version `caption@1`).
- **Signed URLs** for `video_url` and covers are minted by the worker with the service role, with a short expiry (for example 2 hours) **[verify that Meta accepts signed URLs with query strings]**.

## 7. UI screens

1. Publish dashboard: upcoming, pending approval, recent, quota, account status.
2. Calendar (month and week).
3. Composer: caption, AI suggestions, cover picker, share-to-feed, preflight checks, publish now or schedule.
4. Post detail with status timeline.
5. Approval queue for owners and admins.
6. Settings: "Require approval" toggle; reconnect-for-publishing prompt on the Connections page.
7. Entry points: "Publish" on Ready videos in Video Studio; dashboard "Published posts" tile becomes live; navigation set to available.

## 8. Security

- Publishing permission is checked in the database: who can schedule, approve or publish follows the workspace roles and setting.
- Tokens are decrypted only in the worker. Meta responses are stored sanitised, without tokens or full URLs with signatures.
- Signed media URLs are short-lived and scoped to the exact render object.
- Captions are user content sent to Meta as-is. AI suggestions follow the Phase 3 injection defences and forbidden-claim checks.
- Rate limits: Meta's quota is checked before every publish, plus our own limit on queued posts per workspace.

## 9. Tests (planned)

- **DB:** RLS isolation, role and approval rules, render locking (only the ready render of the project), idempotent enqueue, state transitions, cancel and reschedule windows, append-only attempts.
- **Unit:** caption limits; publisher client against a mocked Graph API (container, status polling, publish, permalink, quota, error mapping); token refresh scheduling.
- **Worker integration (mock Meta server):**
  - happy path
  - container `ERROR` / `EXPIRED`
  - transient retry
  - **timeout after publish → reconcile without duplicating**
  - quota exhausted
  - token expired
  - missed schedule
  - cancel before start
- **Not possible here:** a live publish to Instagram. That needs a Meta app with approved `instagram_business_content_publish` and a professional account.

## 10. Open decisions for the product owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Who can publish? | Workspace setting "Require approval", **on by default**: members submit; owners and admins approve or publish directly. |
| D2 | Credits for publishing | **Free.** The cost is already in the final render. |
| D3 | AI caption suggestions | **Include**, 1 credit per batch of 3, charged only on validated output. The user always picks and edits. |
| D4 | Scheduling window | From **10 minutes** to **60 days** ahead. |
| D5 | Content types | **Reels only** in Phase 5. |
| D6 | Missed or failed slots | Retry transient errors up to 3 times within 30 minutes. If the scheduled time passed by more than **2 hours** without publishing (for example, the worker was down), mark it **Missed** and do not auto-post late. |
| D7 | Deleting a published video | **Block** deleting a Video Studio project that has published posts (keeps the audit trail); archiving is allowed. |

## 11. Dependencies and risks

- **Meta app review:** publishing needs `instagram_business_content_publish` with advanced access, granted through Meta App Review, and a professional (Business or Creator) Instagram account **[verify]**. Until then publishing works only for app testers.
- **Live verification is impossible in this build environment.** The publisher will be built against the documented API with a mock server, as with the Phase 1 OAuth flow.
- **Documentation access:** allowing `developers.facebook.com` in the session's network (or providing the current specs) would let the [verify] items be confirmed before coding.
- **Worker availability** directly affects scheduled posts. D6 prevents silently late posts.

## 12. Verification results and implementation notes (added after approval)

These were verified on 2026-11-28 against the Content Publishing guide, the IG User Media reference, Refresh Access Token and Content Publishing Limit. They live in `src/server/publish/config.ts`.

| Item | Verified value | Effect |
|---|---|---|
| Host / version | `graph.instagram.com`; current examples use `v27.0` | Graph version bumped from v21.0 everywhere |
| Permissions | `instagram_business_basic` + `instagram_business_content_publish` | OAuth requests both; reconnecting the same account upgrades scopes |
| Flow | `POST /{id}/media` (`media_type=REELS`, `video_url`, `caption`, `share_to_feed`, `cover_url` or `thumb_offset`, optional `is_ai_generated`) → `GET /{container}?fields=status_code` → `POST /{id}/media_publish` (`creation_id`) | Implemented as specified |
| Container status | `IN_PROGRESS`, `FINISHED`, `ERROR`, `EXPIRED`, **`PUBLISHED`**; poll once per minute for at most 5 minutes; containers expire after 24 h | `PUBLISHED` drives no-duplicate reconciliation; 5 polls per attempt |
| Media URL | Meta cURLs the media from a public server | Short-lived signed Storage URLs (2 h) |
| Resumable upload | Only for Facebook Login apps | Not used |
| Rate limit | 100 posts per 24 h (guide) vs `quota_total` 50 (reference) | Read `config.quota_total` from the API; fall back to 50 |
| Caption | 2,200 characters, 30 hashtags, 20 @ tags | Enforced in the database, server and UI |
| Reels specs | MP4/MOV with moov first; H.264/HEVC; AAC ≤ 48 kHz, 128 kbps; 23–60 fps; width ≤ 1920; ≤ 25 Mbps; 3 s – 15 min; ≤ 300 MB | Preflight check; Video Studio finals now use 128 kbps AAC and checks flag < 3 s and > 300 MB |
| Cover photo | JPEG, ≤ 8 MB, 9:16 recommended; `cover_url` overrides `thumb_offset` | Uploaded image covers use the asset's JPEG proxy |
| Token refresh | `GET /refresh_access_token?grant_type=ig_refresh_token`; token ≥ 24 h old and unexpired; valid 60 days | Worker refreshes about 7 days before expiry |
| Native scheduling | Not offered for this flow | Content OS schedules on the worker |

**Implementation notes**
- **Separate `publish_jobs` queue** (`publish`, `token_refresh`) instead of reusing `video_jobs`.
- **Status model:** draft → pending_approval → scheduled → publishing → published, or failed / canceled / missed. A rejection returns the post to draft with a reason.
- **Editing a scheduled or submitted post returns it to draft** and cancels the job, so approved content never changes silently.
- **Policy fix:** migration 1500 also replaces three Phase 4 delete policies. Their subqueries compared against an unqualified `id`, which resolved to the subquery's own table.
