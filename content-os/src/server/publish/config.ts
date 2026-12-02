/**
 * Instagram publishing facts, verified against Meta's developer docs on
 * 2026-11-28 (Content Publishing guide, IG User Media reference, Refresh
 * Access Token, Content Publishing Limit). Keep every Meta-specific value
 * here so a documentation change is a one-line edit.
 */
export const IG_DOCS_VERIFIED_AT = "2026-11-28";

export const IG_GRAPH = { host: "https://graph.instagram.com", version: "v27.0" } as const;
export const IG_PUBLISH_SCOPE = "instagram_business_content_publish";
export const IG_INSIGHTS_SCOPE = "instagram_business_manage_insights";
export const IG_SCOPES = ["instagram_business_basic", IG_PUBLISH_SCOPE, IG_INSIGHTS_SCOPE] as const;

/** Reel specifications (IG User Media reference → Reel Specifications). */
export const REELS_SPECS = {
  containers: ["mp4", "mov"],
  videoCodecs: ["h264", "hevc"],
  audioCodecs: ["aac"],
  maxAudioSampleRate: 48_000,
  minFps: 23,
  maxFps: 60,
  maxWidth: 1920,
  maxVideoBitrate: 25_000_000,
  minSeconds: 3,
  maxSeconds: 15 * 60,
  maxBytes: 300 * 1024 * 1024,
} as const;

/** Reels cover photo: JPEG, ≤ 8 MB, 9:16 recommended. */
export const COVER_SPECS = { maxBytes: 8 * 1024 * 1024, mime: "image/jpeg" } as const;

/** Caption: maximum 2200 characters, 30 hashtags and 20 @ tags. */
export { CAPTION_LIMITS } from "@/lib/publish/caption";

export const PUBLISH_TIMING = {
  scheduleMinMinutes: 10, // D4
  scheduleMaxDays: 60, // D4
  missedGraceMinutes: 120, // D6
  /** Meta: query a container's status once per minute, for no more than 5 minutes. */
  statusPollIntervalMs: 60_000,
  statusMaxPolls: 5,
  /** Containers not published within 24 hours expire. */
  containerTtlHours: 24,
  /** Meta cURLs the media from a public URL; signed Storage URLs live this long. */
  signedUrlSeconds: 2 * 60 * 60,
  /** Fallback when content_publishing_limit returns no config (docs show 50 and 100 in different places). */
  defaultQuotaTotal: 50,
} as const;
