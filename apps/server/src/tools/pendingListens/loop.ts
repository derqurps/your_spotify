import { Types } from "mongoose";

import { addTrackIdsToUser, getUserFromField } from "../../database";
import {
  deletePendingFor,
  getPendingFor,
  getPendingSummary,
  getPendingTrackIds,
  getUserWithPending,
} from "../../database/queries/pendingListen";
import { SpotifyTrack } from "../../database/schemas/track";
import {
  getReusableStoredTracks,
  getTracksAlbumsArtists,
  storeTrackAlbumArtist,
} from "../../spotify/dbTools";
import { spotifyHttpClientFactory } from "../apis/queuedHttpClient.providers";
import { RateLimitedError, requestSource } from "../apis/queueHttpClient";
import {
  backgroundJob,
  BudgetExceededError,
  RESUME_MARGIN_MS,
  requestSlowdown,
  SpotifyAPI,
  TRACKS_BATCH,
} from "../apis/spotifyApi";
import { logger } from "../logger";
import { wait } from "../misc";
import { batchWaitMs, listenFromTrack } from "./resolve";
import { pendingPhaseOf } from "./status";
import { sleepUnlessWoken } from "./wake";

export const IDLE_MS = 10 * 60 * 1000;
const WAIT_MS = 60 * 1000;

// What the lookups are doing, for the settings page. In memory: after a restart
// the pending plays are still there, only these counters start over.
export const pendingRun = {
  // The user whose batch is being fetched
  runningFor: null as string | null,
  // When the daily request budget frees up, while a batch waits for it
  budgetUntil: null as Date | null,
  // Spotify's last answer to a batch
  lastAnswerAt: null as Date | null,
  // The message of the last failure, cleared once a batch went through
  error: null as string | null,
  // Songs whose plays were stored or dropped since the server started
  resolvedSinceStart: 0,
};

// The blacklisted artists of a user, read for every batch like the importer
// does: an artist can be blacklisted during a long run.
const blacklistOf = async (userId: string) =>
  (await getUserFromField("_id", new Types.ObjectId(userId), false))?.settings
    .blacklistedArtists ?? [];

// Runs for good, sends requests only while some user has pending plays.
// A restart continues where the last run stopped: the pending plays are in
// the database.
export async function pendingLoop() {
  while (true) {
    let waitMs = WAIT_MS;
    try {
      const userId = await getUserWithPending();
      waitMs = userId
        ? await resolveBatch(userId, await blacklistOf(userId))
        : IDLE_MS;
    } catch (error) {
      waitMs = pauseFor(error);
    }
    if (waitMs === IDLE_MS) {
      // An import may store pending plays meanwhile: wakePendingLoop ends this
      await sleepUnlessWoken(waitMs);
    } else if (waitMs > 0) {
      await wait(waitMs);
    }
  }
}

// How long to wait after a batch failed. A budget wait ends when the budget
// frees up, a Spotify ban when it ends (requests fail fast until then), any
// other error is retried after a minute.
function pauseFor(error: unknown): number {
  if (error instanceof BudgetExceededError) {
    pendingRun.budgetUntil = error.until;
    logger.info(
      `[pending] daily request budget used up, lookups continue around ${error.until.toISOString()}`,
    );
    return Math.min(Math.max(error.until.getTime() - Date.now(), 0), IDLE_MS);
  }
  if (error instanceof RateLimitedError) {
    logger.warn(
      `[pending] Spotify blocks requests until ${error.until.toISOString()}, lookups continue after it`,
    );
    return Math.max(error.until.getTime() - Date.now(), 0) + RESUME_MARGIN_MS;
  }
  pendingRun.error = error instanceof Error ? error.message : String(error);
  logger.warn(`[pending] resolving paused: ${pendingRun.error}`);
  return WAIT_MS;
}

// Kept across batches: the first request of a batch waits for the pace after
// the last one of the batch before
const lookups = backgroundJob(0);

// Fetches one batch of pending tracks of a user and moves their plays into the
// listens. Returns how long to wait before the next batch. Songs the database
// already has are not asked for again, so a batch may send no request. Every
// request waits for its turn (waitForBackgroundTurn), and batchWaitMs keeps a
// batch without progress from repeating at once.
export async function resolveBatch(
  userId: string,
  blacklistedArtists: string[],
): Promise<number> {
  const trackIds = await getPendingTrackIds(userId, TRACKS_BATCH);
  if (trackIds.length === 0) {
    return IDLE_MS;
  }
  const stored = await getReusableStoredTracks(trackIds);
  const toFetch = trackIds.filter((id) => !stored.has(id));
  const api = new SpotifyAPI(userId);
  let handled = 0;
  pendingRun.runningFor = userId;
  try {
    await requestSource.run("import", () =>
      requestSlowdown.run(lookups, async () => {
        // Spotify answers null for a track it does not have: those plays are
        // dropped. The others stay pending when they can't be stored yet.
        const answers = toFetch.length > 0 ? await api.getTracks(toFetch) : [];
        if (toFetch.length > 0) {
          pendingRun.lastAnswerAt = new Date();
        }
        const fetched = answers.filter(
          (track): track is SpotifyTrack => track !== undefined,
        );
        const missing = toFetch.filter((_, i) => answers[i] === undefined);
        for (const trackId of missing) {
          await deletePendingFor(userId, trackId);
        }
        handled += missing.length;
        const { tracks, albums, artists, tracksBySpotifyId } =
          await getTracksAlbumsArtists(userId, [
            ...stored.values(),
            ...fetched,
          ]);
        await storeTrackAlbumArtist({ tracks, albums, artists });
        for (const trackId of trackIds) {
          const track = tracksBySpotifyId.get(trackId);
          if (!track) {
            continue;
          }
          const pending = await getPendingFor(userId, [trackId]);
          await addTrackIdsToUser(
            userId,
            pending.map((play) =>
              listenFromTrack(play, track, blacklistedArtists),
            ),
          );
          await deletePendingFor(userId, trackId);
          handled += 1;
        }
      }),
    );
  } finally {
    pendingRun.runningFor = null;
  }
  pendingRun.budgetUntil = null;
  pendingRun.error = null;
  pendingRun.resolvedSinceStart += handled;
  logger.info(`[pending] resolved ${trackIds.length} tracks`);
  return batchWaitMs(toFetch.length > 0, handled, WAIT_MS);
}

// Where the lookup of this user's pending plays is, for the settings page
export async function getPendingStatus(userId: string) {
  const summary = await getPendingSummary(userId);
  const { phase, until } = pendingPhaseOf({
    songs: summary.songs,
    now: new Date(),
    block: spotifyHttpClientFactory.rateLimit,
    budgetUntil: pendingRun.budgetUntil,
    running: pendingRun.runningFor === userId,
  });
  return {
    phase,
    until,
    songs: summary.songs,
    plays: summary.plays,
    oldest: summary.oldest,
    resolvedSinceStart: pendingRun.resolvedSinceStart,
    lastAnswerAt: pendingRun.lastAnswerAt,
    error: pendingRun.error,
  };
}
