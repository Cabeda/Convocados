package dev.convocados.data.api

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class EventSummary(
    val id: String,
    val title: String,
    val location: String = "",
    val dateTime: String,
    val sport: String = "",
    val maxPlayers: Int,
    val playerCount: Int,
    val archivedAt: String? = null,
    val isRecurring: Boolean = false,
    val lastScoreOne: Int? = null,
    val lastScoreTwo: Int? = null,
)

@Serializable
data class MyGamesResponse(
    val owned: List<EventSummary> = emptyList(),
    val admin: List<EventSummary> = emptyList(),
    val followed: List<EventSummary> = emptyList(),
    val archivedOwned: List<EventSummary> = emptyList(),
    val ownedNextCursor: String? = null,
    val ownedHasMore: Boolean = false,
    val followedNextCursor: String? = null,
    val followedHasMore: Boolean = false,
)

@Serializable
data class Player(
    val id: String,
    val name: String,
    val order: Int,
    val userId: String? = null,
    val image: String? = null,
    val createdAt: String = "",
    /** GK / DEF / MID / FWD, or null when the event has not asked for positions. */
    val position: String? = null,
)

@Serializable
data class TeamMember(
    val id: String,
    val name: String,
    val order: Int,
    /** Formation slot the member occupies; null when unplaced (or on teams that predate slots). */
    val slot: Int? = null,
)

@Serializable
data class TeamResult(
    val id: String,
    val name: String,
    val members: List<TeamMember> = emptyList(),
    /** Stored formation id (e.g. "2-2-2"); null on teams that predate formations. */
    val formation: String? = null,
)

/** How even the drawn teams are: each side's win chance in whole percent ([teamOne, teamTwo]). */
@Serializable
data class TeamBalance(
    val percent: List<Int> = emptyList(),
    /** Inside the balance band (each side 45–55%). */
    val balanced: Boolean = false,
)

@Serializable
data class EventDetail(
    val id: String,
    val title: String,
    val location: String = "",
    val latitude: Double? = null,
    val longitude: Double? = null,
    // Password-protected and unverified, the server answers a shell — `{locked, id, title, hasPassword}` with no
    // kickoff or cap yet — so both stay defaulted for that response to parse. A full detail always carries them.
    val dateTime: String = "",
    val timezone: String = "",
    val maxPlayers: Int = 0,
    val teamOneName: String = "Team 1",
    val teamTwoName: String = "Team 2",
    val sport: String = "",
    val durationMinutes: Int = 60,
    val isPublic: Boolean = false,
    val isRecurring: Boolean = false,
    // ADR 0018: absent on older servers and on the password-locked shell — the
    // defaults keep both parseable and leave auto-confirm off / at the safe 3.
    val autoConfirmEnabled: Boolean = false,
    val autoConfirmThreshold: Int = OrganizerAutomation.AUTO_CONFIRM_DEFAULT,
    val recurrenceRule: String? = null,
    val nextResetAt: String? = null,
    val ownerId: String? = null,
    val ownerName: String? = null,
    val isAdmin: Boolean = false,
    val hasPassword: Boolean = false,
    val eloEnabled: Boolean = false,
    val hideEloInTeams: Boolean = false,
    val splitCostsEnabled: Boolean = false,
    val mvpEnabled: Boolean = true,
    val allowManualRating: Boolean = false,
    val balanced: Boolean = false,
    val showCompetitiveData: Boolean = true,
    val mvpEloEnabled: Boolean = true,
    val rankEnabled: Boolean = true,
    val rankDecayEnabled: Boolean = false,
    val inactiveRankBehavior: String = "freeze",
    val reminder24h: Boolean = true,
    val reminder2h: Boolean = true,
    val reminder1h: Boolean = false,
    val archivedAt: String? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
    val players: List<Player> = emptyList(),
    val teamResults: List<TeamResult>? = null,
    /** Null until two teams are drawn, or when ratings are not tracked. */
    val teamBalance: TeamBalance? = null,
    val wasReset: Boolean = false,
    val locked: Boolean = false,
    // ADR 0025: pending-invited + declined roster entries (read-only, server-gated)
    val invited: List<RosterPlayer> = emptyList(),
    val declined: List<RosterPlayer> = emptyList(),
    /** The current game's status ("cancelled" hides every join control); null when it has none. */
    val gameStatus: String? = null,
    /** A played (not cancelled) game exists to recap: the page holds the recap's place. */
    val hasLastGame: Boolean = false,
    /** The Season whose period contains today; the recap's Ranking row opens it. */
    val activeSeason: ActiveSeason? = null,
    /** An active or under-review Season locks the competition switch (ADR 0031 §12). */
    val competitionLocked: Boolean = false,
)

@Serializable
data class ActiveSeason(val id: String, val name: String)

@Serializable
data class LiveScore(val scoreOne: Int? = null, val scoreTwo: Int? = null)

@Serializable
data class RosterPlayer(
    val id: String,
    val name: String,
    val userId: String? = null,
    val image: String? = null,
    // ADR 0025: pending-invite details — null/empty for declined rows.
    val inviteId: String? = null,
    val inviteUrl: String? = null,
    val channels: InviteChannels = InviteChannels(),
    val notifiedAt: String? = null,
)

@Serializable
data class EloUpdate(val name: String, val delta: Int)

@Serializable
data class SetScore(
    val teamOne: Int,
    val teamTwo: Int,
    val tiebreakTeamOne: Int? = null,
    val tiebreakTeamTwo: Int? = null,
    val pointTeamOne: Int? = null,
    val pointTeamTwo: Int? = null,
    /** Distinguishes an active 0-0 game from a fresh set or completed-game reset. */
    val pointGameActive: Boolean = false,
    /** Team that won the game whose points were reset; 1 or 2. */
    val pointGameCompletedBy: Int? = null,
)

