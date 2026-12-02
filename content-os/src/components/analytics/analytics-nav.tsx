"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";

const ITEMS = [
  { href: "/analytics", label: "Overview", match: (p: string) => p === "/analytics" },
  { href: "/analytics/posts", label: "Posts", match: (p: string) => p.startsWith("/analytics/posts") },
  { href: "/analytics/audience", label: "Audience", match: (p: string) => p.startsWith("/analytics/audience") },
  { href: "/analytics/insights", label: "Insights", match: (p: string) => p.startsWith("/analytics/insights") },
];

export function AnalyticsNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Analytics" className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
      {ITEMS.map((i) => {
        const active = i.match(pathname);
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined} className={cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm", active ? "border-accent text-fg" : "border-transparent text-fg-muted hover:text-fg")}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
