"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, X } from "lucide-react";
import { toast } from "sonner";
import { recurringDecisionAction } from "@/app/actions";
import { Button } from "@/components/ui/button";

export function RecurringActions({ seriesKey, name, decision }: { seriesKey: string; name: string; decision: "confirmed" | "dismissed" | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const set = (d: "confirmed" | "dismissed" | null) =>
    start(async () => {
      const r = await recurringDecisionAction(seriesKey, d);
      if (!r.ok) toast.error(r.error);
      router.refresh();
    });
  if (decision) {
    return (
      <Button variant="ghost" size="sm" disabled={pending} onClick={() => set(null)} aria-label={`Clear decision for ${name}`}>
        {decision === "confirmed" ? "Confirmed" : "Dismissed"} · change
      </Button>
    );
  }
  return (
    <div className="flex gap-1">
      <Button variant="outline" size="sm" disabled={pending} onClick={() => set("confirmed")} aria-label={`Confirm ${name}`}>
        <Check /> Confirm
      </Button>
      <Button variant="ghost" size="sm" disabled={pending} onClick={() => set("dismissed")} aria-label={`Dismiss ${name}`}>
        <X /> Dismiss
      </Button>
    </div>
  );
}
