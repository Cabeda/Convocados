package dev.convocados.data.api

import dev.convocados.BuildConfig
import kotlinx.serialization.Serializable
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class ConvocadosApi @Inject constructor(private val client: ApiClient) {

    /** The configured server origin, for building public web URLs. */
    val serverUrl: String get() = client.serverUrl

    // ── User ──────────────────────────────────────────────────────────────
    suspend fun fetchMyGames(): MyGamesResponse = client.get("/api/me/games")

    /** ADR 0041: signed-in Home feed — next games + a glimpse of discoverable games. */
    suspend fun fetchHome(): HomeResponse = client.get("/api/me/home")
    suspend fun fetchMyStats(): PlayerStats = client.get("/api/me/stats")
    suspend fun fetchUserInfo(): UserProfile = client.get("/api/me/profile")

    /** Native app-open heartbeat (GH #1070) — idempotent per UTC day server-side. */
    suspend fun reportAppOpen(): Map<String, Boolean> =
        client.post("/api/me/app-open", mapOf("platform" to "android", "appVersion" to BuildConfig.VERSION_NAME))
    suspend fun fetchNotificationPrefs(): NotificationPrefs = client.get("/api/me/notification-preferences")
    suspend fun updateNotificationPrefs(prefs: Map<String, Boolean>): NotificationPrefs =
        client.put("/api/me/notification-preferences", prefs)

    /** ADR 0018: digest time is a string, so it travels on its own PUT like the web does. */
    suspend fun updateDigestTime(time: String): NotificationPrefs =
        client.put("/api/me/notification-preferences", mapOf("digestTime" to time))

    // ── Events ────────────────────────────────────────────────────────────
    suspend fun createEvent(data: CreateEventRequest): CreateEventResponse =
        client.post("/api/events", data)

    suspend fun fetchEvent(id: String): EventDetail = client.getAllowGuest("/api/events/$id")

    suspend fun fetchHistory(id: String, cursor: String? = null): PaginatedHistory {
        val qs = if (cursor != null) "?cursor=$cursor" else ""
        return client.getAllowGuest("/api/events/$id/history$qs")
    }

    suspend fun fetchHistoryDetail(eventId: String, historyId: String): GameHistory =
        client.get("/api/events/$eventId/history/$historyId")

    suspend fun fetchKnownPlayers(id: String): KnownPlayersResponse =
        client.getAllowGuest("/api/events/$id/known-players")

    suspend fun fetchPostGameStatus(id: String): PostGameStatus =
        client.getAllowGuest("/api/events/$id/post-game-status")

    // ── Seasons / Season Rank (ADR 0031) ─────────────────────────────────
    suspend fun fetchSeasons(id: String): SeasonsResponse =
        client.get("/api/events/$id/seasons")

    suspend fun createSeason(eventId: String, name: String, opensAt: String, closesAt: String): OkResponse =
        client.post(
            "/api/events/$eventId/seasons",
            CreateSeasonRequest(name = name, registrationOpensAt = opensAt, registrationClosesAt = closesAt),
        )

    /** ADR 0059: pick the Season calendar. `cadence == null` turns it off (manual). */
    suspend fun setSeasonCadence(eventId: String, cadence: String?): SeasonCadenceResponse =
        client.put("/api/events/$eventId/season-cadence", SetSeasonCadenceRequest(cadence = cadence))

    suspend fun fetchSeasonRank(eventId: String, seasonId: String): SeasonRankPayload =
        client.get("/api/events/$eventId/seasons/$seasonId/rank")

    /**
     * The Season player table with every player's results: Place, RP, W-D-L, team goals, own goals/assists/MVP and
     * per-game rows. Mirrors the web route; `hidden` is true when the viewer may not see competitive data.
     */
    suspend fun fetchLeaderboard(eventId: String, seasonId: String? = null): LeaderboardPayload {
        val qs = if (seasonId.isNullOrBlank()) "" else "?seasonId=${java.net.URLEncoder.encode(seasonId, "UTF-8")}"
        return client.get("/api/events/$eventId/history/leaderboard$qs")
    }

    // ── Seasons & Crews ──────────────────────────────────────────────────
    suspend fun fetchSeasonDetail(eventId: String, seasonId: String): SeasonDetailResponse =
        client.get("/api/events/$eventId/seasons/$seasonId")

    suspend fun joinSeason(eventId: String, seasonId: String, eventPlayerId: String): OkResponse =
        client.post("/api/events/$eventId/seasons/$seasonId/membership", JoinSeasonRequest(eventPlayerId))

    suspend fun leaveSeason(eventId: String, seasonId: String): OkResponse =
        client.delete("/api/events/$eventId/seasons/$seasonId/membership", null)

    suspend fun saveCrews(eventId: String, seasonId: String, crews: List<CrewDraftInput>): OkResponse =
        client.post("/api/events/$eventId/seasons/$seasonId/crews", SaveCrewsRequest(crews))

    suspend fun recommendCrews(eventId: String, seasonId: String, crewCount: Int): RecommendCrewsResponse =
        client.post("/api/events/$eventId/seasons/$seasonId/crews/recommend", RecommendCrewsRequest(crewCount))

    // ── Crew proposals (web parity, GH #923) ──────────────────────────────

    suspend fun fetchCrewProposals(eventId: String, seasonId: String): CrewProposalsResponse =
        client.get("/api/events/$eventId/seasons/$seasonId/crew-proposals")

    suspend fun submitCrewProposal(eventId: String, seasonId: String, name: String, membershipIds: List<String>): CrewProposalResponse =
        client.post("/api/events/$eventId/seasons/$seasonId/crew-proposals", SubmitCrewProposalRequest(name, membershipIds))

    suspend fun submitCrewChange(eventId: String, seasonId: String, action: String, targetCrewId: String, membershipIds: List<String>): CrewProposalResponse =
        client.post("/api/events/$eventId/seasons/$seasonId/crew-proposals", SubmitCrewChangeRequest(action, targetCrewId, membershipIds))

    suspend fun decideCrewProposal(eventId: String, seasonId: String, proposalId: String, decision: String, rejectionReason: String? = null): CrewProposalResponse =
        client.patch("/api/events/$eventId/seasons/$seasonId/crew-proposals/$proposalId", CrewProposalDecisionRequest(decision, rejectionReason))

    suspend fun deleteCrew(eventId: String, seasonId: String, crewId: String): OkResponse =
        client.delete("/api/events/$eventId/seasons/$seasonId/crews/$crewId", null)

    suspend fun activateSeason(eventId: String, seasonId: String): OkResponse =
        client.patch("/api/events/$eventId/seasons/$seasonId", SeasonActionRequest("activate"))

    suspend fun completeSeason(eventId: String, seasonId: String): OkResponse =
        client.patch("/api/events/$eventId/seasons/$seasonId", SeasonActionRequest("complete"))

    suspend fun cancelSeason(eventId: String, seasonId: String, reason: String? = null): OkResponse =
        client.patch("/api/events/$eventId/seasons/$seasonId", CancelSeasonRequest("cancel", reason))

    suspend fun reopenSeason(eventId: String, seasonId: String): OkResponse =
        client.patch("/api/events/$eventId/seasons/$seasonId", SeasonActionRequest("reopen"))

    suspend fun updateSeasonDetails(eventId: String, seasonId: String, name: String, opensAt: String, closesAt: String): OkResponse =
        client.patch("/api/events/$eventId/seasons/$seasonId", UpdateSeasonRequest(name = name, registrationOpensAt = opensAt, registrationClosesAt = closesAt))

    suspend fun fetchSeasonCandidates(eventId: String, seasonId: String): SeasonCandidatesResponse =
        client.get("/api/events/$eventId/seasons/$seasonId/memberships/candidates")

    suspend fun bulkAddSeasonMembers(eventId: String, seasonId: String): OkResponse =
        client.post("/api/events/$eventId/seasons/$seasonId/memberships/bulk")

    suspend fun addSeasonMember(eventId: String, seasonId: String, eventPlayerId: String): OkResponse =
        client.post("/api/events/$eventId/seasons/$seasonId/memberships", AddSeasonMemberRequest(eventPlayerId))

    suspend fun removeSeasonMember(eventId: String, seasonId: String, membershipId: String): OkResponse =
        client.delete("/api/events/$eventId/seasons/$seasonId/memberships/$membershipId", null)

    // ── Players ───────────────────────────────────────────────────────────
    suspend fun addPlayer(
        eventId: String,
        name: String,
        linkToAccount: Boolean = true,
        email: String? = null,
        position: String? = null,
        idempotencyKey: String? = null,
    ): AddPlayerResponse {
        val body = AddPlayerRequest(name, linkToAccount, email, position)
        val headers = idempotencyKey?.let { mapOf("Idempotency-Key" to it) } ?: emptyMap()
        return client.postAllowGuest("/api/events/$eventId/players", body, headers)
    }

    /** Set or clear one roster row's position (#1448). Owner/admin only on the server. */
    suspend fun setPlayerPosition(eventId: String, name: String, position: String?): OkResponse =
        client.patch("/api/events/$eventId/players", SetPlayerPositionRequest(name, position))

    // Guest-capable like the add: a signed-out visitor takes back the anonymous row they added here, and the
    // server still refuses account-linked rows to anyone but themselves or the organizer (#2182).
    suspend fun removePlayer(eventId: String, playerId: String): RemovePlayerResponse =
        client.deleteAllowGuest("/api/events/$eventId/players", RemovePlayerRequest(playerId))

    suspend fun undoRemovePlayer(eventId: String, data: UndoData): OkResponse =
        client.postAllowGuest("/api/events/$eventId/undo-remove", data)

    suspend fun claimPlayer(eventId: String, playerId: String): OkResponse =
        client.post("/api/events/$eventId/claim-player", ClaimPlayerRequest(playerId))

    /** Counts a result share for the admin loop; the share itself never depends on it succeeding. */
    suspend fun recordResultShare(eventId: String): OkResponse =
        client.post("/api/events/$eventId/share")

    // ── Teams ─────────────────────────────────────────────────────────────
    suspend fun randomizeTeams(eventId: String, balanced: Boolean = false): OkResponse {
        val qs = if (balanced) "?balanced=true" else ""
        return client.post("/api/events/$eventId/randomize$qs")
    }

    suspend fun updateTeams(eventId: String, teamOnePlayerIds: List<String>, teamTwoPlayerIds: List<String>): OkResponse =
        client.patch("/api/events/$eventId/teams", UpdateTeamsRequest(teamOnePlayerIds, teamTwoPlayerIds))

    // ── Event editing ─────────────────────────────────────────────────────
    suspend fun updateTitle(eventId: String, title: String): OkResponse =
        client.put("/api/events/$eventId/title", TitleRequest(title))

    suspend fun updateLocation(eventId: String, location: String): OkResponse =
        client.put("/api/events/$eventId/location", LocationRequest(location))

    suspend fun updateDateTime(eventId: String, dateTime: String, timezone: String): OkResponse =
        client.put("/api/events/$eventId/datetime", DateTimeRequest(dateTime, timezone))

    suspend fun updateSport(eventId: String, sport: String): OkResponse =
        client.put("/api/events/$eventId/sport", SportRequest(sport))

    suspend fun updateVisibility(eventId: String, isPublic: Boolean): OkResponse =
        client.put("/api/events/$eventId/visibility", VisibilityRequest(isPublic))

    suspend fun updateElo(eventId: String, enabled: Boolean): OkResponse =
        client.put("/api/events/$eventId/elo", EloRequest(enabled))

    suspend fun updateCompetition(eventId: String, request: CompetitionRequest): CompetitionResponse =
        client.put("/api/events/$eventId/competition", request)

    suspend fun updateHideEloInTeams(eventId: String, hide: Boolean): OkResponse =
        client.put("/api/events/$eventId/hide-elo-in-teams", HideEloInTeamsRequest(hide))

    suspend fun updateSplitCosts(eventId: String, enabled: Boolean): OkResponse =
        client.put("/api/events/$eventId/split-costs", SplitCostsRequest(enabled))

    suspend fun updateReminderTiming(eventId: String, field: String, value: Boolean): OkResponse =
        client.put("/api/events/$eventId/reminder-timings", mapOf(field to value))

    /** ADR 0018: owner/admin only on the server; the :app surface is for recurring games. */
    suspend fun updateAutoConfirm(eventId: String, request: AutoConfirmRequest): AutoConfirmResponse =
        client.put("/api/events/$eventId/auto-confirm", request)

    suspend fun updateBalanced(eventId: String, balanced: Boolean): OkResponse =
        client.put("/api/events/$eventId/balanced", BalancedRequest(balanced))

    suspend fun updateShowCompetitiveData(eventId: String, enabled: Boolean): OkResponse =
        client.put("/api/events/$eventId/show-competitive-data", ShowCompetitiveDataRequest(enabled))

    suspend fun updateAllowManualRating(eventId: String, enabled: Boolean): OkResponse =
        client.put("/api/events/$eventId/manual-rating", ManualRatingRequest(enabled))

    suspend fun updateMvpEnabled(eventId: String, enabled: Boolean): OkResponse =
        client.put("/api/events/$eventId/mvp-enabled", MvpEnabledRequest(enabled))

    suspend fun updateMvpEloEnabled(eventId: String, enabled: Boolean): OkResponse =
        client.put("/api/events/$eventId/mvp-elo-enabled", MvpEloEnabledRequest(enabled))

    suspend fun updateDuration(eventId: String, minutes: Int): OkResponse =
        client.put("/api/events/$eventId/duration", DurationRequest(minutes))

    suspend fun updatePassword(eventId: String, password: String?): OkResponse =
        client.put("/api/events/$eventId/access", PasswordRequest(password))

    suspend fun archiveEvent(eventId: String): OkResponse =
        client.put("/api/events/$eventId/archive", ArchiveRequest(archive = true))

    suspend fun unarchiveEvent(eventId: String): OkResponse =
        client.put("/api/events/$eventId/archive", ArchiveRequest(archive = false))

    suspend fun verifyEventPassword(eventId: String, password: String): OkResponse =
        client.postAllowGuest("/api/events/$eventId/access/verify", PasswordVerifyRequest(password))

    suspend fun fetchLiveScore(eventId: String): LiveScore = client.getAllowGuest("/api/events/$eventId/live-score")
    suspend fun incrementLiveScore(eventId: String, side: String): LiveScore = client.post("/api/events/$eventId/live-score", LiveScoreRequest(side = side, delta = 1))
    suspend fun correctLiveScore(eventId: String, side: String, score: Int): LiveScore = client.post("/api/events/$eventId/live-score", LiveScoreRequest(side = side, score = score))

    // ── History / Score ───────────────────────────────────────────────────
    suspend fun updateScore(eventId: String, historyId: String, scoreOne: Int? = null, scoreTwo: Int? = null, scoreSets: List<SetScore>? = null): GameHistory {
        val body: Any = when {
            scoreSets != null -> ScoreRequest(scoreOne, scoreTwo, scoreSets)
            scoreOne != null && scoreTwo != null -> ScalarScoreRequest(scoreOne, scoreTwo)
            else -> ScoreRequest(scoreOne, scoreTwo, scoreSets)
        }
        return client.patch("/api/events/$eventId/history/$historyId", body)
    }

    suspend fun updateHistorySnapshot(eventId: String, historyId: String, paymentsSnapshot: List<SnapshotPaymentEntry>? = null, teamsSnapshot: List<SnapshotTeam>? = null): GameHistory =
        client.patch("/api/events/$eventId/history/$historyId", UpdateHistorySnapshotRequest(paymentsSnapshot, teamsSnapshot))

    /**
     * Save the PAST game's payment snapshot (owner/admin only, within the
     * 7-day editable window). Mirrors the web PostGameBanner save: the banner
     * settles the LAST game, whose payments live on the GameHistory entry —
     * not the live next-game EventCost.
     */
    suspend fun updateHistoryPayments(
        eventId: String,
        historyId: String,
        paymentsSnapshot: List<PaymentSnapshotEntry>,
    ): GameHistory =
        client.patch(
            "/api/events/$eventId/history/$historyId",
            HistoryPaymentsRequest(paymentsSnapshot),
        )

    // ── Public events ─────────────────────────────────────────────────────
    suspend fun fetchPublicEvents(cursor: String? = null): PaginatedPublicEvents {
        val qs = if (cursor != null) "?cursor=$cursor" else ""
        return client.get("/api/events/public$qs")
    }

    // ── Ratings ───────────────────────────────────────────────────────────
    suspend fun fetchRatings(eventId: String, cursor: String? = null): PaginatedRatings {
        val qs = if (cursor != null) "?cursor=$cursor&limit=50" else "?limit=50"
        return client.get("/api/events/$eventId/ratings$qs")
    }

    suspend fun setInitialRating(eventId: String, name: String, initialRating: Int): SetInitialRatingResponse =
        client.patch("/api/events/$eventId/ratings", SetInitialRatingRequest(name, initialRating))

    /**
     * The next "who's stronger?" pair. `candidate` is the post-add offer's
     * just-added player; the server only accepts it when this viewer can rank
     * that player and answers with the general queue otherwise.
     */
    suspend fun fetchKnowPlayerNext(eventId: String, candidate: String? = null): KnowPlayerNext {
        val qs = if (candidate.isNullOrBlank()) "" else "?candidate=${java.net.URLEncoder.encode(candidate, "UTF-8")}"
        return client.get("/api/events/$eventId/know-player$qs")
    }

    suspend fun postKnowPlayerVote(
        eventId: String,
        candidateName: String,
        anchorName: String,
        choice: String,
    ): KnowPlayerVoteResponse =
        client.post(
            "/api/events/$eventId/know-player",
            KnowPlayerVoteRequest(candidateName, anchorName, choice),
        )

    suspend fun postKnowPlayerReset(eventId: String, candidateName: String): OkResponse =
        client.post("/api/events/$eventId/know-player/reset", KnowPlayerResetRequest(candidateName))

    suspend fun purgePlayer(eventId: String, name: String): OkResponse =
        client.delete("/api/events/$eventId/purge-player", PurgePlayerRequest(name))

    // ── Payments ──────────────────────────────────────────────────────────
    suspend fun fetchPayments(eventId: String): PaymentsResponse =
        client.get("/api/events/$eventId/payments")

    suspend fun fetchSettlement(eventId: String): SettlementSummary =
        client.get("/api/events/$eventId/payments/settlement")

    suspend fun settleShare(eventId: String, gameId: String, eventPlayerId: String): OkResponse =
        client.put("/api/events/$eventId/payments/settlement", SettlementActionRequest(gameId, eventPlayerId))

    suspend fun unsettleShare(eventId: String, gameId: String, eventPlayerId: String): OkResponse =
        client.delete("/api/events/$eventId/payments/settlement", SettlementActionRequest(gameId, eventPlayerId))

    suspend fun settleAll(eventId: String, gameId: String): OkResponse =
        client.put("/api/events/$eventId/payments/settlement/bulk", SettlementBulkRequest(gameId))

    // ── #1236: Payer check-in quick actions ─────────────────────────────────
    /** "Everyone paid" — the payer settles every unpaid share of the game. */
    suspend fun payerMarkAllPaid(eventId: String, gameId: String): OkResponse =
        client.post("/api/events/$eventId/payments/payer-check-in/mark-all-paid", SettlementBulkRequest(gameId))

    /** "Ask again in 24h" — suppress the next check-in ask for 24h. */
    suspend fun payerSnoozeCheckIn(eventId: String, gameId: String): OkResponse =
        client.post("/api/events/$eventId/payments/payer-check-in/snooze", SettlementBulkRequest(gameId))

    suspend fun selfReportSent(eventId: String, gameId: String, eventPlayerId: String): OkResponse =
        client.post("/api/events/$eventId/payments/settlement/self-report", SettlementActionRequest(gameId, eventPlayerId))

    // ── Payer control (ADR 0055) ───────────────────────────────────────────
    /** Who is collecting for the current Game, and what the viewer may do. */
    suspend fun fetchPayer(eventId: String): PayerState =
        client.get("/api/events/$eventId/payments/payer")

    /** Any active roster player may take the role for the current Game. */
    suspend fun claimPayer(eventId: String, gameId: String? = null): OkResponse =
        client.post("/api/events/$eventId/payments/payer/claim", PayerGameRequest(gameId))

    /** The Payer withdraws for one Game, leaving the role Vacant. */
    suspend fun standDownPayer(eventId: String, gameId: String? = null): OkResponse =
        client.post("/api/events/$eventId/payments/payer/stand-down", PayerGameRequest(gameId))

    /** Owner/admin sets the current Game's payment mode and payer. */
    suspend fun setPaymentConfig(eventId: String, request: PaymentConfigRequest): OkResponse =
        client.patch("/api/events/$eventId/payments/config", request)

    suspend fun updatePaymentStatus(eventId: String, playerName: String, status: String): OkResponse =
        client.put("/api/events/$eventId/payments", PaymentUpdateRequest(playerName, status))

    /** Self-report: mark own payment as sent (pending → sent). */
    suspend fun markPaymentSent(eventId: String, playerName: String): OkResponse =
        client.put("/api/events/$eventId/payments", PaymentUpdateRequest(playerName, "sent"))

    /** Bulk mark all pending/sent as paid (owner/admin only). */
    suspend fun bulkMarkAllPaid(eventId: String): OkResponse =
        client.put("/api/events/$eventId/payments/bulk")

    // ── Balance / Payment Nudge ───────────────────────────────────────────
    suspend fun fetchBalance(eventId: String): BalanceResponse =
        client.getAllowGuest("/api/events/$eventId/balance")

    // ── Attendance ────────────────────────────────────────────────────────
    suspend fun fetchAttendance(eventId: String): AttendanceResult =
        client.get("/api/events/$eventId/attendance")

    /** Global co-play list: registered users the caller played with on any event. */
    suspend fun fetchCoPlayers(): CoPlayersResponse =
        client.get("/api/me/co-players")

    /** Submit RSVP (yes/no/maybe) from a notification quick action */
    suspend fun submitRsvp(eventId: String, status: String): OkResponse =
        client.post("/api/events/$eventId/rsvp", RsvpSubmitRequest(status))

    /** The signed-in viewer's own answer for this game (`yes`, `no`, `maybe`), or null when they have not answered. */
    suspend fun fetchMyRsvp(eventId: String): RsvpStatusResponse =
        client.getAllowGuest("/api/events/$eventId/rsvp")

    /** Leave the event: archives the Player row, sets RSVP "no" and unfollows */
    suspend fun leaveEvent(eventId: String): OkResponse =
        client.post("/api/events/$eventId/leave")

    /** Quick join from a notification action — equivalent to addPlayer with linkToAccount=true and user's own name */
    suspend fun quickJoin(eventId: String): AddPlayerResponse {
        val profile = fetchUserInfo()
        return addPlayer(eventId, profile.name, linkToAccount = true)
    }

    // ── Event log ─────────────────────────────────────────────────────────
    suspend fun fetchEventLog(eventId: String, cursor: String? = null): PaginatedLog {
        val qs = if (cursor != null) "?cursor=$cursor" else ""
        return client.get("/api/events/$eventId/log$qs")
    }

    // ── User profiles ─────────────────────────────────────────────────────
    suspend fun fetchUserProfile(userId: String): UserProfileResponse =
        client.get("/api/users/$userId")

    suspend fun fetchUserStats(userId: String): PlayerStats =
        client.get("/api/users/$userId/stats")

    // ── Ownership ─────────────────────────────────────────────────────────
    suspend fun claimOwnership(eventId: String): OkResponse =
        client.post("/api/events/$eventId/claim")

    suspend fun relinquishOwnership(eventId: String): OkResponse =
        client.delete("/api/events/$eventId/claim")

    suspend fun transferOwnership(eventId: String, targetUserId: String): OkResponse =
        client.post("/api/events/$eventId/transfer", TransferRequest(targetUserId))

    // ── Profile ───────────────────────────────────────────────────────────
    suspend fun updateProfile(name: String): UserProfile =
        client.put("/api/me/profile", UpdateProfileRequest(name))

    suspend fun updateProfilePhoto(image: String): ProfilePhotoResponse =
        client.post("/api/me/photo", UpdateProfilePhotoRequest(image))

    suspend fun removeProfilePhoto(): ProfilePhotoResponse =
        client.delete("/api/me/photo")

    // ── Stakes preview ────────────────────────────────────────────────────
    suspend fun fetchStakesPreview(eventId: String, teamOne: List<String>, teamTwo: List<String>): StakesPreviewResponse =
        client.post("/api/events/$eventId/stakes-preview", StakesPreviewRequest(teamOne, teamTwo))

    // ── Team names ────────────────────────────────────────────────────────
    suspend fun updateTeamNames(eventId: String, teamOneName: String, teamTwoName: String): OkResponse =
        client.put("/api/events/$eventId/team-names", TeamNamesRequest(teamOneName, teamTwoName))

    // ── Reorder players ───────────────────────────────────────────────────
    suspend fun reorderPlayers(eventId: String, playerIds: List<String>): OkResponse =
        client.put("/api/events/$eventId/reorder-players", ReorderPlayersRequest(playerIds))

    /** Back to sign-up order. The server may also clear teams that held bench players. */
    suspend fun resetPlayerOrder(eventId: String): OkResponse =
        client.post("/api/events/$eventId/reset-player-order")

    // ── Ratings recalculate ───────────────────────────────────────────────
    suspend fun recalculateRatings(eventId: String): OkResponse =
        client.post("/api/events/$eventId/ratings/recalculate")

    // ── Cost ──────────────────────────────────────────────────────────────
    suspend fun fetchEventCost(eventId: String): EventCost? = try {
        client.getAllowGuest("/api/events/$eventId/cost")
    } catch (e: Exception) {
        null
    }

    /** #1171 quick-add: seed the total cost right after the event is created. */
    suspend fun setEventCost(eventId: String, totalAmount: Double, currency: String): EventCost =
        client.put("/api/events/$eventId/cost", SetEventCostRequest(totalAmount, currency))

    // ── Cost override ─────────────────────────────────────────────────────
    suspend fun setCostOverride(eventId: String, playerName: String, amount: Double): OkResponse =
        client.put("/api/events/$eventId/cost/override", CostOverrideRequest(playerName, amount))

    // ── Location with coords ──────────────────────────────────────────────
    suspend fun updateLocationWithCoords(eventId: String, location: String, latitude: Double, longitude: Double): OkResponse =
        client.put("/api/events/$eventId/location", LocationWithCoordsRequest(location, latitude, longitude))

    // ── Recurrence (post-game "same again next week?") ────────────────────
    suspend fun setRecurrence(eventId: String, isRecurring: Boolean, freq: String? = null, interval: Int = 1): RecurrenceResponse =
        client.put("/api/events/$eventId/recurrence", RecurrenceRequest(isRecurring, freq, interval))

    // ── Places (location autocomplete + reverse geocode) ──────────────────
    suspend fun searchPlaces(query: String, latitude: Double? = null, longitude: Double? = null): PlaceSearchResponse {
        val q = java.net.URLEncoder.encode(query, "UTF-8")
        val bias = if (latitude != null && longitude != null) "&lat=$latitude&lng=$longitude" else ""
        return client.get("/api/places?q=$q$bias")
    }

    suspend fun reversePlace(latitude: Double, longitude: Double): PlaceReverseResponse =
        client.get("/api/places?lat=$latitude&lng=$longitude")

    // ── Usual venues (create-game location defaults) ──────────────────────
    suspend fun fetchMyLocations(): MyLocationsResponse = client.get("/api/me/locations")

    // ── Share URL ─────────────────────────────────────────────────────────
    fun getShareUrl(eventId: String): String =
        "${client.serverUrl}/events/$eventId"

    // ── MVP Voting ────────────────────────────────────────────────────────
    suspend fun castMvpVote(eventId: String, historyId: String, votedForPlayerId: String): MvpVoteResponse =
        client.post("/api/events/$eventId/history/$historyId/mvp-vote", MvpVoteRequest(votedForPlayerId))

    suspend fun fetchMvp(eventId: String, historyId: String): MvpResponse =
        client.get("/api/events/$eventId/history/$historyId/mvp")

    // ── Match Events (post-game goals & assists) ──────────────────────────
    suspend fun fetchMatchEvents(eventId: String, historyId: String): MatchEventsResponse =
        client.get("/api/events/$eventId/history/$historyId/match-events")

    suspend fun addMatchEvent(eventId: String, historyId: String, body: MatchEventRequest): MatchEventResponse =
        client.post("/api/events/$eventId/history/$historyId/match-events", body)

    suspend fun fetchMatchStats(eventId: String): MatchStatsResponse =
        client.get("/api/events/$eventId/match-stats")

    // ── Follow ────────────────────────────────────────────────────────────
    suspend fun getFollowState(eventId: String): FollowStateResponse =
        client.getAllowGuest("/api/events/$eventId/follow")

    suspend fun followEvent(eventId: String): FollowStateResponse =
        client.post("/api/events/$eventId/follow")

    suspend fun unfollowEvent(eventId: String): FollowStateResponse =
        client.delete("/api/events/$eventId/follow")

    suspend fun updateFollowPreferences(eventId: String, overrides: FollowOverridesRequest): FollowStateResponse =
        client.put("/api/events/$eventId/follow", overrides)

    /** ADR 0025: reversible per-event invite opt-out for the caller's EventPlayer. */
    suspend fun setInvitationOptOut(eventId: String, optOut: Boolean): InvitationOptOutResponse =
        client.post("/api/events/$eventId/invitation-opt-out", InvitationOptOutRequest(optOut))

    // ── Invites (ADR 0025) ───────────────────────────────────────────────
    suspend fun fetchInvite(token: String): InviteLookupResponse =
        client.get("/api/invite/$token")

    suspend fun respondToInvite(token: String, action: String, asGuest: Boolean = false): InviteActionResponse =
        client.post("/api/invite/$token", InviteActionRequest(action, asGuest))

    suspend fun fetchEventSuggestions(eventId: String): SuggestionsResponse =
        client.get("/api/events/$eventId/suggestions")

    /** deliver=false → share-a-link flow: token created silently, no notification. */
    suspend fun sendInvite(eventId: String, userId: String, deliver: Boolean = true): InviteCreateResponse =
        client.post("/api/events/$eventId/invites", InviteCreateRequest(userId, deliver))

    /** Guest link invite for an anonymous player (no account) — always silent. */
    suspend fun sendGuestInvite(eventId: String, name: String): InviteCreateResponse =
        client.post("/api/events/$eventId/invites", GuestInviteCreateRequest(name))

    suspend fun resendInvite(eventId: String, inviteId: String): InviteResendResponse =
        client.patch("/api/events/$eventId/invites", InviteResendRequest(inviteId))

    suspend fun retractInvite(eventId: String, inviteId: String): OkResponse =
        client.delete("/api/events/$eventId/invites", InviteRetractRequest(inviteId))

    // ── Linked sign-in methods (ADR 0040) ──────────────────────────────────
    suspend fun fetchCredentials(): CredentialsResponse = client.get("/api/me/credentials")

    suspend fun unlinkCredential(credentialId: String): OkResponse =
        client.delete("/api/me/credentials", UnlinkCredentialRequest(credentialId))

    suspend fun fetchPendingMerge(): PendingMergeResponse =
        client.get("/api/me/credentials/pending-merge")

    suspend fun confirmMerge(): OkResponse =
        client.post("/api/me/credentials/merge", ConfirmMergeRequest())
}

