package dev.convocados.wear.data.sync

import android.util.Log
import androidx.hilt.work.HiltWorker
import androidx.work.*
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject
import dev.convocados.wear.data.repository.WearGameRepository
import dev.convocados.wear.data.repository.WearMatchEventRepository
import dev.convocados.wear.data.repository.WearScoreRepository
import dev.convocados.wear.data.repository.WearTeamRepository
import java.util.concurrent.TimeUnit

/**
 * WorkManager worker that syncs pending scores when connectivity is available.
 * Enqueued as a unique periodic job and also triggered on-demand after score entry.
 */
@HiltWorker
class ScoreSyncWorker @AssistedInject constructor(
    @Assisted context: android.content.Context,
    @Assisted params: WorkerParameters,
    private val scoreRepository: WearScoreRepository,
    private val teamRepository: WearTeamRepository,
    private val gameRepository: WearGameRepository,
    private val matchEventRepository: WearMatchEventRepository,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        return try {
            // Starts first: a game created offline owns the history row that any
            // queued score edits (#1343) were written against.
            val syncedStarts = gameRepository.syncPendingStarts()
            val syncedAdds = teamRepository.syncPendingAddPlayers()
            val syncedScores = scoreRepository.syncPendingScores()
            val syncedRosters = teamRepository.syncPendingRosterChanges()
            val syncedGoals = matchEventRepository.syncPendingGoals()
            Log.d(
                "ScoreSyncWorker",
                "Synced $syncedStarts starts, $syncedAdds adds, $syncedScores scores, $syncedRosters roster changes, $syncedGoals goals",
            )
            Result.success()
        } catch (e: Exception) {
            Log.e("ScoreSyncWorker", "Sync failed", e)
            if (runAttemptCount < 3) Result.retry() else Result.failure()
        }
    }

    companion object {
        private const val UNIQUE_WORK_NAME = "score_sync"

        private val connectedConstraint = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        /** Enqueue a one-time sync attempt (e.g. after entering a score offline). */
        fun enqueueOneTime(workManager: WorkManager) {
            val request = OneTimeWorkRequestBuilder<ScoreSyncWorker>()
                .setConstraints(connectedConstraint)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()

            workManager.enqueueUniqueWork(UNIQUE_WORK_NAME, ExistingWorkPolicy.REPLACE, request)
        }

        /** Schedule periodic sync every 15 minutes when connected. */
        fun schedulePeriodic(workManager: WorkManager) {
            val request = PeriodicWorkRequestBuilder<ScoreSyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(connectedConstraint)
                .build()

            workManager.enqueueUniquePeriodicWork(
                "${UNIQUE_WORK_NAME}_periodic",
                ExistingPeriodicWorkPolicy.KEEP,
                request,
            )
        }
    }
}
