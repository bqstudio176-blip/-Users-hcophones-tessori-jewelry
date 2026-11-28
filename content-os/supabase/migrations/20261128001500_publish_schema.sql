-- =============================================================================
-- Content OS — Phase 5 — Migration 1500: Publish (Instagram Reels)
--
-- Posts are created from Video Studio projects that are "ready to publish"
-- and lock that exact final render. Publishing runs on the worker from a
-- Postgres queue (publish_jobs); every step is logged in publish_attempts.
-- Nothing is ever published without an explicit schedule/approve action.
-- =============================================================================

create type public.publish_status as enum
  ('draft', 'pending_approval', 'scheduled', 'publishing', 'published', 'failed', 'canceled', 'missed');
create type public.publish_job_kind as enum ('publish', 'token_refresh');

-- Caption suggestions agent (D3): 1 credit per batch, charged on validated output.
insert into public.ai_agent_pricing (agent, credits, description)
values ('caption', 1, 'Batch of 3 Instagram caption suggestions')
on conflict (agent) do nothing;

-- ---------------------------------------------------------------------------
-- Settings and account capabilities
-- ---------------------------------------------------------------------------
alter table public.workspace_settings
  add column require_publish_approval boolean not null default true;   -- D1

alter table public.social_accounts
  add column can_publish boolean generated always as ('instagram_business_content_publish' = any (scopes)) stored,
  add column token_refreshed_at timestamptz,
  add column publish_quota_used integer,
  add column publish_quota_total integer,
  add column publish_quota_checked_at timestamptz;

-- Single source of truth for Publish limits (verified against Meta docs, 2026-11-28).
create or replace function public.publish_limits()
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'caption_max_chars', 2200,
    'caption_max_hashtags', 30,
    'caption_max_mentions', 20,
    'schedule_min_minutes', 10,       -- D4
    'schedule_max_days', 60,          -- D4
    'missed_grace_minutes', 120,      -- D6
    'max_open_posts', 200
  )
$$;

create or replace function public.caption_problems(p_caption text)
returns text[] language sql immutable set search_path = '' as $$
  select array_remove(array[
    case when char_length(coalesce(p_caption, '')) > 2200 then 'caption is longer than 2200 characters' end,
    case when (select count(*) from regexp_matches(coalesce(p_caption, ''), '#[^\s#@]+', 'g')) > 30 then 'caption has more than 30 hashtags' end,
    case when (select count(*) from regexp_matches(coalesce(p_caption, ''), '@[A-Za-z0-9._]+', 'g')) > 20 then 'caption has more than 20 @mentions' end
  ], null)
$$;

