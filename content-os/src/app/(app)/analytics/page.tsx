import type { Metadata } from "next";
import Link from "next/link";
import { LineChart } from "@/components/analytics/line-chart";
import { AnalyticsStatus, NoteTag } from "@/components/analytics/status-banner";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/states";
import { getWorkspaceContext } from "@/lib/auth/session";
import { formatInZone } from "@/lib/time";
import { deleteAnalyticsData, setPerformanceInScriptLab } from "@/server/actions/analytics";
import { DERIVED, sum, toMetrics } from "@/server/analytics/metrics";
import { analyticsContext, fmtInt, fmtPct } from "@/server/analytics/queries";

export const metadata: Metadata = { title: "Analytics" };

const PERIODS = [7, 28, 90] as const;

export default async function AnalyticsOverview({ searchParams }: { searchParams: Promise<{ days?: string; error?: string; deleted?: string }> }) {
  const ctx = await getWorkspaceContext();
  const sp = await searchParams;
  const days = PERIODS.find((p) => String(p) === sp.days) ?? 28;
  const { supabase, account, tz, usePerformance } = await analyticsContext(ctx.workspace.id);
  const localToday = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const dayList = Array.from({ length: days }, (_, i) => new Date(Date.parse(`${localToday}T00:00:00Z`) - (days - i) * 86400_000).toISOString().slice(0, 10));
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const [{ data: dayRows }, { data: facts }] = await Promise.all([
    supabase.from("account_metric_days").select("day, reach, views, total_interactions, follows, unfollows, followers_count").eq("workspace_id", ctx.workspace.id).gte("day", dayList[0]!).order("day"),
    supabase.from("analytics_post_facts").select("tracked_media_id, source, video_title, caption, permalink, published_at, views, reach, total_interactions, saved, shares, captured_at").eq("workspace_id", ctx.workspace.id).gte("published_at", since).order("published_at", { ascending: false }).limit(500),
  ]);
  const byDay = new Map((dayRows ?? []).map((d) => [d.day as string, d]));
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const series = (key: "reach" | "views") => dayList.map((d) => ({ label: formatInZone(`${d}T12:00:00Z`, "UTC", { month: "short", day: "numeric" }), value: n(byDay.get(d)?.[key]) }));
  const rows = dayRows ?? [];
  const reachVals = rows.map((r) => n(r.reach)).filter((v): v is number => v !== null);
  const follows = sum(rows.map((r) => n(r.follows)));
  const unfollows = sum(rows.map((r) => n(r.unfollows)));
  const posts = (facts ?? []).filter((f) => f.source === "content_os");
  const top = [...(facts ?? [])].filter((f) => f.views !== null).sort((a, b) => Number(b.views) - Number(a.views)).slice(0, 8);
  const isAdmin = ctx.role === "owner" || ctx.role === "admin";
  const kpis: [string, string, string?][] = [
    ["Views", fmtInt(sum(rows.map((r) => n(r.views)))), "in development"],
    ["Avg. daily reach", fmtInt(reachVals.length ? reachVals.reduce((a, b) => a + b, 0) / reachVals.length : null), "estimated"],
    ["Interactions", fmtInt(sum(rows.map((r) => n(r.total_interactions)))), "in development"],
    ["Net follows", follows === null && unfollows === null ? "—" : fmtInt((follows ?? 0) - (unfollows ?? 0))],
    ["Reels published (Content OS)", fmtInt(posts.length)],
  ];

  return (
    <>
      <PageHeader title="Analytics" description="How your Reels perform on Instagram — measured by Instagram, never estimated by Content OS." actions={
        <div className="flex gap-1" role="group" aria-label="Period">
          {PERIODS.map((p) => <Link key={p} href={`?days=${p}`} aria-current={p === days ? "true" : undefined} className={`rounded-md px-2.5 py-1 text-sm ${p === days ? "bg-surface-3 text-fg" : "text-fg-muted hover:bg-surface-2"}`}>{p} days</Link>)}
        </div>
      } />
      <AnalyticsStatus account={account} tz={tz} />
      {sp.error && <Alert tone="danger" className="mb-4">{sp.error}</Alert>}
      {sp.deleted && <Alert tone="success" className="mb-4">All stored analytics data for this workspace was deleted.</Alert>}

      <div className="mb-6 grid gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {kpis.map(([label, value, note]) => (
          <div key={label} className="rounded-xl border border-line bg-surface p-4">
            <p className="text-xs text-fg-subtle">{label}<NoteTag note={note} /></p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-fg">{value}</p>
          </div>
        ))}
      </div>
      {rows.length > 0 && follows === null && <p className="-mt-4 mb-6 text-xs text-fg-subtle">Instagram does not report follows for accounts with fewer than 100 followers.</p>}

      <div className="grid gap-6 xl:grid-cols-2">
        <Card><CardHeader><CardTitle>Daily reach <NoteTag note="estimated" /></CardTitle><CardDescription>Accounts reached per day. Daily reach can't be added up into unique reach.</CardDescription></CardHeader><CardContent><LineChart caption="Daily reach" series={[{ name: "Reach", tone: "accent", points: series("reach") }]} /></CardContent></Card>
        <Card><CardHeader><CardTitle>Daily views <NoteTag note="in development" /></CardTitle><CardDescription>Times your content was played or displayed per day.</CardDescription></CardHeader><CardContent><LineChart caption="Daily views" series={[{ name: "Views", tone: "accent", points: series("views") }]} /></CardContent></Card>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[1fr_20rem]">
        <Card>
          <CardHeader><CardTitle>Top Reels in this period</CardTitle><CardDescription>Published in the last {days} days, by views at their latest snapshot.</CardDescription></CardHeader>
          <CardContent className="overflow-x-auto">
            {top.length === 0 ? <EmptyState title="No Reels with metrics yet" description="Metrics appear about an hour after a Reel is published from Content OS, and for recent Reels on the account once the first sync runs." /> : (
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-fg-subtle"><tr><th className="py-2 pr-3">Reel</th><th className="pr-3 text-right">Views</th><th className="pr-3 text-right">Reach</th><th className="pr-3 text-right">Engagement</th><th className="text-right">Measured</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {top.map((f) => (
                    <tr key={f.tracked_media_id}>
                      <td className="max-w-xs py-2 pr-3"><Link href={`/analytics/posts/${f.tracked_media_id}`} className="block truncate text-fg hover:text-accent">{f.video_title ?? f.caption ?? "Reel"}</Link>{f.source === "outside" && <Badge className="mt-0.5">outside Content OS</Badge>}</td>
                      <td className="pr-3 text-right tabular-nums">{fmtInt(n(f.views))}</td>
                      <td className="pr-3 text-right tabular-nums">{fmtInt(n(f.reach))}</td>
                      <td className="pr-3 text-right tabular-nums">{fmtPct(DERIVED.engagement_rate.fn(toMetrics(f as Record<string, unknown>)))}</td>
                      <td className="text-right text-xs text-fg-subtle">{f.captured_at ? formatInZone(f.captured_at, tz, { month: "short", day: "numeric" }) : "pending"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-2 text-xs text-fg-subtle">Engagement = interactions ÷ reach, computed by Content OS from Instagram's numbers.</p>
          </CardContent>
        </Card>
        <aside className="space-y-4">
          <Card>
            <CardHeader><CardTitle>Followers</CardTitle></CardHeader>
            <CardContent><p className="text-2xl font-semibold tabular-nums text-fg">{fmtInt(account?.followers_count)}</p><p className="text-xs text-fg-subtle">As reported by Instagram at the last sync.</p></CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Script Lab</CardTitle><CardDescription>{usePerformance ? "Qualifying insights (5+ Reels per group) are shared with the Strategy and Hook agents as measured observations." : "Insights are not shared with Script Lab."}</CardDescription></CardHeader>
            <CardContent>
              {isAdmin ? <form action={setPerformanceInScriptLab}><input type="hidden" name="value" value={usePerformance ? "false" : "true"} /><Button type="submit" size="sm" variant="outline">{usePerformance ? "Stop sharing" : "Share insights with Script Lab"}</Button></form> : <p className="text-xs text-fg-subtle">Owners and admins can change this.</p>}
            </CardContent>
          </Card>
          {ctx.role === "owner" && (
            <Card>
              <CardHeader><CardTitle>Delete analytics data</CardTitle><CardDescription>Removes every stored snapshot, daily metric and audience report for this workspace. Instagram keeps its own data.</CardDescription></CardHeader>
              <CardContent>
                <form action={deleteAnalyticsData} className="space-y-2">
                  <label className="flex items-center gap-2 text-xs text-fg"><input type="checkbox" name="confirm" className="accent-[rgb(var(--color-accent))]" />I understand this cannot be undone</label>
                  <Button type="submit" size="sm" variant="ghost" className="text-danger">Delete all analytics data</Button>
                </form>
              </CardContent>
            </Card>
          )}
        </aside>
      </div>
    </>
  );
}
