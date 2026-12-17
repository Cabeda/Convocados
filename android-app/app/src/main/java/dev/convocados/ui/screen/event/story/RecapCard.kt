package dev.convocados.ui.screen.event.story

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.draw.drawBehind
import dev.convocados.designsystem.ExpressiveMotion
import dev.convocados.ui.theme.expressiveMotion
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.designsystem.ExpressiveSemanticRole
import dev.convocados.designsystem.StoryNumeralRole
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.theme.expressiveTokens
import dev.convocados.ui.theme.scoreStyle
import dev.convocados.ui.theme.style

/** A person the viewer may vote for. */
data class MvpCandidateUi(val id: String, val name: String)

/**
 * The scoreboard: big tabular numerals, winner in the primary colour, loser quieter. The strip is this same
 * element on ONE symmetric line ("Team 1  7 – 6  Team 2"): the result sits in the middle and each name leans toward it.
 * Names appear once; there is no initials circle and no second list.
 */
@Composable
fun Scoreboard(teamOne: String, teamTwo: String, scoreOne: Int?, scoreTwo: Int?, compact: Boolean, modifier: Modifier = Modifier) {
    val missing = scoreOne == null || scoreTwo == null
    val a = scoreOne ?: 0
    val b = scoreTwo ?: 0
    val win = MaterialTheme.colorScheme.primary
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    fun tint(wins: Boolean) = if (!missing && wins) win else quiet
    val numeral = scoreStyle(small = compact || missing)
    val one = scoreOne?.toString() ?: "–"
    val two = scoreTwo?.toString() ?: "–"
    if (compact) {
        Row(modifier.fillMaxWidth().testTag("recap-strip-board"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.Center) {
            Text(teamOne, style = StoryTextRole.Body.style(), textAlign = TextAlign.End, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Spacer(Modifier.width(12.dp))
            Text(one, style = numeral, color = tint(a >= b))
            if (!missing) Text("–", style = numeral, color = quiet, modifier = Modifier.padding(horizontal = 6.dp))
            Text(two, style = numeral, color = tint(b >= a))
            Spacer(Modifier.width(12.dp))
            Text(teamTwo, style = StoryTextRole.Body.style(), textAlign = TextAlign.Start, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
    } else {
        Row(modifier.fillMaxWidth().testTag("recap-card-board"), verticalAlignment = Alignment.Bottom) {
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.Start) {
                Text(teamOne, style = StoryTextRole.Caption.style(), maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(one, style = numeral, color = tint(a >= b))
            }
            if (!missing) Text("–", style = numeral, color = quiet, modifier = Modifier.padding(horizontal = 12.dp))
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.End) {
                Text(teamTwo, style = StoryTextRole.Caption.style(), textAlign = TextAlign.End, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(two, style = numeral, color = tint(b >= a))
            }
        }
    }
}

/** One row on the recap. The amber bar down its left edge says "this needs you"; a finished row says what happened. */
@Composable
fun RecapTaskRow(
    title: String,
    modifier: Modifier = Modifier,
    sub: String? = null,
    needsYou: Boolean = false,
    done: Boolean = false,
    action: String? = null,
    onAction: (() -> Unit)? = null,
    /** Scroll this row into view and light it once: where a link such as `?action=pay` lands. */
    highlight: Boolean = false,
    content: @Composable (() -> Unit)? = null,
) {
    val amber = expressiveTokens().colorFor(ExpressiveSemanticRole.Warning)
    val requester = remember { BringIntoViewRequester() }
    val pulse = remember { Animatable(0f) }
    val reduced = expressiveMotion() == ExpressiveMotion.Reduced
    val glow = MaterialTheme.colorScheme.secondaryContainer
    LaunchedEffect(highlight) {
        if (!highlight) return@LaunchedEffect
        requester.bringIntoView()
        // A person who asked for less motion gets the scroll and no flash.
        if (!reduced) { pulse.animateTo(1f, tween(420)); pulse.animateTo(0f, tween(780)) }
    }
    Column(modifier.fillMaxWidth().bringIntoViewRequester(requester).drawBehind { drawRect(glow, alpha = pulse.value) }) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
            if (needsYou) Box(Modifier.width(5.dp).fillMaxHeight().background(amber)) else Spacer(Modifier.width(5.dp))
            if (done) Icon(Icons.Default.CheckCircle, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(start = 12.dp))
            Column(Modifier.weight(1f).padding(horizontal = 12.dp, vertical = 8.dp)) {
                Text(title, style = StoryTextRole.Label.style())
                if (sub != null) Text(sub, style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (action != null && onAction != null) TextButton(onClick = onAction, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(action, style = StoryTextRole.Label.style())
            }
        }
        content?.invoke()
    }
}

/** One team's stepper row: its name, one less, the number, one more. */
@Composable
private fun ScoreStepper(name: String, value: Int, onChange: (Int) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = StoryTextRole.Body.style(), modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
        IconButton(onClick = { onChange((value - 1).coerceAtLeast(0)) }, enabled = value > 0) {
            Icon(Icons.Default.Remove, stringResource(R.string.story_score_less, name))
        }
        Text(value.toString(), style = StoryNumeralRole.Md.style(), textAlign = TextAlign.Center, modifier = Modifier.width(56.dp))
        IconButton(onClick = { onChange((value + 1).coerceAtMost(99)) }) {
            Icon(Icons.Default.Add, stringResource(R.string.story_score_more, name))
        }
    }
}

/** Add the score in place: a stepper per team, Save, Not now. */
@Composable
fun AddScoreSteppers(teamOne: String, teamTwo: String, onSave: (Int, Int) -> Unit, onCancel: () -> Unit, modifier: Modifier = Modifier) {
    var one by rememberSaveable { mutableIntStateOf(0) }
    var two by rememberSaveable { mutableIntStateOf(0) }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ScoreStepper(teamOne, one) { one = it }
        ScoreStepper(teamTwo, two) { two = it }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Button(onClick = { onSave(one, two) }, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.story_save_score), style = StoryTextRole.Label.style()) }
            TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.story_not_now), style = StoryTextRole.Label.style()) }
        }
    }
}

