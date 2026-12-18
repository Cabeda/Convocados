package dev.convocados.wear.data.repository

import dev.convocados.wear.data.api.ApiException
import dev.convocados.wear.data.api.MatchEvent
import dev.convocados.wear.data.api.MatchEventRequest
import dev.convocados.wear.data.api.MatchEventResponse
import dev.convocados.wear.data.api.MatchEventScore
import dev.convocados.wear.data.api.MatchEventsResponse
import dev.convocados.wear.data.api.WearApiClient
import dev.convocados.wear.data.local.dao.WearHistoryDao
import dev.convocados.wear.data.local.dao.WearMatchEventDao
import dev.convocados.wear.data.local.entity.WearHistoryEntity
import dev.convocados.wear.data.local.entity.WearMatchEventEntity
import io.mockk.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.io.IOException

class WearMatchEventRepositoryTest {

    private val client = mockk<WearApiClient>()
    private val dao = mockk<WearMatchEventDao>(relaxed = true)
    private val historyDao = mockk<WearHistoryDao>(relaxed = true)
    private lateinit var repository: WearMatchEventRepository

    @Before
    fun setup() {
        repository = WearMatchEventRepository(client, dao, historyDao)
        repository.nowProvider = { 1_000_000L }
    }

    private fun localGoal(
        localId: Long = 42,
        serverId: String? = null,
        team: String = "one",
        scorerName: String? = "Alice",
        pendingDelete: Boolean = false,
        idempotencyKey: String? = null,
    ) = WearMatchEventEntity(
        localId = localId,
        serverId = serverId,
        idempotencyKey = idempotencyKey,
        eventId = "e1",
        historyId = "h1",
        team = team,
        minute = 12,
        scorerName = scorerName,
        pendingDelete = pendingDelete,
        createdAt = 1_000_000L,
    )

    @Test
    fun `deriveScoreFromGoals counts unattributed own and multi goals`() {
        assertNull(deriveScoreFromGoals(emptyList()))
        val score = deriveScoreFromGoals(
            listOf(
                localGoal(team = "one", scorerName = null),
                localGoal(team = "one", scorerName = "Alice", pendingDelete = true),
                localGoal(team = "two", scorerName = "Bob").copy(count = 2),
                localGoal(team = "one", scorerName = "Cara").copy(ownGoal = true),
            ),
        )
        assertEquals(1 to 3, score)
    }

    @Test
    fun `recordGoal posts the goal and updates the cached score`() = runTest {
        val inserted = slot<WearMatchEventEntity>()
        coEvery { historyDao.getHistoryById("h1") } returns WearHistoryEntity(
            id = "h1", eventId = "e1", dateTime = "2026-01-01T00:00:00Z",
            scoreOne = 0, scoreTwo = 0, teamOneName = "Red", teamTwoName = "Blue", editable = true,
        )
        coEvery { dao.insert(capture(inserted)) } returns 42L
        coEvery { dao.getAllForHistory("e1", "h1") } returns listOf(localGoal(scorerName = "Alice"))
        coEvery {
            client.addMatchEvent("e1", "h1", any(), any())
        } returns MatchEventResponse(
            event = MatchEvent(id = "srv-1", team = "one", scorerName = "Alice"),
            score = MatchEventScore(1, 0),
        )

        val outcome = repository.recordGoal("e1", "h1", "one", 12, "p1", "Alice")

        assertEquals(42L, outcome.localId)
        assertFalse(outcome.queued)
        assertNull(outcome.error)
        assertEquals("one", inserted.captured.team)
        assertEquals(12, inserted.captured.minute)
        assertEquals("p1", inserted.captured.scorerEventPlayerId)
        coVerify {
            client.addMatchEvent(
                "e1", "h1",
                match<MatchEventRequest> {
                    it.team == "one" && it.scorerName == "Alice" && it.minute == 12 && it.scorerEventPlayerId == "p1"
                },
                inserted.captured.idempotencyKey!!,
            )
        }
        coVerify { dao.setServerId(42L, "srv-1") }
        coVerify(atLeast = 1) { historyDao.updateScore("h1", 1, 0) }
    }

