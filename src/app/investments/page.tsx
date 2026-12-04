import { FreshnessNote, PageHeader, Section, Stat } from "@/components/bits";
import { ValueChart } from "@/components/charts";
import { addDays, formatDate, formatMonth, monthKey } from "@/domain/dates";
import { accountValues, allocation, ASSET_CLASS_LABELS, latestHoldings, summarize, valuationPeriods, type ValuationPeriod } from "@/domain/investments";
import { isInvestmentAccount } from "@/domain/ledger";
import { freshness } from "@/domain/staleness";
import { money, percent } from "@/lib/format";
import { getHousehold } from "@/server/household";

/*
 * Deliberately no "return", "gain" or "performance" anywhere on this page
 * (ADR-0001, REQUIREMENTS.md section 4). Change in value is split into what
 * the household put in and what the market did; a deposit is a contribution.
 */

/** A period runs from the day after the previous valuation to this one. */
function periodLabel(p: ValuationPeriod): string {
  const start = formatMonth(monthKey(addDays(p.from, 1)));
  const end = formatMonth(monthKey(p.to));
  return start === end ? end : `${start} to ${end}`;
}

export default async function InvestmentsPage() {
  const ledger = await (await getHousehold()).ledger();
  const accounts = ledger.accounts.filter((a) => isInvestmentAccount(a.type));
  const holdings = latestHoldings(ledger.holdings.filter((h) => accounts.some((a) => a.id === h.accountId)));
  const alloc = allocation(holdings);
  // An account with no holdings still has a value: its latest balance.
  const values = accountValues(accounts.map((a) => a.id), holdings, ledger.balances);
  const allPeriods = accounts.flatMap((a) => valuationPeriods(a.id, ledger.balances, ledger.transactions));
  const total = summarize(allPeriods);

  return (
    <>
      <PageHeader title="Investments" />
      <div className="mb-8 grid grid-cols-2 gap-4 sm:grid-cols-4" data-testid="investment-summary">
        <Stat label="Value now" value={money(values.reduce((s, v) => s + v.valueCents, 0), { whole: true })} note="latest valuation of each account" />
        <Stat label="Contributions" value={money(total.contributionsCents, { whole: true, signed: true })} note="money put in" />
        <Stat label="Market change" value={money(total.marketChangeCents, { whole: true, signed: true })} note="prices, dividends and interest, less fees" />
        <Stat label="Change in value" value={money(total.changeCents, { whole: true, signed: true })} note="contributions plus market change" />
      </div>

      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="no-investment-accounts">
          No brokerage or retirement account is connected.
        </p>
      ) : holdings.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="no-holdings">
          These accounts arrive with a total only, not what they hold, so there is no allocation or list of holdings to show.
        </p>
      ) : (
      <div className="grid grid-cols-1 gap-x-10 gap-y-8 lg:grid-cols-2">
        <Section title="Allocation" aside={`latest holdings`}>
          <ul className="space-y-2">
            {alloc.map((a) => (
              <li key={a.assetClass} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm">
                <span className="truncate">{ASSET_CLASS_LABELS[a.assetClass] ?? a.assetClass}</span>
                <span className="h-2 rounded-r-[4px] bg-chart-1" style={{ width: `${a.share * 100}%` }} aria-hidden />
                <span className="text-right tabular-nums">
                  {percent(a.share)} <span className="text-xs text-muted-foreground">{money(a.valueCents, { whole: true })}</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Holdings">
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 font-normal">Holding</th>
                <th className="w-24 py-1 text-right font-normal">Price</th>
                <th className="w-28 py-1 text-right font-normal">Value</th>
              </tr>
            </thead>
            <tbody>
              {holdings.map((h) => (
                <tr key={`${h.accountId}-${h.symbol}`} className="border-t border-border/60">
                  <td className="py-1.5">
                    <div className="truncate">{h.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {h.symbol === "CASH" ? "cash" : `${h.symbol} · ${h.quantity.toLocaleString("en-US", { maximumFractionDigits: 3 })} units`} · {formatDate(h.asOf)}
                    </div>
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{h.symbol === "CASH" ? "" : money(h.priceCents)}</td>
                  <td className="py-1.5 text-right tabular-nums">{money(h.valueCents, { whole: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      </div>
      )}

      {accounts.map((a) => {
        const periods = valuationPeriods(a.id, ledger.balances, ledger.transactions);
        const vals = ledger.balances.filter((b) => b.accountId === a.id).sort((x, y) => (x.asOf < y.asOf ? -1 : 1));
        const value = values.find((v) => v.accountId === a.id);
        return (
          <Section key={a.id} title={a.name} aside={<FreshnessNote account={a} freshness={freshness(a, ledger.today)} />} className="mt-10" data-testid={`investment-${a.id}`}>
            <p className="mb-2 text-xs text-muted-foreground">
              {a.institution} · {vals.length} valuations{a.type === "retirement" ? ", sent quarterly" : ""}
            </p>
            {value?.asOf ? (
              <p className="mb-3 text-2xl tabular-nums" data-testid="account-value">
                {money(value.valueCents, { whole: true })} <span className="text-xs text-muted-foreground">on {formatDate(value.asOf)}</span>
              </p>
            ) : null}
            {periods.length === 0 ? (
              <p className="text-sm text-muted-foreground">Change in value appears once there are two valuations to compare.</p>
            ) : (
            <>
            <ValueChart data={vals.map((v) => ({ label: formatDate(v.asOf), value: v.balanceCents / 100 }))} />
            <table className="mt-3 w-full table-fixed text-xs sm:text-sm" data-testid="value-change-table">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1 font-normal">Period</th>
                  <th className="py-1 text-right font-normal">Contributions</th>
                  <th className="py-1 text-right font-normal">Market change</th>
                  <th className="py-1 text-right font-normal">Change in value</th>
                </tr>
              </thead>
              <tbody>
                {[...periods].reverse().map((p) => (
                  <tr key={p.to} className="border-t border-border/60" data-period={monthKey(p.to)}>
                    <td className="py-1">{periodLabel(p)}</td>
                    <td className="py-1 text-right tabular-nums">{money(p.contributionsCents, { whole: true, signed: true })}</td>
                    <td className="py-1 text-right tabular-nums" data-testid="market-change">
                      {money(p.marketChangeCents, { whole: true, signed: true })}
                    </td>
                    <td className="py-1 text-right tabular-nums">{money(p.changeCents, { whole: true, signed: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </>
            )}
          </Section>
        );
      })}
    </>
  );
}
