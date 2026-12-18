package dev.convocados.wear.data.repository

import dev.convocados.wear.data.api.ApiException
import dev.convocados.wear.data.api.EventBalanceResponse
import dev.convocados.wear.data.api.SessionExpiredException
import dev.convocados.wear.data.api.TeamBalance
import dev.convocados.wear.data.api.TeamsResponse
import dev.convocados.wear.data.api.TeamInfo
import dev.convocados.wear.data.api.TeamPlayer
import dev.convocados.wear.data.api.WearApiClient
import dev.convocados.wear.data.local.dao.PendingActionDao
import dev.convocados.wear.data.local.dao.PendingRosterChangeDao
import dev.convocados.wear.data.local.dao.WearGameDao
import dev.convocados.wear.data.local.dao.WearPlayerDao
import dev.convocados.wear.data.local.entity.PendingActionEntity
import dev.convocados.wear.data.local.entity.PendingRosterChangeEntity
import dev.convocados.wear.data.local.entity.WearHistoryEntity
import dev.convocados.wear.data.local.entity.WearPlayerEntity
import io.mockk.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.runTest
import java.io.IOException
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class WearTeamRepositoryTest {

    private val client = mockk<WearApiClient>()
    private val playerDao = mockk<WearPlayerDao>(relaxed = true)
    private val gameDao = mockk<WearGameDao>(relaxed = true)
    private val pendingRosterChangeDao = mockk<PendingRosterChangeDao>(relaxed = true)
    private val pendingActionDao = mockk<PendingActionDao>(relaxed = true)

    private lateinit var repository: WearTeamRepository

    @Before
    fun setup() {
        repository = WearTeamRepository(client, playerDao, gameDao, pendingRosterChangeDao, pendingActionDao)
    }

    @Test
    fun `refreshTeams fetches and caches players`() = runTest {
        val response = TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2", players = listOf(TeamPlayer("p2", "Bob", 0))),
            unassigned = listOf(TeamPlayer("p3", "Charlie", 0)),
            bench = emptyList(),
            maxPlayers = 10,
        )
        coEvery { client.getTeams("e1") } returns response

        val result = repository.refreshTeams("e1")

        assertTrue(result.isSuccess)
        coVerify { playerDao.refreshPlayers("e1", any()) }
    }

    @Test
    fun `refreshTeams caches the custom team names`() = runTest {
        val response = TeamsResponse(
            teamOne = TeamInfo(name = "Whites", players = emptyList()),
            teamTwo = TeamInfo(name = "Blues", players = emptyList()),
            unassigned = emptyList(),
            bench = emptyList(),
            maxPlayers = 10,
        )
        coEvery { client.getTeams("e1") } returns response

        repository.refreshTeams("e1")

        coVerify { gameDao.updateTeamNames("e1", "Whites", "Blues") }
    }

    @Test
    fun `refreshTeams returns failure on error`() = runTest {
        coEvery { client.getTeams("e1") } throws Exception("Network error")

        val result = repository.refreshTeams("e1")

        assertTrue(result.isFailure)
    }

    @Test
    fun `updateTeams updates local cache optimistically`() = runTest {
        val players = listOf(
            WearPlayerEntity("p1", "e1", "Alice", 0, "unassigned"),
            WearPlayerEntity("p2", "e1", "Bob", 0, "unassigned"),
        )
        coEvery { playerDao.observePlayers("e1") } returns flowOf(players)
        coEvery { client.updateTeams(any(), any()) } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2", players = listOf(TeamPlayer("p2", "Bob", 0))),
            unassigned = emptyList(),
            bench = emptyList(),
            maxPlayers = 10,
        )
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2", players = listOf(TeamPlayer("p2", "Bob", 0))),
            unassigned = emptyList(),
            bench = emptyList(),
            maxPlayers = 10,
        )

        val result = repository.updateTeams("e1", listOf("p1"), listOf("p2"))

        assertTrue(result.isSuccess)
        coVerify { playerDao.refreshPlayers("e1", any()) }
    }

    @Test
    fun `a successful roster write supersedes the queued changes for the event`() = runTest {
        coEvery { playerDao.observePlayers("e1") } returns flowOf(
            listOf(WearPlayerEntity("p1", "e1", "Alice", 0, "unassigned")),
        )
        coEvery { client.updateTeams(any(), any()) } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )

        repository.updateTeams("e1", listOf("p1"), emptyList())

        // The full-roster write makes every older queued change obsolete; a
        // replay of one would undo it (the reviewer's stale-roster race).
        coVerify { pendingRosterChangeDao.deleteByEventId("e1") }
    }

    @Test
    fun `updateTeams never sends a locally-added player id`() = runTest {
        val localId = WearPlayerEntity.LOCAL_PREFIX + "key"
        val players = listOf(
            WearPlayerEntity("p1", "e1", "Alice", 0, "unassigned"),
            WearPlayerEntity(localId, "e1", "Bob", Int.MAX_VALUE, "unassigned"),
        )
        coEvery { playerDao.observePlayers("e1") } returns flowOf(players)
        coEvery { client.updateTeams(any(), any()) } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )

        repository.updateTeams("e1", listOf("p1", localId), emptyList())

        coVerify {
            client.updateTeams(
                "e1",
                match { it.teamOnePlayerIds == listOf("p1") && it.teamTwoPlayerIds.isEmpty() },
            )
        }
    }

    @Test
    fun `updateTeams queues roster change on failure`() = runTest {
        val players = listOf(
            WearPlayerEntity("p1", "e1", "Alice", 0, "unassigned"),
        )
        coEvery { playerDao.observePlayers("e1") } returns flowOf(players)
        coEvery { client.updateTeams(any(), any()) } throws Exception("Offline")

        val result = repository.updateTeams("e1", listOf("p1"), emptyList())

        assertTrue(result.isFailure)
        coVerify { pendingRosterChangeDao.insert(any()) }
    }

    // --- #1343 offline queue: add player ---

    @Test
    fun `addPlayer posts with an idempotency key and refreshes teams`() = runTest {
        coEvery { client.addPlayer("e1", any(), any()) } just Runs
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )

        val result = repository.addPlayer("e1", "Alice")

        assertEquals(AddPlayerOutcome.ADDED, result.getOrNull())
        coVerify { client.addPlayer("e1", match { it.name == "Alice" }, match { it.isNotBlank() }) }
    }

    @Test
    fun `addPlayer queues a pending action when the network is unavailable`() = runTest {
        coEvery { client.addPlayer("e1", any(), any()) } throws IOException("Offline")

        val result = repository.addPlayer("e1", "Alice")

        assertEquals(AddPlayerOutcome.QUEUED, result.getOrNull())
        coVerify {
            pendingActionDao.insert(
                match {
                    it.kind == PendingActionEntity.KIND_ADD_PLAYER &&
                        it.eventId == "e1" &&
                        it.playerName == "Alice" &&
                        it.idempotencyKey?.isNotBlank() == true
                },
            )
        }
        // The roster must show the add immediately, under a local id.
        coVerify {
            playerDao.insertAll(
                match { rows ->
                    rows.single().let {
                        it.name == "Alice" &&
                            it.eventId == "e1" &&
                            it.id.startsWith(WearPlayerEntity.LOCAL_PREFIX)
                    }
                },
            )
        }
    }

    @Test
    fun `addPlayer queues but asks for a sign-in when the session expired`() = runTest {
        coEvery { client.addPlayer(any(), any(), any()) } throws SessionExpiredException("Refresh rejected (400)")

        val result = repository.addPlayer("e1", "Alice")

        assertEquals(AddPlayerOutcome.QUEUED_SIGN_IN_REQUIRED, result.getOrNull())
        coVerify { pendingActionDao.insert(match { it.playerName == "Alice" }) }
    }

    @Test
    fun `addPlayer does not queue a permanent server rejection`() = runTest {
        coEvery { client.addPlayer("e1", any(), any()) } throws ApiException(403, "Game ended")

        val result = repository.addPlayer("e1", "Alice")

        assertTrue(result.isFailure)
        coVerify(exactly = 0) { pendingActionDao.insert(any()) }
    }

    @Test
    fun `observePendingAddNames delegates to the queue`() = runTest {
        coEvery { pendingActionDao.observeAddNames("e1") } returns flowOf(listOf("Alice"))

        assertEquals(listOf("Alice"), repository.observePendingAddNames("e1").first())
    }

    @Test
    fun `syncPendingAddPlayers replays with the stored idempotency key and deletes on success`() = runTest {
        val action = PendingActionEntity(
            id = 7L,
            kind = PendingActionEntity.KIND_ADD_PLAYER,
            eventId = "e1",
            playerName = "Alice",
            idempotencyKey = "stored-key",
        )
        coEvery { pendingActionDao.getByKind(PendingActionEntity.KIND_ADD_PLAYER) } returns listOf(action)
        coEvery { client.addPlayer(any(), any(), any()) } just Runs
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1"),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )

        val synced = repository.syncPendingAddPlayers()

        assertEquals(1, synced)
        coVerify { client.addPlayer("e1", match { it.name == "Alice" }, "stored-key") }
        coVerify { pendingActionDao.deleteById(7L) }
    }

    @Test
    fun `an offline add keeps the team the organizer assigned before reconnect`() = runTest {
        val localId = WearPlayerEntity.LOCAL_PREFIX + "k1"
        val action = PendingActionEntity(
            id = 12L,
            kind = PendingActionEntity.KIND_ADD_PLAYER,
            eventId = "e1",
            playerName = "Alice",
            idempotencyKey = "k1",
        )
        val rosterAfterAdopt = listOf(
            WearPlayerEntity("p1", "e1", "Alice", 0, "unassigned"),
            WearPlayerEntity("p2", "e1", "Bob", 1, "unassigned"),
        )
        coEvery { pendingActionDao.getByKind(PendingActionEntity.KIND_ADD_PLAYER) } returns listOf(action)
        coEvery { playerDao.getById(localId) } returns WearPlayerEntity(
            localId, "e1", "Alice", Int.MAX_VALUE, "teamOne",
        )
        coEvery { playerDao.observePlayers("e1") } returns flowOf(rosterAfterAdopt)
        coEvery { client.addPlayer(any(), any(), any()) } just Runs
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2"),
            unassigned = listOf(TeamPlayer("p2", "Bob", 1)),
            maxPlayers = 10,
        )
        coEvery { client.updateTeams(any(), any()) } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2"),
            unassigned = listOf(TeamPlayer("p2", "Bob", 1)),
            maxPlayers = 10,
        )

        assertEquals(1, repository.syncPendingAddPlayers())

        // The local echo is gone, the adopted server player is back on team one,
        // and the stale queued change (queued before the add landed) cannot
        // replay over it.
        coVerify { playerDao.deleteById(localId) }
        coVerify { pendingRosterChangeDao.deleteByEventId("e1") }
        coVerify { client.updateTeams("e1", match { it.teamOnePlayerIds == listOf("p1") && it.teamTwoPlayerIds.isEmpty() }) }
    }

    @Test
    fun `an add whose roster refresh fails stays queued so the assignment is not lost`() = runTest {
        val localId = WearPlayerEntity.LOCAL_PREFIX + "k2"
        val action = PendingActionEntity(
            id = 13L,
            kind = PendingActionEntity.KIND_ADD_PLAYER,
            eventId = "e1",
            playerName = "Alice",
            idempotencyKey = "k2",
        )
        coEvery { pendingActionDao.getByKind(PendingActionEntity.KIND_ADD_PLAYER) } returns listOf(action)
        coEvery { playerDao.getById(localId) } returns WearPlayerEntity(
            localId, "e1", "Alice", Int.MAX_VALUE, "teamOne",
        )
        coEvery { client.addPlayer(any(), any(), any()) } just Runs
        coEvery { client.getTeams("e1") } throws IOException("Dropped after the add")

        // Counts adopted adds only: the create landed, but the roster is unknown.
        assertEquals(0, repository.syncPendingAddPlayers())

        // No server ids yet: keep the action (idempotent replay) and the echo.
        coVerify { pendingActionDao.incrementRetry(13L) }
        coVerify(exactly = 0) { pendingActionDao.deleteById(13L) }
        coVerify(exactly = 0) { playerDao.deleteById(localId) }
    }

    @Test
    fun `an offline add does not undo another player's queued move`() = runTest {
        val localId = WearPlayerEntity.LOCAL_PREFIX + "k3"
        val action = PendingActionEntity(
            id = 14L,
            kind = PendingActionEntity.KIND_ADD_PLAYER,
            eventId = "e1",
            playerName = "Bob",
            idempotencyKey = "k3",
        )
        val queuedMove = PendingRosterChangeEntity(
            id = 1L,
            eventId = "e1",
            teamOnePlayerIds = "[\"p1\"]",
            teamTwoPlayerIds = "[]",
        )
        coEvery { pendingActionDao.getByKind(PendingActionEntity.KIND_ADD_PLAYER) } returns listOf(action)
        coEvery { playerDao.getById(localId) } returns WearPlayerEntity(
            localId, "e1", "Bob", Int.MAX_VALUE, "teamTwo",
        )
        coEvery { pendingRosterChangeDao.getByEvent("e1") } returns listOf(queuedMove)
        coEvery { playerDao.observePlayers("e1") } returns flowOf(
            listOf(
                WearPlayerEntity("p1", "e1", "Alice", 0, "unassigned"),
                WearPlayerEntity("p2", "e1", "Bob", 1, "unassigned"),
            ),
        )
        coEvery { client.addPlayer(any(), any(), any()) } just Runs
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1"),
            teamTwo = TeamInfo(name = "Team 2"),
            unassigned = listOf(TeamPlayer("p1", "Alice", 0), TeamPlayer("p2", "Bob", 1)),
            maxPlayers = 10,
        )
        coEvery { client.updateTeams(any(), any()) } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2", players = listOf(TeamPlayer("p2", "Bob", 1))),
            maxPlayers = 10,
        )

        repository.syncPendingAddPlayers()

        // Alice's offline move survives: the adopted add merges into the queued
        // intent instead of rebuilding a roster from the refreshed server state.
        coVerify {
            client.updateTeams(
                "e1",
                match { it.teamOnePlayerIds == listOf("p1") && it.teamTwoPlayerIds == listOf("p2") },
            )
        }
    }

    @Test
    fun `syncPendingAddPlayers discards the queued add and refetches when the server wins`() = runTest {
        var action = PendingActionEntity(
            id = 8L,
            kind = PendingActionEntity.KIND_ADD_PLAYER,
            eventId = "e1",
            playerName = "Alice",
            idempotencyKey = "stored-key",
        )
        // 409 (open-pickup conflict) and 403 (game ended) are reachable
        // business answers: the add cannot apply, so it is dropped.
        var id = 8L
        for (code in listOf(409, 403)) {
            action = action.copy(id = id)
            coEvery { pendingActionDao.getByKind(PendingActionEntity.KIND_ADD_PLAYER) } returns listOf(action)
            coEvery { client.addPlayer(any(), any(), any()) } throws ApiException(code, "rejected")
            coEvery { client.getTeams("e1") } returns TeamsResponse(
                teamOne = TeamInfo(name = "Team 1"),
                teamTwo = TeamInfo(name = "Team 2"),
                maxPlayers = 10,
            )

            val synced = repository.syncPendingAddPlayers()

            assertEquals(0, synced)
            coVerify { pendingActionDao.deleteById(id) }
            coVerify { client.getTeams("e1") }
            id++
        }
    }

    @Test
    fun `syncPendingAddPlayers keeps the queued add when the session expired`() = runTest {
        var id = 11L
        val errors = listOf<Exception>(
            ApiException(401, "unauthorized"),
            SessionExpiredException("Refresh rejected (400)"),
        )
        for (error in errors) {
            val action = PendingActionEntity(
                id = id,
                kind = PendingActionEntity.KIND_ADD_PLAYER,
                eventId = "e1",
                playerName = "Alice",
                idempotencyKey = "stored-key",
            )
            coEvery { pendingActionDao.getByKind(PendingActionEntity.KIND_ADD_PLAYER) } returns listOf(action)
            coEvery { client.addPlayer(any(), any(), any()) } throws error

            val synced = repository.syncPendingAddPlayers()

            assertEquals(0, synced)
            coVerify { pendingActionDao.incrementRetry(id) }
            coVerify(exactly = 0) { pendingActionDao.deleteById(id) }
            id++
        }
    }

    @Test
    fun `a capped add is skipped unless a sign-in can still drain it`() = runTest {
        val capped = PendingActionEntity(id = 99L, kind = PendingActionEntity.KIND_ADD_PLAYER, eventId = "e1", playerName = "Alice", idempotencyKey = "stuck-key", retryCount = 8)
        val blocked = capped.copy(id = 102L, playerName = "Bob", idempotencyKey = "blocked-key", needsSignIn = true)
        coEvery { pendingActionDao.getByKind(PendingActionEntity.KIND_ADD_PLAYER) } returns listOf(capped, blocked)
        coEvery { client.addPlayer(any(), any(), any()) } just Runs
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1"),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )

        assertEquals(1, repository.syncPendingAddPlayers())

        coVerify(exactly = 0) { client.addPlayer("e1", match { it.name == "Alice" }, "stuck-key") }
        coVerify { client.addPlayer("e1", match { it.name == "Bob" }, "blocked-key") }
        coVerify { pendingActionDao.deleteById(102L) }
        coVerify(exactly = 0) { pendingActionDao.deleteById(99L) }
    }

    @Test
    fun `discardStuckAdds removes a capped add and its offline echo`() = runTest {
        val stale = PendingActionEntity(id = 100L, kind = PendingActionEntity.KIND_ADD_PLAYER, eventId = "e1", playerName = "Alice", idempotencyKey = "k1", retryCount = 8)
        val fresh = stale.copy(id = 101L, playerName = "Bob", idempotencyKey = "k2", retryCount = 2)
        coEvery { pendingActionDao.getAll() } returns listOf(stale, fresh)

        repository.discardStuckAdds()

        coVerify { playerDao.deleteById(WearPlayerEntity.LOCAL_PREFIX + "k1") }
        coVerify { pendingActionDao.deleteById(100L) }
        coVerify(exactly = 0) { playerDao.deleteById(WearPlayerEntity.LOCAL_PREFIX + "k2") }
        coVerify(exactly = 0) { pendingActionDao.deleteById(101L) }
    }

    @Test
    fun `a server-assigned adopted add supersedes the stale queued change`() = runTest {
        val localId = WearPlayerEntity.LOCAL_PREFIX + "k4"
        val action = PendingActionEntity(id = 15L, kind = PendingActionEntity.KIND_ADD_PLAYER, eventId = "e1", playerName = "Alice", idempotencyKey = "k4")
        coEvery { pendingActionDao.getByKind(PendingActionEntity.KIND_ADD_PLAYER) } returns listOf(action)
        coEvery { playerDao.getById(localId) } returns WearPlayerEntity(
            localId, "e1", "Alice", Int.MAX_VALUE, "teamOne",
        )
        // The phone assigned Alice in the same round-trip, so the refreshed
        // server roster no longer has her unassigned.
        coEvery { playerDao.observePlayers("e1") } returns flowOf(
            listOf(WearPlayerEntity("p1", "e1", "Alice", 0, "teamOne")),
        )
        coEvery { client.addPlayer(any(), any(), any()) } just Runs
        coEvery { client.getTeams("e1") } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1", players = listOf(TeamPlayer("p1", "Alice", 0))),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )

        assertEquals(1, repository.syncPendingAddPlayers())

        // Server wins, but the stale pre-add roster change must not replay and
        // drop the player the phone just assigned.
        coVerify { pendingRosterChangeDao.deleteByEventId("e1") }
        coVerify(exactly = 0) { client.updateTeams(any(), any()) }
    }

    @Test
    fun `rosterForScore reads the active game snapshot by name`() = runTest {
        val history = WearHistoryEntity(
            id = "h1", eventId = "e1", dateTime = "2026-01-01T00:00:00Z",
            scoreOne = 0, scoreTwo = 0, teamOneName = "Red", teamTwoName = "Blue",
            editable = true,
            teamsSnapshot = """[{"team":"Red","players":[{"name":"Alice","order":0}]},{"team":"Blue","players":[{"name":"Bob","order":0},{"name":"Cara","order":1}]}]""",
        )

        val roster = repository.rosterForScore("e1", history)

        assertEquals(ScoreRoster(listOf(ScorePlayer(null, "Alice")), listOf(ScorePlayer(null, "Bob"), ScorePlayer(null, "Cara"))), roster)
        coVerify(exactly = 0) { client.getTeams(any()) }
    }

    @Test
    fun `rosterForScore uses live roster ids and drops local ids`() = runTest {
        coEvery { playerDao.observePlayers("e1") } returns flowOf(
            listOf(
                WearPlayerEntity("p1", "e1", "Alice", 0, "teamOne"),
                WearPlayerEntity("${WearPlayerEntity.LOCAL_PREFIX}key", "e1", "Bob", 1, "teamOne"),
                WearPlayerEntity("p2", "e1", "Cara", 0, "teamTwo"),
                WearPlayerEntity("p3", "e1", "Dan", 0, "unassigned"),
            ),
        )

        val roster = repository.rosterForScore("e1", null)

        assertEquals(
            ScoreRoster(
                teamOne = listOf(ScorePlayer("p1", "Alice"), ScorePlayer(null, "Bob")),
                teamTwo = listOf(ScorePlayer("p2", "Cara")),
            ),
            roster,
        )
        assertTrue(roster.hasPlayers)
    }

    // ── #1441 in-game substitution: offline survival ──────────────────────
    // The swap is a full-roster write, so it takes the same durable offline
    // path as a queued add_player: queue on failure, replay on reconnect.

    @Test
    fun `a substitution survives offline and replays on reconnect`() = runTest {
        coEvery { playerDao.observePlayers("e1") } returns flowOf(
            listOf(
                WearPlayerEntity("p1", "e1", "Alice", 0, "teamOne"),
                WearPlayerEntity("p2", "e1", "Bob", 1, "teamTwo"),
            ),
        )
        coEvery { client.updateTeams(any(), any()) } throws IOException("Offline")

        // Swapping the two rows is one write of the exchanged team lists.
        val offline = repository.updateTeams("e1", listOf("p2"), listOf("p1"))
        assertTrue(offline.isFailure)
        coVerify { pendingRosterChangeDao.insert(match { it.eventId == "e1" }) }

        // Reconnected: the queued write replays and is dropped once accepted.
        val queued = PendingRosterChangeEntity(
            id = 21L,
            eventId = "e1",
            teamOnePlayerIds = "[\"p2\"]",
            teamTwoPlayerIds = "[\"p1\"]",
        )
        coEvery { pendingRosterChangeDao.getAll() } returns listOf(queued)
        coEvery { client.updateTeams(any(), any()) } returns TeamsResponse(
            teamOne = TeamInfo(name = "Team 1"),
            teamTwo = TeamInfo(name = "Team 2"),
            maxPlayers = 10,
        )

        assertEquals(1, repository.syncPendingRosterChanges())
        coVerify {
            client.updateTeams(
                "e1",
                match { it.teamOnePlayerIds == listOf("p2") && it.teamTwoPlayerIds == listOf("p1") },
            )
        }
        coVerify { pendingRosterChangeDao.delete(queued) }
    }

    // ── Win-chance line: read from the server-gated event payload ──────────

    @Test
    fun `fetchTeamBalance reads the event payload's balance`() = runTest {
        coEvery { client.getEventBalance("e1") } returns EventBalanceResponse(
            TeamBalance(percent = listOf(52, 48), balanced = true),
        )

        val result = repository.fetchTeamBalance("e1")

        assertTrue(result.isSuccess)
        assertEquals(TeamBalance(percent = listOf(52, 48), balanced = true), result.getOrNull())
    }

    @Test
    fun `fetchTeamBalance stays hidden when the server gates it off`() = runTest {
        coEvery { client.getEventBalance("e1") } returns EventBalanceResponse(teamBalance = null)

        val result = repository.fetchTeamBalance("e1")

        assertTrue(result.isSuccess)
        assertNull(result.getOrNull())
    }

    @Test
    fun `fetchTeamBalance rejects a malformed percent rather than showing it`() = runTest {
        coEvery { client.getEventBalance("e1") } returns EventBalanceResponse(
            TeamBalance(percent = listOf(52), balanced = true),
        )

        val result = repository.fetchTeamBalance("e1")

        assertTrue(result.isSuccess)
        assertNull(result.getOrNull())
    }

    @Test
    fun `fetchTeamBalance returns failure when the payload is unreachable`() = runTest {
        coEvery { client.getEventBalance("e1") } throws IOException("offline")

        assertTrue(repository.fetchTeamBalance("e1").isFailure)
    }
}
