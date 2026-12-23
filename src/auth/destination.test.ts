import { describe, expect, it } from "vitest";
import { safeDestination } from "./destination";

// Issue #77, check 8: sign-in cannot be used to send a person to another site.

describe("where a person lands after signing in", () => {
  it("is the page they asked for, when it is a path on this site", () => {
    expect(safeDestination("/transactions?q=COFFEE&show=guesses")).toBe("/transactions?q=COFFEE&show=guesses");
    expect(safeDestination("/budget")).toBe("/budget");
    expect(safeDestination("/investments#holdings")).toBe("/investments#holdings");
  });

  it("is the dashboard for the three destinations the issue names", () => {
    for (const elsewhere of ["//example.com/x", "https://example.com/x", "/\\example.com"]) expect(safeDestination(elsewhere), elsewhere).toBe("/");
  });

  it("is the dashboard for every other way of writing another site", () => {
    const elsewhere = [
      "http://example.com",
      "HTTPS://example.com/x",
      "example.com/x",
      "javascript:alert(1)",
      "/\\/example.com",
      "\\\\example.com",
      "/\t/example.com",
      "/\n/example.com",
      "/x\\..\\..\\example.com",
      " //example.com",
      "///example.com",
      "/%09/example.com/../..//example.com",
      "/./\\example.com",
      "/.//example.com",
      "/x/..//example.com",
    ];
    for (const e of elsewhere) {
      const landed = safeDestination(e);
      // Whatever it is, a browser on this site resolves it to this site.
      expect(new URL(landed, "https://finance.test").origin, JSON.stringify(e)).toBe("https://finance.test");
      expect(landed.startsWith("//"), JSON.stringify(e)).toBe(false);
    }
    for (const e of elsewhere.slice(0, 11)) expect(safeDestination(e), JSON.stringify(e)).toBe("/");
  });

  it("is the dashboard when nothing usable was asked for", () => {
    for (const nothing of [undefined, null, "", 7, ["/budget"], "/sign-in", "/sign-in?next=/budget", `/${"x".repeat(3000)}`]) expect(safeDestination(nothing)).toBe("/");
  });
});
