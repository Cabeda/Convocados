package dev.convocados.ui.screen.event.story

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.Repeat
import androidx.compose.material.icons.filled.Timer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.SetScore
import dev.convocados.designsystem.StoryNumeralRole
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.theme.style
import java.util.Locale
import kotlinx.coroutines.delay

/** What the Next game block shows. The header never says any of this; this block says each fact once. */
data class NextGameUi(
    val phase: NextGamePhase,
    val startMs: Long,
    val endMs: Long,
    /** The date of the NEXT game: for a weekly game that has ended, its next occurrence. */
    val displayStartMs: Long,
    val timezone: String,
    /** Say "Next game" above the lockup. Only when a recap of the last game sits above it. */
    val showLabel: Boolean,
    val repeat: RepeatLabel?,
    val durationMinutes: Int,
    /** "€5 each", null when the viewer may not see a price or there is none. */
    val priceEach: String?,
    /** The organizer also sees the total ("€80 total"). */
    val priceTotal: String?,
    /** An organizer with no price yet is offered "Set price". */
    val askForPrice: Boolean,
)

/** The clock of the block: one sleep to the next boundary (the countdown opening, each minute, the end), not a ticker. */
@Composable
fun rememberNextGameClock(startMs: Long, endMs: Long): Long {
    val now by produceState(System.currentTimeMillis(), startMs, endMs) {
        while (true) {
            value = System.currentTimeMillis()
            val wait = nextTickDelayMs(value, startMs, endMs) ?: break
            delay(wait)
        }
    }
    return now
}

@Composable
private fun RepeatLabel.text(): String = when (this) {
    RepeatLabel.Weekly -> stringResource(R.string.story_header_weekly)
    RepeatLabel.EveryDay -> stringResource(R.string.story_every_day)
    RepeatLabel.EveryMonth -> stringResource(R.string.story_every_month)
    RepeatLabel.EveryYear -> stringResource(R.string.story_every_year)
    is RepeatLabel.EveryNDays -> stringResource(R.string.story_every_n_days, n)
    is RepeatLabel.EveryNWeeks -> stringResource(R.string.story_every_n_weeks, n)
    is RepeatLabel.EveryNMonths -> stringResource(R.string.story_every_n_months, n)
    is RepeatLabel.EveryNYears -> stringResource(R.string.story_every_n_years, n)
}

@Composable
private fun StatusLine.text(): String = when (this) {
    StatusLine.SignupsSoon -> stringResource(R.string.story_ng_signups_soon)
    is StatusLine.StartsInM -> stringResource(R.string.story_ng_starts_in_m, minutes)
    is StatusLine.StartsInH -> stringResource(R.string.story_ng_starts_in_h, hours)
    is StatusLine.StartsInHM -> stringResource(R.string.story_ng_starts_in_h_m, hours, minutes)
}

