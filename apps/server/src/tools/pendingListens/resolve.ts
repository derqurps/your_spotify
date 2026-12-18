// Pure part of the pending listens: turns a play into the listen it becomes
// once its track is stored, the same way the poller stores listens.
import type { Infos } from "../../database/schemas/info";
import type { PendingListen } from "../../database/schemas/pendingListen";
import type { Track } from "../../database/schemas/track";
import { artistBlacklistMark } from "../blacklist";

// How long to wait after a batch. 0 when it sent a request or stored plays,
// so the next batch follows at once. Without either, the same batch would come
// again without progress, so it waits.
export function batchWaitMs(sent: boolean, handled: number, waitMs: number) {
  return sent || handled > 0 ? 0 : waitMs;
}

// Pending plays whose track the database now has, with the id the listen
// is stored under: the track it was merged into, if any.
export function listenFromTrack(
  pending: Pick<PendingListen, "played_at" | "id">,
  track: Pick<Track, "id" | "mergedInto" | "album" | "artists" | "duration_ms">,
  blacklistedArtists: string[],
): Omit<Infos, "owner"> {
  const primaryArtistId = track.artists[0] ?? "";
  return {
    played_at: pending.played_at,
    id: track.mergedInto ?? track.id,
    primaryArtistId,
    albumId: track.album,
    artistIds: track.artists,
    durationMs: track.duration_ms,
    ...artistBlacklistMark(blacklistedArtists, primaryArtistId),
  };
}
