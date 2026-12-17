package dev.convocados.wear.ui.screen.teams

import app.cash.turbine.test
import dev.convocados.wear.data.api.TeamBalance
import dev.convocados.wear.data.api.TeamInfo
import dev.convocados.wear.data.api.TeamsResponse
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.data.local.entity.WearHistoryEntity
import dev.convocados.wear.data.local.entity.WearPlayerEntity
import dev.convocados.wear.data.local.CheckInStore
import dev.convocados.wear.data.repository.WearGameRepository
import dev.convocados.wear.data.repository.WearTeamRepository
import androidx.work.WorkManager
import io.mockk.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TeamsViewModelTest {

    private val repository = mockk<WearTeamRepository>(relaxed = true)
    private val gameRepository = mockk<WearGameRepository>(relaxed = true)
    private val checkInStore = mockk<CheckInStore>(relaxed = true)
    private val workManager = mockk<WorkManager>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    private lateinit var viewModel: TeamsViewModel

    private val samplePlayers = listOf(
        WearPlayerEntity("p1", "event1", "Alice", 0, "teamOne"),
        WearPlayerEntity("p2", "event1", "Bob", 1, "teamTwo"),
        WearPlayerEntity("p3", "event1", "Charlie", 2, "unassigned"),
    )

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        // Relaxed mocks return a non-null entity whose fields are mocks too —
        // that would send load() down the read-only snapshot path. Default to
        // "no active game session" so tests exercise the live roster.
        coEvery { gameRepository.getLatestTodayHistory(any()) } returns null
        every { checkInStore.arrived } returns kotlinx.coroutines.flow.MutableStateFlow<Set<String>>(emptySet())
        // The balance line is fetched separately from the roster; default to
        // "gated off" so the pre-existing roster tests keep their meaning.
        coEvery { repository.fetchTeamBalance(any()) } returns Result.success(null)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `load calls refreshTeams and populates state from player flow`() = runTest {
        coEvery { repository.refreshTeams("event1") } returns Result.success(
            TeamsResponse(TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        viewModel.uiState.test {
            val state = awaitItem()
            assertFalse(state.isLoading)
            assertEquals(1, state.teamOnePlayers.size)
            assertEquals("Alice", state.teamOnePlayers[0].name)
            assertEquals(1, state.teamTwoPlayers.size)
            assertEquals("Bob", state.teamTwoPlayers[0].name)
            assertEquals(1, state.unassigned.size)
            assertEquals("Charlie", state.unassigned[0].name)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `uses custom team names from the live teams response`() = runTest {
        coEvery { repository.refreshTeams("event1") } returns Result.success(
            TeamsResponse(TeamInfo("Whites", emptyList()), TeamInfo("Blues", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { gameRepository.getGame("event1") } returns null

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        assertEquals("Whites", viewModel.uiState.value.teamOneName)
        assertEquals("Blues", viewModel.uiState.value.teamTwoName)
    }

    @Test
    fun `seeds team names from the cached event when offline`() = runTest {
        coEvery { repository.refreshTeams("event1") } returns Result.failure(RuntimeException("offline"))
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { gameRepository.getGame("event1") } returns WearGameEntity(
            id = "event1",
            title = "Tuesday",
            location = "Pitch",
            dateTime = "2026-09-11T18:00:00Z",
            sport = "football-5v5",
            maxPlayers = 10,
            playerCount = 3,
            teamOneName = "Whites",
            teamTwoName = "Blues",
            isRecurring = false,
            type = "owned",
        )

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        assertEquals("Whites", viewModel.uiState.value.teamOneName)
        assertEquals("Blues", viewModel.uiState.value.teamTwoName)
    }

    @Test
    fun `movePlayerToTeamOne calls repository with updated rosters`() = runTest {
        coEvery { repository.refreshTeams(any()) } returns Result.success(
            TeamsResponse(TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.success(Unit)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        viewModel.movePlayerToTeamOne(samplePlayers[2]) // Charlie -> teamOne
        advanceUntilIdle()

        coVerify { repository.updateTeams("event1", listOf("p1", "p3"), listOf("p2")) }
    }

    @Test
    fun `movePlayerToTeamTwo calls repository with updated rosters`() = runTest {
        coEvery { repository.refreshTeams(any()) } returns Result.success(
            TeamsResponse(TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.success(Unit)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        viewModel.movePlayerToTeamTwo(samplePlayers[2]) // Charlie -> teamTwo
        advanceUntilIdle()

        coVerify { repository.updateTeams("event1", listOf("p1"), listOf("p2", "p3")) }
    }

    @Test
    fun `movePlayerToUnassigned calls repository without that player`() = runTest {
        coEvery { repository.refreshTeams(any()) } returns Result.success(
            TeamsResponse(TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.success(Unit)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        viewModel.movePlayerToUnassigned(samplePlayers[0]) // Alice off teamOne
        advanceUntilIdle()

        coVerify { repository.updateTeams("event1", emptyList(), listOf("p2")) }
    }

    @Test
    fun `movePlayer sets saved on success`() = runTest {
        coEvery { repository.refreshTeams(any()) } returns Result.success(
            TeamsResponse(TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.success(Unit)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        viewModel.movePlayerToTeamOne(samplePlayers[2])
        advanceUntilIdle()

        assertTrue(viewModel.uiState.value.saved)
    }

    @Test
    fun `bench players appear in bench list`() = runTest {
        val playersWithBench = listOf(
            WearPlayerEntity("p1", "event1", "Alice", 0, "teamOne"),
            WearPlayerEntity("p2", "event1", "Bob", 1, "teamTwo"),
            WearPlayerEntity("p3", "event1", "Charlie", 2, "bench"),
        )
        coEvery { repository.refreshTeams(any()) } returns Result.success(
            TeamsResponse(TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(playersWithBench)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        viewModel.uiState.test {
            val state = awaitItem()
            assertEquals(0, state.unassigned.size)
            assertEquals(1, state.bench.size)
            assertEquals("Charlie", state.bench[0].name)
            cancelAndIgnoreRemainingEvents()
        }
    }

    // ── #1441 in-game substitution ────────────────────────────────────────
    // The watch records no positions, so no swap is ever proposed here; the
    // manual exchange works with positions off. Every swap goes through
    // repository.updateTeams — the durable roster path that queues offline.

    private suspend fun TestScope.loadLiveRoster(players: List<WearPlayerEntity> = samplePlayers) {
        coEvery { repository.refreshTeams(any()) } returns Result.success(
            TeamsResponse(TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(players)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.success(Unit)
        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()
    }

    @Test
    fun `swap exchanges two teams' rows in one durable roster write`() = runTest {
        loadLiveRoster()

        viewModel.startSwap()
        viewModel.swapPlayer(samplePlayers[0]) // Alice, teamOne
        assertEquals("p1", viewModel.uiState.value.swapFirstId)
        viewModel.swapPlayer(samplePlayers[1]) // Bob, teamTwo
        advanceUntilIdle()

        coVerify { repository.updateTeams("event1", listOf("p2"), listOf("p1")) }
        val state = viewModel.uiState.value
        assertFalse(state.swapMode)
        assertNull(state.swapFirstId)
        assertEquals("Bob", state.teamOnePlayers.single().name)
        assertEquals("Alice", state.teamTwoPlayers.single().name)
        assertEquals(SwapPair("p1", "p2"), state.lastSwap)
    }

    @Test
    fun `swap exchanges order within one team`() = runTest {
        val one = listOf(
            WearPlayerEntity("p1", "event1", "Alice", 0, "teamOne"),
            WearPlayerEntity("p2", "event1", "Bob", 1, "teamOne"),
            WearPlayerEntity("p3", "event1", "Charlie", 2, "teamTwo"),
        )
        loadLiveRoster(one)

        viewModel.startSwap()
        viewModel.swapPlayer(one[0])
        viewModel.swapPlayer(one[1])
        advanceUntilIdle()

        coVerify { repository.updateTeams("event1", listOf("p2", "p1"), listOf("p3")) }
        // The watch must show the exchange, not just write it: Bob now holds the
        // first slot. Sorting by the stale player `order` would show [p1, p2].
        assertEquals(listOf("p2", "p1"), viewModel.uiState.value.teamOnePlayers.map { it.id })
    }

    @Test
    fun `undo restores the order from before a within-team swap`() = runTest {
        val one = listOf(
            WearPlayerEntity("p1", "event1", "Alice", 0, "teamOne"),
            WearPlayerEntity("p2", "event1", "Bob", 1, "teamOne"),
            WearPlayerEntity("p3", "event1", "Charlie", 2, "teamTwo"),
        )
        loadLiveRoster(one)

        viewModel.startSwap()
        viewModel.swapPlayer(one[0])
        viewModel.swapPlayer(one[1])
        advanceUntilIdle()
        assertEquals(listOf("p2", "p1"), viewModel.uiState.value.teamOnePlayers.map { it.id })

        viewModel.undoSwap()
        advanceUntilIdle()

        coVerify { repository.updateTeams("event1", listOf("p1", "p2"), listOf("p3")) }
        assertEquals(listOf("p1", "p2"), viewModel.uiState.value.teamOnePlayers.map { it.id })
        assertNull(viewModel.uiState.value.lastSwap)
    }

    @Test
    fun `swap exchanges order within team two`() = runTest {
        val one = listOf(
            WearPlayerEntity("p1", "event1", "Alice", 0, "teamOne"),
            WearPlayerEntity("p2", "event1", "Bob", 0, "teamTwo"),
            WearPlayerEntity("p3", "event1", "Charlie", 1, "teamTwo"),
        )
        loadLiveRoster(one)

        viewModel.startSwap()
        viewModel.swapPlayer(one[1])
        viewModel.swapPlayer(one[2])
        advanceUntilIdle()

        coVerify { repository.updateTeams("event1", listOf("p1"), listOf("p3", "p2")) }
        assertEquals(listOf("p3", "p2"), viewModel.uiState.value.teamTwoPlayers.map { it.id })
    }

    @Test
    fun `a row cannot be its own swap partner`() = runTest {
        loadLiveRoster()
        viewModel.startSwap()
        viewModel.swapPlayer(samplePlayers[0])
        viewModel.swapPlayer(samplePlayers[0])
        advanceUntilIdle()

        coVerify(exactly = 0) { repository.updateTeams(any(), any(), any()) }
        assertEquals("p1", viewModel.uiState.value.swapFirstId)
    }

    @Test
    fun `undo restores the order from before the swap`() = runTest {
        loadLiveRoster()
        viewModel.startSwap()
        viewModel.swapPlayer(samplePlayers[0])
        viewModel.swapPlayer(samplePlayers[1])
        advanceUntilIdle()

        viewModel.undoSwap()
        advanceUntilIdle()

        coVerify { repository.updateTeams("event1", listOf("p1"), listOf("p2")) }
        assertNull(viewModel.uiState.value.lastSwap)
    }

    @Test
    fun `an offline swap keeps the undo and reports failure instead of losing the change`() = runTest {
        loadLiveRoster()
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.failure(RuntimeException("offline"))

        viewModel.startSwap()
        viewModel.swapPlayer(samplePlayers[0])
        viewModel.swapPlayer(samplePlayers[1])
        advanceUntilIdle()

        // The queue lives in the repository; the ViewModel's job is to issue
        // the same durable write and keep the exchange undo-able when it fails.
        coVerify { repository.updateTeams("event1", listOf("p2"), listOf("p1")) }
        val state = viewModel.uiState.value
        assertFalse(state.saved)
        assertNotNull(state.error)
        assertNotNull(state.lastSwap)
    }

    @Test
    fun `a roster move dismisses a pending swap undo`() = runTest {
        loadLiveRoster()
        viewModel.startSwap()
        viewModel.swapPlayer(samplePlayers[0])
        viewModel.swapPlayer(samplePlayers[1])
        advanceUntilIdle()
        assertNotNull(viewModel.uiState.value.lastSwap)

        viewModel.movePlayerToUnassigned(samplePlayers[1])
        advanceUntilIdle()

        assertNull(viewModel.uiState.value.lastSwap)
    }

    @Test
    fun `swap mode needs two active rows`() = runTest {
        loadLiveRoster(listOf(WearPlayerEntity("p1", "event1", "Alice", 0, "teamOne")))
        viewModel.startSwap()
        assertFalse(viewModel.uiState.value.swapMode)
    }

    // ── Win-chance line from the event payload ─────────────────────────────
    // The server computes teamBalance with the shared teamBalanceView and gates
    // it (ratings tracked, two teams drawn, competitive data visible). The watch
    // only renders what that payload sends — it never computes a percent itself.

    @Test
    fun `load shows the server-gated balance from the event payload`() = runTest {
        coEvery { repository.fetchTeamBalance("event1") } returns Result.success(
            TeamBalance(percent = listOf(52, 48), balanced = true),
        )
        loadLiveRoster()

        assertEquals(TeamBalance(percent = listOf(52, 48), balanced = true), viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `a lopsided draw is shown but not labelled balanced`() = runTest {
        coEvery { repository.fetchTeamBalance("event1") } returns Result.success(
            TeamBalance(percent = listOf(72, 28), balanced = false),
        )
        loadLiveRoster()

        val balance = viewModel.uiState.value.teamBalance
        assertNotNull(balance)
        assertEquals(listOf(72, 28), balance!!.percent)
        assertFalse(balance.balanced)
    }

    @Test
    fun `a played-game snapshot never shows the live draw's balance`() = runTest {
        coEvery { repository.fetchTeamBalance("event1") } returns Result.success(
            TeamBalance(percent = listOf(52, 48), balanced = true),
        )
        val snapshot = """[{"team":"Red","players":[{"name":"Alice","order":0}]},""" +
            """{"team":"Blue","players":[{"name":"Bob","order":0}]}]"""
        coEvery { gameRepository.getLatestTodayHistory("event1") } returns WearHistoryEntity(
            id = "h1",
            eventId = "event1",
            dateTime = "2026-09-11T18:00:00Z",
            scoreOne = 0,
            scoreTwo = 0,
            teamOneName = "Red",
            teamTwoName = "Blue",
            teamsSnapshot = snapshot,
            editable = false,
        )
        every { repository.observePlayers("event1") } returns flowOf(emptyList())
        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        assertTrue(viewModel.uiState.value.isReadOnly)
        assertNull(viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `a move hides the balance until the server confirms the new lineup`() = runTest {
        val before = TeamBalance(percent = listOf(52, 48), balanced = true)
        val after = TeamBalance(percent = listOf(60, 40), balanced = false)
        coEvery { repository.fetchTeamBalance("event1") } returnsMany listOf(
            Result.success(before), Result.success(after),
        )
        loadLiveRoster()
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.success(Unit)
        assertEquals(before, viewModel.uiState.value.teamBalance)

        viewModel.movePlayerToTeamOne(samplePlayers[2])
        // Optimistic state must not show the old percent against the new roster.
        assertNull(viewModel.uiState.value.teamBalance)
        advanceUntilIdle()

        assertEquals(after, viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `a load balance fetch that resolves last cannot overwrite a confirmed post-move balance`() = runTest {
        val stale = TeamBalance(percent = listOf(52, 48), balanced = true) // old lineup
        val fresh = TeamBalance(percent = listOf(60, 40), balanced = false) // confirmed new lineup
        // Hold the load-time GET open. The post-move GET returns `fresh` immediately,
        // so the load response — computed against the old lineup — resolves LAST.
        val loadGate = CompletableDeferred<Result<TeamBalance?>>()
        var calls = 0
        coEvery { repository.fetchTeamBalance("event1") } coAnswers {
            if (calls++ == 0) loadGate.await() else Result.success(fresh)
        }
        coEvery { repository.refreshTeams(any()) } returns Result.success(
            TeamsResponse(TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()), emptyList(), emptyList(), 5)
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.success(Unit)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        // Reach the gated load fetch, but do not let it finish.
        runCurrent()

        // Move before the load GET resolves: optimistic clear hides the line,
        // then the confirmed post-move GET supplies the fresh percent.
        viewModel.movePlayerToTeamOne(samplePlayers[2])
        advanceUntilIdle()
        assertEquals(fresh, viewModel.uiState.value.teamBalance)

        // The old GET arrives last and must not replace the confirmed percent.
        loadGate.complete(Result.success(stale))
        advanceUntilIdle()

        assertEquals(fresh, viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `a failed or offline move leaves the balance hidden, never stale`() = runTest {
        coEvery { repository.fetchTeamBalance("event1") } returns Result.success(
            TeamBalance(percent = listOf(52, 48), balanced = true),
        )
        loadLiveRoster()
        assertNotNull(viewModel.uiState.value.teamBalance)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.failure(RuntimeException("offline"))

        viewModel.movePlayerToTeamOne(samplePlayers[2])
        advanceUntilIdle()

        assertNull(viewModel.uiState.value.teamBalance)
        // Even though the failed move did not re-fetch, no stale percent returns.
        coVerify(exactly = 1) { repository.fetchTeamBalance("event1") }
    }

    @Test
    fun `a swap hides the balance until the server confirms`() = runTest {
        coEvery { repository.fetchTeamBalance("event1") } returns Result.success(
            TeamBalance(percent = listOf(52, 48), balanced = true),
        )
        loadLiveRoster()
        coEvery { repository.fetchTeamBalance("event1") } returns Result.success(
            TeamBalance(percent = listOf(55, 45), balanced = true),
        )
        assertNotNull(viewModel.uiState.value.teamBalance)

        viewModel.startSwap()
        viewModel.swapPlayer(samplePlayers[0])
        viewModel.swapPlayer(samplePlayers[1])
        assertNull(viewModel.uiState.value.teamBalance)
        advanceUntilIdle()

        assertEquals(TeamBalance(percent = listOf(55, 45), balanced = true), viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `a failed balance fetch leaves no percent on screen`() = runTest {
        coEvery { repository.fetchTeamBalance("event1") } returns Result.failure(RuntimeException("offline"))
        loadLiveRoster()

        assertNull(viewModel.uiState.value.teamBalance)
        assertFalse(viewModel.uiState.value.isLoading)
    }

    @Test
    fun `swap stays opt-in on a read-only game snapshot`() = runTest {
        val snapshot = """[{"team":"Red","players":[{"name":"Alice","order":0}]},""" +
            """{"team":"Blue","players":[{"name":"Bob","order":0}]}]"""
        coEvery { gameRepository.getLatestTodayHistory("event1") } returns WearHistoryEntity(
            id = "h1",
            eventId = "event1",
            dateTime = "2026-09-11T18:00:00Z",
            scoreOne = 0,
            scoreTwo = 0,
            teamOneName = "Red",
            teamTwoName = "Blue",
            teamsSnapshot = snapshot,
            editable = false,
        )
        every { repository.observePlayers("event1") } returns flowOf(emptyList())
        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        assertTrue(viewModel.uiState.value.isReadOnly)
        viewModel.startSwap()
        assertFalse(viewModel.uiState.value.swapMode)
        viewModel.swapPlayer(samplePlayers[0])
        coVerify(exactly = 0) { repository.updateTeams(any(), any(), any()) }
    }
}