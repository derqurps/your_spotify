import { readFile, unlink } from "fs/promises";

import { Types } from "mongoose";
import { z } from "zod";

import {
  addTrackIdsToUser,
  getCloseTrackId,
  getUserFromField,
  storeFirstListenedAtIfLess,
} from "../../database";
import { ArtistModel, InfosModel, TrackModel } from "../../database/Models";
import { forgetHooks } from "../../database/queries/hooked";
import { setImporterStateCurrent } from "../../database/queries/importer";
import { storePendingListens } from "../../database/queries/pendingListen";
import { Infos } from "../../database/schemas/info";
import { PendingListen } from "../../database/schemas/pendingListen";
import { User } from "../../database/schemas/user";
import { logger } from "../logger";
import { minOfArray } from "../misc";
import { listenFromTrack } from "../pendingListens/resolve";
import { wakePendingLoop } from "../pendingListens/wake";
import { Unpack } from "../types";
import { isCloseListen } from "./duplicates";
import {
  DUPLICATE_MS,
  ExportPlay,
  LATE_MS,
  offlineStoppedAt,
  planImport,
  StoredListen,
  StoredTrack,
} from "./matching";
import {
  FullPrivacyImporterState,
  HistoryImporter,
  stopIfPauseRequested,
} from "./types";

const fullPrivacyFileSchema = z.array(
  z.object({
    ts: z.string(),
    ms_played: z.number(),
    spotify_track_uri: z.string().nullable(),
    master_metadata_track_name: z.string().nullable(),
    master_metadata_album_artist_name: z.string().nullable(),
    reason_end: z.string().nullish(),
    offline: z.boolean().nullish(),
    offline_timestamp: z.number().nullish(),
  }),
);

export type FullPrivacyItem = Unpack<z.infer<typeof fullPrivacyFileSchema>>;

// A play of the export, ready to be stored: its track id and time, and how
// long it played (kept until the track's length is known)
export interface PlayToStore {
  trackId: string;
  played_at: string;
  msPlayed: number;
}

// How many of the listens the export doesn't have the log lists
const MAX_LISTED = 100;

// The oldest of the stored listens the export doesn't have, for the log
export const listedUnmatched = (unmatched: StoredListen[]) =>
  unmatched.toSorted((a, b) => a.time - b.time).slice(0, MAX_LISTED);

// The log lines for stored listens the export doesn't have. Not removed: some
// are real plays Spotify left out of the export.
export const unmatchedText = (
  shown: StoredListen[],
  total: number,
  names: Map<string, string>,
) =>
  [
    "Import: stored listens the export doesn't have (times in UTC). Not all of them are wrong: Spotify leaves some plays out of the export, and listens from the time of files you didn't import are listed too. Remove wrong ones from your history.",
    ...shown.map(
      (listen) =>
        `  ${new Date(listen.time).toISOString().slice(0, 19).replace("T", " ")}  ${names.get(listen.trackId) ?? listen.trackId}`,
    ),
    ...(total > shown.length ? [`  … and ${total - shown.length} more.`] : []),
  ].join("\n");

export class FullPrivacyImporter implements HistoryImporter<"full-privacy"> {
  private id: string;

  private userId: string;

  private elements: FullPrivacyItem[] | null;

  private currentItem: number;

  // Indexes of the plays no stored listen stands for, the only ones imported
  private toImport: Set<number>;

  constructor(user: User) {
    this.id = "";
    this.userId = user._id.toString();
    this.elements = null;
    this.currentItem = 0;
    this.toImport = new Set();
  }

  static idFromSpotifyURI = (uri: string) => uri.split(":")[2];

  // When the play stopped, see offlineStoppedAt. Only offline rows: those
  // are the ones the export gives the sync time for.
  static stoppedAt = (content: FullPrivacyItem) =>
    content.offline
      ? offlineStoppedAt(
          Date.parse(content.ts),
          content.offline_timestamp,
          content.ms_played,
        )
      : undefined;

  static playedAt = (content: FullPrivacyItem) => {
    const stopped = FullPrivacyImporter.stoppedAt(content);
    return stopped === undefined ? content.ts : new Date(stopped).toISOString();
  };

