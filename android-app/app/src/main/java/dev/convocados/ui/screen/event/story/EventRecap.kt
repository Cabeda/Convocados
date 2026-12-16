package dev.convocados.ui.screen.event.story

import android.content.Intent
import android.content.res.Resources
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.convocados.R
import dev.convocados.data.api.EventDetail
import dev.convocados.data.api.UserProfile
import dev.convocados.ui.screen.event.EventDetailViewModel
import dev.convocados.ui.screen.event.EventScreenState
import dev.convocados.ui.screen.games.AddGamesPromptCard
import dev.convocados.ui.screen.rankings.RankTierNames
import dev.convocados.ui.screen.rankings.SeasonRankReveal
import dev.convocados.util.buildRankExplainerUrl
import dev.convocados.util.formatMoney
import dev.convocados.util.openInCustomTab
import java.time.Instant
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

/** The words [scoreSummary] speaks, read from resources in the viewer's language. */
internal class ResourceRecapWords(private val res: Resources) : RecapWords {
    override fun scoreMissing() = res.getString(R.string.story_recap_score_missing)
    override fun draw() = res.getString(R.string.story_recap_draw)
    override fun teamWon(team: String) = res.getString(R.string.story_recap_team_won, team)
    override fun youWon() = res.getString(R.string.story_recap_you_won)
    override fun youLost() = res.getString(R.string.story_recap_you_lost)
    override fun pointsThisSeason(delta: String, one: Boolean) =
        res.getString(if (one) R.string.story_recap_points_season_one else R.string.story_recap_points_season, delta)
}

/**
 * The last game on top of the next game: decides how much recap to show (full card, strip, game-day reminder or
 * nothing) and wires its data. Everything it decides lives in [recapPhase] / [recapTasks] / [scoreSummary].
 * Reports through [onShownChange] whether a recap sits on the page, so "Next game" knows to label itself.
 */
