import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

import { describe, expect, it } from "vitest";

// The full-privacy import only reads the export and the database. Spotify is
// asked by the resolver (tools/pendingListens), so an import never spends
// requests. Checked on the source: importing the module would need a database.
const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "full_privacy.ts"),
  "utf8",
);

describe("full-privacy import", () => {
  it("makes no Spotify request", () => {
    expect(source).not.toMatch(/spotifyApi|SpotifyAPI/);
    expect(source).not.toMatch(/\.getTracks?\(|\.getAlbums?\(|\.getArtists?\(/);
  });
});
