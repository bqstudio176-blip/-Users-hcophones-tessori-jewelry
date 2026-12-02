-- =============================================================================
-- Content OS — Phase 6 — Migration 1600: Analytics
--
-- Instagram insights for Reels published from Content OS (and, read-only, a
-- baseline of other recent Reels on the account), daily account metrics and
-- weekly audience demographics. Values are stored exactly as Meta returns
-- them: a metric Meta does not return is absent/null — never 0.
-- =============================================================================

create type public.analytics_job_kind as enum ('media_snapshot', 'account_daily', 'demographics', 'baseline_import');

alter table public.social_accounts
  add column can_read_insights boolean generated always as ('instagram_business_manage_insights' = any (scopes)) stored,
  add column followers_count integer,
  add column analytics_synced_at timestamptz,
  add column analytics_account_day date,            -- last local day whose account metrics were fetched
  add column analytics_baseline_at timestamptz,
  add column analytics_demographics_at timestamptz,
  add column analytics_paused_reason text check (analytics_paused_reason is null or char_length(analytics_paused_reason) <= 300);

alter table public.workspace_settings
  add column use_performance_in_script_lab boolean not null default true;   -- D4

-- Snapshot schedule (D2), in hours after publishing: +1 h, +24 h, +48 h, +7 d,
-- +28 d, then weekly until 90 days.
create or replace function public.analytics_snapshot_ages()
returns integer[] language sql immutable set search_path = '' as $$
  select array[1, 24, 48, 168, 672, 840, 1008, 1176, 1344, 1512, 1680, 1848, 2016, 2160]
$$;

-- Next snapshot time for a Reel, given when it was published and how old the last snapshot was.
create or replace function public.analytics_next_snapshot(p_published_at timestamptz, p_last_age_hours numeric)
returns timestamptz language sql immutable set search_path = '' as $$
  select p_published_at + make_interval(hours => a)
  from unnest(public.analytics_snapshot_ages()) a
  where a > coalesce(p_last_age_hours, -1)
  order by a
  limit 1
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.tracked_media (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  social_account_id uuid references public.social_accounts (id) on delete set null,
  media_id          text not null check (media_id ~ '^[0-9]{1,40}$'),
  publish_post_id   uuid unique references public.publish_posts (id) on delete set null,
  source            text not null check (source in ('content_os', 'outside')),
  permalink         text check (permalink is null or permalink ~ '^https://(www\.)?instagram\.com/'),
  caption_excerpt   text check (caption_excerpt is null or char_length(caption_excerpt) <= 300),
  media_product_type text,
  published_at      timestamptz not null,
  next_snapshot_at  timestamptz,
  last_snapshot_at  timestamptz,
  snapshot_count    integer not null default 0,
  created_at        timestamptz not null default now(),
  unique (workspace_id, media_id)
);
create index tracked_media_due_idx on public.tracked_media (next_snapshot_at) where next_snapshot_at is not null;
create index tracked_media_ws_idx on public.tracked_media (workspace_id, published_at desc);

create table public.media_metric_snapshots (
  id                  bigint generated always as identity primary key,
  workspace_id        uuid not null references public.workspaces (id) on delete cascade,
  tracked_media_id    uuid not null references public.tracked_media (id) on delete cascade,
  captured_at         timestamptz not null default now(),
  age_hours           numeric(10,2) not null,
  metrics             jsonb not null default '{}'::jsonb,   -- raw {metric: value} exactly as returned
  unavailable         text[] not null default '{}',         -- metrics Meta did not return for this media
  views               bigint,
  reach               bigint,
  likes               bigint,
  comments            bigint,
  saved               bigint,
  shares              bigint,
  reposts             bigint,
  total_interactions  bigint,
  avg_watch_time_ms   bigint,
  total_watch_time_ms bigint,
  skip_rate           numeric(7,4)
);
create index media_metric_snapshots_media_idx on public.media_metric_snapshots (tracked_media_id, captured_at desc);

create table public.account_metric_days (
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  social_account_id  uuid not null references public.social_accounts (id) on delete cascade,
  day                date not null,
  metrics            jsonb not null default '{}'::jsonb,
  reach              bigint,
  views              bigint,
  accounts_engaged   bigint,
  total_interactions bigint,
  likes              bigint,
  comments           bigint,
  shares             bigint,
  saves              bigint,
  follows            bigint,
  unfollows          bigint,
  followers_count    bigint,
  fetched_at         timestamptz not null default now(),
  primary key (social_account_id, day)
);
create index account_metric_days_ws_idx on public.account_metric_days (workspace_id, day desc);