@Serializable
data class GameHistory(
    val id: String,
    val dateTime: String,
    val status: String = "played",
    val scoreOne: Int? = null,
    val scoreTwo: Int? = null,
    val scoreSets: List<SetScore>? = null,
    val scoringType: String = "standard",
    val teamOneName: String = "",
    val teamTwoName: String = "",
    val teamsSnapshot: String? = null,
    val paymentsSnapshot: String? = null,
    /**
     * Durable per-game settlement derived from GamePayment rows (ADR 0016).
     * Preferred over the frozen [paymentsSnapshot]; null for legacy games with
     * no Game/GamePayment record.
     */
    val paymentConfig: HistoryPaymentConfig? = null,
    val createdAt: String = "",
    val source: String = "live",
    val eloUpdates: List<EloUpdate>? = null,
)

/** Settlement config of a historical game, mirroring `CurrentGameSettlement`. */
@Serializable
data class HistoryPaymentConfig(
    val gameId: String,
    val mode: String = "tracked",
    val payerName: String? = null,
    val payerIsPlayer: Boolean = false,
    val hasCost: Boolean = false,
    val rows: List<SettlementRow> = emptyList(),
)

@Serializable
data class PaginatedHistory(
    val data: List<GameHistory> = emptyList(),
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
)

@Serializable
data class PlayerStats(
    val summary: StatsSummary,
    val events: List<EventStats> = emptyList(),
    val progress: PlayerProgress? = null,
)

@Serializable
data class PlayerProgress(
    val form: List<String> = emptyList(),
    val formWins: Int = 0,
    val streak: Int = 0,
    val longestStreak: Int = 0,
    val bestMonthGoals: Int = 0,
    val badges: List<PlayerBadge> = emptyList(),
    val quest: PlayerQuest? = null,
    val milestone: PlayerMilestone? = null,
    val season: PlayerProgressSeason? = null,
)

@Serializable
data class PlayerBadge(
    val id: String = "",
    val earned: Boolean = false,
    val value: Int = 0,
    val target: Int = 1,
)

@Serializable
data class PlayerQuest(
    val play: QuestLine? = null,
    val score: QuestLine? = null,
    val vote: QuestLine? = null,
)

@Serializable
data class QuestLine(
    val value: Int = 0,
    val target: Int = 1,
)

@Serializable
data class PlayerMilestone(
    val kind: String = "",
    val remaining: Int = 0,
    val pct: Int = 0,
    val toNextRp: Int? = null,
    val nextTierName: String? = null,
)

@Serializable
data class PlayerProgressSeason(
    val eventId: String = "",
    val eventTitle: String = "",
    val rp: Int = 0,
    val tierName: String? = null,
    val nextTierName: String? = null,
    val toNextRp: Int? = null,
    val pct: Int = 0,
    val chaseName: String? = null,
    val chaseGap: Int? = null,
)

@Serializable
data class StatsSummary(
    val totalGames: Int = 0,
    val totalWins: Int = 0,
    val totalDraws: Int = 0,
    val totalLosses: Int = 0,
    val winRate: Double = 0.0,
    val avgRating: Int = 0,
    val bestRating: Int = 0,
    val eventsPlayed: Int = 0,
    val totalMvpAwards: Int = 0,
    val totalGoals: Int = 0,
    val totalAssists: Int = 0,
)

@Serializable
data class AttendanceInfo(
    val gamesPlayed: Int = 0,
    val totalGames: Int = 0,
    val attendanceRate: Double = 0.0,
    val currentStreak: Int = 0,
)

@Serializable
data class EventStats(
    val eventId: String,
    val eventTitle: String,
    val sport: String = "",
    val rating: Int = 1000,
    val gamesPlayed: Int = 0,
    val wins: Int = 0,
    val draws: Int = 0,
    val losses: Int = 0,
    val winRate: Double = 0.0,
    val attendance: AttendanceInfo? = null,
    val goals: Int = 0,
    val assists: Int = 0,
)

@Serializable
data class UserProfile(
    val id: String,
    val name: String,
    val email: String,
    val image: String? = null,
)

@Serializable
data class OAuthTokenResponse(
    @SerialName("access_token") val accessToken: String,
    @SerialName("refresh_token") val refreshToken: String? = null,
    @SerialName("expires_in") val expiresIn: Long,
)

@Serializable
data class PublicEvent(
    val id: String,
    val title: String,
    val location: String = "",
    val latitude: Double? = null,
    val longitude: Double? = null,
    val sport: String = "",
    val dateTime: String,
    val maxPlayers: Int,
    val playerCount: Int,
    val spotsLeft: Int,
    val ownerId: String? = null,
)

@Serializable
data class PaginatedPublicEvents(
    val data: List<PublicEvent> = emptyList(),
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
)

/** ADR 0041: a game the user plays or organizes, with its current occurrence status. */
@Serializable
data class UpNextGame(
    val id: String,
    val title: String,
    val location: String = "",
    val dateTime: String,
    val timezone: String = "UTC",
    val sport: String = "",
    val maxPlayers: Int,
    val playerCount: Int,
    /** The Event's current Game id (null when it has none). */
    val currentGameId: String? = null,
    val isRecurring: Boolean = false,
    val recurrenceRule: String? = null,
    val status: String = "upcoming",
)

/** ADR 0041: a "Needs you" item the viewer should act on. */
@Serializable
data class HomeAction(
    val type: String,
    val eventId: String,
    val eventTitle: String,
    val dateTime: String,
    val timezone: String = "UTC",
    val deadline: String = "",
    val spotsLeft: Int? = null,
    val amount: Double? = null,
    val currency: String? = null,
)