@Composable
fun EventRecap(
    eventId: String,
    ev: EventDetail,
    state: EventScreenState,
    user: UserProfile?,
    canManage: Boolean,
    viewModel: EventDetailViewModel,
    onOpenPayments: () -> Unit,
    onOpenRanking: () -> Unit,
    onOpenHistory: () -> Unit,
    onViewSeason: (String) -> Unit,
    /** "Add a game" from the recap growth prompt (#2381): plan another game. */
    onAddGame: () -> Unit = {},
    onShownChange: (Boolean) -> Unit = {},
    /** The recap is showing the viewer's own pay row: `?action=pay` lands there instead of opening a dialog. */
    onPayRowShown: (Boolean) -> Unit = {},
    highlightPay: Boolean = false,
    // Visit state hoisted to the caller: the recap renders at two different
    // Column positions (recap-first vs after the next-game block), and state
    // remembered here would reset when the placement flips mid-visit.
    reported: String?,
    onReportedChange: (String?) -> Unit,
    open: Boolean?,
    onOpenChange: (Boolean?) -> Unit,
    justCompleted: Boolean,
    onJustCompletedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val pg = state.postGame
    val seenSet by viewModel.seenRecaps.collectAsStateWithLifecycle()
    val dismissedRanks by viewModel.dismissedRankReveals.collectAsStateWithLifecycle()
    val addGamesDismissedUntil by viewModel.addGamesPromptDismissedUntil.collectAsStateWithLifecycle()
    val addGamesDismissedSession by viewModel.addGamesPromptDismissedSession.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val configuration = LocalConfiguration.current
    val res = context.resources
    val words = remember(configuration) { ResourceRecapWords(res) }
    val locale: Locale = remember(configuration) { configuration.locales[0] ?: Locale.getDefault() }

    val lastGame = pg?.lastGameDateTime
    val gameKey = pg?.latestHistoryId ?: lastGame ?: ""
    val seenKey = "$eventId:$gameKey"
    // Read once per game: the card stays open for the whole visit even after it is marked seen.
    val seen = remember(seenKey, seenSet == null) { seenSet?.contains(seenKey) ?: true }

    val role = when {
        user == null -> RecapRole.SignedOut
        pg?.isPlayer == true -> RecapRole.Played
        else -> RecapRole.Absent
    }
    val tasks = remember(pg, role, canManage, user?.name, ev.sport) {
        if (pg == null) emptyList() else recapTasks(
            RecapTasksInput(
                role = role, canManage = canManage, hasLastGame = lastGame != null, latestHistoryId = pg.latestHistoryId,
                pendingGameId = pg.pendingGameId, hasScore = pg.hasScore, hasCost = pg.hasCost, mvpEnabled = pg.mvpEnabled,
                myMvpComplete = pg.myMvpComplete, viewerName = user?.name, viewerNames = pg.viewerNames,
                viewerPaymentSettled = pg.viewerPaymentSettled, gameMode = pg.gameConfig?.mode, payerName = pg.gameConfig?.payerName,
                payments = pg.gamePayments?.map { RecapPayment(it.eventPlayerId, it.name, it.amount, it.status, it.isPayer) },
                allPaid = pg.allPaid, payerHasPaymentDetails = pg.payerHasPaymentDetails, setsScoring = isSetsScoringSport(ev.sport),
            ),
        )
    }
    val pending = pendingTaskCount(tasks)

    val lastMs = lastGame?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
    val nextMs = runCatching { Instant.parse(ev.dateTime).toEpochMilli() }.getOrNull()
    val nextKickoff = if (lastMs != null && nextMs != null && nextMs > lastMs) nextMs else null
    // Game day arrives while the page is open: one wake-up at the boundary, not a ticker.
    val now by produceState(System.currentTimeMillis(), nextKickoff, lastGame, ev.isRecurring) {
        val boundary = nextRecapBoundary(value, nextKickoff, lastGame != null, ev.isRecurring)
        if (boundary != null) { delay((boundary - value).coerceAtLeast(0L) + 50); value = System.currentTimeMillis() }
    }
    val payTask = tasks.filterIsInstance<RecapTask.Pay>().firstOrNull()
    val scoreTask = tasks.filterIsInstance<RecapTask.AddScore>().firstOrNull()
    val phase = recapPhase(
        RecapPhaseInput(
            nowMs = now, nextKickoffMs = nextKickoff, hasLastGame = lastGame != null, weekly = ev.isRecurring, cancelled = false,
            role = role, taskCount = pending, seen = seen, owesShare = payTask != null || reported != null, addScorePending = scoreTask != null,
        ),
    )

    val expanded = pending > 0 || justCompleted || (open ?: (phase == RecapPhase.Full))
    val showing = pg != null && lastGame != null && (phase == RecapPhase.Full || phase == RecapPhase.Strip)
    val reminderShown = pg != null && lastGame != null && phase == RecapPhase.Reminder && (payTask != null || reported != null || scoreTask != null)
    LaunchedEffect(showing || reminderShown) { onShownChange(showing || reminderShown) }
    val payRowShown = (showing || reminderShown) && payTask != null
    LaunchedEffect(payRowShown) { onPayRowShown(payRowShown) }
    LaunchedEffect(showing, phase, seenKey) { if (showing && phase == RecapPhase.Full && gameKey.isNotEmpty()) viewModel.markRecapSeen(seenKey) }

    val hasScore = pg?.scoreOne != null && pg.scoreTwo != null
    LaunchedEffect(pg?.latestHistoryId, expanded) {
        val id = pg?.latestHistoryId
        if (id != null && expanded && pg.mvpEnabled && hasScore && state.mvp == null && !state.mvpLoading) viewModel.loadMvp(eventId, id)
    }

    if (pg == null || lastGame == null || phase == RecapPhase.Hidden) return
    if (phase == RecapPhase.Reminder && !reminderShown) return

    val currency = pg.costCurrency ?: "EUR"
    val money: (Double) -> String = { formatMoney(it, currency) }
    val gameId = pg.gameConfig?.gameId
    val payFailed = res.getString(R.string.story_collect_error)
    val onPaid: (RecapTask.Pay) -> Unit = { task ->
        if (gameId != null) viewModel.selfReportPaid(eventId, gameId, task.eventPlayerId, payFailed) { ok -> if (ok) onJustCompletedChange(true) }
    }
    val onSaveScore: (Int, Int) -> Unit = { a, b ->
        val target = pg.latestHistoryId ?: pg.pendingGameId
        if (target != null) { viewModel.saveScore(eventId, target, a, b); onJustCompletedChange(true) }
    }

    if (phase == RecapPhase.Reminder) {
        Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (scoreTask != null) ScoreReminder(pg.teamOneName.ifEmpty { ev.teamOneName }, pg.teamTwoName.ifEmpty { ev.teamTwoName }, scoreTask, onSaveScore, onOpenHistory)
            if (payTask != null || reported != null) RecapReminder(payTask, money, onPaid = { task ->
                onPaid(task)
                onReportedChange(res.getString(R.string.story_pay_reported, money(task.amount), task.payerName))
            }, reported = reported,
                how = payTask?.let { payHowOf(pg.payerPaymentMethods, it.hasPaymentDetails, it.amount, pg.costCurrency) },
                onOpenPayments = onOpenPayments, highlight = highlightPay)
        }
        return
    }

    val summaryInput = ScoreSummaryInput(
        hasScore = pg.hasScore, scoreOne = pg.scoreOne, scoreTwo = pg.scoreTwo,
        teamOneName = pg.teamOneName.ifEmpty { ev.teamOneName }, teamTwoName = pg.teamTwoName.ifEmpty { ev.teamTwoName },
        viewerTeam = pg.viewerTeam, seasonDelta = null,
    )
    val seasonDelta = pg.seasonRank?.takeIf { it.counted }?.delta?.roundToInt()
    val outcome = scoreSummary(summaryInput, words)
    val selfNames = (pg.viewerNames + listOfNotNull(user?.name)).map { it.trim().lowercase() }.toSet()
    val mvp = state.mvp
    val mvpWinners = if (mvp?.mvp != null && !mvp.isVotingOpen) mvp.mvp.map { it.playerName } else emptyList()

    val dismissKey = pg.latestHistoryId ?: pg.rankStanding?.seasonId ?: pg.seasonRank?.seasonId ?: ""
    val rankVisible = dismissKey.isNotEmpty() && dismissKey !in dismissedRanks && (pg.seasonRank?.counted == true || pg.rankStanding != null)
    // The growth prompt at the delight moment (#2381): right after the rank reveal,
    // only when this Game lifted the viewer and the server flagged them (Home's answer).
    val showAddGamesPrompt = recapAddGamesPromptVisible(
        RecapAddGamesPromptInput(
            expanded = expanded, role = role, suggestAddGames = pg.suggestAddGames,
            delight = pg.seasonRank?.let { recapDelightMoment(it.counted, it.tierBefore, it.tierAfter, it.place, it.placeBefore) } ?: false,
            dismissedUntilMs = addGamesDismissedUntil, nowMs = System.currentTimeMillis(),
            dismissedThisSession = addGamesDismissedSession,
        ),
    )
    val serverUrl = remember { viewModel.serverUrl() }
    // The Ranking row follows the live Season: open it when there is one; otherwise the
    // Skill Rating page, only for the owner/admin it answers; otherwise no row at all.
    val rankingLink = when (val target = recapRankingTarget(ev.activeSeason?.id, ev.eloEnabled, canManage)) {
        is RecapRankingTarget.Season -> RecapLink(res.getString(R.string.season), onClick = { onViewSeason(target.id) })
        RecapRankingTarget.Rankings -> RecapLink(res.getString(R.string.story_link_ranking), onClick = onOpenRanking)
        null -> null
    }
    // One share action, two entry points (the recap links row and the rank
    // card): any scored game can be shared — web parity — and the season line
    // joins the text only when this game counted for the viewer. Living
    // outside the rank card means dismissing that card never strands it.
    val countedRank = pg.seasonRank?.takeIf { it.counted }
    val shareAction: (() -> Unit)? = if (pg.scoreOne != null && pg.scoreTwo != null) {
        {
            val seasonLine = countedRank?.let { r ->
                val tier = RankTierNames.getOrElse(r.tierAfter) { "" }
                val delta = r.delta.roundToInt()
                if (delta > 0) res.getString(R.string.share_result_season, r.seasonName, delta, tier, r.place)
                else res.getString(R.string.share_result_season_flat, r.seasonName, delta, tier, r.place)
            }
            val url = "${serverUrl.trimEnd('/')}/events/$eventId"
            val text = buildResultShareText(
                summaryInput.teamOneName, pg.scoreOne, summaryInput.teamTwoName, pg.scoreTwo, seasonLine, url,
            )
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, text.lineSequence().first())
                putExtra(Intent.EXTRA_TEXT, text)
            }
            // Counting semantics (mirrors web): ACTION_SEND gives no completion
            // signal, so a share is counted when the chooser actually launches —
            // never before, and not when the launch itself fails. The admin
            // label says "taps" because a cancelled sheet still counts here.
            runCatching { context.startActivity(Intent.createChooser(send, res.getString(R.string.share_result_chooser))) }
                .onSuccess { viewModel.recordResultShare(eventId) }
        }
    } else null
    val shareLink = shareAction?.let { RecapLink(res.getString(R.string.share_result), onClick = it) }

    LastGameRecap(
        state = LastGameRecapState(
            teamOneName = summaryInput.teamOneName, teamTwoName = summaryInput.teamTwoName, scoreOne = pg.scoreOne, scoreTwo = pg.scoreTwo,
            dateLabel = recapDateLabel(lastGame, ev.timezone, locale),
            summary = scoreSummary(summaryInput.copy(seasonDelta = seasonDelta), words),
            stripOutcome = stripOutcome(pg.viewerTeam, outcome),
            role = role, tasks = tasks, canCollapse = pending == 0, hasCost = pg.hasCost, mvpWinners = mvpWinners,
            mvpCandidates = ev.players.filter { it.name.trim().lowercase() !in selfNames }.map { MvpCandidateUi(it.id, it.name) },
            payerMethods = pg.payerPaymentMethods, currency = pg.costCurrency, highlightPay = highlightPay,
        ),
        expanded = expanded,
        onToggle = { if (expanded) { onOpenChange(false); onJustCompletedChange(false) } else onOpenChange(true) },
        formatMoney = money,
        onSaveScore = onSaveScore,
        onVote = { c -> val id = pg.latestHistoryId; if (id != null) { viewModel.voteMvp(eventId, id, c.id); onJustCompletedChange(true) } },
        onPaid = onPaid,
        onOpenPayments = onOpenPayments, rankingLink = rankingLink, shareLink = shareLink, onOpenHistory = onOpenHistory,
        modifier = modifier.testTag("event-recap"),
        rankContent = {
            if (rankVisible) {
                val rank = pg.seasonRank?.takeIf { it.counted }
                val seasonId = pg.seasonRank?.seasonId ?: pg.rankStanding?.seasonId ?: ""
                SeasonRankReveal(
                    rank = rank, standing = pg.rankStanding, inline = true,
                    onWhyClick = {
                        context.openInCustomTab(
                            buildRankExplainerUrl(
                                serverUrl = serverUrl, eventId = eventId, seasonId = rank?.seasonId ?: seasonId,
                            ),
                        )
                    },
                    onViewSeason = { if (seasonId.isNotEmpty()) onViewSeason(seasonId) },
                    onDismiss = { viewModel.dismissRankReveal(dismissKey) },
                )
            }
            if (showAddGamesPrompt) {
                AddGamesPromptCard(
                    onAdd = onAddGame,
                    onDismiss = { viewModel.dismissAddGamesPrompt() },
                    modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp).testTag("recap-add-games-prompt"),
                )
            }
        },
    )
}

/** Game day with the score still missing: one small row that opens the steppers in place (or History when it cannot). */
@Composable
private fun ScoreReminder(teamOne: String, teamTwo: String, task: RecapTask.AddScore, onSave: (Int, Int) -> Unit, onOpenHistory: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), modifier = Modifier.fillMaxWidth().testTag("recap-score-reminder")) {
        Column {
            RecapTaskRow(
                androidx.compose.ui.res.stringResource(R.string.story_add_score_title), needsYou = true,
                action = androidx.compose.ui.res.stringResource(if (task.inline) R.string.story_add_score_action else R.string.story_open_history),
                onAction = { if (task.inline) open = !open else onOpenHistory() },
            )
            if (open) AddScoreSteppers(teamOne, teamTwo, onSave = { a, b -> onSave(a, b); open = false }, onCancel = { open = false }, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        }
    }
}
