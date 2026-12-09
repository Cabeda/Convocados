import { describe, it, expect } from "vitest";
import {
  SEASON_CADENCES,
  parseSeasonCadence,
  cadencePeriodAt,
  cadencePeriodsFrom,
} from "~/lib/seasonCadence";

const day = (date: Date) => date.toISOString().slice(0, 10);

describe("seasonCadence — pure calendar", () => {
  it("accepts only the three known cadences", () => {
    expect(SEASON_CADENCES).toEqual(["quarterly", "yearly", "portuguese-league"]);
    for (const value of SEASON_CADENCES) expect(parseSeasonCadence(value)).toBe(value);
    expect(parseSeasonCadence("monthly")).toBeNull();
    expect(parseSeasonCadence(null)).toBeNull();
    expect(parseSeasonCadence(7)).toBeNull();
  });

  describe("quarterly", () => {
    it("covers a calendar quarter, last day included", () => {
      const period = cadencePeriodAt("quarterly", new Date("2026-02-15T12:00:00Z"));
      expect(period).toEqual({
        key: "2026-Q1",
        name: "2026 Q1",
        opensAt: new Date("2026-01-01T00:00:00Z"),
        closesAt: new Date("2026-03-31T00:00:00Z"),
      });
    });

    it("moves quarter on the first day and stays on the last", () => {
      expect(cadencePeriodAt("quarterly", new Date("2026-03-31T23:59:59Z"))?.key).toBe("2026-Q1");
      expect(cadencePeriodAt("quarterly", new Date("2026-04-01T00:00:00Z"))?.key).toBe("2026-Q2");
      expect(cadencePeriodAt("quarterly", new Date("2026-12-31T00:00:00Z"))?.key).toBe("2026-Q4");
    });

    it("hands over with no gap and no overlap", () => {
      const [q4, q1] = cadencePeriodsFrom("quarterly", new Date("2026-11-01T00:00:00Z"), 2);
      expect(day(q4.closesAt)).toBe("2026-12-31");
      expect(day(q1.opensAt)).toBe("2027-01-01");
      expect(q1.opensAt.getTime()).toBeGreaterThan(q4.closesAt.getTime());
    });
  });

  describe("yearly", () => {
    it("covers the calendar year", () => {
      const period = cadencePeriodAt("yearly", new Date("2026-07-01T00:00:00Z"));
      expect(period?.name).toBe("2026");
      expect(day(period!.opensAt)).toBe("2026-01-01");
      expect(day(period!.closesAt)).toBe("2026-12-31");
    });
  });

  describe("portuguese-league", () => {
    it("runs August to May across the year boundary", () => {
      const autumn = cadencePeriodAt("portuguese-league", new Date("2026-09-10T00:00:00Z"));
      const spring = cadencePeriodAt("portuguese-league", new Date("2027-02-10T00:00:00Z"));
      expect(autumn).toEqual({
        key: "2026/27",
        name: "2026/27",
        opensAt: new Date("2026-08-01T00:00:00Z"),
        closesAt: new Date("2027-05-31T00:00:00Z"),
      });
      expect(spring?.key).toBe("2026/27");
    });

    it("has a June–July off-season and resumes in August", () => {
      expect(cadencePeriodAt("portuguese-league", new Date("2027-06-15T00:00:00Z"))).toBeNull();
      const [next, after] = cadencePeriodsFrom("portuguese-league", new Date("2027-06-15T00:00:00Z"), 2);
      expect(next.key).toBe("2027/28");
      expect(day(next.opensAt)).toBe("2027-08-01");
      expect(after.key).toBe("2028/29");
    });
  });
});
