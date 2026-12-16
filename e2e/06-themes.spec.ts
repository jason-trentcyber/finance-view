import { expect, test, type Locator, type Page } from "@playwright/test";
import { freeTwoSavingsTransfers, SCREENSHOT_DIR, undoRecentCorrections } from "./helpers";
import { axeContrast, BACKGROUND, chooseTheme, computedContrast, contrastRatio, deltaE, focusRings, hue, THEME_KEY, type Theme } from "./theme-helpers";

// Issue #9: light, dark and match-my-device themes.

const PAGES = [
  { path: "/", ready: "widget-net-worth" },
  { path: "/transactions", ready: "transaction-list" },
  { path: "/review", ready: "transaction-list" },
  { path: "/recurring", ready: "recurring-row" },
  { path: "/investments", ready: "investment-summary" },
  { path: "/accounts", ready: "accounts-list" },
  { path: "/cashflow", ready: "categories-detail" },
  { path: "/budget", ready: "budget-total" },
];
const THEMES: Theme[] = ["light", "dark"];

const shown = (page: Page) => page.locator("html").getAttribute("data-theme");
const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const control = (page: Page) => page.getByTestId("theme-control");

test.describe("check 1: the choice sticks, per browser", () => {
  test("a three-way control on every page; the choice survives a reload and a new tab, and is not the household's", async ({ browser }) => {
    const context = await browser.newContext({ colorScheme: "light" });
    const page = await context.newPage();
    for (const p of PAGES) {
      await page.goto(p.path);
      await expect(control(page).getByRole("radio"), p.path).toHaveText(["System", "Light", "Dark"]);
    }
    // The default is match my device.
    await expect(control(page).getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");

    await page.goto("/");
    await control(page).getByRole("radio", { name: "Dark" }).click();
    expect(await shown(page)).toBe("dark");
    expect(await background(page)).toBe(BACKGROUND.dark);
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe("dark");

    await page.reload();
    expect(await shown(page)).toBe("dark");
    await expect(control(page).getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");

    const tab = await context.newPage();
    await tab.goto("/transactions");
    expect(await shown(tab)).toBe("dark");
    expect(await background(tab)).toBe(BACKGROUND.dark);

    // Another person, another browser, same household: their theme is their own.
    const other = await browser.newContext({ colorScheme: "light" });
    const theirs = await other.newPage();
    await theirs.goto("/");
    expect(await shown(theirs)).toBe("light");
    await expect(control(theirs).getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");

    // Light, and back to system.
    await control(page).getByRole("radio", { name: "Light" }).click();
    expect(await shown(page)).toBe("light");
    await expect.poll(() => shown(tab), { message: "an open tab follows" }).toBe("light");
    await control(page).getByRole("radio", { name: "System" }).click();
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe("system");
    await other.close();
    await context.close();
  });

  test("the control is reachable on a phone, from the menu", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.goto("/transactions");
    await page.getByRole("button", { name: "Open navigation" }).click();
    await control(page).getByRole("radio", { name: "Dark" }).click();
    expect(await shown(page)).toBe("dark");
    await context.close();
  });
});

test.describe("check 2: system follows the device", () => {
  test("with System chosen, the page follows prefers-color-scheme and changes live", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    expect(await shown(page)).toBe("dark");
    expect(await background(page)).toBe(BACKGROUND.dark);

    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => shown(page)).toBe("light");
    expect(await background(page)).toBe(BACKGROUND.light);

    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => shown(page)).toBe("dark");
  });

  test("an explicit choice is not overridden by the device", async ({ page }) => {
    await chooseTheme(page, "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    expect(await shown(page)).toBe("light");
    await page.emulateMedia({ colorScheme: "light" });
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await shown(page)).toBe("light");
  });
});

