// Stores what a collector export adds to the database (see collector.ts). It
// makes no Spotify request, and it only inserts: stored documents stay as they
// are.
import { AlbumModel, ArtistModel, TrackModel } from "../../database/Models";
import { logger } from "../logger";
import { wakePendingLoop } from "../pendingListens/wake";
import {
  albumDocument,
  artistDocument,
  CollectorData,
  planCollectorImport,
  StoredIds,
  trackDocument,
} from "./collector";

// Stored ids of the three collections and the ISRCs already in use
export async function readStoredIds(): Promise<StoredIds> {
  const [tracks, albums, artists, isrcs] = await Promise.all([
    TrackModel.distinct("id"),
    AlbumModel.distinct("id"),
    ArtistModel.distinct("id"),
    TrackModel.distinct("isrc", { isrc: { $ne: null } }),
  ]);
  return {
    trackIds: new Set(tracks.map(String)),
    albumIds: new Set(albums.map(String)),
    artistIds: new Set(artists.map(String)),
    isrcs: new Set(isrcs.map(String)),
  };
}

export async function importCollectorData(data: CollectorData) {
  const plan = planCollectorImport(data, await readStoredIds());

  // Artists first, then albums and tracks: each one refers to the ones before
  if (plan.artists.length > 0) {
    await ArtistModel.insertMany(plan.artists.map(artistDocument), {
      ordered: false,
    });
  }
  if (plan.albums.length > 0) {
    await AlbumModel.insertMany(plan.albums.map(albumDocument), {
      ordered: false,
    });
  }
  if (plan.tracks.length > 0) {
    await TrackModel.insertMany(plan.tracks.map(trackDocument), {
      ordered: false,
    });
  }

  logger.info(
    `[collector] stored ${plan.tracks.length} tracks, ${plan.albums.length} albums, ${plan.artists.length} artists`,
  );
  // Pending plays may now have their track in the database
  wakePendingLoop();

  return {
    tracks: plan.tracks.length,
    albums: plan.albums.length,
    artists: plan.artists.length,
    ...plan.counts,
  };
}