-- ---------------------------------------------------------------------------
-- Posts
-- ---------------------------------------------------------------------------
create table public.publish_posts (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  project_id         uuid not null references public.video_projects (id) on delete cascade,
  render_id          uuid not null references public.video_renders (id),   -- NO ACTION: lets a project delete cascade posts and renders together
  social_account_id  uuid references public.social_accounts (id) on delete set null,
  caption            text not null default '' check (char_length(caption) <= 2200),
  share_to_feed      boolean not null default true,
  ai_disclosure      boolean not null default false,           -- Meta's is_ai_generated label
  thumb_offset_ms    integer not null default 0 check (thumb_offset_ms >= 0),
  cover_asset_id     uuid references public.media_assets (id) on delete restrict,
  status             public.publish_status not null default 'draft',
  scheduled_at       timestamptz,                              -- null = as soon as possible
  requested_at       timestamptz,                              -- time requested when submitted for approval
  submitted_by       uuid references public.profiles (id) on delete set null,
  submitted_at       timestamptz,
  approved_by        uuid references public.profiles (id) on delete set null,
  approved_at        timestamptz,
  rejected_reason    text check (rejected_reason is null or char_length(rejected_reason) <= 500),
  container_id       text check (container_id is null or container_id ~ '^[0-9]{1,40}$'),
  container_created_at timestamptz,
  media_id           text check (media_id is null or media_id ~ '^[0-9]{1,40}$'),
  permalink          text check (permalink is null or permalink ~ '^https://(www\.)?instagram\.com/'),
  published_at       timestamptz,
  error              text check (error is null or char_length(error) <= 1000),
  caption_hash       text,
  created_by         uuid references public.profiles (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index publish_posts_ws_idx on public.publish_posts (workspace_id, coalesce(scheduled_at, created_at) desc);
create index publish_posts_project_idx on public.publish_posts (project_id);
create unique index publish_posts_media_idx on public.publish_posts (media_id) where media_id is not null;
create trigger publish_posts_set_updated_at before update on public.publish_posts
  for each row execute function public.set_updated_at();

create table public.publish_attempts (
  id           bigint generated always as identity primary key,
  post_id      uuid not null references public.publish_posts (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  step         text not null check (step in ('preflight', 'quota', 'container', 'status', 'publish', 'permalink', 'reconcile', 'missed', 'cancel')),
  outcome      text not null check (outcome in ('ok', 'retry', 'error', 'info')),
  http_status  integer,
  meta_code    text check (meta_code is null or char_length(meta_code) <= 40),
  message      text not null check (char_length(message) <= 1000),
  data         jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);
create index publish_attempts_post_idx on public.publish_attempts (post_id, id);

create table public.publish_jobs (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  kind              public.publish_job_kind not null,
  post_id           uuid references public.publish_posts (id) on delete cascade,
  social_account_id uuid references public.social_accounts (id) on delete cascade,
  status            public.analysis_job_status not null default 'queued',
  attempts          integer not null default 0 check (attempts >= 0),
  max_attempts      integer not null default 3 check (max_attempts between 1 and 10),
  run_after         timestamptz not null default now(),
  locked_by         text,
  locked_at         timestamptz,
  heartbeat_at      timestamptz,
  last_error        text check (last_error is null or char_length(last_error) <= 2000),
  idempotency_key   text check (idempotency_key is null or char_length(idempotency_key) <= 128),
  created_at        timestamptz not null default now(),
  finished_at       timestamptz,
  constraint publish_jobs_target check (
    (kind = 'publish' and post_id is not null) or (kind = 'token_refresh' and social_account_id is not null))
);
create index publish_jobs_claim_idx on public.publish_jobs (status, run_after) where status in ('queued', 'running');
create unique index publish_jobs_idempotency_idx on public.publish_jobs (workspace_id, idempotency_key) where idempotency_key is not null;
create unique index publish_jobs_one_active_post_idx on public.publish_jobs (post_id) where status in ('queued', 'running') and kind = 'publish';
create unique index publish_jobs_one_active_refresh_idx on public.publish_jobs (social_account_id) where status in ('queued', 'running') and kind = 'token_refresh';

-- Scope: render/project/account/cover must all be in the post's workspace,
-- and the render must belong to the project.
create or replace function public.publish_posts_check_scope()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.video_projects p where p.id = new.project_id and p.workspace_id = new.workspace_id)
     or not exists (select 1 from public.video_renders r where r.id = new.render_id and r.project_id = new.project_id and r.workspace_id = new.workspace_id)
     or (new.social_account_id is not null and not exists (select 1 from public.social_accounts a where a.id = new.social_account_id and a.workspace_id = new.workspace_id))
     or (new.cover_asset_id is not null and not exists (select 1 from public.media_assets m where m.id = new.cover_asset_id and m.workspace_id = new.workspace_id and m.kind = 'image')) then
    raise exception 'post references data outside its workspace' using errcode = '42501';
  end if;
  return new;
end; $$;
create trigger publish_posts_check_scope before insert or update on public.publish_posts
  for each row execute function public.publish_posts_check_scope();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function public._publish_log(p_post uuid, p_ws uuid, p_step text, p_outcome text, p_message text, p_data jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.publish_attempts (post_id, workspace_id, step, outcome, message, data)
  values (p_post, p_ws, p_step, p_outcome, left(p_message, 1000), coalesce(p_data, '{}'::jsonb));
$$;

create or replace function public._publish_can_skip_approval(p_ws uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.has_workspace_role(p_ws, array['owner','admin']::public.workspace_role[])
      or not coalesce((select require_publish_approval from public.workspace_settings where workspace_id = p_ws), true)
$$;

create or replace function public._publish_check_window(p_at timestamptz)
returns void language plpgsql stable set search_path = '' as $$
declare
  l jsonb := public.publish_limits();
begin
  if p_at is null then return; end if;
  -- One minute of slack for the time spent submitting the form.
  if p_at < now() + make_interval(mins => (l ->> 'schedule_min_minutes')::int - 1) then
    raise exception 'schedule at least % minutes ahead, or publish now', l ->> 'schedule_min_minutes' using errcode = '22023';
  end if;
  if p_at > now() + make_interval(days => (l ->> 'schedule_max_days')::int) then
    raise exception 'posts can be scheduled up to % days ahead', l ->> 'schedule_max_days' using errcode = '22023';
  end if;
end; $$;

create or replace function public._publish_check_ready(v_post public.publish_posts)
returns void language plpgsql stable security definer set search_path = '' as $$
declare
  v_acc public.social_accounts;
  v_problems text[];
begin
  v_problems := public.caption_problems(v_post.caption);
  if cardinality(v_problems) > 0 then
    raise exception '%', v_problems[1] using errcode = '22023';
  end if;
  select * into v_acc from public.social_accounts where workspace_id = v_post.workspace_id;
  if not found or v_acc.status <> 'connected' then
    raise exception 'connect an Instagram account before publishing' using errcode = '22023';
  end if;
  if not v_acc.can_publish then
    raise exception 'reconnect Instagram to grant publishing permission' using errcode = '22023';
  end if;
  if not exists (select 1 from public.video_renders r where r.id = v_post.render_id and r.kind = 'final' and r.status = 'completed' and r.output_path is not null) then
    raise exception 'the render for this post is not available' using errcode = '22023';
  end if;
end; $$;

-- Queues the publish job for a post that is now scheduled.
create or replace function public._publish_enqueue(v_post public.publish_posts, p_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.publish_jobs set status = 'canceled', finished_at = now()
  where post_id = v_post.id and kind = 'publish' and status = 'queued';
  insert into public.publish_jobs (workspace_id, kind, post_id, run_after, idempotency_key)
  values (v_post.workspace_id, 'publish', v_post.id, coalesce(v_post.scheduled_at, now()), p_key);
end; $$;

-- ---------------------------------------------------------------------------
-- User RPCs
-- ---------------------------------------------------------------------------
create or replace function public.create_publish_post(p_project_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_p public.video_projects;
  v_id uuid;
  v_open integer;
begin
  select * into v_p from public.video_projects where id = p_project_id;
  if not found or v_user is null or not public.is_workspace_member(v_p.workspace_id) then
    raise exception 'video not found' using errcode = 'P0002';
  end if;
  if v_p.status <> 'ready' or v_p.ready_render_id is null then
    raise exception 'mark the video ready to publish in Video Studio first' using errcode = '22023';
  end if;
  select count(*) into v_open from public.publish_posts where workspace_id = v_p.workspace_id and status in ('draft', 'pending_approval', 'scheduled', 'publishing');
  if v_open >= (public.publish_limits() ->> 'max_open_posts')::int then
    raise exception 'too many open posts in this workspace' using errcode = '54000';
  end if;
  insert into public.publish_posts (workspace_id, project_id, render_id, social_account_id, created_by)
  values (v_p.workspace_id, v_p.id, v_p.ready_render_id, (select id from public.social_accounts where workspace_id = v_p.workspace_id), v_user)
  returning id into v_id;
  perform public.log_audit_event(v_p.workspace_id, 'publish.post_created', 'publish_post', v_id::text, jsonb_build_object('project_id', v_p.id, 'render_id', v_p.ready_render_id));
  return v_id;
end; $$;

-- Edits are allowed before publishing starts. Editing a scheduled or
-- submitted post returns it to draft (the schedule is cancelled) so nothing
-- that was approved can change silently.
create or replace function public.update_publish_post(
  p_post_id uuid, p_caption text, p_share_to_feed boolean, p_ai_disclosure boolean, p_thumb_offset_ms integer, p_cover_asset_id uuid
)
returns public.publish_status language plpgsql security definer set search_path = '' as $$
declare
  v public.publish_posts;
  v_problems text[];
  v_dur numeric;
begin
  select * into v from public.publish_posts where id = p_post_id for update;
  if not found or not public.is_workspace_member(v.workspace_id) then
    raise exception 'post not found' using errcode = 'P0002';
  end if;
  if v.status not in ('draft', 'pending_approval', 'scheduled', 'failed', 'missed') then
    raise exception 'this post can no longer be edited' using errcode = '22023';
  end if;
  v_problems := public.caption_problems(p_caption);
  if cardinality(v_problems) > 0 then
    raise exception '%', v_problems[1] using errcode = '22023';
  end if;
  select duration_seconds into v_dur from public.video_renders where id = v.render_id;
  if p_thumb_offset_ms < 0 or p_thumb_offset_ms > v_dur * 1000 then
    raise exception 'cover frame must be within the video' using errcode = '22023';
  end if;
  update public.publish_jobs set status = 'canceled', finished_at = now() where post_id = p_post_id and status = 'queued';
  update public.publish_posts
  set caption = coalesce(p_caption, ''), share_to_feed = coalesce(p_share_to_feed, true), ai_disclosure = coalesce(p_ai_disclosure, false),
      thumb_offset_ms = p_thumb_offset_ms, cover_asset_id = p_cover_asset_id,
      status = 'draft', scheduled_at = null, approved_by = null, approved_at = null, error = null,
      container_id = case when v.status in ('failed', 'missed') then null else container_id end
  where id = p_post_id;
  if v.status in ('pending_approval', 'scheduled') then
    perform public._publish_log(p_post_id, v.workspace_id, 'cancel', 'info', 'Edited: returned to draft and the previous schedule/approval was cleared');
  end if;
  return 'draft';
end; $$;

-- Schedules directly (owner/admin, or when approval is not required).
create or replace function public.schedule_publish_post(p_post_id uuid, p_scheduled_at timestamptz, p_idempotency_key text default null)
returns public.publish_status language plpgsql security definer set search_path = '' as $$
declare
  v public.publish_posts;
begin
  select * into v from public.publish_posts where id = p_post_id for update;
  if not found or not public.is_workspace_member(v.workspace_id) then
    raise exception 'post not found' using errcode = 'P0002';
  end if;
  if p_idempotency_key is not null and exists (select 1 from public.publish_jobs where workspace_id = v.workspace_id and idempotency_key = p_idempotency_key) then
    return v.status;
  end if;
  if v.status not in ('draft', 'failed', 'missed') then
    raise exception 'only draft, failed or missed posts can be scheduled' using errcode = '22023';
  end if;
  if not public._publish_can_skip_approval(v.workspace_id) then
    raise exception 'this workspace requires approval: submit the post for approval' using errcode = '42501';
  end if;
  perform public._publish_check_window(p_scheduled_at);
  perform public._publish_check_ready(v);
  update public.publish_posts
  set status = 'scheduled', scheduled_at = p_scheduled_at, approved_by = auth.uid(), approved_at = now(), error = null, rejected_reason = null,
      social_account_id = (select id from public.social_accounts where workspace_id = v.workspace_id)
  where id = p_post_id returning * into v;
  perform public._publish_enqueue(v, p_idempotency_key);
  perform public._publish_log(p_post_id, v.workspace_id, 'preflight', 'info', case when p_scheduled_at is null then 'Queued to publish now' else 'Scheduled' end,
    jsonb_build_object('scheduled_at', p_scheduled_at));
  perform public.log_audit_event(v.workspace_id, 'publish.scheduled', 'publish_post', p_post_id::text, jsonb_build_object('scheduled_at', p_scheduled_at));
  return 'scheduled';
end; $$;

create or replace function public.submit_publish_post(p_post_id uuid, p_requested_at timestamptz)
returns public.publish_status language plpgsql security definer set search_path = '' as $$
declare
  v public.publish_posts;
begin
  select * into v from public.publish_posts where id = p_post_id for update;
  if not found or not public.is_workspace_member(v.workspace_id) then
    raise exception 'post not found' using errcode = 'P0002';
  end if;
  if v.status not in ('draft', 'failed', 'missed') then
    raise exception 'only draft, failed or missed posts can be submitted' using errcode = '22023';
  end if;
  perform public._publish_check_window(p_requested_at);
  perform public._publish_check_ready(v);
  update public.publish_posts
  set status = 'pending_approval', requested_at = p_requested_at, submitted_by = auth.uid(), submitted_at = now(), rejected_reason = null, error = null
  where id = p_post_id;
  perform public.log_audit_event(v.workspace_id, 'publish.submitted', 'publish_post', p_post_id::text, jsonb_build_object('requested_at', p_requested_at));
  return 'pending_approval';
end; $$;

create or replace function public.review_publish_post(p_post_id uuid, p_approve boolean, p_reason text default null)
returns public.publish_status language plpgsql security definer set search_path = '' as $$
declare
  v public.publish_posts;
  v_at timestamptz;
begin
  select * into v from public.publish_posts where id = p_post_id for update;
  if not found or not public.is_workspace_member(v.workspace_id) then
    raise exception 'post not found' using errcode = 'P0002';
  end if;
  if not public.has_workspace_role(v.workspace_id, array['owner','admin']::public.workspace_role[]) then
    raise exception 'only owners and admins can review posts' using errcode = '42501';
  end if;
  if v.status <> 'pending_approval' then
    raise exception 'this post is not waiting for approval' using errcode = '22023';
  end if;
  if not p_approve then
    if coalesce(btrim(p_reason), '') = '' then
      raise exception 'give a reason for the rejection' using errcode = '22023';
    end if;
    update public.publish_posts set status = 'draft', rejected_reason = left(p_reason, 500) where id = p_post_id;
    perform public.log_audit_event(v.workspace_id, 'publish.rejected', 'publish_post', p_post_id::text, jsonb_build_object('reason', left(p_reason, 200)));
    return 'draft';
  end if;
  perform public._publish_check_ready(v);
  -- A requested time that is already too close or past publishes as soon as possible.
  v_at := case when v.requested_at is null or v.requested_at < now() + interval '1 minute' then null else v.requested_at end;
  update public.publish_posts
  set status = 'scheduled', scheduled_at = v_at, approved_by = auth.uid(), approved_at = now(),
      social_account_id = (select id from public.social_accounts where workspace_id = v.workspace_id)
  where id = p_post_id returning * into v;
  perform public._publish_enqueue(v, null);
  perform public._publish_log(p_post_id, v.workspace_id, 'preflight', 'info', 'Approved and scheduled', jsonb_build_object('scheduled_at', v_at));
  perform public.log_audit_event(v.workspace_id, 'publish.approved', 'publish_post', p_post_id::text, jsonb_build_object('scheduled_at', v_at));
  return 'scheduled';
end; $$;

create or replace function public.cancel_publish_post(p_post_id uuid)
returns public.publish_status language plpgsql security definer set search_path = '' as $$
declare
  v public.publish_posts;
begin
  select * into v from public.publish_posts where id = p_post_id for update;
  if not found or not public.is_workspace_member(v.workspace_id) then
    raise exception 'post not found' using errcode = 'P0002';
  end if;
  if v.status = 'publishing' or exists (select 1 from public.publish_jobs where post_id = p_post_id and status = 'running') then
    raise exception 'publishing has already started and cannot be cancelled' using errcode = '22023';
  end if;
  if v.status not in ('draft', 'pending_approval', 'scheduled', 'failed', 'missed') then
    raise exception 'this post cannot be cancelled' using errcode = '22023';
  end if;
  update public.publish_jobs set status = 'canceled', finished_at = now() where post_id = p_post_id and status = 'queued';
  update public.publish_posts set status = 'canceled' where id = p_post_id;
  perform public._publish_log(p_post_id, v.workspace_id, 'cancel', 'info', 'Cancelled by a user');
  perform public.log_audit_event(v.workspace_id, 'publish.canceled', 'publish_post', p_post_id::text);
  return 'canceled';
end; $$;

-- ---------------------------------------------------------------------------
-- Worker functions (service_role only)
-- ---------------------------------------------------------------------------
create or replace function public.claim_publish_job(p_worker text, p_stale_seconds integer default 900)
returns setof public.publish_jobs language plpgsql security definer set search_path = '' as $$
declare
  v_job public.publish_jobs;
begin
  with candidate as (
    select j.id from public.publish_jobs j
    where (j.status = 'queued' and j.run_after <= now())
       or (j.status = 'running' and j.heartbeat_at < now() - make_interval(secs => p_stale_seconds))
    order by j.run_after, j.created_at
    for update skip locked
    limit 1
  )
  update public.publish_jobs j
  set status = 'running', locked_by = p_worker, locked_at = now(), heartbeat_at = now(), attempts = j.attempts + 1
  from candidate where j.id = candidate.id
  returning j.* into v_job;
  if v_job.id is null then
    return;
  end if;
  if v_job.kind = 'publish' then
    update public.publish_posts set status = 'publishing' where id = v_job.post_id and status = 'scheduled';
  end if;
  return next v_job;
end; $$;

create or replace function public.heartbeat_publish_job(p_job_id uuid, p_worker text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.publish_jobs set heartbeat_at = now() where id = p_job_id and locked_by = p_worker and status = 'running';
  if not found then
    raise exception 'job % is not held by worker %', p_job_id, p_worker using errcode = '55000';
  end if;
end; $$;

create or replace function public.log_publish_attempt(p_post_id uuid, p_step text, p_outcome text, p_http integer, p_code text, p_message text, p_data jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_ws uuid;
begin
  select workspace_id into v_ws from public.publish_posts where id = p_post_id;
  insert into public.publish_attempts (post_id, workspace_id, step, outcome, http_status, meta_code, message, data)
  values (p_post_id, v_ws, p_step, p_outcome, p_http, left(p_code, 40), left(coalesce(p_message, ''), 1000), coalesce(p_data, '{}'::jsonb));
end; $$;

create or replace function public.finish_publish_job(p_job_id uuid, p_worker text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_job public.publish_jobs;
begin
  update public.publish_jobs set status = 'succeeded', finished_at = now(), locked_by = null, last_error = null
  where id = p_job_id and locked_by = p_worker and status = 'running' returning * into v_job;
  if not found then
    raise exception 'job % is not held by worker %', p_job_id, p_worker using errcode = '55000';
  end if;
  if v_job.kind = 'publish' then
    perform public.log_audit_event(v_job.workspace_id, 'publish.published', 'publish_post', v_job.post_id::text,
      (select jsonb_build_object('media_id', media_id, 'permalink', permalink) from public.publish_posts where id = v_job.post_id), null);
  end if;
end; $$;

-- Retryable failures go back to the queue (post stays "publishing" so it
-- cannot be edited mid-flight); final failures mark the post failed.
create or replace function public.fail_publish_job(p_job_id uuid, p_worker text, p_error text, p_retryable boolean, p_backoff_seconds integer default 60)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_job public.publish_jobs;
  v_err text := left(coalesce(p_error, 'unknown error'), 1000);
begin
  select * into v_job from public.publish_jobs where id = p_job_id and locked_by = p_worker and status = 'running' for update;
  if not found then
    raise exception 'job % is not held by worker %', p_job_id, p_worker using errcode = '55000';
  end if;
  if p_retryable and v_job.attempts < v_job.max_attempts then
    update public.publish_jobs
    set status = 'queued', locked_by = null, locked_at = null, last_error = v_err,
        run_after = now() + make_interval(secs => greatest(p_backoff_seconds, 1))
    where id = p_job_id;
    return 'retry_scheduled';
  end if;
  update public.publish_jobs set status = 'failed', finished_at = now(), locked_by = null, last_error = v_err where id = p_job_id;
  if v_job.kind = 'publish' then
    update public.publish_posts set status = 'failed', error = v_err where id = v_job.post_id and status in ('publishing', 'scheduled');
    perform public.log_audit_event(v_job.workspace_id, 'publish.failed', 'publish_post', v_job.post_id::text, jsonb_build_object('error', left(v_err, 300)), null);
  end if;
  return 'failed';
end; $$;

-- D6: the slot passed (worker unavailable) — never auto-post late.
create or replace function public.miss_publish_job(p_job_id uuid, p_worker text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_job public.publish_jobs;
begin
  update public.publish_jobs set status = 'canceled', finished_at = now(), locked_by = null, last_error = 'missed'
  where id = p_job_id and locked_by = p_worker and status = 'running' returning * into v_job;
  if not found then
    raise exception 'job % is not held by worker %', p_job_id, p_worker using errcode = '55000';
  end if;
  update public.publish_posts set status = 'missed', error = 'The scheduled time passed before the post could be published. Reschedule it.'
  where id = v_job.post_id;
  perform public.log_audit_event(v_job.workspace_id, 'publish.missed', 'publish_post', v_job.post_id::text, '{}'::jsonb, null);
end; $$;

-- Queues token refreshes for connected accounts whose token expires within
-- 7 days and was issued/refreshed at least 24 hours ago (Meta's rule).
create or replace function public.enqueue_token_refreshes()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_n integer;
begin
  insert into public.publish_jobs (workspace_id, kind, social_account_id)
  select a.workspace_id, 'token_refresh', a.id
  from public.social_accounts a join public.social_account_credentials c on c.social_account_id = a.id
  where a.status = 'connected'
    and c.token_expires_at is not null and c.token_expires_at < now() + interval '7 days' and c.token_expires_at > now()
    and coalesce(a.token_refreshed_at, a.connected_at, c.updated_at) < now() - interval '24 hours'
    and not exists (select 1 from public.publish_jobs j where j.social_account_id = a.id and j.kind = 'token_refresh' and j.status in ('queued', 'running'))
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end; $$;

-- ---------------------------------------------------------------------------
-- RLS + privileges
-- ---------------------------------------------------------------------------
alter table public.publish_posts    enable row level security;
alter table public.publish_attempts enable row level security;
alter table public.publish_jobs     enable row level security;

revoke all on public.publish_posts, public.publish_attempts, public.publish_jobs from anon, authenticated;

revoke execute on function
  public.publish_limits(), public.caption_problems(text), public.publish_posts_check_scope(),
  public._publish_log(uuid, uuid, text, text, text, jsonb), public._publish_can_skip_approval(uuid),
  public._publish_check_window(timestamptz), public._publish_check_ready(public.publish_posts), public._publish_enqueue(public.publish_posts, text),
  public.create_publish_post(uuid), public.update_publish_post(uuid, text, boolean, boolean, integer, uuid),
  public.schedule_publish_post(uuid, timestamptz, text), public.submit_publish_post(uuid, timestamptz),
  public.review_publish_post(uuid, boolean, text), public.cancel_publish_post(uuid),
  public.claim_publish_job(text, integer), public.heartbeat_publish_job(uuid, text),
  public.log_publish_attempt(uuid, text, text, integer, text, text, jsonb),
  public.finish_publish_job(uuid, text), public.fail_publish_job(uuid, text, text, boolean, integer),
  public.miss_publish_job(uuid, text), public.enqueue_token_refreshes()
from public, anon, authenticated;

grant execute on function
  public.publish_limits(), public.caption_problems(text),
  public.create_publish_post(uuid), public.update_publish_post(uuid, text, boolean, boolean, integer, uuid),
  public.schedule_publish_post(uuid, timestamptz, text), public.submit_publish_post(uuid, timestamptz),
  public.review_publish_post(uuid, boolean, text), public.cancel_publish_post(uuid)
to authenticated;

grant execute on function
  public.publish_limits(), public.caption_problems(text),
  public.claim_publish_job(text, integer), public.heartbeat_publish_job(uuid, text),
  public.log_publish_attempt(uuid, text, text, integer, text, text, jsonb),
  public.finish_publish_job(uuid, text), public.fail_publish_job(uuid, text, text, boolean, integer),
  public.miss_publish_job(uuid, text), public.enqueue_token_refreshes()
to service_role;

grant select on public.publish_posts, public.publish_attempts, public.publish_jobs to authenticated;
grant update (require_publish_approval) on public.workspace_settings to authenticated;

-- Attempts are an append-only log, even for the service role.
revoke update, delete, truncate on public.publish_attempts from service_role;

create policy publish_posts_select on public.publish_posts for select to authenticated using (public.is_workspace_member(workspace_id));
create policy publish_attempts_select on public.publish_attempts for select to authenticated using (public.is_workspace_member(workspace_id));
create policy publish_jobs_select on public.publish_jobs for select to authenticated using (public.is_workspace_member(workspace_id));

-- D7: a video with published posts cannot be deleted (archive instead).
-- Also fixes the Phase 4 delete policies: inside a subquery an unqualified
-- "id" resolves to the subquery's own table, so outer columns are now
-- referenced with the table name.
drop policy if exists video_projects_delete on public.video_projects;
create policy video_projects_delete on public.video_projects for delete to authenticated
  using (public.is_workspace_member(workspace_id)
         and (created_by = (select auth.uid()) or public.has_workspace_role(workspace_id, array['owner','admin']::public.workspace_role[]))
         and not exists (select 1 from public.video_renders r where r.project_id = video_projects.id and r.status in ('queued', 'processing'))
         and not exists (select 1 from public.publish_posts pp where pp.project_id = video_projects.id and pp.status in ('publishing', 'published')));

drop policy if exists media_assets_delete on public.media_assets;
create policy media_assets_delete on public.media_assets for delete to authenticated
  using (public.is_workspace_member(workspace_id)
         and not exists (select 1 from public.video_project_assets l where l.asset_id = media_assets.id)
         and not exists (select 1 from public.voiceover_takes t where t.asset_id = media_assets.id)
         and not exists (select 1 from public.publish_posts pp where pp.cover_asset_id = media_assets.id));

drop policy if exists voiceover_takes_delete on public.voiceover_takes;
create policy voiceover_takes_delete on public.voiceover_takes for delete to authenticated
  using (public.is_workspace_member(workspace_id)
         and not exists (select 1 from public.video_projects p
                         where p.id = voiceover_takes.project_id and p.timeline::text like '%' || voiceover_takes.id::text || '%'));
