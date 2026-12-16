/**
 * Lineup parity report / reconcile (#2341).
 *
 * Read-only by default: reports every played occurrence whose frozen
 * `GameHistory.teamsSnapshot` disagrees with the canonical drawn Game lineup.
 * With `--apply`, clears the frozen snapshot on those rows (the Game lineup is
 * canonical and served reads already derive from it, so no served lineup
 * changes). Idempotent.
 *
 * Usage:
 *   sh scripts/with-env.sh tsx scripts/lineup-parity.ts           # report
 *   sh scripts/with-env.sh tsx scripts/lineup-parity.ts <eventId> # one event
 *   sh scripts/with-env.sh tsx scripts/lineup-parity.ts --apply   # clear mismatches
 */
import { prisma } from "../src/lib/db.server";
import { findLineupMismatches, reconcileLineupSnapshots } from "../src/lib/lineupParity.server";

async function main() {
  const apply = process.argv.includes("--apply");
  const eventId = process.argv.slice(2).find((arg) => !arg.startsWith("--"));

  if (apply) {
    const result = await reconcileLineupSnapshots(prisma, eventId);
    console.log(`Cleared ${result.cleared} mismatched snapshot(s) of ${result.mismatched} found.`);
    return;
  }

  const mismatches = await findLineupMismatches(prisma, eventId);
  for (const m of mismatches) {
    console.log(
      `${m.historyId} event=${m.eventId} date=${m.dateTime.toISOString()} snapshot=[${m.snapshotTeams.join(",")}] game=[${m.gameTeams.join(",")}]`,
    );
  }
  console.log(`Lineup parity: ${mismatches.length} mismatched occurrence(s).`);
  if (mismatches.length > 0) process.exitCode = 1;
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
