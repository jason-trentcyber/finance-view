import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type DbHandle } from "@/db/client";
import { seedSynthetic } from "@/synthetic/seed";
import { OPEN_PATHS, SESSION_COOKIE } from "./config";
import { findMember, readMembersFile } from "./members";
import { issueSession } from "./session";
import { addMember, outsideFolder, REPOSITORY } from "./testing";

/*
 * Issue #77, checks 1, 11 and 12.
 *
 * Check 1, "a page that forgot to ask": with login on and no session, no page
 * under src/app and no server action returns household data. Nothing here names
 * a page or an action: the test walks src/app and reads every "use server" file
 * itself, so one added later is tested without anyone remembering to. Household
 * data is reached through the database, so "returns household data" is measured
 * as "opened the database": every page and action is first shown to open it
 * when a member asks, then shown not to when nobody does. A page or action the
 * test cannot see opening the database fails the first half until it is put on
 * the short list of things that hold none.
 */

const world = vi.hoisted(() => ({ cookie: undefined as string | undefined, h: undefined as unknown, dbOpened: 0, cookiesSet: [] as unknown[][] }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (name === "fv_session" && world.cookie !== undefined ? { name, value: world.cookie } : undefined),
    set: (...args: unknown[]) => void world.cookiesSet.push(args),
    delete: (...args: unknown[]) => void world.cookiesSet.push(args),
  }),
}));
vi.mock("@/server/db", () => ({
  getDb: async () => {
    world.dbOpened += 1;
    return (world.h as DbHandle).db;
  },
}));

/** Pages that hold nothing of the household, so they may be shown to nobody. */
const PAGES_WITHOUT_HOUSEHOLD = ["/sign-in"];
/** Route handlers answered without a session, and every key their answer may have. None says anything about the household. */
const OPEN_ROUTES: Record<string, string[]> = { "/api/health": ["status", "version", "demo", "memory"], "/api/live": ["status"] };
/** Server actions answered without a session: signing in and out. They must not open the database either. */
const ACTIONS_WITHOUT_HOUSEHOLD = ["src/auth/actions.ts#signInAction", "src/auth/actions.ts#signOutAction"];

const APP = path.join(REPOSITORY, "src", "app");
const SRC = path.join(REPOSITORY, "src");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** The URL path a file under src/app is served at: route groups dropped, a dynamic segment filled with "1". */
function urlOf(file: string): string {
  const segments = path.relative(APP, path.dirname(file)).split(path.sep).filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"));
  return `/${segments.map((s) => (s.startsWith("[") ? "1" : s)).join("/")}`;
}
const paramsOf = (file: string) => Object.fromEntries([...path.relative(APP, file).matchAll(/\[(?:\.\.\.)?(\w+)\]/g)].map((m) => [m[1]!, "1"]));

