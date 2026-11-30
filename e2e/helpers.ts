import type { Page } from "@playwright/test";

/**
 * Everything on the page that scrolls sideways: the document itself, or any
 * element with its own horizontal scrollbar. An empty list means nothing does.
 */
export async function sidewaysScroll(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth) found.push(`document: ${doc.scrollWidth}px wide in a ${doc.clientWidth}px viewport`);
    window.scrollTo(400, window.scrollY);
    if (window.scrollX !== 0) found.push(`window scrolled sideways to ${window.scrollX}px`);
    window.scrollTo(0, window.scrollY);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      const s = getComputedStyle(el);
      if ((s.overflowX === "auto" || s.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 1 && el.offsetParent !== null) {
        found.push(`${el.tagName.toLowerCase()}.${el.className.toString().slice(0, 60)}: ${el.scrollWidth}px in ${el.clientWidth}px`);
      }
    }
    return found;
  });
}

export const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR ?? "test-results/screenshots";
