/**
 * Milestone 2, check 3: creates many demo visitors against a running demo and
 * reports how much memory the server used (ADR-0005).
 *
 *   npx tsx scripts/demo-load-test.ts --url http://127.0.0.1:3300 [--visitors 500] [--concurrency 20] [--container fv]
 *
 * One real browser session records the requests the interface makes for a
 * correction with a rule, hiding a widget and dismissing a recurring charge.
 * Each simulated visitor then replays those requests under its own visitor
 * cookie and loads two pages, then connects an MCP client to /api/mcp, with no
 * cookie, as an assistant would (ADR-0008), and asks three questions. The
 * server's own RSS is sampled from
 * /api/health throughout; with --container, the container's cgroup peak is
 * read too. Exits non-zero if any request fails or memory reaches the limit.
 */
import { execFileSync } from "node:child_process";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { chromium } from "@playwright/test";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1]!);
const BASE = args.get("url") ?? "http://127.0.0.1:3300";
const VISITORS = Number(args.get("visitors") ?? 500);
const CONCURRENCY = Number(args.get("concurrency") ?? 20);
const CONTAINER = args.get("container");
const LIMIT_MIB = Number(args.get("limit-mib") ?? 512);

interface Recorded {
  label: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

async function record(): Promise<Recorded[]> {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const recorded: Recorded[] = [];
  let label = "";
  page.on("request", (r) => {
    const h = r.headers();
    if (r.method() === "POST" && h["next-action"]) {
      const headers = { ...h };
      delete headers.cookie;
      recorded.push({ label, url: r.url(), headers, body: r.postData() ?? "" });
    }
  });

  label = "correct with a rule";
  await page.goto(`${BASE}/review`);
  const row = page.getByTestId("transaction").filter({ hasText: "SQ *MRKT STALL 7" });
  await row.getByTestId("correct").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Market stall");
  await dialog.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option", { name: "Groceries" }).click();
  await dialog.getByRole("checkbox", { name: /Make a rule/ }).click();
  await dialog.getByTestId("save-correction").click();
  await dialog.waitFor({ state: "hidden" });

  label = "hide a widget";
  await page.goto(`${BASE}/`);
  await page.getByTestId("customize").click();
  await page.getByRole("dialog").getByRole("switch", { name: "Show Monthly cashflow" }).click();
  await page.getByRole("dialog").getByTestId("save-config").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });

  label = "dismiss a recurring charge";
  await page.goto(`${BASE}/recurring`);
  await page.getByRole("button", { name: /^Dismiss / }).first().click();
  await page.getByRole("button", { name: /Clear decision/ }).first().waitFor();
  await browser.close();

  const labels = recorded.map((r) => r.label);
  for (const want of ["correct with a rule", "hide a widget", "dismiss a recurring charge"]) {
    if (!labels.includes(want)) throw new Error(`no action request recorded for "${want}"`);
  }
  return recorded.filter((r, i) => labels.indexOf(r.label) === i);
}

const health = async () => (await (await fetch(`${BASE}/api/health`)).json()) as { visitors: { visitors: number; weight: number; evicted: number }; memory: { rssMiB: number } };

function cgroupPeakMiB(): number | null {
  if (!CONTAINER) return null;
  for (const file of ["/sys/fs/cgroup/memory.peak", "/sys/fs/cgroup/memory/memory.max_usage_in_bytes"]) {
    try {
      return Math.round(Number(execFileSync("docker", ["exec", CONTAINER, "cat", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()) / 1048576);
    } catch {
      // try the next cgroup version's file
    }
  }
  return null;
}

async function main() {
  const actions = await record();
  const before = await health();
  console.log(`recorded ${actions.length} actions; before: ${JSON.stringify(before)}`);

  let peakRss = before.memory.rssMiB;
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      peakRss = Math.max(peakRss, (await health()).memory.rssMiB);
      await new Promise((r) => setTimeout(r, 200));
    }
  })();

  let failures = 0;
  let mcpCalls = 0;
  let next = 0;
  const QUESTIONS: [string, Record<string, unknown>][] = [
    ["cashflow", {}],
    ["search_transactions", { query: "cafe", page_size: 200 }],
    ["net_worth", { interval: "daily" }],
  ];
  const askMcp = async () => {
    const client = new Client({ name: "demo-load-test", version: "0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/api/mcp`)));
      for (const [name, toolArgs] of QUESTIONS) {
        const r = await client.callTool({ name, arguments: toolArgs });
        mcpCalls++;
        if (r.isError) failures++;
      }
    } catch (error) {
      console.error(`MCP: ${(error as Error).message}`);
      failures++;
    } finally {
      await client.close().catch(() => {});
    }
  };
  const started = Date.now();
  const one = async () => {
    let cookie = "";
    for (const a of actions) {
      const res = await fetch(a.url, { method: "POST", headers: { ...a.headers, ...(cookie && { cookie }) }, body: a.body });
      const text = await res.text();
      const set = res.headers.get("set-cookie")?.match(/fv_visitor=[^;]+/)?.[0];
      if (set) cookie = set;
      if (!res.ok || !text.includes('"ok":true')) failures++;
    }
    if (!cookie) failures++;
    for (const path of ["/", "/transactions"]) {
      const res = await fetch(`${BASE}${path}`, { headers: { cookie } });
      await res.text();
      if (!res.ok) failures++;
    }
    await askMcp();
  };
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < VISITORS) {
        next++;
        await one();
      }
    }),
  );
  sampling = false;
  await sampler;
  const after = await health();
  const cgroup = cgroupPeakMiB();

  console.log(`visitors created: ${VISITORS} in ${((Date.now() - started) / 1000).toFixed(1)}s, ${CONCURRENCY} at a time`);
  console.log(`MCP tool calls answered: ${mcpCalls}`);
  console.log(`failed requests: ${failures}`);
  console.log(`after: ${JSON.stringify(after)}`);
  console.log(`peak server RSS (sampled from /api/health): ${peakRss} MiB`);
  if (cgroup !== null) console.log(`peak container memory (cgroup): ${cgroup} MiB of a ${LIMIT_MIB} MiB limit`);
  const peak = Math.max(peakRss, cgroup ?? 0);
  if (failures > 0 || peak >= LIMIT_MIB) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
