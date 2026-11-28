"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";

const ITEMS = [
  { href: "/publish", label: "Overview", match: (p: string) => p === "/publish" || p.startsWith("/publish/posts") },
  { href: "/publish/calendar", label: "Calendar", match: (p: string) => p.startsWith("/publish/calendar") },
];

export function PublishNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Publish" className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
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
