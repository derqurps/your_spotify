import { describe, expect, test } from "vitest";

import { pendingPhaseOf } from "./status";

const NOW = new Date("2026-12-12T12:00:00Z");
const LATER = new Date("2026-12-12T13:00:00Z");
const EARLIER = new Date("2026-12-12T11:00:00Z");

const idle = {
  songs: 5,
  now: NOW,
  block: null,
  budgetUntil: null,
  running: false,
};

describe("pendingPhaseOf", () => {
  test("is done once nothing waits, whatever else is going on", () => {
    expect(
      pendingPhaseOf({
        ...idle,
        songs: 0,
        block: { until: LATER, kind: "ban" },
        running: true,
      }),
    ).toStrictEqual({ phase: "done", until: null });
  });

  test("shows a Spotify ban until it ends", () => {
    expect(
      pendingPhaseOf({ ...idle, block: { until: LATER, kind: "ban" } }),
    ).toStrictEqual({ phase: "rate-limited", until: LATER });
  });

  test("tells a quota block apart from a ban", () => {
    expect(
      pendingPhaseOf({ ...idle, block: { until: LATER, kind: "quota" } }),
    ).toStrictEqual({ phase: "quota-blocked", until: LATER });
  });

  test("shows a budget wait until the budget frees up", () => {
    expect(pendingPhaseOf({ ...idle, budgetUntil: LATER })).toStrictEqual({
      phase: "budget-wait",
      until: LATER,
    });
  });

  test("a ban wins over a budget wait", () => {
    expect(
      pendingPhaseOf({
        ...idle,
        block: { until: LATER, kind: "ban" },
        budgetUntil: LATER,
      }),
    ).toStrictEqual({ phase: "rate-limited", until: LATER });
  });

  test("ignores a ban and a budget wait that already ended", () => {
    expect(
      pendingPhaseOf({
        ...idle,
        block: { until: EARLIER, kind: "ban" },
        budgetUntil: EARLIER,
      }),
    ).toStrictEqual({ phase: "queued", until: null });
  });

  test("a batch being fetched is running, otherwise the songs are queued", () => {
    expect(pendingPhaseOf({ ...idle, running: true })).toStrictEqual({
      phase: "running",
      until: null,
    });
    expect(pendingPhaseOf({ ...idle, running: false })).toStrictEqual({
      phase: "queued",
      until: null,
    });
  });
});
