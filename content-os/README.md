# Content OS

A multi-tenant SaaS for short-form content teams.

- **Phase 1 (Foundation):** authentication, workspaces and roles, dashboard, settings, Instagram connection foundation, plans and credit ledger, admin panel.
- **Phase 2 (Discover & Analyze):** reference library, multi-source discovery, URL and video import, and a background AI video analysis engine (transcription, scene detection, structured reports).
- **Phase 3 (Script Lab & Creative Intelligence):** creative projects, Strategy Builder with provenance-labelled recommendations, a 110-rule Creative Rules Engine with explainable selection, Hook Generator, Script Lab (structured scripts, scene editor, AI edit proposals, versions), Quality Agent, feedback and approved preferences, and AI usage and credit tracking.
- **Phase 4 (Video Studio):** media library for footage you own, video projects built from scripts, a scene timeline (trim, fit, crossfades, on-screen text), voiceover recording with a teleprompter and transcription, captions timed from the voiceover (burned in and SRT), music with automatic ducking, draft and final renders on the worker, deterministic pre-publish checks, and versioned timelines.
- **Phase 5 (Publish):** Instagram Reels publishing from ready videos — caption editor with limits and optional AI suggestions, cover frame or image, publish now or schedule, approval workflow, calendar, step-by-step status from Instagram, no-duplicate publishing, missed-slot protection and automatic token refresh.
- **Phase 6 (Analytics):** Instagram insights for every Reel published from Content OS (snapshots from 1 h to 90 days), a read-only baseline of other recent Reels, daily account metrics, audience demographics, CSV export, and sample-size-aware content insights that feed back into Script Lab.

> This directory is self-contained. The repository root also holds a separate, pre-existing static site (Tessori Jewelry), which is untouched.

| Doc | Purpose |
|---|---|
| [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) | What is done, what is not, acceptance criteria |
| [TEST_REPORT.md](TEST_REPORT.md) | Test inventory, results, what is *not* covered |
| [CHANGELOG.md](CHANGELOG.md) | Release notes |
| [docs/](docs/) | Product spec, architecture, database schema, security plan (drafts awaiting approval), [API integrations](docs/API_INTEGRATIONS.md), [AI architecture](docs/AI_ARCHITECTURE.md), [creative rules](docs/CREATIVE_RULES_DOCUMENTATION.md), [Phase 4 Video Studio scope](docs/PHASE_4_VIDEO_STUDIO_PROPOSAL.md), [Phase 5 Publish scope](docs/PHASE_5_PUBLISH_PROPOSAL.md), [Phase 6 Analytics scope](docs/PHASE_6_ANALYTICS_PROPOSAL.md) |

## Stack

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS (token-based) · Supabase (Postgres + RLS, Auth, PostgREST) · zod · Vitest

## Local development

