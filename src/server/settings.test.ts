import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openDb, openTestDb } from "@/db/client";
import { DEFAULT_CONFIG, normalizeConfig } from "@/config/dashboard";
import { freshness } from "@/domain/staleness";
import { loadLedger } from "./ledger";
import { seedSynthetic } from "@/synthetic/seed";
import { getDashboardConfig, saveDashboardConfig } from "./settings";

describe("check 10: configuration lost", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fv-settings-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("hidden and reordered widgets, an account filter, a date range and an account left out of net worth survive closing and reopening the database", async () => {
    const first = await openDb({ url: "", dir });
    await seedSynthetic(first.db);
    expect(await getDashboardConfig(first.db)).toEqual(DEFAULT_CONFIG);
    const config = {
      widgets: [
        { id: "recurring", visible: true },
        { id: "net-worth", visible: true },
        { id: "cashflow", visible: false },
        { id: "spending", visible: true },
        { id: "investments", visible: false },
        { id: "accounts", visible: true },
      ],
      filter: { accountIds: ["checking", "card-everyday"], range: { from: "2026-03", to: "2026-08" }, notInNetWorth: ["card-everyday"] },
    };
    await saveDashboardConfig(first.db, config);
    await first.close();

    const second = await openDb({ url: "", dir });
    expect(await getDashboardConfig(second.db)).toEqual(config);
    await second.close();
  });

  it("refuses unknown widgets, extra fields and a backwards range", async () => {
    const t = await openTestDb();
    const bad = [
      { ...DEFAULT_CONFIG, widgets: [{ id: "custom-chart", visible: true }] },
      { ...DEFAULT_CONFIG, layout: "grid" },
      { ...DEFAULT_CONFIG, filter: { accountIds: null, range: { from: "2026-05", to: "2026-01" } } },
      { ...DEFAULT_CONFIG, widgets: [{ id: "cashflow", visible: true }, { id: "cashflow", visible: false }] },
    ];
    for (const b of bad) await expect(saveDashboardConfig(t.db, b)).rejects.toThrow();
    await t.close();
  });

  it("a stored configuration missing a newer widget gets it appended, visible", () => {
    const cfg = normalizeConfig({ widgets: [{ id: "accounts", visible: false }], filter: DEFAULT_CONFIG.filter });
    expect(cfg.widgets[0]).toEqual({ id: "accounts", visible: false });
    expect(cfg.widgets).toHaveLength(DEFAULT_CONFIG.widgets.length);
  });
});

describe("check 11: stale data that looks current", () => {
  it("every account has a last update, and the ones past the threshold are stale", async () => {
    const t = await openTestDb();
    await seedSynthetic(t.db);
    const ledger = await loadLedger(t.db);
    const stale = ledger.accounts.filter((a) => freshness(a, ledger.today).stale).map((a) => a.id);
    for (const a of ledger.accounts) expect(a.lastUpdatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // The travel card stopped syncing on Nov 10, the 401(k) last reported on Oct 2, the home was last valued in April.
    expect(stale.sort()).toEqual(["card-travel", "home", "retirement"]);
    await t.close();
  });

  it("uses the threshold boundary exactly", () => {
    expect(freshness({ source: "synced", lastUpdatedAt: "2026-11-21T09:00:00Z" }, "2026-11-28").stale).toBe(false);
    expect(freshness({ source: "synced", lastUpdatedAt: "2026-11-20T09:00:00Z" }, "2026-11-28").stale).toBe(true);
  });
});
