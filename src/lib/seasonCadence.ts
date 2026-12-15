/**
 * Season cadence (ADR 0059).
 *
 * A cadence is a fixed calendar that turns "create a Season with dates" into
 * "pick how the year is divided". Periods are calendar-anchored and disjoint by
 * construction, so a group never has to think about dates or leave a gap.
 *
 * All boundaries are UTC calendar days, matching the rest of the Season code
 * (`seasonDayKey` in seasonSetup.server.ts). A period's `closesAt` is the first
 * instant of its last day; Season windows compare by day, so the whole last day
 * counts.
 */

export const SEASON_CADENCES = ["quarterly", "yearly", "portuguese-league"] as const;

export type SeasonCadence = (typeof SEASON_CADENCES)[number];

/**
 * The refusal both Season writes (cadence pick, manual create) return when
 * Competitive rankings or balanced teams are off. The stable `code` lets
 * clients answer in the viewer's language instead of showing this English
 * `error` sentence; changing the sentence must not change the code.
 */
export const SEASON_RANKINGS_REQUIRED_CODE = "season_requires_rankings";
export const SEASON_RANKINGS_REQUIRED_MESSAGE = "Season registration requires ELO and balanced teams.";

export function parseSeasonCadence(value: unknown): SeasonCadence | null {
  return typeof value === "string" && (SEASON_CADENCES as readonly string[]).includes(value)
    ? (value as SeasonCadence)
    : null;
}

export interface CadencePeriod {
  /** Stable identifier for the period, e.g. "2026-Q4", "2026", "2026/27". */
  key: string;
  /** Default Season name, e.g. "2026 Q4", "2026", "2026/27". */
  name: string;
  opensAt: Date;
  closesAt: Date;
}

function utc(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month, day));
}

/** Period containing `date`, or null when the cadence has an off-season (league). */
export function cadencePeriodIndex(cadence: SeasonCadence, date: Date): number | null {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  switch (cadence) {
    case "quarterly":
      return year * 4 + Math.floor(month / 3);
    case "yearly":
      return year;
    case "portuguese-league":
      // Aug–May season. June and July are the off-season (no period).
      if (month >= 7) return year;
      if (month <= 4) return year - 1;
      return null;
  }
}

export function cadencePeriodByIndex(cadence: SeasonCadence, index: number): CadencePeriod {
  switch (cadence) {
    case "quarterly": {
      const year = Math.floor(index / 4);
      const quarter = index % 4;
      return {
        key: `${year}-Q${quarter + 1}`,
        name: `${year} Q${quarter + 1}`,
        opensAt: utc(year, quarter * 3, 1),
        // Day 0 of the next quarter is the last day of this one.
        closesAt: utc(year, quarter * 3 + 3, 0),
      };
    }
    case "yearly":
      return {
        key: `${index}`,
        name: `${index}`,
        opensAt: utc(index, 0, 1),
        closesAt: utc(index, 11, 31),
      };
    case "portuguese-league":
      return {
        key: `${index}/${String(index + 1).slice(-2)}`,
        name: `${index}/${String(index + 1).slice(-2)}`,
        opensAt: utc(index, 7, 1),
        closesAt: utc(index + 1, 4, 31),
      };
  }
}

/** The period containing `date`, or null during the league off-season. */
export function cadencePeriodAt(cadence: SeasonCadence, date: Date): CadencePeriod | null {
  const index = cadencePeriodIndex(cadence, date);
  return index === null ? null : cadencePeriodByIndex(cadence, index);
}

/**
 * `count` consecutive periods starting with the one containing `date` (or the
 * next upcoming one during an off-season). Never returns overlapping periods.
 */
export function cadencePeriodsFrom(cadence: SeasonCadence, date: Date, count: number): CadencePeriod[] {
  const index = cadencePeriodIndex(cadence, date);
  // During the league off-season the next season starts in August of this year.
  const start = index ?? date.getUTCFullYear();
  return Array.from({ length: Math.max(0, count) }, (_, offset) =>
    cadencePeriodByIndex(cadence, start + offset),
  );
}
