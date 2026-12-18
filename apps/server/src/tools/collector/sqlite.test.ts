import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { readCollectorSqlite } from "./sqlite";

const ALBUM = "AAAAAAAAAAAAAAAAAAAAAA";
const TRACK = "4uLU6hMCjMI75M1A2tKUQC";
const ARTIST = "BBBBBBBBBBBBBBBBBBBBBB";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "collector-sqlite-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const makeDb = (rows: Array<[string, string, string]>) => {
  const path = join(dir, "collector.sqlite");
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE collected (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id))",
  );
  const insert = db.prepare(
    "INSERT INTO collected (kind, id, data) VALUES (?, ?, ?)",
  );
  for (const [kind, id, data] of rows) {
    insert.run(kind, id, data);
  }
  db.close();
  return path;
};

const trackRow = JSON.stringify({
  id: TRACK,
  name: "Song",
  albumId: ALBUM,
  artistIds: [ARTIST],
  isrc: "USRC17607839",
});

const albumRow = JSON.stringify({
  id: ALBUM,
  name: "Album",
  artistIds: [ARTIST],
  images: [{ url: "https://i.scdn.co/image/x", width: 300, height: 300 }],
});

const artistRow = JSON.stringify({ id: ARTIST, name: "Artist", images: [] });

describe("readCollectorSqlite", () => {
  test("reads tracks, albums and artists into collector data", () => {
    const path = makeDb([
      ["tracks", TRACK, trackRow],
      ["albums", ALBUM, albumRow],
      ["artists", ARTIST, artistRow],
    ]);

    const read = readCollectorSqlite(path);

    expect(read?.skipped).toBe(0);
    expect(read?.data).toStrictEqual({
      format: "your-spotify-collector",
      version: 1,
      tracks: [JSON.parse(trackRow)],
      albums: [JSON.parse(albumRow)],
      artists: [JSON.parse(artistRow)],
    });
  });

  test("counts rows with an unknown kind or invalid JSON as skipped", () => {
    const path = makeDb([
      ["tracks", TRACK, trackRow],
      ["playlists", "x", "{}"],
      ["albums", ALBUM, "not json"],
      ["artists", ARTIST, JSON.stringify({ name: "no id" })],
    ]);

    const read = readCollectorSqlite(path);

    expect(read?.skipped).toBe(3);
    expect(read?.data.tracks).toHaveLength(1);
    expect(read?.data.albums).toHaveLength(0);
    expect(read?.data.artists).toHaveLength(0);
  });

  test("returns null for a file that is not a SQLite database", () => {
    const path = join(dir, "plain.txt");
    writeFileSync(path, "hello, not a database");

    expect(readCollectorSqlite(path)).toBeNull();
  });

  test("returns null for a SQLite database without the collected table", () => {
    const path = join(dir, "other.sqlite");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE other (x INTEGER)");
    db.close();

    expect(readCollectorSqlite(path)).toBeNull();
  });
});
