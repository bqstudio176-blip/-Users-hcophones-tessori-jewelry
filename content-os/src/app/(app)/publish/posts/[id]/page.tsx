import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/creative/action-form";
import { PostComposer } from "@/components/publish/post-composer";
import { AutoRefresh } from "@/components/video/auto-refresh";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Textarea } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/states";
import { getWorkspaceContext } from "@/lib/auth/session";
import { POST_STATUS } from "@/lib/publish/labels";
import { formatInZone, isValidTimeZone, utcToZonedLocal } from "@/lib/time";
import { createClient } from "@/lib/supabase/server";
import { uuidSchema } from "@/lib/validation";
import { cancelPost, reviewPost, schedulePost, submitPost } from "@/server/actions/publish";
import { signMediaUrls } from "@/server/media-urls";

export const metadata: Metadata = { title: "Post" };

const STEP_LABEL: Record<string, string> = { preflight: "Checks", quota: "Publishing limit", container: "Upload to Instagram", status: "Instagram processing", publish: "Publish", permalink: "Link", reconcile: "Reconcile", missed: "Missed", cancel: "Cancelled" };
const OUTCOME_TONE = { ok: "success", retry: "warning", error: "danger", info: "neutral" } as const;

function WhenFields({ defaultLocal, tz }: { defaultLocal: string; tz: string }) {
  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">When</legend>
      <label className="flex items-center gap-2 text-sm text-fg"><input type="radio" name="when" value="later" defaultChecked className="accent-[rgb(var(--color-accent))]" />At a scheduled time</label>
      <Field label={`Date and time (${tz})`} name="at"><Input name="at" type="datetime-local" defaultValue={defaultLocal} /></Field>
      <label className="flex items-center gap-2 text-sm text-fg"><input type="radio" name="when" value="now" className="accent-[rgb(var(--color-accent))]" />As soon as possible</label>
      <p className="text-xs text-fg-subtle">Between 10 minutes and 60 days ahead. If publishing can't start within 2 hours of the time, the post is marked missed rather than posted late.</p>
    </fieldset>
  );
}

