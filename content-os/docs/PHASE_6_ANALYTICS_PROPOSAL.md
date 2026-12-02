# Phase 6 Proposal — Analytics

> **Status: APPROVED on 2026-12-02 with the recommended decisions D1–D7, and IMPLEMENTED.** See §12 for implementation notes.
> No Phase 6 brief exists. This scope follows the product sequence (… → Publish → **Analytics**). It closes the loop opened in Phase 3, where Script Lab's `performanceInsights` was deliberately left empty because no real performance data existed. Open decisions are in §10.
>
> **Instagram facts below were verified on 2026-12-02** against Meta's Insights guide, the IG Media Insights reference and the IG User Insights reference. Anything not stated there is marked **[assumption]**.

## 1. Goal

Measure how content published from Content OS actually performs on Instagram. Show it honestly, with Meta's own numbers, delays and estimate labels. Turn it into **observational, sample-size-aware** insights that Script Lab can use when recommending what to make next.

## 2. Principles

- **Only provider-reported numbers.** Metrics are stored exactly as Meta returns them. A metric Meta does not return is shown as "not available", never as 0. Meta returns an empty set rather than 0 when data is unavailable.
- **Label what Meta labels.** Meta marks `reach` as *estimated*, and `views`, `total_interactions`, `ig_reels_video_view_total_time` and `reels_skip_rate` as *in development* (skip rate is both). The UI shows these labels, plus "data can be delayed up to 48 hours".
- **Derived values are computed in code and say how.** For example, engagement rate = total_interactions ÷ reach, with the formula shown.
- **Correlation, not causation.** Insights compare groups (for example hook type or duration) and show sample sizes. Groups below a minimum size say "not enough data". No predictions, no "this will go viral".
- **Tokens stay server-side.** Syncing runs on the worker, with the same vault, redaction and retry rules as Publish.

## 3. Scope

### 3.1 Connection
- Add the scope `instagram_business_manage_insights` (verified). Existing connections see "Reconnect to enable analytics", using the same-account reconnect flow from Phase 5.
- Access level: **Standard Access** works for accounts you own or manage and have added to the app. **Advanced Access** (App Review) is needed for other accounts (verified).

### 3.2 Post metrics (Reels)
- **Metrics** for each published post, from `GET /{media-id}/insights` (period `lifetime`):
  - `views`, `reach`, `likes`, `comments`, `saved`, `shares`, `reposts`, `total_interactions`
  - `ig_reels_avg_watch_time`, `ig_reels_video_view_total_time`, `reels_skip_rate`

  All verified as available for `REELS`. `impressions` is deprecated for media created after 2024-07-02 and is not used.
- **Snapshots over time**, so growth curves are real. The schedule is decision D2: +1 h, +24 h, +48 h, +7 d, +28 d, then weekly until 90 days. Each snapshot stores the raw values plus fetch time.
- Meta keeps media metrics for up to **2 years**, and data can be delayed up to **48 hours** (verified).

### 3.3 Account metrics
- **Daily** account insights from `GET /{ig-user-id}/insights` with `period=day`:
  - `reach`, `views`, `accounts_engaged`, `total_interactions`, `likes`, `comments`, `shares`, `saves`
  - `follows_and_unfollows`, which Meta does not return under 100 followers (verified)
- **Followers:** the profile's follower count, stored daily so a follower curve exists **[assumption: `followers_count` field on the user node]**.
- **Demographics** (weekly): `follower_demographics` and `engaged_audience_demographics` with timeframe `last_30_days`, broken down by age, gender, country and city. Meta returns only the top 45 buckets, so totals can be below the follower count; the UI says so (verified).
- Meta keeps account metrics for up to **90 days** (verified). Content OS keeps its own daily snapshots, so history beyond 90 days exists only from the day syncing starts.

### 3.4 Baseline: other Reels on the account (decision D1)
- Import read-only metrics for the account's recent Reels **not** published through Content OS (up to 50, from the last 90 days), so comparisons have a baseline. These are clearly labelled "Published outside Content OS". No captions are rewritten and nothing is posted.

### 3.5 Analytics screens
1. **Overview:**
   - Period picker: 7, 28 or 90 days.
   - KPI tiles: views, reach, interactions, net follows, posts published.
   - Daily account chart: reach and views.
   - A top-posts table.
   - Freshness note: "last synced …, Meta data can lag up to 48 h".