// ── Request bodies ────────────────────────────────────────────────────────────

@Serializable
data class CreateEventRequest(
    val title: String,
    val location: String? = null,
    val dateTime: String,
    val timezone: String? = null,
    val maxPlayers: Int? = null,
    val sport: String? = null,
    val teamOneName: String? = null,
    val teamTwoName: String? = null,
    val isRecurring: Boolean = false,
    val recurrenceFreq: String? = null,
    val recurrenceInterval: Int? = null,
    // #1166/#1171: quick-add games stay unlisted (false); full create leaves it
    // null so the server applies its signed-in default.
    val isPublic: Boolean? = null,
    // Explicit pin from the map picker; when set the server skips geocoding.
    val latitude: Double? = null,
    val longitude: Double? = null,
)

@Serializable data class AddPlayerRequest(val name: String, val linkToAccount: Boolean = true, val email: String? = null, val position: String? = null)
@Serializable data class SetPlayerPositionRequest(val name: String, val position: String?)
@Serializable data class RemovePlayerRequest(val playerId: String)
@Serializable data class ClaimPlayerRequest(val playerId: String)
@Serializable data class TitleRequest(val title: String)
@Serializable data class LocationRequest(val location: String)
@Serializable data class DateTimeRequest(val dateTime: String, val timezone: String)
@Serializable data class SportRequest(val sport: String)
@Serializable data class VisibilityRequest(val isPublic: Boolean)
@Serializable data class SetInitialRatingRequest(val name: String, val initialRating: Int)
@Serializable data class PurgePlayerRequest(val name: String)
@Serializable data class EloRequest(val eloEnabled: Boolean)
@Serializable data class CompetitionRequest(
    val enabled: Boolean? = null,
    val rankDecayEnabled: Boolean? = null,
    val inactiveRankBehavior: String? = null,
)
@Serializable data class CompetitionResponse(
    val eloEnabled: Boolean = false,
    val rankEnabled: Boolean = true,
    val rankDecayEnabled: Boolean = false,
    val inactiveRankBehavior: String = "freeze",
    val balanced: Boolean = false,
    val hideEloInTeams: Boolean = false,
    val mvpEloEnabled: Boolean = true,
)
/** ADR 0018: each PUT carries exactly one field — a nullable request would send
 * `"autoConfirmThreshold": null` and the route would 400 it. Typed so the write
 * seam cannot accept an arbitrary body the serializer cannot resolve. */
