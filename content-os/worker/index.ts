/**
 * Content OS analysis worker. Runs separately from the Next.js app:
 *
 *   npm run worker
 *
 * Polls three Postgres-backed queues (FOR UPDATE SKIP LOCKED): video analyses
 * (claim_analysis_job), Video Studio jobs — asset processing, voiceover
 * transcription and rendering (claim_video_job) — and Publish jobs —
 * Instagram publishing and token refresh (claim_publish_job). One job at a
 * time per process; scale horizontally by running more processes.
 * Also syncs Instagram insights (claim_analytics_job, planned every few minutes).
 * WORKER_QUEUES ("analysis,video,publish,analytics" by default) dedicates processes.
 * Requires ffmpeg/ffprobe (with libass) and a font such as DejaVu Sans.
 */
import { hostname } from "node:os";
import pg from "pg";
import { ClaudeAnalysisModel, DEFAULT_ANALYSIS_MODEL } from "@/server/analysis/ai/claude";
import { claimJob, processJob, type PipelineDeps } from "@/server/analysis/pipeline";
import { LocalMediaStore, SupabaseMediaStore, type MediaStore } from "@/server/analysis/storage";
import { OpenAIWhisperProvider } from "@/server/analysis/transcription/openai-whisper";
import { claimVideoJob, processVideoJob, type VideoWorkerDeps } from "@/server/video/worker";
import { decryptToken, encryptToken } from "@/lib/crypto/token-vault";
import { InstagramPublisher, refreshLongLivedToken } from "@/server/publish/instagram-api";
import { claimPublishJob, enqueueTokenRefreshes, processPublishJob, type PublishWorkerDeps } from "@/server/publish/worker";
import { InsightsClient } from "@/server/analytics/insights-api";
import { claimAnalyticsJob, planAnalyticsJobs, processAnalyticsJob, type AnalyticsWorkerDeps } from "@/server/analytics/worker";

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`[worker] Missing required environment variable ${name}`);
    process.exit(1);
  }
  return v;
}

function buildStore(): MediaStore {
  const local = process.env.MEDIA_STORE_LOCAL_DIR;
  if (local) return new LocalMediaStore(local);
  return new SupabaseMediaStore(process.env.SUPABASE_URL ?? required("NEXT_PUBLIC_SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY"));
}

