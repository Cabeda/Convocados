/**
 * OpenAPI 3.1 specification for the Convocados API.
 * Kept as a plain object so it can be served as JSON and validated in tests.
 *
 * Operations reachable without authentication MUST declare `security: []`.
 * `/llms.txt` and `src/test/llms.test.ts` derive the anonymous read surface
 * from that marker, so leaving it off silently hides an endpoint from agents.
 */

import pkg from "../../package.json";

/** Marks an operation as reachable without credentials. */
const anonymous: [] = [];

const eventIdParam = {
  name: "id",
  in: "path" as const,
  required: true,
  schema: { type: "string" },
  description: "Event ID",
};

const seasonIdParam = {
  name: "seasonId",
  in: "path" as const,
  required: true,
  schema: { type: "string" },
  description: "Season ID",
};

const errorResponses = {
  "400": { description: "Bad request" },
  "401": { description: "Unauthorized" },
  "403": { description: "Forbidden" },
  "404": { description: "Not found" },
};

/**
 * The read side of the history migration: teams and payments are served as
 * arrays built from the durable Game rows. `payments` is nullable because the
 * finance gate (or an absent settlement) answers null, exactly as the legacy
 * snapshot does. Declared once so the list and detail contracts cannot drift.
 */
const historyArraysResponseSchema = {
  type: "object",
  properties: {
    teams: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          players: { type: "array", items: { type: "string" } },
        },
        required: ["name", "players"],
      },
    },
    payments: {
      type: ["array", "null"],
      items: {
        type: "object",
        properties: {
          playerName: { type: "string" },
          amount: { type: "number" },
          status: { type: "string", enum: ["paid", "pending"] },
        },
        required: ["playerName", "amount", "status"],
      },
    },
  },
};

/** Every stored preference toggle; the read and write contracts share the list. */
const notificationPreferenceToggleNames = [
  "emailEnabled",
  "pushEnabled",
  "gameInviteEmail",
  "gameInvitePush",
  "gameReminderEmail",
  "gameReminderPush",
  "playerActivityPush",
  "eventDetailsPush",
  "postGamePush",
  "weeklySummaryEmail",
  "paymentReminderEmail",
  "paymentReminderPush",
  "invitesEnabled",
  "reminder24h",
  "reminder2h",
  "reminder1h",
] as const;