/**
 * Issue #2382: the viewer's live standing in the Season covering the next game.
 * Mirrors the server's optional `stake`; absent/null hides the card entirely.
 */
@Serializable
data class HomeStake(
    val eventId: String,
    val seasonId: String,
    val seasonName: String,
    val rp: Int,
    val tier: Int,
    val tierName: String,
    val place: Int,
    val crewPlace: Int? = null,
    val crewName: String? = null,
    val rpToNextTier: Int? = null,
    val nextTierName: String? = null,
)

/** ADR 0041: signed-in Home feed — next games + a glimpse of discoverable games. */
@Serializable
data class HomeResponse(
    val upNext: List<UpNextGame> = emptyList(),
    val discover: List<PublicEvent> = emptyList(),
    val actions: List<HomeAction> = emptyList(),
    /** Growth prompt (#1166): viewer plays in events they don't own. */
    val suggestAddGames: Boolean = false,
    /** Pending invitations addressed to the viewer, with an accept/decline choice. */
    val invitations: List<HomeInvitation> = emptyList(),
    /** Recent direct roster adds — an acknowledgement to dismiss, not a question. */
    val rosterAdds: List<HomeRosterAdd> = emptyList(),
    /** Issue #2382: the viewer's Season standing; null when there is none to show. */
    val stake: HomeStake? = null,
)

/** A pending invite pointed at the viewer: "Rui invited you to play". */
@Serializable
data class HomeInvitation(
    val id: String,
    val token: String,
    val eventId: String,
    val eventTitle: String,
    val location: String = "",
    val dateTime: String,
    val sport: String = "",
    val invitedByName: String = "",
)

/** A recent direct add to a roster the viewer doesn't own (nothing to accept). */
@Serializable
data class HomeRosterAdd(
    val id: String,
    val eventId: String,
    val eventTitle: String,
    val location: String = "",
    val dateTime: String,
    val sport: String = "",
)

@Serializable
data class PlayerRating(
    val id: String,
    val name: String,
    val rating: Int,
    val initialRating: Int? = null,
    val gamesPlayed: Int = 0,
    val wins: Int = 0,
    val draws: Int = 0,
    val losses: Int = 0,
    val mvpAwards: Int = 0,
)

/** One "know this player" pair: names (and photos) only, never a rating. */
@Serializable
data class KnowPlayerNext(
    val done: Boolean = true,
    val candidateName: String? = null,
    val anchorName: String? = null,
    val candidateImageUrl: String? = null,
    val anchorImageUrl: String? = null,
    val informativeVotes: Int = 0,
    val votesNeeded: Int = 5,
)

@Serializable
data class KnowPlayerVoteRequest(
    val candidateName: String,
    val anchorName: String,
    /** "candidate" | "anchor" | "tie" | "skip" */
    val choice: String,
)

@Serializable
data class KnowPlayerVoteResponse(
    val ok: Boolean = true,
    val next: KnowPlayerNext = KnowPlayerNext(),
)

@Serializable
data class KnowPlayerResetRequest(val candidateName: String)

@Serializable
data class PaginatedRatings(
    val data: List<PlayerRating> = emptyList(),
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
)

@Serializable
data class Payment(
    val id: String,
    val playerName: String,
    val amount: Double = 0.0,
    val status: String = "pending",
    val method: String? = null,
    val paidAt: String? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
)

@Serializable
data class PaymentSummary(
    val paidCount: Int = 0,
    val pendingCount: Int = 0,
    val totalCount: Int = 0,
    val paidAmount: Double = 0.0,
)

@Serializable
data class PaymentsResponse(
    val payments: List<Payment> = emptyList(),
    val summary: PaymentSummary = PaymentSummary(),
    val currency: String? = null,
    val totalAmount: Double? = null,
)

@Serializable
data class PostGameStatus(
    val gameEnded: Boolean = false,
    val hasScore: Boolean = false,
    val hasCost: Boolean = false,
    val allPaid: Boolean = false,
    val allComplete: Boolean = false,
    val isParticipant: Boolean = false,
    val isPlayer: Boolean = false,
    val latestHistoryId: String? = null,
    val costCurrency: String? = null,
    val costAmount: Double? = null,
    val hasPendingPastPayments: Boolean = false,
    // Payments for the PAST game. After a recurrence reset this comes from the
    // GameHistory snapshot, NOT the live (next-game) EventCost — so the banner
    // settles the last game, not the upcoming one.
    val paymentsSnapshot: List<PaymentSnapshotEntry>? = null,
    /**
     * Durable per-game settlement rows (payment overhaul). When present the
     * banner renders and settles these instead of the frozen GameHistory
     * snapshot — the server derives them from the authoritative GamePayment
     * rows, so they never drift the way the snapshot does.
     */
    val gamePayments: List<SettlementRow>? = null,
    val gameConfig: PostGamePaymentConfig? = null,
    val mvpEnabled: Boolean = false,
    val mvpComplete: Boolean = true,
    // Viewer-scoped MVP task: true once THIS user has voted (or has no task).
    val myMvpComplete: Boolean = true,
    val paidAggregate: PaidAggregate? = null,
    // Season Rank (ADR 0031) movement for the just-played Game. Null unless the
    // game counted and the viewer played. Mirrors the web `SeasonRankMovement`.
    val seasonRank: SeasonRankMovement? = null,
    // The viewer's current Rank Standing — present before this Game is scored.
    // Mirrors the web `SeasonRankStanding`.
    val rankStanding: SeasonRankStanding? = null,
    /**
     * True when the viewer already paid their own share and is neither the
     * receiver nor a settlement admin. The payment task is then hidden for them.
     */
    val viewerPaymentSettled: Boolean = false,
    // Whether the Event already recurs — drives the post-game "make it weekly" prompt.
    val isRecurring: Boolean = false,
    // Result-card fields: the score and team names shown alongside the Rank.
    val scoreOne: Int? = null,
    val scoreTwo: Int? = null,
    val teamOneName: String = "",
    val teamTwoName: String = "",
    /** An ended one-off with no history row yet: the live game its first score is saved on. */
    val pendingGameId: String? = null,
    /** Kickoff of the last game; null when there is none or it was cancelled. */
    val lastGameDateTime: String? = null,
    /** Which team the viewer played for in the last game (0 = score one); null when they did not play. */
    val viewerTeam: Int? = null,
    /** The account name plus the roster names linked to the viewer's account. */
    val viewerNames: List<String> = emptyList(),
    /** The collector has payment details to show ("How to pay"). Null from a server that predates the field: unknown, not "none". */
    val payerHasPaymentDetails: Boolean? = null,
    /** How the collector can be paid, for someone in the game: only what they chose to share. */
    val payerPaymentMethods: List<PaymentMethod> = emptyList(),
)

