import "server-only";
import { cookies, headers } from "next/headers";
import { readFile } from "node:fs/promises";
import { loadBaseSnapshot, snapshotFromFile, type BaseSnapshot, type SnapshotFile, type VisitorState } from "@/demo/visitor-state";
import { VisitorStore } from "@/demo/visitor-store";
import { getDb } from "./db";

/*
 * Demo mode (FV_DEMO=true): the public demo's visitor isolation (ADR-0005).
 * Every visitor starts from one shared, frozen snapshot of the synthetic
 * household. Each visitor is a random id in a cookie, and their changes live
 * in memory in the store. Nothing is written anywhere else.
 *
 * The image ships the snapshot as a file (FV_DEMO_SNAPSHOT, written by
 * scripts/demo-snapshot.ts at build time), so the running demo starts no
 * database. Without it, the snapshot is read from the usual database once.
 */

export const VISITOR_COOKIE = "fv_visitor";

export function isDemo(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const v = env.FV_DEMO?.trim().toLowerCase();
  if (!v || v === "false" || v === "0" || v === "no") return false;
  if (v === "true" || v === "1" || v === "yes") return true;
  throw new Error(`FV_DEMO must be true or false, not "${env.FV_DEMO}"`);
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, not "${raw}"`);
  return n;
}

const g = globalThis as unknown as { __fvDemo?: { store: VisitorStore; base?: Promise<BaseSnapshot> } };

export function visitorStore(): VisitorStore {
  g.__fvDemo ??= {
    store: new VisitorStore({
      maxVisitors: intEnv("FV_DEMO_MAX_VISITORS", 2000),
      maxWeight: intEnv("FV_DEMO_MAX_WEIGHT", 1_000_000),
      idleMs: intEnv("FV_DEMO_IDLE_HOURS", 24) * 3_600_000,
    }),
  };
  return g.__fvDemo.store;
}

/** The shared synthetic household. Refuses anything not marked synthetic. */
export function demoBase(): Promise<BaseSnapshot> {
  visitorStore();
  g.__fvDemo!.base ??= (async () => {
    const file = process.env.FV_DEMO_SNAPSHOT;
    if (file) return snapshotFromFile(JSON.parse(await readFile(file, "utf8")) as SnapshotFile);
    return loadBaseSnapshot(await getDb());
  })().catch((error) => {
    g.__fvDemo!.base = undefined;
    throw error;
  });
  return g.__fvDemo!.base;
}

/** The current visitor's state, if they have one. Reading marks them active. */
export async function currentVisitor(): Promise<VisitorState | undefined> {
  return visitorStore().get((await cookies()).get(VISITOR_COOKIE)?.value);
}

/** The current visitor's state, created on their first change. Only callable from a server action. */
export async function visitorForWrite(): Promise<VisitorState> {
  const existing = await currentVisitor();
  if (existing) return existing;
  const state = visitorStore().create();
  const proto = (await headers()).get("x-forwarded-proto");
  (await cookies()).set(VISITOR_COOKIE, state.id, {
    httpOnly: true,
    sameSite: "lax",
    secure: proto === "https",
    path: "/",
    maxAge: 7 * 24 * 3600,
  });
  return state;
}

/** Start over: forgets the visitor's state and their id at once. */
export async function forgetVisitor() {
  const jar = await cookies();
  visitorStore().delete(jar.get(VISITOR_COOKIE)?.value);
  jar.delete(VISITOR_COOKIE);
}
