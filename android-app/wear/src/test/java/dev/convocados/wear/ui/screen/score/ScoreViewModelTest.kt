package dev.convocados.wear.ui.screen.score

import app.cash.turbine.test
import dev.convocados.wear.data.api.ApiException
import dev.convocados.wear.data.api.SessionExpiredException
import dev.convocados.wear.data.api.PostGameStatus
import dev.convocados.wear.data.api.SeasonRankMovement
import dev.convocados.wear.data.api.SetScore
import dev.convocados.wear.data.api.WearApiClient
import dev.convocados.wear.data.alarm.GameSettings
import dev.convocados.wear.data.alarm.GameSettingsStore
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.data.local.entity.WearHistoryEntity
import dev.convocados.wear.data.local.entity.WearMatchEventEntity
import dev.convocados.wear.data.repository.GoalRecordOutcome
import dev.convocados.wear.data.repository.GoalUndoOutcome
import dev.convocados.wear.data.repository.ScorePlayer
import dev.convocados.wear.data.repository.ScoreRoster
import dev.convocados.wear.data.repository.StartOutcome
import dev.convocados.wear.data.repository.WearGameRepository
import dev.convocados.wear.data.repository.WearMatchEventRepository
import dev.convocados.wear.data.repository.WearScoreRepository
import dev.convocados.wear.data.repository.WearTeamRepository
import androidx.work.WorkManager
import io.mockk.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

@OptIn(ExperimentalCoroutinesApi::class)
class ScoreViewModelTest {

    private val repository = mockk<WearGameRepository>(relaxed = true)
    private val scoreRepository = mockk<WearScoreRepository>(relaxed = true)
    private val settingsStore = mockk<GameSettingsStore>(relaxed = true)
    private val workManager = mockk<WorkManager>(relaxed = true)
    private val client = mockk<WearApiClient>(relaxed = true)
    private val teamRepository = mockk<WearTeamRepository>(relaxed = true)
    private val matchEventRepository = mockk<WearMatchEventRepository>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        every { settingsStore.settings(any()) } returns MutableStateFlow(GameSettings())
        every { settingsStore.current(any()) } returns GameSettings()
        every { repository.observeStartNeedsSignIn(any()) } returns flowOf(false)
        every { settingsStore.update(any(), any()) } answers { secondArg<(GameSettings) -> GameSettings>().invoke(GameSettings()) }
        coEvery { teamRepository.rosterForScore(any(), any()) } returns ScoreRoster()
        every { matchEventRepository.observePendingCount(any()) } returns flowOf(0)
        every { matchEventRepository.observeGoals(any(), any()) } returns flowOf(emptyList())
        coEvery { matchEventRepository.refresh(any(), any()) } returns Result.success(Unit)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun makeViewModel(): ScoreViewModel {
        val vm = ScoreViewModel(
            repository, scoreRepository, settingsStore, workManager, client,
            teamRepository, matchEventRepository,
        )
        vm.tickProvider = { flowOf(Instant.now()) }
        vm.nowProvider = { Instant.parse("2025-01-01T10:00:00Z").toEpochMilli() }
        return vm
    }

    @Test
    fun `initial state is loading`() = runTest {
        val viewModel = ScoreViewModel(
            repository, scoreRepository, settingsStore, workManager, client,
            teamRepository, matchEventRepository,
        )

        viewModel.uiState.test {
            val state = awaitItem()
            assertTrue(state.isLoading)
            assertNull(state.game)
            assertNull(state.history)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `load fetches game and observes history`() = runTest {
        val game = makeGame("e1")
        val history = makeHistory("h1", "e1", 2, 1)

        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(history)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.uiState.test {
            val state = awaitItem()
            assertFalse(state.isLoading)
            assertEquals(game, state.game)
            assertEquals(history, state.history)
            assertEquals(2, state.scoreOne)
            assertEquals(1, state.scoreTwo)
            assertEquals("Red", state.teamOneName)
            assertEquals("Blue", state.teamTwoName)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `load fetches keepScreenOn from settings`() = runTest {
        val game = makeGame("e1")
        val history = makeHistory("h1", "e1", 0, 0)
        val settingsFlow = MutableStateFlow(GameSettings(keepScreenOn = false))

        every { settingsStore.settings("e1") } returns settingsFlow
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(history)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.uiState.test {
            val state = awaitItem()
            assertFalse(state.keepScreenOn)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `load exposes the effective kickoff override`() = runTest {
        val game = makeGame("e1", Instant.now().plus(2, ChronoUnit.HOURS))
        val kickoffOverride = Instant.now().minus(5, ChronoUnit.MINUTES).toEpochMilli()
        every { settingsStore.settings("e1") } returns MutableStateFlow(GameSettings(kickoffEpochMs = kickoffOverride))
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(null)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        assertEquals(kickoffOverride, viewModel.uiState.value.kickoffEpochMs)
    }

    @Test
    fun `load is idempotent for same eventId`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 0, 0))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        viewModel.load("e1")
        advanceUntilIdle()

        coVerify(exactly = 1) { repository.getGame("e1") }
    }

    @Test
    fun `incrementScoreOne increments team one`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 0, 0))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.incrementScoreOne()

        viewModel.uiState.test {
            assertEquals(1, awaitItem().scoreOne)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `decrementScoreTwo does not go below zero`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 0, 0))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.decrementScoreTwo()