/** One way to pay the collector (phone, MB Way, Revolut tag or link, cash, other). Mirrors `PaymentMethod` on the web. */
@Serializable
data class PaymentMethod(
    val type: String,
    val value: String,
    val label: String? = null,
)

@Serializable
data class SeasonRankMovement(
    val seasonId: String = "",
    val seasonName: String = "",
    val counted: Boolean = false,
    val delta: Double = 0.0,
    val before: Double = 0.0,
    val after: Double = 0.0,
    val tierBefore: Int = 0,
    val tierAfter: Int = 0,
    /** The viewer's shared Place after this Game (1, 2, 2, 4); 0 from a server that predates Places. */
    val place: Int = 0,
    /** The Place before this Game; null when they were not yet ranked or the server predates Places. */
    val placeBefore: Int? = null,
    val gamesThisSeason: Int = 0,
    val edges: List<Double> = emptyList(),
)

/**
 * The viewer's CURRENT Season Rank, as of the Games already counted —
 * independent of whether the Game being wrapped up has a score yet. Delivered
 * alongside `seasonRank` so the post-game card can show a Rank before the score
 * lands instead of an empty section. Mirrors the web `SeasonRankStanding`.
 */
@Serializable
data class SeasonRankStanding(
    val seasonId: String = "",
    val seasonName: String = "",
    /** Rank Points (RP): 3 per win, 1 per draw, 0 per loss, counted from zero each Season. */
    val rank: Double = 0.0,
    val tier: Int = 0,
    /** The viewer's shared Place; 0 from a server that predates Places. */
    val place: Int = 0,
    val gamesThisSeason: Int = 0,
    val edges: List<Double> = emptyList(),
    val crew: ViewerCrewStanding? = null,
)

/**
 * The viewer's Crew standing inside a Season. `pointsDelta` is what the Game
 * being revealed paid the Crew; null while that Game has not counted yet, so
 * the UI never invents a payout. Mirrors the web `ViewerCrewStanding`.
 */
@Serializable
data class ViewerCrewStanding(
    val crewId: String = "",
    val name: String = "",
    /** 1-based place among the Season's Crews. */
    val place: Int = 0,
    val placeCount: Int = 0,
    val points: Double = 0.0,
    /** Points this Game paid the Crew. Null while this Game is not counted. */
    val pointsDelta: Double? = null,
)

@Serializable
data class PaymentSnapshotEntry(
    val playerName: String,
    val amount: Double = 0.0,
    val status: String = "pending",
    val method: String? = null,
)

@Serializable
data class PaidAggregate(
    val paidCount: Int = 0,
    val totalCount: Int = 0,
)

@Serializable
data class NotificationPrefs(
    val emailEnabled: Boolean = true,
    val pushEnabled: Boolean = true,
    val gameInviteEmail: Boolean = true,
    val gameInvitePush: Boolean = true,
    val gameReminderEmail: Boolean = true,
    val gameReminderPush: Boolean = true,
    val playerActivityPush: Boolean = true,
    val eventDetailsPush: Boolean = true,
    val postGamePush: Boolean = true,
    val weeklySummaryEmail: Boolean = true,
    val paymentReminderEmail: Boolean = true,
    val paymentReminderPush: Boolean = true,
    val reminder24h: Boolean = true,
    val reminder2h: Boolean = true,
    val reminder1h: Boolean = true,
    // ADR 0018: absent on older servers — default off so an app upgrade never
    // turns the organizer digest on without the organizer asking for it.
    val digestMode: Boolean = false,
    val digestTime: String = OrganizerAutomation.DIGEST_TIME_DEFAULT,
)

@Serializable
data class EventLogEntry(
    val id: String,
    val action: String,
    val actor: String? = null,
    val actorId: String? = null,
    val details: kotlinx.serialization.json.JsonElement? = null,
    val createdAt: String,
)

@Serializable
data class PaginatedLog(
    val entries: List<EventLogEntry> = emptyList(),
    val nextCursor: String? = null,
    val hasMore: Boolean = false,
)

@Serializable
data class AttendanceRecord(
    val name: String,
    val gamesPlayed: Int = 0,
    val totalGames: Int = 0,
    val attendanceRate: Double = 0.0,
    val currentStreak: Int = 0,
    val lastPlayed: String? = null,
)

@Serializable
data class AttendanceResult(
    val players: List<AttendanceRecord> = emptyList(),
    val totalGames: Int = 0,
)

@Serializable
data class KnownPlayer(
    val name: String,
    val gamesPlayed: Int = 0,
)

@Serializable
data class KnownPlayersResponse(
    val players: List<KnownPlayer> = emptyList(),
)

/** Person the viewer co-played with on OTHER events (global, ranked). userId null = guest (add-only). */
@Serializable
data class CoPlayer(
    val name: String,
    val userId: String? = null,
    val image: String? = null,
    val coPlayCount: Int = 0,
)