/**
 * The game's date and time as one lockup: a small calendar tile (weekday, day, month) beside the time, large, in the
 * numeral face, with ONE status line under it (the countdown, "Live now", "Sign-ups open in a moment") and one meta row.
 * It is the only place on the page that says when the game is.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun NextGameHeader(ui: NextGameUi, nowMs: Long, onSetPrice: () -> Unit, modifier: Modifier = Modifier) {
    val configuration = LocalConfiguration.current
    val locale: Locale = remember(configuration) { configuration.locales[0] ?: Locale.getDefault() }
    val cancelled = ui.phase == NextGamePhase.Cancelled
    val parts = remember(ui.displayStartMs, ui.timezone, locale) { gameDateParts(ui.displayStartMs, ui.timezone, locale) }
    val gameDay = ui.phase != NextGamePhase.SignupsSoon && !cancelled && isGameDay(nowMs, ui.startMs, ui.timezone)
    val status = statusLineOf(ui.phase, nowMs, ui.startMs)
    val zone = remember(ui.timezone) { foreignTimezoneLabel(ui.timezone, java.util.TimeZone.getDefault().id) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val ink = if (cancelled) muted else MaterialTheme.colorScheme.onBackground

    Column(modifier.fillMaxWidth().testTag("next-game")) {
        if (ui.showLabel) {
            Text(
                stringResource(R.string.story_next_game),
                style = StoryTextRole.Section.style(),
                modifier = Modifier.padding(bottom = 12.dp).semantics { heading() }.testTag("next-game-label"),
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(20.dp)) {
            Column(
                Modifier
                    .width(72.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(MaterialTheme.colorScheme.secondaryContainer)
                    .padding(vertical = 8.dp)
                    .clearAndSetSemantics { contentDescription = parts.spoken; testTag = "date-tile" },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(parts.weekday, style = StoryNumeralRole.Sm.style(), color = muted)
                Text(parts.day, style = StoryNumeralRole.Md.style(), color = ink)
                Text(parts.month, style = StoryNumeralRole.Sm.style(), color = muted)
            }
            Column(Modifier.weight(1f)) {
                Text(
                    parts.time,
                    style = StoryNumeralRole.Xl.style().copy(textDecoration = if (cancelled) TextDecoration.LineThrough else null),
                    color = ink,
                    modifier = Modifier.testTag("next-game-time"),
                )
                if (zone != null) Text(zone, style = StoryTextRole.Caption.style(), color = muted)
                if (ui.phase == NextGamePhase.Live) {
                    Box(
                        Modifier
                            .padding(top = 4.dp)
                            .heightIn(min = 28.dp)
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.primary)
                            .padding(horizontal = 12.dp)
                            .testTag("live-pill"),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            stringResource(R.string.story_ng_live_now),
                            style = StoryTextRole.Fine.style().copy(fontWeight = FontWeight.Bold),
                            color = MaterialTheme.colorScheme.onPrimary,
                        )
                    }
                }
                if (status != null) {
                    Text(
                        status.text(),
                        style = if (gameDay) StoryTextRole.Label.style() else StoryTextRole.Caption.style(),
                        color = if (gameDay) MaterialTheme.colorScheme.primary else muted,
                        modifier = Modifier.padding(top = 4.dp).testTag("next-game-sub"),
                    )
                }
            }
        }
        if (!cancelled) GameMeta(ui, onSetPrice)
    }
}

/** What stays the same from one game to the next: whether it repeats, how long it lasts, what it costs. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GameMeta(ui: NextGameUi, onSetPrice: () -> Unit) {
    val nothing = ui.repeat == null && ui.durationMinutes <= 0 && ui.priceEach == null && !ui.askForPrice
    if (nothing) return
    FlowRow(
        Modifier.fillMaxWidth().padding(top = 12.dp).testTag("game-meta"),
        horizontalArrangement = Arrangement.spacedBy(20.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        ui.repeat?.let { MetaItem(Icons.Default.Repeat, it.text(), "repeat-pill") }
        if (ui.durationMinutes > 0) MetaItem(Icons.Default.Timer, stringResource(R.string.story_header_duration, ui.durationMinutes), "next-game-length")
        ui.priceEach?.let { each ->
            MetaItem(
                Icons.Default.Payments,
                each + (ui.priceTotal?.let { " · " + stringResource(R.string.story_price_total, it) } ?: ""),
                "price-pill",
            )
        }
        if (ui.askForPrice) {
            Row(
                Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(8.dp)).clickable(onClick = onSetPrice).testTag("set-price"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(Icons.Default.Payments, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp))
                Text(stringResource(R.string.story_set_price), style = StoryTextRole.Label.style(), color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

@Composable
private fun MetaItem(icon: ImageVector, text: String, tag: String) {
    Row(
        Modifier.heightIn(min = 28.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
        Text(text, style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.onSurface)
    }
}

/** What the join button says and whether a debt gets in the way: decided by the screen from the payment gate. */
data class JoinUi(val label: String, val note: String?, val enabled: Boolean, val highlightDebt: Boolean)

/**
 * The RSVP row: one question ("I'm in"), or one answer ("You're in · Team 2") with a way to change it. A signed-out
 * viewer gets [GuestEntry] instead: they have no answer to record, but may still add just their name.
 */
