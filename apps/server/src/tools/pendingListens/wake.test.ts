import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { sleepUnlessWoken, wakePendingLoop } from "./wake";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("sleepUnlessWoken", () => {
  test("sleeps the full time without a wake", async () => {
    let woke = false;
    void sleepUnlessWoken(1000).then(() => {
      woke = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(woke).toStrictEqual(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(woke).toStrictEqual(true);
  });

  test("ends early when woken while sleeping", async () => {
    let woke = false;
    void sleepUnlessWoken(60_000).then(() => {
      woke = true;
    });
    wakePendingLoop();
    await vi.advanceTimersByTimeAsync(0);
    expect(woke).toStrictEqual(true);
  });

  test("a wake before the sleep is kept for the next sleep", async () => {
    wakePendingLoop();
    let woke = false;
    void sleepUnlessWoken(60_000).then(() => {
      woke = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(woke).toStrictEqual(true);
  });

  test("the kept wake is used once only", async () => {
    wakePendingLoop();
    void sleepUnlessWoken(60_000);
    let woke = false;
    void sleepUnlessWoken(1000).then(() => {
      woke = true;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(woke).toStrictEqual(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(woke).toStrictEqual(true);
  });
});
