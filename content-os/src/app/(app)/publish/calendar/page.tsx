import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/ui/states";
import { getWorkspaceContext } from "@/lib/auth/session";
import { POST_STATUS } from "@/lib/publish/labels";
import { formatInZone, isValidTimeZone } from "@/lib/time";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/cn";

export const metadata: Metadata = { title: "Publishing calendar" };

const DOT: Record<string, string> = { scheduled: "bg-info", publishing: "bg-info", published: "bg-success", failed: "bg-danger", missed: "bg-danger", pending_approval: "bg-warning" };

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const ctx = await getWorkspaceContext();
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: settings } = await supabase.from("workspace_settings").select("timezone").eq("workspace_id", ctx.workspace.id).maybeSingle();
  const tz = settings?.timezone && isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
  const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : todayKey.slice(0, 7);
  const [y, m] = month.split("-").map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstWeekday = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
  const from = new Date(Date.UTC(y, m - 1, 1) - 2 * 86400_000).toISOString();
  const to = new Date(Date.UTC(y, m, 1) + 2 * 86400_000).toISOString();
  const { data: posts } = await supabase
    .from("publish_posts")
    .select("id, status, scheduled_at, published_at, requested_at, video_projects(title)")
    .eq("workspace_id", ctx.workspace.id)
    .neq("status", "canceled")
    .or(`and(scheduled_at.gte.${from},scheduled_at.lt.${to}),and(published_at.gte.${from},published_at.lt.${to}),and(requested_at.gte.${from},requested_at.lt.${to})`)
    .limit(500);
  const dayKey = (d: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));
  const byDay = new Map<string, { id: string; status: string; at: string; title: string }[]>();
  for (const p of posts ?? []) {
    const at = p.published_at ?? p.scheduled_at ?? p.requested_at;
    if (!at) continue;
    const k = dayKey(at);
    const title = (Array.isArray(p.video_projects) ? p.video_projects[0]?.title : (p.video_projects as { title: string } | null)?.title) ?? "Video";
    byDay.set(k, [...(byDay.get(k) ?? []), { id: p.id, status: p.status, at, title }].sort((a, b) => a.at.localeCompare(b.at)));
  }
  const shift = (d: number) => {
    const t = new Date(Date.UTC(y, m - 1 + d, 1));
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
  };
  const label = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
  const cells = [...Array(firstWeekday).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];

  return (
    <>
      <PageHeader title="Calendar" description={`Scheduled, waiting and published posts in ${tz}.`} actions={
        <div className="flex items-center gap-2 text-sm">
          <Link href={`?month=${shift(-1)}`} className="rounded-md px-2 py-1 text-fg-muted hover:bg-surface-2" aria-label="Previous month">←</Link>
          <span className="w-36 text-center font-medium text-fg">{label}</span>
          <Link href={`?month=${shift(1)}`} className="rounded-md px-2 py-1 text-fg-muted hover:bg-surface-2" aria-label="Next month">→</Link>
        </div>
      } />
      <div className="overflow-x-auto">
        <div className="grid min-w-[42rem] grid-cols-7 gap-px overflow-hidden rounded-xl border border-line bg-line">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="bg-surface-2 px-2 py-1 text-xs font-medium text-fg-subtle">{d}</div>)}
          {cells.map((day, i) => {
            const key = day ? `${month}-${String(day).padStart(2, "0")}` : null;
            const items = key ? byDay.get(key) ?? [] : [];
            return (
              <div key={i} className={cn("min-h-28 bg-surface p-1.5", !day && "bg-surface-2/50")}>
                {day && <p className={cn("mb-1 text-xs", key === todayKey ? "font-semibold text-accent" : "text-fg-subtle")}>{day}</p>}
                <ul className="space-y-1">
                  {items.slice(0, 4).map((it) => (
                    <li key={it.id}>
                      <Link href={`/publish/posts/${it.id}`} title={`${POST_STATUS[it.status]?.label}: ${it.title}`} className="flex items-center gap-1 truncate rounded px-1 py-0.5 text-[11px] text-fg hover:bg-surface-2">
                        <span className={cn("size-1.5 shrink-0 rounded-full", DOT[it.status] ?? "bg-fg-subtle")} />
                        <span className="tabular-nums text-fg-muted">{formatInZone(it.at, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
                        <span className="truncate">{it.title}</span>
                      </Link>
                    </li>
                  ))}
                  {items.length > 4 && <li className="px-1 text-[11px] text-fg-subtle">+{items.length - 4} more</li>}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
      <p className="mt-3 flex flex-wrap gap-4 text-xs text-fg-subtle">
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-info" />Scheduled</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-warning" />Waiting for approval (requested time)</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-success" />Published</span>
        <span className="flex items-center gap-1"><span className="size-2 rounded-full bg-danger" />Failed or missed</span>
      </p>
    </>
  );
}
