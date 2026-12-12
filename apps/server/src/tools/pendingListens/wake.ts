// Ends the idle sleep of the pending listens loop early. The import calls
// wakePendingLoop after storing pending plays. A call that comes while the loop
// is not sleeping is remembered, so the next sleep returns at once.
let wakeIdle: (() => void) | null = null;
let wakeRequested = false;

export function wakePendingLoop() {
  if (wakeIdle) {
    wakeIdle();
  } else {
    wakeRequested = true;
  }
}

// Sleeps like wait, but wakePendingLoop ends the sleep early
export function sleepUnlessWoken(ms: number) {
  if (wakeRequested) {
    wakeRequested = false;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      wakeIdle = null;
      resolve();
    };
    const timer = setTimeout(done, ms);
    wakeIdle = done;
  });
}
