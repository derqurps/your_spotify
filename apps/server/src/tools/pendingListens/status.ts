// What the lookup of the song details of pending plays is doing, for the
// settings page. A pure function of the state, so its order is tested without
// a database or Spotify.

export type PendingPhase =
  | "done"
  | "rate-limited"
  | "quota-blocked"
  | "budget-wait"
  | "running"
  | "queued";

export interface PendingPhaseInput {
  // Songs still waiting for their details
  songs: number;
  now: Date;
  // The Spotify ban or quota block in force, if any
  block: { until: Date; kind: "ban" | "quota" } | null;
  // When the daily request budget frees up, while a batch waits for it
  budgetUntil: Date | null;
  // A batch of this user is being fetched right now
  running: boolean;
}

// Nothing waiting comes first, then a Spotify block, then the budget wait.
// Blocks and waits that already ended do not count.
export function pendingPhaseOf({
  songs,
  now,
  block,
  budgetUntil,
  running,
}: PendingPhaseInput): { phase: PendingPhase; until: Date | null } {
  if (songs === 0) {
    return { phase: "done", until: null };
  }
  if (block && block.until > now) {
    return {
      phase: block.kind === "quota" ? "quota-blocked" : "rate-limited",
      until: block.until,
    };
  }
  if (budgetUntil && budgetUntil > now) {
    return { phase: "budget-wait", until: budgetUntil };
  }
  return { phase: running ? "running" : "queued", until: null };
}
