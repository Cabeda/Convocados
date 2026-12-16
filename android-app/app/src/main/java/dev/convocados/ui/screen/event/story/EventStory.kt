package dev.convocados.ui.screen.event.story

/**
 * "One page, one story": pure view logic for the last-game recap. A 1:1 port of `src/lib/eventStory.ts`.
 * No Compose, no I/O: every rule is unit-tested in `EventStoryTest`, and the composables only render what it says.
 */

/** On game day (this long before the next kickoff) a weekly event drops the recap. */
const val RECAP_HIDE_BEFORE_KICKOFF_MS: Long = 6 * 3_600_000L

/** How the viewer relates to the last game. */
enum class RecapRole { Played, Benched, Absent, SignedOut }

/** How much recap to show: the full card, a one-line strip, nothing, or a small "you still owe" row. */
enum class RecapPhase { Full, Strip, Hidden, Reminder }

data class RecapPhaseInput(
    val nowMs: Long,
    /** Next kickoff (epoch ms), or null when there is none yet (one-off, or not reset yet). */
    val nextKickoffMs: Long?,
    val hasLastGame: Boolean,
    val weekly: Boolean,
    val cancelled: Boolean,
    val role: RecapRole,
    /** How many things are left for THIS viewer (see [recapTasks]). */
    val taskCount: Int,
    /** The viewer has already opened the full recap for this game on this device. */
    val seen: Boolean,
    /** The viewer still owes their share (drives the game-day reminder row). */
    val owesShare: Boolean,
    /** The score is missing and this viewer may add it: game day must not bury an unfinished score entry. */
    val addScorePending: Boolean = false,
)

fun recapPhase(i: RecapPhaseInput): RecapPhase {
    if (!i.hasLastGame || i.cancelled) return RecapPhase.Hidden
    // The post-game banner is for people who played the game (plus signed-out
    // visitors, who get the result and a sign-in row). Benched or absent viewers
    // get nothing, even if they manage the event or appear on a payment roll.
    if (i.role != RecapRole.Played && i.role != RecapRole.SignedOut) return RecapPhase.Hidden
    // A one-off never hides the recap: there is no next game to make room for.
    if (i.weekly && i.nextKickoffMs != null && i.nowMs >= i.nextKickoffMs - RECAP_HIDE_BEFORE_KICKOFF_MS) {
        // The MVP vote and the money fold into one small reminder, but a missing score never disappears.
        return if (i.owesShare || i.addScorePending) RecapPhase.Reminder else RecapPhase.Hidden
    }
    return if (i.taskCount > 0 || !i.seen) RecapPhase.Full else RecapPhase.Strip
}

/** The next moment the clock alone changes the recap phase, or null when it never can. */
fun nextRecapBoundary(nowMs: Long, nextKickoffMs: Long?, hasLastGame: Boolean, weekly: Boolean): Long? {
    if (!hasLastGame || !weekly || nextKickoffMs == null) return null
    val boundary = nextKickoffMs - RECAP_HIDE_BEFORE_KICKOFF_MS
    return if (boundary > nowMs) boundary else null
}

/** Is there a last game to recap? True when the newest history row was played (a cancelled one has no result). */
fun hasRecappableGame(latestStatus: String?): Boolean = latestStatus != null && latestStatus != "cancelled"

/** Sports whose result is a list of sets, not one number per team. */
fun isSetsScoringSport(sport: String): Boolean =
    sport.lowercase() in setOf("tennis", "tennis-singles", "tennis-doubles", "padel")

data class RecapPayment(
    val eventPlayerId: String,
    val name: String,
    val amount: Double,
    val status: String,
    val isPayer: Boolean,
)

data class RecapTasksInput(
    val role: RecapRole,
    /** Owner or event admin. */
    val canManage: Boolean,
    val hasLastGame: Boolean,
    val latestHistoryId: String?,
    /** An ended one-off with no history row yet: the live game the first score is saved on. */
    val pendingGameId: String? = null,
    val hasScore: Boolean,
    val hasCost: Boolean,
    val mvpEnabled: Boolean,
    /** True once THIS viewer has voted, or has no MVP task. */
    val myMvpComplete: Boolean,
    val viewerName: String?,
    /** Roster names linked to the viewer's account (the account name often differs from the roster name). */
    val viewerNames: List<String> = emptyList(),
    val viewerPaymentSettled: Boolean,
    /** "tracked" | "untracked" | null. */
    val gameMode: String?,
    val payerName: String?,
    val payments: List<RecapPayment>?,
    val allPaid: Boolean,
    /** The collector has somewhere to send money to (drives the "How to pay" link). */
    val payerHasPaymentDetails: Boolean? = null,
    /** Tennis and padel are scored in sets, which the History page owns. */
    val setsScoring: Boolean = false,
)

