import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LineChart } from "@/components/analytics/line-chart";
import { AnalyticsStatus, NoteTag } from "@/components/analytics/status-banner";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/states";
import { getWorkspaceContext } from "@/lib/auth/session";
import { formatInZone } from "@/lib/time";
import { uuidSchema } from "@/lib/validation";
import { METRIC_INFO } from "@/server/analytics/config";
import { DERIVED, medianByAge, toMetrics } from "@/server/analytics/metrics";
import { analyticsContext, fmtInt, fmtPct, fmtSeconds } from "@/server/analytics/queries";

export const metadata: Metadata = { title: "Reel analytics" };

const AGES = [1, 24, 48, 168, 672, 840, 1008, 1176, 1344, 1512, 1680, 1848, 2016, 2160];
const ageLabel = (h: number) => (h < 24 ? `${h} h` : `${Math.round(h / 24)} d`);

export default async function ReelAnalytics({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await getWorkspaceContext();
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();
  const { supabase, account, tz } = await analyticsContext(ctx.workspace.id);
  const { data: f } = await supabase.from("analytics_post_facts").select("*").eq("tracked_media_id", id).maybeSingle();
  if (!f) notFound();
  const [{ data: snaps }, { data: allSnaps }, { data: rules }] = await Promise.all([
    supabase.from("media_metric_snapshots").select("captured_at, age_hours, views, reach, likes, comments, saved, shares, reposts, total_interactions, avg_watch_time_ms, skip_rate, unavailable").eq("tracked_media_id", id).order("captured_at"),
    supabase.from("media_metric_snapshots").select("tracked_media_id, age_hours, views").eq("workspace_id", ctx.workspace.id).limit(10000),
    (f.rule_ids ?? []).length ? supabase.from("creative_rules").select("id, name").in("id", f.rule_ids) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ]);
  const list = snaps ?? [];
  const latest = list.at(-1);
  const m = toMetrics((latest ?? {}) as Record<string, unknown>);
  const typical = medianByAge((allSnaps ?? []).filter((s) => s.tracked_media_id !== id).map((s) => ({ trackedMediaId: s.tracked_media_id, ageHours: Number(s.age_hours), value: s.views === null ? null : Number(s.views) })), AGES);
  const mine = medianByAge(list.map((s) => ({ trackedMediaId: id, ageHours: Number(s.age_hours), value: s.views === null ? null : Number(s.views) })), AGES);
  const lastIdx = Math.max(0, ...mine.map((p, i) => (p.median !== null ? i : -1)));
  const reached = AGES.slice(0, lastIdx + 1);
  const unavailable = new Set<string>(latest?.unavailable ?? []);
  const rows: [string, string, string | undefined][] = [
    ["views", fmtInt(m.views), METRIC_INFO.views!.note], ["reach", fmtInt(m.reach), METRIC_INFO.reach!.note], ["likes", fmtInt(m.likes), undefined], ["comments", fmtInt(m.comments), undefined],
    ["saved", fmtInt(m.saved), undefined], ["shares", fmtInt(m.shares), undefined], ["total_interactions", fmtInt(m.total_interactions), METRIC_INFO.total_interactions!.note],
    ["ig_reels_avg_watch_time", fmtSeconds(m.avg_watch_time_ms), undefined], ["reels_skip_rate", m.skip_rate === null ? "—" : `${m.skip_rate.toFixed(1)}%`, METRIC_INFO.reels_skip_rate!.note],
  ];

  return (
    <>
      <PageHeader title={f.video_title ?? (f.caption ? String(f.caption).slice(0, 80) : "Reel")} description={<><Link href="/analytics/posts" className="text-accent">Reels</Link> · published {formatInZone(f.published_at, tz)}{f.permalink && <> · <a href={f.permalink} target="_blank" rel="noopener noreferrer" className="text-accent">View on Instagram</a></>}</>} actions={f.source === "outside" ? <Badge>outside Content OS</Badge> : <Badge tone="info">Content OS</Badge>} />
      <AnalyticsStatus account={account} tz={tz} />
      <div className="grid gap-6 xl:grid-cols-[1fr_20rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Latest numbers</CardTitle><CardDescription>{latest ? `Measured ${formatInZone(latest.captured_at, tz)}, ${ageLabel(Math.round(Number(latest.age_hours)))} after publishing.` : "The first snapshot is taken about an hour after publishing."}</CardDescription></CardHeader>
            <CardContent>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {rows.map(([k, v, note]) => (
                  <div key={k} className="rounded-lg bg-surface-2 p-3">
                    <dt className="text-xs text-fg-subtle">{METRIC_INFO[k]!.label}<NoteTag note={note} /></dt>
                    <dd className="mt-0.5 text-lg font-semibold tabular-nums text-fg">{unavailable.has(k) ? <span className="text-sm font-normal text-fg-subtle">not reported</span> : v}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                {(Object.keys(DERIVED) as (keyof typeof DERIVED)[]).map((k) => (
                  <p key={k} className="flex justify-between gap-2 border-t border-line pt-2"><span className="text-fg-muted">{DERIVED[k].label} <span className="text-xs text-fg-subtle">({DERIVED[k].formula})</span></span><span className="tabular-nums text-fg">{k === "views_per_reach" ? (DERIVED[k].fn(m)?.toFixed(2) ?? "—") : fmtPct(DERIVED[k].fn(m))}</span></p>
                ))}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Views over time</CardTitle><CardDescription>This Reel versus the median of your other tracked Reels at the same age.</CardDescription></CardHeader>
            <CardContent>
              {reached.length === 0 ? <p className="text-sm text-fg-muted">No snapshots yet.</p> : (
                <LineChart caption="Views by age after publishing" series={[
                  { name: "This Reel", tone: "accent", points: reached.map((a, i) => ({ label: ageLabel(a), value: mine[i]!.median })) },
                  { name: "Typical (median)", tone: "reference", points: reached.map((a, i) => ({ label: ageLabel(a), value: typical[i]!.median })) },
                ]} />
              )}
              <p className="mt-1 text-xs text-fg-subtle">Typical = median views of your other Reels at each age{typical.some((t) => t.n > 0) ? ` (n up to ${Math.max(...typical.map((t) => t.n))})` : ""}. Fewer than 5 Reels makes this comparison noisy.</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Snapshots</CardTitle></CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-fg-subtle"><tr><th className="py-1 pr-2">Age</th><th className="pr-2">Measured</th><th className="pr-2 text-right">Views</th><th className="pr-2 text-right">Reach</th><th className="pr-2 text-right">Interactions</th><th className="text-right">Not reported</th></tr></thead>
                <tbody className="divide-y divide-line">{list.map((s, i) => <tr key={i}><td className="py-1 pr-2">{ageLabel(Math.round(Number(s.age_hours)))}</td><td className="pr-2 text-fg-muted">{formatInZone(s.captured_at, tz, { dateStyle: "short", timeStyle: "short" })}</td><td className="pr-2 text-right tabular-nums">{fmtInt(s.views === null ? null : Number(s.views))}</td><td className="pr-2 text-right tabular-nums">{fmtInt(s.reach === null ? null : Number(s.reach))}</td><td className="pr-2 text-right tabular-nums">{fmtInt(s.total_interactions === null ? null : Number(s.total_interactions))}</td><td className="text-right text-fg-subtle">{(s.unavailable ?? []).length}</td></tr>)}</tbody>
              </table>
            </CardContent>
          </Card>
        </div>
        <aside className="space-y-4">
          {f.source === "content_os" ? (
            <Card>
              <CardHeader><CardTitle>How it was made</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                {f.script_id && <p><span className="text-fg-subtle">Script:</span> <Link href={`/script-lab/scripts/${f.script_id}`} className="text-accent">open</Link>{f.script_format ? ` · ${String(f.script_format).replace(/_/g, " ")}` : ""}</p>}
                {f.hook_category && <p><span className="text-fg-subtle">Hook approach:</span> {String(f.hook_category).replace(/_/g, " ")}</p>}
                {f.objective && <p><span className="text-fg-subtle">Objective:</span> {f.objective}</p>}
                {f.duration_seconds && <p><span className="text-fg-subtle">Duration:</span> {Number(f.duration_seconds).toFixed(1)} s</p>}
                {f.project_id && <p><span className="text-fg-subtle">Video:</span> <Link href={`/video-studio/${f.project_id}/renders`} className="text-accent">open</Link></p>}
                {f.publish_post_id && <p><span className="text-fg-subtle">Post:</span> <Link href={`/publish/posts/${f.publish_post_id}`} className="text-accent">open</Link></p>}
                {(rules ?? []).length > 0 && <div><p className="text-fg-subtle">Creative rules applied:</p><ul className="list-disc pl-4">{(rules ?? []).map((r) => <li key={r.id}><Link href={`/script-lab/rules/${r.id}`} className="text-accent">{r.name}</Link></li>)}</ul></div>}
              </CardContent>
            </Card>
          ) : <Card><CardContent className="pt-4 text-sm text-fg-muted">Published outside Content OS — tracked read-only as a baseline for comparisons.</CardContent></Card>}
        </aside>
      </div>
    </>
  );
}