@Serializable
data class CoPlayersResponse(
    val players: List<CoPlayer> = emptyList(),
)

@Serializable
data class UserPublicProfile(
    val id: String,
    val name: String,
    val image: String? = null,
    val stats: PublicStats? = null,
)

@Serializable
data class UserProfileResponse(
    val user: UserPublicProfile,
    val stats: ProfileStats? = null,
    val owned: List<ProfileEvent> = emptyList(),
    val joined: List<ProfileEvent> = emptyList(),
)

@Serializable
data class ProfileStats(
    val totalGames: Int = 0,
    val ownedGames: Int = 0,
    val joinedGames: Int = 0,
)

@Serializable
data class ProfileEvent(
    val id: String,
    val title: String,
    val dateTime: String = "",
    val sport: String = "",
    val playerCount: Int = 0,
    val maxPlayers: Int = 10,
)

@Serializable
data class PublicStats(
    val totalGames: Int = 0,
    val totalWins: Int = 0,
    val totalDraws: Int = 0,
    val totalLosses: Int = 0,
    val winRate: Double = 0.0,
    val avgRating: Int = 0,
)

@Serializable
data class OkResponse(val ok: Boolean = true)

@Serializable
data class SettlementSummary(
    val games: List<SettlementGame> = emptyList(),
    val people: List<SettlementPerson> = emptyList(),
    val currentGameId: String? = null,
    val viewerRole: String = "player",
    val viewerEventPlayerId: String? = null,
    val activePlayerCount: Int = 0,
    val maxPlayers: Int = 0,
    /** The Event's currency; the amounts carry no symbol of their own. */
    val currency: String = "EUR",
)

@Serializable
data class SettlementGame(
    val gameId: String,
    val dateTime: String = "",
    val mode: String = "tracked",
    val payerName: String? = null,
    val payerIsPlayer: Boolean = false,
    /** #1236: the viewer is this game's payer — they may settle it from the page. */
    val viewerIsPayer: Boolean = false,
    val total: Double = 0.0,
    val paidCount: Int = 0,
    val debtorCount: Int = 0,
    val debtorNames: List<String> = emptyList(),
    val rows: List<SettlementRow> = emptyList(),
)

@Serializable
data class SettlementRow(
    val eventPlayerId: String,
    val name: String,
    val amount: Double = 0.0,
    val status: String = "pending",
    val isPayer: Boolean = false,
)

/** Payment config of the game the post-game banner is settling. */
@Serializable
data class PostGamePaymentConfig(
    val gameId: String,
    val mode: String = "tracked",
    val payerName: String? = null,
    val payerIsPlayer: Boolean = false,
)

@Serializable
data class SettlementPerson(
    val name: String,
    val isPlayer: Boolean = false,
    val isPayer: Boolean = false,
    val owedToAmount: Double = 0.0,
    val owedAmount: Double = 0.0,
    val lines: List<SettlementLine> = emptyList(),
)

@Serializable
data class SettlementLine(
    val gameId: String = "",
    val dateTime: String = "",
    val amount: Double = 0.0,
    val status: String = "",
    val role: String = "",
)

@Serializable
data class SettlementActionRequest(val gameId: String, val eventPlayerId: String = "")

@Serializable
data class SettlementBulkRequest(val gameId: String)

/** One roster player an owner/admin may name as collector. Mirrors a `candidates[]` entry from `GET payments/payer`. */
@Serializable
data class PayerCandidate(val eventPlayerId: String, val name: String)

/**
 * Who is collecting for the current Game and what the viewer may do about it
 * (ADR 0055). Mirrors `GET /api/events/{id}/payments/payer`.
 */
@Serializable
data class PayerState(
    val gameId: String? = null,
    val mode: String = "tracked",
    val hasCost: Boolean = false,
    val payerName: String? = null,
    val isPayer: Boolean = false,
    val isRosterPlayer: Boolean = false,
    val canClaim: Boolean = false,
    val payerDetailsUrl: String? = null,
    /** The reminder has somewhere to send people. Whether, never where; null when the server does not say. */
    val payerHasDetails: Boolean? = null,
    val vacant: Boolean = false,
    /** Owner/admin: may put any roster player in the role. */
    val canManage: Boolean = false,
    /** Active roster players an owner/admin may name; empty for everyone else. */
    val candidates: List<PayerCandidate> = emptyList(),
)

@Serializable
data class PayerGameRequest(val gameId: String? = null)

@Serializable
data class PaymentConfigRequest(
    val gameId: String? = null,
    val mode: String,
    val payerEventPlayerId: String? = null,
    val payerExternalName: String? = null,
)

@Serializable
data class SetInitialRatingResponse(
    val ok: Boolean = true,
    val rating: Int? = null,
    val initialRating: Int? = null,
    val needsRecalculate: Boolean = false,
)

@Serializable
data class AddPlayerResponse(val ok: Boolean = true, val invited: String? = null, val resolvedName: String? = null)

@Serializable
data class ArchiveRequest(val archive: Boolean)

// ── MVP Voting ──────────────────────────────────────────────────────────────

@Serializable
data class MvpVoteRequest(val votedForPlayerId: String)

@Serializable
data class MvpVoteResponse(val ok: Boolean = true, val vote: MvpVoteDetail? = null)

@Serializable
data class MvpVoteDetail(val id: String, val votedForName: String)

@Serializable
data class MvpCandidate(val playerId: String, val playerName: String, val voteCount: Int)

@Serializable
data class MvpVoteSummary(val voterName: String, val votedForName: String)

