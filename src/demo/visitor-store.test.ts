import { describe, expect, it } from "vitest";
import { VisitorStore, VISITOR_ID } from "./visitor-store";

const HOUR = 3_600_000;

function store(options: Partial<{ maxVisitors: number; maxWeight: number }> = {}) {
  let t = 0;
  const s = new VisitorStore({ maxVisitors: options.maxVisitors ?? 100, maxWeight: options.maxWeight ?? 1_000_000, idleMs: 24 * HOUR, now: () => t });
  return { s, advance: (ms: number) => (t += ms) };
}

describe("check 2: state that never goes away", () => {
  it("a visitor idle for 24 hours is gone; one active within 24 hours is kept", () => {
    const { s, advance } = store();
    const idle = s.create();
    const active = s.create();
    advance(23 * HOUR);
    expect(s.get(active.id)).toBe(active);
    advance(1 * HOUR + 1);
    expect(s.get(idle.id)).toBeUndefined();
    expect(s.get(active.id)).toBe(active);
    expect(s.stats().visitors).toBe(1);
  });

  it("start over removes the state at once", () => {
    const { s } = store();
    const v = s.create();
    s.delete(v.id);
    expect(s.get(v.id)).toBeUndefined();
    expect(s.stats()).toMatchObject({ visitors: 0, weight: 0 });
  });

  it("ids are random v4 UUIDs, and anything else is not looked up", () => {
    const { s } = store();
    const a = s.create();
    const b = s.create();
    expect(a.id).toMatch(VISITOR_ID);
    expect(a.id).not.toBe(b.id);
    expect(s.get("../../etc/passwd")).toBeUndefined();
    expect(s.get(undefined)).toBeUndefined();
  });
});

describe("check 3: memory that grows with visitors", () => {
  it("the number of live states is capped, and the visitor idle longest is the one evicted", () => {
    const { s, advance } = store({ maxVisitors: 3 });
    const [a, b, c] = [s.create(), s.create(), s.create()];
    advance(1000);
    s.get(a.id); // a is now the most recently active
    const d = s.create();
    expect(s.get(b.id)).toBeUndefined();
    expect([s.get(a.id), s.get(c.id), s.get(d.id)]).toEqual([a, c, d]);
    expect(s.stats()).toMatchObject({ visitors: 3, evicted: 1 });
  });

  it("the total size is capped: a heavy visitor pushes out the visitors idle longest, never itself", () => {
    const { s } = store({ maxWeight: 100 });
    const quiet = [s.create(), s.create(), s.create()];
    const heavy = s.create();
    for (let i = 0; i < 60; i++) heavy.decisions.set(`k${i}`, "dismissed");
    s.changed(heavy);
    expect(s.stats().weight).toBeLessThanOrEqual(100);
    expect(s.get(heavy.id)).toBe(heavy);
    for (let i = 0; i < 60; i++) heavy.decisions.set(`more${i}`, "dismissed");
    s.changed(heavy);
    expect(quiet.map((q) => s.get(q.id))).toEqual([undefined, undefined, undefined]);
    expect(s.get(heavy.id)).toBe(heavy);
  });
});
