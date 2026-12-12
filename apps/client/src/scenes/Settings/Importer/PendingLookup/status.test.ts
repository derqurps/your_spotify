import { describe, expect, test } from "vitest";

import { pendingText } from "./status";

const UNTIL = new Date("2026-12-13T08:00:00Z");

describe("pendingText", () => {
  test("says nothing is left when done", () => {
    expect(pendingText("done", null)).toBe("Done");
  });

  test("names the end of a Spotify block", () => {
    expect(pendingText("rate-limited", UNTIL)).toMatch(
      /^Spotify blocks requests until .+, then the lookup continues$/,
    );
  });

  test("names the quota separately from a ban", () => {
    expect(pendingText("quota-blocked", UNTIL)).toMatch(/quota is used up/);
  });

  test("names the end of the budget wait", () => {
    expect(pendingText("budget-wait", UNTIL)).toMatch(
      /^Waiting for the daily request budget, continues around .+$/,
    );
  });

  test("says when the lookup is running or queued", () => {
    expect(pendingText("running", null)).toBe(
      "Looking up songs on Spotify now",
    );
    expect(pendingText("queued", null)).toBe(
      "Waiting for the next lookup, which runs on its own",
    );
  });
});
