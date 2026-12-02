"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getWorkspaceContext } from "@/lib/auth/session";
import { dbErrorMessage } from "@/lib/db-errors";
import { captionStats } from "@/lib/publish/caption";
import { createClient } from "@/lib/supabase/server";
import { isValidTimeZone, zonedLocalToUtc } from "@/lib/time";
import type { ActionState } from "@/lib/types";
import { uuidSchema } from "@/lib/validation";
import { ClaudeAnalysisModel, DEFAULT_ANALYSIS_MODEL } from "@/server/analysis/ai/claude";
import { supabaseCreativeDb } from "@/server/creative/db";
import { generateCaptionSuggestions } from "@/server/creative/orchestrator";

async function workspaceTimeZone(workspaceId: string): Promise<string> {
  const supabase = await createClient();
  const { data } = await supabase.from("workspace_settings").select("timezone").eq("workspace_id", workspaceId).maybeSingle();
  return data?.timezone && isValidTimeZone(data.timezone) ? data.timezone : "UTC";
}

export async function createPost(fd: FormData): Promise<void> {
  await getWorkspaceContext();
  const projectId = uuidSchema.parse(fd.get("projectId"));
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_publish_post", { p_project_id: projectId });
  if (error || !data) redirect(`/video-studio/${projectId}/renders?error=${encodeURIComponent(dbErrorMessage(error, "Could not create the post."))}`);
  revalidatePath("/publish", "layout");
  redirect(`/publish/posts/${data}?created=1`);
}

export async function savePost(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await getWorkspaceContext();
  const parsed = z.object({
    id: uuidSchema,
    caption: z.string().max(2200, "At most 2200 characters"),
    share_to_feed: z.boolean(),
    ai_disclosure: z.boolean(),
    cover_mode: z.enum(["frame", "image"]),
    thumb_offset_ms: z.coerce.number().int().min(0).max(15 * 60 * 1000),
    cover_asset_id: z.union([uuidSchema, z.literal("")]),
  }).safeParse({
    id: fd.get("id"), caption: String(fd.get("caption") ?? ""), share_to_feed: fd.get("share_to_feed") === "on", ai_disclosure: fd.get("ai_disclosure") === "on",
    cover_mode: fd.get("cover_mode") ?? "frame", thumb_offset_ms: fd.get("thumb_offset_ms") ?? 0, cover_asset_id: String(fd.get("cover_asset_id") ?? ""),
  });
  if (!parsed.success) return { status: "error", fieldErrors: { caption: parsed.error.issues[0]?.message ?? "Invalid" } };
  const problems = captionStats(parsed.data.caption).problems;
  if (problems.length) return { status: "error", fieldErrors: { caption: problems[0]! } };
  const cover = parsed.data.cover_mode === "image" && parsed.data.cover_asset_id ? parsed.data.cover_asset_id : null;
  if (parsed.data.cover_mode === "image" && !cover) return { status: "error", fieldErrors: { cover_asset_id: "Choose a cover image or use a video frame" } };
  const supabase = await createClient();
  const { data: prev } = await supabase.from("publish_posts").select("status").eq("id", parsed.data.id).maybeSingle();
  const { error } = await supabase.rpc("update_publish_post", {
    p_post_id: parsed.data.id, p_caption: parsed.data.caption, p_share_to_feed: parsed.data.share_to_feed, p_ai_disclosure: parsed.data.ai_disclosure,
    p_thumb_offset_ms: parsed.data.thumb_offset_ms, p_cover_asset_id: cover,
  });
  if (error) return { status: "error", message: dbErrorMessage(error, "Could not save the post.") };
  revalidatePath("/publish", "layout");
  const reset = prev && ["scheduled", "pending_approval"].includes(prev.status);
  return { status: "success", message: reset ? "Saved. The post went back to draft — schedule or submit it again." : "Saved." };
}

const whenSchema = z.object({ id: uuidSchema, when: z.enum(["now", "later"]), at: z.string().max(20), key: z.string().regex(/^[0-9a-f-]{36}$/) });

