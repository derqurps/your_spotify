// Reads a SQLite file written by userscript/collector-receiver.mjs and turns it
// into the same CollectorData a JSON export gives, so the import is shared.
// Rows whose JSON does not match the collector schema are skipped and counted.
import { DatabaseSync } from "node:sqlite";

import {
  albumSchema,
  artistSchema,
  CollectorData,
  trackSchema,
} from "./collector";

export interface SqliteRead {
  data: CollectorData;
  skipped: number;
}

const ROW_SCHEMAS = {
  tracks: trackSchema,
  albums: albumSchema,
  artists: artistSchema,
} as const;

type Kind = keyof typeof ROW_SCHEMAS;

const isKind = (kind: string): kind is Kind =>
  Object.prototype.hasOwnProperty.call(ROW_SCHEMAS, kind);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// null when the file is not a SQLite database with the receiver's table
export function readCollectorSqlite(path: string): SqliteRead | null {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true });
  } catch {
    return null;
  }
  try {
    const table = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'collected'",
      )
      .get();
    if (!table) {
      return null;
    }
    const rows = db.prepare("SELECT kind, data FROM collected").all() as Array<{
      kind: string;
      data: string;
    }>;

    const data: CollectorData = {
      format: "your-spotify-collector",
      version: 1,
      tracks: [],
      albums: [],
      artists: [],
    };
    let skipped = 0;
    for (const row of rows) {
      if (!isKind(row.kind)) {
        skipped++;
        continue;
      }
      const parsed = ROW_SCHEMAS[row.kind].safeParse(parseJson(row.data));
      if (!parsed.success) {
        skipped++;
        continue;
      }
      if (row.kind === "tracks") {
        data.tracks.push(parsed.data as CollectorData["tracks"][number]);
      } else if (row.kind === "albums") {
        data.albums.push(parsed.data as CollectorData["albums"][number]);
      } else {
        data.artists.push(parsed.data as CollectorData["artists"][number]);
      }
    }
    return { data, skipped };
  } catch {
    return null;
  } finally {
    db.close();
  }
}
