import type { PostGameStatus } from "./story/postGameStatus";
import type { SetScore } from "~/lib/scoring";

export interface Player {
  id: string;
  name: string;
  userId?: string | null;
  image?: string | null;
  /** ADR 0025: ISO timestamp when the player opted out of invites for this event. */
  invitationOptOutAt?: string | null;
  /** Optional preference: GK | DEF | MID | FWD, or null (#1448). */
  position?: string | null;
  /** Games played, when the payload carries counts (organizer affordances gate on it). */
  gamesPlayed?: number;
}

export interface TeamMember {
  name: string;
  order: number;
  /** Formation slot index, or null when unplaced. */
  slot?: number | null;
}

export interface TeamResult {
  id: string;
  name: string;
  /** Sport-specific formation id (e.g. "4-3-3"), or null when unset. */
  formation?: string | null;
  members: TeamMember[];
}

export interface EventData {
  id: string;
  title: string;
  location: string;
  dateTime: string;
  timezone: string;
  maxPlayers: number;
  durationMinutes: number;
  teamOneName: string;
  teamTwoName: string;
  isRecurring: boolean;
  isPublic: boolean;
  balanced: boolean;
  eloEnabled: boolean;
  hideEloInTeams: boolean;
  showCompetitiveData: boolean;
  splitCostsEnabled: boolean;
  positionsEnabled: boolean;
  mvpEnabled: boolean;
  mvpEloEnabled: boolean;
  sport: string;
  recurrenceRule: string | null;
  ownerId: string | null;
  ownerName: string | null;
  players: Player[];
  teamResults: TeamResult[];
  /** Each side's win chance (whole %) and whether it is within the balance band; null without two drawn teams. */
  teamBalance?: { percent: [number, number]; balanced: boolean } | null;
  wasReset?: boolean;
  /** A played game exists to recap (known for signed-out viewers too). */
  hasLastGame?: boolean;
  hasPassword?: boolean;
  locked?: boolean;
  archivedAt?: string | null;
  isAdmin?: boolean;
  /** True when the signed-in viewer is banned by the owner from this event. */
  viewerBannedFromEvent?: boolean;
  latitude?: number | null;
  longitude?: number | null;
  gameStatus?: string | null;
  gameId?: string | null;
  /** The current Game's live score (null until somebody scores). */
  gameScoreOne?: number | null;
  gameScoreTwo?: number | null;
  /** The current Game's live set list for tennis/padel (null until somebody scores sets). */
  gameScoreSets?: SetScore[] | null;
  /** Post-game wrap-up status delivered with the initial payload so the
   *  banner visibility is decided on load, not after a client fetch. */
  postGameStatus?: PostGameStatus | null;
  /** The Season whose period contains today; the post-game Ranking tile opens it. */
  activeSeason?: { id: string; name: string } | null;
  /** ADR 0025: players who declined (rsvp=no) the current game. Server-gated —
   *  only participants/owner/admins receive a non-empty array. */
  declined?: Array<{ id: string; name: string; userId: string | null; image: string | null }>;
  /** ADR 0025: pending PlayerInvite entries for the current game. Server-gated —
   *  only participants/owner/admins (or the invitee themselves) see a non-empty array.
   *  channels/notifiedAt: how the invite was delivered and when (ADR 0025 follow-up). */
  invited?: Array<{
    id: string;
    /** PlayerInvite id for resend — present when a pending invite row exists. */
    inviteId?: string | null;
    name: string;
    userId: string | null;
    image: string | null;
    channels?: { email: boolean; webPush: boolean; appPush: boolean };
    notifiedAt?: string | null;
  }>;
}

export interface KnownPlayer {
  name: string;
  gamesPlayed?: number;
  /** When non-null, the suggestion matches a registered user account by name. */
  userId?: string | null;
  /** Profile image of the linked user account, if any. */
  image?: string | null;
}

/** Option type for the player Autocomplete: either an existing player or a "create new" action. */
export type PlayerOption =
  | { type: "existing"; name: string; gamesPlayed: number; userId: string | null; image?: string | null; coPlayCount?: number }
  | { type: "create"; name: string };

/** What the add field hands over when someone is added: a name or an email, optionally linked to an account. */
export type AddPlayerIntent =
  | { kind: "single"; name: string; email?: string; userId?: string; position?: string; source: "chip" | "dropdown" | "input" };