async function main() {
  const workerId = process.env.WORKER_ID ?? `${hostname()}-${process.pid}`;
  const pollMs = Number(process.env.WORKER_POLL_INTERVAL_MS ?? 3000);
  const pool = new pg.Pool({ connectionString: required("DATABASE_URL"), max: 4 });

  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const deps: PipelineDeps = {
    pool,
    store: buildStore(),
    workerId,
    transcriber: openaiKey ? new OpenAIWhisperProvider(openaiKey) : null,
    model: anthropicKey
      ? new ClaudeAnalysisModel(process.env.ANALYSIS_MODEL ?? DEFAULT_ANALYSIS_MODEL, { apiKey: anthropicKey, fallbacks: process.env.ANTHROPIC_DISABLE_FALLBACKS !== "1" })
      : null,
  };
  const videoDeps: VideoWorkerDeps = { pool, store: deps.store, transcriber: deps.transcriber, workerId, fontsDir: process.env.WORKER_FONTS_DIR ?? null };
  const queues = new Set((process.env.WORKER_QUEUES ?? "analysis,video,publish,analytics").split(",").map((q) => q.trim()));
  const keyFor = (v: number) => process.env[`TOKEN_ENCRYPTION_KEY_V${v}`];
  const keyVersion = Number(process.env.TOKEN_ENCRYPTION_CURRENT_VERSION ?? "1");
  const publishDeps: PublishWorkerDeps = {
    pool,
    workerId,
    publisherFor: (token) => new InstagramPublisher(token),
    refreshToken: (token) => refreshLongLivedToken(token),
    signUrl: (path, seconds) => {
      if (!deps.store.signedUrl) throw new Error("This media store cannot create public URLs (publishing needs Supabase Storage)");
      return deps.store.signedUrl(path, seconds);
    },
    decrypt: (payload, aad) => decryptToken(payload, { resolve: keyFor, aad }),
    encrypt: (plaintext, aad) => ({ payload: encryptToken(plaintext, { resolve: keyFor, version: keyVersion, aad }), version: keyVersion }),
  };
  if (queues.has("publish") && !keyFor(keyVersion)) console.warn("[worker] TOKEN_ENCRYPTION_KEY_V* is not set: publish jobs will fail until it is configured");
  let lastRefreshScan = 0;
  let lastAnalyticsPlan = 0;
  const analyticsDeps: AnalyticsWorkerDeps = { pool, workerId, clientFor: (token) => new InsightsClient(token), decrypt: publishDeps.decrypt };
  console.log(`[worker] queues: ${[...queues].join(", ")}`);
  console.log(`[worker] ${workerId} started · transcription: ${deps.transcriber ? "openai whisper-1" : "NOT CONFIGURED"} · AI: ${deps.model ? deps.model.model : "NOT CONFIGURED"}`);

  let stopping = false;
  const stop = () => {
    if (!stopping) console.log("[worker] shutting down after current job…");
    stopping = true;
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  while (!stopping) {
    let worked = false;
    if (queues.has("analysis")) {
      let job = null;
      try {
        job = await claimJob(pool, workerId);
      } catch (e) {
        console.error("[worker] analysis claim failed:", (e as Error).message);
      }
      if (job) {
        worked = true;
        const started = Date.now();
        console.log(`[worker] analysis job ${job.id} (analysis ${job.analysis_id}) attempt ${job.attempts}`);
        const outcome = await processJob(job, deps).catch((e) => {
          console.error(`[worker] job ${job!.id} crashed:`, (e as Error).message);
          return "crashed";
        });
        console.log(`[worker] analysis job ${job.id} → ${outcome} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      }
    }
    if (!stopping && queues.has("video")) {
      let vjob = null;
      try {
        vjob = await claimVideoJob(pool, workerId);
      } catch (e) {
        console.error("[worker] video claim failed:", (e as Error).message);
      }
      if (vjob) {
        worked = true;
        const started = Date.now();
        console.log(`[worker] video ${vjob.kind} job ${vjob.id} attempt ${vjob.attempts}`);
        const outcome = await processVideoJob(vjob, videoDeps).catch((e) => {
          console.error(`[worker] video job ${vjob!.id} crashed:`, (e as Error).message);
          return "crashed";
        });
        console.log(`[worker] video job ${vjob.id} → ${outcome} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      }
    }
    if (!stopping && queues.has("publish")) {
      if (Date.now() - lastRefreshScan > 10 * 60_000) {
        lastRefreshScan = Date.now();
        await enqueueTokenRefreshes(pool).then((n) => n && console.log(`[worker] queued ${n} token refresh(es)`)).catch((e) => console.error("[worker] token refresh scan failed:", (e as Error).message));
      }
      let pjob = null;
      try {
        pjob = await claimPublishJob(pool, workerId);
      } catch (e) {
        console.error("[worker] publish claim failed:", (e as Error).message);
      }
      if (pjob) {
        worked = true;
        const started = Date.now();
        console.log(`[worker] publish ${pjob.kind} job ${pjob.id} attempt ${pjob.attempts}`);
        const outcome = await processPublishJob(pjob, publishDeps).catch((e) => {
          console.error(`[worker] publish job ${pjob!.id} crashed:`, (e as Error).message);
          return "crashed";
        });
        console.log(`[worker] publish job ${pjob.id} → ${outcome} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      }
    }
    if (!stopping && queues.has("analytics")) {
      if (Date.now() - lastAnalyticsPlan > 5 * 60_000) {
        lastAnalyticsPlan = Date.now();
        await planAnalyticsJobs(pool).then((n) => n && console.log(`[worker] planned ${n} analytics job(s)`)).catch((e) => console.error("[worker] analytics planning failed:", (e as Error).message));
      }
      let ajob = null;
      try {
        ajob = await claimAnalyticsJob(pool, workerId);
      } catch (e) {
        console.error("[worker] analytics claim failed:", (e as Error).message);
      }
      if (ajob) {
        worked = true;
        const outcome = await processAnalyticsJob(ajob, analyticsDeps).catch((e) => {
          console.error(`[worker] analytics job ${ajob!.id} crashed:`, (e as Error).message);
          return "crashed";
        });
        console.log(`[worker] analytics ${ajob.kind} job ${ajob.id} → ${outcome}`);
      }
    }
    if (!worked) await new Promise((r) => setTimeout(r, pollMs));
  }
  await pool.end();
}

main().catch((e) => {
  console.error("[worker] fatal:", e);
  process.exit(1);
});
