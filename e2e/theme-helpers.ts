import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

export type Theme = "light" | "dark";
export const THEME_KEY = "fv-theme";
/** The two page backgrounds, as the browser reports them. */
export const BACKGROUND = { light: "rgb(247, 243, 234)", dark: "rgb(20, 29, 48)" } as const;

/** Chooses a theme in this page's browser before any page script runs, as a returning visitor would have. */
export async function chooseTheme(page: Page, pref: "system" | Theme) {
  await page.addInitScript(([key, value]) => window.localStorage.setItem(key!, value!), [THEME_KEY, pref]);
}

/** axe's colour-contrast rule at WCAG 2 AA. Returns one line per failing element. */
export async function axeContrast(page: Page): Promise<string[]> {
  // Measure what settles on screen, not a dialog part-way through fading in.
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      try {
        a.finish();
      } catch {}
    }
  });
  const result = await new AxeBuilder({ page }).withTags(["wcag2aa"]).withRules(["color-contrast"]).analyze();
  return result.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(" ")}: ${n.failureSummary?.split("\n").at(-1)?.trim()}`));
}

/*
 * A contrast check for what axe skips or cannot see: SVG text (chart axes),
 * colours with an opacity modifier, text faded by an ancestor's opacity, and
 * disabled controls (which WCAG exempts, but issue #9 does not). Colours are
 * resolved through a canvas, so any CSS colour syntax the browser accepts works.
 */
export async function computedContrast(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    // Measure what settles on screen, not a menu part-way through fading in. Endless animations cannot finish; they are left.
    for (const a of document.getAnimations()) {
      try {
        a.finish();
      } catch {}
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const over = (top: number[], bottom: number[]) => [0, 1, 2].map((i) => top[i]! * top[3]! + bottom[i]! * (1 - top[3]!));
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    /** The opaque colour behind an element: its own and its ancestors' backgrounds, composited. */
    const backdrop = (el: Element | null): number[] => {
      const layers: number[][] = [];
      for (let e = el; e; e = e.parentElement) {
        const c = rgba(getComputedStyle(e).backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] >= 1) break;
      }
      let base = [255, 255, 255];
      for (const l of layers.reverse()) base = over(l, base);
      return base;
    };
    const opacity = (el: Element | null) => {
      let o = 1;
      for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
      return o;
    };
    const describe = (el: Element) => `<${el.tagName.toLowerCase()} class="${String(el.getAttribute("class") ?? "").slice(0, 60)}">`;
    const fail: string[] = [];

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    while (walker.nextNode()) {
      const el = walker.currentNode.parentElement;
      const text = walker.currentNode.textContent?.trim();
      if (!el || !text || seen.has(el)) continue;
      seen.add(el);
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const s = getComputedStyle(el);
      const fg = rgba(el instanceof SVGElement ? s.fill : s.color);
      if (fg[3] === 0) continue;
      fg[3] *= opacity(el);
      const bg = backdrop(el instanceof SVGElement ? el.closest("[data-slot=chart]") : el);
      const size = Number.parseFloat(s.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
      const got = ratio(over(fg, bg), bg);
      if (got < (large ? 3 : 4.5)) fail.push(`${got.toFixed(2)}:1 "${text.slice(0, 30)}" ${describe(el)}`);
    }

    // Disabled controls, including icon-only ones with no text of their own.
    for (const el of Array.from(document.querySelectorAll("button:disabled, [aria-disabled=true]"))) {
      if (!el.checkVisibility()) continue;
      const fg = rgba(getComputedStyle(el).color);
      fg[3] *= opacity(el);
      const bg = backdrop(el);
      const got = ratio(over(fg, bg), bg);
      if (got < 4.5) fail.push(`${got.toFixed(2)}:1 disabled ${el.getAttribute("aria-label") ?? el.textContent?.trim()} ${describe(el)}`);
    }
    return fail;
  });
}

/**
 * Tabs through the page and measures each focus indicator (outline or ring
 * shadow) against what is behind the focused element. WCAG 2.2 asks for 3:1.
 */
export async function focusRings(page: Page, stops = 25): Promise<string[]> {
  // Start from nothing focused (a click could land on a dialog's overlay and close it).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const fail: string[] = [];
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      // Measure the ring as it ends up, not part-way through a fade-in transition.
      for (const a of el.getAnimations()) a.finish();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const rgba = (css: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "rgba(0,0,0,0)";
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
      };
      const lum = (c: number[]) => {
        const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      let bgEl: Element | null = el.parentElement;
      let bg = [255, 255, 255];
      for (; bgEl; bgEl = bgEl.parentElement) {
        const c = rgba(getComputedStyle(bgEl).backgroundColor);
        if (c[3]! >= 1) {
          bg = c;
          break;
        }
      }
      const s = getComputedStyle(el);
      const colours: number[][] = [];
      if (s.outlineStyle !== "none" && Number.parseFloat(s.outlineWidth) > 0) colours.push(rgba(s.outlineColor));
      // Ring shadows: "<colour> 0px 0px 0px <spread>", with a spread and a visible colour.
      for (const m of s.boxShadow.matchAll(/((?:rgba?|oklab|oklch|color)\([^)]*\))\s+0px\s+0px\s+0px\s+(\d+(?:\.\d+)?)px/g)) {
        if (Number(m[2]) > 0) colours.push(rgba(m[1]!));
      }
      const visible = colours.filter((c) => c[3]! > 0);
      const name = `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}"`;
      if (!visible.length) return { name, ratio: 0 };
      const best = Math.max(
        ...visible.map((c) => {
          const mixed = [0, 1, 2].map((i) => c[i]! * c[3]! + bg[i]! * (1 - c[3]!));
          const [x, y] = [lum(mixed), lum(bg)].sort((p, q) => q - p);
          return (x! + 0.05) / (y! + 0.05);
        }),
      );
      return { name, ratio: best };
    });
    if (r && r.ratio < 3) fail.push(`${r.name}: focus indicator ${r.ratio.toFixed(2)}:1`);
  }
  return fail;
}

/** sRGB "rgb(r, g, b)" to OKLab, for colour differences (ΔE ×100) between chart series. */
export function oklab(css: string): [number, number, number] {
  const [r, g, b] = (css.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r! + 0.5363325363 * g! + 0.0514459929 * b!);
  const m = Math.cbrt(0.2119034982 * r! + 0.6806995451 * g! + 0.1073969566 * b!);
  const s = Math.cbrt(0.0883024619 * r! + 0.2817188376 * g! + 0.6299787005 * b!);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export const deltaE = (a: string, b: string) => Math.hypot(...oklab(a).map((v, i) => (v - oklab(b)[i]!) * 100));
export function contrastRatio(a: string, b: string) {
  const lum = (css: string) => {
    const [r, g, b] = (css.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}
/** Hue in degrees, from OKLab. */
export const hue = (css: string) => {
  const [, a, b] = oklab(css);
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
};
