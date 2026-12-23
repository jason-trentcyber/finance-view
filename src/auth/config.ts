import { isDemo } from "@/demo/mode";

/*
 * The private instance's own login (ADR-0012). Off unless FINANCE_VIEW_LOGIN=required.
 * The demo never uses it: in demo mode the setting is not even read.
 */

type Env = Readonly<Record<string, string | undefined>>;

export const SESSION_COOKIE = "fv_session";
export const SESSION_SECONDS = 30 * 24 * 3600;
export const SIGN_IN_PATH = "/sign-in";
/** Answered without a session when login is on. Everything else is closed. */
export const OPEN_PATHS: readonly string[] = [SIGN_IN_PATH, "/api/health", "/api/live"];

export const MAX_WRONG_PASSWORDS = 5;
export const LOCK_MS = 15 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 12;

/**
 * Whether a request needs a signed-in member. A value other than "required" is an
 * error, not "off": a misspelt setting must not leave a household's data open.
 */
export function loginRequired(env: Env = process.env): boolean {
  if (isDemo(env)) return false;
  const v = env.FINANCE_VIEW_LOGIN?.trim();
  if (!v) return false;
  if (v === "required") return true;
  throw new Error(`FINANCE_VIEW_LOGIN must be "required" or unset, not "${v}"`);
}
