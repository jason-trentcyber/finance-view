import { SIGN_IN_PATH } from "./config";

const DASHBOARD = "/";
const HERE = "http://finance-view.invalid";

/**
 * Where a person lands after signing in: the path they asked for if it is a path
 * on this site, otherwise the dashboard. Anything a browser could read as another
 * site (`//host`, `/\host`, a scheme, a backslash or control character anywhere)
 * is the dashboard.
 */
export function safeDestination(wanted: unknown): string {
  if (typeof wanted !== "string" || wanted.length === 0 || wanted.length > 2000) return DASHBOARD;
  if (wanted[0] !== "/" || wanted[1] === "/" || wanted[1] === "\\") return DASHBOARD;
  // Browsers treat a backslash as a slash and drop tabs and newlines, so neither is allowed anywhere.
  if (/[\\\u0000-\u001f\u007f]/.test(wanted)) return DASHBOARD;
  let url: URL;
  try {
    url = new URL(wanted, HERE);
  } catch {
    return DASHBOARD;
  }
  if (url.origin !== HERE || url.username || url.password) return DASHBOARD;
  if (url.pathname.startsWith("//")) return DASHBOARD;
  if (url.pathname === SIGN_IN_PATH) return DASHBOARD;
  return `${url.pathname}${url.search}${url.hash}`;
}