2. **Posts table:**
   - Every tracked Reel with its raw metrics and derived rates (engagement, save, share, average watch time).
   - Source (Content OS or outside), sorting and filters.
   - CSV export.
3. **Post detail:**
   - Growth curve from snapshots, compared with the account median at the same age.
   - Links back to the script, hook, rules applied, format, duration and render that produced it.
4. **Audience:** demographics with Meta's top-45 caveat.
5. **Insights** (§3.6).

### 3.6 Content insights (deterministic, decision D3)
- Group published Content OS posts by attributes known at creation time:
  - hook category, script format, objective
  - duration bucket (< 15 s, 15–30 s, 30–60 s, > 60 s)
  - posting weekday and hour (workspace timezone)
  - caption length bucket
  - creative rules applied
- For each group: the number of posts, the **median** of each metric (robust to outliers), and the ratio to the workspace median.
- Groups with fewer than **5 posts** show "not enough data".
- Language is strictly observational: "Reels with a *curiosity* hook had a median engagement rate 1.4× your workspace median (n = 7)".
- **Feeding Script Lab (decision D4):** the strongest qualifying insights (n ≥ 5) go into `performanceInsights` as provider-measured observations with sample sizes. The Strategy and Hook agents may cite them as `observed` with a `P1…` id, and must not turn them into promises. A workspace setting turns this off.

### 3.7 Sync engine (worker)
- **Queue:** a new `analytics_jobs` queue with kinds `post_metrics`, `account_daily`, `demographics` and `baseline_import`, on the same claim, heartbeat and retry machinery as Publish.
- **Scheduling:** a planner (every 10 minutes) enqueues due post snapshots from publish times and D2, plus a daily account sync at 06:00 in the workspace timezone.
- **Rate limits:** one request per post per snapshot (all metrics in one call). Meta rate-limit errors (codes 4, 17, 32, 613) back off. A metric that errors as "not supported for this media" is retried individually, and a metric still unavailable is stored as null **[assumption: per-metric fallback needed when one metric is unsupported]**.
- **Token handling:** expired or revoked tokens (code 190) pause syncing and show "Reconnect".

## 4. Out of scope (Phase 6)

- Experiments / A-B testing: the next module; the data model is ready for it.
- AI-written performance narratives (decision D5 recommends not in this phase).
- Predictions or forecasts of any kind.
- Ads and boosted metrics: the `total_*` metrics are Facebook Login only (verified).
- Story and feed-image analytics (Content OS publishes Reels only), competitor analytics, webhooks.

## 5. Data model (new migrations)

| Table | Purpose |
|---|---|
| `social_accounts` (+columns) | `can_read_insights` (generated from scopes), `followers_count`, `analytics_synced_at`, `analytics_paused_reason` |
| `workspace_settings` (+column) | `use_performance_in_script_lab boolean default true` (D4) |
| `tracked_media` | One row per Instagram Reel tracked: `media_id`, `publish_post_id` (null = baseline), permalink, caption hash, published_at, `media_product_type`, `source` (`content_os` / `outside`) |
| `media_metric_snapshots` | Append-only: tracked media, `captured_at`, `age_hours`, raw metrics jsonb (exact keys and values; missing = absent), plus a typed copy of the core metrics for querying |
| `account_metric_days` | One row per account per day: raw values, `followers_count` |
| `audience_snapshots` | Weekly demographics (raw breakdown jsonb, timeframe) |
| `analytics_jobs` | Queue (kind, target, `run_after`, attempts, heartbeat, idempotency key) |

RPCs: user-side `delete_analytics_data` (owner only), `set_performance_in_script_lab`. Worker-only: claim, heartbeat, finish, fail, plan, and snapshot inserts. All workspace-scoped with RLS; snapshots append-only.

## 6. Architecture

- `src/server/analytics/config.ts`: verified metric names, periods, labels (estimated, in development), D2 schedule, minimum group size.
- `src/server/analytics/insights-api.ts`: client for media insights, user insights (`total_value` / `time_series`), the profile, and recent media. Injectable `fetch`, shared error classification with Publish.
- `src/server/analytics/worker.ts`: the planner and job processors.
- `src/server/analytics/metrics.ts`: pure functions for derived rates, medians, age-matched comparison, grouping and insight generation. Unit-tested with fixtures.
- **Script Lab integration:** `retrieveContext()` fills `performanceInsights` from qualifying insights, rendered as untrusted data blocks with `n` and the metric definition. The Strategy prompt is bumped to `strategy@2` to describe how to use them without causal claims.
- **Charts:** server-rendered SVG, no new dependencies. Accessible tables accompany every chart.

