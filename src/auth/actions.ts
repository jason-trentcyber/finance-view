"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { loginRequired, SESSION_COOKIE, SESSION_SECONDS, SIGN_IN_PATH } from "./config";
import { safeDestination } from "./destination";
import { endSessions, loadMembers, membersFilePath, readMembersFile, writeMembersFile } from "./members";
import { memberOfSession } from "./session";
import { attemptSignIn } from "./sign-in";
import { Throttle } from "./throttle";

/*
 * Signing in and out (ADR-0012). These are the only two server actions that
 * answer without a session, and neither reads anything of the household.
 */

export interface SignInState {
  error?: string;
  /** What was typed as the username, so the form can show it again. The password is never sent back. */
  username?: string;
}

/** One message for an unknown username and for a wrong password, so neither can be told from the other. */
const WRONG = "That username and password do not match.";
const LOCKED = "Too many attempts for that username. Try again in 15 minutes.";

/** Where a script cannot read it (HttpOnly), only over HTTPS (Secure), and not sent on another site's requests (SameSite=Lax). */
const COOKIE = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;

const g = globalThis as unknown as { __fvSignInThrottle?: Throttle };
const throttle = () => (g.__fvSignInThrottle ??= new Throttle());

const text = (value: FormDataEntryValue | null) => (typeof value === "string" ? value : "");

export async function signInAction(_previous: SignInState, form: FormData): Promise<SignInState> {
  if (!loginRequired()) return { error: WRONG };
  const members = loadMembers();
  if (!members.file) console.error(`A sign-in was refused because nobody can sign in: ${members.reason}`);
  const username = text(form.get("username"));
  const result = await attemptSignIn({ username, password: text(form.get("password")), nowMs: Date.now(), members: members.file, throttle: throttle() });
  if (!result.ok) return { error: result.reason === "locked" ? LOCKED : WRONG, username: username.slice(0, 64) };
  (await cookies()).set(SESSION_COOKIE, result.session, { ...COOKIE, maxAge: SESSION_SECONDS });
  // The layout rendered without the household for the sign-in page; it is rendered again for the member.
  revalidatePath("/", "layout");
  redirect(safeDestination(text(form.get("next"))));
}

/**
 * Signing out gives the member's entry a new version, so the cookie that was
 * signed out is refused from then on, wherever a copy of it is. It ends that
 * member's sessions on their other devices too. Other members are not affected.
 */
export async function signOutAction(): Promise<void> {
  if (!loginRequired()) return;
  const jar = await cookies();
  try {
    const path = membersFilePath();
    const file = readMembersFile(path);
    const member = file && memberOfSession(file, jar.get(SESSION_COOKIE)?.value, Date.now());
    if (file && member) writeMembersFile(path, endSessions(file, member.username));
  } catch (error) {
    // The browser forgets the cookie below, but a copy of it would still be accepted.
    console.error(`Signing out could not end the session in the members file: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  jar.set(SESSION_COOKIE, "", { ...COOKIE, maxAge: 0 });
  revalidatePath("/", "layout");
  redirect(SIGN_IN_PATH);
}