    @Test
    fun `recordGoal offline keeps the goal queued locally`() = runTest {
        coEvery { historyDao.getHistoryById("h1") } returns null
        coEvery { dao.insert(any()) } returns 7L
        coEvery { dao.getAllForHistory("e1", "h1") } returns listOf(localGoal(localId = 7, team = "two", scorerName = null))
        coEvery { client.addMatchEvent("e1", "h1", any(), any()) } throws IOException("offline")

        val outcome = repository.recordGoal("e1", "h1", "two", null, null, null)

        assertEquals(7L, outcome.localId)
        assertTrue(outcome.queued)
        coVerify(exactly = 0) { dao.deleteByLocalId(any()) }
        coVerify(atLeast = 1) { historyDao.updateScore("h1", 0, 1) }
    }

    @Test
    fun `recordGoal rolls back a permanent server rejection`() = runTest {
        coEvery { historyDao.getHistoryById("h1") } returns WearHistoryEntity(
            id = "h1", eventId = "e1", dateTime = "2026-01-01T00:00:00Z",
            scoreOne = 2, scoreTwo = 1, teamOneName = "Red", teamTwoName = "Blue", editable = true,
        )
        coEvery { dao.insert(any()) } returns 9L
        coEvery { dao.getAllForHistory("e1", "h1") } returns emptyList()
        coEvery { client.addMatchEvent("e1", "h1", any(), any()) } throws ApiException(403, "Forbidden")

        val outcome = repository.recordGoal("e1", "h1", "one", null, null, "Alice")

        assertNull(outcome.localId)
        assertFalse(outcome.queued)
        assertNotNull(outcome.error)
        coVerify { dao.deleteByLocalId(9L) }
        coVerify { historyDao.updateScore("h1", 2, 1) }
    }

    @Test
    fun `undo of an unsynced goal deletes it without calling the API`() = runTest {
        coEvery { dao.getById(42L) } returns localGoal()
        coEvery { dao.getAllForHistory("e1", "h1") } returns emptyList()

        val outcome = repository.undoGoal("e1", "h1", 42L)

        assertTrue(outcome.removed)
        assertFalse(outcome.queued)
        coVerify { dao.deleteByLocalId(42L) }
        coVerify(exactly = 0) { client.deleteMatchEvent(any(), any(), any()) }
    }

    @Test
    fun `undo of a synced goal queues the delete when offline`() = runTest {
        coEvery { dao.getById(42L) } returns localGoal(serverId = "srv-1")
        coEvery { dao.getAllForHistory("e1", "h1") } returns listOf(localGoal(serverId = "srv-1", pendingDelete = true))
        coEvery { client.deleteMatchEvent("e1", "h1", "srv-1") } throws IOException("offline")

        val outcome = repository.undoGoal("e1", "h1", 42L)

        assertTrue(outcome.removed)
        assertTrue(outcome.queued)
        coVerify { dao.markPendingDelete(42L) }
        coVerify(exactly = 0) { dao.deleteByLocalId(42L) }
    }

    @Test
    fun `undo of a synced goal deletes it and adopts the server score`() = runTest {
        coEvery { dao.getById(42L) } returns localGoal(serverId = "srv-1")
        coEvery { dao.getAllForHistory("e1", "h1") } returns listOf(localGoal(serverId = "srv-1", pendingDelete = true))
        coEvery { client.deleteMatchEvent("e1", "h1", "srv-1") } returns MatchEventResponse(
            score = MatchEventScore(0, 0),
        )

        val outcome = repository.undoGoal("e1", "h1", 42L)

        assertTrue(outcome.removed)
        assertFalse(outcome.queued)
        coVerify { dao.markPendingDelete(42L) }
        coVerify { dao.deleteByLocalId(42L) }
        coVerify { historyDao.updateScore("h1", 0, 0) }
    }

    @Test
    fun `syncPendingGoals replays deletes then creates`() = runTest {
        val pendingDelete = localGoal(localId = 1, serverId = "srv-1", pendingDelete = true)
        val pendingCreate = localGoal(localId = 2, serverId = null, team = "two", scorerName = null)
        coEvery { dao.getPendingDeletes() } returns listOf(pendingDelete)
        coEvery { dao.getPendingCreates() } returns listOf(pendingCreate)
        coEvery { client.deleteMatchEvent("e1", "h1", "srv-1") } returns MatchEventResponse(
            score = MatchEventScore(0, 1),
        )
        coEvery { client.addMatchEvent("e1", "h1", any(), any()) } returns MatchEventResponse(
            event = MatchEvent(id = "srv-2"),
            score = MatchEventScore(0, 2),
        )

        val synced = repository.syncPendingGoals()

        assertEquals(2, synced)
        coVerify { dao.deleteByLocalId(1L) }
        coVerify { dao.setServerId(2L, "srv-2") }
        coVerify {
            client.addMatchEvent(
                "e1", "h1",
                match<MatchEventRequest> { it.team == "two" && it.scorerName == null && it.scorerEventPlayerId == null },
                any(),
            )
        }
    }

