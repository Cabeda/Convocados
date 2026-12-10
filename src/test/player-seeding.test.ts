import { describe, it, expect } from "vitest";
import {
  applySeedingVotes,
  pickAnchor,
  SEED_VOTES_NEEDED,
  type AnchorInfo,
  type SeedingVote,
} from "~/lib/playerSeeding";
import { ratingToMu, DEFAULT_SIGMA } from "~/lib/skill";

function anchor(name: string, rating: number, sigma = 3): AnchorInfo {
  return { name, rating, mu: ratingToMu(rating), sigma };
}

const ladder = [850, 925, 1000, 1075, 1150, 1225].map((r, i) => anchor(`P${i}`, r));

function vote(anchorName: string, rating: number, choice: SeedingVote["choice"]): SeedingVote {
  return { anchorName, anchorMu: ratingToMu(rating), anchorSigma: 3, choice };
}

describe("playerSeeding — pairwise placement", () => {
  it("starts an unknown player at 1000 with no votes", () => {
    const r = applySeedingVotes([]);
    expect(r.rating).toBe(1000);
    expect(r.informativeVotes).toBe(0);
    expect(r.seeded).toBe(false);
  });

  it("beating stronger anchors moves the.player up, losing to weaker moves down", () => {
    const up = applySeedingVotes([
      vote("P4", 1150, "candidate"),
      vote("P5", 1225, "candidate"),
    ]);
    expect(up.rating).toBeGreaterThan(1050);

    const down = applySeedingVotes([
      vote("P1", 925, "anchor"),
      vote("P0", 850, "anchor"),
    ]);
    expect(down.rating).toBeLessThan(950);
  });

  it("a tie pulls the estimate toward the anchor without overshooting it", () => {
    const r = applySeedingVotes([vote("P5", 1225, "tie")]);
    expect(r.rating).toBeGreaterThan(1000);
    expect(r.rating).toBeLessThan(1225);
    expect(r.informativeVotes).toBe(1);
  });

  it("skips do not move the estimate or count toward seeding", () => {
    const r = applySeedingVotes([
      vote("P2", 1000, "skip"),
      vote("P3", 1075, "candidate"),
    ]);
    expect(r.informativeVotes).toBe(1);
    expect(r.rating).toBeGreaterThan(1000);
  });

  it("seeds early once the bracket narrows to ≤80 (3 consistent reads); sigma shrinks by the full run", () => {
    const seq: SeedingVote[] = [];
    // True level ~1100: beat everyone below, lose to the top anchor.
    seq.push(vote("P2", 1000, "candidate"));
    seq.push(vote("P4", 1150, "anchor"));
    seq.push(vote("P3", 1075, "candidate"));
    let r = applySeedingVotes(seq);
    // Bracket [1075, 1150] is already ≤80 wide after 3 consistent reads —
    // placed well enough for balanced teams, no need to burn all 5.
    expect(r.bracketHigh - r.bracketLow).toBeLessThanOrEqual(80);
    expect(r.seeded).toBe(true);

    seq.push(vote("P1", 925, "candidate"));
    seq.push(vote("P0", 850, "candidate"));
    r = applySeedingVotes(seq);
    expect(r.informativeVotes).toBe(SEED_VOTES_NEEDED);
    expect(r.seeded).toBe(true);
    expect(r.sigma).toBeLessThan(DEFAULT_SIGMA);
    expect(r.rating).toBeGreaterThan(1000);
    expect(r.rating).toBeLessThan(1200);
  });

  it("contradictory answers keep the bracket wide — no early seeding", () => {
    const r = applySeedingVotes([
      vote("P5", 1225, "candidate"),
      vote("P0", 850, "anchor"),
      vote("P2", 1000, "candidate"),
    ]);
    expect(r.seeded).toBe(false);
  });

  it("clamps wild vote runs to a sane band instead of exploding", () => {
    const r = applySeedingVotes(
      [1225, 1225, 1225, 1225, 1225].map(() => vote("P5", 1225, "candidate")),
    );
    expect(r.rating).toBeLessThanOrEqual(1300);
    expect(r.rating).toBeGreaterThanOrEqual(700);
  });

  it("a re-rank prior starts from the current rating instead of 1000", () => {
    const r = applySeedingVotes(
      [vote("P3", 1075, "tie")],
      { mu: ratingToMu(900), sigma: 25 / 3 },
    );
    expect(r.rating).toBeGreaterThan(900);
    expect(r.rating).toBeLessThan(1075);
    // From the default prior the same tie would land above 1000.
    expect(r.rating).toBeLessThan(applySeedingVotes([vote("P3", 1075, "tie")]).rating);
  });

  it("pickAnchor chooses the ladder player nearest the current estimate, skipping excluded ones", () => {
    expect(pickAnchor(ladder, 1005, new Set())?.name).toBe("P2");
    expect(pickAnchor(ladder, 1005, new Set(["P2"]))?.name).toBe("P3");
    expect(pickAnchor(ladder, 2000, new Set())?.name).toBe("P5");
    expect(pickAnchor(ladder, 100, new Set())?.name).toBe("P0");
    expect(pickAnchor([], 1000, new Set())).toBeNull();
    expect(pickAnchor(ladder, 1000, new Set(ladder.map((a) => a.name)))).toBeNull();
  });

  it("alternating win/lose answers converges near the boundary between the two anchors", () => {
    const seq = [
      vote("P2", 1000, "candidate"),
      vote("P4", 1150, "anchor"),
      vote("P3", 1075, "candidate"),
      vote("P5", 1225, "anchor"),
      vote("P1", 925, "candidate"),
    ];
    const r = applySeedingVotes(seq);
    expect(r.rating).toBeGreaterThan(990);
    expect(r.rating).toBeLessThan(1160);
  });
});
