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

/** How far the document is taller than the viewport, in px; 0 means no vertical scroll. */
export async function verticalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    window.scrollTo(window.scrollX, 10_000);
    const scrolled = window.scrollY;
    window.scrollTo(window.scrollX, 0);
    return Math.max(doc.scrollHeight - doc.clientHeight, document.body.scrollHeight - doc.clientHeight, scrolled);
  });
}

/**
 * Every piece of visible text, HTML or SVG (chart axes, legends, badges), set
 * smaller than `min` px. An empty list means none is.
 */
export async function smallText(page: Page, min = 14): Promise<string[]> {
  return page.evaluate((min) => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = node.textContent?.trim();
      const el = node.parentElement;
      if (!text || !el) continue;
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue; // visually hidden text for screen readers
      const size = Number.parseFloat(getComputedStyle(el).fontSize);
      if (size < min) found.push(`${size}px: "${text.slice(0, 40)}" in <${el.tagName.toLowerCase()} class="${String(el.getAttribute("class") ?? "").slice(0, 50)}">`);
    }
    return found;
  }, min);
}

/**
 * Every dashboard widget whose content reaches past the bottom of its own grid
 * cell, by how many px. A widget can overflow its cell without the page
 * scrolling, until a font renders a little larger (#14). An empty list means none does.
 */
export async function widgetOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    for (const cell of Array.from(document.querySelectorAll<HTMLElement>("[data-widget]"))) {
      const bottom = cell.getBoundingClientRect().bottom;
      let lowest = bottom;
      for (const el of Array.from(cell.querySelectorAll("*"))) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) lowest = Math.max(lowest, r.bottom);
      }
      if (lowest - bottom > 0.5) found.push(`${cell.dataset.widget}: ${Math.round((lowest - bottom) * 10) / 10}px past its cell`);
    }
    return found;
  });
}
