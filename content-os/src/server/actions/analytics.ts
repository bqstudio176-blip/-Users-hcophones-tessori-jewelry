"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/auth/session";
import { dbErrorMessage } from "@/lib/db-errors";
import { createClient } from "@/lib/supabase/server";

export async function setPerformanceInScriptLab(fd: FormData): Promise<void> {
  const ctx = await getWorkspaceContext();
  const supabase = await createClient();
  await supabase.from("workspace_settings").update({ use_performance_in_script_lab: fd.get("value") === "true" }).eq("workspace_id", ctx.workspace.id);
  revalidatePath("/analytics", "layout");
}

export async function deleteAnalyticsData(fd: FormData): Promise<void> {
  const ctx = await getWorkspaceContext();
  if (fd.get("confirm") !== "on") redirect(`/analytics?error=${encodeURIComponent("Tick the confirmation box to delete analytics data.")}`);
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_analytics_data", { p_workspace_id: ctx.workspace.id });
  if (error) redirect(`/analytics?error=${encodeURIComponent(dbErrorMessage(error))}`);
  revalidatePath("/analytics", "layout");
  redirect("/analytics?deleted=1");
}