Prerequisites: Node ≥ 20.11, **ffmpeg/ffprobe** (for the analysis worker and its tests), a Supabase project (hosted, or local via the [Supabase CLI](https://supabase.com/docs/guides/cli)), and PostgreSQL 15+ server binaries for the DB test suite.

```bash
cd content-os
npm install
cp .env.example .env.local        # fill in Supabase URL + keys

# Option A — local Supabase (needs Docker)
npx supabase start                # applies supabase/migrations automatically
# use the printed API URL / anon key / service_role key in .env.local

# Option B — hosted project
npx supabase link --project-ref <ref>
npx supabase db push

npm run dev                       # http://localhost:3000
npm run worker                    # separate terminal: processes analysis jobs (needs DATABASE_URL + ffmpeg)
```

With local Supabase, confirmation emails go to Inbucket at http://localhost:54324.

## Tests

```bash
npm test            # unit + database suites (starts a throwaway Postgres on :54329)
npm run test:unit   # unit only (no database needed)
npm run test:db     # RLS / tenancy / ledger tests against real Postgres
npm run typecheck
```

The DB suite runs `scripts/local-db.sh`. It creates a temporary cluster from the local PostgreSQL binaries, applies a **test-only** Supabase shim (`tests/db/supabase-shim.sql`) and then every migration. To use an existing database instead, set `TEST_DATABASE_URL` and `SKIP_DB_RESET=1`.

## Deployment

### 1. Supabase

1. Create a project and note the URL, anon key and service-role key.
2. Apply migrations: `npx supabase link --project-ref <ref> && npx supabase db push`.
3. Under **Authentication → URL Configuration**, set:
   - **Site URL:** `https://<your-domain>`
   - **Redirect URLs:** `https://<your-domain>/auth/confirm` and `https://<your-domain>/auth/callback`
4. Under **Authentication → Providers → Email**, enable **Confirm email**, set the minimum password length to 10, and require lowercase, uppercase and digits.
5. Under **Authentication → SMTP**, configure a production SMTP provider. Supabase's built-in sender is heavily rate-limited and not for production.
6. *(Recommended)* Point the email templates at the SSR-friendly confirm route, for example the "Confirm signup" template: `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/onboarding`. The recovery template is the same with `type=recovery&next=/reset-password`. The default `{{ .ConfirmationURL }}` links also work through the `code` exchange.
7. Grant the first platform admin in the SQL editor, after that person has signed up:
   ```sql
   update public.profiles set is_platform_admin = true where email = 'you@company.com';
   ```

### 2. Application (for example on Vercel)

1. Import the repository and set **Root Directory** to `content-os`.
2. Set the environment variables listed in [`.env.example`](.env.example). `NEXT_PUBLIC_SITE_URL` must be the public HTTPS URL.
3. Build command: `npm run build`. Start command: `npm start`. Node 20.11 or later.
4. For Script Lab AI, set `ANTHROPIC_API_KEY` (and optionally `CREATIVE_MODEL`, `CREATIVE_EFFORT`) on the application, not only on the worker. Without it, Script Lab works for manual editing but AI actions report "not configured" and charge nothing.
5. Check `GET /api/health`. It should return `{"status":"ok","supabaseConfigured":true}`.

Any Node host works the same way (`npm ci && npm run build && npm start`).

### 3. Worker (analyses and Video Studio)

The web app only queues work. A separate long-running worker processes video analyses (Phase 2), Video Studio jobs (Phase 4: asset processing, voiceover transcription, rendering) Publish jobs (Phase 5: Instagram publishing and token refresh) and Analytics jobs (Phase 6: insights snapshots, daily account metrics, demographics, baseline import).

1. Build and run `worker/Dockerfile` (Node 22 + ffmpeg with libass + DejaVu fonts) on any container host: Fly.io, Render, Railway, ECS or Cloud Run jobs. **Don't** run it on a serverless function, because jobs take up to several minutes.
2. Set these on the worker:
   - `DATABASE_URL`: Supabase direct connection string, server-only
   - `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: for storage
   - `ANTHROPIC_API_KEY`: required for analyses to complete
   - optional: `OPENAI_API_KEY` for transcripts and voiceover word timing, and `ANALYSIS_MODEL` (default `claude-opus-5-5`)
   - `TOKEN_ENCRYPTION_KEY_V*` and `TOKEN_ENCRYPTION_CURRENT_VERSION` (same values as the web app): required to publish and refresh Instagram tokens
   - optional: `WORKER_QUEUES` (`analysis,video,publish,analytics` by default) to dedicate processes, e.g. `video` for render workers; `WORKER_FONTS_DIR` to add caption fonts
   - Keep at least one worker with the `publish` queue running at all times: scheduled posts are published by the worker, and a post that cannot start within 2 hours of its time is marked missed.
3. Scale by running more worker processes; jobs are claimed safely in parallel. A stuck job is reclaimed after 10 minutes without a heartbeat.
4. Optional, on the web app: set `YOUTUBE_API_KEY` to enable YouTube search and trending.

Rendering is CPU-heavy: on 2 vCPU, a 1080×1920 final render takes roughly 1–3× the video length. Give render workers enough CPU.

**Supabase Storage:** Video Studio accepts files up to 1 GB. Supabase's project-wide upload limit (Storage settings) must be at least that, or uploads fail before reaching the app. The Free tier caps it at 50 MB.

Analysis limits: MP4, MOV or WebM; at most 200 MB and 10 minutes; at most 40 scenes and 24 analyzed frames per video. Each analysis costs 5 workspace credits, refunded if it fails or is cancelled. See [docs/API_INTEGRATIONS.md](docs/API_INTEGRATIONS.md) for provider costs and quotas.

### 4. Instagram (optional; required for Publish)

Publishing needs the `instagram_business_content_publish` permission and Analytics needs `instagram_business_manage_insights`. Meta grants it to app testers immediately, but for any other account only after **App Review (Advanced Access)**. The connected account must be a professional (Business or Creator) account. Accounts connected before Phase 6 must **Reconnect** (Settings → Connections) to grant the publishing and insights permissions.


1. Create a Meta app with **Instagram API with Instagram Login**.
2. Add the OAuth redirect URI `https://<your-domain>/api/connections/instagram/callback`.
3. Set `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `OAUTH_STATE_SECRET` (`openssl rand -base64 48`) and `TOKEN_ENCRYPTION_KEY_V1` (`openssl rand -base64 32`).
4. Until these are set, the Connections page shows Instagram as unavailable on this deployment and the Connect button is disabled.

> ⚠️ The Instagram flow follows Meta's documented endpoints but has **not** been verified against a live Meta app. Test it in a Meta development app before relying on it.

### Key rotation

To rotate the token encryption key, add `TOKEN_ENCRYPTION_KEY_V2`, set `TOKEN_ENCRYPTION_CURRENT_VERSION=2`, and keep V1 until every stored token has been re-encrypted or reconnected. Each ciphertext records the key version it was encrypted with.

## Project layout

```
content-os/
  supabase/migrations/   version-controlled schema, RLS, RPCs, seed plans
  src/proxy.ts           session refresh + route gate
  src/app/               routes: (auth), (app), admin, onboarding, invite, api, auth
  src/server/actions/    all mutations (validate → authorize → DB)
  src/lib/               auth/session guards, permissions, validation, crypto, integrations
  src/components/        ui/ primitives, app/ shell + forms
  src/styles/tokens.css  design tokens (dark default, light, system)
  src/server/discovery/  discovery providers (library, YouTube, Instagram) + registry
  src/server/analysis/   worker pipeline: ffmpeg, scenes, transcription, Claude, report
  src/server/creative/   creative engine: orchestrator, agents (prompts/schemas), rules library + selection, validators
  src/server/video/      Video Studio: timeline schema, captions/ASS, ffmpeg render plan, checks, worker jobs
  worker/                worker entry point + Dockerfile
  tests/unit, tests/db   Vitest suites (tests/fixtures: generated videos, mock providers)
```
