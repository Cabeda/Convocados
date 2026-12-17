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

    // ── teamBalance: the server-gated line threaded to the teams screen ────

    @Test
    fun `load applies the balance line from the live teams response`() = runTest {
        coEvery { repository.refreshTeams("event1") } returns Result.success(
            TeamsResponse(
                TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()),
                emptyList(), emptyList(), 5,
                teamBalance = TeamBalance(listOf(52, 48), true),
            )
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        assertEquals(TeamBalance(listOf(52, 48), true), viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `read-only played-game snapshot never shows the next draw's balance`() = runTest {
        val snapshot = """[{"team":"Red","players":[{"name":"Alice","order":0}]},""" +
            """{"team":"Blue","players":[{"name":"Bob","order":0}]}]"""
        coEvery { gameRepository.getLatestTodayHistory("event1") } returns WearHistoryEntity(
            id = "h1", eventId = "event1", dateTime = "2026-01-01T00:00:00Z",
            scoreOne = 1, scoreTwo = 0, teamOneName = "Red", teamTwoName = "Blue",
            editable = false, teamsSnapshot = snapshot,
        )
        // Even when a live fetch would have carried one, the snapshot must not.
        coEvery { repository.refreshTeams("event1") } returns Result.success(
            TeamsResponse(
                TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()),
                emptyList(), emptyList(), 5,
                teamBalance = TeamBalance(listOf(52, 48), true),
            )
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        assertTrue(viewModel.uiState.value.isReadOnly)
        assertNull(viewModel.uiState.value.teamBalance)
        coVerify(exactly = 0) { repository.refreshTeams("event1") }
    }

    @Test
    fun `malformed played-game snapshot clears the balance`() = runTest {
        coEvery { gameRepository.getLatestTodayHistory("event1") } returns WearHistoryEntity(
            id = "h2", eventId = "event1", dateTime = "2026-01-01T00:00:00Z",
            scoreOne = null, scoreTwo = null, teamOneName = "Red", teamTwoName = "Blue",
            editable = false, teamsSnapshot = "not-json",
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        assertTrue(viewModel.uiState.value.isReadOnly)
        assertNull(viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `offline load with no refresh keeps the balance hidden`() = runTest {
        coEvery { repository.refreshTeams("event1") } returns Result.failure(RuntimeException("offline"))
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { gameRepository.getGame("event1") } returns null

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()

        assertFalse(viewModel.uiState.value.isLoading)
        assertNull(viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `successful move refreshes the balance for the new lineup`() = runTest {
        coEvery { repository.refreshTeams("event1") } returns Result.success(
            TeamsResponse(
                TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()),
                maxPlayers = 5, teamBalance = TeamBalance(listOf(52, 48), true),
            )
        ) andThen Result.success(
            TeamsResponse(
                TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()),
                maxPlayers = 5, teamBalance = TeamBalance(listOf(61, 39), false),
            )
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.success(Unit)

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()
        assertEquals(TeamBalance(listOf(52, 48), true), viewModel.uiState.value.teamBalance)

        viewModel.movePlayerToTeamOne(samplePlayers[2])
        advanceUntilIdle()

        assertEquals(TeamBalance(listOf(61, 39), false), viewModel.uiState.value.teamBalance)
    }

    @Test
    fun `failed move leaves the balance hidden rather than stale`() = runTest {
        coEvery { repository.refreshTeams("event1") } returns Result.success(
            TeamsResponse(
                TeamInfo("Red", emptyList()), TeamInfo("Blue", emptyList()),
                maxPlayers = 5, teamBalance = TeamBalance(listOf(52, 48), true),
            )
        )
        every { repository.observePlayers("event1") } returns flowOf(samplePlayers)
        coEvery { repository.updateTeams(any(), any(), any()) } returns Result.failure(RuntimeException("offline"))

        viewModel = TeamsViewModel(repository, gameRepository, checkInStore, workManager)
        viewModel.load("event1")
        advanceUntilIdle()
        assertNotNull(viewModel.uiState.value.teamBalance)

        viewModel.movePlayerToTeamOne(samplePlayers[2])
        advanceUntilIdle()

        assertFalse(viewModel.uiState.value.saved)
        assertNull(viewModel.uiState.value.teamBalance)
    }
}