/** One thing on the recap. [needsYou] separates what the viewer must do from what is only information. */
sealed interface RecapTask {
    val needsYou: Boolean

    /** [inline] is false when no history row exists yet, so the score cannot be saved in place. */
    data class AddScore(override val needsYou: Boolean, val inline: Boolean) : RecapTask
    data class Mvp(override val needsYou: Boolean) : RecapTask
    data class Pay(
        override val needsYou: Boolean,
        val amount: Double,
        val payerName: String,
        val eventPlayerId: String,
        /** Null when the server did not say (an older server): the "How to pay" link stays. */
        val hasPaymentDetails: Boolean?,
    ) : RecapTask
    data class NoPayer(override val needsYou: Boolean, val amount: Double, val canChoose: Boolean) : RecapTask
    /** The viewer is the one collecting: a count of who paid, and a nudge only when someone says they sent it. */
    data class Collect(override val needsYou: Boolean, val paidCount: Int, val totalCount: Int, val sentCount: Int) : RecapTask
}

/** What the recap's Ranking row opens: the active Season, the Skill Rating page, or nothing. */
sealed interface RecapRankingTarget {
    data class Season(val id: String) : RecapRankingTarget
    data object Rankings : RecapRankingTarget
}

/**
 * Active Season first; the Skill Rating page only when there is none and the viewer
 * can use it (its API answers owners and admins alone); otherwise no row.
 */
fun recapRankingTarget(activeSeasonId: String?, eloEnabled: Boolean, canManage: Boolean): RecapRankingTarget? = when {
    activeSeasonId != null -> RecapRankingTarget.Season(activeSeasonId)
    eloEnabled && canManage -> RecapRankingTarget.Rankings
    else -> null
}

/** Where the `add-score` deep link lands: the steppers on the recap, or the History page; null = nothing to do. */
enum class AddScoreTarget { Inline, History }

fun addScoreDeepLinkTarget(tasks: List<RecapTask>): AddScoreTarget? {
    val task = tasks.filterIsInstance<RecapTask.AddScore>().firstOrNull() ?: return null
    return if (task.inline) AddScoreTarget.Inline else AddScoreTarget.History
}

/** How many rows really need the viewer (informational rows do not count). */
fun pendingTaskCount(tasks: List<RecapTask>): Int = tasks.count { it.needsYou }

private fun same(a: String?, b: String?): Boolean =
    !a.isNullOrBlank() && !b.isNullOrBlank() && a.trim().equals(b.trim(), ignoreCase = true)

/** What is left for this viewer, in the order it should be shown. */
fun recapTasks(i: RecapTasksInput): List<RecapTask> {
    if (!i.hasLastGame) return emptyList()
    val out = mutableListOf<RecapTask>()
    val mine = listOf(i.viewerName) + i.viewerNames
    fun isViewer(name: String?) = mine.any { same(it, name) }

    // Anyone who played can add the score, and so can the owner and admins.
    if (!i.hasScore && (i.role == RecapRole.Played || i.canManage)) {
        out += RecapTask.AddScore(needsYou = true, inline = (i.latestHistoryId ?: i.pendingGameId) != null && !i.setsScoring)
    }
    // MVP is for players only, and only once there is a result to vote on.
    if (i.role == RecapRole.Played && i.mvpEnabled && i.hasScore && i.latestHistoryId != null && !i.myMvpComplete) {
        out += RecapTask.Mvp(needsYou = true)
    }
    // Money is a task only when a cost exists and the game is tracked.
    val roll = i.payments.orEmpty()
    if (i.hasCost && i.gameMode == "tracked" && roll.isNotEmpty()) {
        val myRow = roll.firstOrNull { isViewer(it.name) }
        // `sent` means the viewer already said they paid: that is done for them.
        val owes = myRow != null && !myRow.isPayer && myRow.status == "pending" && !i.viewerPaymentSettled
        if (owes && myRow != null) {
            out += if (i.payerName != null) {
                RecapTask.Pay(true, myRow.amount, i.payerName, myRow.eventPlayerId, i.payerHasPaymentDetails)
            } else {
                RecapTask.NoPayer(needsYou = i.canManage, amount = myRow.amount, canChoose = i.canManage)
            }
        }
        // Only the collector gets the row: for everyone else "who is collecting" is said where they pay.
        if (isViewer(i.payerName) && !i.allPaid) {
            val sent = roll.count { it.status == "sent" }
            out += RecapTask.Collect(needsYou = sent > 0, paidCount = roll.count { it.status == "paid" }, totalCount = roll.size, sentCount = sent)
        }
    }
    return out
}

