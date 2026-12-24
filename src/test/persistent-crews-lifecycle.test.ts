import { describe, it, expect } from "vitest";
import {
  canViewAvailability, transitionEntry, canConfirmForSeason,
  qualifiesForGreenLane, greenLaneClearIds, handoverCaptaincy, vacateCaptaincy,
  canPerformPoolAction,
  type GreenLaneCandidate, type GreenLaneMember, type PoolCrew, type PoolActor, type PoolTarget,
} from "~/lib/persistentCrews";

/** Slice 2 of #2386: pure lifecycle/green-lane/pool rules shared with :app and :wear. */

describe("SeasonEntry lifecycle", () => {
  it("walks Draft → Confirming → Pending review → Approved", () => {
    expect(transitionEntry("draft", "confirm")).toEqual({ ok: true, state: "confirming" });
    expect(transitionEntry("confirming", "submit")).toEqual({ ok: true, state: "pending" });
    expect(transitionEntry("pending", "approve")).toEqual({ ok: true, state: "approved" });
  });

  it("covers every reverse and cancel path", () => {
    expect(transitionEntry("confirming", "unconfirm")).toEqual({ ok: true, state: "draft" });
    expect(transitionEntry("pending", "unconfirm")).toEqual({ ok: true, state: "confirming" });
    expect(transitionEntry("pending", "reject", "Unbalanced")).toEqual({ ok: true, state: "rejected" });
    expect(transitionEntry("rejected", "reopen")).toEqual({ ok: true, state: "draft" });
    for (const state of ["draft", "confirming", "pending", "approved"] as const) {
      expect(transitionEntry(state, "withdraw")).toEqual({ ok: true, state: "withdrawn" });
    }
    expect(transitionEntry("withdrawn", "reopen")).toEqual({ ok: true, state: "draft" });
  });

  it("requires a non-empty organizer reason to reject", () => {
    expect(transitionEntry("pending", "reject")).toEqual({ ok: false, error: "A rejection reason is required." });
    expect(transitionEntry("pending", "reject", "   ")).toEqual({ ok: false, error: "A rejection reason is required." });
  });

  it("rejects transitions that the state machine does not allow", () => {
    expect(transitionEntry("draft", "approve")).toEqual({ ok: false, error: "Cannot approve an entry in draft." });
    expect(transitionEntry("approved", "confirm")).toEqual({ ok: false, error: "Cannot confirm an entry in approved." });
    expect(transitionEntry("withdrawn", "submit")).toEqual({ ok: false, error: "Cannot submit an entry in withdrawn." });
  });
});

describe("availability intent", () => {
  it("shows a player their own intent and others' only to captain or deputy", () => {
    const player = { eventPlayerId: "p1", isCaptain: false, isDeputy: false };
    expect(canViewAvailability(player, "p1")).toBe(true);
    expect(canViewAvailability(player, "p2")).toBe(false);
    expect(canViewAvailability({ ...player, isCaptain: true }, "p2")).toBe(true);
    expect(canViewAvailability({ ...player, isDeputy: true }, "p2")).toBe(true);
  });
});

describe("one confirmation per Season", () => {
  it("blocks a second entry in the same Season but allows the same entry and other Seasons", () => {
    const existing = [{ seasonId: "s1", entryId: "e1" }];
    expect(canConfirmForSeason(existing, "s1", "e1")).toBe(true);
    expect(canConfirmForSeason(existing, "s1", "e2")).toBe(false);
    expect(canConfirmForSeason(existing, "s2", "e2")).toBe(true);
    expect(canConfirmForSeason([], "s1", "e2")).toBe(true);
  });
});

function member(overrides: Partial<GreenLaneMember> = {}): GreenLaneMember {
  return { userId: "u1", eventId: "e1", availability: "in", seasonConfirmations: 1, ...overrides };
}

function candidate(
  overrides: Partial<GreenLaneCandidate> = {},
  members: readonly GreenLaneMember[] = [member({ userId: "u1" }), member({ userId: "u2" }), member({ userId: "u3" })],
): GreenLaneCandidate {
  return {
    id: "entry-1", state: "pending", eventId: "e1",
    structurallyValid: true, balanceFlagged: false, members, ...overrides,
  };
}

describe("green-lane auto-clear at registration close", () => {
  it("clears a submitted entry with 3–5 exclusive, account-linked, in members", () => {
    expect(qualifiesForGreenLane(candidate())).toBe(true);
    expect(qualifiesForGreenLane(candidate({}, [
      member({ userId: "u1" }), member({ userId: "u2" }), member({ userId: "u3" }),
      member({ userId: "u4" }), member({ userId: "u5" }),
    ]))).toBe(true);
  });

  it("refuses entries outside the submitted state or with structural/balance problems", () => {
    expect(qualifiesForGreenLane(candidate({ state: "confirming" }))).toBe(false);
    expect(qualifiesForGreenLane(candidate({ structurallyValid: false }))).toBe(false);
    expect(qualifiesForGreenLane(candidate({ balanceFlagged: true }))).toBe(false);
  });

  it("refuses 2 or 6 confirmed members", () => {
    expect(qualifiesForGreenLane(candidate({}, [member(), member()]))).toBe(false);
    expect(qualifiesForGreenLane(candidate({}, Array.from({ length: 6 }, (_, i) => member({ userId: `u${i}` }))))).toBe(false);
  });

  it("refuses unlinked, foreign-event, non-in or non-exclusive members", () => {
    expect(qualifiesForGreenLane(candidate({}, [member({ userId: null }), member(), member()]))).toBe(false);
    expect(qualifiesForGreenLane(candidate({}, [member({ eventId: "e2" }), member(), member()]))).toBe(false);
    expect(qualifiesForGreenLane(candidate({}, [member({ availability: "out" }), member(), member()]))).toBe(false);
    expect(qualifiesForGreenLane(candidate({}, [member({ availability: "undecided" }), member(), member()]))).toBe(false);
    expect(qualifiesForGreenLane(candidate({}, [member({ seasonConfirmations: 2 }), member(), member()]))).toBe(false);
  });

  it("returns a deterministic list of only the clearing entries", () => {
    const blocked = candidate({ id: "blocked", balanceFlagged: true });
    expect(greenLaneClearIds([])).toEqual([]);
    expect(greenLaneClearIds([candidate({ id: "z" }), blocked, candidate({ id: "a" })])).toEqual(["a", "z"]);
  });
});

