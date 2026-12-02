import type { Metadata } from "next";
import { AnalyticsStatus } from "@/components/analytics/status-banner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/states";
import { getWorkspaceContext } from "@/lib/auth/session";
import { formatInZone } from "@/lib/time";
import { analyticsContext, fmtInt } from "@/server/analytics/queries";

export const metadata: Metadata = { title: "Audience" };

const BREAKDOWNS = [["age", "Age"], ["gender", "Gender"], ["country", "Country"], ["city", "City"]] as const;
const GENDER: Record<string, string> = { F: "Female", M: "Male", U: "Unspecified" };

export default async function AudiencePage({ searchParams }: { searchParams: Promise<{ audience?: string }> }) {
  const ctx = await getWorkspaceContext();
  const sp = await searchParams;
  const audience = sp.audience === "engaged" ? "engaged" : "followers";
  const { supabase, account, tz } = await analyticsContext(ctx.workspace.id);
  const { data: snaps } = await supabase.from("audience_snapshots").select("breakdown, data, captured_at, timeframe").eq("workspace_id", ctx.workspace.id).eq("audience", audience).order("captured_at", { ascending: false }).limit(20);
  const latest = new Map<string, { data: { key: string; value: number }[]; captured_at: string; timeframe: string }>();
  for (const s of snaps ?? []) if (!latest.has(s.breakdown)) latest.set(s.breakdown, s as never);
  const any = [...latest.values()][0];

  return (
    <>
      <PageHeader title="Audience" description="Demographics reported by Instagram for the last 30 days." actions={
        <div className="flex gap-1" role="group" aria-label="Audience">
          {[["followers", "Followers"], ["engaged", "Engaged audience"]].map(([v, l]) => <a key={v} href={`?audience=${v}`} aria-current={audience === v ? "true" : undefined} className={`rounded-md px-2.5 py-1 text-sm ${audience === v ? "bg-surface-3 text-fg" : "text-fg-muted hover:bg-surface-2"}`}>{l}</a>)}
        </div>
      } />
      <AnalyticsStatus account={account} tz={tz} />
      <p className="mb-4 text-xs text-fg-subtle">Instagram returns only the top 45 groups and only people it has demographic data for, so totals can be lower than your follower count. Some data is unavailable for accounts with fewer than 100 followers.{any ? ` Updated ${formatInZone(any.captured_at, tz)}.` : ""}</p>
      {latest.size === 0 ? <EmptyState title="No audience data yet" description="Demographics are fetched weekly once analytics is enabled." /> : (
        <div className="grid gap-6 md:grid-cols-2">
          {BREAKDOWNS.map(([key, label]) => {
            const rows = [...(latest.get(key)?.data ?? [])].sort((a, b) => b.value - a.value).slice(0, 10);
            const max = Math.max(1, ...rows.map((r) => r.value));
            return (
              <Card key={key}>
                <CardHeader><CardTitle>{label}</CardTitle><CardDescription>{rows.length ? `Top ${rows.length}` : "Instagram returned no data"}</CardDescription></CardHeader>
                <CardContent>
                  <ul className="space-y-1.5">
                    {rows.map((r) => (
                      <li key={r.key} className="grid grid-cols-[8rem_1fr_4rem] items-center gap-2 text-sm">
                        <span className="truncate text-fg-muted" title={r.key}>{key === "gender" ? (GENDER[r.key] ?? r.key) : r.key}</span>
                        <span className="h-2 rounded-r bg-accent" style={{ width: `${(r.value / max) * 100}%`, minWidth: 2 }} aria-hidden />
                        <span className="text-right tabular-nums text-fg">{fmtInt(r.value)}</span>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
