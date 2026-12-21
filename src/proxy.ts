import { NextResponse, type NextRequest } from "next/server";
import { loginRequired, OPEN_PATHS, SESSION_COOKIE, SIGN_IN_PATH } from "@/auth/config";
import { identify } from "@/auth/identify";

/*
 * Runs before every request (ADR-0012). With login on and no valid session, a
 * page goes to the sign-in page, remembering where the person was going, and
 * anything else is refused. It is the first of two checks, not the only one:
 * every page asks again through getHousehold, and every server action asks
 * itself, because an action can be posted to any path, the sign-in page included.
 *
 * With login off, or in the demo, it passes every request on untouched.
 */
export function proxy(request: NextRequest) {
  if (!loginRequired()) return NextResponse.next();
  const { pathname, search } = request.nextUrl;
  if (OPEN_PATHS.includes(pathname)) return NextResponse.next();
  if (identify(request.cookies.get(SESSION_COOKIE)?.value, Date.now()).kind === "member") return NextResponse.next();

  const headers = { "cache-control": "no-store" };
  const page = (request.method === "GET" || request.method === "HEAD") && !pathname.startsWith("/api/");
  if (!page) return NextResponse.json({ error: "Sign in first." }, { status: 401, headers });
  const signIn = new URL(SIGN_IN_PATH, request.url);
  if (pathname !== "/") signIn.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(signIn, { status: 307, headers });
}

export const config = {
  // Everything except the build's own scripts, styles and fonts, which hold nothing of the household and which the sign-in page needs.
  matcher: ["/((?!_next/static/).*)"],
};