@Serializable
data class MvpResponse(
    val mvp: List<MvpCandidate>? = null,
    val votes: List<MvpVoteSummary> = emptyList(),
    val isVotingOpen: Boolean = false,
    val hasVoted: Boolean? = null,
    val totalVotes: Int = 0,
)

@Serializable
data class CreateEventResponse(val id: String)

// ── Match Events (post-game goals & assists) ────────────────────────────────

@Serializable
data class MatchEvent(
    val id: String,
    val type: String = "goal",
    val team: String = "unknown",
    val minute: Int? = null,
    /** How many goals this entry records: "X scored 3" is one row with count=3. */
    val count: Int = 1,
    val ownGoal: Boolean = false,
    val penalty: Boolean = false,
    val scorerEventPlayerId: String? = null,
    val scorerName: String = "",
    val assistEventPlayerId: String? = null,
    val assistName: String? = null,
    val createdAt: String = "",
)

@Serializable
data class MatchEventScore(val teamOne: Int = 0, val teamTwo: Int = 0)

@Serializable
data class MatchEventsResponse(
    val events: List<MatchEvent> = emptyList(),
    val score: MatchEventScore? = null,
    val scoringType: String = "standard",
)

@Serializable
data class MatchEventRequest(
    val type: String = "goal",
    val team: String = "unknown",
    val minute: Int? = null,
    val count: Int = 1,
    val ownGoal: Boolean = false,
    val penalty: Boolean = false,
    val scorerEventPlayerId: String? = null,
    val scorerName: String? = null,
    val assistEventPlayerId: String? = null,
    val assistName: String? = null,
)

@Serializable
data class MatchEventResponse(
    val ok: Boolean = true,
    val event: MatchEvent? = null,
    val score: MatchEventScore? = null,
)

@Serializable
data class MatchScorer(
    val name: String,
    val eventPlayerId: String? = null,
    val goals: Int = 0,
    val assists: Int = 0,
    val ownGoals: Int = 0,
    val penalties: Int = 0,
)

@Serializable
data class MatchStatsResponse(
    val scorers: List<MatchScorer> = emptyList(),
    val scoringType: String = "standard",
)

@Serializable
data class RemovePlayerResponse(
    val ok: Boolean = true,
    val undo: UndoData? = null,
)

@Serializable
data class UndoData(
    val name: String,
    val order: Int,
    val userId: String? = null,
    val removedAt: Long,
)

@Serializable
data class FollowStateResponse(
    val following: Boolean = false,
    val isPlayer: Boolean = false,
    val isAdmin: Boolean = false,
    val pushEnabled: Boolean = true,
    val mutePlayerActivity: Boolean? = null,
    val muteReminders: Boolean? = null,
    val mutePostGame: Boolean? = null,
    val muteEventDetails: Boolean? = null,
    /** ADR 0025: per-event invite opt-out (EventPlayer.invitationOptOutAt). */
    val inviteOptedOut: Boolean? = null,
)

// ── Payment Nudge / Balance ─────────────────────────────────────────────────

@Serializable
data class PlayerBalance(
    val playerName: String = "",
    val amount: Double = 0.0,
    val gamesOwed: Int = 0,
    val streak: Int = 0,
)

@Serializable
data class BalanceAggregate(
    val paidCount: Int = 0,
    val totalCount: Int = 0,
)

@Serializable
data class BalanceResponse(
    val enforcement: String = "nudge",
    val threshold: Double = 0.0,
    val callerBalance: PlayerBalance? = null,
    val aggregate: BalanceAggregate = BalanceAggregate(),
    val balances: List<PlayerBalance> = emptyList(),
)

@Serializable
data class PaymentGateError(
    val error: String = "",
    val code: String = "",
    val balance: PlayerBalance? = null,
    val gateAmount: Double = 0.0,
    val enforcement: String = "",
    val threshold: Double = 0.0,
)

@Serializable
data class EventCost(
    val id: String = "",
    val eventId: String = "",
    val totalAmount: Double = 0.0,
    val currency: String = "EUR",
    val paymentMethods: String? = null,
    val effectivePaymentMethods: String? = null,
    val hasOverride: Boolean = false,
)

// ── Invites (ADR 0025) ─────────────────────────────────────────────────────

@Serializable
data class InviteGame(
    val id: String,
    val title: String,
    val location: String = "",
    val dateTime: String = "",
    val maxPlayers: Int = 0,
)

@Serializable
data class InviteLookupResponse(
    val valid: Boolean = false,
    val status: String = "",
    val token: String = "",
    val isInvitee: Boolean = false,
    val claimable: Boolean = false,
    val claimPlayerId: String? = null,
    val viewerName: String? = null,
    val authenticated: Boolean = false,
    val inviteeName: String = "",
    val invitedByName: String = "",
    val gameId: String = "",
    val game: InviteGame? = null,
)

@Serializable
data class InviteActionRequest(val action: String, val asGuest: Boolean = false)

@Serializable
data class InviteActionResponse(
    val ok: Boolean = false,
    val action: String = "",
    val bench: Boolean = false,
)

@Serializable
data class CoPlaySuggestion(
    val userId: String,
    val name: String,
    val image: String? = null,
    val gamesPlayed: Int = 0,
    val coPlayCount: Int = 0,
    val score: Double = 0.0,
    val invitedPending: Boolean = false,
)

@Serializable
data class SuggestionsResponse(val suggestions: List<CoPlaySuggestion> = emptyList())

@Serializable
data class InviteCreateRequest(val userId: String, val deliver: Boolean = true)

@Serializable
data class GuestInviteCreateRequest(val name: String)

@Serializable
data class InviteResendRequest(val inviteId: String)

@Serializable
data class InviteRetractRequest(val inviteId: String)

@Serializable
data class InviteResendResponse(
    val ok: Boolean = true,
    val channels: InviteChannels = InviteChannels(),
)

