package dev.convocados.ui.fixture

import dev.convocados.data.api.AttendanceRecord
import dev.convocados.data.api.AttendanceResult
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.CrewProposalsResponse
import dev.convocados.data.api.EventDetail
import dev.convocados.data.api.EventLogEntry
import dev.convocados.data.api.GameHistory
import dev.convocados.data.api.InviteGame
import dev.convocados.data.api.InviteLookupResponse
import dev.convocados.data.api.MatchEventsResponse
import dev.convocados.data.api.NotificationPrefs
import dev.convocados.data.api.PaginatedHistory
import dev.convocados.data.api.PaginatedLog
import dev.convocados.data.api.PaginatedPublicEvents
import dev.convocados.data.api.PaginatedRatings
import dev.convocados.data.api.PlayerRating
import dev.convocados.data.api.PublicEvent
import dev.convocados.data.api.SeasonDetail
import dev.convocados.data.api.SeasonDetailResponse
import dev.convocados.data.api.SeasonRankPayload
import dev.convocados.data.api.SeasonSummary
import dev.convocados.data.api.SeasonsResponse
import dev.convocados.data.api.SettlementGame
import dev.convocados.data.api.SettlementPerson
import dev.convocados.data.api.SettlementRow
import dev.convocados.data.api.SettlementSummary
import dev.convocados.data.api.UserProfileResponse
import dev.convocados.data.api.UserPublicProfile
import io.mockk.coEvery
import io.mockk.mockk

internal class ProductionReviewData(event: EventDetail) {
    val publicGames = listOf(
        PublicEvent("seven", "Friday seven-a-side", "Campo Central", sport = "football-7v7",
            dateTime = "2030-12-13T20:06:00Z", maxPlayers = 14, playerCount = 13, spotsLeft = 1),
        PublicEvent("padel", "Sunday morning padel", "Clube Norte", sport = "padel",
            dateTime = "2030-12-15T09:30:00Z", maxPlayers = 4, playerCount = 2, spotsLeft = 2),
        PublicEvent("rematch", "The Rematch Nobody Asked For", "Campo da Constituição", sport = "football-5v5",
            dateTime = "2030-12-15T18:00:00Z", maxPlayers = 10, playerCount = 10, spotsLeft = 0),
    )
    val history = GameHistory(
        id = "review-history",
        dateTime = "2030-12-03T18:30:00Z",
        scoreOne = 5,
        scoreTwo = 3,
        teamOneName = "Lions",
        teamTwoName = "Tigers",
    )
    val season = SeasonDetail(
        id = "winter",
        name = "Winter League",
        registrationOpensAt = "2030-12-01T10:00:00Z",
        registrationClosesAt = "2031-02-01T10:00:00Z",
        registrationOpen = true,
    )

    val api = mockk<ConvocadosApi> {
        val user = FixtureData.user
        coEvery { fetchUserInfo() } returns user
        coEvery { fetchEvent(event.id) } returns event
        coEvery { fetchPublicEvents() } returns PaginatedPublicEvents(publicGames)
        coEvery { fetchNotificationPrefs() } returns NotificationPrefs(weeklySummaryEmail = false)
        coEvery { fetchAttendance(event.id) } returns AttendanceResult(
            listOf(
                AttendanceRecord("Marta Silva", 10, 12, 0.83, 4),
                AttendanceRecord("João Costa", 8, 12, 0.67, 1),
                AttendanceRecord("Sam Taylor", 4, 12, 0.33, 0),
            ),
            totalGames = 12,
        )
        coEvery { fetchEventLog(event.id) } returns PaginatedLog(
            listOf(
                EventLogEntry("first", "score_updated", "Marta Silva", createdAt = history.dateTime),
                EventLogEntry("second", "player_added", "João Costa", createdAt = history.dateTime),
            ),
        )
        coEvery { fetchHistory(event.id) } returns PaginatedHistory(listOf(history))
        coEvery { fetchHistoryDetail(event.id, history.id) } returns history
        coEvery { fetchMatchEvents(event.id, history.id) } returns MatchEventsResponse()
        coEvery { fetchInvite("review-invite") } returns InviteLookupResponse(
            valid = true, status = "pending", isInvitee = true, authenticated = true,
            inviteeName = user.name, invitedByName = "Marta Silva",
            game = InviteGame(event.id, event.title, event.location, event.dateTime, event.maxPlayers),
        )
        coEvery { fetchSettlement(event.id) } returns SettlementSummary(
            games = listOf(
                SettlementGame(history.id, history.dateTime, payerName = "Marta Silva", total = 10.0,
                    debtorCount = 2, debtorNames = listOf("João Costa", "Sam Taylor"),
                    rows = listOf(SettlementRow("p3", "João Costa", 5.0), SettlementRow("p4", "Sam Taylor", 5.0, "sent"))),
            ),
            people = listOf(SettlementPerson("Marta Silva", isPlayer = true, isPayer = true, owedToAmount = 10.0)),
            viewerRole = "owner",
        )
        coEvery { fetchRatings(event.id) } returns PaginatedRatings(
            listOf(PlayerRating("marta", "Marta Silva", 1247, gamesPlayed = 10), PlayerRating("joao", "João Costa", 1160, gamesPlayed = 8)),
        )
        coEvery { fetchSeasons(event.id) } returns SeasonsResponse(listOf(SeasonSummary(season.id, season.name, season.status)), canManage = true)
        coEvery { fetchSeasonDetail(event.id, season.id) } returns SeasonDetailResponse(season)
        coEvery { fetchSeasonRank(event.id, season.id) } returns SeasonRankPayload()
        coEvery { fetchCrewProposals(event.id, season.id) } returns CrewProposalsResponse()
        coEvery { fetchUserProfile(user.id) } returns UserProfileResponse(UserPublicProfile(user.id, user.name))
        coEvery { fetchUserStats(user.id) } returns FixtureData.stats
    }
}
