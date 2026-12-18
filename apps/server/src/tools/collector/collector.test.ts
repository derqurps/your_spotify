import { describe, expect, test } from "vitest";

import {
  albumDocument,
  artistDocument,
  CollectorData,
  parseCollectorFile,
  planCollectorImport,
  trackDocument,
} from "./collector";

const emptyStored = {
  trackIds: new Set<string>(),
  albumIds: new Set<string>(),
  artistIds: new Set<string>(),
  isrcs: new Set<string>(),
};

const data = (partial: Partial<CollectorData> = {}): CollectorData => ({
  format: "your-spotify-collector",
  version: 1,
  tracks: [],
  albums: [],
  artists: [],
  ...partial,
});

const album = { id: "al1", name: "A", artistIds: ["ar1"], images: [] };

const track = {
  id: "t1",
  name: "Song",
  artistIds: ["ar1"],
  albumId: "al1",
  durationMs: 200_000,
  isrc: "se-5vf-18-00736",
};

describe("parseCollectorFile", () => {
  test("accepts a collector export", () => {
    const file = JSON.stringify(data({ tracks: [track] }));
    expect(parseCollectorFile(file)?.tracks).toHaveLength(1);
  });

  test("rejects other JSON and broken JSON", () => {
    expect(parseCollectorFile("[]")).toBeNull();
    expect(parseCollectorFile('{"format":"x"')).toBeNull();
    expect(
      parseCollectorFile(JSON.stringify({ ...data(), format: "other" })),
    ).toBeNull();
  });
});

describe("planCollectorImport", () => {
  test("keeps what the database does not have and counts what it has", () => {
    const plan = planCollectorImport(
      data({
        tracks: [track, { ...track, id: "t2" }],
        albums: [{ id: "al1", name: "A", artistIds: ["ar1"], images: [] }],
        artists: [{ id: "ar1", name: "Artist", images: [] }],
      }),
      {
        ...emptyStored,
        trackIds: new Set(["t2"]),
        artistIds: new Set(["ar1"]),
      },
    );
    expect(plan.tracks.map((t) => t.id)).toStrictEqual(["t1"]);
    expect(plan.albums.map((a) => a.id)).toStrictEqual(["al1"]);
    expect(plan.artists).toStrictEqual([]);
    expect(plan.counts).toStrictEqual({
      alreadyStored: 2,
      incomplete: 0,
      isrcDropped: 0,
    });
  });

  test("skips tracks without an artist or whose album is nowhere", () => {
    const plan = planCollectorImport(
      data({
        tracks: [
          { ...track, id: "t3", albumId: undefined },
          { ...track, id: "t4", artistIds: [] },
          { ...track, id: "t5", albumId: "missing" },
          { ...track, id: "t6", albumId: "stored-album" },
        ],
        albums: [{ id: "al2", name: "B", artistIds: [], images: [] }],
      }),
      { ...emptyStored, albumIds: new Set(["stored-album"]) },
    );
    expect(plan.tracks.map((t) => t.id)).toStrictEqual(["t6"]);
    expect(plan.counts.incomplete).toBe(3);
  });

  test("keeps an album without artists, the web player shows none", () => {
    const plan = planCollectorImport(
      data({ albums: [{ id: "al2", name: "B", artistIds: [], images: [] }] }),
      emptyStored,
    );
    expect(plan.albums.map((a) => a.id)).toStrictEqual(["al2"]);
  });

  test("normalizes the ISRC and drops one another track already holds", () => {
    const plan = planCollectorImport(
      data({ tracks: [track], albums: [album] }),
      { ...emptyStored, isrcs: new Set(["SE5VF1800736"]) },
    );
    expect(plan.tracks[0]?.isrc).toBeUndefined();
    expect(plan.counts.isrcDropped).toBe(1);
  });

  test("keeps the normalized ISRC when no other track holds it", () => {
    const plan = planCollectorImport(
      data({ tracks: [track], albums: [album] }),
      emptyStored,
    );
    expect(plan.tracks[0]?.isrc).toBe("SE5VF1800736");
  });

  test("keeps the first copy of an id in the file", () => {
    const plan = planCollectorImport(
      data({
        tracks: [
          { ...track, name: "first" },
          { ...track, name: "second" },
        ],
        albums: [album],
      }),
      emptyStored,
    );
    expect(plan.tracks.map((t) => t.name)).toStrictEqual(["first"]);
  });
});

describe("documents", () => {
  test("a track document has the fields the server reads, without undefined", () => {
    expect(trackDocument({ ...track, isrc: undefined })).toStrictEqual({
      id: "t1",
      name: "Song",
      uri: "spotify:track:t1",
      album: "al1",
      artists: ["ar1"],
      duration_ms: 200_000,
      is_local: false,
      type: "track",
    });
  });

  test("album and artist documents keep their images and default uri", () => {
    expect(
      albumDocument({
        id: "al1",
        name: "A",
        artistIds: ["ar1"],
        images: [{ url: "https://i.scdn.co/x", width: 640 }],
      }),
    ).toStrictEqual({
      id: "al1",
      name: "A",
      uri: "spotify:album:al1",
      artists: ["ar1"],
      images: [{ url: "https://i.scdn.co/x", width: 640 }],
      type: "album",
    });
    expect(
      artistDocument({ id: "ar1", name: "Artist", images: [] }),
    ).toStrictEqual({
      id: "ar1",
      name: "Artist",
      uri: "spotify:artist:ar1",
      images: [],
      type: "artist",
    });
  });
});
