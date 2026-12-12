import type { PendingStatus } from "../../../../services/apis/api";
import { DateFormatter } from "../../../../services/date";

// What the lookup is doing, as one line for the settings page
export function pendingText(
  phase: PendingStatus["phase"],
  until: Date | null,
): string {
  const when = until ? DateFormatter.toDateTime(until) : "";
  switch (phase) {
    case "done":
      return "Done";
    case "rate-limited":
      return `Spotify blocks requests until ${when}, then the lookup continues`;
    case "quota-blocked":
      return `The app's Spotify quota is used up until ${when}, then the lookup continues`;
    case "budget-wait":
      return `Waiting for the daily request budget, continues around ${when}`;
    case "running":
      return "Looking up songs on Spotify now";
    case "queued":
      return "Waiting for the next lookup, which runs on its own";
  }
}
