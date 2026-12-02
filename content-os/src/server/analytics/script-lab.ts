import type { CreativeDb } from "@/server/creative/db";
import { isValidTimeZone } from "@/lib/time";
import { ANALYTICS_LIMITS } from "./config";
import { groupInsights, settledSnapshots, toMetrics, type PostFact } from "./metrics";

/**
 * Performance insights for Script Lab (decision D4). Computed from Meta's
 * measured numbers at each Reel's 7-day snapshot, grouped by creative
 * attributes, minimum group size enforced. Observational only.
 */
export interface PerformanceInsight {
  sourceId: string; // P1, P2…
  statement: string;
  n: number;
  metric: string;
  ratio: number;
}

export async function loadPerformanceInsights(db: CreativeDb, workspaceId: string, limit = 5): Promise<PerformanceInsight[]> {
  const [settings] = await db.select<{ use_performance_in_script_lab: boolean; timezone: string }>("workspace_settings", {
    columns: "use_performance_in_script_lab, timezone",
    eq: { workspace_id: workspaceId },
  });
  if (settings && settings.use_performance_in_script_lab === false) return [];
  const tz = settings?.timezone && isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
  const facts = await db.select<{ tracked_media_id: string; published_at: string; hook_category: string | null; script_format: string | null; objective: string | null; duration_seconds: string | number | null; caption_length: number | null; rule_ids: string[] | null }>(
    "analytics_post_facts",
    { columns: "tracked_media_id, published_at, hook_category, script_format, objective, duration_seconds, caption_length, rule_ids", eq: { workspace_id: workspaceId, source: "content_os" }, limit: 1000 },
  );
  if (facts.length < ANALYTICS_LIMITS.minGroupSize) return [];
  const snaps = await db.select<{ tracked_media_id: string; age_hours: string | number; views: unknown; reach: unknown; likes: unknown; comments: unknown; saved: unknown; shares: unknown; total_interactions: unknown; avg_watch_time_ms: unknown; skip_rate: unknown }>(
    "media_metric_snapshots",
    { columns: "tracked_media_id, age_hours, views, reach, likes, comments, saved, shares, total_interactions, avg_watch_time_ms, skip_rate", eq: { workspace_id: workspaceId }, order: { column: "age_hours", ascending: true }, limit: 10000 },
  );
  const settled = settledSnapshots(snaps);
  const ruleIds = [...new Set(facts.flatMap((f) => f.rule_ids ?? []))];
  const rules = ruleIds.length ? await db.select<{ id: string; name: string }>("creative_rules", { columns: "id, name", in: { id: ruleIds } }) : [];
  const postFacts: PostFact[] = facts
    .filter((f) => settled.has(f.tracked_media_id))
    .map((f) => ({
      id: f.tracked_media_id, publishedAt: f.published_at, hookCategory: f.hook_category, scriptFormat: f.script_format, objective: f.objective,
      durationSeconds: f.duration_seconds === null ? null : Number(f.duration_seconds), captionLength: f.caption_length, ruleIds: f.rule_ids ?? [],
      metrics: toMetrics(settled.get(f.tracked_media_id)! as unknown as Record<string, unknown>),
    }));
  const insights = groupInsights(postFacts, tz, { ruleNames: new Map(rules.map((r) => [r.id, r.name])) }).slice(0, limit);
  return insights.map((g, i) => ({ sourceId: `P${i + 1}`, statement: `${g.statement} Metric: ${g.metricLabel} at each Reel's 7-day snapshot, as reported by Instagram.`, n: g.n, metric: g.metric, ratio: g.ratio }));
}
