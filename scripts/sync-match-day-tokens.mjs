import { readFileSync, writeFileSync } from "node:fs";

const source = new URL("../src/theme/match-day.json", import.meta.url);
const target = new URL("../android-app/design-system/src/main/java/dev/convocados/designsystem/MatchDayTokens.kt", import.meta.url);
const { colors, radius, inset, card, touchTarget } = JSON.parse(readFileSync(source, "utf8"));
const constants = Object.entries(colors).flatMap(([mode, roles]) =>
  Object.entries(roles).map(([role, hex]) =>
    `    const val ${mode.toUpperCase()}_${role.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()} = 0xFF${hex.slice(1).toUpperCase()}`,
  ),
);
const output = [
  "package dev.convocados.designsystem",
  "",
  "// Generated from src/theme/match-day.json by scripts/sync-match-day-tokens.mjs.",
  "object MatchDayTokens {",
  ...constants,
  `    const val RADIUS = ${radius}`,
  `    const val INSET = ${inset}`,
  `    const val CARD_RADIUS = ${card.radius}`,
  `    const val CARD_INSET = ${card.inset}`,
  `    const val CARD_GAP = ${card.gap}`,
  `    const val CARD_GRID_MIN = ${card.gridMin}`,
  `    const val TOUCH_TARGET = ${touchTarget}`,
  "}",
  "",
].join("\n");
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== output) {
    throw new Error("Match-day tokens are out of sync. Run node scripts/sync-match-day-tokens.mjs");
  }
} else {
  writeFileSync(target, output);
}
