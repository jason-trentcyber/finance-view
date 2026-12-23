import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type DbHandle } from "@/db/client";
import { loadBaseSnapshot, newVisitorState, type BaseSnapshot, type VisitorState } from "@/demo/visitor-state";
import { seedSynthetic } from "@/synthetic/seed";
import type { CorrectionInput } from "@/server/corrections";

// Issue #29: what the browser is told when a write is refused, in the database path and in the demo.

const world = vi.hoisted(() => ({ demo: false, h: undefined as unknown, base: undefined as unknown, visitor: undefined as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The actions ask who the request is from through a server-only module; here login is off, as it is unless switched on.
vi.mock("server-only", () => ({}));
vi.mock("@/server/db", () => ({ getDb: async () => (world.h as DbHandle).db }));
vi.mock("@/server/demo", () => ({
  isDemo: () => world.demo,
  demoBase: async () => world.base as BaseSnapshot,
  visitorForWrite: async () => world.visitor as VisitorState,
  visitorStore: () => ({ changed: () => {} }),
  forgetVisitor: async () => {},
}));

const { correctAction, linkTransferAction, undoAction, unlinkTransferAction } = await import("./actions");

let h: DbHandle;
let stall: number;
const logged = vi.spyOn(console, "error").mockImplementation(() => {});
beforeAll(async () => {
  h = await openTestDb();
  await seedSynthetic(h.db);
  world.h = h;
  world.base = await loadBaseSnapshot(h.db);
  stall = (world.base as BaseSnapshot).ledger.transactions.find((t) => t.originalDescription === "SQ *MRKT STALL 7")!.id;
});
beforeEach(() => {
  world.visitor = newVisitorState("actions", 0);
  logged.mockClear();
});
afterAll(async () => {
  logged.mockRestore();
  await h.close();
});

const TOO_BIG = 3_000_000_000;
const NOT_SAVED = { ok: false, error: "That could not be saved." };

for (const demo of [false, true]) {
  describe(demo ? "in the demo" : "against the database", () => {
    beforeEach(() => {
      world.demo = demo;
    });

    it("input the schema refuses becomes 'That could not be saved.', with nothing of the schema sent to the browser", async () => {
      const refused = [
        // A field that is not the person's to change.
        await correctAction({ transactionId: stall, readableName: "Stall", categoryId: "groceries", amountCents: 1 } as unknown as CorrectionInput),
        await correctAction({ transactionId: stall, readableName: "x".repeat(81), categoryId: "groceries" }),
        // Ids no row could have.
        await correctAction({ transactionId: TOO_BIG, readableName: "Stall", categoryId: "groceries" }),
        await unlinkTransferAction(TOO_BIG, stall),
        await linkTransferAction(stall, TOO_BIG),
      ];
      for (const r of refused) {
        expect(r).toEqual(NOT_SAVED);
        expect(JSON.stringify(r)).not.toMatch(/amountCents|unrecognized|too_big|2147483647|expected|path|Failed query/i);
      }
      // The detail goes to the server's log, once per refusal, as a schema error rather than one from the database.
      expect(logged).toHaveBeenCalledTimes(refused.length);
      for (const [error] of logged.mock.calls) expect((error as Error).name).toBe("ZodError");
    });

    it("an undo of an id no correction could have is an unknown correction", async () => {
      for (const id of [TOO_BIG, 0, -1, 1.5, Number.NaN]) expect(await undoAction(id), String(id)).toEqual({ ok: false, error: "Unknown correction." });
      expect(logged).not.toHaveBeenCalled();
    });

    it("a refusal meant for the person is passed on in its own words", async () => {
      expect(await undoAction(77)).toEqual({ ok: false, error: "correction not found" });
      expect(await linkTransferAction(stall, stall)).toEqual({ ok: false, error: "a transaction cannot be paired with itself" });
      expect(await unlinkTransferAction(stall, stall)).toEqual({ ok: false, error: "this transaction is not part of a transfer" });
      expect(logged).not.toHaveBeenCalled();
    });
  });
}