@Serializable
data class InviteResendErrorBody(
    val error: String? = null,
    val retryAfterSeconds: Long? = null,
)

@Serializable
data class InviteChannels(
    val email: Boolean = false,
    val webPush: Boolean = false,
    val appPush: Boolean = false,
)

@Serializable
data class InviteCreateResponse(
    val ok: Boolean = true,
    val token: String = "",
    val inviteUrl: String = "",
    val channels: InviteChannels = InviteChannels(),
)

// ── Season Rank (ADR 0031) ────────────────────────────────────────────────

@Serializable
data class SeasonSummary(
    val id: String = "",
    val name: String = "",
    val status: String = "",
)

@Serializable
data class SeasonsResponse(
    val seasons: List<SeasonSummary> = emptyList(),
    val canManage: Boolean = false,
    /** ADR 0059: null means the manual form; the UI shows it as "manual". */
    val seasonCadence: String? = null,
    /** A locked event answers the seasons read with `locked: true` and no list. */
    val locked: Boolean = false,
)

@Serializable
data class CreateSeasonRequest(
    val name: String,
    val registrationOpensAt: String,
    val registrationClosesAt: String,
)

/** ADR 0059: `manual` goes to the server as an explicit JSON null, not an omitted field. */
@Serializable
data class SetSeasonCadenceRequest(
    // No default: encodeDefaults=false would omit a null-valued default as `{}`,
    // but the server requires an explicit `{"cadence":null}` to turn the cadence off.
    val cadence: String?,
)

@Serializable
data class SeasonCadenceResponse(
    val seasonCadence: String? = null,
    val created: Int = 0,
)

@Serializable
data class SeasonRankPlayer(
    val name: String = "",
    val hidden: Double = 0.0,
    val display: Double = 0.0,
    val tier: Int = 0,
    val tierName: String? = null,
    val games: Int = 0,
    /** The shared Place (1, 2, 2, 4); 0 from a server that predates Places. */
    val place: Int = 0,
    /** First criterion separating this row from the row below (`rp`, `games`, `goalDifference`, `goalsFor`, `wins`); null when level with it or last. */
    val decidedBy: String? = null,
)

@Serializable
data class SeasonRankPayload(
    val seasonId: String = "",
    /** Already in official order: Place, then name. */
    val players: List<SeasonRankPlayer> = emptyList(),
    /** Tier cut-offs in RP, scaled to the Season (index = Tier). */
    val edges: List<Double> = emptyList(),
    /** The games the Season is expected to have; the cut-offs are shares of 3 x this. */
    val expectedGames: Int = 0,
    /** The most RP a Season can award: 3 x [expectedGames]. */
    val maxPoints: Int = 0,
    val gamesCount: Int = 0,
    val enabled: Boolean = true,
    val youName: String? = null,
)

// ── Seasons & Crews ───────────────────────────────────────────────────────

@Serializable
data class SeasonMember(
    val membershipId: String = "",
    val eventPlayerId: String = "",
    val name: String = "",
    val rating: Double = 0.0,
    val crewId: String? = null,
)

@Serializable
data class SeasonCrewMember(
    val name: String = "",
    val membershipId: String? = null,
)

@Serializable
data class SeasonCrew(
    val id: String? = null,
    val name: String = "",
    val sortOrder: Int = 0,
    val captainName: String? = null,
    val members: List<SeasonCrewMember> = emptyList(),
)

@Serializable
data class ViewerMembership(
    val id: String = "",
    val status: String = "",
    val eventPlayerId: String = "",
)

@Serializable
data class LeaderboardScope(
    val type: String = "event",
    val seasonId: String? = null,
    val name: String? = null,
    val startsAt: String? = null,
    val endsAt: String? = null,
)

/** One game of one player's Season, with the RP it paid (+3, +1 or +0). */
@Serializable
data class PlayerGameResult(
    val gameId: String = "",
    val dateTime: String = "",
    /** 1 or 2: the side the player was on. */
    val side: Int = 0,
    val ownScore: Int = 0,
    val opponentScore: Int = 0,
    /** `W`, `D` or `L`. */
    val result: String = "",
    val rp: Int = 0,
    val goals: Int = 0,
    val assists: Int = 0,
    val mvp: Boolean = false,
)

@Serializable
data class LeaderboardPlayer(
    /** The shared Place (1, 2, 2, 4), not a row index. */
    val rank: Int = 0,
    val name: String = "",
    val crewName: String? = null,
    /** Rank Points (RP). */
    val points: Double = 0.0,
    val played: Int = 0,
    val wins: Int = 0,
    val draws: Int = 0,
    val losses: Int = 0,
    /** TEAM goals while the player was on the pitch, not the player's own. */
    val goalsFor: Int = 0,
    val goalsAgainst: Int = 0,
    val goalDifference: Int = 0,
    /** First criterion separating this row from the row below; null when level with it or last. */
    val decidedBy: String? = null,
    /** The player's own Season goals, assists and MVP awards. Optional, never part of the order. */
    val goals: Int = 0,
    val assists: Int = 0,
    val mvp: Int = 0,
    /** Oldest first. */
    val games: List<PlayerGameResult> = emptyList(),
)

@Serializable
data class LeaderboardCrewScore(
    val gameId: String = "",
    val score: Double = 0.0,
    val counted: Boolean = false,
    /** Share of the score reaching the Season total: 1, 0.5 (season-v2) or 0. Null on a legacy payload: fall back to [counted]. */
    val credit: Double? = null,
)

@Serializable
data class LeaderboardCrew(
    val rank: Int = 0,
    val crewId: String = "",
    val name: String = "",
    val points: Double = 0.0,
    val tieBreakTotal: Double = 0.0,
    val roundsCounted: Int = 0,
    val roundsRepresented: Int = 0,
    val gameScores: List<LeaderboardCrewScore> = emptyList(),
)

