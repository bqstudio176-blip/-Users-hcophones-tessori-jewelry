import type { ReactNode } from "react";
import { PublishNav } from "@/components/publish/publish-nav";

export const maxDuration = 120; // AI caption suggestions

export default function PublishLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <PublishNav />
      {children}
    </>
  );
}
