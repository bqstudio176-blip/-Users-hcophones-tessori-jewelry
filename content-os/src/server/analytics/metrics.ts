import { ANALYTICS_LIMITS } from "./config";

/**
 * Pure analytics math. Derived values are computed here (never by AI) and
 * every function treats missing data as missing (null), not as 0.
 */
export interface MetricValues {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  saved: number | null;
  shares: number | null;
  total_interactions: number | null;
  avg_watch_time_ms: number | null;
  skip_rate: number | null;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function toMetrics(row: Record<string, unknown>): MetricValues {
  return {
    views: num(row.views), reach: num(row.reach), likes: num(row.likes), comments: num(row.comments), saved: num(row.saved), shares: num(row.shares),
    total_interactions: num(row.total_interactions), avg_watch_time_ms: num(row.avg_watch_time_ms), skip_rate: num(row.skip_rate),
  };
}

const ratio = (a: number | null, b: number | null) => (a === null || b === null || b <= 0 ? null : a / b);

/** Derived rates. Formulas are shown in the UI next to each value. */
export const DERIVED = {
  engagement_rate: { label: "Engagement rate", formula: "interactions ÷ reach", fn: (m: MetricValues) => ratio(m.total_interactions, m.reach) },
  save_rate: { label: "Save rate", formula: "saves ÷ reach", fn: (m: MetricValues) => ratio(m.saved, m.reach) },
  share_rate: { label: "Share rate", formula: "shares ÷ reach", fn: (m: MetricValues) => ratio(m.shares, m.reach) },
  views_per_reach: { label: "Views per account reached", formula: "views ÷ reach", fn: (m: MetricValues) => ratio(m.views, m.reach) },
} as const;
export type DerivedKey = keyof typeof DERIVED;

export function median(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
}

export function sum(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === "number");
  return v.length ? v.reduce((a, b) => a + b, 0) : null;
}

// ---------------------------------------------------------------------------
// Buckets for grouping
// ---------------------------------------------------------------------------
export function durationBucket(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds < 15) return "under 15 s";
  if (seconds < 30) return "15–30 s";
  if (seconds <= 60) return "30–60 s";
  return "over 60 s";
}

export function captionBucket(length: number | null): string | null {
  if (length === null) return null;
  if (length < 100) return "short (< 100 chars)";
  if (length < 500) return "medium (100–500 chars)";
  return "long (500+ chars)";
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function localParts(iso: string, timeZone: string): { weekday: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  const idx = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd);
  return { weekday: WEEKDAYS[Math.max(0, idx)]!, hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0) };
}

export function hourBlock(hour: number): string {
  const start = Math.floor(hour / 4) * 4;
  return `${String(start).padStart(2, "0")}:00–${String(start + 4).padStart(2, "0")}:00`;
}

// ---------------------------------------------------------------------------
// Group insights (D3): observational, medians, sample sizes, minimum n
// ---------------------------------------------------------------------------
export interface PostFact {
  id: string;
  publishedAt: string;
  hookCategory: string | null;
  scriptFormat: string | null;
  objective: string | null;
  durationSeconds: number | null;
  captionLength: number | null;
  ruleIds: string[];
  metrics: MetricValues;
}

export interface GroupInsight {
  dimension: string;
  dimensionLabel: string;
  group: string;
  metric: DerivedKey | "views";
  metricLabel: string;
  n: number;
  groupMedian: number;
  overallMedian: number;
  ratio: number;
  statement: string;
}

export const DIMENSIONS: { id: string; label: string; values: (p: PostFact, tz: string) => string[] }[] = [
  { id: "hook_category", label: "hook approach", values: (p) => (p.hookCategory ? [p.hookCategory.replace(/_/g, " ")] : []) },
  { id: "script_format", label: "script format", values: (p) => (p.scriptFormat ? [p.scriptFormat.replace(/_/g, " ")] : []) },
  { id: "objective", label: "objective", values: (p) => (p.objective ? [p.objective] : []) },
  { id: "duration", label: "duration", values: (p) => [durationBucket(p.durationSeconds)].filter((x): x is string => Boolean(x)) },
  { id: "weekday", label: "posting day", values: (p, tz) => [localParts(p.publishedAt, tz).weekday] },
  { id: "hour", label: "posting time", values: (p, tz) => [hourBlock(localParts(p.publishedAt, tz).hour)] },
  { id: "caption", label: "caption length", values: (p) => [captionBucket(p.captionLength)].filter((x): x is string => Boolean(x)) },
];