    @Test
    fun `refresh stores server goals and unattributed goals survive`() = runTest {
        coEvery { dao.getAllForHistory("e1", "h1") } returns emptyList()
        coEvery { client.getMatchEvents("e1", "h1") } returns MatchEventsResponse(
            events = listOf(
                MatchEvent(id = "srv-1", type = "goal", team = "one", scorerName = "Alice", minute = 5, createdAt = "2026-01-01T00:00:00Z"),
                MatchEvent(id = "srv-2", type = "goal", team = "two", scorerName = null, minute = 7, createdAt = "2026-01-01T00:01:00Z"),
            ),
            score = MatchEventScore(1, 1),
        )

        val result = repository.refresh("e1", "h1")

        assertTrue(result.isSuccess)
        coVerify { dao.deleteSyncedForHistory("e1", "h1") }
        coVerify {
            dao.insert(match {
                it.serverId == "srv-2" && it.team == "two" && it.scorerName == null && it.scorerEventPlayerId == null
            })
        }
        coVerify { historyDao.updateScore("h1", 1, 1) }
    }

    @Test
    fun `sync replays a pending create with its stored idempotency key`() = runTest {
        val pending = localGoal(localId = 2, team = "one", idempotencyKey = "key-abc")
        coEvery { dao.getPendingDeletes() } returns emptyList()
        coEvery { dao.getPendingCreates() } returns listOf(pending)
        coEvery { client.addMatchEvent("e1", "h1", any(), "key-abc") } returns MatchEventResponse(
            event = MatchEvent(id = "srv-1"),
            score = MatchEventScore(1, 0),
        )

        assertEquals(1, repository.syncPendingGoals())

        coVerify { dao.setServerId(2L, "srv-1") }
    }

    @Test
    fun `sync discards a permanently rejected pending create`() = runTest {
        val pending = localGoal(localId = 2, team = "one", idempotencyKey = "key-abc")
        coEvery { dao.getPendingDeletes() } returns emptyList()
        coEvery { dao.getPendingCreates() } returns listOf(pending)
        coEvery { dao.getAllForHistory("e1", "h1") } returns emptyList()
        coEvery { client.addMatchEvent("e1", "h1", any(), any()) } throws ApiException(403, "Forbidden")

        assertEquals(0, repository.syncPendingGoals())

        coVerify { dao.deleteByLocalId(2L) }
        coVerify { historyDao.updateScore("h1", 0, 0) }
    }

    @Test
    fun `sync restores a goal whose queued delete is permanently rejected`() = runTest {
        val pending = localGoal(localId = 1, serverId = "srv-1", pendingDelete = true)
        coEvery { dao.getPendingDeletes() } returns listOf(pending)
        coEvery { dao.getPendingCreates() } returns emptyList()
        coEvery { dao.getAllForHistory("e1", "h1") } returns listOf(localGoal(localId = 1, serverId = "srv-1"))
        coEvery { client.deleteMatchEvent("e1", "h1", "srv-1") } throws ApiException(403, "Forbidden")

        assertEquals(0, repository.syncPendingGoals())

        coVerify { dao.clearPendingDelete(1L) }
        coVerify(exactly = 0) { dao.deleteByLocalId(1L) }
        coVerify { historyDao.updateScore("h1", 1, 0) }
    }

    @Test
    fun `sync drops a pending create that exhausted its retries`() = runTest {
        val pending = localGoal(localId = 3, team = "one", idempotencyKey = "key-c").copy(retryCount = 8)
        coEvery { dao.getPendingDeletes() } returns emptyList()
        coEvery { dao.getPendingCreates() } returns listOf(pending)
        coEvery { dao.getAllForHistory("e1", "h1") } returns emptyList()

        assertEquals(0, repository.syncPendingGoals())

        coVerify { dao.deleteByLocalId(3L) }
        coVerify(exactly = 0) { client.addMatchEvent(any(), any(), any(), any()) }
    }
}