const appFiles = walk(APP).filter((f) => /\.(tsx?|jsx?|mjs)$/.test(f) && !/\.test\.tsx?$/.test(f));
const named = (name: string) => appFiles.filter((f) => path.basename(f).replace(/\.\w+$/, "") === name);
const pages = named("page");
const layouts = named("layout");
const routes = named("route");
const actionFiles = walk(SRC).filter((f) => /\.(tsx?|jsx?)$/.test(f) && !/\.test\.tsx?$/.test(f) && /["']use server["']/.test(readFileSync(f, "utf8")));

type Outcome = { redirect: string } | { notFound: true } | { value: unknown };
/** Runs a page, layout or action the way Next.js would and says how it ended: a redirect, a 404, or what it returned. */
async function outcome(run: () => unknown): Promise<Outcome> {
  try {
    return { value: await run() };
  } catch (error) {
    const digest = String((error as { digest?: unknown }).digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT;")) return { redirect: digest.split(";")[2]! };
    if (digest === "NEXT_HTTP_ERROR_FALLBACK;404") return { notFound: true };
    throw error;
  }
}
const render = async (file: string, extra: object = {}) => {
  const component = ((await import(/* @vite-ignore */ file)) as { default: (props: object) => unknown }).default;
  return outcome(() => component({ params: Promise.resolve(paramsOf(file)), searchParams: Promise.resolve({}), ...extra }));
};

const place = outsideFolder();
let h: DbHandle;
let session: string;
const logged = vi.spyOn(console, "error").mockImplementation(() => {});

beforeAll(async () => {
  h = await openTestDb();
  await seedSynthetic(h.db);
  world.h = h;
  await addMember(place.file, "ana", "synthetic-pass-ana-1");
});
/** A valid session for the member. Made afresh each time, because signing out, which this test also does, ends the ones before. */
function memberSession(): string {
  const file = readMembersFile(place.file)!;
  return issueSession(file, findMember(file, "ana")!, Date.now());
}
beforeEach(() => {
  session = memberSession();
  vi.unstubAllEnvs();
  vi.stubEnv("FV_DEMO", "");
  vi.stubEnv("FINANCE_VIEW_LOGIN", "required");
  vi.stubEnv("FINANCE_VIEW_USERS_FILE", place.file);
  world.cookie = undefined;
  world.dbOpened = 0;
  world.cookiesSet = [];
});
afterAll(async () => {
  vi.unstubAllEnvs();
  logged.mockRestore();
  place.remove();
  await h.close();
});

describe("what the test finds by itself", () => {
  it("finds the app's pages, layout, route handlers and server actions", () => {
    expect(pages.map(urlOf).sort()).toEqual(expect.arrayContaining(["/", "/accounts", "/budget", "/transactions", "/sign-in"]));
    expect(pages.length).toBeGreaterThanOrEqual(9);
    expect(layouts.map(urlOf)).toContain("/");
    expect(routes.map(urlOf).sort()).toEqual(expect.arrayContaining(["/api/health", "/api/live", "/api/mcp"]));
    expect(actionFiles.map((f) => path.relative(REPOSITORY, f)).sort()).toEqual(expect.arrayContaining(["src/app/actions.ts", "src/auth/actions.ts"]));
  });

  it("knows every kind of file under src/app that Next.js would serve or render", () => {
    // A new kind (an error page, a template, an icon route, a parallel-route default) has to be added to this test before it can be added to the app.
    const understood = new Set(["page", "layout", "route", "actions", "globals"]);
    const unknown = appFiles.filter((f) => !understood.has(path.basename(f).replace(/\.\w+$/, ""))).map((f) => path.relative(REPOSITORY, f));
    expect(unknown).toEqual([]);
  });

  it("can enumerate every server action: 'use server' only ever opens a file, never a function inside one", () => {
    for (const file of actionFiles) {
      const text = readFileSync(file, "utf8");
      expect(text.match(/["']use server["']/g), path.relative(REPOSITORY, file)).toHaveLength(1);
      expect(text.replace(/^(\s*(\/\/[^\n]*|\/\*[\s\S]*?\*\/))*\s*/, ""), path.relative(REPOSITORY, file)).toMatch(/^["']use server["'];?/);
    }
  });

  it("has no exception that is not also open in the proxy, and no stale one", () => {
    expect([...PAGES_WITHOUT_HOUSEHOLD, ...Object.keys(OPEN_ROUTES)].sort()).toEqual([...OPEN_PATHS].sort());
    for (const open of PAGES_WITHOUT_HOUSEHOLD) expect(pages.map(urlOf)).toContain(open);
    for (const open of Object.keys(OPEN_ROUTES)) expect(routes.map(urlOf)).toContain(open);
  });
});

describe("check 1: a page that forgot to ask", () => {
  for (const file of pages) {
    const url = urlOf(file);
    const holdsNothing = PAGES_WITHOUT_HOUSEHOLD.includes(url);

    it(`page ${url}: a member gets it${holdsNothing ? "" : ", and it reads the household"}`, async () => {
      world.cookie = session;
      const result = await render(file);
      if (holdsNothing) {
        // The sign-in page sends a member who is already signed in on to the dashboard.
        expect(result).toEqual({ redirect: "/" });
        expect(world.dbOpened).toBe(0);
      } else {
        expect(result).toHaveProperty("value");
        expect(world.dbOpened, "this test cannot see the page read the household, so it cannot show the page is closed").toBeGreaterThan(0);
      }
    });

    it(`page ${url}: with no session ${holdsNothing ? "it is shown, and reads nothing of the household" : "it goes to the sign-in page, and reads nothing of the household"}`, async () => {
      for (const cookie of [undefined, "", "v1.e30.forged", `${session}x`]) {
        world.cookie = cookie;
        world.dbOpened = 0;
        const result = await render(file);
        if (holdsNothing) expect(result, String(cookie)).toHaveProperty("value");
        else expect(result, String(cookie)).toEqual({ redirect: "/sign-in" });
        expect(world.dbOpened, String(cookie)).toBe(0);
      }
    });
  }

  for (const file of layouts) {
    it(`layout ${urlOf(file)}: reads the household for a member, and nothing of it with no session`, async () => {
      world.cookie = session;
      expect(await render(file, { children: null })).toHaveProperty("value");
      expect(world.dbOpened).toBeGreaterThan(0);
      world.cookie = undefined;
      world.dbOpened = 0;
      expect(await render(file, { children: null })).toHaveProperty("value");
      expect(world.dbOpened).toBe(0);
    });
  }

  for (const file of routes) {
    const url = urlOf(file);
    it(`route ${url}: with no session ${url in OPEN_ROUTES ? "answers, with nothing about the household" : "refuses, and reads nothing of the household"}`, async () => {
      const handlers = Object.entries((await import(/* @vite-ignore */ file)) as Record<string, unknown>).filter(([name]) => /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(name));
      expect(handlers.length).toBeGreaterThan(0);
      for (const [method, handler] of handlers) {
        world.dbOpened = 0;
        const response = await (handler as (request: Request, context: object) => Promise<Response> | Response)(new Request(`http://finance.test${url}`, { method }), { params: Promise.resolve(paramsOf(file)) });
        if (url in OPEN_ROUTES) {
          expect(response.status, method).toBe(200);
          const body = (await response.json()) as Record<string, unknown>;
          expect(Object.keys(body).filter((key) => !OPEN_ROUTES[url]!.includes(key)), method).toEqual([]);
        } else {
          expect([401, 403, 404], `${method} answered ${response.status}`).toContain(response.status);
          expect(world.dbOpened, method).toBe(0);
        }
      }
    });
  }

  for (const file of actionFiles) {
    const relative = path.relative(REPOSITORY, file);
    it(`every server action in ${relative}: goes ahead for a member, and refuses with no session without reading the household`, async () => {
      const { SIGN_IN_FIRST } = await import("@/auth/request");
      const exported = Object.entries((await import(/* @vite-ignore */ file)) as Record<string, unknown>);
      expect(exported.length).toBeGreaterThan(0);
      for (const [name, action] of exported) {
        // A "use server" file may only export async functions, and every one of them can be called from a browser.
        expect(typeof action, name).toBe("function");
        const call = () => outcome(() => (action as (...args: unknown[]) => unknown)(...(name === "signInAction" ? [{}, new FormData()] : [])));
        const open = ACTIONS_WITHOUT_HOUSEHOLD.includes(`${relative}#${name}`);

        // A member is not told to sign in, so the refusal below comes from the missing session and nothing else.
        world.cookie = memberSession();
        expect(await call(), `${name}, as a member`).not.toEqual({ value: { ok: false, error: SIGN_IN_FIRST } });

        for (const cookie of [undefined, "v1.e30.forged"]) {
          world.cookie = cookie;
          world.dbOpened = 0;
          const result = await call();
          if (!open) expect(result, name).toEqual({ value: { ok: false, error: SIGN_IN_FIRST } });
          expect(world.dbOpened, name).toBe(0);
        }
      }
    });
  }

  it("the actions that change the household are among those found, so a filter that finds nothing cannot pass", async () => {
    const names = (await Promise.all(actionFiles.map(async (file) => Object.keys((await import(/* @vite-ignore */ file)) as object)))).flat();
    expect(names).toEqual(expect.arrayContaining(["correctAction", "saveConfigAction", "setBudgetAction", "undoAction", "linkTransferAction", "unlinkTransferAction", "recurringDecisionAction", "startOverAction"]));
    expect(names.filter((n) => !ACTIONS_WITHOUT_HOUSEHOLD.some((a) => a.endsWith(`#${n}`))).length).toBeGreaterThanOrEqual(8);
  });

  describe("the proxy, which sees every request first", () => {
    const request = (url: string, init: { method?: string; cookie?: string } = {}) =>
      new NextRequest(`http://finance.test${url}`, { method: init.method ?? "GET", headers: init.cookie ? { cookie: `${SESSION_COOKIE}=${init.cookie}` } : {} });
    const passedOn = (response: Response) => response.headers.get("x-middleware-next") === "1";

    it("with no session, sends every page to the sign-in page and refuses every other request, except the open paths", async () => {
      const { proxy } = await import("@/proxy");
      const urls = [...pages, ...routes].map(urlOf);
      for (const url of [...urls, "/a-page-nobody-has-written-yet", "/api/a-route-nobody-has-written-yet", "/_next/data/x.json", "/sign-in/", "/sign-in/more", "/api/health/more", "/API/HEALTH"]) {
        const open = OPEN_PATHS.includes(url);
        const got = proxy(request(url));
        const posted = proxy(request(url, { method: "POST" }));
        const forged = proxy(request(url, { cookie: `${session}x` }));
        if (open) {
          expect(passedOn(got), url).toBe(true);
          continue;
        }
        expect(passedOn(got) || passedOn(posted) || passedOn(forged), url).toBe(false);
        expect(posted.status, url).toBe(401);
        if (url.startsWith("/api/")) expect(got.status, url).toBe(401);
        else {
          expect(got.status, url).toBe(307);
          expect(new URL(got.headers.get("location")!).pathname, url).toBe("/sign-in");
        }
        // And lets a member through, so it is the session that decides.
        expect(passedOn(proxy(request(url, { cookie: session }))), url).toBe(true);
      }
    });

    it("remembers where the person was going, query included", async () => {
      const { proxy } = await import("@/proxy");
      const location = new URL(proxy(request("/transactions?q=COFFEE&show=guesses")).headers.get("location")!);
      expect(location.searchParams.get("next")).toBe("/transactions?q=COFFEE&show=guesses");
      expect(new URL(proxy(request("/")).headers.get("location")!).search).toBe("");
    });

    it("runs on every path a page or a route handler is served at", async () => {
      const { config } = await import("@/proxy");
      expect(config.matcher).toHaveLength(1);
      const matcher = new RegExp(`^${config.matcher[0]}$`);
      for (const url of [...pages, ...routes].map(urlOf)) expect(matcher.test(url), url).toBe(true);
      expect(matcher.test("/_next/static/chunks/app.js")).toBe(false);
      // Only the build's own static files are left out: nothing else under /_next, and nothing that merely looks like them.
      for (const url of ["/_next/image", "/_next/data/x.json", "/_next/staticx", "/x/_next/static/y", "/_next"]) expect(matcher.test(url), url).toBe(true);
    });
  });
});

describe("check 12: the health check locked", () => {
  it("/api/health and /api/live answer without a session, through the proxy and from the handler, and say nothing about the household", async () => {
    const { proxy } = await import("@/proxy");
    for (const url of ["/api/health", "/api/live"]) {
      expect(proxy(new NextRequest(`http://finance.test${url}`)).headers.get("x-middleware-next"), url).toBe("1");
      const { GET } = (await import(/* @vite-ignore */ path.join(APP, url, "route.ts"))) as { GET: () => Promise<Response> | Response };
      const response = await GET();
      expect(response.status, url).toBe(200);
      const text = await response.text();
      expect(Object.keys(JSON.parse(text) as object).sort(), url).toEqual([...OPEN_ROUTES[url]!].sort());
      // Not who the members are, not whether login is on, not where the file is, and no figure from the ledger.
      expect(text).not.toMatch(/ana|member|login|users|synthetic|household|account|balance|\/tmp|fv-members/i);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
});

describe("check 11: the setting off, or the demo", () => {
  const off: [string, Record<string, string>][] = [
    ["unset", { FINANCE_VIEW_LOGIN: "" }],
    ["the demo, with the setting on", { FV_DEMO: "true", FINANCE_VIEW_LOGIN: "required" }],
    ["the demo, with a setting that would otherwise be an error", { FV_DEMO: "true", FINANCE_VIEW_LOGIN: "yes please" }],
  ];

  for (const [name, env] of off) {
    it(`${name}: nobody is asked who they are, and a session cookie is ignored, valid or forged`, async () => {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      const { identify } = await import("./identify");
      const { whoIsAsking, refusalToChange } = await import("@/auth/request");
      const { proxy } = await import("@/proxy");
      for (const cookie of [undefined, session, "v1.e30.forged"]) {
        world.cookie = cookie;
        expect(identify(cookie, Date.now())).toEqual({ kind: "open", mayChange: true });
        expect(await whoIsAsking()).toEqual({ kind: "open", mayChange: true });
        expect(await refusalToChange()).toBeUndefined();
        for (const url of [...pages, ...routes].map(urlOf)) {
          const response = proxy(new NextRequest(`http://finance.test${url}`, { headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {} }));
          expect(response.headers.get("x-middleware-next"), url).toBe("1");
          expect(response.headers.get("set-cookie"), url).toBeNull();
        }
      }
    });
  }

  it("unset: every page is shown as it is today, the sign-in page does not exist, and no action asks for a session", async () => {
    vi.stubEnv("FINANCE_VIEW_LOGIN", "");
    vi.stubEnv("FINANCE_VIEW_USERS_FILE", "");
    for (const cookie of [undefined, "v1.e30.forged"]) {
      world.cookie = cookie;
      for (const file of pages) {
        const result = await render(file);
        if (urlOf(file) === "/sign-in") expect(result).toEqual({ notFound: true });
        else expect(result, urlOf(file)).toHaveProperty("value");
      }
      for (const file of layouts) expect(await render(file, { children: null })).toHaveProperty("value");
    }
    const { SIGN_IN_FIRST } = await import("@/auth/request");
    const actions = (await import("@/app/actions")) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const [name, action] of Object.entries(actions)) expect(await action(), name).not.toEqual({ ok: false, error: SIGN_IN_FIRST });
    expect(world.cookiesSet).toEqual([]);
  });

  it("a setting that is neither unset nor 'required' is an error, not 'off'", async () => {
    const { loginRequired } = await import("./config");
    for (const wrong of ["true", "on", "1", "Required", "require", "yes"]) expect(() => loginRequired({ FINANCE_VIEW_LOGIN: wrong }), wrong).toThrow(/FINANCE_VIEW_LOGIN/);
    expect(loginRequired({})).toBe(false);
    expect(loginRequired({ FINANCE_VIEW_LOGIN: "" })).toBe(false);
    expect(loginRequired({ FINANCE_VIEW_LOGIN: " required " })).toBe(true);
    expect(loginRequired({ FINANCE_VIEW_LOGIN: "required", FV_DEMO: "true" })).toBe(false);
  });
});
