/*
 * The colour theme. A person's choice (system, light or dark) is kept in their
 * browser's localStorage, not in the household's dashboard configuration, so two
 * people sharing an instance each keep their own.
 *
 * THEME_SCRIPT runs inline in <head>, before the body is parsed, so the first
 * frame already has the right theme: a dark-theme visitor never sees a light one.
 * It sets data-theme ("light" | "dark", what is shown) and data-theme-preference
 * ("system" | "light" | "dark", what was chosen) on <html>. With "system" it
 * follows prefers-color-scheme and changes live when the device setting does.
 * It also follows a choice made in another tab.
 */

export const THEME_KEY = "fv-theme";
export const THEME_PREFERENCES = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const THEME_SCRIPT = `(function () {
  var key = ${JSON.stringify(THEME_KEY)};
  var root = document.documentElement;
  var media = window.matchMedia("(prefers-color-scheme: dark)");
  var valid = function (v) { return v === "light" || v === "dark" ? v : "system"; };
  var pref = "system";
  try { pref = valid(localStorage.getItem(key)); } catch (e) {}
  var apply = function () {
    var theme = pref === "system" ? (media.matches ? "dark" : "light") : pref;
    root.setAttribute("data-theme", theme);
    root.setAttribute("data-theme-preference", pref);
    root.style.colorScheme = theme;
  };
  apply();
  media.addEventListener("change", apply);
  window.addEventListener("storage", function (e) { if (e.key === key) { pref = valid(e.newValue); apply(); } });
  window.__setThemePreference = function (next) {
    pref = valid(next);
    try { localStorage.setItem(key, pref); } catch (e) {}
    apply();
  };
})();`;
