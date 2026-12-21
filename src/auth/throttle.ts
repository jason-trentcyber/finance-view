import { LOCK_MS, MAX_WRONG_PASSWORDS } from "./config";

interface Entry {
  wrong: number;
  last: number;
  lockedUntil: number;
}

/**
 * Slows guessing: after 5 wrong passwords for one username, sign-in for that
 * username waits 15 minutes, right password or not. Counted in memory, per
 * username whether or not it exists, so a locked name says nothing about
 * whether it is a member's.
 *
 * An attempt is counted before its password is checked and taken back if it was
 * right, so attempts made at the same moment cannot each slip under the limit.
 * The count starts again 15 minutes after the last wrong password.
 */
export class Throttle {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly maxEntries = 20_000) {}

  /** Counts an attempt for this username. False means it is refused without looking at the password. */
  begin(key: string, now: number): boolean {
    let e = this.entries.get(key);
    if (e && e.lockedUntil > now) return false;
    if (e && (e.lockedUntil > 0 || now - e.last >= LOCK_MS)) {
      this.entries.delete(key);
      e = undefined;
    }
    if (!e) {
      if (this.entries.size >= this.maxEntries) this.sweep(now);
      // Full of names still being counted: refuse rather than forget one, which would hand out fresh guesses.
      if (this.entries.size >= this.maxEntries) return false;
      e = { wrong: 0, last: now, lockedUntil: 0 };
      this.entries.set(key, e);
    }
    e.wrong += 1;
    e.last = now;
    if (e.wrong >= MAX_WRONG_PASSWORDS) e.lockedUntil = now + LOCK_MS;
    return true;
  }

  /** The attempt counted by `begin` had the right password. */
  succeeded(key: string) {
    this.entries.delete(key);
  }

  private sweep(now: number) {
    for (const [key, e] of this.entries) {
      if (e.lockedUntil > 0 ? e.lockedUntil <= now : now - e.last >= LOCK_MS) this.entries.delete(key);
    }
  }
}