const fmtRatio = (r: number) => `${r >= 10 ? r.toFixed(0) : r.toFixed(1)}×`;

/**
 * Compares groups of posts on a metric. Only groups with at least `minN`
 * posts qualify; ratios are group median ÷ overall median. Wording is
 * strictly observational.
 */
export function groupInsights(facts: PostFact[], timeZone: string, opts: { minN?: number; metric?: DerivedKey | "views"; ruleNames?: Map<string, string> } = {}): GroupInsight[] {
  const minN = opts.minN ?? ANALYTICS_LIMITS.minGroupSize;
  const metric = opts.metric ?? "engagement_rate";
  const value = (p: PostFact) => (metric === "views" ? p.metrics.views : DERIVED[metric].fn(p.metrics));
  const metricLabel = metric === "views" ? "views" : DERIVED[metric].label.toLowerCase();
  const usable = facts.filter((p) => value(p) !== null);
  const overall = median(usable.map(value));
  if (overall === null || overall <= 0 || usable.length < minN) return [];
  const dims = [
    ...DIMENSIONS,
    { id: "rule", label: "creative rule", values: (p: PostFact) => p.ruleIds.map((r) => opts.ruleNames?.get(r) ?? r) },
  ];
  const out: GroupInsight[] = [];
  for (const d of dims) {
    const groups = new Map<string, number[]>();
    for (const p of usable) for (const g of d.values(p, timeZone)) groups.set(g, [...(groups.get(g) ?? []), value(p)!]);
    if (groups.size < 2 && d.id !== "rule") continue; // nothing to compare
    for (const [g, vals] of groups) {
      if (vals.length < minN || vals.length === usable.length) continue;
      const gm = median(vals)!;
      const r = gm / overall;
      out.push({
        dimension: d.id, dimensionLabel: d.label, group: g, metric, metricLabel, n: vals.length, groupMedian: gm, overallMedian: overall, ratio: r,
        statement: `Reels with ${d.label} “${g}” had a median ${metricLabel} ${fmtRatio(r)} your workspace median (n = ${vals.length} of ${usable.length}).`,
      });
    }
  }
  return out.sort((a, b) => Math.abs(Math.log(b.ratio)) - Math.abs(Math.log(a.ratio)) || b.n - a.n);
}

/** Workspace median of a metric at each snapshot age (for "this post vs. typical" curves). */
export function medianByAge(snapshots: { trackedMediaId: string; ageHours: number; value: number | null }[], ages: number[]): { age: number; median: number | null; n: number }[] {
  const nearest = (h: number) => ages.reduce((best, a) => (Math.abs(a - h) < Math.abs(best - h) ? a : best), ages[0]!);
  const byAge = new Map<number, Map<string, number>>();
  for (const s of snapshots) {
    if (s.value === null) continue;
    const a = nearest(s.ageHours);
    if (Math.abs(a - s.ageHours) > Math.max(2, a * 0.25)) continue; // too far from any scheduled age
    const m = byAge.get(a) ?? new Map<string, number>();
    m.set(s.trackedMediaId, s.value); // latest snapshot per media at this age wins
    byAge.set(a, m);
  }
  return ages.map((a) => {
    const vals = [...(byAge.get(a)?.values() ?? [])];
    return { age: a, median: median(vals), n: vals.length };
  });
}

/** First snapshot at or after the settled age (7 days) per media — like-for-like comparisons. */
export function settledSnapshots<T extends { tracked_media_id: string; age_hours: number | string }>(rows: T[], settledAge = ANALYTICS_LIMITS.settledAgeHours): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of [...rows].sort((a, b) => Number(a.age_hours) - Number(b.age_hours))) {
    if (Number(r.age_hours) >= settledAge && !out.has(r.tracked_media_id)) out.set(r.tracked_media_id, r);
  }
  return out;
}