## 7. UI screens

Analytics overview, posts table, post analytics detail, audience, insights. Plus a "Reconnect to enable analytics" prompt, an analytics panel on each published post in Publish, and the dashboard KPI tile (views over 28 days). Navigation: Analytics set to available.

## 8. Security and privacy

- Same token rules as Publish: decrypted only in the worker, Authorization header only, redacted errors.
- **Audience data is aggregate only:** Meta's demographics are bucketed with no individual users.
- **Deletion:** the owner can delete all analytics data for the workspace (D6). Disconnecting stops syncing.
- RLS on every table; snapshots append-only; jobs and RPCs scoped to the workspace.

## 9. Tests (planned)

- **DB:** RLS isolation, append-only snapshots, planner idempotency (no duplicate snapshot jobs), deletion RPC (owner only), D4 setting.
- **Unit:** metric parsing (`values` vs `total_value`, empty sets → null), derived rates, medians, age-matched comparison, grouping thresholds, insight wording (no causal verbs), timezone bucketing.
- **Worker integration (fake Meta Insights API):**
  - snapshot schedule
  - partial metric support
  - rate-limit backoff
  - token revoked → paused
  - baseline import that skips Content OS posts
  - account daily and demographics
- **Script Lab:** `performanceInsights` populated only from qualifying groups; the agent sees `n` and definitions.
- **Not possible here:** live Instagram insights. That needs a connected professional account with the insights permission.

## 10. Open decisions for the product owner

| # | Decision | Recommendation |
|---|---|---|
| D1 | Track Reels published outside Content OS as a baseline? | **Yes**, read-only: up to 50 Reels from the last 90 days, clearly labelled. |
| D2 | Snapshot schedule for each post | +1 h, +24 h, +48 h, +7 d, +28 d, then weekly to 90 d; account metrics daily at 06:00 (workspace timezone); demographics weekly. |
| D3 | Minimum group size for insights | **5 posts**, using medians and always showing `n`. |
| D4 | Feed insights into Script Lab | **Yes**, on by default, with a workspace toggle; observational, with sample sizes. |
| D5 | AI-written performance summaries | **Not in Phase 6**; deterministic insights only. |
| D6 | Analytics data when disconnecting | Keep stored snapshots (workspace data) but stop syncing; the owner can **delete all analytics data** at any time. |
| D7 | Cost | **Free** (no credits); syncing is worker time only. |

## 11. Dependencies and risks

- **Permission:** `instagram_business_manage_insights`. Advanced Access via App Review is needed for accounts you don't own or manage. Existing connections must reconnect.
- **Meta data quality:** delays of up to 48 h; several Reels metrics are labelled in development or estimated; account metrics have a 90-day window at Meta; some metrics are missing under 100 followers. The UI surfaces all of these.
- **Small samples:** a new workspace will have few posts; insights stay "not enough data" until groups reach 5.
- **Live verification is impossible in this build environment.** The sync engine will be built against the verified documentation with a fake API, as with Publish.

## 12. Implementation notes (added after approval)

- **Values as returned:** every snapshot stores Meta's raw values (`metrics` jsonb) plus typed columns, and lists the metrics Meta did not return (`unavailable`). Missing values show as "not reported", never 0.
- **Per-metric fallback:** if Meta rejects the combined metric list (code 100), each metric is requested on its own. If no metric is available at all, the Reel stops being tracked (for example because it was deleted).
- **Account days:** only complete local days are stored. The first sync backfills 28 days; later syncs re-fetch the last 3 days because of Meta's 48-hour delay. Daily reach is shown as a daily average, because daily reach values cannot be added up into unique reach.
- **Insights compare Reels at their 7-day snapshot** (like for like). Groups need n ≥ 5; ratios are group median ÷ workspace median; wording is checked to be observational.
- **Script Lab:** up to 5 qualifying insights become `P1…` sources. `strategy@2` and `hook@2` explain how to use them without causal claims; strategy provenance may cite them, and the validator accepts only provided ids.
- **[assumption] items, handled defensively:** watch times are in milliseconds; `followers_count` on the user node; the `follow_type` breakdown of `follows_and_unfollows` (FOLLOWER = follows, NON_FOLLOWER = unfollows).
- **Charts:** single-axis SVG with a hover tooltip and a data table, built in-house (no new dependency). Reach and views are separate charts, never dual-axis.
