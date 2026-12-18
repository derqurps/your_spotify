// Local receiver for the YourSpotify collector userscript.
//
//   node userscript/collector-receiver.mjs
//
// Listens on 127.0.0.1 only and stores what the userscript finds in one SQLite
// file (default ./your-spotify-collector.sqlite, env YS_COLLECTOR_DB). Stored
// rows are never overwritten: an empty field is filled in, nothing else changes.
// Nothing is sent to Spotify or to any other server.
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const FORMAT = "your-spotify-collector";
export const VERSION = 1;
export const KINDS = ["tracks", "albums", "artists"];
const ID = /^[A-Za-z0-9]{22}$/;
const MAX_BODY_BYTES = 5 * 1024 * 1024;

export const isEmpty = (value) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

// A stored value stays; an empty one is filled in. Same rule as the userscript.
export function mergeEntity(old, entity) {
  if (!old) {
    return { value: entity, changed: true };
  }
  const value = { ...old };
  let changed = false;
  for (const [key, field] of Object.entries(entity)) {
    if (isEmpty(value[key]) && !isEmpty(field)) {
      value[key] = field;
      changed = true;
    }
  }
  return { value, changed };
}

// The payload's content, or null when it is not a collector export
export function parsePayload(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || data.format !== FORMAT || data.version !== VERSION) {
    return null;
  }
  const payload = {};
  for (const kind of KINDS) {
    const list = Array.isArray(data[kind]) ? data[kind] : [];
    payload[kind] = list.filter(
      (entity) =>
        entity !== null &&
        typeof entity === "object" &&
        typeof entity.id === "string" &&
        ID.test(entity.id),
    );
  }
  return payload;
}

export function openStore(path) {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS collected (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      first_seen TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    )
  `);
  const select = db.prepare(
    "SELECT data FROM collected WHERE kind = ? AND id = ?",
  );
  const insert = db.prepare(
    "INSERT INTO collected (kind, id, data, first_seen, updated_at) VALUES (?, ?, ?, ?, ?)",
  );
  const update = db.prepare(
    "UPDATE collected SET data = ?, updated_at = ? WHERE kind = ? AND id = ?",
  );
  const countByKind = db.prepare(
    "SELECT kind, COUNT(*) AS n FROM collected GROUP BY kind",
  );

  return {
    save(payload) {
      const now = new Date().toISOString();
      const result = { added: 0, filled: 0 };
      db.exec("BEGIN");
      try {
        for (const kind of KINDS) {
          for (const entity of payload[kind]) {
            const row = select.get(kind, entity.id);
            const old = row ? JSON.parse(row.data) : undefined;
            const merged = mergeEntity(old, entity);
            if (!merged.changed) {
              continue;
            }
            const data = JSON.stringify(merged.value);
            if (old) {
              update.run(data, now, kind, entity.id);
              result.filled += 1;
            } else {
              insert.run(kind, entity.id, data, now, now);
              result.added += 1;
            }
          }
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return result;
    },
    counts() {
      const counts = { tracks: 0, albums: 0, artists: 0 };
      for (const row of countByKind.all()) {
        counts[row.kind] = row.n;
      }
      return counts;
    },
    close() {
      db.close();
    },
  };
}

export function createReceiver(store) {
  return createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/status") {
      send(200, store.counts());
      return;
    }
    if (req.method !== "POST" || req.url !== "/collect") {
      send(404, { error: "not found" });
      return;
    }
    // A browser page cannot send this type without a CORS preflight, which
    // this server does not answer: other websites are kept out.
    if (!req.headers["content-type"]?.startsWith("application/json")) {
      send(415, { error: "content-type must be application/json" });
      return;
    }
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        send(413, { error: "payload too large" });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (req.destroyed) {
        return;
      }
      const payload = parsePayload(Buffer.concat(chunks).toString("utf8"));
      if (!payload) {
        send(400, { error: "not a collector file" });
        return;
      }
      try {
        const result = store.save(payload);
        console.log(
          `[collector-receiver] ${new Date().toISOString()} received ` +
            `${payload.tracks.length} tracks, ${payload.albums.length} albums, ` +
            `${payload.artists.length} artists: ${result.added} new, ${result.filled} filled`,
        );
        send(200, result);
      } catch (error) {
        console.error("[collector-receiver] write failed", error);
        send(500, { error: "database write failed" });
      }
    });
  });
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.YS_COLLECTOR_PORT ?? 8765);
  const path = process.env.YS_COLLECTOR_DB ?? "your-spotify-collector.sqlite";
  const store = openStore(path);
  createReceiver(store).listen(port, "127.0.0.1", () => {
    console.log(`collector receiver on http://127.0.0.1:${port}, db ${path}`);
  });
}