        viewModel.uiState.test {
            assertEquals(0, awaitItem().scoreTwo)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `incrementScoreTwo increments team two`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 0, 0))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.incrementScoreTwo()
        viewModel.incrementScoreTwo()

        viewModel.uiState.test {
            assertEquals(2, awaitItem().scoreTwo)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `incrementing persists the latest score`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 0, 0))
        coEvery { scoreRepository.submitScore(any(), any(), any(), any(), any(), any()) } returns Result.success(Unit)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.incrementScoreOne()
        advanceUntilIdle()

        coVerify { scoreRepository.submitScore("e1", "h1", 1, 0, any(), any()) }
    }

    @Test
    fun `rapid taps coalesce into one save with the final score`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 0, 0))
        coEvery { scoreRepository.submitScore(any(), any(), any(), any(), any(), any()) } returns Result.success(Unit)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.incrementScoreOne()
        viewModel.incrementScoreOne()
        viewModel.incrementScoreOne()
        advanceUntilIdle()

        coVerify(exactly = 1) { scoreRepository.submitScore("e1", "h1", 3, 0, any(), any()) }
        coVerify(exactly = 0) { scoreRepository.submitScore("e1", "h1", 1, 0, any(), any()) }
    }

    @Test
    fun `roster switches the score screen into goal mode and opens the picker`() = runTest {
        val game = makeGame("e1")
        val history = makeHistory("h1", "e1", 0, 0)
        val roster = ScoreRoster(
            teamOne = listOf(ScorePlayer("p1", "Alice")),
            teamTwo = listOf(ScorePlayer("p2", "Bob")),
        )
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(history)
        coEvery { teamRepository.rosterForScore("e1", any()) } returns roster

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val state = viewModel.uiState.value
        assertFalse(state.isLoading)
        assertTrue(state.isGoalMode)
        assertEquals(roster, state.goalRoster)
        assertNull(state.pickerTeam)

        viewModel.selectTeamForGoal(Team.ONE)
        assertEquals(Team.ONE, viewModel.uiState.value.pickerTeam)

        viewModel.incrementScoreOne()
        advanceUntilIdle()
        assertEquals(0, viewModel.uiState.value.scoreOne)
        coVerify(exactly = 0) { scoreRepository.submitScore(any(), any(), any(), any(), any(), any(), any()) }
    }

    @Test
    fun `recording a goal calls the match repository and undo removes it`() = runTest {
        val game = makeGame("e1", time = Instant.parse("2025-01-01T10:00:00Z"))
        val history = makeHistory("h1", "e1", 0, 0)
        val roster = ScoreRoster(
            teamOne = listOf(ScorePlayer("p1", "Alice")),
            teamTwo = emptyList(),
        )
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(history)
        coEvery { teamRepository.rosterForScore("e1", any()) } returns roster
        coEvery {
            matchEventRepository.recordGoal("e1", "h1", "one", 15, "p1", "Alice")
        } returns GoalRecordOutcome(localId = 11L, queued = false)
        coEvery {
            matchEventRepository.undoGoal("e1", "h1", 11L)
        } returns GoalUndoOutcome(removed = true)

        val viewModel = makeViewModel()
        viewModel.nowProvider = { Instant.parse("2025-01-01T10:15:30Z").toEpochMilli() }
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.selectTeamForGoal(Team.ONE)
        viewModel.recordGoal(Team.ONE, ScorePlayer("p1", "Alice"))
        runCurrent()

        assertNull(viewModel.uiState.value.pickerTeam)
        assertEquals(ScoreFlash(scorerName = "Alice"), viewModel.uiState.value.goalFlash)
        coVerify { matchEventRepository.recordGoal("e1", "h1", "one", 15, "p1", "Alice") }

        viewModel.undoLastScore()
        runCurrent()

        coVerify { matchEventRepository.undoGoal("e1", "h1", 11L) }
        assertEquals(ScoreFlash(scorerName = "Alice", undo = true), viewModel.uiState.value.goalFlash)
    }

    @Test
    fun `goal without a scorer is recorded as unattributed`() = runTest {
        val game = makeGame("e1")
        val history = makeHistory("h1", "e1", 0, 0)
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(history)
        coEvery { teamRepository.rosterForScore("e1", any()) } returns ScoreRoster(
            teamOne = listOf(ScorePlayer("p1", "Alice")),
        )
        coEvery {
            matchEventRepository.recordGoal("e1", "h1", "two", any(), null, null)
        } returns GoalRecordOutcome(localId = 12L, queued = true)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.recordGoal(Team.TWO, null)
        runCurrent()

        coVerify { matchEventRepository.recordGoal("e1", "h1", "two", any(), null, null) }
        assertEquals(ScoreFlash(scorerName = null), viewModel.uiState.value.goalFlash)
    }

    @Test
    fun `roster on a tennis game stays in set scoring`() = runTest {
        val game = makeGame("e1").copy(sport = "tennis")
        val history = makeHistory("h1", "e1", 0, 0)
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(history)
        coEvery { teamRepository.rosterForScore("e1", any()) } returns ScoreRoster(
            teamOne = listOf(ScorePlayer("p1", "Alice")),
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        assertFalse(viewModel.uiState.value.isGoalMode)
        assertTrue(viewModel.uiState.value.isTennisScoring)
    }

    @Test
    fun `refreshRoster enables goal mode once teams are assigned`() = runTest {
        val game = makeGame("e1")
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(null)
        coEvery { teamRepository.rosterForScore("e1", any()) } returns ScoreRoster()

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        assertFalse(viewModel.uiState.value.isGoalMode)

        coEvery { teamRepository.rosterForScore("e1", any()) } returns ScoreRoster(
            teamOne = listOf(ScorePlayer("p1", "Alice")),
        )
        viewModel.refreshRoster("e1")
        advanceUntilIdle()

        assertTrue(viewModel.uiState.value.isGoalMode)
    }

    @Test
    fun `manual pre-goal score shows until the first goal becomes the score source`() = runTest {
        val game = makeGame("e1")
        val history = makeHistory("h1", "e1", 2, 1)
        val events = MutableStateFlow<List<WearMatchEventEntity>>(emptyList())
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(history)
        coEvery { teamRepository.rosterForScore("e1", any()) } returns ScoreRoster(
            teamOne = listOf(ScorePlayer("p1", "Alice")),
        )
        every { matchEventRepository.observeGoals("e1", "h1") } returns events

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        assertTrue(viewModel.uiState.value.isGoalMode)
        assertEquals(2, viewModel.uiState.value.scoreOne)
        assertEquals(1, viewModel.uiState.value.scoreTwo)

        events.value = listOf(
            WearMatchEventEntity(
                localId = 1, eventId = "e1", historyId = "h1",
                team = "one", scorerName = "Alice",
            ),
        )
        advanceUntilIdle()

        assertEquals(1, viewModel.uiState.value.scoreOne)
        assertEquals(0, viewModel.uiState.value.scoreTwo)
    }

    @Test
    fun `undo with no session goals explains instead of silently doing nothing`() = runTest {
        val game = makeGame("e1")
        val history = makeHistory("h1", "e1", 0, 0)
        coEvery { repository.getGame("e1") } returns game
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(history)
        coEvery { teamRepository.rosterForScore("e1", any()) } returns ScoreRoster(
            teamOne = listOf(ScorePlayer("p1", "Alice")),
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.undoLastScore()
        runCurrent()

        assertEquals(ScoreFlash(nothingToUndo = true), viewModel.uiState.value.goalFlash)
        coVerify(exactly = 0) { matchEventRepository.undoGoal(any(), any(), any()) }
    }

    @Test
    fun `startGame success leaves no error`() = runTest {
        coEvery { repository.startGame(any()) } returns Result.success(StartOutcome.STARTED)

        val viewModel = makeViewModel()
        viewModel.startGame()
        advanceUntilIdle()

        viewModel.uiState.test {
            val state = awaitItem()
            assertFalse(state.isStarting)
            assertNull(state.error)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a queued start with an expired session asks for a sign-in`() = runTest {
        coEvery { repository.startGame(any()) } returns Result.success(StartOutcome.QUEUED_SIGN_IN_REQUIRED)

        val viewModel = makeViewModel()
        viewModel.startGame()
        advanceUntilIdle()

        viewModel.uiState.test {
            val state = awaitItem()
            assertTrue(state.signInRequired)
            assertNull(state.error)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `load clears the sign-in message when a background sync drains the queue`() = runTest {
        val flag = MutableStateFlow(true)
        every { repository.observeStartNeedsSignIn("e1") } returns flag
        coEvery { repository.getGame("e1") } returns makeGame("e1")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(null)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        assertTrue(viewModel.uiState.value.signInRequired)

        // The replay succeeded behind the screen's back; the observed flag, not
        // a one-shot read, must clear the stale "sign in again" message.
        flag.value = false
        advanceUntilIdle()
        assertFalse(viewModel.uiState.value.signInRequired)
    }

    @Test
    fun `startErrorMessage names an expired session by type, not by code`() {
        assertEquals("Session expired — sign in again", startErrorMessage(SessionExpiredException("400")))
    }

    @Test
    fun `score failure only shows offline state for retryable errors`() {
        assertTrue(isRetryableScoreFailure(java.io.IOException("offline")))
        assertTrue(isRetryableScoreFailure(ApiException(401, "expired")))
        assertTrue(isRetryableScoreFailure(ApiException(500, "server")))
        assertFalse(isRetryableScoreFailure(ApiException(422, "invalid")))
    }

    @Test
    fun `startGame failure with 400 asks to assign teams`() {
        assertEquals("Assign teams first", startErrorMessage(ApiException(400, "Teams must be assigned first.")))
    }

    @Test
    fun `startErrorMessage maps auth, other api and network errors`() {
        assertNull(startErrorMessage(null))
        assertEquals("Session expired — sign in again", startErrorMessage(ApiException(401, "x")))
        assertEquals("Couldn't start (500)", startErrorMessage(ApiException(500, "x")))
        assertEquals("Couldn't start — check connection", startErrorMessage(java.io.IOException("offline")))
    }

    @Test
    fun `incrementing a team one tiebreak winner updates match score`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "tennis")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(
            makeHistory("h1", "e1", 0, 0, """[{"teamOne":6,"teamTwo":6,"tiebreakTeamOne":7,"tiebreakTeamTwo":5}]"""),
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        viewModel.incrementScoreOne()
        advanceUntilIdle()

        assertEquals(1, viewModel.uiState.value.scoreOne)
        assertEquals(0, viewModel.uiState.value.scoreTwo)
    }

    @Test
    fun `incrementing a team two tiebreak winner updates match score`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "padel")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(
            makeHistory("h1", "e1", 0, 0, """[{"teamOne":6,"teamTwo":6,"tiebreakTeamOne":5,"tiebreakTeamTwo":7}]"""),
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        viewModel.incrementScoreTwo()
        advanceUntilIdle()

        assertEquals(0, viewModel.uiState.value.scoreOne)
        assertEquals(1, viewModel.uiState.value.scoreTwo)
    }

    @Test
    fun `legacy scalar tennis history opens structured scoring without guessing sets`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "tennis")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 2, 1))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        assertTrue(viewModel.uiState.value.isTennisScoring)
        assertEquals(2, viewModel.uiState.value.scoreOne)
        assertEquals(1, viewModel.uiState.value.scoreTwo)
        assertTrue(viewModel.uiState.value.scoreSets.isEmpty())
        assertEquals(2 to 1, viewModel.uiState.value.legacyScalarScore)

        viewModel.incrementScoreOne()
        advanceUntilIdle()

        assertEquals(1, viewModel.uiState.value.scoreSets.single().pointTeamOne)
        assertNull(viewModel.uiState.value.legacyScalarScore)
        assertEquals(0, viewModel.uiState.value.scoreSets.single().pointTeamTwo)
    }

    @Test
    fun `undoing the first point restores legacy scalar state and payload`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "tennis")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 2, 1))
        coEvery { scoreRepository.submitScore(any(), any(), any(), any(), any(), any(), any()) } returns Result.success(Unit)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        viewModel.incrementScoreOne()
        advanceUntilIdle()
        viewModel.undoLastScore()
        advanceUntilIdle()

        assertEquals(2 to 1, viewModel.uiState.value.legacyScalarScore)
        assertTrue(viewModel.uiState.value.scoreSets.isEmpty())
        coVerify {
            scoreRepository.submitScore(
                eventId = "e1",
                historyId = "h1",
                scoreOne = 2,
                scoreTwo = 1,
                teamOneName = "Red",
                teamTwoName = "Blue",
                scoreSets = null,
            )
        }
    }

    @Test
    fun `legacy scalar history ignores decrement tiebreak and next-set before conversion`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "tennis")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory("h1", "e1", 2, 1))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        viewModel.decrementScoreOne()
        viewModel.toggleTiebreak()
        viewModel.advanceSet()

        assertEquals(2 to 1, viewModel.uiState.value.legacyScalarScore)
        assertTrue(viewModel.uiState.value.scoreSets.isEmpty())
        coVerify(exactly = 0) { scoreRepository.submitScore(any(), any(), any(), any(), any(), any(), any()) }
    }

    @Test
    fun `completed set ignores further point increments until a new set is added`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "tennis")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(
            makeHistory("h1", "e1", 1, 0, "[{\"teamOne\":6,\"teamTwo\":4,\"pointTeamOne\":0,\"pointTeamTwo\":0,\"pointGameActive\":false,\"pointGameCompletedBy\":1}]")
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        val completedSet = viewModel.uiState.value.scoreSets.single()
        viewModel.incrementScoreOne()
        advanceUntilIdle()

        assertEquals(listOf(completedSet), viewModel.uiState.value.scoreSets)
    }

    @Test
    fun `structured tennis history edits the active game points`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "padel")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(
            makeHistory("h1", "e1", 0, 0, "[{\"teamOne\":3,\"teamTwo\":2,\"pointTeamOne\":2,\"pointTeamTwo\":3}]")
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        viewModel.incrementScoreOne()
        advanceUntilIdle()

        val set = viewModel.uiState.value.scoreSets.single()
        assertEquals(3, set.pointTeamOne)
        assertEquals(3, set.pointTeamTwo)
    }

    @Test
    fun `adding a new set makes a previously final structured match incomplete`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "tennis")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(
            makeHistory("h1", "e1", 1, 0, """[{"teamOne":6,"teamTwo":4}]"""),
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()
        assertTrue(viewModel.uiState.value.hasFinalScore)

        viewModel.advanceSet()

        assertFalse(viewModel.uiState.value.hasFinalScore)
    }

    @Test
    fun `incomplete structured score is not treated as final`() = runTest {
        coEvery { repository.getGame("e1") } returns makeGame("e1").copy(sport = "tennis")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(
            makeHistory("h1", "e1", 0, 0, """[{"teamOne":1,"teamTwo":0}]"""),
        )

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        assertFalse(viewModel.uiState.value.hasFinalScore)
        assertEquals(0, viewModel.uiState.value.scoreOne)
        assertEquals(0, viewModel.uiState.value.scoreTwo)
    }

    @Test
    fun `structured match is final only when every recorded set is complete`() {
        assertFalse(hasCompletedMatch(listOf(dev.convocados.wear.data.api.SetScore(6, 4), dev.convocados.wear.data.api.SetScore(1, 0))))
        assertTrue(hasCompletedMatch(listOf(dev.convocados.wear.data.api.SetScore(6, 4), dev.convocados.wear.data.api.SetScore(7, 5))))
    }

    // ── Season Rank tier-up haptic (ADR 0031, pilot: UP only) ────────────

    private fun stubLoadedGame(historyId: String = "h1") {
        coEvery { repository.getGame("e1") } returns makeGame("e1")
        coEvery { repository.refreshHistory("e1") } returns Result.success(Unit)
        coEvery { repository.observeLatestHistoryForEvent("e1") } returns flowOf(makeHistory(historyId, "e1", 0, 0))
        coEvery { scoreRepository.submitScore(any(), any(), any(), any(), any(), any()) } returns Result.success(Unit)
    }

    private fun tierUpStatus(from: Int = 0, to: Int = 1, counted: Boolean = true) = PostGameStatus(
        seasonRank = SeasonRankMovement(
            seasonId = "s1",
            counted = counted,
            tierBefore = from,
            tierAfter = to,
        ),
    )

    @Test
    fun `tier-up after submit emits haptic and records celebration`() = runTest {
        stubLoadedGame()
        coEvery { client.getPostGameStatus("e1") } returns tierUpStatus(from = 0, to = 1)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.tierUp.test {
            viewModel.incrementScoreOne()
            advanceUntilIdle()
            awaitItem()
            cancelAndIgnoreRemainingEvents()
        }

        coVerify(atLeast = 1) { client.getPostGameStatus("e1") }
        coVerify { settingsStore.update("e1", any()) }
    }

    @Test
    fun `same tier after submit does not emit haptic`() = runTest {
        stubLoadedGame()
        coEvery { client.getPostGameStatus("e1") } returns tierUpStatus(from = 1, to = 1)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.tierUp.test {
            viewModel.incrementScoreOne()
            advanceUntilIdle()
            expectNoEvents()
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `tier-down after submit does not emit haptic`() = runTest {
        stubLoadedGame()
        coEvery { client.getPostGameStatus("e1") } returns tierUpStatus(from = 2, to = 1)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.tierUp.test {
            viewModel.incrementScoreOne()
            advanceUntilIdle()
            expectNoEvents()
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `already celebrated tier-up does not emit again`() = runTest {
        stubLoadedGame()
        every { settingsStore.current("e1") } returns GameSettings(celebratedTierUp = setOf("h1"))
        coEvery { client.getPostGameStatus("e1") } returns tierUpStatus(from = 0, to = 1)

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.tierUp.test {
            viewModel.incrementScoreOne()
            advanceUntilIdle()
            expectNoEvents()
            cancelAndIgnoreRemainingEvents()
        }

        coVerify(exactly = 0) { settingsStore.update("e1", any()) }
    }

    @Test
    fun `queued offline submit does not fetch tier status`() = runTest {
        stubLoadedGame()
        coEvery { scoreRepository.submitScore(any(), any(), any(), any(), any(), any()) } returns
            Result.failure(ApiException(0, "offline"))

        val viewModel = makeViewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.tierUp.test {
            viewModel.incrementScoreOne()
            advanceUntilIdle()
            expectNoEvents()
            cancelAndIgnoreRemainingEvents()
        }

        coVerify(exactly = 0) { client.getPostGameStatus(any()) }
    }

    // ── Helpers ──────────────────────────────────────────────────────────

    private fun makeGame(id: String, time: Instant = Instant.now().minus(10, ChronoUnit.MINUTES)) = WearGameEntity(
        id = id,
        title = "Game $id",
        location = "Field",
        dateTime = time.atZone(ZoneOffset.UTC).format(DateTimeFormatter.ISO_DATE_TIME),
        sport = "Soccer",
        maxPlayers = 10,
        playerCount = 5,
        teamOneName = "Team 1",
        teamTwoName = "Team 2",
        isRecurring = false,
        archivedAt = null,
        type = "owned",
    )

    private fun makeHistory(id: String, eventId: String, scoreOne: Int, scoreTwo: Int, scoreSetsJson: String? = null) =
        WearHistoryEntity(
            id = id,
            eventId = eventId,
            dateTime = "2025-01-01T10:00:00Z",
            scoreOne = scoreOne,
            scoreTwo = scoreTwo,
            teamOneName = "Red",
            teamTwoName = "Blue",
            editable = true,
            scoreSetsJson = scoreSetsJson,
        )
}