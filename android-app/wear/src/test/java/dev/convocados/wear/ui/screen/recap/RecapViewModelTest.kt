package dev.convocados.wear.ui.screen.recap

import dev.convocados.wear.data.api.PostGameStatus
import dev.convocados.wear.data.api.SeasonRankMovement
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
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

/**
 * The recap's paths through the share seam: a counted season line only when
 * the server agrees the movement is for this history at this score, every
 * other state falls back to the plain score and link (or to no share at all),
 * and a share is counted only after the chooser launched.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class RecapViewModelTest {

    private val repository = mockk<WearGameRepository>(relaxed = true)
    private val client = mockk<WearApiClient>(relaxed = true)
    private val tokenStore = mockk<WearTokenStore>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        every { tokenStore.getServerUrl() } returns "https://x.dev"
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun makeViewModel() = RecapViewModel(repository, client, tokenStore)

    @Test
    fun `counted game carries the season line into the share text`() = runTest {
        stubGame(makeHistory(scoreOne = 5, scoreTwo = 3))
        coEvery { client.getPostGameStatus("e1") } returns countedStatus(historyId = "h1", scoreOne = 5, scoreTwo = 3)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertTrue(state.hasFinalScore)
        assertEquals("Red 5\u20133 Blue", state.scoreLine)
        assertEquals("Spring: +3 RP \u00b7 Gold \u00b7 #2", state.seasonLine)
        assertEquals(
            "Red 5\u20133 Blue\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1",
            state.shareText,
        )
    }

    @Test
    fun `uncounted game shares the plain score and link`() = runTest {
        stubGame(makeHistory(scoreOne = 5, scoreTwo = 3))
        coEvery { client.getPostGameStatus("e1") } returns PostGameStatus(
            latestHistoryId = "h1",
            scoreOne = 5,
            scoreTwo = 3,
            seasonRank = SeasonRankMovement(seasonName = "Spring", counted = false, delta = 0.0),
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertNull(state.seasonLine)
        assertEquals("Red 5\u20133 Blue\nhttps://x.dev/events/e1", state.shareText)
    }

    @Test
    fun `an unreachable season status falls back to the plain score`() = runTest {
        stubGame(makeHistory(scoreOne = 5, scoreTwo = 3))
        coEvery { client.getPostGameStatus("e1") } throws IOException("offline")

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertEquals("Red 5\u20133 Blue\nhttps://x.dev/events/e1", state.shareText)
    }

    @Test
    fun `a season line for a different score is never claimed`() = runTest {
        // The final PATCH has not landed (or the phone scored differently):
        // the server movement describes 1-0, the watch shows 5-3.
        stubGame(makeHistory(scoreOne = 5, scoreTwo = 3))
        coEvery { client.getPostGameStatus("e1") } returns countedStatus(historyId = "h1", scoreOne = 1, scoreTwo = 0)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertNull(state.seasonLine)
        assertEquals("Red 5\u20133 Blue\nhttps://x.dev/events/e1", state.shareText)
    }

    @Test
    fun `a season line for an older game is never claimed`() = runTest {
        stubGame(makeHistory(scoreOne = 5, scoreTwo = 3))
        coEvery { client.getPostGameStatus("e1") } returns countedStatus(historyId = "h0", scoreOne = 5, scoreTwo = 3)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        assertNull(viewModel.uiState.value.seasonLine)
        assertEquals("Red 5\u20133 Blue\nhttps://x.dev/events/e1", viewModel.uiState.value.shareText)
    }

    @Test
    fun `a locally-started offline game never asks the server for its season`() = runTest {
        stubGame(makeHistory(id = "${WearHistoryEntity.LOCAL_START_PREFIX}e1", scoreOne = 2, scoreTwo = 1))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertEquals("Red 2\u20131 Blue\nhttps://x.dev/events/e1", state.shareText)
        coVerify(exactly = 0) { client.getPostGameStatus(any()) }
    }

    @Test
    fun `no score yet means no share text and no season fetch`() = runTest {
        stubGame(makeHistory(scoreOne = null, scoreTwo = null))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.hasFinalScore)
        assertNull(state.shareText)
        assertEquals("Red \u2013\u2013\u2013 Blue", state.scoreLine)
        coVerify(exactly = 0) { client.getPostGameStatus(any()) }
    }

    @Test
    fun `a failed local read ends loading with nothing to share, not a stuck spinner`() = runTest {
        coEvery { repository.getGame("e1") } throws IOException("db gone")

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertNull(state.shareText)
        assertNull(viewModel.prepareShareText())
    }

    @Test
    fun `no history at all still names the teams from the game`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame()
        coEvery { repository.getLatestHistory("e1") } returns null

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertNull(state.shareText)
        assertEquals("Team 1 \u2013\u2013\u2013 Team 2", state.scoreLine)
    }

    @Test
    fun `complete tennis sets are the final score and carry the sets line`() = runTest {
        stubGame(
            makeHistory(scoreOne = 0, scoreTwo = 0, scoreSetsJson = """[{"teamOne":6,"teamTwo":4},{"teamOne":6,"teamTwo":2}]"""),
            sport = "tennis",
        )
        coEvery { client.getPostGameStatus("e1") } returns countedStatus(historyId = "h1", scoreOne = 2, scoreTwo = 0)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertTrue(state.isTennisScoring)
        assertTrue(state.hasFinalScore)
        assertEquals("Red 2\u20130 Blue", state.scoreLine)
        assertEquals("6-4 \u00b7 6-2", state.setsLine)
        assertEquals(
            "Red 2\u20130 Blue\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1",
            state.shareText,
        )
    }

    @Test
    fun `incomplete tennis sets cannot be shared`() = runTest {
        stubGame(
            makeHistory(scoreOne = 0, scoreTwo = 0, scoreSetsJson = """[{"teamOne":6,"teamTwo":4},{"teamOne":1,"teamTwo":0}]"""),
            sport = "padel",
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertTrue(state.isTennisScoring)
        assertFalse(state.hasFinalScore)
        assertNull(state.shareText)
        assertEquals("6-4 \u00b7 1-0", state.setsLine)
        coVerify(exactly = 0) { client.getPostGameStatus(any()) }
    }

    @Test
    fun `legacy scalar tennis result is final without a sets line`() = runTest {
        stubGame(makeHistory(scoreOne = 2, scoreTwo = 1), sport = "tennis")
        coEvery { client.getPostGameStatus("e1") } returns countedStatus(historyId = "h1", scoreOne = 2, scoreTwo = 1)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertTrue(state.hasFinalScore)
        assertNull(state.setsLine)
        assertEquals("Red 2\u20131 Blue", state.scoreLine)
    }

    @Test
    fun `prepareShareText re-reads so a late score change is what gets shared`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame()
        coEvery { repository.getLatestHistory("e1") } returnsMany listOf(
            makeHistory(scoreOne = 5, scoreTwo = 3),
            makeHistory(scoreOne = 6, scoreTwo = 3),
        )
        coEvery { client.getPostGameStatus("e1") } returnsMany listOf(
            countedStatus(historyId = "h1", scoreOne = 5, scoreTwo = 3),
            countedStatus(historyId = "h1", scoreOne = 6, scoreTwo = 3),
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        assertEquals("Red 5\u20133 Blue", viewModel.uiState.value.scoreLine)

        val text = viewModel.prepareShareText()

        assertEquals(
            "Red 6\u20133 Blue\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1",
            text,
        )
        assertEquals("Red 6\u20133 Blue", viewModel.uiState.value.scoreLine)
    }

    @Test
    fun `prepareShareText with no final score shares nothing`() = runTest {
        stubGame(makeHistory(scoreOne = null, scoreTwo = null))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        assertNull(viewModel.prepareShareText())
        coVerify(exactly = 0) { client.recordResultShare(any()) }
    }

    @Test
    fun `a launched share is counted once and clears the unavailable message`() = runTest {
        stubGame(makeHistory(scoreOne = 5, scoreTwo = 3))
        coEvery { client.recordResultShare("e1") } returns Unit

        val viewModel = makeViewModel()
        viewModel.load("e1")
        viewModel.onShareUnavailable()
        assertTrue(viewModel.uiState.value.shareUnavailable)

        viewModel.onShareLaunched()
        advanceUntilIdle()

        assertFalse(viewModel.uiState.value.shareUnavailable)
        coVerify(exactly = 1) { client.recordResultShare("e1") }
    }

    @Test
    fun `a failed count never breaks the share that already happened`() = runTest {
        stubGame(makeHistory(scoreOne = 5, scoreTwo = 3))
        coEvery { client.recordResultShare("e1") } throws IOException("offline")

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.onShareLaunched()
        advanceUntilIdle()

        // No crash surfaced and the share text is untouched for a retry tap.
        assertEquals("Red 5\u20133 Blue", viewModel.uiState.value.scoreLine)
        coVerify(exactly = 1) { client.recordResultShare("e1") }
    }

    @Test
    fun `an unlaunchable share is reported and never counted`() = runTest {
        stubGame(makeHistory(scoreOne = 5, scoreTwo = 3))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.onShareUnavailable()
        advanceUntilIdle()

        assertTrue(viewModel.uiState.value.shareUnavailable)
        coVerify(exactly = 0) { client.recordResultShare(any()) }
    }

    // ── helpers ──────────────────────────────────────────────────────────

    private fun stubGame(history: WearHistoryEntity, sport: String = "football") {
        coEvery { repository.getGame("e1") } returns makeGame(sport)
        coEvery { repository.getLatestHistory("e1") } returns history
    }

    private fun countedStatus(historyId: String, scoreOne: Int, scoreTwo: Int) = PostGameStatus(
        latestHistoryId = historyId,
        scoreOne = scoreOne,
        scoreTwo = scoreTwo,
        seasonRank = SeasonRankMovement(
            seasonId = "s1",
            seasonName = "Spring",
            counted = true,
            delta = 3.0,
            tierAfter = 2,
            place = 2,
        ),
    )

    private fun makeGame(sport: String = "football") = WearGameEntity(
        id = "e1",
        title = "Game e1",
        location = "Field",
        dateTime = "2026-08-28T10:15:00Z",
        sport = sport,
        maxPlayers = 10,
        playerCount = 5,
        teamOneName = "Team 1",
        teamTwoName = "Team 2",
        isRecurring = false,
        type = "owned",
    )

    private fun makeHistory(
        id: String = "h1",
        scoreOne: Int?,
        scoreTwo: Int?,
        scoreSetsJson: String? = null,
    ) = WearHistoryEntity(
        id = id,
        eventId = "e1",
        dateTime = "2026-08-28T10:15:00Z",
        scoreOne = scoreOne,
        scoreTwo = scoreTwo,
        teamOneName = "Red",
        teamTwoName = "Blue",
        editable = true,
        scoreSetsJson = scoreSetsJson,
    )
}
