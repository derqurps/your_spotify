import { Schema, Types } from "mongoose";

// A play of a full-privacy import whose track the database did not know. It
// is kept apart from Infos until the resolver has the track's album and
// artists, so the stats never see a listen without them.
export interface PendingListen {
  owner: Types.ObjectId;
  // Spotify track id as the export gives it
  id: string;
  played_at: Date;
  // The export's duration of the play, the track's length is filled in later
  msPlayed: number;
  createdAt: Date;
}

export const PendingListenSchema = new Schema<PendingListen>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    id: { type: String, required: true, index: true },
    played_at: { type: Date, required: true },
    msPlayed: { type: Number, required: true },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { versionKey: false },
);

PendingListenSchema.index({ owner: 1, played_at: 1 });