describe("captaincy handover and vacancy", () => {
  it("hands over without letting the new captain keep deputy", () => {
    expect(handoverCaptaincy({ captainEventPlayerId: "c1", deputyEventPlayerId: "d1" }, "p2"))
      .toEqual({ captainEventPlayerId: "p2", deputyEventPlayerId: "d1" });
    expect(handoverCaptaincy({ captainEventPlayerId: "c1", deputyEventPlayerId: "d1" }, "d1"))
      .toEqual({ captainEventPlayerId: "d1", deputyEventPlayerId: null });
  });

  it("promotes deputy on captain departure and leaves other members untouched", () => {
    expect(vacateCaptaincy({ captainEventPlayerId: "c1", deputyEventPlayerId: "d1" }, "c1"))
      .toEqual({ captainEventPlayerId: "d1", deputyEventPlayerId: null });
    expect(vacateCaptaincy({ captainEventPlayerId: "c1", deputyEventPlayerId: null }, "c1"))
      .toEqual({ captainEventPlayerId: null, deputyEventPlayerId: null });
    expect(vacateCaptaincy({ captainEventPlayerId: "c1", deputyEventPlayerId: "d1" }, "d1"))
      .toEqual({ captainEventPlayerId: "c1", deputyEventPlayerId: null });
    expect(vacateCaptaincy({ captainEventPlayerId: "c1", deputyEventPlayerId: "d1" }, "other"))
      .toEqual({ captainEventPlayerId: "c1", deputyEventPlayerId: "d1" });
  });
});

function crew(overrides: Partial<PoolCrew> = {}): PoolCrew {
  return { eventId: "e1", status: "active", lookingForPlayers: false, captainEventPlayerId: "cap", ...overrides };
}
function actor(overrides: Partial<PoolActor> = {}): PoolActor {
  return { eventPlayerId: "cap", isLegacyCaptain: false, ...overrides };
}
function target(overrides: Partial<PoolTarget> = {}): PoolTarget {
  return { eventPlayerId: "p2", player: { eventId: "e1", userId: "u2" }, ...overrides };
}

describe("direct pool operations", () => {
  it("freezes pool actions on dormant or archived Crews", () => {
    for (const status of ["dormant", "archived"]) {
      expect(canPerformPoolAction("invite", actor(), crew({ status }), target())).toBe(false);
      expect(canPerformPoolAction("express_interest", actor(), crew({ status, lookingForPlayers: true }), target())).toBe(false);
    }
  });

  it("lets the captain invite eligible account-linked players of the Event only", () => {
    expect(canPerformPoolAction("invite", actor(), crew(), target())).toBe(true);
    expect(canPerformPoolAction("invite", actor({ eventPlayerId: "p2" }), crew(), target())).toBe(false);
    expect(canPerformPoolAction("invite", actor(), crew(), target({ player: { eventId: "e1", userId: null } }))).toBe(false);
    expect(canPerformPoolAction("invite", actor(), crew(), target({ player: { eventId: "e2", userId: "u2" } }))).toBe(false);
    expect(canPerformPoolAction("invite", actor(), crew(), target({ eventPlayerId: "cap" }))).toBe(false);
    // Vacant persistent captaincy falls back to the legacy captain marker.
    expect(canPerformPoolAction("invite", actor({ isLegacyCaptain: true }), crew({ captainEventPlayerId: null }), target())).toBe(true);
    expect(canPerformPoolAction("invite", actor(), crew({ captainEventPlayerId: null }), target())).toBe(false);
  });

  it("lets the captain remove others but never themselves or the captain", () => {
    expect(canPerformPoolAction("remove", actor(), crew(), target())).toBe(true);
    expect(canPerformPoolAction("remove", actor({ eventPlayerId: "p2" }), crew(), target())).toBe(false);
    expect(canPerformPoolAction("remove", actor(), crew(), target({ eventPlayerId: "cap" }))).toBe(false);
  });

  it("lets a non-captain pool member leave, but not the captain", () => {
    expect(canPerformPoolAction("leave", actor({ eventPlayerId: "p2" }), crew(), target({ eventPlayerId: "p2" }))).toBe(true);
    expect(canPerformPoolAction("leave", actor(), crew(), target({ eventPlayerId: "cap" }))).toBe(false);
    expect(canPerformPoolAction("leave", actor({ eventPlayerId: "p3" }), crew(), target({ eventPlayerId: "p2" }))).toBe(false);
  });

  it("opens looking-for-players interest directly, without a proposal queue", () => {
    expect(canPerformPoolAction("express_interest", actor(), crew({ lookingForPlayers: true }), target())).toBe(true);
    expect(canPerformPoolAction("express_interest", actor(), crew(), target())).toBe(false);
    expect(canPerformPoolAction("express_interest", actor(), crew({ lookingForPlayers: true }), target({ player: { eventId: "e1", userId: null } }))).toBe(false);
  });
});