@Serializable
data class LeaderboardPayload(
    val scope: LeaderboardScope? = null,
    /** The Season's scoring rule: "season-v2" credits the next two games at half weight. Absent means v1. */
    val ruleVersion: String? = null,
    val players: List<LeaderboardPlayer> = emptyList(),
    val crews: List<LeaderboardCrew> = emptyList(),
    val gamesCount: Int = 0,
    val hidden: Boolean = false,
)

@Serializable
data class SeasonDetail(
    val id: String = "",
    val name: String = "",
    val status: String = "registration",
    val registrationOpensAt: String = "",
    val registrationClosesAt: String = "",
    val activatedAt: String? = null,
    val crews: List<SeasonCrew> = emptyList(),
    val activeMembers: List<SeasonMember> = emptyList(),
    val viewerEventPlayerId: String? = null,
    val viewerMembership: ViewerMembership? = null,
    val registrationOpen: Boolean = false,
    val leaderboard: LeaderboardPayload? = null,
)

@Serializable
data class SeasonDetailResponse(
    val season: SeasonDetail = SeasonDetail(),
)

@Serializable
data class SeasonMemberCandidate(
    val eventPlayerId: String = "",
    val name: String = "",
    val hasAccount: Boolean = false,
    val gamesPlayed: Int = 0,
    val memberStatus: String? = null,
)

@Serializable
data class SeasonCandidatesResponse(
    val candidates: List<SeasonMemberCandidate> = emptyList(),
)

@Serializable
data class CrewDraftInput(
    val id: String? = null,
    val name: String,
    val membershipIds: List<String>,
    /** Returned by Recommend: members kept together from the previous Season. Ignored on save. */
    val keptFromPreviousSeason: Int = 0,
)

@Serializable
data class SaveCrewsRequest(
    val crews: List<CrewDraftInput>,
)

@Serializable
data class RecommendCrewsResponse(
    val crews: List<CrewDraftInput> = emptyList(),
)

@Serializable
data class JoinSeasonRequest(val eventPlayerId: String)

@Serializable
data class AddSeasonMemberRequest(val eventPlayerId: String)

@Serializable
data class RecommendCrewsRequest(val crewCount: Int)

// ── Crew proposals (web parity, GH #923) ───────────────────────────────────

@Serializable
data class CrewProposal(
    val id: String = "",
    val name: String = "",
    val status: String = "pending",
    /** create | add | remove — a captain nomination is an `add` with no proposer. */
    val kind: String = "create",
    val targetCrewId: String? = null,
    val targetCrewName: String? = null,
    val captainNomination: Boolean = false,
    val awaitingMyAcceptance: Boolean = false,
    val proposerName: String = "",
    val memberNames: List<String> = emptyList(),
    val rejectionReason: String? = null,
    val approvedCrewId: String? = null,
)

@Serializable
data class CrewProposalCandidate(
    val membershipId: String? = null,
    val eventPlayerId: String? = null,
    val userId: String? = null,
    val name: String = "",
    val gamesPlayed: Int = 0,
    /** Merged from `/api/me/co-players` by user id; 0 means no hint. Never a rating. */
    val coPlayCount: Int = 0,
)

@Serializable
data class CrewCaptainMember(
    val membershipId: String = "",
    val name: String = "",
)

@Serializable
data class CrewCaptain(
    val crewId: String = "",
    val crewName: String = "",
    val members: List<CrewCaptainMember> = emptyList(),
)

@Serializable
data class CrewProposalsResponse(
    val proposals: List<CrewProposal> = emptyList(),
    val candidates: List<CrewProposalCandidate> = emptyList(),
    val excludedUserIds: List<String> = emptyList(),
    val captainOf: CrewCaptain? = null,
    val proposerMembershipId: String? = null,
    val canPropose: Boolean = false,
    val canReview: Boolean = false,
    val closed: Boolean = false,
)

@Serializable
data class SubmitCrewProposalRequest(
    val name: String,
    val membershipIds: List<String>,
)

/** A captain's add/drop proposal for their own crew (#1553). */
@Serializable
data class SubmitCrewChangeRequest(
    val action: String,
    val targetCrewId: String,
    val membershipIds: List<String>,
)

@Serializable
data class CrewProposalResponse(val proposal: CrewProposal)

@Serializable
data class CrewProposalDecisionRequest(
    val decision: String,
    val rejectionReason: String? = null,
)

@Serializable
data class SeasonActionRequest(val action: String)

@Serializable
data class CancelSeasonRequest(val action: String, val reason: String? = null)

@Serializable
data class UpdateSeasonRequest(
    val action: String = "update",
    val name: String,
    val registrationOpensAt: String,
    val registrationClosesAt: String,
)
// ── Linked sign-in methods (ADR 0040) ──────────────────────────────────────

@Serializable
data class LinkedCredential(
    val id: String,
    val providerId: String,
    val accountId: String,
    val issuer: String? = null,
    val createdAt: String,
)

@Serializable
data class CredentialsResponse(val credentials: List<LinkedCredential> = emptyList())

@Serializable
data class PendingMergeView(
    val absorbedUserId: String,
    val absorbedEmail: String,
    val absorbedName: String,
    val absorbedCreatedAt: String,
    val absorbedEventCount: Int = 0,
    val providerId: String,
    val accountId: String,
)

@Serializable
data class PendingMergeResponse(val pendingMerge: PendingMergeView? = null)

/** Server DELETE /api/me/credentials body — field name is accountId, value is the credential row id. */
@Serializable
data class UnlinkCredentialRequest(val accountId: String)

@Serializable
data class ConfirmMergeRequest(val confirm: Boolean = true)