create table public.audience_snapshots (
  id                bigint generated always as identity primary key,
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  social_account_id uuid not null references public.social_accounts (id) on delete cascade,
  captured_at       timestamptz not null default now(),
  audience          text not null check (audience in ('followers', 'engaged')),
  breakdown         text not null check (breakdown in ('age', 'gender', 'country', 'city')),
  timeframe         text not null,
  data              jsonb not null   -- [{key, value}] buckets as returned (Meta returns the top 45)
);
create index audience_snapshots_ws_idx on public.audience_snapshots (workspace_id, captured_at desc);

create table public.analytics_jobs (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  kind              public.analytics_job_kind not null,
  tracked_media_id  uuid references public.tracked_media (id) on delete cascade,
  social_account_id uuid references public.social_accounts (id) on delete cascade,
  status            public.analysis_job_status not null default 'queued',
  attempts          integer not null default 0 check (attempts >= 0),
  max_attempts      integer not null default 3 check (max_attempts between 1 and 10),
  run_after         timestamptz not null default now(),
  locked_by         text,
  locked_at         timestamptz,
  heartbeat_at      timestamptz,
  last_error        text check (last_error is null or char_length(last_error) <= 2000),
  created_at        timestamptz not null default now(),
  finished_at       timestamptz,
  constraint analytics_jobs_target check (
    (kind = 'media_snapshot' and tracked_media_id is not null) or (kind <> 'media_snapshot' and social_account_id is not null))
);
create index analytics_jobs_claim_idx on public.analytics_jobs (status, run_after) where status in ('queued', 'running');
create unique index analytics_jobs_one_active_media_idx on public.analytics_jobs (tracked_media_id) where status in ('queued', 'running') and kind = 'media_snapshot';
create unique index analytics_jobs_one_active_account_idx on public.analytics_jobs (social_account_id, kind) where status in ('queued', 'running') and kind <> 'media_snapshot';

-- ---------------------------------------------------------------------------
-- Published posts become tracked media automatically.
-- ---------------------------------------------------------------------------
create or replace function public.track_published_post()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'published' and new.media_id is not null
     and (old.status is distinct from 'published' or old.media_id is distinct from new.media_id) then
    insert into public.tracked_media (workspace_id, social_account_id, media_id, publish_post_id, source, permalink, published_at, next_snapshot_at)
    values (new.workspace_id, new.social_account_id, new.media_id, new.id, 'content_os', new.permalink,
            coalesce(new.published_at, now()), coalesce(new.published_at, now()) + interval '1 hour')
    on conflict (workspace_id, media_id) do update
      set publish_post_id = excluded.publish_post_id, source = 'content_os',
          permalink = coalesce(excluded.permalink, public.tracked_media.permalink);
  end if;
  return new;
end; $$;
create trigger publish_posts_track_published after update on public.publish_posts
  for each row execute function public.track_published_post();

-- ---------------------------------------------------------------------------
-- Facts per tracked Reel: latest snapshot + creative attributes (RLS applies
-- through security_invoker).
-- ---------------------------------------------------------------------------
create view public.analytics_post_facts with (security_invoker = true) as
select
  tm.id as tracked_media_id, tm.workspace_id, tm.source, tm.media_id, tm.permalink, tm.published_at, tm.snapshot_count,
  coalesce(pp.caption, tm.caption_excerpt) as caption,
  char_length(coalesce(pp.caption, tm.caption_excerpt, '')) as caption_length,
  pp.id as publish_post_id, vp.id as project_id, vp.title as video_title,
  r.duration_seconds, s.id as script_id, s.format as script_format, s.rule_ids, h.category as hook_category, cs.objective,
  snap.captured_at, snap.age_hours, snap.views, snap.reach, snap.likes, snap.comments, snap.saved, snap.shares, snap.reposts,
  snap.total_interactions, snap.avg_watch_time_ms, snap.total_watch_time_ms, snap.skip_rate, snap.unavailable