  // Stores the plays of the given tracks. Tracks the database knows become
  // listens now; the others wait as pending listens until the resolver has
  // their album, artists and duration. No Spotify request is made here.
  storeItems = async (userId: string, items: PlayToStore[]) => {
    const user = await getUserFromField(
      "_id",
      new Types.ObjectId(userId),
      false,
    );
    const blacklistedArtists = user?.settings.blacklistedArtists ?? [];
    const storedIds = [...new Set(items.map((item) => item.trackId))];
    const stored = await TrackModel.find(
      { id: { $in: storedIds } },
      { id: 1, mergedInto: 1, album: 1, artists: 1, duration_ms: 1 },
    ).lean();
    const storedById = new Map(stored.map((track) => [track.id, track]));
    const finalInfos: Omit<Infos, "owner">[] = [];
    const pending: Omit<PendingListen, "createdAt">[] = [];
    for (const item of items) {
      const date = new Date(item.played_at);
      const track = storedById.get(item.trackId);
      if (!track) {
        pending.push({
          owner: new Types.ObjectId(userId),
          id: item.trackId,
          played_at: date,
          msPlayed: item.msPlayed,
        });
        continue;
      }
      const canonicalId = track.mergedInto ?? track.id;
      // A play can end next to a listen of the same track. The startup cleanup
      // would delete one of the two anyway.
      const duplicate = await getCloseTrackId(
        userId,
        [track.id, canonicalId],
        date,
        DUPLICATE_MS / 1000,
      );
      if (
        duplicate.length > 0 ||
        isCloseListen(finalInfos, canonicalId, date, DUPLICATE_MS / 1000)
      ) {
        continue;
      }
      finalInfos.push(
        listenFromTrack(
          { played_at: date, id: track.id },
          {
            id: track.id,
            mergedInto: track.mergedInto,
            album: track.album,
            artists: track.artists,
            duration_ms: track.duration_ms,
          },
          blacklistedArtists,
        ),
      );
    }
    // Recorded before the listens: once those are stored, a retry skips them
    // as duplicates and would never record their date.
    const min = minOfArray(finalInfos, (info) => info.played_at.getTime());
    if (min) {
      const minInfo = finalInfos[min.minIndex];
      if (minInfo) {
        await storeFirstListenedAtIfLess(userId, minInfo.played_at);
      }
    }
    await storePendingListens(pending);
    if (pending.length > 0) {
      wakePendingLoop();
    }
    // Save the progress only once the listens are stored. A retry pairs the
    // listens stored before with their plays and doesn't import them again.
    await addTrackIdsToUser(userId, finalInfos);
    await setImporterStateCurrent(this.id, this.currentItem + 1);
  };

  initWithJSONContent = async (content: any[]) => {
    const value = fullPrivacyFileSchema.safeParse(content);
    if (value.success) {
      this.elements = value.data;
      return content;
    }
    logger.error(
      "If you submitted the right files and this error comes up, please open an issue with the following logs at https://github.com/TheTastyHanuta/your_spotify/issues",
      JSON.stringify(value.error.issues, null, " "),
    );
    return null;
  };

  initWithFiles = async (filePaths: string[]) => {
    const files = await Promise.all(filePaths.map((f) => readFile(f)));
    const filesContent = files.map((f) => JSON.parse(f.toString()));

    const totalContent = filesContent.reduce<FullPrivacyItem[]>((acc, curr) => {
      acc.push(...curr);
      return acc;
    }, []);

    if (!(await this.initWithJSONContent(totalContent))) {
      return false;
    }

    return true;
  };

  init = async (
    existingState: FullPrivacyImporterState | null,
    filePaths: string[],
  ) => {
    try {
      this.currentItem = existingState?.current ?? 0;
      const success = await this.initWithFiles(filePaths);
      if (success) {
        return { total: this.elements!.length };
      }
    } catch (e) {
      logger.error(e);
    }
    return null;
  };

  // Pairs the export's plays with the stored listens, moves listens Spotify
  // stamped late to the export's time and keeps the plays to import. Runs at
  // every start: listens an earlier run stored pair with their own plays.
  // Asks Spotify first for the tracks the database doesn't know, so they pair
  // by ISRC; the answers are cached for the import.
  plan = async (elements: FullPrivacyItem[]) => {
    const plays: ExportPlay[] = [];
    elements.forEach((content, index) => {
      const trackId =
        content.spotify_track_uri &&
        FullPrivacyImporter.idFromSpotifyURI(content.spotify_track_uri);
      const time = Date.parse(content.ts);
      if (!trackId || Number.isNaN(time)) {
        return;
      }
      plays.push({
        index,
        time,
        trackId,
        msPlayed: content.ms_played,
        reasonEnd: content.reason_end,
        stoppedAt: FullPrivacyImporter.stoppedAt(content),
      });
    });
    if (plays.length === 0) {
      this.toImport = new Set();
      return;
    }
    let first = Number.POSITIVE_INFINITY;
    let last = Number.NEGATIVE_INFINITY;
    for (const play of plays) {
      first = Math.min(first, play.stoppedAt ?? play.time);
      last = Math.max(last, play.time);
    }
    const owner = new Types.ObjectId(this.userId);
    // Removed listens count as stored, so they are not imported again
    const listens = (
      await InfosModel.find(
        {
          owner,
          played_at: {
            // Spotify stamps some plays up to LATE_MS early or late
            $gte: new Date(first - LATE_MS),
            $lte: new Date(last + LATE_MS),
          },
        },
        { id: 1, played_at: 1 },
      ).lean()
    ).map((listen) => ({
      _id: listen._id.toString(),
      time: listen.played_at.getTime(),
      trackId: listen.id,
    }));
    const tracks = await this.storedTracks([
      ...new Set([
        ...listens.map((listen) => listen.trackId),
        ...plays.map((play) => play.trackId),
      ]),
    ]);
    const { matched, moves, toImport, unmatched } = planImport(
      plays,
      listens,
      tracks,
      await this.newestPolled(plays),
    );
    if (moves.length > 0) {
      // First: a retry finds the moves done and would not record it
      await storeFirstListenedAtIfLess(
        this.userId,
        new Date(moves.reduce((min, move) => Math.min(min, move.to), Infinity)),
      );
      await InfosModel.bulkWrite(
        moves.map((move) => ({
          updateOne: {
            filter: { _id: new Types.ObjectId(move._id), owner },
            update: { $set: { played_at: new Date(move.to) } },
          },
        })),
      );
      forgetHooks(this.userId);
    }
    logger.info(
      `Import: ${matched} plays already stored, ${moves.length} of them moved to the export's time; ${toImport.size} plays to import; ${unmatched.length} stored listens from the export's time span are not in it`,
    );
    if (unmatched.length > 0) {
      const shown = listedUnmatched(unmatched);
      // Only for the log, so a failed lookup must not fail the import
      const names = await this.songNames(
        shown.map((listen) => listen.trackId),
      ).catch((e) => {
        logger.warn("Import: could not read the song names for the log", e);
        return new Map<string, string>();
      });
      logger.info(unmatchedText(shown, unmatched.length, names));
    }
    this.toImport = toImport;
  };