/** The words [scoreSummary] speaks, so the rules stay pure and the strings stay in resources. */
interface RecapWords {
    fun scoreMissing(): String
    fun draw(): String
    fun teamWon(team: String): String
    fun youWon(): String
    fun youLost(): String
    /** [delta] is already signed ("+143", "−48"); [one] picks the singular. */
    fun pointsThisSeason(delta: String, one: Boolean): String
}

data class ScoreSummaryInput(
    val hasScore: Boolean,
    val scoreOne: Int?,
    val scoreTwo: Int?,
    val teamOneName: String,
    val teamTwoName: String,
    /** Which team the viewer played for (0 = score one), or null if they did not play. */
    val viewerTeam: Int?,
    /** Season points this game moved for the viewer; null when it did not count. */
    val seasonDelta: Int?,
)

private const val MINUS = "\u2212"

/** One plain sentence about the result: no ranking jargon. */
fun scoreSummary(i: ScoreSummaryInput, words: RecapWords): String {
    val one = i.scoreOne
    val two = i.scoreTwo
    if (!i.hasScore || one == null || two == null) return words.scoreMissing()

    val outcome = when {
        one == two -> words.draw()
        else -> {
            val winner = if (one > two) 0 else 1
            when {
                i.viewerTeam == null -> words.teamWon(if (winner == 0) i.teamOneName else i.teamTwoName)
                i.viewerTeam == winner -> words.youWon()
                else -> words.youLost()
            }
        }
    }
    val delta = i.seasonDelta
    if (i.viewerTeam == null || delta == null || delta == 0) return outcome
    val signed = (if (delta > 0) "+" else MINUS) + kotlin.math.abs(delta)
    return "$outcome \u00b7 ${words.pointsThisSeason(signed, kotlin.math.abs(delta) == 1)}"
}

/** "You won" etc. only when it concerns the viewer, for the one-line strip. */
fun stripOutcome(viewerTeam: Int?, outcome: String): String? = if (viewerTeam != null) outcome else null

/**
 * The delight moment (#2381), mirroring the web `isDelightfulRankMovement`:
 * this Game counted, and it lifted the viewer — a tier-up, or an overtake in
 * the table (a better shared Place than without this Game). A Place of 0
 * (a server that predates Places) never counts as an overtake.
 */
fun recapDelightMoment(counted: Boolean, tierBefore: Int, tierAfter: Int, place: Int, placeBefore: Int?): Boolean =
    counted && (tierAfter > tierBefore || (placeBefore != null && place in 1 until placeBefore))

data class RecapAddGamesPromptInput(
    /** The card is expanded (the prompt lives inside it, so a collapsed strip never shows it). */
    val expanded: Boolean,
    val role: RecapRole,
    /** The server's Home answer (`suggestAddGames`): proof of another group, or owns nothing. */
    val suggestAddGames: Boolean,
    /** [recapDelightMoment] for this Game. */
    val delight: Boolean,
    /** Epoch ms until which a dismissal hides the prompt everywhere (the shared 30-day cooldown). */
    val dismissedUntilMs: Long,
    val nowMs: Long,
    /** Dismissed this session: hidden at once, before the persisted cooldown lands. */
    val dismissedThisSession: Boolean,
)

/** Whether the recap shows the growth prompt: only at the delight moment, only to a player the server flagged, and never inside the cooldown. */
fun recapAddGamesPromptVisible(i: RecapAddGamesPromptInput): Boolean =
    i.expanded && i.role == RecapRole.Played && i.suggestAddGames && i.delight &&
        !i.dismissedThisSession && i.nowMs > i.dismissedUntilMs

/**
 * The text the recap's share action sends to the group chat: the score line
 * first, then the season payout line — but only once the score exists, so a
 * scoreless game never claims points it has not paid yet. Mirrors the web
 * `buildResultShareText` in shareEvent.ts.
 */
fun buildResultShareText(
    teamOneName: String,
    scoreOne: Int?,
    teamTwoName: String,
    scoreTwo: Int?,
    seasonLine: String?,
    url: String,
): String = listOfNotNull(
    "$teamOneName ${scoreOne ?: "\u2013"}\u2013${scoreTwo ?: "\u2013"} $teamTwoName",
    seasonLine?.takeIf { scoreOne != null && scoreTwo != null },
    url,
).joinToString("\n")
