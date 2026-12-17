package dev.convocados.wear.ui.screen.recap

import dev.convocados.wear.data.api.PostGameStatus
import dev.convocados.wear.data.api.SeasonRankMovement
import dev.convocados.wear.data.api.SetScore
import dev.convocados.wear.data.api.WearApiClient
import dev.convocados.wear.data.auth.WearTokenStore
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.data.local.entity.WearHistoryEntity
import dev.convocados.wear.data.repository.WearGameRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class RecapViewModelTest {

    private val repository = mockk<WearGameRepository>(relaxed = true)
    private val client = mockk<WearApiClient>(relaxed = true)
    private val tokenStore = mockk<WearTokenStore>(relaxed = true)
    private val dispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(dispatcher)
        every { tokenStore.getServerUrl() } returns "https://x.dev/"
        coEvery { repository.getGame("e1") } returns game()
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.getLatestHistory("e1") } returns history(5, 3)
        coEvery { client.getPostGameStatus("e1") } returns status()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel() = RecapViewModel(repository, client, tokenStore)

    private fun game(sport: String = "futsal") = WearGameEntity(
        id = "e1",
        title = "Friday Futsal",
        location = "Local court",
        dateTime = "2026-08-28T10:15:00Z",
        sport = sport,
        maxPlayers = 10,
        playerCount = 8,
        teamOneName = "Northside",
        teamTwoName = "Riverside",
        isRecurring = false,
        type = "owned",
    )

    private fun history(one: Int?, two: Int?, sets: String? = null) = WearHistoryEntity(
        id = "h1",
        eventId = "e1",
        dateTime = "2026-08-28T10:15:00Z",
        scoreOne = one,
        scoreTwo = two,
        teamOneName = "Northside",
        teamTwoName = "Riverside",
        editable = true,
        scoreSetsJson = sets,
    )

    private fun status(counted: Boolean = true) = PostGameStatus(
        seasonRank = SeasonRankMovement(
            seasonName = "Spring", counted = counted, delta = 3.0, tierAfter = 2, place = 2,
        ),
    )

    @Test
    fun `a counted game shows its season payout line`() = runTest {
        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()

        val state = vm.uiState.value
        assertFalse(state.isLoading)
        assertTrue(state.hasFinalScore)
        assertEquals(5, state.scoreOne)
        assertEquals(3, state.scoreTwo)
        assertEquals("Spring: +3 RP \u00b7 Gold \u00b7 #2", state.seasonLine)
    }

    @Test
    fun `a game that did not count shows the score but no payout line`() = runTest {
        coEvery { client.getPostGameStatus("e1") } returns status(counted = false)

        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()

        assertTrue(vm.uiState.value.hasFinalScore)
        assertNull(vm.uiState.value.seasonLine)
    }

    @Test
    fun `offline post-game lookup falls back to a score-only recap`() = runTest {
        coEvery { client.getPostGameStatus("e1") } throws RuntimeException("offline")

        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isLoading)
        assertTrue(vm.uiState.value.hasFinalScore)
        assertNull(vm.uiState.value.seasonLine)
    }

    @Test
    fun `a scoreless game has nothing to share`() = runTest {
        coEvery { repository.getLatestHistory("e1") } returns history(null, null)

        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()

        assertFalse(vm.uiState.value.hasFinalScore)
        assertNull(vm.shareText())
    }

    @Test
    fun `a complete tennis match is shareable with a match score and sets line`() = runTest {
        val sets = Json.encodeToString(listOf(SetScore(6, 4), SetScore(6, 4)))
        coEvery { repository.getGame("e1") } returns game(sport = "tennis")
        coEvery { repository.getLatestHistory("e1") } returns history(2, 0, sets)

        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()

        assertTrue(vm.uiState.value.hasFinalScore)
        assertEquals("6-4 \u00b7 6-4", vm.uiState.value.setsLine)
        assertEquals(
            "Northside 2\u20130 Riverside\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1",
            vm.shareText(),
        )
    }

    @Test
    fun `an incomplete tennis match is not shareable`() = runTest {
        val sets = Json.encodeToString(listOf(SetScore(6, 4), SetScore(3, 2)))
        coEvery { repository.getGame("e1") } returns game(sport = "tennis")
        coEvery { repository.getLatestHistory("e1") } returns history(1, 0, sets)

        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()

        assertFalse(vm.uiState.value.hasFinalScore)
        assertNull(vm.shareText())
    }

    @Test
    fun `a legacy scalar tennis result is not treated as a final match`() = runTest {
        coEvery { repository.getGame("e1") } returns game(sport = "tennis")
        coEvery { repository.getLatestHistory("e1") } returns history(5, 3)

        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()

        assertFalse(vm.uiState.value.hasFinalScore)
        assertNull(vm.shareText())
    }

    @Test
    fun `the tap re-reads the latest score instead of the score at load`() = runTest {
        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()
        assertEquals(5, vm.uiState.value.scoreOne)

        coEvery { repository.getLatestHistory("e1") } returns history(7, 2)

        assertTrue(vm.shareText()!!.startsWith("Northside 7\u20132 Riverside"))
    }

    @Test
    fun `a failed share count is swallowed and never blocks the UI`() = runTest {
        coEvery { client.recordResultShare("e1") } throws RuntimeException("offline")

        val vm = viewModel()
        vm.load("e1")
        advanceUntilIdle()
        vm.recordResultShare()
        advanceUntilIdle()

        coVerify(exactly = 1) { client.recordResultShare("e1") }
        assertFalse(vm.uiState.value.isLoading)
    }
}
