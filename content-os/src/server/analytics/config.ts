/**
 * Instagram insights facts, verified against Meta's Insights guide, IG Media
 * Insights and IG User Insights references on 2026-12-02. Items marked
 * [assumption] are not stated in those pages and are handled defensively.
 */
export const INSIGHTS_DOCS_VERIFIED_AT = "2026-12-02";

export type MetricNote = "estimated" | "in development" | "estimated, in development";

/** Reels metrics from GET /{media-id}/insights (period lifetime). */
export const MEDIA_METRICS = [
  "views", "reach", "likes", "comments", "saved", "shares", "reposts", "total_interactions",
  "ig_reels_avg_watch_time", "ig_reels_video_view_total_time", "reels_skip_rate",
] as const;
export type MediaMetric = (typeof MEDIA_METRICS)[number];

export const METRIC_INFO: Record<string, { label: string; note?: MetricNote; column: string }> = {
  views: { label: "Views", note: "in development", column: "views" },
  reach: { label: "Reach", note: "estimated", column: "reach" },
  likes: { label: "Likes", column: "likes" },
  comments: { label: "Comments", column: "comments" },
  saved: { label: "Saves", column: "saved" },
  shares: { label: "Shares", column: "shares" },
  reposts: { label: "Reposts", column: "reposts" },
  total_interactions: { label: "Interactions", note: "in development", column: "total_interactions" },
  // [assumption] Meta reports watch times in milliseconds.
  ig_reels_avg_watch_time: { label: "Avg. watch time", column: "avg_watch_time_ms" },
  ig_reels_video_view_total_time: { label: "Total watch time", note: "in development", column: "total_watch_time_ms" },
  reels_skip_rate: { label: "Skip rate (first 3 s)", note: "estimated, in development", column: "skip_rate" },
};

/** Account metrics from GET /{ig-user-id}/insights (period day, metric_type total_value). */
export const ACCOUNT_DAY_METRICS = ["reach", "views", "accounts_engaged", "total_interactions", "likes", "comments", "shares", "saves"] as const;
/** Requested separately with breakdown=follow_type; not returned under 100 followers. */
export const FOLLOWS_METRIC = "follows_and_unfollows";

export const DEMOGRAPHIC_METRICS = { followers: "follower_demographics", engaged: "engaged_audience_demographics" } as const;
export const DEMOGRAPHIC_BREAKDOWNS = ["age", "gender", "country", "city"] as const;

export const ANALYTICS_LIMITS = {
  dataDelayHours: 48, // Meta: data can be delayed up to 48 hours
  accountRetentionDays: 90, // Meta stores user metrics for up to 90 days
  mediaRetentionYears: 2, // Meta stores media metrics for up to 2 years
  demographicsTopN: 45, // Meta returns only the top 45 buckets
  minFollowersForSomeMetrics: 100,
  minGroupSize: 5, // D3
  settledAgeHours: 168, // insights compare Reels at their 7-day snapshot
  baselineLimit: 50, // D1
  baselineDays: 90, // D1
  backfillDays: 28, // first account sync
  refreshRecentDays: 3, // re-fetch recent days because of the 48 h delay
  demographicsTimeframe: "last_30_days",
} as const;