/** GET answers defaults-only when no row exists, so row metadata is optional. */
const notificationPreferencesResponseSchema = {
  type: "object",
  // Both branches always answer the digest pair (a stored row, or the column default).
  required: ["userId", ...notificationPreferenceToggleNames, "digestMode", "digestTime", "digestTimezone"],
  properties: {
    id: { type: "string" },
    userId: { type: "string" },
    ...Object.fromEntries(notificationPreferenceToggleNames.map((name) => [name, { type: "boolean" }])),
    digestMode: { type: "boolean" },
    digestTime: { type: "string" },
    digestTimezone: { type: ["string", "null"], description: "IANA zone the digest time was picked in; null for legacy rows" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
  },
};

/** The mute flags stored on an Event, plus the retired `muteReminders` legacy key. */
const notificationDefaultsResponseSchema = {
  type: "object",
  properties: {
    mutePlayerActivity: { type: "boolean" },
    muteReminders: { type: "boolean" },
    mutePostGame: { type: "boolean" },
    muteEventDetails: { type: "boolean" },
  },
};

export const openApiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Convocados API",
    version: pkg.version,
    description: "API for organizing pickup sports games — manage events, players, teams, and more.",
    license: { name: "MIT" },
  },
  servers: [
    { url: "https://convocados.cabeda.dev", description: "Production" },
    { url: "http://localhost:4321", description: "Local development" },
  ],
  paths: {
    "/api/health": {
      get: {
        summary: "Health check",
        tags: ["System"],
        security: anonymous,
        responses: { "200": { description: "Service is healthy" } },
      },
    },
    "/api/openapi.json": {
      get: {
        summary: "OpenAPI 3.1 specification (this document)",
        tags: ["System"],
        security: anonymous,
        responses: { "200": { description: "OpenAPI document" } },
      },
    },

    // ── Events ──────────────────────────────────────────────────────────
    "/api/events": {
      get: {
        summary: "List events (authenticated user's events)",
        tags: ["Events"],
        responses: { "200": { description: "List of events" } },
      },
      post: {
        summary: "Create a new event",
        tags: ["Events"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["title", "dateTime"],
                properties: {
                  title: { type: "string" },
                  location: { type: "string" },
                  city: { type: "string" },
                  dateTime: { type: "string", format: "date-time" },
                  timezone: { type: "string" },
                  maxPlayers: { type: "integer", default: 10 },
                  sport: { type: "string", default: "football-5v5" },
                  teamOneName: { type: "string", default: "Ninjas" },
                  teamTwoName: { type: "string", default: "Gunas" },
                  isRecurring: { type: "boolean" },
                  recurrenceRule: { type: "string" },
                  recurrenceFreq: { type: ["string", "null"] },
                  recurrenceInterval: { type: ["integer", "null"] },
                  recurrenceByDay: { type: ["string", "null"] },
                  latitude: { type: "number" },
                  longitude: { type: "number" },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Event created" },
          ...errorResponses,
        },
      },
    },
    "/api/events/public": {
      get: {
        summary: "List upcoming public events (soonest first)",
        tags: ["Events"],
        security: anonymous,
        parameters: [
          { name: "sport", in: "query", schema: { type: "string" }, description: "Filter by sport" },
          { name: "hasSpots", in: "query", schema: { type: "boolean" }, description: "Only events with available spots" },
          { name: "cursor", in: "query", schema: { type: "string" }, description: "Pagination cursor" },
        ],
        responses: { "200": { description: "List of upcoming public events" } },
      },
    },
    "/api/events/{id}": {
      get: {
        summary: "Get event details (anonymous link access; locked when password-protected)",
        tags: ["Events"],
        security: anonymous,
        parameters: [
          eventIdParam,
          { name: "inviteToken", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: {
          "200": { description: "Event details with players and teams" },
          "404": { description: "Event not found" },
        },
      },
    },
    "/api/events/{id}/title": {
      put: {
        summary: "Update event title",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { title: { type: "string" } } } } } },
        responses: { "200": { description: "Title updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/location": {
      put: {
        summary: "Update event location",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { location: { type: "string" } } } } } },
        responses: { "200": { description: "Location updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/sport": {
      put: {
        summary: "Update event sport",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { sport: { type: "string" } } } } } },
        responses: { "200": { description: "Sport updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/recurrence": {
      put: {
        summary: "Set or clear an event's recurrence (post-game repeat / make it recurring)",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  isRecurring: { type: "boolean" },
                  recurrenceFreq: { type: "string", enum: ["daily", "weekly", "monthly", "yearly"] },
                  recurrenceInterval: { type: "integer", minimum: 1 },
                  recurrenceByDay: { type: "string" },
                },
                required: ["isRecurring"],
              },
            },
          },
        },
        responses: { "200": { description: "Recurrence updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/visibility": {
      put: {
        summary: "Toggle event public/private visibility",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { isPublic: { type: "boolean" } } } } } },
        responses: { "200": { description: "Visibility updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/balanced": {
      put: {
        summary: "Toggle balanced teams mode",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Balanced mode updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/show-competitive-data": {
      put: {
        summary: "Toggle competitive data visibility",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { showCompetitiveData: { type: "boolean" } } } } } },
        responses: { "200": { description: "Competitive data visibility updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/manual-rating": {
      put: {
        summary: "Toggle manual rating",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { allowManualRating: { type: "boolean" } } } } } },
        responses: { "200": { description: "Manual rating updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/auto-confirm": {
      put: {
        summary: "Toggle auto-confirm for regulars",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { autoConfirmEnabled: { type: "boolean" }, autoConfirmThreshold: { type: "integer", minimum: 2, maximum: 5 } } } } } },
        responses: { "200": { description: "Auto-confirm updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/mvp-enabled": {
      put: {
        summary: "Toggle MVP voting",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { mvpEnabled: { type: "boolean" } } } } } },
        responses: { "200": { description: "MVP voting updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/mvp-elo-enabled": {
      put: {
        summary: "Toggle MVP ELO bonus",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { mvpEloEnabled: { type: "boolean" } } } } } },
        responses: { "200": { description: "MVP ELO updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/duration": {
      put: {
        summary: "Update game duration",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { durationMinutes: { type: "integer" } } } } } },
        responses: { "200": { description: "Duration updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/datetime": {
      put: {
        summary: "Update event date and time",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { dateTime: { type: "string" }, timezone: { type: "string" } } } } } },
        responses: { "200": { description: "Date/time updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/elo": {
      put: {
        summary: "Toggle ELO ratings for an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "ELO setting updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/competition": {
      put: {
        summary: "Update Competition settings (master enable, rank decay, inactive behavior)",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  enabled: { type: "boolean" },
                  rankDecayEnabled: { type: "boolean", deprecated: true, description: "Deprecated and ignored: Season Rank Points no longer decay. Accepted and stored for older clients." },
                  inactiveRankBehavior: { type: "string", enum: ["freeze", "reset"], deprecated: true, description: "Deprecated and ignored: Season Rank Points are counted from the Season's games. Accepted and stored for older clients." },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Competition settings updated" },
          "409": { description: "Locked while a Season is active or under review" },
          ...errorResponses,
        },
      },
    },
    "/api/events/{id}/seasons": {
      get: {
        summary: "List Seasons for an event",
        tags: ["Seasons"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Seasons list" }, ...errorResponses },
      },
      post: {
        summary: "Create a Season",
        tags: ["Seasons"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, registrationOpensAt: { type: "string" }, registrationClosesAt: { type: "string" } }, required: ["name", "registrationOpensAt", "registrationClosesAt"] } } },
        },
        responses: { "201": { description: "Season created" }, ...errorResponses },
      },
    },
    "/api/events/{id}/season-cadence": {
      put: {
        summary: "Pick how Seasons are created: quarterly, yearly, portuguese-league, or null for manual dates",
        description:
          "Picking a cadence creates the current and next Season at once; a sweep keeps them coming and warns " +
          "the owner and admins before one opens so the crews can be set up. Turning it off keeps existing Seasons.",
        tags: ["Seasons"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { cadence: { type: ["string", "null"], enum: ["quarterly", "yearly", "portuguese-league", null] } },
                required: ["cadence"],
              },
            },
          },
        },
        responses: {
          "200": { description: "Cadence saved; `created` counts the Seasons it made" },
          "409": { description: "Seasons need ELO and balanced teams" },
          ...errorResponses,
        },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/rank": {
      get: {
        summary: "Get the Season Rank table for an event Season (RP, Place and Tier per player)",
        description:
          "Rank Points (RP) are the Season's points: 3 per win, 1 per draw, 0 per loss, from 0 every Season. " +
          "Players come in official order (Place ascending, then name); rows level on every ranking criterion " +
          "share one Place. Tier cut-offs (`edges`) are fixed shares of `maxPoints` = 3 x `expectedGames`. " +
          "`hidden`, `provisional`, `seeded` and `anchor` are kept for old clients: `hidden` equals `display`, " +
          "`provisional` is always false, `seeded` always true, `anchor` always 0. " +
          "Rank Points, Tier and Place are the opted-in Season's public standings and stay visible to every reader " +
          "with Event access even when the Event sets `showCompetitiveData = false`; individual statistics and " +
          "per-game results live on the gated `/history/leaderboard` route.",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        responses: {
          "200": {
            description: "Season Rank table",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["seasonId", "players", "edges", "expectedGames", "maxPoints", "anchor", "gamesCount", "enabled"],
                  properties: {
                    seasonId: { type: "string" },
                    players: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["name", "hidden", "display", "tier", "tierName", "games", "provisional", "place", "decidedBy"],
                        properties: {
                          name: { type: "string" },
                          hidden: { type: "number", description: "Equal to display (RP). Kept for old clients." },
                          display: { type: "number", description: "Rank Points: the player's Season points." },
                          tier: { type: "integer", description: "Index into Bronze, Silver, Gold, Platinum, Diamond, Master." },
                          tierName: { type: "string" },
                          games: { type: "integer" },
                          provisional: { type: "boolean", enum: [false], description: "Always false. Kept for old clients." },
                          seeded: { type: "boolean", enum: [true], description: "Always true. Kept for old clients." },
                          place: { type: "integer", description: "Shared Place (1, 2, 2, 4)." },
                          decidedBy: {
                            type: ["string", "null"],
                            enum: ["rp", "games", "goalDifference", "goalsFor", "wins", null],
                            description: "First criterion separating this row from the row below; null for the last row or a row level with it.",
                          },
                        },
                      },
                    },
                    edges: { type: "array", items: { type: "number" }, description: "Six Tier cut-offs scaled to the Season; the first is 0." },
                    expectedGames: { type: "integer", description: "Games the Season is expected to hold (floor 4, 8 without a recurrence rule)." },
                    maxPoints: { type: "integer", description: "3 x expectedGames." },
                    anchor: { type: "number", enum: [0], description: "Retired; always 0." },
                    gamesCount: { type: "integer" },
                    enabled: { type: "boolean" },
                    youName: { type: ["string", "null"] },
                  },
                },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    "/api/events/{id}/history/leaderboard": {
      get: {
        summary: "Get the player and Crew standings for an event or one of its Seasons",
        description:
          "Players are ordered by RP, then fewer games played, goal difference, goals for and wins; `rank` is the " +
          "shared Place. `goalsFor`, `goalsAgainst` and `goalDifference` are TEAM goals while the player was on the " +
          "pitch. `goals`, `assists` and `mvp` are the player's own season-scoped numbers (0 when none are recorded) " +
          "and never affect the order. `games` lists every counted game with the RP it paid. When the event hides " +
          "competitive data, an Event-wide scope is fully hidden (`hidden: true`, empty lists) from non-admins; a " +
          "scoped Season keeps its real Crew standings, scope and games count with `hidden: true` and empty " +
          "`players`, so opted-in standings stay visible (Rank Points, Tier and Place come from the ungated " +
          "`/rank` route).",
        tags: ["Seasons"],
        parameters: [
          eventIdParam,
          { name: "seasonId", in: "query", schema: { type: "string" }, description: "A Season id, or `all` for event-wide standings" },
        ],
        responses: {
          "200": {
            description: "Standings",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["scope", "players", "crews", "gamesCount"],
                  properties: {
                    scope: {
                      type: "object",
                      properties: {
                        type: { type: "string", enum: ["event", "season"] },
                        seasonId: { type: ["string", "null"] },
                        name: { type: ["string", "null"] },
                        startsAt: { type: ["string", "null"] },
                        endsAt: { type: ["string", "null"] },
                      },
                    },
                    players: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["rank", "name", "points", "played", "wins", "draws", "losses", "goalsFor", "goalsAgainst", "goalDifference", "decidedBy", "goals", "assists", "mvp", "games"],
                        properties: {
                          rank: { type: "integer", description: "Shared Place (1, 2, 2, 4)." },
                          name: { type: "string" },
                          crewName: { type: ["string", "null"] },
                          points: { type: "integer", description: "Rank Points: 3 per win, 1 per draw." },
                          played: { type: "integer" },
                          wins: { type: "integer" },
                          draws: { type: "integer" },
                          losses: { type: "integer" },
                          goalsFor: { type: "integer", description: "TEAM goals while the player was on the pitch." },
                          goalsAgainst: { type: "integer" },
                          goalDifference: { type: "integer" },
                          decidedBy: {
                            type: ["string", "null"],
                            enum: ["rp", "games", "goalDifference", "goalsFor", "wins", null],
                          },
                          goals: { type: "integer", description: "The player's own goals this Season." },
                          assists: { type: "integer" },
                          mvp: { type: "integer", description: "MVP awards this Season." },
                          games: {
                            type: "array",
                            description: "Per-game results, oldest first.",
                            items: {
                              type: "object",
                              required: ["gameId", "dateTime", "side", "ownScore", "opponentScore", "result", "rp", "goals", "assists", "mvp"],
                              properties: {
                                gameId: { type: "string" },
                                dateTime: { type: "string" },
                                side: { type: "integer", enum: [1, 2] },
                                ownScore: { type: "integer" },
                                opponentScore: { type: "integer" },
                                result: { type: "string", enum: ["W", "D", "L"] },
                                rp: { type: "integer", enum: [3, 1, 0] },
                                goals: { type: "integer" },
                                assists: { type: "integer" },
                                mvp: { type: "boolean" },
                              },
                            },
                          },
                        },
                      },
                    },
                    crews: { type: "array", items: { type: "object" } },
                    gamesCount: { type: "integer" },
                    hidden: { type: "boolean" },
                  },
                },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    "/api/events/{id}/seasons/{seasonId}": {
      get: {
        summary: "Get a Season's detail (members, crews, standings)",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam, { name: "crewInviteToken", in: "query", schema: { type: "string" }, description: "Crew invite token" }],
        responses: { "200": { description: "Season detail" }, ...errorResponses },
      },
      patch: {
        summary: "Update, activate, complete, cancel, or reopen a Season",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { action: { type: "string", enum: ["update", "activate", "complete", "cancel", "reopen"] }, name: { type: "string" }, registrationOpensAt: { type: "string" }, registrationClosesAt: { type: "string" }, reason: { type: "string" } }, required: ["action"] } } },
        },
        responses: { "200": { description: "Season updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/membership": {
      post: {
        summary: "Join a Season",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { eventPlayerId: { type: "string" } }, required: ["eventPlayerId"] } } },
        },
        responses: { "200": { description: "Joined" }, ...errorResponses },
      },
      delete: {
        summary: "Leave a Season",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        responses: { "200": { description: "Left" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/memberships": {
      post: {
        summary: "Add a Season member (admin)",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { eventPlayerId: { type: "string" }, crewId: { type: "string" } }, required: ["eventPlayerId"] } } },
        },
        responses: { "200": { description: "Member added" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/memberships/bulk": {
      post: {
        summary: "Bulk-enroll recent players as Season members (admin)",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: { "200": { description: "Members added" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/memberships/candidates": {
      get: {
        summary: "List candidate players for a Season (admin)",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        responses: { "200": { description: "Candidates" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/memberships/{membershipId}": {
      delete: {
        summary: "Remove a Season member (admin)",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam, { name: "membershipId", in: "path" as const, required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Member removed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/crew-proposals": {
      get: {
        summary: "List Season Crew proposals and eligible candidates",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        responses: { "200": { description: "Proposals and candidates" }, ...errorResponses },
      },
      post: {
        summary: "Submit a Season Crew proposal",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", properties: { action: { type: "string", enum: ["claim-invite", "invite", "captain", "add", "remove"] }, token: { type: "string" }, email: { type: "string" }, name: { type: "string" }, crewId: { type: "string" }, targetCrewId: { type: "string" }, membershipId: { type: "string" }, membershipIds: { type: "array", items: { type: "string" } }, members: { type: "array", items: { type: "object", properties: { membershipId: { type: "string" }, userId: { type: "string" } } } } } },
            },
          },
        },
        responses: { "201": { description: "Proposal created" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/crew-proposals/{proposalId}": {
      patch: {
        summary: "Review a Season Crew proposal, or accept a captain nomination",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam, { name: "proposalId", in: "path" as const, required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["decision"],
                properties: {
                  decision: { type: "string", enum: ["approve", "reject", "accept"] },
                  rejectionReason: { type: "string" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Proposal reviewed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/crews": {
      post: {
        summary: "Save Season Crews (admin)",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { crews: { type: "array", items: { type: "object", properties: { name: { type: "string" }, membershipIds: { type: "array", items: { type: "string" } } }, required: ["name", "membershipIds"] } } }, required: ["crews"] } } },
        },
        responses: { "200": { description: "Crews saved" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/crews/recommend": {
      post: {
        summary: "Recommend balanced Season Crews (admin)",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { crewCount: { type: "number" } }, required: ["crewCount"] } } },
        },
        responses: { "200": { description: "Crews recommended" }, ...errorResponses },
      },
    },
    "/api/events/{id}/seasons/{seasonId}/crews/{crewId}": {
      delete: {
        summary: "Delete a Season Crew (admin)",
        tags: ["Seasons"],
        parameters: [eventIdParam, seasonIdParam, { name: "crewId", in: "path" as const, required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Crew deleted" }, ...errorResponses },
      },
    },
    "/api/events/{id}/hide-elo-in-teams": {
      put: {
        summary: "Toggle hiding ELO in team view",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { hideEloInTeams: { type: "boolean" } } } } } },
        responses: { "200": { description: "Hide ELO setting updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/split-costs": {
      put: {
        summary: "Toggle split costs for an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { splitCostsEnabled: { type: "boolean" } } } } } },
        responses: { "200": { description: "Split costs setting updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/positions-enabled": {
      put: {
        summary: "Toggle positions for an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { positionsEnabled: { type: "boolean" } } } } } },
        responses: { "200": { description: "Positions setting updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/cost": {
      get: {
        summary: "Get event cost",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: {
          "200": { description: "Event cost" },
          "404": { description: "Event not found" },
        },
      },
      put: {
        summary: "Set event cost and payment details",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["totalAmount"],
                properties: {
                  totalAmount: { type: "number" },
                  currency: { type: "string" },
                  scope: { type: "string", enum: ["this_game", "all_future"] },
                  paymentDetails: { type: ["string", "null"] },
                  paymentMethods: {},
                  monthlyEnabled: { type: "boolean" },
                  monthlyFeeCents: { type: ["integer", "null"] },
                  monthlyGamesCovered: { type: ["integer", "null"] },
                  dropInSurchargeCents: { type: ["integer", "null"] },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Cost saved" }, ...errorResponses },
      },
    },
    "/api/events/{id}/cost/override": {
      put: {
        summary: "Override player cost amount",
        tags: ["Payments"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Cost override saved" }, ...errorResponses },
      },
    },
    "/api/events/{id}/follow": {
      get: {
        summary: "Get follow status for an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Follow status" }, "401": { description: "Unauthorized" } },
      },
      post: {
        summary: "Follow an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Followed" }, ...errorResponses },
      },
      put: {
        summary: "Update follow notification overrides",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  mutePlayerActivity: { type: ["boolean", "null"] },
                  muteReminders: { type: ["boolean", "null"] },
                  mutePostGame: { type: ["boolean", "null"] },
                  muteEventDetails: { type: ["boolean", "null"] },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Follow updated" }, ...errorResponses },
      },
      delete: {
        summary: "Unfollow an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Unfollowed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/invitation-opt-out": {
      post: {
        summary: "Toggle per-event invite opt-out (ADR 0025)",
        description:
          "While set, RSVP pings, recruitment pings, suggestions and PlayerInvite creation are suppressed for this event. Reversible; cleared automatically when the caller rejoins the player list.",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["optOut"],
                properties: { optOut: { type: "boolean" } },
              },
            },
          },
        },
        responses: { "200": { description: "Opt-out state updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/rsvp": {
      get: {
        summary: "Get the caller's RSVP for an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "RSVP status" }, ...errorResponses },
      },
      post: {
        summary: "Submit RSVP (yes/no/maybe) for an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { status: { type: "string", enum: ["yes", "no", "maybe"] } } } } } },
        responses: { "200": { description: "RSVP submitted" }, ...errorResponses },
      },
    },
    "/api/events/{id}/leave": {
      post: {
        summary: "Leave the event as the authenticated player (archives Player, sets RSVP no, unfollows)",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Left the event" }, ...errorResponses },
      },
    },
    "/api/events/{id}/no-show": {
      post: {
        summary: "Mark a player as no-show for a game (owner/admin)",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" }, eventPlayerId: { type: "string" }, noShow: { type: "boolean" } } } } } },
        responses: { "200": { description: "No-show updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/access": {
      get: {
        summary: "Get whether the event is password-protected",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Access state" }, ...errorResponses },
      },
      put: {
        summary: "Set or remove event password",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { password: { type: ["string", "null"] } } } } } },
        responses: { "200": { description: "Access updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/access/invites": {
      get: {
        summary: "List email invites for a password-protected event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Invites" }, ...errorResponses },
      },
      post: {
        summary: "Invite an email to a password-protected event",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email"], properties: { email: { type: "string" } } } } } },
        responses: { "201": { description: "Invite created" }, ...errorResponses },
      },
      delete: {
        summary: "Remove an email invite",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["userId"], properties: { userId: { type: "string" } } } } } },
        responses: { "200": { description: "Invite removed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/access/bans": {
      get: {
        summary: "List users banned from the event by its owner",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Bans" }, ...errorResponses },
      },
      post: {
        summary: "Ban a user from the event by email or user ID (owner only; also removes them from the roster)",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { email: { type: "string" }, userId: { type: "string" } } } } } },
        responses: { "201": { description: "User banned" }, ...errorResponses },
      },
      delete: {
        summary: "Lift a user's ban from the event (owner only)",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["userId"], properties: { userId: { type: "string" } } } } } },
        responses: { "200": { description: "Ban removed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/access/verify": {
      post: {
        summary: "Verify event password",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["password"], properties: { password: { type: "string" } } } } } },
        responses: { "200": { description: "Password verified" }, ...errorResponses },
      },
    },
    "/api/events/{id}/admins": {
      get: {
        summary: "List event admins",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Admins" }, ...errorResponses },
      },
      post: {
        summary: "Add an event admin by user ID or email",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { userId: { type: "string" }, email: { type: "string" } } } } } },
        responses: { "201": { description: "Admin added" }, ...errorResponses },
      },
      delete: {
        summary: "Remove an event admin",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["userId"], properties: { userId: { type: "string" } } } } } },
        responses: { "200": { description: "Admin removed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/admins/candidates": {
      get: {
        summary: "List admin candidates, optionally filtered by a search query",
        tags: ["Events"],
        parameters: [eventIdParam, { name: "q", in: "query", schema: { type: "string" }, description: "Name or email search" }],
        responses: { "200": { description: "Admin candidates" }, ...errorResponses },
      },
    },
    "/api/events/{id}/archive": {
      put: {
        summary: "Archive or unarchive an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["archive"],
                properties: { archive: { type: "boolean" } },
              },
            },
          },
        },
        responses: { "200": { description: "Event archive state updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/post-game-status": {
      get: {
        summary: "Get post-game status (voting, MVP)",
        tags: ["Events"],
        parameters: [
          eventIdParam,
          { name: "poll", in: "query", required: false, schema: { type: "string", enum: ["1"] }, description: "The page's 15 s refresh: omits viewerNames and payerHasPaymentDetails, which do not change while the page is open" },
        ],
        responses: { "200": { description: "Post-game status" } },
      },
    },
    "/api/events/{id}/priority": {
      get: {
        summary: "Get Priority settings, enrollments and eligible players",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Priority settings and enrollments" }, ...errorResponses },
      },
      put: {
        summary: "Update Priority settings",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  priorityEnabled: { type: "boolean" },
                  priorityThreshold: { type: "integer" },
                  priorityWindow: { type: "integer" },
                  priorityMaxPercent: { type: "integer" },
                  priorityDeadlineHours: { type: "integer" },
                  priorityMinGames: { type: "integer" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Priority settings updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/priority/{userId}": {
      delete: {
        summary: "Remove a player from the Priority list",
        tags: ["Events"],
        parameters: [eventIdParam, { name: "userId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Player removed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/priority/confirm": {
      post: {
        summary: "Confirm Priority enrollment",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Enrollment confirmed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/priority/decline": {
      post: {
        summary: "Decline Priority enrollment",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Enrollment declined" }, ...errorResponses },
      },
    },
    "/api/events/{id}/priority/opt-in": {
      put: {
        summary: "Opt in to the Priority list",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
        responses: { "200": { description: "Opted in" }, ...errorResponses },
      },
    },
    "/api/events/{id}/priority/opt-out": {
      put: {
        summary: "Opt out of the Priority list",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
        responses: { "200": { description: "Opted out" }, ...errorResponses },
      },
    },
    "/api/events/{id}/reminder-timings": {
      get: {
        summary: "Get the event's reminder timing gates",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Reminder timings" }, ...errorResponses },
      },
      put: {
        summary: "Update the event's reminder timing gates",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  reminder24h: { type: "boolean" },
                  reminder2h: { type: "boolean" },
                  reminder1h: { type: "boolean" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Reminder timings updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/notification-defaults": {
      get: {
        summary: "Get the event's notification defaults",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: {
          "200": {
            description: "Notification defaults",
            content: { "application/json": { schema: notificationDefaultsResponseSchema } },
          },
          ...errorResponses,
        },
      },
      put: {
        summary: "Update the event's notification defaults (null resets a field)",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  mutePlayerActivity: { type: ["boolean", "null"] },
                  muteReminders: { type: ["boolean", "null"] },
                  mutePostGame: { type: ["boolean", "null"] },
                  muteEventDetails: { type: ["boolean", "null"] },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Notification defaults updated",
            content: { "application/json": { schema: notificationDefaultsResponseSchema } },
          },
          ...errorResponses,
        },
      },
    },
    "/api/events/{id}/attendance": {
      get: {
        summary: "Get attendance stats for an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Attendance data" } },
      },
    },
    "/api/events/{id}/payments": {
      get: {
        summary: "Get payment status for event players",
        tags: ["Payments"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Payment statuses" } },
      },
      put: {
        summary: "Update a player's payment status",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { playerName: { type: "string" }, status: { type: "string", enum: ["pending", "sent", "paid"] } } } } } },
        responses: { "200": { description: "Payment updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/bulk": {
      put: {
        summary: "Bulk mark all pending/sent payments as paid",
        tags: ["Payments"],
        parameters: [eventIdParam],
        responses: { "200": { description: "All payments marked as paid" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/config": {
      patch: {
        summary: "Set a game's payment mode and payer; optionally save it as the Event default",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" }, mode: { type: "string", enum: ["tracked", "untracked"] }, payerEventPlayerId: { type: "string" }, payerExternalName: { type: "string" }, saveAsDefault: { type: "boolean" } }, required: ["mode"] } } },
        },
        responses: { "200": { description: "Payment config saved" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/payer": {
      get: {
        summary: "Who is collecting for the current game, and what the viewer may do (owner/admin also get canManage + the roster candidates)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Payer state" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/payer/claim": {
      post: {
        summary: "Claim the payer role for the current game (any roster player)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" } } } } } },
        responses: { "200": { description: "Role claimed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/payer/stand-down": {
      post: {
        summary: "Withdraw from the payer role for this game, leaving it Vacant",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" } } } } } },
        responses: { "200": { description: "Role left vacant" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/settlement": {
      get: {
        summary: "People-first settlement summary (receivers public, debtor names owner/admin-only)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Settlement summary" }, ...errorResponses },
      },
      put: {
        summary: "Settle one share (owner/admin)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" }, eventPlayerId: { type: "string" } }, required: ["gameId", "eventPlayerId"] } } },
        },
        responses: { "200": { description: "Share settled" }, ...errorResponses },
      },
      delete: {
        summary: "Revert a settled share (owner/admin)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" }, eventPlayerId: { type: "string" } }, required: ["gameId", "eventPlayerId"] } } },
        },
        responses: { "200": { description: "Share reverted" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/settlement/bulk": {
      put: {
        summary: "Settle all unpaid shares for a game (owner/admin)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" } }, required: ["gameId"] } } },
        },
        responses: { "200": { description: "Shares settled" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/settlement/bulk-undo": {
      post: {
        summary: "Revert shares settled by mark-all-paid (Undo)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" }, eventPlayerIds: { type: "array", items: { type: "string" } } }, required: ["gameId", "eventPlayerIds"] } } },
        },
        responses: { "200": { description: "Shares reverted" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/settlement/self-report": {
      post: {
        summary: "Self-report that a player sent their share",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" }, eventPlayerId: { type: "string" } }, required: ["gameId", "eventPlayerId"] } } },
        },
        responses: { "200": { description: "Self-report recorded" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/payer-check-in/mark-all-paid": {
      post: {
        summary: "Payer answers the 24h check-in: everyone paid — settle all unpaid shares of a game",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" } }, required: ["gameId"] } } },
        },
        responses: { "200": { description: "Shares settled" }, ...errorResponses },
      },
    },
    "/api/events/{id}/payments/payer-check-in/snooze": {
      post: {
        summary: "Payer answers the 24h check-in: ask again in 24h",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { gameId: { type: "string" } }, required: ["gameId"] } } },
        },
        responses: { "200": { description: "Check-in snoozed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/settle": {
      get: {
        summary: "Get the Settle Up payload for the caller (own balance and activity, admin view for owner/admin)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Settle Up payload" }, ...errorResponses },
      },
    },
    "/api/events/{id}/settle/extras": {
      post: {
        summary: "Declare a spend from the extras pot (owner/admin)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { amountCents: { type: "integer" }, label: { type: "string" } }, required: ["amountCents", "label"] } } },
        },
        responses: { "200": { description: "Spend declared" }, ...errorResponses },
      },
    },
    "/api/events/{id}/settle/subscriptions": {
      post: {
        summary: "Mark a user as subscribed for a calendar month (owner/admin)",
        tags: ["Payments"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { userId: { type: "string" }, windowStart: { type: "string" } }, required: ["userId"] } } },
        },
        responses: { "200": { description: "Subscription created" }, ...errorResponses },
      },
    },
    "/api/events/{id}/settle/subscriptions/{subId}": {
      delete: {
        summary: "Cancel an active subscription (owner/admin)",
        tags: ["Payments"],
        parameters: [eventIdParam, { name: "subId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Subscription cancelled" }, ...errorResponses },
      },
    },
    "/api/events/{id}/balance": {
      get: {
        summary: "Get outstanding balance and enforcement info for the caller",
        tags: ["Payments"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Balance, aggregate, enforcement level" }, ...errorResponses },
      },
    },
    "/api/events/{id}/log": {
      get: {
        summary: "Get event activity log",
        tags: ["Events"],
        parameters: [
          eventIdParam,
          { name: "cursor", in: "query", schema: { type: "string" }, description: "Pagination cursor" },
          { name: "inviteToken", in: "query", schema: { type: "string" }, description: "Organizer share token that unlocks a password-locked Event" },
        ],
        responses: { "200": { description: "Paginated activity log" } },
      },
    },
    "/api/events/{id}/history/{historyId}/mvp-vote": {
      post: {
        summary: "Cast MVP vote for a game",
        tags: ["History"],
        parameters: [eventIdParam, { name: "historyId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { votedForPlayerId: { type: "string" }, votedForName: { type: "string" } } } } },
        },
        responses: { "200": { description: "Vote cast" }, ...errorResponses },
      },
    },
    "/api/events/{id}/history/{historyId}/mvp": {
      get: {
        summary: "Get MVP results for a game",
        tags: ["History"],
        parameters: [eventIdParam, { name: "historyId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "MVP results" } },
      },
    },
    "/api/events/{id}/history/{historyId}/match-events": {
      get: {
        summary: "List a game's match events and the score derived from its goals",
        tags: ["History"],
        parameters: [eventIdParam, { name: "historyId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Match event timeline and derived score" } },
      },
      post: {
        summary: "Log a match event (goal or assist) on a settled game",
        description: "count records how many goals one entry stands for (\"X scored 3\" is a single row with count=3). Omit it for a single goal.",
        tags: ["History"],
        parameters: [eventIdParam, { name: "historyId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { type: { type: "string", enum: ["goal", "assist"] }, team: { type: "string", enum: ["one", "two"] }, minute: {}, count: { type: "integer" }, scorerEventPlayerId: { type: "string" }, scorerName: { type: "string" }, assistEventPlayerId: { type: "string" }, assistName: {}, ownGoal: { type: "boolean" }, penalty: { type: "boolean" } }, required: ["type"] } } },
        },
        responses: { "201": { description: "Match event created" }, ...errorResponses },
      },
    },
    "/api/events/{id}/history/{historyId}/match-events/{matchEventId}": {
      delete: {
        summary: "Remove a match event from a settled game",
        tags: ["History"],
        parameters: [
          eventIdParam,
          { name: "historyId", in: "path", required: true, schema: { type: "string" } },
          { name: "matchEventId", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: { "200": { description: "Match event removed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/match-stats": {
      get: {
        summary: "Get the per-player scorer table for an event, replayed from its match events",
        description: "Returns an empty scorers list when the Event hides competitive data from the caller. A password-locked Event requires the event password.",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: {
          "200": { description: "Top scorers, or an empty list when competitive data is hidden from the caller" },
          "403": { description: "Event is password-locked and the caller has no access" },
          "404": { description: "Event not found" },
        },
      },
    },
    "/api/users/{id}/stats": {
      get: {
        summary: "Get a user's game statistics (respects profile visibility)",
        tags: ["Users"],
        security: anonymous,
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, description: "User ID" }],
        responses: { "200": { description: "Player statistics" }, "404": { description: "User not found" } },
      },
    },
    "/api/events/{id}/team-names": {
      put: {
        summary: "Update team names",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["teamOneName", "teamTwoName"], properties: { teamOneName: { type: "string" }, teamTwoName: { type: "string" } } } } },
        },
        responses: { "200": { description: "Team names updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/claim": {
      post: {
        summary: "Claim ownership of an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Ownership claimed" }, ...errorResponses },
      },
      delete: {
        summary: "Relinquish ownership of an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Ownership relinquished" }, ...errorResponses },
      },
    },
    "/api/events/{id}/cancel": {
      put: {
        summary: "Cancel the current game of an event",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Game cancelled" }, ...errorResponses },
      },
    },
    "/api/events/{id}/transfer": {
      post: {
        summary: "Transfer event ownership",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["targetUserId"], properties: { targetUserId: { type: "string" } } } } },
        },
        responses: { "200": { description: "Ownership transferred" }, ...errorResponses },
      },
    },
    "/api/events/{id}/status": {
      get: {
        summary: "Get event status (player count, spots left)",
        tags: ["Events"],
        security: anonymous,
        parameters: [eventIdParam],
        responses: { "200": { description: "Event status" } },
      },
    },
    "/api/events/{id}/live-score": {
      get: { summary: "Get the current Game's live score", tags: ["Events"], parameters: [eventIdParam], responses: { "200": { description: "Live score" }, ...errorResponses } },
      post: {
        summary: "Score the current Game (+1 or a typed correction)",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["side"], properties: { side: { type: "string", enum: ["one", "two"] }, delta: { type: "integer", minimum: 1 }, score: { type: "integer", minimum: 0 } } } } } },
        responses: { "200": { description: "Live score" }, ...errorResponses },
      },
    },

    // ── Players ─────────────────────────────────────────────────────────
    "/api/events/{id}/players": {
      post: {
        summary: "Add a player to the event",
        tags: ["Players"],
        parameters: [
          eventIdParam,
          {
            name: "Idempotency-Key",
            in: "header",
            required: false,
            description: "Optional client-generated UUID. Replays the cached 2xx response on retry with the same key + same body. Reusing the key with a different payload returns 422. See ADR 0012.",
            schema: { type: "string" },
          },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string" }, linkToAccount: { type: "boolean" }, email: { type: "string" }, position: { type: "string" } } } } },
        },
        responses: {
          "200": { description: "Player added" },
          "422": { description: "Idempotency-Key reused with different payload" },
          ...errorResponses,
        },
      },
      patch: {
        summary: "Set or clear one roster row's position",
        tags: ["Players"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["name", "position"], properties: { name: { type: "string" }, position: { type: ["string", "null"] } } } } },
        },
        responses: { "200": { description: "Position updated" }, ...errorResponses },
      },
      delete: {
        summary: "Remove a player from the event",
        tags: ["Players"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["playerId"], properties: { playerId: { type: "string" } } } } },
        },
        responses: { "200": { description: "Player removed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/reorder-players": {
      put: {
        summary: "Reorder players (owner only)",
        tags: ["Players"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["playerIds"], properties: { playerIds: { type: "array", items: { type: "string" } } } } } },
        },
        responses: { "200": { description: "Players reordered" }, ...errorResponses },
      },
    },
    "/api/events/{id}/reset-player-order": {
      post: {
        summary: "Reset player order to signup order (ADRs 0016, 0035)",
        tags: ["Players"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Player order reset" }, ...errorResponses },
      },
    },
    "/api/events/{id}/claim-player": {
      post: {
        summary: "Claim an anonymous player as your account",
        tags: ["Players"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  playerId: { type: "string" },
                  inviteToken: {
                    type: "string",
                    description: "PlayerInvite token for this player; lets a locked Event's invitee claim their own settled history",
                  },
                },
                required: ["playerId"],
              },
            },
          },
        },
        responses: { "200": { description: "Player claimed" }, ...errorResponses },
      },
    },
    "/api/events/{id}/share": {
      post: {
        summary: "Record that the signed-in viewer shared this game's result (admin growth-loop counter)",
        tags: ["Events"],
        parameters: [eventIdParam],
        responses: { "204": { description: "Share recorded (or already recorded today)" }, ...errorResponses },
      },
    },
    "/api/events/{id}/merge-player": {
      post: {
        summary: "Merge one anonymous player into another",
        tags: ["Players"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { sourceName: { type: "string" }, targetName: { type: "string" } }, required: ["sourceName", "targetName"] } } },
        },
        responses: { "200": { description: "Players merged" }, ...errorResponses },
      },
    },
    "/api/events/{id}/undo-remove": {
      post: {
        summary: "Undo a recent player removal",
        tags: ["Players"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name", "order", "userId", "removedAt"],
                properties: {
                  name: { type: "string" },
                  order: { type: "integer" },
                  userId: { type: ["string", "null"] },
                  removedAt: { type: "number" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Removal undone" }, ...errorResponses },
      },
    },
    "/api/events/{id}/known-players": {
      get: {
        summary: "Get known player names for autocomplete",
        tags: ["Players"],
        parameters: [
          eventIdParam,
          { name: "q", in: "query", required: false, schema: { type: "string" }, description: "Filter names server-side (accent/case-insensitive substring) before the cap" },
        ],
        responses: { "200": { description: "List of known player names" } },
      },
    },

    // ── Teams ───────────────────────────────────────────────────────────
    "/api/events/{id}/teams": {
      get: {
        summary: "Get current team assignments",
        tags: ["Teams"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Team assignments" } },
      },
      put: {
        summary: "Replace team assignments (owner, admin, or player)",
        tags: ["Teams"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["matches"],
                properties: {
                  matches: {
                    type: "array",
                    items: {
                      type: "object",
                      required: ["team", "players"],
                      properties: {
                        team: { type: "string" },
                        formation: { type: ["string", "null"] },
                        players: {
                          type: "array",
                          items: {
                            type: "object",
                            required: ["name", "order"],
                            properties: {
                              name: { type: "string" },
                              order: { type: "integer" },
                              slot: { type: ["integer", "null"] },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Teams updated" }, ...errorResponses },
      },
      patch: {
        summary: "Manually update team assignments",
        tags: ["Teams"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Teams updated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/randomize": {
      post: {
        summary: "Randomize team assignments",
        tags: ["Teams"],
        parameters: [
          eventIdParam,
          { name: "balanced", in: "query", required: false, schema: { type: "boolean" } },
        ],
        responses: { "200": { description: "Teams randomized" }, ...errorResponses },
      },
    },

    // ── History ─────────────────────────────────────────────────────────
    "/api/events/{id}/history": {
      get: {
        summary: "Get game history for an event",
        tags: ["History"],
        parameters: [eventIdParam, { name: "cursor", in: "query", required: false, schema: { type: "string" } }],
        responses: { "200": { description: "Game history entries; each carries viewerCanEdit and Game-backed teams/payments arrays", content: { "application/json": { schema: historyArraysResponseSchema } } } },
      },
      post: {
        summary: "Add a historical (backfilled) game to an event",
        tags: ["History"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { dateTime: { type: "string" }, teamOneName: { type: "string" }, teamTwoName: { type: "string" }, scoreOne: { type: "integer" }, scoreTwo: { type: "integer" }, scoreSets: {}, teamsSnapshot: {} }, required: ["dateTime", "teamOneName", "teamTwoName", "teamsSnapshot"] } } },
        },
        responses: { "201": { description: "Historical game created" }, ...errorResponses },
      },
    },
    "/api/events/{id}/history/{historyId}": {
      get: {
        summary: "Get a single history entry",
        tags: ["History"],
        parameters: [eventIdParam, { name: "historyId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "History entry with viewerCanEdit and Game-backed teams/payments arrays", content: { "application/json": { schema: historyArraysResponseSchema } } }, ...errorResponses },
      },
      patch: {
        summary: "Update a history entry (score, status)",
        tags: ["History"],
        parameters: [eventIdParam, { name: "historyId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { scoreOne: {}, scoreTwo: {}, scoreSets: {}, status: { type: "string", enum: ["played", "cancelled", "upcoming"] }, isFriendly: { type: "boolean" }, teamsSnapshot: {}, paymentsSnapshot: {}, costTotalAmount: { type: "number" }, costCurrency: { type: "string" } } } } },
        },
        responses: { "200": { description: "History entry updated" }, ...errorResponses },
      },
      delete: {
        summary: "Delete a history entry",
        tags: ["History"],
        parameters: [eventIdParam, { name: "historyId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "History entry deleted" }, ...errorResponses },
      },
    },
    "/api/events/{id}/history/{historyId}/approve-elo": {
      post: {
        summary: "Approve ELO for a backfilled historical game",
        tags: ["History"],
        parameters: [eventIdParam, { name: "historyId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "ELO approved" }, ...errorResponses },
      },
    },

    // ── Ratings ─────────────────────────────────────────────────────────
    "/api/events/{id}/ratings": {
      get: {
        summary: "Get player ELO ratings for an event",
        tags: ["Ratings"],
        parameters: [
          eventIdParam,
          { name: "limit", in: "query", required: false, schema: { type: "integer" } },
          { name: "cursor", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: { "200": { description: "Player ratings" } },
      },
      patch: {
        summary: "Set a player's initial rating",
        tags: ["Ratings"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, initialRating: { type: "integer" } }, required: ["name", "initialRating"] } } },
        },
        responses: { "200": { description: "Initial rating set" }, ...errorResponses },
      },
    },
    "/api/events/{id}/ratings/recalculate": {
      post: {
        summary: "Recalculate all ELO ratings from history",
        tags: ["Ratings"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Ratings recalculated" }, ...errorResponses },
      },
    },
    "/api/events/{id}/know-player": {
      get: {
        summary: "Next 'know this player' comparison for the signed-in participant (names only, no ratings)",
        tags: ["Ratings"],
        parameters: [
          eventIdParam,
          { name: "candidate", in: "query", required: false, schema: { type: "string" }, description: "Serve this candidate first (the post-add deck); done when they are not rankable by this voter" },
        ],
        responses: { "200": { description: "Next comparison or { done: true }" }, ...errorResponses },
      },
      post: {
        summary: "Record one 'know this player' answer (candidate | anchor | tie | skip)",
        tags: ["Ratings"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { candidateName: { type: "string" }, anchorName: { type: "string" }, choice: { type: "string", enum: ["candidate", "anchor", "tie", "skip"] } }, required: ["candidateName", "anchorName", "choice"] } } },
        },
        responses: { "200": { description: "Answer recorded; next comparison returned" }, ...errorResponses },
      },
    },
    "/api/events/{id}/know-player/dismiss": {
      post: {
        summary: "One-tap 'don't know him' from a notification: retire a candidate for this voter",
        tags: ["Ratings"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { candidateName: { type: "string" } }, required: ["candidateName"] } } },
        },
        responses: { "200": { description: "Candidate dismissed for this voter" }, ...errorResponses },
      },
    },
    "/api/events/{id}/know-player/reset": {
      post: {
        summary: "Admin-only: clear a pre-debut player's ranking reads so the group ranks them again",
        tags: ["Ratings"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { candidateName: { type: "string" } }, required: ["candidateName"] } } },
        },
        responses: { "200": { description: "Seed reset" }, ...errorResponses },
      },
    },
    "/api/events/{id}/purge-player": {
      delete: {
        summary: "Delete a player and their rating history",
        tags: ["Ratings"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } },
        },
        responses: { "200": { description: "Player purged" }, ...errorResponses },
      },
    },

    // ── Calendar ────────────────────────────────────────────────────────
    "/api/events/{id}/calendar": {
      get: {
        summary: "Download .ics calendar file for an event",
        description:
          "Unlocked events answer anonymously. A password-locked event requires an owner/admin/invitee session, a valid ev_access cookie, or an event-scoped token.",
        tags: ["Calendar"],
        security: anonymous,
        parameters: [
          eventIdParam,
          {
            name: "token",
            in: "query",
            required: false,
            schema: { type: "string" },
            description:
              "Event-scoped CalendarToken; lets a locked event's subscriber download without a session or ev_access cookie.",
          },
        ],
        responses: {
          "200": { description: "iCalendar file", content: { "text/calendar": {} } },
          "403": { description: "Event is password-locked and the caller has no valid access" },
        },
      },
    },
    "/api/events/{id}/calendar.ics": {
      get: {
        summary: "iCal feed for an event (token-authenticated)",
        tags: ["Calendar"],
        security: anonymous,
        parameters: [eventIdParam, { name: "token", in: "query", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "iCalendar feed" }, "401": { description: "Missing token" }, "403": { description: "Invalid token" } },
      },
    },
    "/api/users/{id}/calendar.ics": {
      get: {
        summary: "iCal feed for a user's games (token-authenticated)",
        tags: ["Calendar"],
        security: anonymous,
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" }, description: "User ID" },
          { name: "token", in: "query", required: true, schema: { type: "string" } },
        ],
        responses: { "200": { description: "iCalendar feed" }, "401": { description: "Missing token" }, "403": { description: "Invalid token" } },
      },
    },

    // ── Push Notifications ──────────────────────────────────────────────
    "/api/events/{id}/push": {
      post: {
        summary: "Subscribe to push notifications for an event",
        description: "Registers a user-scoped subscription and follow when signed in, or a device-scoped one for a signed-out caller carrying the signed device cookie.",
        tags: ["Push"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Subscribed" }, ...errorResponses },
      },
      delete: {
        summary: "Unsubscribe from push notifications",
        description: "Removes the caller's subscription; a signed-out caller is resolved by the signed device cookie.",
        tags: ["Push"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Unsubscribed" } },
      },
    },
    "/api/push/subscribe": {
      post: {
        summary: "Register this browser's web push subscription for the caller",
        description: "Signed in, the subscription is user-scoped. Signed out, it is scoped to the HMAC-signed device cookie, which is minted on first use.",
        tags: ["Push"],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["endpoint", "keys"], properties: { endpoint: { type: "string" }, keys: { type: "object", required: ["p256dh", "auth"], properties: { p256dh: { type: "string" }, auth: { type: "string" } } }, locale: { type: "string", description: "BCP-47 browser language" } } } } } },
        responses: { "200": { description: "Subscription recorded" }, ...errorResponses },
      },
      delete: {
        summary: "Unregister a web push subscription for the caller",
        description: "Removes the signed-in user's or the signed device's subscription; a cleared cookie makes the call idempotent.",
        tags: ["Push"],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["endpoint"], properties: { endpoint: { type: "string" } } } } } },
        responses: { "200": { description: "Subscription removed" }, ...errorResponses },
      },
    },
    "/api/push/vapid-public-key": {
      get: {
        summary: "Get VAPID public key for push subscriptions",
        tags: ["Push"],
        security: anonymous,
        responses: {
          "200": {
            description: "VAPID public key",
            content: { "application/json": { schema: {
              type: "object",
              required: ["publicKey"],
              properties: { publicKey: { type: "string" } },
            } } },
          },
        },
      },
    },
    "/api/push/test": {
      post: {
        summary: "Send a self-test push to the caller's web subscriptions",
        description: "Used by the push-prompt banner to confirm the channel works. Returns the number of subscriptions that accepted the test.",
        tags: ["Push"],
        responses: {
          "200": {
            description: "Test push sent",
            content: { "application/json": { schema: {
              type: "object",
              required: ["ok", "delivered", "total"],
              properties: {
                ok: { type: "boolean" },
                delivered: { type: "integer", description: "Number of subscriptions that accepted the push" },
                total: { type: "integer", description: "Total subscriptions attempted" },
              },
            }}},
          },
          "401": { description: "Not authenticated" },
        },
      },
    },

    // ── Webhooks ────────────────────────────────────────────────────────
    "/api/events/{id}/webhooks": {
      get: {
        summary: "List webhooks for an event",
        tags: ["Webhooks"],
        parameters: [eventIdParam],
        responses: { "200": { description: "List of webhooks" } },
      },
      post: {
        summary: "Register a webhook for an event",
        tags: ["Webhooks"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["url"],
                properties: {
                  url: { type: "string", format: "uri" },
                  secret: { type: ["string", "null"] },
                  events: { type: "array", items: { type: "string" } },
                },
              },
            },
          },
        },
        responses: { "201": { description: "Webhook created" }, ...errorResponses },
      },
    },
    "/api/events/{id}/webhooks/{webhookId}": {
      patch: {
        summary: "Update which events a webhook receives",
        tags: ["Webhooks"],
        parameters: [eventIdParam, { name: "webhookId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  events: { type: "array", items: { type: "string" } },
                  disabled: { type: "boolean" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Webhook updated" }, ...errorResponses },
      },
      delete: {
        summary: "Delete a webhook",
        tags: ["Webhooks"],
        parameters: [eventIdParam, { name: "webhookId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Webhook deleted" }, ...errorResponses },
      },
    },
    "/api/events/{id}/webhooks/{webhookId}/test": {
      post: {
        summary: "Send a test delivery to a webhook",
        tags: ["Webhooks"],
        parameters: [eventIdParam, { name: "webhookId", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Test delivery created" }, ...errorResponses },
      },
    },

    // ── Users ───────────────────────────────────────────────────────────
    "/api/users/{id}": {
      get: {
        summary: "Get user profile (email only on your own profile)",
        tags: ["Users"],
        security: anonymous,
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, description: "User ID" }],
        responses: { "200": { description: "User profile with game history" }, "404": { description: "User not found" } },
      },
      patch: {
        summary: "Update own profile",
        tags: ["Users"],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, publicStats: { type: "boolean" }, profileVisibility: { type: "string", enum: ["public", "participants", "private"] } } } } } },
        responses: { "200": { description: "Profile updated" }, ...errorResponses },
      },
    },

    "/api/users/me/push-prompt-state": {
      put: {
        summary: "Record the push prompt's outcome for this account (default/granted/dismissed/denied)",
        tags: ["Users"],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["state"], properties: { state: { type: "string", enum: ["default", "granted", "dismissed", "denied"] } } } } } },
        responses: { "200": { description: "State recorded" }, ...errorResponses },
      },
    },

    // ── Me ──────────────────────────────────────────────────────────────
    "/api/me/games": {
      get: {
        summary: "Get authenticated user's games",
        tags: ["Users"],
        parameters: [
          { name: "ownedCursor", in: "query", schema: { type: "string" }, description: "Pagination cursor for owned games" },
          { name: "followedCursor", in: "query", schema: { type: "string" }, description: "Pagination cursor for followed games" },
        ],
        responses: { "200": { description: "Owned and joined games" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/home": {
      get: {
        summary: "Signed-in Home feed: next games (Up next) + a glimpse of joinable public games (Discover)",
        tags: ["Users"],
        responses: { "200": { description: "Up next + Discover" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/lab-features": {
      get: {
        summary: "List per-user lab feature preferences and their effective state",
        tags: ["Users"],
        responses: { "200": { description: "Lab feature flags" }, ...errorResponses },
      },
      put: {
        summary: "Toggle a lab feature for the signed-in user",
        tags: ["Users"],
        requestBody: {
          required: true,
          content: { "application/json": { schema: {
            type: "object",
            required: ["name", "enabled"],
            properties: {
              name: { type: "string", enum: ["playerHome", "multiGroupJourney"] },
              enabled: { type: "boolean" },
            },
          } } },
        },
        responses: { "200": { description: "Lab feature flag updated" }, ...errorResponses },
      },
    },
    "/api/me/money": {
      get: {
        summary: "List the signed-in viewer's open payment shares across groups",
        tags: ["Payments"],
        responses: { "200": { description: "Open payment shares" }, ...errorResponses },
      },
    },
    "/api/me/follows": {
      post: {
        summary: "Unfollow an event for the current user",
        tags: ["Users"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["eventId"], properties: { eventId: { type: "string" } } },
            },
          },
        },
        responses: { "200": { description: "Follow removed" }, ...errorResponses },
      },
    },
    "/api/me/app-open": {
      post: {
        summary: "Record a native app-open heartbeat (idempotent per UTC day)",
        tags: ["Users"],
        responses: { "200": { description: "Recorded" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/co-players": {
      get: {
        summary: "List people the caller has co-played with (all events, ranked by frequency)",
        tags: ["Users"],
        responses: { "200": { description: "Co-play list" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/locations": {
      get: {
        summary: "Venues the caller plays at, most frequent first (create-game location suggestions)",
        tags: ["Users"],
        responses: { "200": { description: "Ranked venue list" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/places": {
      get: {
        summary: "Place lookup for location pickers: autocomplete (?q=) or reverse geocode (?lat=&lng=)",
        tags: ["Events"],
        parameters: [
          { name: "q", in: "query", required: false, schema: { type: "string" } },
          { name: "lat", in: "query", required: false, schema: { type: "number" } },
          { name: "lng", in: "query", required: false, schema: { type: "number" } },
        ],
        responses: { "200": { description: "Ranked suggestions or a place name" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/stats": {
      get: {
        summary: "Get authenticated user's statistics",
        tags: ["Users"],
        responses: { "200": { description: "Player statistics" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/profile": {
      get: {
        summary: "Get authenticated user's profile",
        tags: ["Users"],
        responses: { "200": { description: "User profile" }, "401": { description: "Unauthorized" } },
      },
      put: {
        summary: "Update authenticated user's profile",
        tags: ["Users"],
        responses: { "200": { description: "Profile updated" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/account": {
      delete: {
        summary: "Delete the authenticated user's account and its app data",
        tags: ["Users"],
        requestBody: { content: { "application/json": { schema: { type: "object", properties: { password: { type: "string" } } } } } },
        responses: { "200": { description: "Account deleted" }, ...errorResponses },
      },
    },
    "/api/me/export": {
      get: {
        summary: "Download all personal data as a JSON file (GDPR Article 20)",
        tags: ["Users"],
        responses: { "200": { description: "Personal data export" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/photo": {
      post: {
        summary: "Set the authenticated user's profile photo (base64 data URL)",
        tags: ["Users"],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["image"],
                properties: {
                  image: { type: "string", description: "data:image/(jpeg|png|webp);base64,... up to 500 KB" },
                },
              },
            },
          },
        },
        responses: {
          ...errorResponses,
          "200": { description: "Photo updated" },
          "400": { description: "Invalid or oversized image" },
        },
      },
      delete: {
        summary: "Clear the authenticated user's profile photo",
        tags: ["Users"],
        responses: { "200": { description: "Photo removed" }, ...errorResponses },
      },
    },
    "/api/me/notifications": {
      get: {
        summary: "Get the in-app notification feed (#1560)",
        tags: ["Users"],
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer", maximum: 100 }, description: "Page size (default 50)" },
          { name: "cursor", in: "query", schema: { type: "string" }, description: "Id of the last row of the previous page" },
          { name: "archived", in: "query", schema: { type: "boolean" }, description: "When true, return archived notifications instead of the inbox" },
        ],
        responses: {
          "200": {
            description: "notifications[], unreadCount, archivedCount, nextCursor, hasMore",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["notifications", "unreadCount", "archivedCount", "nextCursor", "hasMore"],
                  properties: {
                    notifications: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["id", "type", "title", "body", "url", "eventId", "readAt", "createdAt"],
                        properties: {
                          id: { type: "string" },
                          type: { type: "string" },
                          title: { type: "string" },
                          body: { type: "string" },
                          url: { type: ["string", "null"] },
                          eventId: { type: ["string", "null"] },
                          readAt: { type: ["string", "null"] },
                          createdAt: { type: "string" },
                        },
                      },
                    },
                    unreadCount: { type: "integer" },
                    archivedCount: { type: "integer" },
                    nextCursor: { type: ["string", "null"] },
                    hasMore: { type: "boolean" },
                  },
                },
              },
            },
          },
          "401": { description: "Unauthorized" },
        },
      },
      post: {
        summary: "Mark notifications as read, or archive/unarchive them",
        tags: ["Users"],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  action: { type: "string", enum: ["archive", "unarchive"], description: "archive moves rows (all inbox rows when ids is omitted) out of the inbox; unarchive restores them" },
                  ids: { type: "array", items: { type: "string" }, description: "Omit to mark every unread inbox row (or archive every inbox row, with action)" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Marked",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok"],
                  properties: { ok: { type: "boolean" } },
                },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    "/api/me/notification-preferences": {
      get: {
        summary: "Get notification preferences",
        tags: ["Users"],
        responses: {
          "200": {
            description: "Notification preferences",
            content: { "application/json": { schema: notificationPreferencesResponseSchema } },
          },
          "401": { description: "Unauthorized" },
        },
      },
      put: {
        summary: "Update notification preferences",
        tags: ["Users"],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  ...Object.fromEntries(
                    notificationPreferenceToggleNames.map((name) => [name, { type: "boolean" }]),
                  ),
                  digestMode: { type: "boolean" },
                  digestTime: { type: "string", description: "Digest time, HH:MM" },
                  digestTimezone: { type: "string", description: "IANA time zone the digest time was picked in" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Preferences updated",
            content: { "application/json": { schema: notificationPreferencesResponseSchema } },
          },
          ...errorResponses,
        },
      },
    },
    "/api/me/payment-details": {
      get: {
        summary: "Get your own payment details",
        tags: ["Users"],
        responses: {
          "200": { description: "Payment details" },
          "401": { description: "Unauthorized" },
        },
      },
      put: {
        summary: "Update your own payment details and sharing consent",
        tags: ["Users"],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  phone: { type: "string", nullable: true, description: "Phone number, 6-15 digits" },
                  paymentDetails: {
                    type: "array",
                    maxItems: 10,
                    items: {
                      type: "object",
                      properties: {
                        type: {
                          type: "string",
                          enum: ["phone", "mbway", "revolut_tag", "revolut_link", "iban", "cash", "other"],
                        },
                        value: { type: "string" },
                        label: { type: "string" },
                      },
                      required: ["type", "value"],
                    },
                  },
                  sharePaymentDetails: {
                    type: "boolean",
                    description: "Publish these details when you are the Game's Payer",
                  },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Payment details updated" }, ...errorResponses },
      },
    },
    "/api/me/calendar-token": {
      post: {
        summary: "Generate or retrieve a calendar feed token",
        tags: ["Calendar"],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  scope: { type: "string", enum: ["user", "event"] },
                  eventId: { type: "string" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Token and feed URL" }, "401": { description: "Unauthorized" } },
      },
      delete: {
        summary: "Revoke all calendar tokens",
        tags: ["Calendar"],
        responses: { "200": { description: "Tokens revoked" }, "401": { description: "Unauthorized" } },
      },
    },
    "/api/me/credentials": {
      get: {
        summary: "List linked sign-in credentials for the session user",
        tags: ["Users"],
        responses: {
          "200": { description: "Credentials (id, providerId, accountId, issuer, createdAt)" },
          "401": { description: "Unauthorized" },
        },
      },
      delete: {
        summary: "Unlink a credential (blocked when it is the only one — ADR 0040)",
        tags: ["Users"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["accountId"],
                properties: {
                  accountId: { type: "string", description: "Credential row id (not the provider account id)" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Credential unlinked" },
          ...errorResponses,
        },
      },
    },
    "/api/me/credentials/pending-merge": {
      get: {
        summary: "Get the pending cross-account merge waiting on interstitial confirm",
        tags: ["Users"],
        responses: {
          "200": { description: "Pending merge details, or null" },
          "401": { description: "Unauthorized" },
        },
      },
    },
    "/api/me/credentials/merge": {
      post: {
        summary: "Confirm the pending cross-account merge (ADR 0040)",
        tags: ["Users"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["confirm"],
                properties: { confirm: { type: "boolean", enum: [true] } },
              },
            },
          },
        },
        responses: {
          "200": { description: "Merge completed" },
          "400": { description: "Confirmation required or no pending merge" },
          "401": { description: "Unauthorized" },
          "500": { description: "Merge failed" },
        },
      },
    },

    // ── OAuth 2.1 ─────────────────────────────────────────────────────────
    "/api/auth/oauth2/public-client": {
      get: {
        summary: "Public OAuth client metadata for the consent screen",
        tags: ["OAuth"],
        security: anonymous,
        parameters: [{ name: "client_id", in: "query", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Client name and logo" }, "404": { description: "Unknown client" } },
      },
    },
    "/api/auth/oauth2/consent": {
      post: {
        summary: "Approve or deny a signed authorization request",
        tags: ["OAuth"],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["accept", "oauth_query"], properties: { accept: { type: "boolean" }, oauth_query: { type: "string", description: "The signed authorization request, exactly as the AS sent it" } } } } } },
        responses: { "200": { description: "URL to continue to (the client's redirect carrying the code)" }, ...errorResponses },
      },
    },
    "/api/auth/oauth2/authorize": {
      get: {
        summary: "Authorization endpoint (OAuth 2.1 authorization code flow)",
        tags: ["OAuth"],
        parameters: [
          { name: "client_id", in: "query", required: true, schema: { type: "string" } },
          { name: "redirect_uri", in: "query", required: true, schema: { type: "string" } },
          { name: "response_type", in: "query", required: true, schema: { type: "string", enum: ["code"] } },
          { name: "scope", in: "query", schema: { type: "string" } },
          { name: "state", in: "query", required: true, schema: { type: "string" } },
          { name: "code_challenge", in: "query", required: true, schema: { type: "string" }, description: "PKCE code challenge (S256)" },
          { name: "code_challenge_method", in: "query", required: true, schema: { type: "string", enum: ["S256"] } },
        ],
        responses: {
          "302": { description: "Redirect to login or consent page" },
          "400": { description: "Invalid request parameters" },
        },
      },
    },
    "/api/auth/oauth2/token": {
      post: {
        summary: "Token endpoint — exchange code for tokens or refresh",
        tags: ["OAuth"],
        requestBody: {
          required: true,
          content: {
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                required: ["grant_type"],
                properties: {
                  grant_type: { type: "string", enum: ["authorization_code", "refresh_token"] },
                  code: { type: "string", description: "Authorization code (for authorization_code grant)" },
                  redirect_uri: { type: "string" },
                  client_id: { type: "string" },
                  client_secret: { type: "string" },
                  code_verifier: { type: "string", description: "PKCE code verifier" },
                  refresh_token: { type: "string", description: "Refresh token (for refresh_token grant)" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Access token, refresh token, and optional ID token" },
          "400": { description: "Invalid grant or request" },
          "401": { description: "Invalid client credentials" },
          "429": { description: "Rate limited" },
        },
      },
    },
    "/api/auth/oauth2/register": {
      post: {
        summary: "Dynamic client registration (RFC 7591)",
        tags: ["OAuth"],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["redirect_uris"],
                properties: {
                  redirect_uris: { type: "array", items: { type: "string", format: "uri" } },
                  client_name: { type: "string" },
                  client_uri: { type: "string", format: "uri" },
                  logo_uri: { type: "string", format: "uri" },
                  scope: { type: "string" },
                  token_endpoint_auth_method: { type: "string", enum: ["none", "client_secret_basic", "client_secret_post"] },
                  grant_types: { type: "array", items: { type: "string" } },
                  response_types: { type: "array", items: { type: "string" } },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Registered client with client_id and optional client_secret" },
          "400": { description: "Invalid registration request" },
          "429": { description: "Rate limited (5 registrations per hour)" },
        },
      },
    },
    "/api/auth/oauth2/userinfo": {
      get: {
        summary: "UserInfo endpoint — returns claims about the authenticated user",
        tags: ["OAuth"],
        security: [{ oauth2: ["openid"] }],
        responses: {
          "200": { description: "User claims (sub, email, name, picture)" },
          "401": { description: "Invalid or missing bearer token" },
        },
      },
    },
    "/api/auth/oauth2/introspect": {
      post: {
        summary: "Token introspection (RFC 7662)",
        tags: ["OAuth"],
        requestBody: {
          required: true,
          content: {
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                required: ["token"],
                properties: {
                  token: { type: "string", description: "The token to introspect" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Token metadata with active status" },
          "429": { description: "Rate limited" },
        },
      },
    },
    "/api/auth/oauth2/revoke": {
      post: {
        summary: "Token revocation (RFC 7009)",
        tags: ["OAuth"],
        requestBody: {
          required: true,
          content: {
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                required: ["token"],
                properties: {
                  token: { type: "string", description: "The token to revoke" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Token revoked (always returns 200 per RFC 7009)" },
          "429": { description: "Rate limited" },
        },
      },
    },
    "/api/events/{id}/stakes-preview": {
      post: {
        summary: "Project the season stakes for the drawn lineups",
        description:
          "Exact scenarios for the three results: each lineup player's RP moves by exactly +3 (win), +1 (draw) " +
          "or +0 (loss) (`rpDelta`, `rankAfter` = RP + delta), with the Tier (from the Season's own cut-offs) and " +
          "shared Place (`placeAfter`, assuming the narrowest scoreline) each would give. Only the viewer's own " +
          "movement is returned; other players' rows keep their current Place and Tier.",
        tags: ["Events"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  teamOne: { type: "array", items: { type: "string" } },
                  teamTwo: { type: "array", items: { type: "string" } },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Stakes preview" }, ...errorResponses },
      },
    },
    "/api/events/{id}/suggestions": {
      get: {
        summary: "Ranked co-play invite suggestions for the current user on an event",
        tags: ["Invites"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Ranked suggestions" }, ...errorResponses },
      },
    },
    "/api/events/{id}/invites": {
      get: {
        summary: "List pending invites for the current game (owner/admin/player)",
        tags: ["Invites"],
        parameters: [eventIdParam],
        responses: { "200": { description: "Invites" }, ...errorResponses },
      },
      post: {
        summary: "Create a player invite",
        tags: ["Invites"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  userId: { type: "string" },
                  email: { type: "string" },
                  name: { type: "string" },
                  deliver: { type: "boolean" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Invite created" }, ...errorResponses },
      },
      delete: {
        summary: "Retract a player invite",
        tags: ["Invites"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", required: ["inviteId"], properties: { inviteId: { type: "string" } } } } },
        },
        responses: { "200": { description: "Invite retracted" }, ...errorResponses },
      },
      patch: {
        summary: "Resend a pending player invite",
        tags: ["Invites"],
        parameters: [eventIdParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { inviteId: { type: "string" } }, required: ["inviteId"] } } },
        },
        responses: { "200": { description: "Invite resent" }, ...errorResponses },
      },
    },
    "/api/invite/{token}": {
      get: {
        summary: "Look up an invite by token (invite-by-link)",
        tags: ["Invites"],
        security: anonymous,
        parameters: [{ name: "token", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Invite details" } },
      },
      post: {
        summary: "Respond to an invite (accept/decline)",
        tags: ["Invites"],
        parameters: [{ name: "token", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["accept", "decline"] }, asGuest: { type: "boolean", description: "Accept as the invited guest instead of the signed-in account" } } } } } },
        responses: { "200": { description: "Invite accepted or declined" } },
      },
    },
    "/api/mcp": {
      post: {
        summary: "MCP 2026-07-28 stateless endpoint (tools/list, tools/call, server/discover)",
        tags: ["MCP"],
        security: [{ oauth2: [] }],
        parameters: [
          { name: "MCP-Protocol-Version", in: "header", required: true, schema: { type: "string", enum: ["2026-07-28"] } },
          { name: "Mcp-Method", in: "header", required: true, schema: { type: "string" } },
          { name: "Mcp-Name", in: "header", schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", properties: { jsonrpc: { type: "string" }, id: {}, method: { type: "string" }, params: { type: "object" } } } } },
        },
        responses: { "200": { description: "JSON-RPC result" }, "400": { description: "Header or method error" }, "401": { description: "Unauthorized" } },
      },
      get: {
        summary: "MCP SSE deprecation hint (use POST)",
        tags: ["MCP"],
        responses: { "405": { description: "Use POST with Mcp-Method header" } },
      },
    },
    // ── Standing teams ──────────────────────────────────────────────────
    "/api/standing-teams": {
      get: {
        summary: "List the standing teams the caller belongs to",
        tags: ["Standing Teams"],
        responses: { "200": { description: "Standing teams" }, ...errorResponses },
      },
      post: {
        summary: "Create a standing team with the caller as captain",
        tags: ["Standing Teams"],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 50 }, memberUserIds: { type: "array", items: { type: "string" } } } } } } },
        responses: { "201": { description: "Standing team created" }, ...errorResponses },
      },
    },
    "/api/standing-teams/{teamId}": {
      get: {
        summary: "Read a standing team the caller belongs to",
        tags: ["Standing Teams"],
        parameters: [{ name: "teamId", in: "path" as const, required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Standing team" }, ...errorResponses },
      },
      patch: {
        summary: "Rename a standing team, manage members, or hand off/claim captaincy",
        tags: ["Standing Teams"],
        parameters: [{ name: "teamId", in: "path" as const, required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["rename", "add", "remove", "leave", "handoff", "claim"] }, name: { type: "string", minLength: 1, maxLength: 50 }, userId: { type: "string" } } } } } },
        responses: { "200": { description: "Standing team updated" }, ...errorResponses },
      },
    },
    // ── Admin ───────────────────────────────────────────────────────────
    "/api/admin/check": {
      get: {
        summary: "Whether the caller is an admin",
        tags: ["Admin"],
        responses: {
          "200": {
            description: "Admin flag",
            content: { "application/json": { schema: {
              type: "object",
              required: ["isAdmin"],
              properties: { isAdmin: { type: "boolean" } },
            } } },
          },
          "401": { description: "Unauthorized" },
        },
      },
    },
    "/api/admin/stats": {
      get: {
        summary: "Admin dashboard totals",
        tags: ["Admin"],
        responses: { "200": { description: "Dashboard stats" }, ...errorResponses },
      },
    },
    "/api/admin/growth": {
      get: {
        summary: "Admin dashboard growth timeline",
        tags: ["Admin"],
        parameters: [{ name: "range", in: "query", schema: { type: "string" }, description: "30d, 1y or all" }],
        responses: { "200": { description: "Growth points" }, ...errorResponses },
      },
    },
    "/api/admin/usage": {
      get: {
        summary: "Admin dashboard usage summary and timeline",
        tags: ["Admin"],
        parameters: [{ name: "days", in: "query", schema: { type: "integer" }, description: "Window in days (7-90)" }],
        responses: { "200": { description: "Usage summary and timeline" }, ...errorResponses },
      },
    },
    "/api/admin/users": {
      get: {
        summary: "Admin user list (paginated, sortable, filterable)",
        tags: ["Admin"],
        parameters: [
          { name: "page", in: "query", schema: { type: "integer" } },
          { name: "pageSize", in: "query", schema: { type: "integer" } },
          { name: "search", in: "query", schema: { type: "string" } },
          { name: "sort", in: "query", schema: { type: "string" } },
          { name: "order", in: "query", schema: { type: "string" } },
          { name: "hasPushToken", in: "query", schema: { type: "string" } },
          { name: "pushPlatform", in: "query", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Users and total count" }, ...errorResponses },
      },
    },
    "/api/admin/users/{id}": {
      delete: {
        summary: "Admin delete a user",
        tags: ["Admin"],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "User deleted" }, ...errorResponses },
      },
    },
    "/api/admin/feature-flags": {
      get: {
        summary: "Admin list feature flags with their persisted state",
        tags: ["Admin"],
        responses: { "200": { description: "Feature flags" }, ...errorResponses },
      },
      put: {
        summary: "Admin toggle a feature flag for the instance",
        tags: ["Admin"],
        requestBody: {
          required: true,
          content: { "application/json": { schema: {
            type: "object",
            required: ["name", "enabled"],
            properties: {
              name: { type: "string", enum: ["playerHome", "multiGroupJourney"] },
              enabled: { type: "boolean" },
            },
          } } },
        },
        responses: { "200": { description: "Feature flag updated" }, ...errorResponses },
      },
    },

    "/.well-known/oauth-protected-resource": {
      get: {
        summary: "OAuth protected resource metadata (RFC 9728) for MCP",
        tags: ["OAuth"],
        security: anonymous,
        responses: { "200": { description: "Protected resource metadata" } },
      },
    },
    "/.well-known/oauth-authorization-server": {
      get: {
        summary: "OAuth authorization server metadata (RFC 8414 + RFC 9207 iss)",
        tags: ["OAuth"],
        security: anonymous,
        responses: { "200": { description: "Authorization server metadata" } },
      },
    },
  },
  tags: [
    { name: "System", description: "Health and status" },
    { name: "Events", description: "Create and manage game events" },
    { name: "Players", description: "Add, remove, and manage players" },
    { name: "Teams", description: "Team assignments and randomization" },
    { name: "Standing Teams", description: "Cross-season team identity, membership and captaincy" },
    { name: "History", description: "Game history and scores" },
    { name: "Ratings", description: "ELO player ratings" },
    { name: "Calendar", description: "iCal feeds and calendar integration" },
    { name: "Push", description: "Push notification subscriptions" },
    { name: "Payments", description: "Event cost splitting and payment tracking" },
    { name: "Webhooks", description: "Webhook subscriptions and delivery" },
    { name: "Users", description: "User profiles and authentication" },
    { name: "OAuth", description: "OAuth 2.1 authorization server endpoints" },
    { name: "MCP", description: "Model Context Protocol 2026-07-28 stateless tools" },
  ],
  components: {
    securitySchemes: {
      oauth2: {
        type: "oauth2",
        description: "OAuth 2.1 authorization code flow with PKCE",
        flows: {
          authorizationCode: {
            authorizationUrl: "/api/auth/oauth2/authorize",
            tokenUrl: "/api/auth/oauth2/token",
            scopes: {
              openid: "Verify your identity",
              profile: "View your basic profile",
              email: "View your email address",
              offline_access: "Stay signed in (refresh tokens)",
              "read:profile": "View your profile",
              "read:events": "View your events",
              "write:events": "Modify event settings",
              "create:events": "Create new events",
              "manage:players": "Add and remove players",
              "read:ratings": "View ELO ratings",
              "read:history": "View game history",
              "manage:teams": "Randomize and assign teams",
              "manage:webhooks": "Manage webhooks",
              "manage:push": "Manage push subscriptions",
              "read:calendar": "Access calendar feeds",
              "manage:payments": "Manage costs and payments",
            },
          },
        },
      },
      apiKey: {
        type: "apiKey",
        in: "header",
        name: "Authorization",
        description: "API key authentication. Use `Bearer cvk_...` format.",
      },
    },
  },
  security: [{ oauth2: [] }, { apiKey: [] }],
};
