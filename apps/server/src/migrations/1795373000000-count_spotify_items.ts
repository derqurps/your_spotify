import { GlobalPreferencesModel } from "../database/Models";
import { logger } from "../tools/logger";
import { startMigration } from "../tools/migrations";
import { DEFAULT_DAILY_BUDGET } from "../tools/spotifyUsage/summary";

// The budget now counts Spotify items, and its default went from 4,500
// requests to 1,000 items. A budget still at the old default moves to the new
// one; a budget the admin set stays as it is.
const OLD_DEFAULT_DAILY_BUDGET = 4500;

export async function up() {
  startMigration("lower the default Spotify daily budget to items");

  const { modifiedCount } = await GlobalPreferencesModel.updateOne(
    { spotifyDailyBudget: OLD_DEFAULT_DAILY_BUDGET },
    { $set: { spotifyDailyBudget: DEFAULT_DAILY_BUDGET } },
  );
  logger.info(
    `Set the Spotify daily budget to ${DEFAULT_DAILY_BUDGET} items${modifiedCount ? "" : " (it was not at the old default)"}`,
  );
}

export async function down() {}
