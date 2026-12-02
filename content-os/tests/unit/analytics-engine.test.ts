import { describe, expect, it, vi } from "vitest";
import { MEDIA_METRICS, METRIC_INFO } from "@/server/analytics/config";
import { InsightsClient, readBreakdown, readInsightValue } from "@/server/analytics/insights-api";
import { captionBucket, DERIVED, durationBucket, groupInsights, hourBlock, localParts, median, medianByAge, settledSnapshots, toMetrics, type PostFact } from "@/server/analytics/metrics";
import { IG_SCOPES } from "@/server/publish/config";

const m = (o: Partial<Record<string, number>>) => toMetrics(o as Record<string, unknown>);

describe("metric parsing", () => {
  it("reads values and total_value, and keeps missing data missing", () => {
    expect(readInsightValue({ values: [{ value: 42 }] })).toBe(42);
    expect(readInsightValue({ total_value: { value: 7 } })).toBe(7);
    expect(readInsightValue({ values: [] })).toBeNull();
    expect(readInsightValue({ total_value: { value: "n/a" } })).toBeNull();
    expect(readBreakdown({ total_value: { breakdowns: [{ results: [{ dimension_values: ["F", "25-34"], value: 10 }, { dimension_values: [], value: 3 }] }] } })).toEqual([{ key: "F · 25-34", value: 10 }]);
    expect(toMetrics({ views: "120", reach: null }).reach).toBeNull();
  });

  it("uses the verified metric set and scopes", () => {
    expect(IG_SCOPES).toContain("instagram_business_manage_insights");
    expect(MEDIA_METRICS).not.toContain("impressions"); // deprecated for media after 2024-07-02
    expect(METRIC_INFO.reach!.note).toBe("estimated");
    expect(METRIC_INFO.reels_skip_rate!.note).toBe("estimated, in development");
  });

  it("requests media insights with the token in the header only", async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ name: "views", values: [{ value: 5 }] }] }), { status: 200 }));
    const r = await new InsightsClient("SECRET", f as unknown as typeof fetch).mediaInsights("179", ["views", "reach"]);
    expect(r).toEqual({ values: { views: 5 }, unavailable: ["reach"] });
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe("https://graph.instagram.com/v27.0/179/insights?metric=views%2Creach");
    expect(init.headers.Authorization).toBe("Bearer SECRET");
  });
});

describe("derived values and buckets", () => {
  it("computes rates only when inputs exist", () => {
    expect(DERIVED.engagement_rate.fn(m({ total_interactions: 50, reach: 1000 }))).toBe(0.05);
    expect(DERIVED.save_rate.fn(m({ saved: 5 }))).toBeNull();
    expect(DERIVED.share_rate.fn(m({ shares: 5, reach: 0 }))).toBeNull();
    expect(median([3, null, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it("buckets durations, captions and local posting times", () => {
    expect([durationBucket(9), durationBucket(15), durationBucket(45), durationBucket(61), durationBucket(null)]).toEqual(["under 15 s", "15–30 s", "30–60 s", "over 60 s", null]);
    expect(captionBucket(80)).toBe("short (< 100 chars)");
    expect(localParts("2026-12-01T23:30:00Z", "Europe/Madrid")).toEqual({ weekday: "Wednesday", hour: 0 });
    expect(hourBlock(13)).toBe("12:00–16:00");
  });
});

describe("group insights", () => {
  const fact = (i: number, format: string, er: number, hook = "curiosity"): PostFact => ({
    id: `p${i}`, publishedAt: "2026-11-02T10:00:00Z", hookCategory: hook, scriptFormat: format, objective: "educate", durationSeconds: 20, captionLength: 120, ruleIds: [],
    metrics: m({ total_interactions: er * 1000, reach: 1000, views: 1500 }),
  });

  it("reports only groups with at least 5 posts, using medians and sample sizes", () => {
    const facts = [...Array.from({ length: 5 }, (_, i) => fact(i, "tutorial", 0.1)), ...Array.from({ length: 6 }, (_, i) => fact(10 + i, "opinion", 0.03)), fact(99, "narrative", 0.5)];
    const out = groupInsights(facts, "UTC");
    const tut = out.find((g) => g.group === "tutorial")!;
    expect(tut.n).toBe(5);
    expect(tut.statement).toBe("Reels with script format “tutorial” had a median engagement rate 1.5× your workspace median (n = 5 of 12).");
    expect(out.find((g) => g.group === "narrative")).toBeUndefined(); // n = 1
    expect(out.every((g) => !/\b(will|cause|guarantee|viral)/i.test(g.statement))).toBe(true);
    // A dimension where every post is in the same group gives no comparison.
    expect(out.find((g) => g.dimension === "objective")).toBeUndefined();
  });

  it("returns nothing for too few posts", () => {
    expect(groupInsights([fact(1, "tutorial", 0.1), fact(2, "opinion", 0.2)], "UTC")).toEqual([]);
  });

  it("compares at the 7-day snapshot and builds age-matched medians", () => {
    const rows = [{ tracked_media_id: "a", age_hours: 24, v: 1 }, { tracked_media_id: "a", age_hours: 170, v: 2 }, { tracked_media_id: "a", age_hours: 680, v: 3 }, { tracked_media_id: "b", age_hours: 48, v: 9 }];
    const s = settledSnapshots(rows);
    expect(s.get("a")!.v).toBe(2);
    expect(s.has("b")).toBe(false);
    const curve = medianByAge([{ trackedMediaId: "a", ageHours: 23.5, value: 10 }, { trackedMediaId: "b", ageHours: 25, value: 30 }, { trackedMediaId: "c", ageHours: 100, value: 99 }], [1, 24, 48, 168]);
    expect(curve.find((c) => c.age === 24)).toEqual({ age: 24, median: 20, n: 2 });
    expect(curve.find((c) => c.age === 168)!.n).toBe(0); // 100 h is too far from any scheduled age
  });
});
