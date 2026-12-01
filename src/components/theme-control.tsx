"use client";

import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { THEME_PREFERENCES, type ThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";

declare global {
  interface Window {
    __setThemePreference?: (next: ThemePreference) => void;
  }
}

const LABELS = { system: { label: "System", icon: Monitor }, light: { label: "Light", icon: Sun }, dark: { label: "Dark", icon: Moon } } as const;

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-theme-preference"] });
  return () => observer.disconnect();
}
const preference = () => (document.documentElement.getAttribute("data-theme-preference") as ThemePreference | null) ?? "system";
/** What is shown, light or dark. */
export const useResolvedTheme = () => useSyncExternalStore(subscribe, () => (document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"), () => "light" as const);

/** System, light or dark. The state lives on <html>, set by THEME_SCRIPT; this only reads and changes it. */
export function ThemeControl() {
  const current = useSyncExternalStore(subscribe, preference, () => "system" as const);
  return (
    <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-0.5 rounded-md border border-sidebar-border bg-sidebar p-0.5" data-testid="theme-control">
      {THEME_PREFERENCES.map((p) => {
        const { label, icon: Icon } = LABELS[p];
        const on = current === p;
        return (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => window.__setThemePreference?.(p)}
            className={cn(
              "inline-flex items-center justify-center gap-1 rounded-[5px] px-1.5 py-1 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-sidebar-ring",
              on ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-muted-foreground hover:text-sidebar-foreground",
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden />
            {label}
          </button>
        );
      })}
    </div>
  );
}
