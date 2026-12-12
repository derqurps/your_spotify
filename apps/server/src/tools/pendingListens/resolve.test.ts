import { describe, expect, test } from "vitest";

import { listenFromTrack } from "./resolve";

const track = {
  id: "t1",
  mergedInto: undefined,
  album: "alb1",
  artists: ["ar1", "ar2"],
  duration_ms: 215_000,
};

describe("listenFromTrack", () => {
  test("turns a pending play into a listen with the track's album, artists and length", () => {
    expect(
      listenFromTrack(
        { id: "t1", played_at: new Date("2026-01-02T03:04:05Z") },
        track,
        [],
      ),
    ).toStrictEqual({
      played_at: new Date("2026-01-02T03:04:05Z"),
      id: "t1",
      primaryArtistId: "ar1",
      albumId: "alb1",
      artistIds: ["ar1", "ar2"],
      durationMs: 215_000,
    });
  });

  test("stores the listen under the track it was merged into", () => {
    expect(
      listenFromTrack(
        { id: "t1", played_at: new Date("2026-01-02T03:04:05Z") },
        { ...track, mergedInto: "t9" },
        [],
      ).id,
    ).toBe("t9");
  });

  test("marks a listen of a blacklisted primary artist", () => {
    expect(
      listenFromTrack(
        { id: "t1", played_at: new Date("2026-01-02T03:04:05Z") },
        track,
        ["ar1"],
      ),
    ).toStrictEqual(expect.objectContaining({ blacklistedBy: ["artist"] }));
  });
});