/** Vote for the MVP in place: tap a name, then confirm. Everyone but the viewer is on the list, once. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MvpPicker(candidates: List<MvpCandidateUi>, onVote: (MvpCandidateUi) -> Unit, onCancel: () -> Unit, modifier: Modifier = Modifier) {
    var picked by rememberSaveable { mutableStateOf<String?>(null) }
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            candidates.forEach { c ->
                FilterChip(selected = picked == c.id, onClick = { picked = c.id }, label = { Text(c.name, style = StoryTextRole.Caption.style()) }, modifier = Modifier.heightIn(min = 48.dp))
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Button(onClick = { candidates.firstOrNull { it.id == picked }?.let(onVote) }, enabled = picked != null, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.story_mvp_action), style = StoryTextRole.Label.style())
            }
            TextButton(onClick = onCancel, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.story_not_now), style = StoryTextRole.Label.style()) }
        }
    }
}

/** What the card needs from the page: plain data in, plain callbacks out, so it is the same card in every phase. */
data class LastGameRecapState(
    val teamOneName: String,
    val teamTwoName: String,
    val scoreOne: Int?,
    val scoreTwo: Int?,
    val dateLabel: String,
    val summary: String,
    /** The outcome sentence without season points: all the strip has room for. Null unless it concerns the viewer. */
    val stripOutcome: String?,
    val role: RecapRole,
    val tasks: List<RecapTask>,
    val canCollapse: Boolean,
    val hasCost: Boolean,
    val mvpWinners: List<String>,
    val mvpCandidates: List<MvpCandidateUi>,
    /** How the collector can be paid (only what they shared), and the cost's currency code for the Revolut link. */
    val payerMethods: List<dev.convocados.data.api.PaymentMethod> = emptyList(),
    val currency: String? = null,
    /** `?action=pay`: the pay row scrolls into view and lights up once. */
    val highlightPay: Boolean = false,
)

private enum class Panel { Score, Mvp }

/** One text link under the recap tasks: what it says, and where it goes. */
data class RecapLink(val label: String, val onClick: () -> Unit)

/**
 * The last game as the ONE card on the event page. Expanded: the scoreboard, one sentence, and only what is left
 * for the viewer (add the score, vote, "I've paid"). Collapsed: one symmetric line. Never both a card and a strip.
 */