@Composable
fun RsvpRow(
    view: RsvpView,
    join: JoinUi,
    busy: Boolean,
    onJoin: () -> Unit,
    onLeave: () -> Unit,
    modifier: Modifier = Modifier,
    /** "Can't make it" from the choose row: the viewer is not on the list, so only the answer is recorded. */
    onDecline: () -> Unit = {},
) {
    when (view) {
        RsvpView.SignIn -> Unit
        is RsvpView.Choose -> Column(modifier.fillMaxWidth().testTag("rsvp-choose")) {
            join.note?.let {
                Text(it, style = StoryTextRole.Caption.style(), color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(bottom = 8.dp))
            }
            Button(
                onClick = onJoin,
                enabled = join.enabled && !busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
            ) {
                Text(
                    if (view.full && !join.highlightDebt) stringResource(R.string.story_ng_join_bench) else join.label,
                    style = StoryTextRole.Lead.style(),
                    textAlign = TextAlign.Center,
                )
            }
            TextButton(onClick = onDecline, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("rsvp-decline")) {
                Text(stringResource(R.string.story_ng_cant_make_it), style = StoryTextRole.Label.style(), color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
            if (view.full) {
                Text(
                    stringResource(R.string.story_ng_full_helper),
                    style = StoryTextRole.Caption.style(),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp).testTag("full-helper"),
                )
            }
        }
        RsvpView.Out -> {
            var changing by rememberSaveable { mutableStateOf(false) }
            Column(modifier.fillMaxWidth().testTag("rsvp-out")) {
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.story_ng_youre_out), style = StoryTextRole.Lead.style(), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f).testTag("rsvp-status"))
                    TextButton(onClick = { changing = !changing }, enabled = !busy) {
                        Text(stringResource(R.string.story_ng_change), style = StoryTextRole.Label.style(), textAlign = TextAlign.End)
                    }
                }
                if (changing) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Button(onClick = { changing = false; onJoin() }, enabled = join.enabled && !busy, modifier = Modifier.weight(1f).heightIn(min = 56.dp)) {
                            Text(join.label, style = StoryTextRole.Label.style(), textAlign = TextAlign.Center)
                        }
                        TextButton(onClick = { changing = false }, modifier = Modifier.weight(1f).heightIn(min = 56.dp)) {
                            Text(stringResource(R.string.story_ng_stay_out), style = StoryTextRole.Label.style(), textAlign = TextAlign.Center)
                        }
                    }
                }
            }
        }
        is RsvpView.In, is RsvpView.Bench -> {
            var changing by rememberSaveable { mutableStateOf(false) }
            val text = when (view) {
                is RsvpView.In -> view.team?.let { stringResource(R.string.story_ng_youre_in_team, it) } ?: stringResource(R.string.story_ng_youre_in)
                is RsvpView.Bench -> stringResource(R.string.story_ng_youre_on_bench, view.position)
                else -> ""
            }
            Column(modifier.fillMaxWidth().testTag("rsvp-answer")) {
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(text, style = StoryTextRole.Lead.style(), modifier = Modifier.weight(1f).testTag("rsvp-status"))
                    TextButton(onClick = { changing = !changing }, enabled = !busy) {
                        Text(stringResource(R.string.story_ng_change), style = StoryTextRole.Label.style(), textAlign = TextAlign.End)
                    }
                }
                if (changing) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        OutlinedButton(onClick = { changing = false; onLeave() }, enabled = !busy, modifier = Modifier.weight(1f).heightIn(min = 56.dp)) {
                            Text(stringResource(R.string.story_ng_cant_make_it), style = StoryTextRole.Label.style(), textAlign = TextAlign.Center)
                        }
                        TextButton(onClick = { changing = false }, modifier = Modifier.weight(1f).heightIn(min = 56.dp)) {
                            Text(stringResource(R.string.story_ng_keep_spot), style = StoryTextRole.Label.style(), textAlign = TextAlign.Center)
                        }
                    }
                }
            }
        }
    }
}

/**
 * The signed-out way onto the list: the quiet "Or add just your name" line, opening a one-field panel. It posts the
 * same guest add the web page does (`linkToAccount = false`), so the server's name, capacity, duplicate, validation
 * and rate-limit rules still apply. Wear has no event page, so this entry point exists only on `:app`.
 */
