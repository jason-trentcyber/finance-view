import { describe, expect, it } from "vitest";
import { gate, OPT_IN_LABEL, type GateInput } from "./review-gate";

// Issue #19: a stranger's pull request must not be able to spend the maintainer's model credential.
const base = "owner/finance-view";
const fork = (over: Partial<GateInput> = {}): GateInput => ({ action: "opened", labels: [], headRepo: "stranger/finance-view", baseRepo: base, ...over });
const own = (over: Partial<GateInput> = {}): GateInput => fork({ headRepo: base, ...over });

describe("review gate", () => {
  it.each(["opened", "synchronize", "reopened", "ready_for_review"])("a fork without the label is not reviewed on %s, and is marked as waiting", (action) => {
    expect(gate(fork({ action }))).toEqual({ review: false, clear: false, waiting: true });
  });

  it("a fork is reviewed when the maintainer adds the label, and the label is used up", () => {
    expect(gate(fork({ action: "labeled", label: OPT_IN_LABEL, labels: ["agent:human", OPT_IN_LABEL] }))).toEqual({ review: true, clear: true, waiting: false });
  });

  it("a new push to a labelled fork removes the label and is not reviewed", () => {
    expect(gate(fork({ action: "synchronize", labels: [OPT_IN_LABEL] }))).toEqual({ review: false, clear: true, waiting: true });
  });

  it("the label being present never starts a review: closing and reopening a labelled fork spends nothing", () => {
    for (const action of ["opened", "reopened", "ready_for_review"]) {
      expect(gate(fork({ action, labels: [OPT_IN_LABEL] }))).toEqual({ review: false, clear: true, waiting: true });
    }
  });

  it("another label on a fork neither reviews it nor touches its status, even with the opt-in label already there", () => {
    expect(gate(fork({ action: "labeled", label: "agent:human", labels: ["agent:human", OPT_IN_LABEL] }))).toEqual({ review: false, clear: false, waiting: false });
    expect(gate(fork({ action: "labeled", label: "review:ok ", labels: [] })).review).toBe(false);
  });

  it("reads the label as GitHub does, without regard to case, so a renamed label cannot cancel a review and then not run one", () => {
    expect(gate(fork({ action: "labeled", label: "Review:OK", labels: ["Review:OK"] }))).toEqual({ review: true, clear: true, waiting: false });
    expect(gate(fork({ action: "synchronize", labels: ["Review:OK"] })).clear).toBe(true);
  });

  it("a pull request whose fork was deleted, or whose origin is unknown, is treated as a fork", () => {
    expect(gate(fork({ headRepo: null })).review).toBe(false);
    expect(gate(fork({ headRepo: undefined })).review).toBe(false);
    expect(gate(fork({ headRepo: "" })).review).toBe(false);
    expect(gate(fork({ headRepo: "Owner/finance-view" })).review).toBe(false);
  });

  it("a branch of this repository is reviewed as before, without the label", () => {
    for (const action of ["opened", "synchronize", "reopened", "ready_for_review"]) {
      expect(gate(own({ action }))).toEqual({ review: true, clear: false, waiting: false });
    }
    // Adding a provenance label must not start a second review of the same commit.
    expect(gate(own({ action: "labeled", label: "agent:hermes", labels: ["agent:hermes"] })).review).toBe(false);
  });
});
