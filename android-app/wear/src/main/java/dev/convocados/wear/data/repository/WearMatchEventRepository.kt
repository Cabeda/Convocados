package dev.convocados.wear.data.repository

import android.util.Log
import dev.convocados.wear.data.api.ApiException
import dev.convocados.wear.data.api.MatchEventRequest
import dev.convocados.wear.data.api.WearApiClient
import dev.convocados.wear.data.api.isRetryableLater
import dev.convocados.wear.data.local.dao.WearHistoryDao
import dev.convocados.wear.data.local.dao.WearMatchEventDao
import dev.convocados.wear.data.local.entity.WearHistoryEntity
import dev.convocados.wear.data.local.entity.WearMatchEventEntity
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Instant
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton

data class GoalRecordOutcome(
    val localId: Long?,
    val queued: Boolean,
    val error: Throwable? = null,
)

data class GoalUndoOutcome(
    val removed: Boolean,
    val queued: Boolean = false,
    val error: Throwable? = null,
)

/**
 * Live watch goal capture (ADR 0039 amendment). Goals are persisted first so
 * an offline tap is never lost, then pushed to the match-events API; undoing a
 * goal removes it locally and queues the server delete.
 */
@Singleton
class WearMatchEventRepository @Inject constructor(
    private val client: WearApiClient,
    private val matchEventDao: WearMatchEventDao,
    private val historyDao: WearHistoryDao,
) {
    private val mutex = Mutex()

    @Volatile
    var nowProvider: () -> Long = { System.currentTimeMillis() }

    fun observeGoals(eventId: String, historyId: String): Flow<List<WearMatchEventEntity>> =
        matchEventDao.observeGoals(eventId, historyId)

    fun observePendingCount(eventId: String): Flow<Int> =
        matchEventDao.observePendingCount(eventId)

    suspend fun refresh(eventId: String, historyId: String): Result<Unit> = mutex.withLock {
        if (historyId.startsWith(WearHistoryEntity.LOCAL_START_PREFIX)) return@withLock Result.success(Unit)
        try {
            val response = client.getMatchEvents(eventId, historyId)
            val pendingDeletes = matchEventDao.getAllForHistory(eventId, historyId)
                .filter { it.pendingDelete }
                .mapNotNull { it.serverId }
                .toSet()
            matchEventDao.deleteSyncedForHistory(eventId, historyId)
            for (event in response.events) {
                if (event.type != "goal" || event.id in pendingDeletes) continue
                matchEventDao.insert(
                    WearMatchEventEntity(
                        serverId = event.id,
                        eventId = eventId,
                        historyId = historyId,
                        team = event.team,
                        minute = event.minute,
                        count = event.count.coerceAtLeast(1),
                        ownGoal = event.ownGoal,
                        scorerEventPlayerId = event.scorerEventPlayerId,
                        scorerName = event.scorerName,
                        createdAt = parseMillis(event.createdAt),
                    ),
                )
            }
            val local = matchEventDao.getAllForHistory(eventId, historyId)
            val hasPending = local.any { it.serverId == null || it.pendingDelete }
            if (hasPending) {
                updateCachedScore(eventId, historyId, resetWhenEmpty = true)
            } else {
                response.score?.let { historyDao.updateScore(historyId, it.teamOne, it.teamTwo) }
                    ?: deriveScoreFromGoals(local)?.let {
                        historyDao.updateScore(historyId, it.first, it.second)
                    }
            }
            Result.success(Unit)
        } catch (e: Exception) {
            Log.w("WearMatchEventRepo", "Failed to refresh goals for $historyId", e)
            Result.failure(e)
        }
    }

    suspend fun recordGoal(
        eventId: String,
        historyId: String,
        team: String,
        minute: Int?,
        scorerPlayerId: String?,
        scorerName: String?,
    ): GoalRecordOutcome = mutex.withLock {
        val prior = historyDao.getHistoryById(historyId)
        val idempotencyKey = UUID.randomUUID().toString()
        val localId = matchEventDao.insert(
            WearMatchEventEntity(
                idempotencyKey = idempotencyKey,
                eventId = eventId,
                historyId = historyId,
                team = team,
                minute = minute,
                scorerEventPlayerId = scorerPlayerId,
                scorerName = scorerName,
                createdAt = nowProvider(),
            ),
        )
        updateCachedScore(eventId, historyId, resetWhenEmpty = true)
        if (historyId.startsWith(WearHistoryEntity.LOCAL_START_PREFIX)) {
            return@withLock GoalRecordOutcome(localId, queued = true)
        }
        try {
            val response = client.addMatchEvent(
                eventId,
                historyId,
                MatchEventRequest(
                    team = team,
                    minute = minute,
                    scorerEventPlayerId = scorerPlayerId,
                    scorerName = scorerName,
                ),
                idempotencyKey = idempotencyKey,
            )
            val serverId = response.event?.id
            if (serverId != null) {
                matchEventDao.setServerId(localId, serverId)
            } else {
                return@withLock GoalRecordOutcome(localId, queued = true)
            }
            response.score?.let { historyDao.updateScore(historyId, it.teamOne, it.teamTwo) }
                ?: updateCachedScore(eventId, historyId, resetWhenEmpty = true)
            GoalRecordOutcome(localId, queued = false)
        } catch (e: Exception) {
            if (e.isRetryableLater()) {
                Log.w("WearMatchEventRepo", "Goal queued for sync", e)
                GoalRecordOutcome(localId, queued = true)
            } else {
                // Permanent rejection: the goal never happened server-side.
                matchEventDao.deleteByLocalId(localId)
                if (prior != null) {
                    historyDao.updateScore(historyId, prior.scoreOne, prior.scoreTwo)
                }
                Log.w("WearMatchEventRepo", "Goal rejected by server", e)
                GoalRecordOutcome(localId = null, queued = false, error = e)
            }
        }
    }

    suspend fun undoGoal(eventId: String, historyId: String, localId: Long): GoalUndoOutcome = mutex.withLock {
        val row = matchEventDao.getById(localId) ?: return@withLock GoalUndoOutcome(removed = false)
        val serverId = row.serverId
        if (serverId == null) {
            matchEventDao.deleteByLocalId(localId)
            updateCachedScore(eventId, historyId, resetWhenEmpty = true)
            return@withLock GoalUndoOutcome(removed = true)
        }
        matchEventDao.markPendingDelete(localId)
        updateCachedScore(eventId, historyId, resetWhenEmpty = true)
        if (historyId.startsWith(WearHistoryEntity.LOCAL_START_PREFIX)) {
            return@withLock GoalUndoOutcome(removed = true, queued = true)
        }
        return@withLock try {
            val response = client.deleteMatchEvent(eventId, historyId, serverId)
            matchEventDao.deleteByLocalId(localId)
            response.score?.let { historyDao.updateScore(historyId, it.teamOne, it.teamTwo) }
                ?: updateCachedScore(eventId, historyId, resetWhenEmpty = true)
            GoalUndoOutcome(removed = true)
        } catch (e: Exception) {
            if (e is ApiException && e.code == 404) {
                matchEventDao.deleteByLocalId(localId)
                updateCachedScore(eventId, historyId, resetWhenEmpty = true)
                GoalUndoOutcome(removed = true)
            } else if (e.isRetryableLater()) {
                Log.w("WearMatchEventRepo", "Goal delete queued for sync", e)
                GoalUndoOutcome(removed = true, queued = true)
            } else {
                matchEventDao.clearPendingDelete(localId)
                updateCachedScore(eventId, historyId, resetWhenEmpty = true)
                Log.w("WearMatchEventRepo", "Goal delete rejected by server", e)
                GoalUndoOutcome(removed = false, error = e)
            }
        }
    }

    suspend fun syncPendingGoals(): Int = mutex.withLock {
        var synced = 0
        for (row in matchEventDao.getPendingDeletes()) {
            if (row.historyId.startsWith(WearHistoryEntity.LOCAL_START_PREFIX)) continue
            if (row.retryCount >= MAX_ATTEMPTS) {
                // Out of retries: the server still has the goal, so show it again.
                matchEventDao.clearPendingDelete(row.localId)
                updateCachedScore(row.eventId, row.historyId, resetWhenEmpty = true)
                continue
            }
            val serverId = row.serverId
            if (serverId == null) {
                matchEventDao.deleteByLocalId(row.localId)
                continue
            }
            try {
                val response = client.deleteMatchEvent(row.eventId, row.historyId, serverId)
                matchEventDao.deleteByLocalId(row.localId)
                response.score?.let { historyDao.updateScore(row.historyId, it.teamOne, it.teamTwo) }
                synced++
            } catch (e: ApiException) {
                when {
                    e.code == 404 -> {
                        matchEventDao.deleteByLocalId(row.localId)
                        updateCachedScore(row.eventId, row.historyId, resetWhenEmpty = true)
                        synced++
                    }
                    e.isRetryableLater() -> matchEventDao.incrementRetry(row.localId)
                    else -> {
                        // Permanent rejection: the goal is still on the server.
                        matchEventDao.clearPendingDelete(row.localId)
                        updateCachedScore(row.eventId, row.historyId, resetWhenEmpty = true)
                    }
                }
            } catch (e: Exception) {
                matchEventDao.incrementRetry(row.localId)
                Log.w("WearMatchEventRepo", "Failed to sync goal delete ${row.localId}", e)
            }
        }
        for (row in matchEventDao.getPendingCreates()) {
            if (row.historyId.startsWith(WearHistoryEntity.LOCAL_START_PREFIX)) continue
            if (row.retryCount >= MAX_ATTEMPTS) {
                // Out of retries: drop the phantom goal the server never stored.
                matchEventDao.deleteByLocalId(row.localId)
                updateCachedScore(row.eventId, row.historyId, resetWhenEmpty = true)
                continue
            }
            val idempotencyKey = row.idempotencyKey ?: UUID.randomUUID().toString().also {
                matchEventDao.setIdempotencyKey(row.localId, it)
            }
            try {
                val response = client.addMatchEvent(
                    row.eventId,
                    row.historyId,
                    MatchEventRequest(
                        team = row.team,
                        minute = row.minute,
                        scorerEventPlayerId = row.scorerEventPlayerId,
                        scorerName = row.scorerName,
                    ),
                    idempotencyKey = idempotencyKey,
                )
                val serverId = response.event?.id
                if (serverId != null) {
                    matchEventDao.setServerId(row.localId, serverId)
                    response.score?.let { historyDao.updateScore(row.historyId, it.teamOne, it.teamTwo) }
                    synced++
                } else {
                    matchEventDao.incrementRetry(row.localId)
                }
            } catch (e: ApiException) {
                if (e.isRetryableLater()) {
                    matchEventDao.incrementRetry(row.localId)
                } else {
                    matchEventDao.deleteByLocalId(row.localId)
                    updateCachedScore(row.eventId, row.historyId, resetWhenEmpty = true)
                }
                Log.w("WearMatchEventRepo", "Goal replay rejected for ${row.localId}", e)
            } catch (e: Exception) {
                matchEventDao.incrementRetry(row.localId)
                Log.w("WearMatchEventRepo", "Failed to sync goal ${row.localId}", e)
            }
        }
        return@withLock synced
    }

    private suspend fun updateCachedScore(eventId: String, historyId: String, resetWhenEmpty: Boolean) {
        val visible = matchEventDao.getAllForHistory(eventId, historyId).filterNot { it.pendingDelete }
        val derived = deriveScoreFromGoals(visible)
        when {
            derived != null -> historyDao.updateScore(historyId, derived.first, derived.second)
            resetWhenEmpty -> historyDao.updateScore(historyId, 0, 0)
        }
    }

    private fun parseMillis(iso: String): Long =
        runCatching { Instant.parse(iso).toEpochMilli() }.getOrElse { nowProvider() }

    companion object {
        private const val MAX_ATTEMPTS = 8
    }
}

/** Self-contained goal score derivation, mirroring the server's ADR 0039 rule. */
internal fun deriveScoreFromGoals(goals: List<WearMatchEventEntity>): Pair<Int, Int>? {
    val usable = goals.filter { !it.pendingDelete && (it.team == "one" || it.team == "two") }
    if (usable.isEmpty()) return null
    var one = 0
    var two = 0
    for (goal in usable) {
        val count = goal.count.coerceAtLeast(1)
        when {
            goal.team == "one" && !goal.ownGoal -> one += count
            goal.team == "one" && goal.ownGoal -> two += count
            goal.team == "two" && !goal.ownGoal -> two += count
            goal.team == "two" && goal.ownGoal -> one += count
        }
    }
    return one to two
}