from public.tracked_media tm
left join public.publish_posts pp on pp.id = tm.publish_post_id
left join public.video_projects vp on vp.id = pp.project_id
left join public.video_renders r on r.id = pp.render_id
left join public.scripts s on s.id = vp.script_id
left join public.generated_hooks h on h.id = s.hook_id
left join public.content_strategies cs on cs.id = s.strategy_id
left join lateral (
  select * from public.media_metric_snapshots m where m.tracked_media_id = tm.id order by m.captured_at desc limit 1
) snap on true;

-- ---------------------------------------------------------------------------
-- Planner and worker functions (service_role)
-- ---------------------------------------------------------------------------
create or replace function public.plan_analytics_jobs()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_n integer := 0;
  v_c integer;
begin
  -- Due Reel snapshots.
  insert into public.analytics_jobs (workspace_id, kind, tracked_media_id)
  select tm.workspace_id, 'media_snapshot', tm.id
  from public.tracked_media tm
  join public.social_accounts a on a.workspace_id = tm.workspace_id
  where tm.next_snapshot_at is not null and tm.next_snapshot_at <= now()
    and a.status = 'connected' and a.can_read_insights and a.analytics_paused_reason is null
  on conflict do nothing;
  get diagnostics v_c = row_count; v_n := v_n + v_c;

  -- Daily account metrics at 06:00 workspace time (first sync immediately).
  insert into public.analytics_jobs (workspace_id, kind, social_account_id)
  select a.workspace_id, 'account_daily', a.id
  from public.social_accounts a
  left join public.workspace_settings ws on ws.workspace_id = a.workspace_id
  where a.status = 'connected' and a.can_read_insights and a.analytics_paused_reason is null
    and (a.analytics_account_day is null
         or (a.analytics_account_day < (now() at time zone coalesce(ws.timezone, 'UTC'))::date
             and (now() at time zone coalesce(ws.timezone, 'UTC'))::time >= time '06:00'))
  on conflict do nothing;
  get diagnostics v_c = row_count; v_n := v_n + v_c;

  -- Weekly demographics and baseline import (D1).
  insert into public.analytics_jobs (workspace_id, kind, social_account_id)
  select a.workspace_id, k.kind, a.id
  from public.social_accounts a
  cross join (values ('demographics'::public.analytics_job_kind), ('baseline_import'::public.analytics_job_kind)) k(kind)
  where a.status = 'connected' and a.can_read_insights and a.analytics_paused_reason is null
    and coalesce(case when k.kind = 'demographics' then a.analytics_demographics_at else a.analytics_baseline_at end, '-infinity') < now() - interval '7 days'
  on conflict do nothing;
  get diagnostics v_c = row_count; v_n := v_n + v_c;
  return v_n;
end; $$;

create or replace function public.claim_analytics_job(p_worker text, p_stale_seconds integer default 900)
returns setof public.analytics_jobs language plpgsql security definer set search_path = '' as $$
declare
  v_job public.analytics_jobs;
begin
  with candidate as (
    select j.id from public.analytics_jobs j
    where (j.status = 'queued' and j.run_after <= now())
       or (j.status = 'running' and j.heartbeat_at < now() - make_interval(secs => p_stale_seconds))
    order by j.run_after, j.created_at
    for update skip locked
    limit 1
  )
  update public.analytics_jobs j
  set status = 'running', locked_by = p_worker, locked_at = now(), heartbeat_at = now(), attempts = j.attempts + 1
  from candidate where j.id = candidate.id
  returning j.* into v_job;
  if v_job.id is not null then
    return next v_job;
  end if;
end; $$;

