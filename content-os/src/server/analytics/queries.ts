import "server-only";
import { isValidTimeZone } from "@/lib/time";
import { createClient } from "@/lib/supabase/server";

export interface AnalyticsAccount {
  username: string | null;
  status: string;
  can_read_insights: boolean;
  followers_count: number | null;
  analytics_synced_at: string | null;
  analytics_paused_reason: string | null;
}

export async function analyticsContext(workspaceId: string) {
  const supabase = await createClient();
  const [{ data: account }, { data: settings }] = await Promise.all([
    supabase.from("social_accounts").select("username, status, can_read_insights, followers_count, analytics_synced_at, analytics_paused_reason").eq("workspace_id", workspaceId).maybeSingle(),
    supabase.from("workspace_settings").select("timezone, use_performance_in_script_lab").eq("workspace_id", workspaceId).maybeSingle(),
  ]);
  const tz = settings?.timezone && isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
  return { supabase, account: account as AnalyticsAccount | null, tz, usePerformance: settings?.use_performance_in_script_lab !== false };
}

export const fmtInt = (v: number | null | undefined) => (v === null || v === undefined ? "—" : Math.round(v).toLocaleString("en-US"));
export const fmtPct = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(digits)}%`);
export const fmtSeconds = (ms: number | null | undefined) => (ms === null || ms === undefined ? "—" : `${(ms / 1000).toFixed(1)} s`);
