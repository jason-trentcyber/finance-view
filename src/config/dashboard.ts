import { z } from "zod";

/** The predefined widgets. Configuration can show, hide and reorder these and nothing else (ADR-0001). */
export const WIDGETS = [
  { id: "net-worth", title: "Net worth" },
  { id: "cashflow", title: "Monthly cashflow" },
  { id: "spending", title: "Spending by category" },
  { id: "recurring", title: "Recurring charges" },
  { id: "investments", title: "Investments" },
  { id: "accounts", title: "Accounts" },
] as const;

export type WidgetId = (typeof WIDGETS)[number]["id"];
const widgetIds = WIDGETS.map((w) => w.id) as [WidgetId, ...WidgetId[]];

const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export const dashboardConfigSchema = z
  .object({
    widgets: z
      .array(z.object({ id: z.enum(widgetIds), visible: z.boolean() }).strict())
      .refine((ws) => new Set(ws.map((w) => w.id)).size === ws.length, "each widget appears once"),
    filter: z
      .object({
        /** null means every account. */
        accountIds: z.array(z.string().min(1).max(64)).max(100).nullable(),
        /** Inclusive month range; null means everything there is. */
        range: z.object({ from: monthKey, to: monthKey }).strict().refine((r) => r.from <= r.to, "from is after to").nullable(),
        /** Accounts left out of net worth only. They still show everywhere else. A configuration saved before this existed has none. */
        notInNetWorth: z.array(z.string().min(1).max(64)).max(100).default([]),
      })
      .strict(),
  })
  .strict();

export type DashboardConfig = z.infer<typeof dashboardConfigSchema>;

export const DEFAULT_CONFIG: DashboardConfig = {
  widgets: WIDGETS.map((w) => ({ id: w.id, visible: true })),
  filter: { accountIds: null, range: null, notInNetWorth: [] },
};

/**
 * Makes a stored configuration complete: unknown widgets are dropped and any
 * widget added since it was saved is appended, visible.
 */
export function normalizeConfig(input: unknown): DashboardConfig {
  const parsed = dashboardConfigSchema.safeParse(input);
  if (!parsed.success) return DEFAULT_CONFIG;
  const seen = new Set(parsed.data.widgets.map((w) => w.id));
  return {
    widgets: [...parsed.data.widgets, ...WIDGETS.filter((w) => !seen.has(w.id)).map((w) => ({ id: w.id, visible: true }))],
    filter: parsed.data.filter,
  };
}