create or replace function public.finish_analytics_job(p_job_id uuid, p_worker text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.analytics_jobs set status = 'succeeded', finished_at = now(), locked_by = null, last_error = null
  where id = p_job_id and locked_by = p_worker and status = 'running';
  if not found then
    raise exception 'job % is not held by worker %', p_job_id, p_worker using errcode = '55000';
  end if;
end; $$;

create or replace function public.fail_analytics_job(p_job_id uuid, p_worker text, p_error text, p_retryable boolean, p_backoff_seconds integer default 300)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_job public.analytics_jobs;
  v_err text := left(coalesce(p_error, 'unknown error'), 2000);
begin
  select * into v_job from public.analytics_jobs where id = p_job_id and locked_by = p_worker and status = 'running' for update;
  if not found then
    raise exception 'job % is not held by worker %', p_job_id, p_worker using errcode = '55000';
  end if;
  if p_retryable and v_job.attempts < v_job.max_attempts then
    update public.analytics_jobs
    set status = 'queued', locked_by = null, locked_at = null, last_error = v_err, run_after = now() + make_interval(secs => greatest(p_backoff_seconds, 1))
    where id = p_job_id;
    return 'retry_scheduled';
  end if;
  update public.analytics_jobs set status = 'failed', finished_at = now(), locked_by = null, last_error = v_err where id = p_job_id;
  -- A snapshot that keeps failing moves on to its next scheduled time instead of blocking the Reel.
  if v_job.kind = 'media_snapshot' then
    update public.tracked_media tm
    set next_snapshot_at = public.analytics_next_snapshot(tm.published_at, extract(epoch from (now() - tm.published_at)) / 3600)
    where tm.id = v_job.tracked_media_id;
  end if;
  return 'failed';
end; $$;

-- Owner-only: delete all stored analytics for the workspace (D6).
create or replace function public.delete_analytics_data(p_workspace_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.has_workspace_role(p_workspace_id, array['owner']::public.workspace_role[]) then
    raise exception 'only the workspace owner can delete analytics data' using errcode = '42501';
  end if;
  delete from public.analytics_jobs where workspace_id = p_workspace_id;
  delete from public.tracked_media where workspace_id = p_workspace_id;      -- cascades to snapshots
  delete from public.account_metric_days where workspace_id = p_workspace_id;
  delete from public.audience_snapshots where workspace_id = p_workspace_id;
  update public.social_accounts
  set followers_count = null, analytics_synced_at = null, analytics_account_day = null, analytics_baseline_at = null, analytics_demographics_at = null
  where workspace_id = p_workspace_id;
  perform public.log_audit_event(p_workspace_id, 'analytics.data_deleted', 'workspace', p_workspace_id::text);
end; $$;

-- ---------------------------------------------------------------------------
-- RLS + privileges
-- ---------------------------------------------------------------------------
alter table public.tracked_media          enable row level security;
alter table public.media_metric_snapshots enable row level security;
alter table public.account_metric_days    enable row level security;
alter table public.audience_snapshots     enable row level security;
alter table public.analytics_jobs         enable row level security;

revoke all on public.tracked_media, public.media_metric_snapshots, public.account_metric_days, public.audience_snapshots, public.analytics_jobs, public.analytics_post_facts
from anon, authenticated;

revoke execute on function
  public.analytics_snapshot_ages(), public.analytics_next_snapshot(timestamptz, numeric), public.track_published_post(),
  public.plan_analytics_jobs(), public.claim_analytics_job(text, integer), public.finish_analytics_job(uuid, text),
  public.fail_analytics_job(uuid, text, text, boolean, integer), public.delete_analytics_data(uuid)
from public, anon, authenticated;

grant execute on function public.analytics_snapshot_ages(), public.analytics_next_snapshot(timestamptz, numeric), public.delete_analytics_data(uuid) to authenticated;
grant execute on function
  public.analytics_snapshot_ages(), public.analytics_next_snapshot(timestamptz, numeric),
  public.plan_analytics_jobs(), public.claim_analytics_job(text, integer), public.finish_analytics_job(uuid, text),
  public.fail_analytics_job(uuid, text, text, boolean, integer)
to service_role;

grant select on public.tracked_media, public.media_metric_snapshots, public.account_metric_days, public.audience_snapshots, public.analytics_jobs, public.analytics_post_facts to authenticated;
grant select on public.analytics_post_facts to service_role;
grant update (use_performance_in_script_lab) on public.workspace_settings to authenticated;

-- Snapshots are an append-only measurement log, even for the service role.
revoke update, delete, truncate on public.media_metric_snapshots, public.audience_snapshots from service_role;

create policy tracked_media_select on public.tracked_media for select to authenticated using (public.is_workspace_member(workspace_id));
create policy media_metric_snapshots_select on public.media_metric_snapshots for select to authenticated using (public.is_workspace_member(workspace_id));
create policy account_metric_days_select on public.account_metric_days for select to authenticated using (public.is_workspace_member(workspace_id));
create policy audience_snapshots_select on public.audience_snapshots for select to authenticated using (public.is_workspace_member(workspace_id));
create policy analytics_jobs_select on public.analytics_jobs for select to authenticated using (public.is_workspace_member(workspace_id));