  // Spotify's recently played list, which the poller reads 50 at a time, still
  // holds the newest listens; moved, the poller would store them again. Plays
  // an earlier run imported from this export (at its exact times) are not in
  // that list, so they don't count.
  newestPolled = async (plays: ExportPlay[]) => {
    const exportTimes = new Set(
      plays.flatMap((play) => [play.time, play.stoppedAt ?? play.time]),
    );
    const ids = new Set<string>();
    const cursor = InfosModel.find(
      { owner: new Types.ObjectId(this.userId) },
      { played_at: 1 },
    )
      .sort({ played_at: -1 })
      .lean()
      .cursor();
    try {
      // Mongoose's cursor doesn't close itself when the loop returns early
      for await (const listen of cursor) {
        if (!exportTimes.has(listen.played_at.getTime())) {
          ids.add(listen._id.toString());
          if (ids.size === 50) {
            break;
          }
        }
      }
    } finally {
      await cursor.close();
    }
    return ids;
  };

  // "Title – first artist" of the given tracks
  songNames = async (ids: string[]) => {
    const tracks = await TrackModel.find(
      { id: { $in: ids } },
      { id: 1, name: 1, artists: 1 },
    ).lean();
    const artists = new Map(
      (
        await ArtistModel.find(
          { id: { $in: tracks.flatMap((track) => track.artists.slice(0, 1)) } },
          { id: 1, name: 1 },
        ).lean()
      ).map((artist) => [artist.id, artist.name]),
    );
    return new Map(
      tracks.map((track) => {
        const artist = artists.get(track.artists[0] ?? "");
        return [track.id, artist ? `${track.name} – ${artist}` : track.name];
      }),
    );
  };

  // ISRC and merge target of the given tracks and of the tracks they were
  // merged into
  storedTracks = async (ids: string[]) => {
    const tracks = new Map<string, StoredTrack>();
    let toFetch = ids;
    while (toFetch.length > 0) {
      const found = await TrackModel.find(
        { id: { $in: toFetch } },
        { id: 1, isrc: 1, mergedInto: 1 },
      ).lean();
      for (const track of found) {
        tracks.set(track.id, {
          isrc: track.isrc ?? undefined,
          mergedInto: track.mergedInto ?? undefined,
        });
      }
      toFetch = [
        ...new Set(
          found.flatMap((track) =>
            track.mergedInto && !tracks.has(track.mergedInto)
              ? [track.mergedInto]
              : [],
          ),
        ),
      ];
    }
    return tracks;
  };

  // Reads the export and stores its plays. Spotify is not asked anything: the
  // plays of tracks the database does not know wait as pending listens, and
  // the resolver fills in their metadata later.
  run = async (id: string) => {
    this.id = id;
    let items: PlayToStore[] = [];
    if (!this.elements) {
      return false;
    }
    await this.plan(this.elements);
    for (let i = this.currentItem; i < this.elements.length; i += 1) {
      stopIfPauseRequested();
      this.currentItem = i;
      if (i % 1000 === 0) {
        logger.info(`Importing... (${i}/${this.elements.length})`);
      }
      const content = this.elements[i]!;
      // Already stored, shorter than 30 s or without a track
      if (!this.toImport.has(i) || !content.spotify_track_uri) {
        continue;
      }
      const trackId = FullPrivacyImporter.idFromSpotifyURI(
        content.spotify_track_uri,
      );
      if (!trackId) {
        logger.warn(
          `Could not get spotify id from uri: ${content.spotify_track_uri}`,
        );
        continue;
      }
      items.push({
        trackId,
        played_at: FullPrivacyImporter.playedAt(content),
        msPlayed: content.ms_played,
      });
      if (items.length >= 500) {
        await this.storeItems(this.userId, items);
        items = [];
      }
    }
    if (items.length > 0) {
      await this.storeItems(this.userId, items);
    }
    return true;
  };

  cleanup = async (filePaths: string[]) => {
    await Promise.all(filePaths.map((f) => unlink(f)));
  };
}