@Composable
fun GuestEntry(
    busy: Boolean,
    onSubmit: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    if (!open) {
        TextButton(
            onClick = { open = true },
            modifier = modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("guest-add-just-name"),
        ) {
            Text(
                stringResource(R.string.story_ng_add_just_name),
                style = StoryTextRole.Label.style(),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
        return
    }
    Column(modifier.fillMaxWidth().testTag("guest-add-panel")) {
        Text(stringResource(R.string.story_ng_add_your_name), style = StoryTextRole.Section.style())
        OutlinedTextField(
            value = name,
            onValueChange = { name = it },
            singleLine = true,
            label = { Text(stringResource(R.string.story_ng_your_name_field)) },
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag("guest-name-field"),
        )
        Button(
            onClick = { name.trim().takeIf { it.isNotEmpty() }?.let(onSubmit) },
            enabled = name.isNotBlank() && !busy,
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp).heightIn(min = 56.dp).testTag("guest-add-me"),
        ) {
            Text(stringResource(R.string.story_ng_add_me), style = StoryTextRole.Lead.style())
        }
        TextButton(onClick = { open = false }, modifier = Modifier.align(Alignment.End)) {
            Text(stringResource(R.string.cancel))
        }
    }
}

/**
 * What a signed-out viewer gets where a member gets their RSVP row: always a way to sign in, and — while the roster
 * is open — the quiet "Or add just your name" entry. Sign-in stays available with a closed roster so an account
 * holder who arrived on a guest link is never stranded on the anonymous path (#2182).
 */
@Composable
fun SignedOutEntry(
    rosterOpen: Boolean,
    busy: Boolean,
    onSignIn: () -> Unit,
    onSubmit: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    TextButton(
        onClick = onSignIn,
        modifier = modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("guest-sign-in"),
    ) {
        Text(
            stringResource(R.string.sign_in),
            style = StoryTextRole.Label.style(),
            color = MaterialTheme.colorScheme.primary,
            textAlign = TextAlign.Center,
        )
    }
    if (rosterOpen) GuestEntry(busy = busy, onSubmit = onSubmit)
}

@Composable
fun LiveScore(
    teamOneName: String, teamTwoName: String, scoreOne: Int?, scoreTwo: Int?,
    canScore: Boolean, onIncrement: (String) -> Unit, onCorrect: (String, Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    var correcting by remember { mutableStateOf<String?>(null) }
    var value by remember { mutableStateOf("") }
    val sides = listOf("one" to teamOneName, "two" to teamTwoName)
    fun scoreOf(side: String): Int? = if (side == "one") scoreOne else scoreTwo
    Column(modifier.fillMaxWidth().padding(top = 12.dp).testTag("live-score")) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            sides.forEachIndexed { index, (side, name) ->
                Column(Modifier.weight(1f), horizontalAlignment = if (index == 0) Alignment.Start else Alignment.End) {
                    Text(name, style = StoryTextRole.Label.style(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text((scoreOf(side) ?: 0).toString(), style = StoryNumeralRole.Xl.style(), modifier = Modifier.testTag("live-score-$side"))
                    if (canScore) Row {
                        TextButton(onClick = { onIncrement(side) }, modifier = Modifier.testTag("live-score-add-$side")) { Text("+1") }
                        TextButton(onClick = { correcting = side; value = (scoreOf(side) ?: 0).toString() }, modifier = Modifier.testTag("live-score-correct-$side")) { Text(stringResource(R.string.score)) }
                    }
                }
            }
        }
    }
    if (correcting != null) AlertDialog(
        onDismissRequest = { correcting = null },
        title = { Text(stringResource(R.string.score) + " " + (sides.firstOrNull { it.first == correcting }?.second ?: "")) },
        text = { OutlinedTextField(value = value, onValueChange = { value = it }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.testTag("live-score-input")) },
        confirmButton = { TextButton(onClick = { value.toIntOrNull()?.takeIf { it >= 0 }?.let { onCorrect(correcting!!, it); correcting = null } }) { Text(stringResource(R.string.save)) } },
        dismissButton = { TextButton(onClick = { correcting = null }) { Text(stringResource(R.string.cancel)) } },
    )
}

/** Same set-completion rule as the watch and the history record: 6 with a two-game lead, or a won tiebreak. */
private fun isCompletedLiveSet(set: SetScore): Boolean {
    val one = set.tiebreakTeamOne
    val two = set.tiebreakTeamTwo
    if (one != null && two != null) return maxOf(one, two) >= 7 && kotlin.math.abs(one - two) >= 2
    val high = maxOf(set.teamOne, set.teamTwo)
    return high >= 6 && (kotlin.math.abs(set.teamOne - set.teamTwo) >= 2 || high >= 7)
}

/** Sets won from the completed sets only — an in-progress set contributes nothing. */
internal fun liveSetsWon(sets: List<SetScore>): Pair<Int, Int> {
    var one = 0
    var two = 0
    sets.forEach { set ->
        if (!isCompletedLiveSet(set)) return@forEach
        val tb1 = set.tiebreakTeamOne
        val tb2 = set.tiebreakTeamTwo
        val oneWon = if (tb1 != null && tb2 != null) tb1 > tb2 else set.teamOne > set.teamTwo
        val twoWon = if (tb1 != null && tb2 != null) tb2 > tb1 else set.teamTwo > set.teamOne
        if (oneWon) one++ else if (twoWon) two++
    }
    return one to two
}

/**
 * The phone's live set scorer for tennis/padel. Every +/− tap writes the whole list through the
 * same live `Game` seam as single-number scoring; a tiebreak toggle adds or removes its points.
 */
@Composable
fun LiveSetsScore(
    teamOneName: String, teamTwoName: String, scoreSets: List<SetScore>, canScore: Boolean,
    onSave: (List<SetScore>) -> Unit, modifier: Modifier = Modifier,
) {
    fun update(index: Int, change: (SetScore) -> SetScore) {
        onSave(scoreSets.mapIndexed { i, set -> if (i == index) change(set) else set })
    }
    fun bump(index: Int, field: String, delta: Int) {
        update(index) { set ->
            when (field) {
                "one" -> set.copy(teamOne = (set.teamOne + delta).coerceAtLeast(0))
                "two" -> set.copy(teamTwo = (set.teamTwo + delta).coerceAtLeast(0))
                "tbOne" -> set.copy(tiebreakTeamOne = ((set.tiebreakTeamOne ?: 0) + delta).coerceAtLeast(0))
                else -> set.copy(tiebreakTeamTwo = ((set.tiebreakTeamTwo ?: 0) + delta).coerceAtLeast(0))
            }
        }
    }
    fun toggleTiebreak(index: Int) {
        update(index) { set ->
            if (set.tiebreakTeamOne == null || set.tiebreakTeamTwo == null)
                set.copy(tiebreakTeamOne = 0, tiebreakTeamTwo = 0)
            else set.copy(tiebreakTeamOne = null, tiebreakTeamTwo = null)
        }
    }

    val won = liveSetsWon(scoreSets)
    Column(modifier.fillMaxWidth().padding(top = 12.dp).testTag("live-sets-score")) {
        Text(
            "$teamOneName  ${won.first} – ${won.second}  $teamTwoName",
            style = StoryTextRole.Label.style(), color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
        )
        scoreSets.forEachIndexed { index, set ->
            Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                Text("Set ${index + 1}", style = StoryTextRole.Label.style(), modifier = Modifier.testTag("live-sets-label-$index"))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("one" to set.teamOne, "two" to set.teamTwo).forEach { (side, value) ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (canScore) TextButton(onClick = { bump(index, side, -1) }, modifier = Modifier.testTag("live-sets-dec-$side-$index")) { Text("−") }
                            Text(value.toString(), style = StoryNumeralRole.Xl.style(), modifier = Modifier.testTag("live-sets-$side-$index"))
                            if (canScore) TextButton(onClick = { bump(index, side, 1) }, modifier = Modifier.testTag("live-sets-inc-$side-$index")) { Text("+") }
                        }
                    }
                }
                if (canScore) OutlinedButton(onClick = { toggleTiebreak(index) }, modifier = Modifier.testTag("live-sets-tiebreak-$index")) {
                    Text(if (set.tiebreakTeamOne == null || set.tiebreakTeamTwo == null) "Add tiebreak" else "Remove tiebreak")
                }
                if (set.tiebreakTeamOne != null && set.tiebreakTeamTwo != null) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("tbOne" to set.tiebreakTeamOne!!, "tbTwo" to set.tiebreakTeamTwo!!).forEach { (side, value) ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (canScore) TextButton(onClick = { bump(index, side, -1) }, modifier = Modifier.testTag("live-sets-dec-$side-$index")) { Text("−") }
                                Text(value.toString(), modifier = Modifier.testTag("live-sets-$side-$index"))
                                if (canScore) TextButton(onClick = { bump(index, side, 1) }, modifier = Modifier.testTag("live-sets-inc-$side-$index")) { Text("+") }
                            }
                        }
                    }
                }
            }
        }
        if (canScore) Button(
            onClick = { onSave(scoreSets + SetScore(0, 0)) },
            enabled = scoreSets.size < 5,
            modifier = Modifier.fillMaxWidth().testTag("live-sets-add-set"),
        ) { Text("Add set") }
    }
}
