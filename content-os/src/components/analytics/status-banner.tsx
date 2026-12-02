import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { formatInZone } from "@/lib/time";
import type { AnalyticsAccount } from "@/server/analytics/queries";

/** Connection / permission / freshness state shown on every analytics page. */
export function AnalyticsStatus({ account, tz }: { account: AnalyticsAccount | null; tz: string }) {
  if (!account) return <Alert tone="warning" className="mb-4">No Instagram account is connected. <Link href="/settings/connections" className="underline">Connect one</Link> to see analytics.</Alert>;
  if (account.status !== "connected") return <Alert tone="warning" className="mb-4">The Instagram connection is {account.status}; syncing is paused. <Link href="/settings/connections" className="underline">Reconnect</Link>.</Alert>;
  if (!account.can_read_insights) return <Alert tone="warning" className="mb-4" title="Analytics not enabled">This connection was made without the insights permission. <Link href="/settings/connections" className="underline">Reconnect the same account</Link> to enable analytics.</Alert>;
  if (account.analytics_paused_reason) return <Alert tone="warning" className="mb-4">{account.analytics_paused_reason} <Link href="/settings/connections" className="underline">Reconnect</Link>.</Alert>;
  return (
    <p className="mb-4 text-xs text-fg-subtle">
      Numbers are reported by Instagram{account.analytics_synced_at ? ` · last synced ${formatInZone(account.analytics_synced_at, tz)}` : " · first sync pending"}. Instagram data can be delayed up to 48 hours. Times in {tz}.
    </p>
  );
}

export function NoteTag({ note }: { note?: string }) {
  if (!note) return null;
  return <span className="ml-1 rounded bg-surface-3 px-1 py-0.5 text-[10px] font-normal text-fg-subtle" title={`Instagram labels this metric as ${note}`}>{note}</span>;
}
