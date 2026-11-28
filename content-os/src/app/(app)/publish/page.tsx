import type { Metadata } from "next";
import Link from "next/link";
import { AutoRefresh } from "@/components/video/auto-refresh";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, PageHeader } from "@/components/ui/states";
import { getWorkspaceContext } from "@/lib/auth/session";
import { POST_STATUS } from "@/lib/publish/labels";
import { formatInZone, isValidTimeZone } from "@/lib/time";
import { createClient } from "@/lib/supabase/server";
import { createPost, setRequireApproval } from "@/server/actions/publish";

export const metadata: Metadata = { title: "Publish" };

type PostRow = { id: string; status: string; caption: string; scheduled_at: string | null; published_at: string | null; created_at: string; permalink: string | null; error: string | null; video_projects: { title: string } | { title: string }[] | null };
const titleOf = (p: PostRow) => (Array.isArray(p.video_projects) ? p.video_projects[0]?.title : p.video_projects?.title) ?? "Video";

export default async function PublishPage() {
  const ctx = await getWorkspaceContext();
  const isAdmin = ctx.role === "owner" || ctx.role === "admin";
  const supabase = await createClient();
  const [{ data: account }, { data: settings }, { data: posts }, { data: ready }] = await Promise.all([
    supabase.from("social_accounts").select("username, status, can_publish, publish_quota_used, publish_quota_total, publish_quota_checked_at, last_error").eq("workspace_id", ctx.workspace.id).maybeSingle(),
    supabase.from("workspace_settings").select("timezone, require_publish_approval").eq("workspace_id", ctx.workspace.id).maybeSingle(),
    supabase.from("publish_posts").select("id, status, caption, scheduled_at, published_at, created_at, permalink, error, video_projects(title)").eq("workspace_id", ctx.workspace.id).order("updated_at", { ascending: false }).limit(200),
    supabase.from("video_projects").select("id, title, ready_at, publish_posts(id, status)").eq("workspace_id", ctx.workspace.id).eq("status", "ready").order("ready_at", { ascending: false }).limit(50),
  ]);
  const tz = settings?.timezone && isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
  const list = (posts ?? []) as PostRow[];
  const pending = list.filter((p) => p.status === "pending_approval");
  const upcoming = list.filter((p) => p.status === "scheduled" || p.status === "publishing").sort((a, b) => (a.scheduled_at ?? "").localeCompare(b.scheduled_at ?? ""));
  const drafts = list.filter((p) => p.status === "draft");
  const recent = list.filter((p) => ["published", "failed", "missed", "canceled"].includes(p.status)).slice(0, 20);
  const readyToPost = (ready ?? []).filter((v) => !((v.publish_posts ?? []) as { status: string }[]).some((p) => p.status !== "canceled"));
  const canPublish = account?.status === "connected" && account.can_publish;
  const overdue = upcoming.filter((p) => p.status === "scheduled" && p.scheduled_at && new Date(p.scheduled_at).getTime() < Date.now() - 5 * 60_000);

  const Row = ({ p, when }: { p: PostRow; when?: string }) => (
    <li>
      <Link href={`/publish/posts/${p.id}`} className="flex items-center gap-3 rounded-lg border border-line bg-surface p-3 hover:border-accent/50">
        <Badge tone={POST_STATUS[p.status]?.tone}>{POST_STATUS[p.status]?.label ?? p.status}</Badge>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-fg">{titleOf(p)}</span>
          <span className="block truncate text-xs text-fg-subtle">{p.caption || "No caption yet"}</span>
        </span>
        {when && <span className="shrink-0 text-xs tabular-nums text-fg-muted">{when}</span>}
      </Link>
    </li>
  );

  return (
    <>
      <AutoRefresh active={list.some((p) => p.status === "publishing")} intervalMs={5000} />
      <PageHeader title="Publish" description="Publish ready videos to your Instagram account as Reels — now or on a schedule. Nothing is posted without an explicit action." />
      {!account && <Alert tone="warning" className="mb-4">No Instagram account is connected. <Link href="/settings/connections" className="underline">Connect one</Link> to publish.</Alert>}
      {account && !canPublish && <Alert tone="warning" className="mb-4">{account.status !== "connected" ? `The Instagram connection is ${account.status}.` : "Publishing permission is missing."} <Link href="/settings/connections" className="underline">Reconnect Instagram</Link> to publish.</Alert>}
      {overdue.length > 0 && <Alert tone="warning" className="mb-4">{overdue.length} scheduled post(s) are past their time and have not started — the publishing worker may be offline. Posts more than 2 hours late are marked missed instead of being posted late.</Alert>}

      <div className="grid gap-6 xl:grid-cols-[1fr_20rem]">
        <div className="space-y-6">
          {readyToPost.length > 0 && (
            <section aria-label="Ready to post">
              <h2 className="mb-2 text-sm font-semibold text-fg">Ready videos without a post</h2>
              <ul className="grid gap-2 md:grid-cols-2">
                {readyToPost.map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface p-3">
                    <span className="truncate text-sm text-fg">{v.title}</span>
                    <form action={createPost}><input type="hidden" name="projectId" value={v.id} /><Button type="submit" size="sm">Create post</Button></form>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {pending.length > 0 && <section aria-label="Pending approval"><h2 className="mb-2 text-sm font-semibold text-fg">Waiting for approval {isAdmin && <span className="font-normal text-fg-subtle">— review them</span>}</h2><ul className="space-y-2">{pending.map((p) => <Row key={p.id} p={p} />)}</ul></section>}
          <section aria-label="Upcoming">
            <h2 className="mb-2 text-sm font-semibold text-fg">Upcoming</h2>
            {upcoming.length === 0 ? <p className="text-sm text-fg-muted">Nothing scheduled.</p> : <ul className="space-y-2">{upcoming.map((p) => <Row key={p.id} p={p} when={p.scheduled_at ? formatInZone(p.scheduled_at, tz) : "As soon as possible"} />)}</ul>}
          </section>
          {drafts.length > 0 && <section aria-label="Drafts"><h2 className="mb-2 text-sm font-semibold text-fg">Drafts</h2><ul className="space-y-2">{drafts.map((p) => <Row key={p.id} p={p} />)}</ul></section>}
          <section aria-label="Recent">
            <h2 className="mb-2 text-sm font-semibold text-fg">Recent</h2>
            {recent.length === 0 ? <EmptyState title="No posts yet" description="Mark a final render as ready in Video Studio, then create a post here." action={<Link href="/video-studio" className={buttonClasses("outline", "sm")}>Open Video Studio</Link>} /> : <ul className="space-y-2">{recent.map((p) => <Row key={p.id} p={p} when={p.published_at ? formatInZone(p.published_at, tz) : undefined} />)}</ul>}
          </section>
        </div>

        <aside className="space-y-4">
          <Card>
            <CardHeader><CardTitle>Instagram</CardTitle><CardDescription>{account ? `@${account.username ?? "account"}` : "Not connected"}</CardDescription></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p><Badge tone={canPublish ? "success" : "warning"}>{canPublish ? "Can publish" : "Cannot publish"}</Badge></p>
              {account?.publish_quota_total ? <p className="text-fg-muted">Publishing limit: {account.publish_quota_used ?? 0} of {account.publish_quota_total} posts in the last 24 h <span className="block text-xs text-fg-subtle">Reported by Instagram{account.publish_quota_checked_at ? ` at ${formatInZone(account.publish_quota_checked_at, tz)}` : ""}.</span></p> : <p className="text-xs text-fg-subtle">The publishing limit is checked before each post.</p>}
              {account?.last_error && <p className="text-xs text-danger">{account.last_error}</p>}
              <Link href="/settings/connections" className="text-xs text-accent">Manage connection</Link>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Approval</CardTitle><CardDescription>{settings?.require_publish_approval ? "Members submit posts; owners and admins approve them." : "Any member can schedule and publish."}</CardDescription></CardHeader>
            <CardContent>
              {isAdmin ? (
                <form action={setRequireApproval}><input type="hidden" name="value" value={settings?.require_publish_approval ? "false" : "true"} /><Button type="submit" size="sm" variant="outline">{settings?.require_publish_approval ? "Turn approval off" : "Require approval"}</Button></form>
              ) : <p className="text-xs text-fg-subtle">Only owners and admins can change this.</p>}
              <p className="mt-2 text-xs text-fg-subtle">Times are shown in the workspace timezone ({tz}).</p>
            </CardContent>
          </Card>
        </aside>
      </div>
    </>
  );
}
