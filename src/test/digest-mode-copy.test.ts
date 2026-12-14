/**
 * ADR 0018 — the digest switch's hint is the only place the setting explains
 * itself. The gate defers only the non-breakthrough Tier 2 pushes for the
 * Event's organizer: event-details pushes stay live, and kickoff reminders and
 * post-game score prompts are dropped rather than carried by the summary.
 * Pin the copy's claims to that gate so the prose cannot drift from the code.
 */
import { describe, it, expect } from "vitest";
import { translations, type Locale } from "~/lib/i18n";
import { DEFAULTS, wantsPushForJobType, type NotificationPrefs } from "~/lib/notificationPrefs.server";
import type { NotificationJobType } from "~/lib/notificationQueue.server";

const LOCALES = Object.keys(translations) as Locale[];

/** Digest on for the Event's organizer, every channel preference enabled. */
const digestPrefs: NotificationPrefs = { ...DEFAULTS, pushEnabled: true, digestMode: true };

// Enumerated so the deferred set is read from the gate, not restated from the
// private TIER_2_TYPES / DIGEST_BREAKTHROUGH_TYPES sets.
const ALL_TYPES: NotificationJobType[] = [
  "player_joined",
  "player_left",
  "player_joined_bench",
  "player_left_bench",
  "player_left_promoted",
  "event_details",
  "reminder",
  "post_game",
  "game_full",
  "spot_available",
  "rsvp_request",
  "game_cancelled",
  "game_invite",
  "bench_promoted_capacity",
  "payment_confirmed",
  "payment_self_reported",
  "payment_payer_check_in",
  "payer_assigned",
  "payer_changed",
  "payer_collecting",
  "payer_vacant",
  "recruitment",
  "few_spots_left",
  "player_invited",
  "crew_captain_nominated",
  "crew_captain_accepted",
  "season_prep",
  "know_player",
];

/** The categories the hint names, as the wording each locale uses for them. */
const CLAIMS: Record<Locale, { playerActivity: RegExp; eventDetails: RegExp; paused: RegExp; alwaysLive: RegExp }> = {
  en: { playerActivity: /player-activity/i, eventDetails: /event.details/i, paused: /paused/i, alwaysLive: /full game.*open spot/i },
  pt: { playerActivity: /atividade de jogadores/i, eventDetails: /detalhes do jogo/i, paused: /em pausa/i, alwaysLive: /casa cheia.*vaga aberta/i },
  es: { playerActivity: /actividad de jugadores/i, eventDetails: /detalles del partido/i, paused: /en pausa/i, alwaysLive: /equipo completo.*plaza libre/i },
  fr: { playerActivity: /activité des joueurs/i, eventDetails: /détails du match/i, paused: /mis en pause/i, alwaysLive: /complet.*place libre/i },
  de: { playerActivity: /Spieleraktivität/i, eventDetails: /Spieldetails/i, paused: /pausieren/i, alwaysLive: /volles Spiel.*freier Platz/i },
  it: { playerActivity: /attività dei giocatori/i, eventDetails: /dettagli della partita/i, paused: /in pausa/i, alwaysLive: /squadra al completo.*posto libero/i },
};

describe("digest settings copy — the hint matches the gate", () => {
  it("defers exactly the non-breakthrough Tier 2 pushes", () => {
    const deferred = ALL_TYPES.filter((type) => !wantsPushForJobType(digestPrefs, type, true));
    expect(deferred.sort()).toEqual([
      "bench_promoted_capacity",
      "payer_assigned",
      "payer_changed",
      "payer_collecting",
      "payment_confirmed",
      "player_joined",
      "player_joined_bench",
      "player_left",
      "player_left_bench",
      "player_left_promoted",
      "post_game",
      "reminder",
      "rsvp_request",
    ].sort());
  });

  it("names player-activity pushes as what waits for the summary", () => {
    expect(wantsPushForJobType(digestPrefs, "player_joined", true)).toBe(false);
    for (const locale of LOCALES) {
      expect(translations[locale].digestModeHint, locale).toMatch(CLAIMS[locale].playerActivity);
    }
  });

  it("never claims event-details pushes wait, because the gate keeps them live", () => {
    expect(wantsPushForJobType(digestPrefs, "event_details", true)).toBe(true);
    for (const locale of LOCALES) {
      expect(translations[locale].digestModeHint, locale).not.toMatch(CLAIMS[locale].eventDetails);
    }
  });

  it("says reminders and score prompts stop rather than wait", () => {
    for (const type of ["reminder", "post_game"] as const) {
      expect(wantsPushForJobType(digestPrefs, type, true)).toBe(false);
    }
    for (const locale of LOCALES) {
      expect(translations[locale].digestModeHint, locale).toMatch(CLAIMS[locale].paused);
    }
  });

  it("keeps the full-game / open-spot exception", () => {
    for (const type of ["game_full", "spot_available"] as const) {
      expect(wantsPushForJobType(digestPrefs, type, true)).toBe(true);
    }
    for (const locale of LOCALES) {
      expect(translations[locale].digestModeHint, locale).toMatch(CLAIMS[locale].alwaysLive);
    }
  });
});