@Composable
fun LastGameRecap(
    state: LastGameRecapState,
    expanded: Boolean,
    onToggle: () -> Unit,
    formatMoney: (Double) -> String,
    onSaveScore: (Int, Int) -> Unit,
    onVote: (MvpCandidateUi) -> Unit,
    onPaid: (RecapTask.Pay) -> Unit,
    onOpenPayments: () -> Unit,
    /** The Ranking row, already resolved: the active Season, the Skill Rating page, or null to hide it. */
    rankingLink: RecapLink?,
    /** Share this result with the group; present for any scored game, season or not. */
    shareLink: RecapLink? = null,
    onOpenHistory: () -> Unit,
    modifier: Modifier = Modifier,
    /** The Season Rank reveal, when there is one to show. */
    rankContent: @Composable () -> Unit = {},
    /** #2381: the growth prompt, placed right after the rank movement. */
    growthContent: @Composable () -> Unit = {},
) {
    var panel by rememberSaveable { mutableStateOf<Panel?>(null) }
    // A row that was finished this visit stays, saying what happened: nothing under it jumps up.
    var done by remember { mutableStateOf(listOf<Pair<String, String>>()) }
    val doneKinds = done.map { it.first }.toSet()
    val hasScore = state.scoreOne != null && state.scoreTwo != null
    val pending = pendingTaskCount(state.tasks)
    val scoreTask = state.tasks.filterIsInstance<RecapTask.AddScore>().firstOrNull()
    val scoreOpen = panel == Panel.Score && !hasScore && scoreTask != null
    val lastGame = stringResource(R.string.story_recap_last_game, state.dateLabel)
    val showDesc = stringResource(R.string.story_recap_show_desc)
    val hideDesc = stringResource(R.string.story_recap_hide_desc)
    val allDoneNow = done.isNotEmpty() && pending == 0
    val scoreSaved = stringResource(R.string.story_score_saved)

    Surface(
        shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.fillMaxWidth().testTag("last-game-recap"),
    ) {
        Column(Modifier.fillMaxWidth().padding(bottom = if (expanded) 4.dp else 0.dp)) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    if (expanded && allDoneNow) stringResource(R.string.story_all_done) else lastGame,
                    style = (if (expanded) StoryTextRole.Section else StoryTextRole.Caption).style(),
                    color = if (expanded) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                if (!expanded && state.stripOutcome != null) {
                    Text(state.stripOutcome, style = StoryTextRole.Label.style(), modifier = Modifier.padding(end = 4.dp).testTag("recap-strip-outcome"))
                }
                if (!expanded || state.canCollapse) IconButton(onClick = onToggle, modifier = Modifier.testTag("recap-toggle")) {
                    Icon(if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore, if (expanded) hideDesc else showDesc)
                }
            }
            Box(Modifier.padding(horizontal = 16.dp).padding(bottom = if (expanded) 12.dp else 12.dp)) {
                if (scoreOpen) AddScoreSteppers(
                    state.teamOneName, state.teamTwoName,
                    onSave = { a, b -> onSaveScore(a, b); panel = null; done = done + ("score" to scoreSaved) },
                    onCancel = { panel = null }, modifier = Modifier.padding(horizontal = 0.dp),
                ) else Scoreboard(state.teamOneName, state.teamTwoName, state.scoreOne, state.scoreTwo, compact = !expanded)
            }
            AnimatedVisibility(visible = expanded) {
                Column(Modifier.fillMaxWidth()) {
                    if (!scoreOpen && !(!hasScore && scoreTask != null)) {
                        Text(state.summary, style = StoryTextRole.Section.style(), modifier = Modifier.padding(horizontal = 16.dp).testTag("recap-summary"))
                        if (state.mvpWinners.isNotEmpty()) Text(
                            stringResource(R.string.story_mvp_result, state.mvpWinners.joinToString(", ")),
                            style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                        )
                    }
                    rankContent()
                    growthContent()
                    Spacer(Modifier.padding(top = 8.dp))
                    done.forEach { (kind, title) ->
                        RecapTaskRow(title, done = true, modifier = Modifier.testTag("recap-done-$kind"))
                    }
                    state.tasks.filter { taskKey(it) !in doneKinds }.forEach { task ->
                        when (task) {
                            is RecapTask.AddScore -> if (task.inline) {
                                if (!scoreOpen) RecapTaskRow(
                                    stringResource(R.string.story_add_score_title), sub = stringResource(R.string.story_add_score_sub),
                                    needsYou = task.needsYou, action = stringResource(R.string.story_add_score_action), onAction = { panel = Panel.Score },
                                )
                            } else RecapTaskRow(
                                stringResource(R.string.story_add_score_title), sub = stringResource(R.string.story_add_score_sub),
                                needsYou = task.needsYou, action = stringResource(R.string.story_open_history), onAction = onOpenHistory,
                            )
                            is RecapTask.Mvp -> RecapTaskRow(
                                stringResource(R.string.story_mvp_title), sub = stringResource(R.string.story_mvp_sub), needsYou = task.needsYou,
                                action = if (panel == Panel.Mvp) null else stringResource(R.string.story_mvp_action),
                                onAction = { panel = Panel.Mvp },
                            ) {
                                if (panel == Panel.Mvp) {
                                    val votedFor = stringResource(R.string.story_mvp_done, "%s")
                                    MvpPicker(state.mvpCandidates, onVote = { c ->
                                        onVote(c); panel = null
                                        done = done + ("mvp" to votedFor.replace("%s", c.name))
                                    }, onCancel = { panel = null })
                                }
                            }
                            is RecapTask.Pay -> {
                                val reported = stringResource(R.string.story_pay_reported, formatMoney(task.amount), task.payerName)
                                RecapTaskRow(
                                    stringResource(R.string.story_pay_title, formatMoney(task.amount)),
                                    sub = stringResource(R.string.story_pay_sub, task.payerName), needsYou = task.needsYou,
                                    action = stringResource(R.string.story_pay_action),
                                    onAction = { onPaid(task); done = done + ("pay" to reported) },
                                    highlight = state.highlightPay,
                                ) {
                                    PayHowBlock(
                                        how = payHowOf(state.payerMethods, task.hasPaymentDetails, task.amount, state.currency),
                                        payerName = task.payerName, onOpenPayments = onOpenPayments,
                                        modifier = Modifier.padding(start = 17.dp, end = 16.dp),
                                    )
                                }
                            }
                            is RecapTask.NoPayer -> RecapTaskRow(
                                stringResource(R.string.story_pay_title, formatMoney(task.amount)),
                                sub = stringResource(if (task.canChoose) R.string.story_nopayer_sub_admin else R.string.story_nopayer_sub),
                                needsYou = task.needsYou,
                                action = if (task.canChoose) stringResource(R.string.story_choose_who) else null, onAction = onOpenPayments,
                            )
                            is RecapTask.Collect -> RecapTaskRow(
                                stringResource(R.string.story_collect_title),
                                sub = if (task.sentCount > 0) stringResource(R.string.story_collect_sub_sent, task.paidCount, task.totalCount, task.sentCount)
                                else stringResource(R.string.story_collect_sub, task.paidCount, task.totalCount),
                                needsYou = task.needsYou, action = stringResource(R.string.story_collect_action), onAction = onOpenPayments,
                            )
                        }
                    }
                    if (done.isEmpty() && pending == 0 && state.role == RecapRole.Played && hasScore) {
                        RecapTaskRow(stringResource(R.string.story_all_done), done = true)
                    }
                    if (state.role == RecapRole.SignedOut) RecapTaskRow(stringResource(R.string.story_sign_in_row))
                    if ((state.hasCost && state.role != RecapRole.SignedOut) || rankingLink != null || shareLink != null) {
                        // FlowRow, mirroring SeasonRankReveal: three long localized
                        // labels (Pagamentos/Classificação/Partilhar resultado)
                        // do not fit one row at phone width — wrap, never crush.
                        FlowRow(
                            Modifier.padding(horizontal = 8.dp),
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            if (state.hasCost && state.role != RecapRole.SignedOut) TextButton(onClick = onOpenPayments, modifier = Modifier.heightIn(min = 48.dp)) {
                                Text(stringResource(R.string.story_link_payments), style = StoryTextRole.Label.style())
                            }
                            rankingLink?.let { link ->
                                TextButton(onClick = link.onClick, modifier = Modifier.heightIn(min = 48.dp)) {
                                    Text(link.label, style = StoryTextRole.Label.style())
                                }
                            }
                            shareLink?.let { link ->
                                TextButton(onClick = link.onClick, modifier = Modifier.heightIn(min = 48.dp).testTag("recap_share_link")) {
                                    Text(link.label, style = StoryTextRole.Label.style())
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** A task and the row that replaces it when it is finished share one slot. */
private fun taskKey(task: RecapTask): String = when (task) {
    is RecapTask.AddScore -> "score"
    is RecapTask.Mvp -> "mvp"
    is RecapTask.Pay -> "pay"
    is RecapTask.NoPayer -> "nopayer"
    is RecapTask.Collect -> "collect"
}

/** The game-day row: a flat strip with the amber bar. An unpaid share (or a missing score) lingers as this one row. */
@Composable
fun RecapReminder(
    pay: RecapTask.Pay?,
    formatMoney: (Double) -> String,
    onPaid: (RecapTask.Pay) -> Unit,
    reported: String?,
    modifier: Modifier = Modifier,
    /** How to pay the collector, when the row has a payment to make. */
    how: PayHow? = null,
    onOpenPayments: () -> Unit = {},
    highlight: Boolean = false,
) {
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), modifier = modifier.fillMaxWidth().testTag("recap-reminder")) {
        when {
            reported != null -> RecapTaskRow(reported, done = true)
            pay != null -> RecapTaskRow(
                stringResource(R.string.story_reminder_title, formatMoney(pay.amount)),
                sub = stringResource(R.string.story_reminder_sub, pay.payerName), needsYou = true,
                action = stringResource(R.string.story_pay_action), onAction = { onPaid(pay) },
                highlight = highlight,
            ) {
                if (how != null) PayHowBlock(how, pay.payerName, onOpenPayments, Modifier.padding(start = 17.dp, end = 16.dp))
            }
        }
    }
}
