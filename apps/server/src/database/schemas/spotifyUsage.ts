import { Schema } from "mongoose";

import { UsageHour } from "../../tools/spotifyUsage/summary";

// One document per UTC hour with the Spotify requests sent in it, kept for
// 13 weeks: the longest range the admin view shows is 12 weeks. items has no
// default: hours counted before it existed are read from their requests.
export const SpotifyUsageSchema = new Schema<UsageHour>(
  {
    hour: { type: Date, required: true, unique: true, expires: "91d" },
    sources: { type: Schema.Types.Mixed, default: {} },
    outcomes: { type: Schema.Types.Mixed, default: {} },
    items: { type: Schema.Types.Mixed },
  },
  { versionKey: false },
);
