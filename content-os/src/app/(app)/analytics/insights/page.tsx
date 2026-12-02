import type { Metadata } from "next";
import Link from "next/link";
import { AnalyticsStatus } from "@/components/analytics/status-banner";
import { Alert } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/states";
import { getWorkspaceContext } from "@/lib/auth/session";
import { ANALYTICS_LIMITS } from "@/server/analytics/config";
import { groupInsights, settledSnapshots, toMetrics, type DerivedKey, type PostFact } from "@/server/analytics/metrics";
import { analyticsContext } from "@/server/analytics/queries";

export const metadata: Metadata = { title: "Content insights" };

const METRICS: [DerivedKey | "views", string][] = [["engagement_rate", "Engagement rate"], ["views", "Views"], ["save_rate", "Save rate"], ["share_rate", "Share rate"]];

export default async function InsightsPage({ searchParams }: { searchParams: Promise<{ metric?: string }> }) {
  const ctx = await getWorkspaceContext();
  const sp = await searchParams;
  const metric = METRICS.find(([k]) => k === sp.metric)?.[0] ?? "engagement_rate";
  const { supabase, account, tz, usePerformance } = await analyticsContext(ctx.workspace.id);
  const [{ data: facts }, { data: snaps }] = await Promise.all([
    supabase.from("analytics_post_facts").select("tracked_media_id, published_at, hook_category, script_format, objective, duration_seconds, caption_length, rule_ids").eq("workspace_id", ctx.workspace.id).eq("source", "content_os").limit(1000),
    supabase.from("media_metric_snapshots").select("tracked_media_id, age_hours, views, reach, likes, comments, saved, shares, total_interactions, avg_watch_time_ms, skip_rate").eq("workspace_id", ctx.workspace.id).gte("age_hours", ANALYTICS_LIMITS.settledAgeHours).order("age_hours").limit(10000),
  ]);
  const settled = settledSnapshots(snaps ?? []);
  const ruleIds = [...new Set((facts ?? []).flatMap((f) => f.rule_ids ?? []))];
  const { data: rules } = ruleIds.length ? await supabase.from("creative_rules").select("id, name").in("id", ruleIds) : { data: [] as { id: string; name: string }[] };
  const postFacts: PostFact[] = (facts ?? []).filter((f) => settled.has(f.tracked_media_id)).map((f) => ({
    id: f.tracked_media_id, publishedAt: f.published_at, hookCategory: f.hook_category, scriptFormat: f.script_format, objective: f.objective,
    durationSeconds: f.duration_seconds === null ? null : Number(f.duration_seconds), captionLength: f.caption_length, ruleIds: f.rule_ids ?? [],
    metrics: toMetrics(settled.get(f.tracked_media_id)! as unknown as Record<string, unknown>),
  }));
  const insights = groupInsights(postFacts, tz, { metric, ruleNames: new Map((rules ?? []).map((r) => [r.id, r.name])) });
  const above = insights.filter((i) => i.ratio >= 1);
  const below = insights.filter((i) => i.ratio < 1);

  return (
    <>
      <PageHeader title="Content insights" description="Which creative choices line up with stronger results on your own Reels — comparisons, not causes." actions={
        <div className="flex flex-wrap gap-1" role="group" aria-label="Metric">
          {METRICS.map(([k, l]) => <Link key={k} href={`?metric=${k}`} aria-current={k === metric ? "true" : undefined} className={`rounded-md px-2.5 py-1 text-sm ${k === metric ? "bg-surface-3 text-fg" : "text-fg-muted hover:bg-surface-2"}`}>{l}</Link>)}
        </div>
      } />
      <AnalyticsStatus account={account} tz={tz} />
      <Alert tone="info" className="mb-4">
        Based on {postFacts.length} Reel{postFacts.length === 1 ? "" : "s"} published from Content OS that have a 7-day snapshot (all compared at the same age). Groups need at least {ANALYTICS_LIMITS.minGroupSize} Reels; medians are used so one outlier can't dominate. These are observations from your data, not predictions. {usePerformance ? "The strongest ones are shared with Script Lab." : "Sharing with Script Lab is off."}
      </Alert>
      {insights.length === 0 ? (
        <EmptyState title="Not enough data yet" description={`Insights appear once at least ${ANALYTICS_LIMITS.minGroupSize} Reels share an attribute (for example the same hook approach) and are at least 7 days old. ${postFacts.length} qualifying Reel${postFacts.length === 1 ? "" : "s"} so far.`} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          {[["Above your median", above], ["Below your median", below]].map(([title, list]) => (
            <Card key={title as string}>
              <CardHeader><CardTitle>{title as string}</CardTitle><CardDescription>Group median ÷ workspace median.</CardDescription></CardHeader>
              <CardContent>
                {(list as typeof insights).length === 0 ? <p className="text-sm text-fg-muted">None.</p> : (
                  <ul className="space-y-3">
                    {(list as typeof insights).map((i) => (
                      <li key={`${i.dimension}:${i.group}`} className="text-sm">
                        <div className="flex items-baseline justify-between gap-2"><span className="text-fg">{i.dimensionLabel}: <span className="font-medium">{i.group}</span></span><span className="tabular-nums text-fg">{i.ratio.toFixed(2)}×</span></div>
                        <p className="text-xs text-fg-muted">{i.statement}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