async function resolveWhen(fd: FormData, workspaceId: string): Promise<{ ok: true; id: string; at: string | null; key: string } | { ok: false; state: ActionState }> {
  const parsed = whenSchema.safeParse({ id: fd.get("id"), when: fd.get("when"), at: String(fd.get("at") ?? ""), key: fd.get("key") ?? randomUUID() });
  if (!parsed.success) return { ok: false, state: { status: "error", message: "Invalid request." } };
  if (parsed.data.when === "now") return { ok: true, id: parsed.data.id, at: null, key: parsed.data.key };
  const tz = await workspaceTimeZone(workspaceId);
  const utc = zonedLocalToUtc(parsed.data.at, tz);
  if (!utc) return { ok: false, state: { status: "error", fieldErrors: { at: "Pick a date and time" } } };
  return { ok: true, id: parsed.data.id, at: utc.toISOString(), key: parsed.data.key };
}

export async function schedulePost(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await getWorkspaceContext();
  const w = await resolveWhen(fd, ctx.workspace.id);
  if (!w.ok) return w.state;
  const supabase = await createClient();
  const { error } = await supabase.rpc("schedule_publish_post", { p_post_id: w.id, p_scheduled_at: w.at, p_idempotency_key: `publish:${w.key}` });
  if (error) return { status: "error", message: dbErrorMessage(error, "Could not schedule the post.") };
  revalidatePath("/publish", "layout");
  redirect(`/publish/posts/${w.id}?scheduled=1`);
}

export async function submitPost(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await getWorkspaceContext();
  const w = await resolveWhen(fd, ctx.workspace.id);
  if (!w.ok) return w.state;
  const supabase = await createClient();
  const { error } = await supabase.rpc("submit_publish_post", { p_post_id: w.id, p_requested_at: w.at });
  if (error) return { status: "error", message: dbErrorMessage(error, "Could not submit the post.") };
  revalidatePath("/publish", "layout");
  redirect(`/publish/posts/${w.id}?submitted=1`);
}

export async function reviewPost(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await getWorkspaceContext();
  const id = uuidSchema.safeParse(fd.get("id"));
  const approve = fd.get("decision") === "approve";
  const reason = String(fd.get("reason") ?? "").trim().slice(0, 500);
  if (!id.success) return { status: "error", message: "Invalid request." };
  if (!approve && !reason) return { status: "error", fieldErrors: { reason: "Explain what should change" } };
  const supabase = await createClient();
  const { error } = await supabase.rpc("review_publish_post", { p_post_id: id.data, p_approve: approve, p_reason: approve ? null : reason });
  if (error) return { status: "error", message: dbErrorMessage(error) };
  revalidatePath("/publish", "layout");
  redirect(`/publish/posts/${id.data}?${approve ? "approved" : "rejected"}=1`);
}

export async function cancelPost(fd: FormData): Promise<void> {
  await getWorkspaceContext();
  const id = uuidSchema.parse(fd.get("id"));
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_publish_post", { p_post_id: id });
  if (error) redirect(`/publish/posts/${id}?error=${encodeURIComponent(dbErrorMessage(error))}`);
  revalidatePath("/publish", "layout");
  redirect(`/publish/posts/${id}?canceled=1`);
}

export async function setRequireApproval(fd: FormData): Promise<void> {
  const ctx = await getWorkspaceContext();
  const supabase = await createClient();
  await supabase.from("workspace_settings").update({ require_publish_approval: fd.get("value") === "true" }).eq("workspace_id", ctx.workspace.id);
  revalidatePath("/publish", "layout");
}

/** AI caption suggestions (decision D3). Returned to the editor; never posted automatically. */
export async function suggestCaptions(projectId: string, instructions: string): Promise<{ ok: true; captions: { text: string; rationale: string }[]; credits: number } | { ok: false; error: string }> {
  const ctx = await getWorkspaceContext();
  if (!uuidSchema.safeParse(projectId).success) return { ok: false, error: "Invalid video." };
  const key = process.env.ANTHROPIC_API_KEY;
  const effort = (["low", "medium", "high"] as const).find((e) => e === process.env.CREATIVE_EFFORT) ?? "medium";
  const model = key ? new ClaudeAnalysisModel(process.env.CREATIVE_MODEL ?? DEFAULT_ANALYSIS_MODEL, { apiKey: key, effort, fallbacks: process.env.ANTHROPIC_DISABLE_FALLBACKS !== "1" }) : null;
  const supabase = await createClient();
  const r = await generateCaptionSuggestions({ db: supabaseCreativeDb(supabase), model, workspaceId: ctx.workspace.id, userId: ctx.user.id }, { projectId, instructions: instructions.slice(0, 500) || undefined });
  if (!r.ok) return { ok: false, error: r.message };
  return { ok: true, captions: r.captions, credits: r.creditsCharged };
}
