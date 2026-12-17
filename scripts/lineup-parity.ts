/**
 * Read-only lineup parity report (and optional idempotent backfill) for #2341.
 *
 * Game + GameParticipant are the canonical lineup writer. This script reports
 * occurrences where a drawn Game and a frozen GameHistory.teamsSnapshot both
 * exist but name different players — the residue of the old dual write.
 *
 * Usage:
 *   sh scripts/with-env.sh tsx scripts/lineup-parity.ts            # report, exit 1 on disagreement
 *   sh scripts/with-env.sh tsx scripts/lineup-parity.ts --apply    # clear the disagreeing snapshots
 */
import { prisma, prismaReady } from "../src/lib/db.server";
import {
  findLineupDisagreements,
  findLineupParity,
  reconcileLineupDisagreements,
} from "../src/lib/lineupParity.server";

const apply = process.argv.includes("--apply");

async function report(): Promise<number> {
  const rows = await findLineupParity(prisma);
  const disagreements = findLineupDisagreements(rows);
  console.log(`Lineup parity: ${rows.length} game/occurrence comparisons`);
  for (const status of ["both", "game-only", "snapshot-only", "neither"] as const) {
    console.log(`  ${status.padEnd(14)} ${rows.filter((row) => row.status === status).length}`);
  }
  for (const row of disagreements) {
    console.log(
      `  DISAGREE history=${row.historyId ?? "-"} game=${row.gameId} event=${row.eventId} ` +
        `game=[${row.gameNames.join(", ")}] snapshot=[${row.snapshotNames.join(", ")}]`,
    );
  }
  console.log(`  disagreements ${disagreements.length}`);
  return disagreements.length;
}

async function main() {
  await prismaReady;
  const before = await report();
  if (!apply) {
    if (before > 0) {
      console.error(`${before} lineup disagreement(s) remain — run with --apply to reconcile.`);
      process.exitCode = 1;
    }
    return;
  }
  const { cleared } = await reconcileLineupDisagreements(prisma);
  console.log(`Cleared ${cleared} frozen snapshot(s).`);
  const after = await report();
  if (after > 0) {
    console.error(`${after} lineup disagreement(s) remain after --apply.`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