test.describe("check 3: no flash of the wrong theme", () => {
  /** Records the theme and the canvas colour on every animation frame from the moment the document exists. */
  const RECORD = () => {
    type Frame = { body: boolean; theme: string | null; bg: string };
    const w = window as unknown as { __frames: Frame[]; __record: () => void };
    w.__frames = [];
    w.__record = () => {
      const start = performance.now();
      const tick = () => {
        const root = document.documentElement;
        if (root) w.__frames.push({ body: !!document.body, theme: root.getAttribute("data-theme"), bg: getComputedStyle(root).backgroundColor });
        if (performance.now() - start < 1500) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    w.__record();
  };
  type Frame = { body: boolean; theme: string | null; bg: string };
  const frames = async (page: Page) => {
    await page.waitForFunction(() => (window as unknown as { __frames: unknown[] }).__frames.length > 20);
    await page.waitForTimeout(1600);
    return (await page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames)).filter((f) => f.body);
  };

  for (const p of PAGES) {
    test(`${p.path} with dark chosen paints dark from the first frame`, async ({ page }) => {
      await chooseTheme(page, "dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.addInitScript(RECORD);
      await page.goto(p.path);
      const seen = await frames(page);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen[0], "first frame").toEqual({ body: true, theme: "dark", bg: BACKGROUND.dark });
      expect(seen.filter((f) => f.theme !== "dark" || f.bg !== BACKGROUND.dark)).toEqual([]);
    });
  }

  test("navigating between pages with dark chosen never shows a light frame", async ({ page }) => {
    await chooseTheme(page, "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(RECORD);
    await page.goto("/");
    await frames(page);
    for (const [link, ready] of [["Transactions", "transaction-list"], ["Recurring charges", "recurring-row"], ["Dashboard", "widget-net-worth"]] as const) {
      await page.evaluate(() => {
        const w = window as unknown as { __frames: unknown[]; __record: () => void };
        w.__frames = [];
        w.__record();
      });
      await page.getByRole("link", { name: link, exact: true }).first().click();
      await expect(page.getByTestId(ready).first()).toBeVisible();
      const seen = await frames(page);
      expect(seen.filter((f) => f.theme !== "dark" || f.bg !== BACKGROUND.dark), link).toEqual([]);
    }
  });

  test("the check catches a theme applied after the first paint", async ({ page }) => {
    // The same page, with the theme applied late instead of by the blocking script in <head>.
    await page.route("**/transactions", async (route) => {
      const response = await route.fetch();
      const original = await response.text();
      const blocking = /<script>\(function \(\) \{[^<]*fv-theme[^<]*<\/script>/;
      expect(original).toMatch(blocking);
      const html = original.replace(blocking, "").replace("</body>", `<script>setTimeout(function () { document.documentElement.setAttribute("data-theme", "dark"); }, 300)</script></body>`);
      expect(html).not.toMatch(blocking);
      await route.fulfill({ response, body: html });
    });
    await chooseTheme(page, "dark");
    await page.addInitScript(RECORD);
    await page.goto("/transactions");
    const seen = await frames(page);
    expect(seen.filter((f) => f.bg === BACKGROUND.light).length).toBeGreaterThan(0);
    expect(seen.at(-1)!.bg).toBe(BACKGROUND.dark);
  });
});

test("check 4 catches low-contrast text, chart axes, faded disabled controls and missing focus rings", async ({ page }) => {
  await chooseTheme(page, "dark");
  await page.goto("/");
  await expect(page.getByTestId("widget-net-worth").locator(".recharts-surface")).toBeVisible();
  await page.evaluate(() => {
    // Grey-on-navy text, an axis label in an ink that only works on paper, and a button faded the way shadcn fades disabled ones.
    const main = document.querySelector("main")!;
    main.insertAdjacentHTML("afterbegin", `<p style="color:#4a5160">Low-contrast note</p><button disabled style="opacity:.5">Faded</button><a href="#" id="no-ring" style="outline:none">No ring</a>`);
    document.querySelector(".recharts-yAxis-tick-labels text")!.setAttribute("style", "fill:#666");
  });
  const computed = (await computedContrast(page)).join("\n");
  expect(computed).toContain("Low-contrast note");
  expect(computed).toContain("disabled Faded");
  expect(computed).toMatch(/\$\d+K/);
  expect((await axeContrast(page)).length).toBeGreaterThan(0);
  expect((await focusRings(page, 20)).join("\n")).toContain("No ring");
});

for (const theme of THEMES) {
  test.describe(`in the ${theme} theme`, () => {
    test.beforeEach(async ({ page }) => {
      await chooseTheme(page, theme);
    });

    test(`check 4: no colour-contrast violations at WCAG AA on every page`, async ({ page }) => {
      for (const p of PAGES) {
        await page.goto(p.path);
        await expect(page.getByTestId(p.ready).first()).toBeVisible();
        expect(await shown(page)).toBe(theme);
        expect(await axeContrast(page), `axe ${p.path}`).toEqual([]);
        expect(await computedContrast(page), `computed ${p.path}`).toEqual([]);
      }
    });

    test("check 4: chart tooltips, dialogs, disabled controls, open menus and focus rings", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/");
      for (const widget of ["widget-net-worth", "widget-cashflow"]) {
        const chart = page.getByTestId(widget).locator(".recharts-surface");
        const box = (await chart.boundingBox())!;
        await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
        await expect(page.getByTestId(widget).locator(".recharts-tooltip-wrapper")).toBeVisible();
        expect(await axeContrast(page), `${widget} tooltip`).toEqual([]);
        expect(await computedContrast(page), `${widget} tooltip`).toEqual([]);
      }
      await page.mouse.move(0, 0);
      expect(await focusRings(page, 30), "focus rings on the dashboard").toEqual([]);

      // The customize dialog has disabled controls: the first widget cannot move up, the last cannot move down.
      await page.getByTestId("customize").click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("button", { name: "Move Net worth up" })).toBeDisabled();
      expect(await axeContrast(page), "customize dialog").toEqual([]);
      expect(await computedContrast(page), "customize dialog").toEqual([]);
      expect(await focusRings(page, 12), "focus rings in the dialog").toEqual([]);
      await dialog.getByTestId("range-from").click();
      await expect(page.getByRole("option").first()).toBeVisible();
      expect(await computedContrast(page), "open select").toEqual([]);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");

      // The correction dialog.
      await page.goto("/review");
      await page.getByTestId("correct").first().click();
      await expect(page.getByRole("dialog")).toBeVisible();
      expect(await axeContrast(page), "correction dialog").toEqual([]);
      expect(await computedContrast(page), "correction dialog").toEqual([]);

      // The same dialog on one side of a card payment, which adds the transfer section.
      await page.goto("/transactions?q=SUMMIT+CARD+SVCS+ONLINE+PMT");
      await page.getByTestId("correct").nth(1).click();
      await expect(page.getByRole("dialog").getByTestId("transfer-pair")).toBeVisible();
      expect(await axeContrast(page), "transfer section").toEqual([]);
      expect(await computedContrast(page), "transfer section").toEqual([]);
      await page.keyboard.press("Escape");

      // And on a side freed by "Not a transfer", which lists the transactions it could be linked to (#29).
      await freeTwoSavingsTransfers(page);
      await expect(page.getByTestId("other-side-hint").first()).toBeVisible();
      expect(await computedContrast(page), "freed rows").toEqual([]);
      await page.getByTestId("correct").first().click();
      await expect(page.getByRole("dialog").getByTestId("transfer-candidates").getByTestId("link-transfer")).toBeVisible();
      expect(await axeContrast(page), "candidate list").toEqual([]);
      expect(await computedContrast(page), "candidate list").toEqual([]);
      await page.keyboard.press("Escape");
      await undoRecentCorrections(page);
    });

    test("check 5: chart series are distinguishable from each other and the background; stale and uncertain marks read as warnings", async ({ page }) => {
      await page.goto("/");
      const bg = await background(page);
      const cashflow = page.getByTestId("widget-cashflow");
      await expect(cashflow.locator(".recharts-bar-rectangle")).toHaveCount(14 * 3);
      const series = await cashflow.locator(".recharts-bar").evaluateAll((layers) => layers.map((l) => getComputedStyle(l.querySelector(".recharts-bar-rectangle path")!).fill));
      const line = await page.getByTestId("widget-net-worth").locator(".recharts-area-curve").evaluate((e) => getComputedStyle(e).stroke);
      const bars = await page.getByTestId("widget-spending").locator("[data-series-mark]").first().evaluate((e) => getComputedStyle(e).backgroundColor);
      expect(series).toHaveLength(3);
      for (const c of [...series, line, bars]) expect(contrastRatio(c, bg), `${c} against ${bg}`).toBeGreaterThanOrEqual(3);
      // Neighbouring series: at least 15 apart in OKLab ΔE (×100), the normal-vision floor.
      for (let i = 0; i < series.length; i++) for (let j = i + 1; j < series.length; j++) expect(deltaE(series[i]!, series[j]!), `${series[i]} vs ${series[j]}`).toBeGreaterThanOrEqual(15);
      // The stacked segments are separated by a gap in the background colour.
      expect(await cashflow.locator(".recharts-bar").nth(1).locator("path").first().evaluate((e) => getComputedStyle(e).stroke)).toBe(bg);

      // Stale and uncertain marks: the warning colour, an amber hue, readable on their own fill, and a fill that stands off the page.
      const isWarning = async (el: Locator, name: string) => {
        await expect(el, name).toBeVisible();
        const { color, fill, token } = await el.evaluate((e) => {
          const probe = document.createElement("span");
          probe.style.color = "var(--status-warning)";
          document.body.append(probe);
          const token = getComputedStyle(probe).color;
          probe.remove();
          return { color: getComputedStyle(e).color, fill: getComputedStyle(e).backgroundColor, token };
        });
        expect(color, `${name} uses the warning colour`).toBe(token);
        expect(hue(color), `${name} hue is amber`).toBeGreaterThan(50);
        expect(hue(color), `${name} hue is amber`).toBeLessThan(100);
        expect(contrastRatio(color, fill), name).toBeGreaterThanOrEqual(4.5);
        expect(fill, name).not.toBe(bg);
      };
      const stale = page.getByTestId("widget-accounts").getByTestId("stale-badge").first();
      await isWarning(stale, "stale badge");
      await expect(stale.locator("svg"), "stale badge has an icon, not colour alone").toBeVisible();
      await isWarning(page.getByTestId("widget-recurring").getByTestId("price-change").first(), "price change");
      await page.goto("/review");
      await isWarning(page.getByTestId("transaction").first().getByText("Unnamed"), "unnamed transaction");
    });

    test("check 6: screenshots of the dashboard and transactions at desktop and 390 px", async ({ browser }) => {
      for (const [label, opts] of [
        ["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }],
        ["phone", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
      ] as const) {
        const context = await browser.newContext(opts);
        const page = await context.newPage();
        await chooseTheme(page, theme);
        for (const [name, path, ready] of [["dashboard", "/", "widget-net-worth"], ["transactions", "/transactions", "transaction-list"]] as const) {
          await page.goto(path);
          await expect(page.getByTestId(ready)).toBeVisible();
          expect(await shown(page)).toBe(theme);
          await page.screenshot({ path: `${SCREENSHOT_DIR}/${theme}-${label}-${name}.png`, fullPage: label === "phone" && name === "dashboard" });
        }
        await context.close();
      }
    });
  });
}
