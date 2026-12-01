import { describe, expect, it } from "vitest";
import { tierOfChange, tierOfPath } from "./tier";

// Issue #2, item 5: the tier comes from the changed paths, not from what the author says.
describe("merge tier", () => {
  it("docs and the README are tier 1", () => {
    expect(tierOfChange([{ filename: "docs/working-method.md" }, { filename: "README.md" }, { filename: "docs/screenshots/x/a.png" }])).toBe(1);
  });

  it.each([
    "docs/adr/0006-something.md",
    "docs/AI-GOVERNANCE.md",
    ".claude/settings.json",
    ".github/workflows/ci.yml",
    "deploy/k8s/app/deployment.yaml",
    "Dockerfile",
    "src/ingest/ingest.ts",
    "src/db/schema.ts",
    "drizzle/0002_x.sql",
    "evals/naming/baseline.json",
  ])("%s is tier 3", (p) => expect(tierOfPath(p)).toBe(3));

  it.each(["CLAUDE.md", "AGENTS.md", "REQUIREMENTS.md", "src/domain/cashflow.ts", "package.json", "e2e/05-one-screen.spec.ts"])(
    "%s is tier 2",
    (p) => expect(tierOfPath(p)).toBe(2),
  );

  it("a docs change that also touches docs/adr/ is tier 3", () => {
    expect(tierOfChange([{ filename: "docs/working-method.md" }, { filename: "docs/adr/README.md" }])).toBe(3);
  });

  it("a rename out of a tier 3 path keeps tier 3", () => {
    expect(tierOfChange([{ filename: "docs/old-adr.md", previous_filename: "docs/adr/0001-product-boundaries.md" }])).toBe(3);
  });

  it("a code change is tier 2 and an empty change is not tier 1", () => {
    expect(tierOfChange([{ filename: "docs/deploy.md" }, { filename: "src/lib/format.ts" }])).toBe(2);
    expect(tierOfChange([])).toBe(2);
  });

  it("does not match a lookalike path", () => {
    expect(tierOfPath("src/docs/readme.md")).toBe(2);
    expect(tierOfPath("README.md.ts")).toBe(2);
    expect(tierOfPath("documents/README.md")).toBe(2);
  });
});
