/**
 * Instagram caption limits (verified 2026-11-28: maximum 2200 characters,
 * 30 hashtags and 20 @ tags). Pure, so the composer can show live counts.
 * Mirrors public.caption_problems() in the database.
 */
export const CAPTION_LIMITS = { maxChars: 2200, maxHashtags: 30, maxMentions: 20 } as const;

export function captionStats(caption: string) {
  const text = caption ?? "";
  const hashtags = (text.match(/#[^\s#@]+/g) ?? []).length;
  const mentions = (text.match(/@[A-Za-z0-9._]+/g) ?? []).length;
  const problems: string[] = [];
  if (text.length > CAPTION_LIMITS.maxChars) problems.push(`Caption is longer than ${CAPTION_LIMITS.maxChars} characters`);
  if (hashtags > CAPTION_LIMITS.maxHashtags) problems.push(`Caption has more than ${CAPTION_LIMITS.maxHashtags} hashtags`);
  if (mentions > CAPTION_LIMITS.maxMentions) problems.push(`Caption has more than ${CAPTION_LIMITS.maxMentions} @mentions`);
  return { length: text.length, hashtags, mentions, problems };
}
