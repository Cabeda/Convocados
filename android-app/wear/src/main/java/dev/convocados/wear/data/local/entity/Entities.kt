package dev.convocados.wear.data.local.entity

import androidx.room.Entity
import androidx.room.PrimaryKey

/** Cached game (event) for the game list screen. */
@Entity(tableName = "wear_games")
data class WearGameEntity(
    @PrimaryKey val id: String,
    val title: String,
    val location: String,
    val dateTime: String,
    val sport: String,
    val maxPlayers: Int,
    val playerCount: Int,
    val teamOneName: String,
    val teamTwoName: String,
    val isRecurring: Boolean,
    val archivedAt: String? = null,
    val type: String, // "owned" | "admin" | "followed" | "archived_owned"
    val cachedAt: Long = System.currentTimeMillis(),
    /** The Event's configured game length, so the watch and Home agree. */
    val durationMinutes: Int = 60,
)

/** Pending score update queued for sync when online. */
@Entity(tableName = "pending_scores")
data class PendingScoreEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val eventId: String,
    val historyId: String,
    val scoreOne: Int,
    val scoreTwo: Int,
    val teamOneName: String,
    val teamTwoName: String,
    // The score the server had when this edit was made — used to detect a
    // concurrent edit from the phone before overwriting (optimistic concurrency).
    val basedOnScoreOne: Int? = null,
    val basedOnScoreTwo: Int? = null,
    val createdAt: Long = System.currentTimeMillis(),
    val retryCount: Int = 0,
    val scoreSetsJson: String? = null,
    val basedOnScoreSetsJson: String? = null,
    /** True when the nullable baseline fields were actually read from Room. */
    val baselineCaptured: Boolean = true,
)

/** Cached latest game history entry per event (for knowing the historyId). */
@Entity(tableName = "wear_history")
data class WearHistoryEntity(
    @PrimaryKey val id: String,
    val eventId: String,
    val dateTime: String,
    val scoreOne: Int?,
    val scoreTwo: Int?,
    val teamOneName: String,
    val teamTwoName: String,
    val teamsSnapshot: String? = null,
    val editable: Boolean,
    val scoreSetsJson: String? = null,
) {
    companion object {
        /**
         * Marks a history row created locally when a game was started offline
         * (#1343). Its id is not a server id until syncPendingStarts adopts it.
         */
        const val LOCAL_START_PREFIX = "local-start:"
    }
}

/** Cached team player for a specific event. */
@Entity(tableName = "wear_players", foreignKeys = [])
data class WearPlayerEntity(
    @PrimaryKey val id: String,
    val eventId: String,
    val name: String,
    val order: Int,
    val teamAssignment: String, // "teamOne" | "teamTwo" | "unassigned" | "bench"
) {
    companion object {
        /**
         * A player added offline (#1343), shown on the Teams screen until the
         * queued add replays. Never sent to the server: the next refresh
         * replaces this row with the server's.
         */
        const val LOCAL_PREFIX = "local-player:"
    }
}

/** Pending roster change queued for sync when online. */
@Entity(tableName = "pending_roster_changes")
data class PendingRosterChangeEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val eventId: String,
    val teamOnePlayerIds: String, // JSON array serialized as string
    val teamTwoPlayerIds: String, // JSON array serialized as string
    val createdAt: Long = System.currentTimeMillis(),
    val retryCount: Int = 0,
)

/**
 * A goal captured live on the watch for an event's game history.
 *
 * `serverId == null` is a create still waiting to sync; `pendingDelete == true`
 * hides a removed goal whose server delete is still queued. Unattributed goals
 * have no scorer id/name.
 */
@Entity(tableName = "wear_match_events")
data class WearMatchEventEntity(
    @PrimaryKey(autoGenerate = true) val localId: Long = 0,
    val serverId: String? = null,
    val idempotencyKey: String? = null,
    val eventId: String,
    val historyId: String,
    val team: String, // "one" | "two"
    val minute: Int? = null,
    val count: Int = 1,
    val ownGoal: Boolean = false,
    val scorerEventPlayerId: String? = null,
    val scorerName: String? = null,
    val pendingDelete: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
    val retryCount: Int = 0,
)

/**
 * A watch mutation queued while offline and replayed on reconnect (#1343).
 * Score edits and roster swaps have their own queues; this one covers the
 * create-shaped actions: starting a game and adding a player.
 */
@Entity(tableName = "pending_actions")
data class PendingActionEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val kind: String,
    val eventId: String,
    val playerName: String? = null,
    /**
     * Stable key so a replay after a partial success cannot add the player
     * twice. Null for a start: that create is idempotent per day server-side
     * and carries no key.
     */
    val idempotencyKey: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
    val retryCount: Int = 0,
    /** The queue is blocked on a sign-in, not on the network (durable surface). */
    val needsSignIn: Boolean = false,
) {
    companion object {
        const val KIND_START_GAME = "start_game"
        const val KIND_ADD_PLAYER = "add_player"
    }
}
