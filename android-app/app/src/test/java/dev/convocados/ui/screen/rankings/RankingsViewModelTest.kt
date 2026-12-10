package dev.convocados.ui.screen.rankings

import app.cash.turbine.test
import dev.convocados.data.api.*
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RankingsViewModelTest {
    private val api = mockk<ConvocadosApi>()
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        coEvery { api.fetchUserInfo() } returns UserProfile("u1", "Test", "test@test.com")
    }

    @After
    fun tearDown() { Dispatchers.resetMain() }

    @Test
    fun `load fetches event and ratings`() = runTest {
        val event = EventDetail(id = "e1", title = "Game", dateTime = "2024-01-01T10:00:00Z", maxPlayers = 10)
        val ratings = listOf(PlayerRating("r1", "Player1", 1200, null, 5, 3, 1, 1))
        coEvery { api.fetchEvent("e1") } returns event
        coEvery { api.fetchRatings("e1", null) } returns PaginatedRatings(data = ratings)

        val vm = RankingsViewModel(api)
        advanceUntilIdle()

        vm.load("e1")
        advanceUntilIdle()

        assertEquals(ratings, vm.ratings.value)
        assertEquals(event, vm.event.value)
        assertEquals(false, vm.loading.value)
    }

    @Test
    fun `recalculate calls api and reloads`() = runTest {
        val event = EventDetail(id = "e1", title = "Game", dateTime = "2024-01-01T10:00:00Z", maxPlayers = 10)
        val ratings = listOf(PlayerRating("r1", "Player1", 1200, null, 5, 3, 1, 1))
        coEvery { api.fetchEvent("e1") } returns event
        coEvery { api.fetchRatings("e1", null) } returns PaginatedRatings(data = ratings)
        coEvery { api.recalculateRatings("e1") } returns OkResponse()

        val vm = RankingsViewModel(api)
        advanceUntilIdle()

        vm.load("e1")
        advanceUntilIdle()

        vm.recalculate("e1")
        advanceUntilIdle()

        coVerify { api.recalculateRatings("e1") }
        // load is called again after recalculate
        coVerify(atLeast = 2) { api.fetchRatings("e1", null) }
    }

    @Test
    fun `know player load and answer advances to the server next pair`() = runTest {
        val first = KnowPlayerNext(done = false, candidateName = "Jay", anchorName = "Carol", informativeVotes = 1, votesNeeded = 5)
        coEvery { api.fetchKnowPlayerNext("e1") } returns first
        coEvery { api.postKnowPlayerVote("e1", "Jay", "Carol", "candidate") } returns
            KnowPlayerVoteResponse(ok = true, next = KnowPlayerNext(done = true))
        coEvery { api.fetchEvent("e1") } returns EventDetail(id = "e1", title = "Game", dateTime = "2024-01-01T10:00:00Z", maxPlayers = 10)
        coEvery { api.fetchRatings("e1", null) } returns PaginatedRatings(data = emptyList())
        coEvery { api.fetchSeasons("e1") } returns SeasonsResponse(seasons = emptyList())

        val vm = RankingsViewModel(api)
        advanceUntilIdle()

        vm.loadKnowPlayer("e1")
        advanceUntilIdle()
        assertEquals(first, vm.knowNext.value)

        vm.answerKnowPlayer("e1", "candidate")
        advanceUntilIdle()

        assertEquals(true, vm.knowNext.value?.done)
        assertEquals(false, vm.knowBusy.value)
        coVerify { api.postKnowPlayerVote("e1", "Jay", "Carol", "candidate") }
    }

    @Test
    fun `reset know player calls api and reloads`() = runTest {
        val event = EventDetail(id = "e1", title = "Game", dateTime = "2024-01-01T10:00:00Z", maxPlayers = 10)
        coEvery { api.fetchEvent("e1") } returns event
        coEvery { api.fetchRatings("e1", null) } returns PaginatedRatings(data = emptyList())
        coEvery { api.fetchSeasons("e1") } returns SeasonsResponse(seasons = emptyList())
        coEvery { api.postKnowPlayerReset("e1", "Jay") } returns OkResponse()

        val vm = RankingsViewModel(api)
        advanceUntilIdle()
        vm.load("e1")
        advanceUntilIdle()

        vm.resetKnowPlayer("e1", "Jay")
        advanceUntilIdle()

        coVerify { api.postKnowPlayerReset("e1", "Jay") }
        coVerify(atLeast = 2) { api.fetchRatings("e1", null) }
    }

    private fun stubSeason(rank: SeasonRankPayload, board: LeaderboardPayload) {
        val event = EventDetail(id = "e1", title = "Game", dateTime = "2024-01-01T10:00:00Z", maxPlayers = 10)
        coEvery { api.fetchEvent("e1") } returns event
        coEvery { api.fetchRatings("e1", null) } returns PaginatedRatings(data = emptyList())
        coEvery { api.fetchSeasons("e1") } returns SeasonsResponse(seasons = listOf(SeasonSummary(id = "s1", name = "Spring", status = "active")))
        coEvery { api.fetchSeasonRank("e1", "s1") } returns rank
        coEvery { api.fetchLeaderboard("e1", "s1") } returns board
    }

    @Test
    fun `load fetches the season rank and the leaderboard of the active season`() = runTest {
        val rank = SeasonRankPayload(seasonId = "s1", players = listOf(SeasonRankPlayer(name = "Ana", display = 3.0, place = 1)))
        val board = LeaderboardPayload(players = listOf(LeaderboardPlayer(rank = 1, name = "Ana", points = 3.0, played = 1, wins = 1)))
        stubSeason(rank, board)

        val vm = RankingsViewModel(api)
        advanceUntilIdle()
        vm.load("e1")
        advanceUntilIdle()

        assertEquals(rank, vm.seasonRank.value)
        assertEquals(board, vm.seasonLeaderboard.value)
        coVerify { api.fetchLeaderboard("e1", "s1") }
    }

    @Test
    fun `the 15 second refresh refetches only the season table, without the spinner or the ratings`() = runTest {
        val first = SeasonRankPayload(seasonId = "s1", players = listOf(SeasonRankPlayer(name = "Ana", display = 3.0, place = 1)))
        stubSeason(first, LeaderboardPayload(players = listOf(LeaderboardPlayer(rank = 1, name = "Ana", points = 3.0))))
        val vm = RankingsViewModel(api)
        advanceUntilIdle()
        vm.load("e1")
        advanceUntilIdle()

        val next = first.copy(players = listOf(SeasonRankPlayer(name = "Ana", display = 4.0, place = 1)))
        val nextBoard = LeaderboardPayload(players = listOf(LeaderboardPlayer(rank = 1, name = "Ana", points = 4.0)))
        coEvery { api.fetchSeasonRank("e1", "s1") } returns next
        coEvery { api.fetchLeaderboard("e1", "s1") } returns nextBoard

        vm.refreshSeasonTable("e1")
        advanceUntilIdle()

        assertEquals(next, vm.seasonRank.value)
        assertEquals(nextBoard, vm.seasonLeaderboard.value)
        assertEquals(false, vm.loading.value)
        // The lifetime ratings and the season list are not asked for again by a refresh tick.
        coVerify(exactly = 1) { api.fetchRatings("e1", null) }
        coVerify(exactly = 1) { api.fetchSeasons("e1") }
    }

    @Test
    fun `a failed refresh keeps the last good season table`() = runTest {
        val first = SeasonRankPayload(seasonId = "s1", players = listOf(SeasonRankPlayer(name = "Ana", display = 3.0, place = 1)))
        val board = LeaderboardPayload(players = listOf(LeaderboardPlayer(rank = 1, name = "Ana", points = 3.0)))
        stubSeason(first, board)
        val vm = RankingsViewModel(api)
        advanceUntilIdle()
        vm.load("e1")
        advanceUntilIdle()

        coEvery { api.fetchSeasonRank("e1", "s1") } throws RuntimeException("offline")
        coEvery { api.fetchLeaderboard("e1", "s1") } throws RuntimeException("offline")
        vm.refreshSeasonTable("e1")
        advanceUntilIdle()

        assertEquals(first, vm.seasonRank.value)
        assertEquals(board, vm.seasonLeaderboard.value)
        assertNull(vm.message.value)
    }

    @Test
    fun `refreshing before any season is known does nothing`() = runTest {
        val vm = RankingsViewModel(api)
        advanceUntilIdle()
        vm.refreshSeasonTable("e1")
        advanceUntilIdle()
        coVerify(exactly = 0) { api.fetchLeaderboard(any(), any()) }
    }
}
