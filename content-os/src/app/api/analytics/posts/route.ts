import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { DERIVED, toMetrics } from "@/server/analytics/metrics";

const csv = (v: unknown) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  // Neutralise spreadsheet formulas and quote everything.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** CSV export of tracked Reels with their latest Instagram metrics (RLS applies). */
export async function GET(req: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const source = new URL(req.url).searchParams.get("source");
  let q = supabase.from("analytics_post_facts").select("*").order("published_at", { ascending: false }).limit(5000);
  if (source === "content_os" || source === "outside") q = q.eq("source", source);
  const { data, error } = await q;
  if (error) return NextResponse.json({ error: "could not export" }, { status: 500 });
  const header = ["media_id", "source", "title", "permalink", "published_at", "snapshot_captured_at", "age_hours", "views", "reach", "likes", "comments", "saves", "shares", "reposts", "total_interactions", "avg_watch_time_ms", "skip_rate", "engagement_rate", "not_reported_by_instagram"];
  const lines = (data ?? []).map((f) => {
    const m = toMetrics(f as Record<string, unknown>);
    return [f.media_id, f.source, f.video_title ?? f.caption, f.permalink, f.published_at, f.captured_at, f.age_hours, f.views, f.reach, f.likes, f.comments, f.saved, f.shares, f.reposts, f.total_interactions, f.avg_watch_time_ms, f.skip_rate, DERIVED.engagement_rate.fn(m), (f.unavailable ?? []).join(" ")].map(csv).join(",");
  });
  return new NextResponse([header.join(","), ...lines].join("\n"), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="reels-analytics.csv"`, "cache-control": "no-store" },
  });
}
