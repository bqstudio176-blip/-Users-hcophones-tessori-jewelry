import type { Metadata } from "next";
import Link from "next/link";
import { AnalyticsStatus, NoteTag } from "@/components/analytics/status-banner";
import { Badge } from "@/components/ui/badge";
import { EmptyState, PageHeader } from "@/components/ui/states";
import { getWorkspaceContext } from "@/lib/auth/session";
import { formatInZone } from "@/lib/time";
import { DERIVED, toMetrics } from "@/server/analytics/metrics";
import { analyticsContext, fmtInt, fmtPct, fmtSeconds } from "@/server/analytics/queries";

export const metadata: Metadata = { title: "Reel analytics" };

const SORTS = { published_at: "Newest", views: "Views", reach: "Reach", total_interactions: "Interactions" } as const;

export default async function AnalyticsPosts({ searchParams }: { searchParams: Promise<{ sort?: string; source?: string }> }) {
  const ctx = await getWorkspaceContext();
  const sp = await searchParams;
  const sort = (Object.keys(SORTS) as (keyof typeof SORTS)[]).find((k) => k === sp.sort) ?? "published_at";
  const { supabase, account, tz } = await analyticsContext(ctx.workspace.id);
  let q = supabase.from("analytics_post_facts").select("*").eq("workspace_id", ctx.workspace.id).order(sort, { ascending: false, nullsFirst: false }).limit(300);
  if (sp.source === "content_os" || sp.source === "outside") q = q.eq("source", sp.source);
  const { data: facts } = await q;
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const qs = (o: Record<string, string>) => `?${new URLSearchParams({ ...(sp.source ? { source: sp.source } : {}), sort, ...o }).toString()}`;

  return (
    <>
      <PageHeader title="Reels" description="Every tracked Reel with Instagram's latest numbers. Missing values mean Instagram did not report them." actions={<a href={`/api/analytics/posts${sp.source ? `?source=${sp.source}` : ""}`} className="rounded-md border border-line px-3 py-1.5 text-sm text-fg hover:bg-surface-2">Export CSV</a>} />
      <AnalyticsStatus account={account} tz={tz} />
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-fg-subtle">Show</span>
        {([["", "All"], ["content_os", "Published with Content OS"], ["outside", "Outside Content OS"]] as const).map(([v, l]) => <Link key={v} href={qs({ source: v })} className={`rounded-md px-2 py-1 ${((sp.source ?? "") === v) ? "bg-surface-3 text-fg" : "text-fg-muted hover:bg-surface-2"}`}>{l}</Link>)}
        <span className="ml-4 text-fg-subtle">Sort</span>
        {Object.entries(SORTS).map(([k, l]) => <Link key={k} href={qs({ sort: k })} className={`rounded-md px-2 py-1 ${sort === k ? "bg-surface-3 text-fg" : "text-fg-muted hover:bg-surface-2"}`}>{l}</Link>)}
      </div>
      {(facts ?? []).length === 0 ? <EmptyState title="No tracked Reels" description="Reels published from Content OS are tracked automatically; recent Reels on the account are imported for comparison." /> : (
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-surface-2 text-xs text-fg-subtle">
              <tr>
                <th className="px-3 py-2">Reel</th><th className="px-2">Published</th>
                <th className="px-2 text-right">Views<NoteTag note="in dev." /></th><th className="px-2 text-right">Reach<NoteTag note="est." /></th>
                <th className="px-2 text-right">Likes</th><th className="px-2 text-right">Comments</th><th className="px-2 text-right">Saves</th><th className="px-2 text-right">Shares</th>
                <th className="px-2 text-right" title="interactions ÷ reach">Engagement</th><th className="px-2 text-right">Avg. watch</th><th className="px-3 text-right">Snapshot</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {(facts ?? []).map((f) => {
                const m = toMetrics(f as Record<string, unknown>);
                return (
                  <tr key={f.tracked_media_id} className="hover:bg-surface-2/50">
                    <td className="max-w-[16rem] px-3 py-2"><Link href={`/analytics/posts/${f.tracked_media_id}`} className="block truncate text-fg hover:text-accent">{f.video_title ?? f.caption ?? "Reel"}</Link>{f.source === "outside" && <Badge className="mt-0.5">outside Content OS</Badge>}</td>
                    <td className="whitespace-nowrap px-2 text-xs text-fg-muted">{formatInZone(f.published_at, tz, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</td>
                    <td className="px-2 text-right tabular-nums">{fmtInt(m.views)}</td><td className="px-2 text-right tabular-nums">{fmtInt(m.reach)}</td>
                    <td className="px-2 text-right tabular-nums">{fmtInt(m.likes)}</td><td className="px-2 text-right tabular-nums">{fmtInt(m.comments)}</td>
                    <td className="px-2 text-right tabular-nums">{fmtInt(m.saved)}</td><td className="px-2 text-right tabular-nums">{fmtInt(m.shares)}</td>
                    <td className="px-2 text-right tabular-nums">{fmtPct(DERIVED.engagement_rate.fn(m))}</td><td className="px-2 text-right tabular-nums">{fmtSeconds(m.avg_watch_time_ms)}</td>
                    <td className="whitespace-nowrap px-3 text-right text-xs text-fg-subtle">{f.captured_at ? `${Math.round(n(f.age_hours)! / 24 * 10) / 10} d old` : "pending"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-fg-subtle">Each Reel is re-measured at 1 h, 24 h, 48 h, 7 d, 28 d and weekly until 90 days. Compare Reels at similar ages.</p>
    </>
  );
}
