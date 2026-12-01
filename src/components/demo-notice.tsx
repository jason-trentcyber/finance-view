"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { startOverAction } from "@/app/actions";
import { Button } from "@/components/ui/button";

export const FEEDBACK_URL = "https://github.com/jason-trentcyber/finance-view/issues/new";

/**
 * Shown on every page of the public demo (ADR-0005): as a bar above the page
 * on a phone, and in the sidebar where there is one, so it takes no height
 * from the dashboard, which fits one screen.
 */
export function DemoNotice({ idleHours, placement }: { idleHours: number; placement: "bar" | "panel" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const startOver = () =>
    start(async () => {
      const r = await startOverAction();
      if (r.ok) toast.success("Started over. You are looking at the household as everyone first sees it.");
      else toast.error(r.error);
      router.refresh();
    });
  return (
    <aside
      data-testid="demo-notice"
      aria-label="About this demo"
      className={
        placement === "bar"
          ? "flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border/60 bg-muted/60 px-4 py-2 text-sm text-muted-foreground md:hidden"
          : "hidden flex-col gap-2 rounded-md border border-border/60 bg-muted/60 p-3 text-sm text-muted-foreground md:flex"
      }
    >
      <p className={placement === "bar" ? "min-w-0 flex-1 basis-64" : undefined}>
        <strong className="font-medium text-foreground">Demo with a synthetic household.</strong> None of this is real data. Your changes are yours alone, nobody else sees them, and they
        are deleted after {idleHours} hours without a visit.
      </p>
      <div className="flex shrink-0 items-center gap-3">
        <a href={FEEDBACK_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2" data-testid="feedback-link">
          Give feedback
        </a>
        <Button variant="outline" size="sm" disabled={pending} onClick={startOver} data-testid="start-over">
          Start over
        </Button>
      </div>
    </aside>
  );
}
