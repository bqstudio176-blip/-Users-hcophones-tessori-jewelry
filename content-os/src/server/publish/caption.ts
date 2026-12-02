import { createHash } from "node:crypto";

export { captionStats } from "@/lib/publish/caption";

/** Normalised hash used to recognise our own post when reconciling an ambiguous publish. */
export function captionHash(caption: string): string {
  return createHash("sha256").update((caption ?? "").replace(/\s+/g, " ").trim()).digest("hex").slice(0, 32);
}
