"use client";

import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/states";

export default function AnalyticsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorState title="Analytics could not load" description={error.message || "Please try again."} action={<Button variant="outline" onClick={reset}>Try again</Button>} />;
}
