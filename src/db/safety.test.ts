import { spawnSync } from "node:child_process";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { openDb, openTestDb } from "./client";
import { DatabaseSafetyError, ensureSynthetic, hasAnyData, isMarkedSynthetic, postgresIsMarkedSynthetic, resetDatabase, seedingAllowed } from "./safety";
import { seedSynthetic } from "@/synthetic/seed";

describe("seeding needs an explicit opt-in", () => {
  it("is on by default only for PGlite", () => {
    expect(seedingAllowed("pglite", {})).toBe(true);
    expect(seedingAllowed("postgres", {})).toBe(false);
    expect(seedingAllowed("postgres", { FV_SEED_SYNTHETIC: "true" })).toBe(true);
    expect(seedingAllowed("pglite", { FV_SEED_SYNTHETIC: "0" })).toBe(false);
    expect(() => seedingAllowed("postgres", { FV_SEED_SYNTHETIC: "maybe" })).toThrow(DatabaseSafetyError);
  });

  it("refuses to seed an empty database without the opt-in, and leaves it empty", async () => {
    const h = await openTestDb();
    const seed = vi.fn(seedSynthetic);
    await expect(ensureSynthetic(h.db, "postgres", seed, {})).rejects.toThrow(/synthetic seeding is not enabled/);
    await expect(ensureSynthetic(h.db, "pglite", seed, { FV_SEED_SYNTHETIC: "false" })).rejects.toThrow(DatabaseSafetyError);
    expect(seed).not.toHaveBeenCalled();
    expect(await hasAnyData(h.db)).toBe(false);

    expect(await ensureSynthetic(h.db, "pglite", seed, {})).toBe("seeded");
    expect(await isMarkedSynthetic(h.db)).toBe(true);
    // A database with data is left alone, opt-in or not.
    expect(await ensureSynthetic(h.db, "postgres", seed, { FV_SEED_SYNTHETIC: "true" })).toBe("present");
    expect(seed).toHaveBeenCalledTimes(1);
    await h.close();
  });

  it("refuses to remove a PGlite directory outside the project", async () => {
    await expect(resetDatabase({ dir: "../elsewhere", cwd: "/home/user/finance-view" })).rejects.toThrow(/outside the project/);
  });
});

// These need a real Postgres server, because they are about DATABASE_URL.
// CI provides one; without it locally they are skipped, and in CI that is an error.
const url = process.env.TEST_DATABASE_URL;
if (process.env.CI && !url) throw new Error("TEST_DATABASE_URL must be set in CI for the DATABASE_URL safety tests");

describe.skipIf(!url)("DATABASE_URL safety (real Postgres)", () => {
  const admin = url ? postgres(url, { max: 1, onnotice: () => {} }) : null!;
  const wipe = () => admin.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  const run = (args: string[], env: Record<string, string>) =>
    spawnSync("npx", ["tsx", "scripts/setup-db.ts", ...args], { encoding: "utf8", env: { ...process.env, ...env, FV_SEED_SYNTHETIC: env.FV_SEED_SYNTHETIC ?? "" } });

  beforeEach(wipe);
  afterAll(async () => {
    await wipe();
    await admin.end();
  });

  it("db:reset refuses a database that holds data but no synthetic marker, and changes nothing", async () => {
    await admin.unsafe("create table household_ledger (id int primary key, note text); insert into household_ledger values (1, 'not synthetic');");
    await expect(resetDatabase({ url, dir: ".pglite" })).rejects.toThrow(/not marked as the synthetic household/);

    const r = run(["--reset"], { DATABASE_URL: url! });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/refused: Refusing to reset the database at DATABASE_URL/);
    expect(await admin`select note from household_ledger`).toEqual([{ note: "not synthetic" }]);
  });

  it("db:reset refuses an empty database too: no marker, no reset", async () => {
    expect(await postgresIsMarkedSynthetic(url!)).toBe(false);
    const r = run(["--reset"], { DATABASE_URL: url! });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Refusing to reset the database at DATABASE_URL/);
  });

  it("db:reset refuses when the marker row says something other than synthetic", async () => {
    const h = await openDb({ url });
    await seedSynthetic(h.db);
    await h.close();
    await admin`update household_meta set value = 'real' where key = 'dataset'`;
    await expect(resetDatabase({ url, dir: ".pglite" })).rejects.toThrow(DatabaseSafetyError);
    expect(await admin`select count(*)::int as n from accounts`).toEqual([{ n: 10 }]);
  });

  it("opening an empty DATABASE_URL database does not seed it without the opt-in", async () => {
    const r = run([], { DATABASE_URL: url! });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/synthetic seeding is not enabled/);
    expect(await admin`select count(*)::int as n from accounts`).toEqual([{ n: 0 }]);
  });

  it("with the opt-in it seeds and marks the database, and then db:reset is allowed", async () => {
    const seeded = run([], { DATABASE_URL: url!, FV_SEED_SYNTHETIC: "true" });
    expect(seeded.status, seeded.stderr).toBe(0);
    expect(await postgresIsMarkedSynthetic(url!)).toBe(true);

    const reset = run(["--reset"], { DATABASE_URL: url!, FV_SEED_SYNTHETIC: "true" });
    expect(reset.status, reset.stderr).toBe(0);
    expect(reset.stdout).toMatch(/database ready \(DATABASE_URL\): synthetic household seed/);
  });
});
