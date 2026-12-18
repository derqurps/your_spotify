// The file the browser collector (userscript/your-spotify-collector.user.js)
// exports, and what an import adds to the database: only the songs, albums and
// artists the database does not have yet, so stored metadata is never
// overwritten. The import makes no Spotify request.
import { z } from "zod";

import { normalizeIsrc } from "../isrc";

export const COLLECTOR_FORMAT = "your-spotify-collector";

const imageSchema = z.object({
  url: z.string(),
  width: z.number().optional(),
  height: z.number().optional(),
});

export const trackSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  uri: z.string().optional(),
  durationMs: z.number().optional(),
  albumId: z.string().optional(),
  artistIds: z.array(z.string()),
  isrc: z.string().optional(),
  explicit: z.boolean().optional(),
  trackNumber: z.number().optional(),
  discNumber: z.number().optional(),
});

export const albumSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  uri: z.string().optional(),
  albumType: z.string().optional(),
  releaseDate: z.string().optional(),
  artistIds: z.array(z.string()),
  images: z.array(imageSchema),
});

export const artistSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  uri: z.string().optional(),
  genres: z.array(z.string()).optional(),
  images: z.array(imageSchema),
});

export const collectorFileSchema = z.object({
  format: z.literal(COLLECTOR_FORMAT),
  version: z.literal(1),
  tracks: z.array(trackSchema),
  albums: z.array(albumSchema),
  artists: z.array(artistSchema),
});

export type CollectorData = z.infer<typeof collectorFileSchema>;
export type CollectedTrack = CollectorData["tracks"][number];
export type CollectedAlbum = CollectorData["albums"][number];
export type CollectedArtist = CollectorData["artists"][number];

// The file's content, or null when it is not a collector export
export function parseCollectorFile(text: string): CollectorData | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = collectorFileSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export interface StoredIds {
  trackIds: Set<string>;
  albumIds: Set<string>;
  artistIds: Set<string>;
  isrcs: Set<string>;
}

export interface CollectorPlan {
  tracks: CollectedTrack[];
  albums: CollectedAlbum[];
  artists: CollectedArtist[];
  counts: { alreadyStored: number; incomplete: number; isrcDropped: number };
}

// An id appearing twice in the file is kept once, the first time
const keepFirst = <T extends { id: string }>(items: T[]) => {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.id)) {
      return false;
    }
    seen.add(item.id);
    return true;
  });
};

// A track whose album is neither stored nor in the file would point at nothing,
// so it is left out. The web player shows a track's album without its artists,
// so an album may lack artists; the track's own artists are kept as they are.
export function planCollectorImport(
  data: CollectorData,
  stored: StoredIds,
): CollectorPlan {
  const counts = { alreadyStored: 0, incomplete: 0, isrcDropped: 0 };
  const isrcs = new Set(stored.isrcs);
  const albumsInFile = new Set(data.albums.map((album) => album.id));
  const albumKnown = (id: string) =>
    stored.albumIds.has(id) || albumsInFile.has(id);

  const tracks: CollectedTrack[] = [];
  for (const track of keepFirst(data.tracks)) {
    if (stored.trackIds.has(track.id)) {
      counts.alreadyStored++;
      continue;
    }
    if (
      !track.albumId ||
      !albumKnown(track.albumId) ||
      track.artistIds.length === 0
    ) {
      counts.incomplete++;
      continue;
    }
    // An ISRC held by another track stays there, the index is unique
    const isrc = normalizeIsrc(track.isrc);
    const usable = isrc && !isrcs.has(isrc) ? isrc : undefined;
    if (isrc && !usable) {
      counts.isrcDropped++;
    }
    if (usable) {
      isrcs.add(usable);
    }
    tracks.push({ ...track, isrc: usable });
  }

  const albums = keepFirst(data.albums).filter((album) => {
    if (stored.albumIds.has(album.id)) {
      counts.alreadyStored++;
      return false;
    }
    return true;
  });

  const artists = keepFirst(data.artists).filter((artist) => {
    if (stored.artistIds.has(artist.id)) {
      counts.alreadyStored++;
      return false;
    }
    return true;
  });

  return { tracks, albums, artists, counts };
}

// Leaves out the keys without a value, so no field is stored as undefined
const definedOnly = (doc: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(doc).filter(([, value]) => value !== undefined),
  );

const imageDocument = (image: z.infer<typeof imageSchema>) =>
  definedOnly({ url: image.url, width: image.width, height: image.height });

export const trackDocument = (track: CollectedTrack) =>
  definedOnly({
    id: track.id,
    name: track.name,
    uri: track.uri ?? `spotify:track:${track.id}`,
    album: track.albumId,
    artists: track.artistIds,
    duration_ms: track.durationMs,
    explicit: track.explicit,
    track_number: track.trackNumber,
    disc_number: track.discNumber,
    isrc: track.isrc,
    is_local: false,
    type: "track",
  });

export const albumDocument = (album: CollectedAlbum) =>
  definedOnly({
    id: album.id,
    name: album.name,
    uri: album.uri ?? `spotify:album:${album.id}`,
    artists: album.artistIds,
    images: album.images.map(imageDocument),
    album_type: album.albumType,
    release_date: album.releaseDate,
    type: "album",
  });

export const artistDocument = (artist: CollectedArtist) =>
  definedOnly({
    id: artist.id,
    name: artist.name,
    uri: artist.uri ?? `spotify:artist:${artist.id}`,
    genres: artist.genres,
    images: artist.images.map(imageDocument),
    type: "artist",
  });