export default async function PostPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await getWorkspaceContext();
  const { id } = await params;
  const sp = await searchParams;
  if (!uuidSchema.safeParse(id).success) notFound();
  const supabase = await createClient();
  const { data: p } = await supabase.from("publish_posts").select("*, video_projects(id, title), video_renders(output_path, duration_seconds, stats)").eq("id", id).maybeSingle();
  if (!p) notFound();
  const [{ data: attempts }, { data: settings }, { data: account }, { data: images }, { data: people }] = await Promise.all([
    supabase.from("publish_attempts").select("id, step, outcome, message, http_status, meta_code, created_at").eq("post_id", id).order("id", { ascending: false }).limit(100),
    supabase.from("workspace_settings").select("timezone, require_publish_approval").eq("workspace_id", ctx.workspace.id).maybeSingle(),
    supabase.from("social_accounts").select("username, status, can_publish").eq("workspace_id", ctx.workspace.id).maybeSingle(),
    supabase.from("media_assets").select("id, title, thumbnail_path").eq("workspace_id", ctx.workspace.id).eq("kind", "image").eq("status", "ready").order("created_at", { ascending: false }).limit(60),
    supabase.from("profiles").select("id, full_name, email").in("id", [p.created_by, p.submitted_by, p.approved_by].filter(Boolean) as string[]),
  ]);
  const tz = settings?.timezone && isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
  const { data: tracked } = p.status === "published" ? await supabase.from("tracked_media").select("id").eq("publish_post_id", id).maybeSingle() : { data: null };
  const project = (Array.isArray(p.video_projects) ? p.video_projects[0] : p.video_projects) as { id: string; title: string } | null;
  const render = (Array.isArray(p.video_renders) ? p.video_renders[0] : p.video_renders) as { output_path: string | null; duration_seconds: number } | null;
  const urls = await signMediaUrls([render?.output_path, ...(images ?? []).map((i) => i.thumbnail_path)]);
  const isAdmin = ctx.role === "owner" || ctx.role === "admin";
  const canSkipApproval = isAdmin || !settings?.require_publish_approval;
  const editable = ["draft", "pending_approval", "scheduled", "failed", "missed"].includes(p.status);
  const schedulable = ["draft", "failed", "missed"].includes(p.status);
  const who = (uid: string | null) => (people ?? []).find((x) => x.id === uid)?.full_name || (people ?? []).find((x) => x.id === uid)?.email || "a member";
  const defaultLocal = utcToZonedLocal(new Date(Date.now() + 60 * 60_000), tz);
  const canPublish = account?.status === "connected" && account.can_publish;
  const st = POST_STATUS[p.status] ?? { label: p.status, tone: "neutral" as const };

  return (
    <>
      <AutoRefresh active={p.status === "publishing"} intervalMs={4000} />
      <PageHeader title={project?.title ?? "Post"} description={<><Link href="/publish" className="text-accent">Publish</Link> · Reel for @{account?.username ?? "your account"}{project && <> · <Link href={`/video-studio/${project.id}/renders`} className="text-accent">video</Link></>}</>} actions={<Badge tone={st.tone}>{st.label}</Badge>} />
      {sp.created && <Alert tone="success" className="mb-4">Post created from the ready render. Write the caption, choose a cover, then schedule it.</Alert>}
      {sp.scheduled && <Alert tone="success" className="mb-4">{p.scheduled_at ? "Scheduled." : "Queued — publishing starts within moments."}</Alert>}
      {sp.submitted && <Alert tone="success" className="mb-4">Submitted for approval.</Alert>}
      {sp.approved && <Alert tone="success" className="mb-4">Approved and scheduled.</Alert>}
      {sp.rejected && <Alert tone="info" className="mb-4">Sent back to draft with your feedback.</Alert>}
      {sp.canceled && <Alert tone="info" className="mb-4">Post cancelled.</Alert>}
      {sp.error && <Alert tone="danger" className="mb-4">{sp.error}</Alert>}
      {p.status === "draft" && p.rejected_reason && <Alert tone="warning" className="mb-4" title="Changes requested">{p.rejected_reason}</Alert>}
      {(p.status === "failed" || p.status === "missed") && p.error && <Alert tone="danger" className="mb-4" title={p.status === "missed" ? "Missed" : "Publishing failed"}>{p.error} You can edit and schedule it again.</Alert>}
      {p.status === "published" && (
        <Alert tone="success" className="mb-4" title="Published">
          {p.permalink ? <a href={p.permalink} target="_blank" rel="noopener noreferrer" className="underline">View on Instagram</a> : "Published to Instagram (link not available yet)."}
          {tracked && <> · <Link href={`/analytics/posts/${tracked.id}`} className="underline">See analytics</Link></>}
          {p.published_at && <> · {formatInZone(p.published_at, tz)}</>}
        </Alert>
      )}
      {!canPublish && editable && <Alert tone="warning" className="mb-4">Instagram is not ready to publish. <Link href="/settings/connections" className="underline">Check the connection</Link>.</Alert>}

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card>
          <CardContent className="pt-4">
            <PostComposer
              post={{ id: p.id, caption: p.caption, share_to_feed: p.share_to_feed, ai_disclosure: p.ai_disclosure, thumb_offset_ms: p.thumb_offset_ms, cover_asset_id: p.cover_asset_id }}
              videoUrl={render?.output_path ? (urls[render.output_path] ?? null) : null}
              durationSeconds={Number(render?.duration_seconds ?? 0)}
              coverImages={(images ?? []).map((i) => ({ id: i.id, title: i.title, thumbUrl: i.thumbnail_path ? (urls[i.thumbnail_path] ?? null) : null }))}
              projectId={project?.id ?? p.project_id}
              editable={editable}
            />
            {p.status === "scheduled" && <p className="mt-3 text-xs text-fg-subtle">Saving changes to a scheduled post returns it to draft so nothing approved changes silently.</p>}
          </CardContent>
        </Card>

        <aside className="space-y-4">
          {schedulable && (
            <Card>
              <CardHeader><CardTitle>{canSkipApproval ? "Schedule" : "Submit for approval"}</CardTitle><CardDescription>{canSkipApproval ? "Save the post first; scheduling uses the saved caption and cover." : "An owner or admin reviews the saved post and its requested time."}</CardDescription></CardHeader>
              <CardContent>
                <ActionForm action={canSkipApproval ? schedulePost : submitPost} submitLabel={canSkipApproval ? "Schedule post" : "Submit for approval"} pendingLabel="Saving…" className="space-y-3">
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="key" value={randomUUID()} />
                  <WhenFields defaultLocal={defaultLocal} tz={tz} />
                </ActionForm>
              </CardContent>
            </Card>
          )}

          {p.status === "pending_approval" && (
            <Card>
              <CardHeader><CardTitle>Approval</CardTitle><CardDescription>Submitted by {who(p.submitted_by)}{p.submitted_at ? ` · ${formatInZone(p.submitted_at, tz)}` : ""}. Requested: {p.requested_at ? formatInZone(p.requested_at, tz) : "as soon as possible"}.</CardDescription></CardHeader>
              <CardContent className="space-y-3">
                {isAdmin ? (
                  <>
                    <ActionForm action={reviewPost} submitLabel="Approve and schedule" pendingLabel="Approving…" className="space-y-2">
                      <input type="hidden" name="id" value={p.id} /><input type="hidden" name="decision" value="approve" />
                      <p className="text-xs text-fg-subtle">A requested time that has already passed publishes as soon as possible.</p>
                    </ActionForm>
                    <ActionForm action={reviewPost} submitLabel="Request changes" pendingLabel="Sending…" variant="outline" className="space-y-2 border-t border-line pt-3">
                      <input type="hidden" name="id" value={p.id} /><input type="hidden" name="decision" value="reject" />
                      <Field label="What should change?" name="reason"><Textarea name="reason" maxLength={500} className="min-h-16" /></Field>
                    </ActionForm>
                  </>
                ) : <p className="text-sm text-fg-muted">Waiting for an owner or admin.</p>}
              </CardContent>
            </Card>
          )}

          {(p.status === "scheduled" || p.status === "publishing") && (
            <Card>
              <CardHeader><CardTitle>{p.status === "publishing" ? "Publishing now" : "Scheduled"}</CardTitle><CardDescription>{p.scheduled_at ? formatInZone(p.scheduled_at, tz) : "As soon as possible"}{p.approved_by ? ` · approved by ${who(p.approved_by)}` : ""}</CardDescription></CardHeader>
              <CardContent className="text-sm text-fg-muted">
                {p.status === "publishing" ? "Instagram is receiving and processing the video. This page updates automatically; publishing can no longer be cancelled." : "You can cancel until publishing starts."}
              </CardContent>
            </Card>
          )}

          {["draft", "pending_approval", "scheduled", "failed", "missed"].includes(p.status) && (
            <form action={cancelPost}><input type="hidden" name="id" value={p.id} /><Button type="submit" size="sm" variant="ghost" className="text-danger">Cancel post</Button></form>
          )}

          <Card>
            <CardHeader><CardTitle>Activity</CardTitle><CardDescription>Every step reported by Instagram.</CardDescription></CardHeader>
            <CardContent>
              {(attempts ?? []).length === 0 ? <p className="text-sm text-fg-muted">Nothing yet.</p> : (
                <ol className="space-y-2">
                  {(attempts ?? []).map((a) => (
                    <li key={a.id} className="text-xs">
                      <div className="flex items-center gap-1.5"><Badge tone={OUTCOME_TONE[a.outcome as keyof typeof OUTCOME_TONE]}>{STEP_LABEL[a.step] ?? a.step}</Badge><span className="text-fg-subtle">{formatInZone(a.created_at, tz, { dateStyle: "short", timeStyle: "medium" })}</span></div>
                      <p className="mt-0.5 text-fg-muted">{a.message}{a.meta_code ? ` (code ${a.meta_code})` : ""}</p>
                    </li>
                  ))}
                </ol>
              )}
              <p className="mt-3 text-xs text-fg-subtle">Created by {who(p.created_by)} · {formatInZone(p.created_at, tz)}</p>
            </CardContent>
          </Card>
        </aside>
      </div>
    </>
  );
}
