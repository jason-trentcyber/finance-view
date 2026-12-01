"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { money, moneyCompact } from "@/lib/format";
import { cn } from "@/lib/utils";

/*
 * Charts use the two data colours validated against the paper surface:
 * --chart-1 (blue) and --chart-2 (orange). One axis per chart, thin marks,
 * recessive grid, a hover tooltip on every chart, and a legend whenever there
 * is more than one series. Each chart has a table of the same numbers next to it.
 */

// Axis labels at 14 px, the same as body text, so a chart is never too small to read its axis.
// Recharts writes the tick colour as an inline style, so the theme's muted ink is passed here rather than by a class.
const axis = { tickLine: false, axisLine: false, tickMargin: 8, fontSize: 14, tick: { fill: "var(--muted-foreground)" } } as const;

/**
 * A chart's height: fixed by default; a widget on a dashboard that fits the screen
 * passes `fill`, so the chart takes whatever height the widget has left.
 */
const height = (fixed: string, fill?: boolean) => cn("aspect-auto w-full", fixed, fill && "fit:h-auto fit:min-h-36 fit:flex-1");
const tooltipMoney = (value: unknown) => money(Number(value) * 100, { whole: true });

export function NetWorthChart({ data, fill, className }: { data: { label: string; net: number }[]; fill?: boolean; className?: string }) {
  const config = { net: { label: "Net worth", color: "var(--chart-1)" } } satisfies ChartConfig;
  return (
    <ChartContainer config={config} className={cn(height("h-56", fill), className)} aria-label="Net worth at each month end">
      <AreaChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} strokeOpacity={0.5} />
        <XAxis dataKey="label" {...axis} minTickGap={24} />
        <YAxis {...axis} width={64} tickFormatter={(v: number) => moneyCompact(v * 100)} domain={["auto", "auto"]} />
        <ChartTooltip cursor={{ strokeWidth: 1 }} content={<ChartTooltipContent formatter={(v) => tooltipMoney(v)} />} />
        <Area dataKey="net" type="linear" stroke="var(--color-net)" strokeWidth={2} fill="var(--color-net)" fillOpacity={0.08} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
      </AreaChart>
    </ChartContainer>
  );
}

/**
 * Income as one bar; money out as a second bar stacked from spending and
 * loan payments, so the stack's height is everything that left. Loan payments
 * stay their own series: they are not spending.
 */
export function CashflowChart({ data, fill, className }: { data: { label: string; income: number; spending: number; loans: number }[]; fill?: boolean; className?: string }) {
  const config = {
    income: { label: "Income", color: "var(--chart-1)" },
    spending: { label: "Spending", color: "var(--chart-2)" },
    loans: { label: "Loan payments", color: "var(--chart-3)" },
  } satisfies ChartConfig;
  // A 2px paper-coloured edge separates the stacked segments.
  const gap = { stroke: "var(--background)", strokeWidth: 2 } as const;
  return (
    <ChartContainer config={config} className={cn(height("h-60", fill), className)} aria-label="Income, and money out split into spending and loan payments, by month">
      <BarChart data={data} margin={{ left: 4, right: 8, top: 8 }} barGap={2}>
        <CartesianGrid vertical={false} strokeOpacity={0.5} />
        <XAxis dataKey="label" {...axis} minTickGap={16} />
        <YAxis {...axis} width={64} tickFormatter={(v: number) => moneyCompact(v * 100)} />
        <ChartTooltip
          cursor={{ fillOpacity: 0.3 }}
          content={<ChartTooltipContent formatter={(v, name) => `${config[name as keyof typeof config]?.label ?? name} ${tooltipMoney(v)}`} />}
        />
        {/* Legend in series order (income, then the stack from the bottom up), not Recharts' default alphabetical order. */}
        <ChartLegend content={<ChartLegendContent />} itemSorter={null} />
        <Bar dataKey="income" stackId="in" fill="var(--color-income)" radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} />
        <Bar dataKey="spending" stackId="out" fill="var(--color-spending)" radius={[0, 0, 0, 0]} maxBarSize={18} isAnimationActive={false} {...gap} />
        <Bar dataKey="loans" stackId="out" fill="var(--color-loans)" radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} {...gap} />
      </BarChart>
    </ChartContainer>
  );
}

export function ValueChart({ data }: { data: { label: string; value: number }[] }) {
  const config = { value: { label: "Value", color: "var(--chart-1)" } } satisfies ChartConfig;
  return (
    <ChartContainer config={config} className={height("h-52")} aria-label="Investment account value at each valuation">
      <AreaChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} strokeOpacity={0.5} />
        <XAxis dataKey="label" {...axis} minTickGap={24} />
        <YAxis {...axis} width={64} tickFormatter={(v: number) => moneyCompact(v * 100)} domain={["auto", "auto"]} />
        <ChartTooltip cursor={{ strokeWidth: 1 }} content={<ChartTooltipContent formatter={(v) => tooltipMoney(v)} />} />
        <Area dataKey="value" type="linear" stroke="var(--color-value)" strokeWidth={2} fill="var(--color-value)" fillOpacity={0.08} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
      </AreaChart>
    </ChartContainer>
  );
}
