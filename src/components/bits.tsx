import Link from "next/link";
import { ArrowRight, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/domain/dates";
import type { LedgerAccount } from "@/domain/ledger";
import { describeAge, type Freshness } from "@/domain/staleness";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

export function PageHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3 md:mb-8">
      <h1 className="text-3xl md:text-4xl">{title}</h1>
      {children}
    </div>
  );
}

/** A section: a serif heading and a hairline, rather than a card. */
export function Section({ title, aside, children, className, ...rest }: { title: string; aside?: React.ReactNode; children: React.ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return (
    <section className={cn("min-w-0 border-t border-border pt-4", className)} {...rest}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-xl">{title}</h2>
        {aside ? <div className="text-sm text-muted-foreground">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function Stat({ label, value, note, testId }: { label: string; value: React.ReactNode; note?: React.ReactNode; testId?: string }) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="text-xl font-medium text-navy tabular-nums" data-stat-value>
        {value}
      </div>
      {note ? <div className="text-sm text-muted-foreground">{note}</div> : null}
    </div>
  );
}

/** When an account last updated. Past the threshold it is marked stale with an icon and a word, not colour alone. */
export function FreshnessNote({ account, freshness }: { account: Pick<LedgerAccount, "source">; freshness: Freshness }) {
  const when = account.source === "manual" ? `Manual entry · updated ${formatDate(freshness.lastUpdatedOn)}` : `Updated ${describeAge(freshness.ageDays)}`;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground" data-testid="freshness">
      <span>{when}</span>
      {freshness.stale ? (
        <Badge variant="outline" className="gap-1 border-status-warning/40 bg-status-warning-bg text-sm text-status-warning" data-testid="stale-badge" title={`No update for ${freshness.ageDays} days; the limit is ${freshness.thresholdDays}`}>
          <TriangleAlert className="size-3.5" aria-hidden />
          Stale
        </Badge>
      ) : null}
    </span>
  );
}

export function Amount({ cents, className, signed }: { cents: number; className?: string; signed?: boolean }) {
  return <span className={cn("tabular-nums", className)}>{money(cents, { signed })}</span>;
}

/** The way from a dashboard widget to the page with its full detail. */
export function DetailLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-sm text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground" data-detail-link>
      {children}
      <ArrowRight className="size-3.5" aria-hidden />
    </Link>
  );
}
