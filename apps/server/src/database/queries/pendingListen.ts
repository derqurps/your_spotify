import { Types } from "mongoose";

import { PendingListenModel } from "../Models";
import { PendingListen } from "../schemas/pendingListen";

export const storePendingListens = async (
  listens: Omit<PendingListen, "createdAt">[],
) => {
  if (listens.length === 0) {
    return;
  }
  await PendingListenModel.insertMany(listens);
};

// Track ids of pending plays of this user, oldest first, each once
export const getPendingTrackIds = async (
  userId: string,
  limit: number,
): Promise<string[]> => {
  const rows = await PendingListenModel.aggregate<{ _id: string }>([
    { $match: { owner: new Types.ObjectId(userId) } },
    { $sort: { played_at: 1 } },
    { $group: { _id: "$id", first: { $first: "$played_at" } } },
    { $sort: { first: 1 } },
    { $limit: limit },
  ]);
  return rows.map((row) => row._id);
};

export const getPendingFor = (userId: string, trackIds: string[]) =>
  PendingListenModel.find({
    owner: new Types.ObjectId(userId),
    id: { $in: trackIds },
  }).lean();

// Removes the pending plays of a track, once their listens are stored
export const deletePendingFor = (userId: string, trackId: string) =>
  PendingListenModel.deleteMany({
    owner: new Types.ObjectId(userId),
    id: trackId,
  });

// One user with pending plays, if any
export const getUserWithPending = async (): Promise<string | undefined> => {
  const [row] = await PendingListenModel.aggregate<{ _id: Types.ObjectId }>([
    { $group: { _id: "$owner" } },
    { $limit: 1 },
  ]);
  return row?._id.toString();
};

// Songs (distinct track ids) and plays still pending for one user, and the
// date of the oldest play, for the settings page
export const getPendingSummary = async (userId: string) => {
  const [row] = await PendingListenModel.aggregate<{
    songs: number;
    plays: number;
    oldest: Date | null;
  }>([
    { $match: { owner: new Types.ObjectId(userId) } },
    {
      $group: {
        _id: null,
        plays: { $sum: 1 },
        oldest: { $min: "$played_at" },
        ids: { $addToSet: "$id" },
      },
    },
    { $project: { _id: 0, plays: 1, oldest: 1, songs: { $size: "$ids" } } },
  ]);
  return row ?? { songs: 0, plays: 0, oldest: null };
};
