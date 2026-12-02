import { describe, expect, it, vi } from "vitest";
import { captionStats } from "@/lib/publish/caption";
import { formatInZone, isValidTimeZone, utcToZonedLocal, zonedLocalToUtc } from "@/lib/time";
import { captionHash } from "@/server/publish/caption";
import { IG_GRAPH, IG_SCOPES, REELS_SPECS } from "@/server/publish/config";
import { InstagramPublisher, refreshLongLivedToken } from "@/server/publish/instagram-api";
import { reelsSpecProblems } from "@/server/publish/worker";
import { joinCaption, validateCaptions } from "@/server/creative/validators";
import { evaluateChecks } from "@/server/video/checks";
import { buildInitialTimeline } from "@/server/video/timeline";
import { RENDER_PRESETS } from "@/server/video/compose";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("timezones", () => {
  it("converts workspace wall-clock times to UTC across DST changes", () => {
    expect(zonedLocalToUtc("2026-07-01T09:30", "America/New_York")!.toISOString()).toBe("2026-07-01T13:30:00.000Z"); // EDT
    expect(zonedLocalToUtc("2026-12-01T09:30", "America/New_York")!.toISOString()).toBe("2026-12-01T14:30:00.000Z"); // EST
    expect(zonedLocalToUtc("2026-03-29T12:00", "Europe/Madrid")!.toISOString()).toBe("2026-03-29T10:00:00.000Z"); // after spring-forward
    expect(zonedLocalToUtc("2026-12-01T09:30", "UTC")!.toISOString()).toBe("2026-12-01T09:30:00.000Z");
    expect(zonedLocalToUtc("2026-12-01 09:30", "UTC")).toBeNull();
    expect(zonedLocalToUtc("2026-12-01T09:30", "Not/AZone")).toBeNull();
  });

  it("round-trips UTC to wall clock and formats in the zone", () => {
    const d = new Date("2026-11-30T23:15:00Z");
    expect(utcToZonedLocal(d, "America/Mexico_City")).toBe("2026-11-30T17:15");
    expect(zonedLocalToUtc(utcToZonedLocal(d, "Asia/Tokyo"), "Asia/Tokyo")!.toISOString()).toBe(d.toISOString());
    expect(formatInZone(d, "Asia/Tokyo", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })).toBe("08:15");
    expect(isValidTimeZone("Europe/Madrid")).toBe(true);
  });
});

describe("captions", () => {
  it("counts hashtags and mentions with Instagram's limits (2200 / 30 / 20)", () => {
    expect(captionStats("Hi @ana and @bob.smith #one #two")).toMatchObject({ hashtags: 2, mentions: 2, problems: [] });
    expect(captionStats("x".repeat(2201)).problems[0]).toMatch(/2200/);
    expect(captionStats(Array.from({ length: 31 }, (_, i) => `#t${i}`).join(" ")).problems[0]).toMatch(/30 hashtags/);
    expect(captionStats(Array.from({ length: 21 }, (_, i) => `@u${i}`).join(" ")).problems[0]).toMatch(/20 @mentions/);
    expect(captionHash("A  b\n c")).toBe(captionHash("A b c"));
  });

  it("validates AI caption suggestions and joins hashtags", () => {
    const good = { captions: [1, 2, 3].map((i) => ({ text: `A useful caption number ${i}`, hashtags: ["#money", "#tips"], rationale: "r" })) };
    expect(validateCaptions(good)).toEqual([]);
    expect(joinCaption(good.captions[0]!)).toBe("A useful caption number 1\n\n#money #tips");
    const bad = { captions: [{ text: "Guaranteed to go viral!", hashtags: ["not a tag"], rationale: "r" }] };
    const p = validateCaptions(bad).join(" | ");
    expect(p).toMatch(/Expected 3 captions/);
    expect(p).toMatch(/Invalid hashtag/);
    expect(p).toMatch(/virality/);
  });
});