sealed interface AutoConfirmRequest
@Serializable data class AutoConfirmEnabledRequest(val autoConfirmEnabled: Boolean) : AutoConfirmRequest
@Serializable data class AutoConfirmThresholdRequest(val autoConfirmThreshold: Int) : AutoConfirmRequest
@Serializable data class AutoConfirmResponse(
    val autoConfirmEnabled: Boolean = false,
    val autoConfirmThreshold: Int = OrganizerAutomation.AUTO_CONFIRM_DEFAULT,
)
@Serializable data class HideEloInTeamsRequest(val hideEloInTeams: Boolean)
@Serializable data class SplitCostsRequest(val splitCostsEnabled: Boolean)
@Serializable data class BalancedRequest(val balanced: Boolean)
@Serializable data class ShowCompetitiveDataRequest(val showCompetitiveData: Boolean)
@Serializable data class ManualRatingRequest(val allowManualRating: Boolean)
@Serializable data class MvpEnabledRequest(val mvpEnabled: Boolean)
@Serializable data class MvpEloEnabledRequest(val mvpEloEnabled: Boolean)
@Serializable data class DurationRequest(val durationMinutes: Int)
@Serializable data class PasswordRequest(val password: String?)
@Serializable data class PasswordVerifyRequest(val password: String)
@Serializable data class LiveScoreRequest(val side: String, val delta: Int? = null, val score: Int? = null)
@Serializable data class ScoreRequest(val scoreOne: Int? = null, val scoreTwo: Int? = null, val scoreSets: List<SetScore>? = null)
@Serializable data class ScalarScoreRequest(val scoreOne: Int, val scoreTwo: Int)
@Serializable data class HistoryPaymentsRequest(val paymentsSnapshot: List<PaymentSnapshotEntry>)
@Serializable data class PaymentUpdateRequest(val playerName: String, val status: String)
@Serializable data class SnapshotPaymentEntry(val name: String, val status: String, val amount: Double? = null)
@Serializable data class SnapshotTeamPlayer(val name: String, val order: Int = 0)
@Serializable data class SnapshotTeam(val team: String, val players: List<SnapshotTeamPlayer> = emptyList())
@Serializable data class UpdateHistorySnapshotRequest(
    val paymentsSnapshot: List<SnapshotPaymentEntry>? = null,
    val teamsSnapshot: List<SnapshotTeam>? = null,
)
@Serializable data class UpdateTeamsRequest(val teamOnePlayerIds: List<String>, val teamTwoPlayerIds: List<String>)
@Serializable data class TransferRequest(val targetUserId: String)
@Serializable data class UpdateProfileRequest(val name: String)
@Serializable data class UpdateProfilePhotoRequest(val image: String)
@Serializable data class ProfilePhotoResponse(val ok: Boolean = false, val image: String? = null)
@Serializable data class TeamNamesRequest(val teamOneName: String, val teamTwoName: String)
@Serializable data class ReorderPlayersRequest(val playerIds: List<String>)
@Serializable data class CostOverrideRequest(val playerName: String, val amount: Double)
@Serializable data class SetEventCostRequest(val totalAmount: Double, val currency: String)
@Serializable data class LocationWithCoordsRequest(val location: String, val latitude: Double, val longitude: Double)
@Serializable data class RecurrenceRequest(val isRecurring: Boolean, val recurrenceFreq: String? = null, val recurrenceInterval: Int = 1)
@Serializable data class RecurrenceResponse(val isRecurring: Boolean = false, val recurrenceRule: String? = null, val nextResetAt: String? = null)
@Serializable data class PlaceSuggestion(val label: String = "", val name: String = "", val latitude: Double = 0.0, val longitude: Double = 0.0, val isSport: Boolean = false)
@Serializable data class PlaceSearchResponse(val suggestions: List<PlaceSuggestion> = emptyList())
@Serializable data class PlaceReverseResponse(val name: String? = null)
@Serializable data class UsualLocation(val location: String = "", val latitude: Double? = null, val longitude: Double? = null, val count: Int = 0)
@Serializable data class MyLocationsResponse(val locations: List<UsualLocation> = emptyList())

@Serializable
data class FollowOverridesRequest(
    val mutePlayerActivity: Boolean? = null,
    val muteReminders: Boolean? = null,
    val mutePostGame: Boolean? = null,
    val muteEventDetails: Boolean? = null,
)

@Serializable data class InvitationOptOutRequest(val optOut: Boolean)
@Serializable data class InvitationOptOutResponse(val ok: Boolean = false, val optedOut: Boolean = false)

@Serializable data class RsvpSubmitRequest(val status: String)
@Serializable data class RsvpStatusResponse(val status: String? = null)
