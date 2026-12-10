/**
 * Android notification channel contract (#1711).
 *
 * The FCM client owns the job-type → Android-channel map and the server owns the
 * job-type union. They drifted: five server types had no Kotlin branch and fell
 * through to the player-activity channel, which users mute to silence join/leave
 * noise, so a payer assignment was silently dropped.
 *
 * This test parses the Kotlin map and asserts the intended channel for every
 * NotificationJobType. The expected channels are typed as a complete Record, so
 * adding a server type fails the typecheck, and the map test fails the build
 * until the Kotlin branch exists — no new type can silently fall through.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NotificationJobType } from "~/lib/notificationQueue.server";

const KOTLIN_SOURCE = resolve(
  process.cwd(),
  "android-app/app/src/main/java/dev/convocados/data/push/ConvocadosFcmService.kt",
);

type AndroidChannel =
  | "CHANNEL_GAME_REMINDERS"
  | "CHANNEL_PLAYER_ACTIVITY"
  | "CHANNEL_POST_GAME"
  | "CHANNEL_PAYMENT_REMINDERS"
  | "CHANNEL_EVENT_UPDATES";

/**
 * The channel each job type must reach. `Record<NotificationJobType, …>` is the
 * completeness guard: a new server type cannot compile until it is listed here.
 */
const EXPECTED_CHANNEL: Record<NotificationJobType, AndroidChannel> = {
  reminder: "CHANNEL_GAME_REMINDERS",
  player_joined: "CHANNEL_PLAYER_ACTIVITY",
  player_left: "CHANNEL_PLAYER_ACTIVITY",
  player_joined_bench: "CHANNEL_PLAYER_ACTIVITY",
  player_left_bench: "CHANNEL_PLAYER_ACTIVITY",
  player_left_promoted: "CHANNEL_PLAYER_ACTIVITY",
  game_full: "CHANNEL_PLAYER_ACTIVITY",
  spot_available: "CHANNEL_PLAYER_ACTIVITY",
  bench_promoted_capacity: "CHANNEL_PLAYER_ACTIVITY",
  rsvp_request: "CHANNEL_PLAYER_ACTIVITY",
  post_game: "CHANNEL_POST_GAME",
  payment_confirmed: "CHANNEL_PAYMENT_REMINDERS",
  payment_self_reported: "CHANNEL_PAYMENT_REMINDERS",
  payment_payer_check_in: "CHANNEL_PAYMENT_REMINDERS",
  payer_assigned: "CHANNEL_PAYMENT_REMINDERS",
  payer_changed: "CHANNEL_PAYMENT_REMINDERS",
  payer_collecting: "CHANNEL_PAYMENT_REMINDERS",
  payer_vacant: "CHANNEL_EVENT_UPDATES",
  crew_captain_nominated: "CHANNEL_EVENT_UPDATES",
  crew_captain_accepted: "CHANNEL_EVENT_UPDATES",
  season_prep: "CHANNEL_EVENT_UPDATES",
  game_cancelled: "CHANNEL_EVENT_UPDATES",
  game_invite: "CHANNEL_EVENT_UPDATES",
  player_invited: "CHANNEL_EVENT_UPDATES",
  event_details: "CHANNEL_EVENT_UPDATES",
  recruitment: "CHANNEL_EVENT_UPDATES",
  few_spots_left: "CHANNEL_EVENT_UPDATES",
  know_player: "CHANNEL_EVENT_UPDATES",
};

/** Pre-job-type aliases the client still maps while old payloads drain. */
const LEGACY_CHANNEL_TYPES = ["game_reminder", "player_activity", "payment_reminder"] as const;

/**
 * Parse the `channelIdFor` when-block by splitting on `->`. A branch may list
 * several quoted types across wrapped lines; the result after the arrow is a
 * single `CHANNEL_*` constant. Splitting on the arrow (rather than a multi-quote
 * regex) keeps this linear for CodeQL and ignores the `createChannels` entries.
 */
function parseKotlinChannelMap(): Map<string, AndroidChannel> {
  const source = readFileSync(KOTLIN_SOURCE, "utf-8");
  const start = source.indexOf("fun channelIdFor");
  if (start === -1) throw new Error("channelIdFor not found in ConvocadosFcmService.kt");

  const open = source.indexOf("{", start);
  if (open === -1) throw new Error("channelIdFor body not found in ConvocadosFcmService.kt");

  let depth = 0;
  let end = -1;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) throw new Error("channelIdFor closing brace not found");

  const body = source.slice(open + 1, end).replace(/\/\/.*$/gm, "");
  const chunks = body.split("->");
  const map = new Map<string, AndroidChannel>();

  for (let i = 0; i < chunks.length - 1; i++) {
    const result = chunks[i + 1].trim().split(/\s/)[0];
    if (!/^CHANNEL_[A-Z_]+$/.test(result)) continue;
    for (const match of chunks[i].matchAll(/"([^"]+)"/g)) {
      map.set(match[1], result as AndroidChannel);
    }
  }

  return map;
}

describe("Android notification channel contract", () => {
  const channelMap = parseKotlinChannelMap();
  const jobTypes = Object.keys(EXPECTED_CHANNEL) as NotificationJobType[];

  it("parses the FCM channel map", () => {
    expect(channelMap.size).toBeGreaterThan(0);
  });

  it.each(jobTypes)("%s maps to %s", (type) => {
    expect(
      channelMap.get(type),
      `${type} has no FCM channel branch and would fall through to the player-activity channel`,
    ).toBe(EXPECTED_CHANNEL[type]);
  });

  it("maps exactly the job types plus known legacy aliases", () => {
    const expected = [...jobTypes, ...LEGACY_CHANNEL_TYPES].sort();
    expect([...channelMap.keys()].sort()).toEqual(expected);
  });
});