describe("Instagram publisher client", () => {
  it("uses the verified host, version and scopes", () => {
    expect(IG_GRAPH).toEqual({ host: "https://graph.instagram.com", version: "v27.0" });
    expect(IG_SCOPES).toEqual(["instagram_business_basic", "instagram_business_content_publish", "instagram_business_manage_insights"]);
    expect(REELS_SPECS).toMatchObject({ minSeconds: 3, maxSeconds: 900, maxBytes: 300 * 1024 * 1024, maxWidth: 1920 });
  });

  it("creates a REELS container with the token in the header only, preferring cover_url over thumb_offset", async () => {
    const f = vi.fn().mockResolvedValue(ok({ id: "17900001" }));
    const api = new InstagramPublisher("SECRET", f as unknown as typeof fetch);
    expect(await api.createReelContainer("1784", { videoUrl: "https://s/v.mp4?sig=1", caption: "Hi", shareToFeed: false, coverUrl: "https://s/c.jpg", thumbOffsetMs: 2000, aiGenerated: true })).toBe("17900001");
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe("https://graph.instagram.com/v27.0/1784/media");
    expect(String(url)).not.toContain("SECRET");
    expect(init.headers.Authorization).toBe("Bearer SECRET");
    expect(JSON.parse(init.body)).toEqual({ media_type: "REELS", video_url: "https://s/v.mp4?sig=1", caption: "Hi", share_to_feed: false, cover_url: "https://s/c.jpg", is_ai_generated: true });
  });

  it("reads container status, publishes, and reads the publishing quota", async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(ok({ status_code: "FINISHED" }))
      .mockResolvedValueOnce(ok({ id: "18000001" }))
      .mockResolvedValueOnce(ok({ data: [{ quota_usage: 4, config: { quota_total: 100, quota_duration: 86400 } }] }));
    const api = new InstagramPublisher("T", f as unknown as typeof fetch);
    expect(await api.containerStatus("179")).toEqual({ status: "FINISHED", detail: null });
    expect(String(f.mock.calls[0]![0])).toContain("/179?fields=status_code%2Cstatus");
    expect(await api.publish("1784", "179")).toBe("18000001");
    expect(JSON.parse(f.mock.calls[1]![1].body)).toEqual({ creation_id: "179" });
    expect(await api.publishingLimit("1784")).toEqual({ used: 4, total: 100 });
  });

  it("maps Graph errors and network failures", async () => {
    const api = new InstagramPublisher("T", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: "Invalid OAuth access token", code: 190 } }), { status: 400 })) as unknown as typeof fetch);
    await expect(api.publish("1", "2")).rejects.toMatchObject({ info: { tokenInvalid: true, retryable: false } });
    const net = new InstagramPublisher("T", vi.fn().mockRejectedValue(new TypeError("socket hang up")) as unknown as typeof fetch);
    await expect(net.publish("1", "2")).rejects.toMatchObject({ info: { ambiguous: true, retryable: true } });
  });

  it("refreshes long-lived tokens with ig_refresh_token", async () => {
    const f = vi.fn().mockResolvedValue(ok({ access_token: "NEW", token_type: "bearer", expires_in: 5183944 }));
    expect(await refreshLongLivedToken("OLD", f as unknown as typeof fetch)).toEqual({ accessToken: "NEW", expiresIn: 5183944 });
    const u = new URL(String(f.mock.calls[0]![0]));
    expect(u.origin + u.pathname).toBe("https://graph.instagram.com/refresh_access_token");
    expect(u.searchParams.get("grant_type")).toBe("ig_refresh_token");
  });
});

describe("Reels specs in renders and checks", () => {
  it("rejects renders outside Reels specs", () => {
    expect(reelsSpecProblems({ durationSeconds: 6, width: 1080, videoCodec: "h264", audioCodec: "aac", fps: 30, bitRate: 5e6, sizeBytes: 1e6 })).toEqual([]);
    const p = reelsSpecProblems({ durationSeconds: 2, width: 2160, videoCodec: "vp9", audioCodec: "opus", fps: 15, bitRate: 4e7, sizeBytes: 400 * 1024 ** 2 }).join(" | ");
    for (const m of ["at least 3s", "300 MB", "wider than 1920", "vp9", "opus", "Frame rate 15", "25 Mbps"]) expect(p).toContain(m);
    expect(reelsSpecProblems(null)).toHaveLength(1);
  });

  it("final renders use 128 kbps AAC and checks flag sub-3-second and oversized videos", () => {
    expect(RENDER_PRESETS.final.audioBitrate).toBe("128k");
    const t = buildInitialTimeline([{ id: "aaaaaaaa-0000-4000-8000-000000000001", position: 1, scene_title: "A", estimated_duration_seconds: 2, spoken_text: "", on_screen_text: "" }], "vertical");
    const r = evaluateChecks({ timeline: t, kind: "final", stats: { durationSeconds: 2, width: 1080, height: 1920, videoCodec: "h264", audioCodec: "aac", fps: 30, bitRate: 1e6, integratedLufs: -14, truePeakDb: -2, sizeBytes: 301 * 1024 ** 2 }, targetSeconds: null, scriptChanged: false, gaps: [] });
    const byId = Object.fromEntries(r.items.map((i) => [i.id, i.status]));
    expect(byId).toMatchObject({ reels_min: "fail", file_size: "fail" });
  });
});
