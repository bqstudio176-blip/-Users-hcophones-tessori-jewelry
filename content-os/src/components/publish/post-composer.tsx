"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { SubmitButton } from "@/components/ui/submit-button";
import { cn } from "@/lib/cn";
import { CAPTION_LIMITS, captionStats } from "@/lib/publish/caption";
import { IDLE } from "@/lib/types";
import { savePost, suggestCaptions } from "@/server/actions/publish";

interface CoverImage {
  id: string;
  title: string;
  thumbUrl: string | null;
}

const control = "w-full rounded-md border border-line bg-surface-2 px-3 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-ring/60";

function Counter({ label, value, max }: { label: string; value: number; max: number }) {
  const over = value > max;
  return <span className={cn("tabular-nums", over ? "text-danger" : value > max * 0.9 ? "text-warning" : "text-fg-subtle")}>{label} {value}/{max}</span>;
}

/**
 * Caption, cover and options for one post. Saving goes through
 * update_publish_post; AI suggestions only fill the editor when picked.
 */
export function PostComposer({ post, videoUrl, durationSeconds, coverImages, projectId, editable }: {
  post: { id: string; caption: string; share_to_feed: boolean; ai_disclosure: boolean; thumb_offset_ms: number; cover_asset_id: string | null };
  videoUrl: string | null;
  durationSeconds: number;
  coverImages: CoverImage[];
  projectId: string;
  editable: boolean;
}) {
  const [state, action] = useActionState(savePost, IDLE);
  const [caption, setCaption] = useState(post.caption);
  const [mode, setMode] = useState<"frame" | "image">(post.cover_asset_id ? "image" : "frame");
  const [offset, setOffset] = useState(post.thumb_offset_ms);
  const [coverId, setCoverId] = useState(post.cover_asset_id ?? "");
  const [suggesting, setSuggesting] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [suggestions, setSuggestions] = useState<{ text: string; rationale: string }[] | null>(null);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stats = captionStats(caption);

  useEffect(() => {
    const v = videoRef.current;
    if (v && Number.isFinite(offset)) {
      try {
        v.currentTime = offset / 1000;
      } catch {
        /* not loaded yet */
      }
    }
  }, [offset]);

  async function suggest() {
    setSuggesting(true);
    setSuggestError(null);
    const r = await suggestCaptions(projectId, instructions);
    setSuggesting(false);
    if (!r.ok) return setSuggestError(r.error);
    setSuggestions(r.captions);
  }

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="id" value={post.id} />
      <fieldset disabled={!editable} className="space-y-5 disabled:opacity-70">
        <div>
          <div className="mb-1 flex items-end justify-between gap-2">
            <label htmlFor="caption" className="text-sm font-medium text-fg">Caption</label>
            <span className="flex gap-3 text-xs">
              <Counter label="Characters" value={stats.length} max={CAPTION_LIMITS.maxChars} />
              <Counter label="#" value={stats.hashtags} max={CAPTION_LIMITS.maxHashtags} />
              <Counter label="@" value={stats.mentions} max={CAPTION_LIMITS.maxMentions} />
            </span>
          </div>
          <textarea id="caption" name="caption" value={caption} onChange={(e) => setCaption(e.target.value)} rows={8} className={cn(control, "py-2 leading-relaxed")} aria-describedby="caption-hint" aria-invalid={state.fieldErrors?.caption ? true : undefined} />
          <p id="caption-hint" className="mt-1 text-xs text-fg-subtle">Instagram allows up to 2,200 characters, 30 hashtags and 20 @mentions. Mentioned accounts are notified when the post goes live.</p>
          {(state.fieldErrors?.caption || stats.problems[0]) && <p className="mt-1 text-xs text-danger">{state.fieldErrors?.caption ?? stats.problems[0]}</p>}
        </div>

        {editable && (
          <div className="rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-48 flex-1 text-xs text-fg-subtle">
                <span className="mb-1 block">AI caption ideas (1 credit for 3 options; only charged if they pass validation)</span>
                <input value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={500} placeholder="Optional direction, e.g. playful, ask a question" className={cn(control, "h-9")} />
              </label>
              <Button type="button" size="sm" variant="outline" onClick={suggest} disabled={suggesting}>{suggesting ? <><Spinner /> Writing…</> : "Suggest captions"}</Button>
            </div>
            {suggestError && <p className="mt-2 text-xs text-danger">{suggestError}</p>}
            {suggestions && (
              <ul className="mt-3 space-y-2">
                {suggestions.map((s, i) => (
                  <li key={i} className="rounded-md bg-surface-2 p-2 text-sm">
                    <p className="whitespace-pre-wrap text-fg">{s.text}</p>
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <span className="text-xs text-fg-subtle">{s.rationale}</span>
                      <Button type="button" size="sm" variant="ghost" onClick={() => setCaption(s.text)}>Use this</Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div>
          <p className="mb-2 text-sm font-medium text-fg">Cover</p>
          <div className="mb-3 flex gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="radio" name="cover_mode" value="frame" checked={mode === "frame"} onChange={() => setMode("frame")} className="accent-[rgb(var(--color-accent))]" />Frame from the video</label>
            <label className="flex items-center gap-2"><input type="radio" name="cover_mode" value="image" checked={mode === "image"} onChange={() => setMode("image")} className="accent-[rgb(var(--color-accent))]" />Uploaded image</label>
          </div>
          <input type="hidden" name="thumb_offset_ms" value={offset} />
          <input type="hidden" name="cover_asset_id" value={mode === "image" ? coverId : ""} />
          {mode === "frame" ? (
            <div className="flex flex-wrap items-start gap-4">
              {videoUrl ? <video ref={videoRef} src={videoUrl} muted playsInline preload="auto" className="h-64 rounded-lg bg-black" /> : <p className="text-xs text-fg-muted">Render preview unavailable.</p>}
              <label className="min-w-48 flex-1 text-xs text-fg-subtle">
                <span className="mb-1 flex justify-between"><span>Frame</span><span className="tabular-nums">{(offset / 1000).toFixed(1)}s</span></span>
                <input type="range" min={0} max={Math.max(0, Math.floor(durationSeconds * 1000) - 100)} step={100} value={offset} onChange={(e) => setOffset(Number(e.target.value))} className="w-full accent-[rgb(var(--color-accent))]" aria-label="Cover frame time" />
                <span className="mt-1 block">Instagram uses this frame as the Reel's cover.</span>
              </label>
            </div>
          ) : coverImages.length === 0 ? (
            <p className="text-xs text-fg-muted">No images in the media library. Upload a JPEG/PNG (9:16 recommended) in Video Studio → Media library.</p>
          ) : (
            <div className="grid max-h-56 grid-cols-4 gap-2 overflow-y-auto sm:grid-cols-6">
              {coverImages.map((c) => (
                <button key={c.id} type="button" onClick={() => setCoverId(c.id)} title={c.title} aria-label={`Use ${c.title} as cover`} className={cn("aspect-[9/16] overflow-hidden rounded border bg-black", coverId === c.id ? "border-accent ring-2 ring-accent" : "border-line")}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {c.thumbUrl ? <img src={c.thumbUrl} alt="" className="h-full w-full object-cover" /> : <span className="text-[10px] text-white/60">{c.title}</span>}
                </button>
              ))}
            </div>
          )}
          {state.fieldErrors?.cover_asset_id && <p className="mt-1 text-xs text-danger">{state.fieldErrors.cover_asset_id}</p>}
          <p className="mt-2 text-xs text-fg-subtle">If the image is not 9:16, Instagram crops the centre for the Reels tab, and the centre square for the feed.</p>
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-fg"><input type="checkbox" name="share_to_feed" defaultChecked={post.share_to_feed} className="accent-[rgb(var(--color-accent))]" />Also share to the main feed (otherwise Reels tab only)</label>
          <label className="flex items-start gap-2 text-sm text-fg"><input type="checkbox" name="ai_disclosure" defaultChecked={post.ai_disclosure} className="mt-1 accent-[rgb(var(--color-accent))]" /><span>Label as AI-generated content on Instagram <span className="block text-xs text-fg-subtle">Use it if the video contains realistic AI-generated or AI-altered material.</span></span></label>
        </div>
      </fieldset>

      {state.status === "error" && state.message && <Alert tone="danger">{state.message}</Alert>}
      {state.status === "success" && <Alert tone="success">{state.message}</Alert>}
      {editable && <div className="flex justify-end"><SubmitButton disabled={stats.problems.length > 0} pendingLabel="Saving…">Save post</SubmitButton></div>}
    </form>
  );
}
