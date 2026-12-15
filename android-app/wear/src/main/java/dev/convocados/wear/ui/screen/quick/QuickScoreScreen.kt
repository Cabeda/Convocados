package dev.convocados.wear.ui.screen.quick

import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.ButtonGroup
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import dev.convocados.wear.R
import dev.convocados.wear.data.api.TennisTeam
import dev.convocados.wear.data.api.displayTennisPoint
import dev.convocados.wear.data.api.displayTennisPointForTeam
import dev.convocados.wear.data.api.tennisGameScore
import dev.convocados.wear.ui.RememberKeepScreenOn
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.ui.scoreContentPadding
import dev.convocados.wear.ui.scoreEdgePadding
import dev.convocados.wear.ui.roundListInset
import dev.convocados.wear.ui.ongoing.OngoingLaunch
import dev.convocados.wear.ui.ongoing.RememberOngoingActivity
import dev.convocados.wear.ui.ongoing.ongoingScoreText
import dev.convocados.wear.ui.ongoing.shouldShowQuickGameOngoing
import dev.convocados.wear.ui.screen.score.GameClock
import dev.convocados.wear.ui.screen.score.GameEdgeProgress
import dev.convocados.wear.ui.screen.score.LARGE_FONT_SCALE
import dev.convocados.wear.ui.screen.score.MIN_DISPLAY_DP_FOR_SET_HISTORY
import dev.convocados.wear.ui.screen.score.SCORE_HINT_TOP_INSET
import dev.convocados.wear.ui.screen.score.TeamScoreButton
import dev.convocados.wear.ui.screen.score.gameActionSemantics
import dev.convocados.wear.ui.screen.score.tennisNameStyle
import dev.convocados.wear.ui.screen.score.TennisActionLabel
import kotlinx.coroutines.delay
import java.time.Instant


@Composable
fun QuickScoreScreen(
    viewModel: QuickScoreViewModel,
    onEnd: () -> Unit = {},
    onRestart: () -> Unit = {},
    onSave: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsState()

    RememberKeepScreenOn(true)

    val kickoffMs = state.kickoffEpochMs
    // Play policy: a running quick game must surface an Ongoing Activity.
    RememberOngoingActivity(
        enabled = shouldShowQuickGameOngoing(kickoffMs, state.durationMinutes, System.currentTimeMillis()),
        title = stringResource(R.string.ongoing_quick_title),
        text = ongoingScoreText(
            stringResource(R.string.team_default_1),
            state.scoreOne,
            stringResource(R.string.team_default_2),
            state.scoreTwo,
        ),
        launch = OngoingLaunch(quickGame = true),
    )
    if (kickoffMs == null) return // no active quick game; caller handles end

    QuickScoreContent(
        state = state,
        onIncrementOne = viewModel::incrementScoreOne,
        onDecrementOne = viewModel::decrementScoreOne,
        onIncrementTwo = viewModel::incrementScoreTwo,
        onDecrementTwo = viewModel::decrementScoreTwo,
        onNextSet = viewModel::advanceSet,
        onToggleTiebreak = viewModel::toggleTiebreak,
        onEnd = onEnd,
        onSave = onSave,
    )
}

/**
 * Stateless quick-game renderer for deterministic previews and shape-regression
 * screenshots. Production lifecycle/ongoing-activity wiring lives in
 * [QuickScoreScreen].
 */
@Composable
internal fun QuickScoreContent(
    state: QuickScoreUiState,
    onIncrementOne: () -> Unit,
    onDecrementOne: () -> Unit,
    onIncrementTwo: () -> Unit,
    onDecrementTwo: () -> Unit,
    onNextSet: () -> Unit,
    onToggleTiebreak: () -> Unit,
    onEnd: () -> Unit = {},
    onSave: () -> Unit = {},
    nowOverride: Instant? = null,
) {
    val kickoffMs = state.kickoffEpochMs ?: return

    var now by remember(nowOverride) { mutableStateOf(nowOverride ?: Instant.now()) }
    if (nowOverride == null) {
        LaunchedEffect(Unit) {
            while (true) {
                now = Instant.now()
                delay(1000)
            }
        }
    }

    val totalDurationMs = state.durationMinutes.toLong() * 60_000L
    val elapsedMs = now.toEpochMilli() - kickoffMs
    val progress = (elapsedMs.toFloat() / totalDurationMs).coerceIn(0f, 1f)

    // ADR 0027: alarm tick marks at every interval, next one emphasised.
    val alarmFractions = if (state.alarmIntervalMinutes > 0) {
        (1..(state.durationMinutes / state.alarmIntervalMinutes)).map { i ->
            (i * state.alarmIntervalMinutes * 60_000L).toFloat() / totalDurationMs
        }
    } else emptyList()
    val nextAlarmFraction = if (state.alarmIntervalMinutes > 0) {
        val intervalMs = state.alarmIntervalMinutes * 60_000L
        val next = ((elapsedMs / intervalMs) + 1) * intervalMs
        if (next <= totalDurationMs) (next.toFloat() / totalDurationMs) else null
    } else null

    Box(
        Modifier
            .fillMaxSize()
            .roundBezelClip(),
    ) {
        ScreenScaffold { contentPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .scoreEdgePadding(contentPadding)
                    .pointerInput(Unit) {
                        // Swipe up ends the quick game; swipe down saves it to an event.
                        val threshold = 64.dp.toPx()
                        var dragY = 0f
                        detectVerticalDragGestures(
                            onDragStart = { dragY = 0f },
                            onDragEnd = {
                                when {
                                    dragY < -threshold -> onEnd()
                                    dragY > threshold -> onSave()
                                }
                            },
                        ) { _, dy -> dragY += dy }
                    },
            ) {
                if (isQuickStructuredSport(state.sport)) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        QuickSetScoreEditor(
                            modifier = Modifier.fillMaxSize(),
                            state = state,
                            onIncrementOne = onIncrementOne,
                            onDecrementOne = onDecrementOne,
                            onIncrementTwo = onIncrementTwo,
                            onDecrementTwo = onDecrementTwo,
                            onNextSet = onNextSet,
                            onToggleTiebreak = onToggleTiebreak,
                            onEnd = onEnd,
                            onSave = onSave,
                        )
                    }
                } else {
                    // The whole display is the control: left half scores team
                    // one, right half team two. The ring and the clock draw
                    // over it, so nothing is reserved for them. On square both
                    // halves fill the display, so every point in a half taps.
                    Row(
                        // End/Save are swipe-only in this layout too (the
                        // parent box owns the swipes): expose them as
                        // TalkBack custom actions at every size and font
                        // scale, on the labelled anchor the structured
                        // editor uses. The tiles keep their own stops.
                        modifier = Modifier
                            .fillMaxSize()
                            .gameActionSemantics(
                                description = stringResource(R.string.game_actions),
                                actions = listOf(
                                    CustomAccessibilityAction(stringResource(R.string.quick_end_action)) { onEnd(); true },
                                    CustomAccessibilityAction(stringResource(R.string.quick_save_action)) { onSave(); true },
                                ),
                            ),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        TeamScoreButton(
                            teamName = stringResource(R.string.team_default_1),
                            score = state.scoreOne,
                            container = MaterialTheme.colorScheme.primaryContainer,
                            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            onIncrement = onIncrementOne,
                            onDecrement = onDecrementOne,
                            enabled = true,
                            modifier = Modifier.weight(1f),
                            shape = RectangleShape,
                            nameStyle = tennisNameStyle(),
                        )
                        TeamScoreButton(
                            teamName = stringResource(R.string.team_default_2),
                            score = state.scoreTwo,
                            container = MaterialTheme.colorScheme.tertiaryContainer,
                            contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                            onIncrement = onIncrementTwo,
                            onDecrement = onDecrementTwo,
                            enabled = true,
                            modifier = Modifier.weight(1f),
                            shape = RectangleShape,
                            nameStyle = tennisNameStyle(),
                        )
                    }
                }
                if (elapsedMs >= 0) {
                    GameEdgeProgress(
                        progress = progress,
                        alarmFractions = alarmFractions,
                        nextAlarmFraction = nextAlarmFraction,
                        modifier = Modifier.fillMaxSize(),
                    )
                    val s = elapsedMs / 1000
                    GameClock(
                        text = "%d:%02d".format(s / 60, s % 60),
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = 4.dp),
                    )
                }
                // Swipe hint (no numeric countdown — ADR 0027). Clears the
                // 12-o'clock progress marker on round screens; pill background
                // keeps it legible where the marker crosses. Visible in every
                // layout including compact structured, where the editor's top
                // padding clears it: these are the only on-screen cues for the
                // terminal End/Save swipes, which have no buttons anywhere.
                Text(
                    text = stringResource(R.string.quick_swipe_hint),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .padding(top = SCORE_HINT_TOP_INSET)
                        .clip(RoundedCornerShape(50))
                        .background(MaterialTheme.colorScheme.surfaceContainer)
                        .padding(horizontal = 10.dp, vertical = 2.dp),
                )
            }
        }
    }
}


@Composable
private fun QuickSetScoreEditor(
    state: QuickScoreUiState,
    onIncrementOne: () -> Unit,
    onDecrementOne: () -> Unit,
    onIncrementTwo: () -> Unit,
    onDecrementTwo: () -> Unit,
    onNextSet: () -> Unit,
    onToggleTiebreak: () -> Unit,
    onEnd: () -> Unit = {},
    onSave: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val currentSet = state.scoreSets.lastOrNull()
    val currentGame = currentSet?.tennisGameScore() ?: dev.convocados.wear.data.api.TennisGameScore()
    val isTiebreak = currentSet?.tiebreakTeamOne != null && currentSet.tiebreakTeamTwo != null
    val setSummary = state.scoreSets.joinToString(" · ") { set ->
        if (set.tiebreakTeamOne != null && set.tiebreakTeamTwo != null) {
            "${set.teamOne}-${set.teamTwo} (${set.tiebreakTeamOne}-${set.tiebreakTeamTwo})"
        } else {
            "${set.teamOne}-${set.teamTwo}"
        }
    }.ifEmpty { "0-0" }
    val largeFont = LocalDensity.current.fontScale >= LARGE_FONT_SCALE
    // The sets won are the only place the match history appears, so the
    // history only steps aside where the score needs the room.
    val showHistory = !largeFont || LocalConfiguration.current.screenHeightDp >= MIN_DISPLAY_DP_FOR_SET_HISTORY
    // Same compact concession as the live tennis editor (#1463), minus the
    // dropped action row: on a 227dp round display at 2x the header plus
    // action row leave the tiles shorter than their content (the score
    // painted over the buttons), but the buttons stay visible here — unlike
    // live tennis, which drops two rows, quick tennis has only one, and the
    // stepped-down score (see TeamScoreButton) pays for it. The header is
    // what goes, and horizontal swipes carry Next/Tie as a supplement
    // (vertical swipes stay End/Save, owned by the parent box).
    val compact = largeFont && LocalConfiguration.current.screenHeightDp < MIN_DISPLAY_DP_FOR_SET_HISTORY

    val nextSetLabel = stringResource(R.string.next_set)
    val tiebreakLabel = stringResource(if (isTiebreak) R.string.games else R.string.tiebreak)
    val endGameLabel = stringResource(R.string.quick_end_action)
    val saveGameLabel = stringResource(R.string.quick_save_action)
    Column(
        modifier = modifier
            // Compact keeps Next/Tie visible as buttons, but End/Save have
            // no buttons in any layout — only swipes. End/Save are therefore
            // TalkBack custom actions unconditionally, not only in compact:
            // at the default font (or on a ≥320dp display) a TalkBack player
            // otherwise has no reachable way to end or save (WCAG 2.5.7 /
            // 4.1.2). Next/Tie join them in compact, where their swipes
            // carry the load; outside compact their buttons are the stops.
            // The visible pill above teaches sighted players the same swipes.
            .gameActionSemantics(
                description = stringResource(R.string.game_actions),
                actions = listOfNotNull(
                    if (compact && state.scoreSets.size < 5) {
                        CustomAccessibilityAction(nextSetLabel) { onNextSet(); true }
                    } else {
                        null
                    },
                    if (compact) {
                        CustomAccessibilityAction(tiebreakLabel) { onToggleTiebreak(); true }
                    } else {
                        null
                    },
                    CustomAccessibilityAction(endGameLabel) { onEnd(); true },
                    CustomAccessibilityAction(saveGameLabel) { onSave(); true },
                ),
            )
            .pointerInput(compact) {
                if (compact) {
                    val threshold = 64.dp.toPx()
                    var dragX = 0f
                    detectHorizontalDragGestures(
                        onDragStart = { dragX = 0f },
                        onDragEnd = {
                            when {
                                dragX < -threshold && state.scoreSets.size < 5 -> onNextSet()
                                dragX > threshold -> onToggleTiebreak()
                            }
                        },
                    ) { _, dx -> dragX += dx }
                }
            }
            // The swipe hint pill sits at the top of the screen (20dp offset,
            // labelSmall line + 4dp pill padding) and grows with the font
            // scale, so the header clears it at every scale: the old fixed
            // 28dp left the pill overlapping the header at the default font
            // size, and 54dp still ate tile height at 2x on small displays.
            // Compact drops the header but not the pill: this same padding
            // clears the pill there too, and the stepped-down compact score
            // is what leaves the tiles their height (see TeamScoreButton).
            .padding(
                start = 4.dp,
                end = 4.dp,
                top = 30.dp + 14.dp * LocalDensity.current.fontScale,
                bottom = 28.dp,
            ),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (!compact && largeFont) {
            // One line at a large font scale: the set number and the sets won.
            // The hint pill owns the top of the quick screen, so a second
            // header line would sit under it.
            Text(
                text = buildAnnotatedString {
                    withStyle(SpanStyle(color = MaterialTheme.colorScheme.primary)) {
                        append(
                            if (isTiebreak) {
                                stringResource(R.string.tiebreak)
                            } else {
                                stringResource(R.string.quick_set_number, state.scoreSets.size.coerceAtLeast(1))
                            },
                        )
                    }
                    if (showHistory) {
                        append("  ·  ")
                        withStyle(SpanStyle(color = MaterialTheme.colorScheme.onSurfaceVariant)) {
                            append(setSummary)
                        }
                    }
                },
                style = MaterialTheme.typography.labelSmall,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        } else if (!compact) {
            Text(
                text = "$setSummary  ·  ${state.scoreOne}-${state.scoreTwo}  ·  ${displayTennisPoint(currentGame)}",
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = if (isTiebreak) {
                    stringResource(R.string.tiebreak)
                } else {
                    stringResource(R.string.quick_set_number, state.scoreSets.size.coerceAtLeast(1))
                },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Row(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .roundListInset(),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            TeamScoreButton(
                teamName = stringResource(R.string.team_default_1),
                score = if (isTiebreak) currentSet.tiebreakTeamOne else currentSet?.teamOne ?: 0,
                scoreLabel = if (isTiebreak) {
                    currentSet.tiebreakTeamOne.toString()
                } else {
                    displayTennisPointForTeam(currentGame, TennisTeam.ONE)
                },
                container = MaterialTheme.colorScheme.primaryContainer,
                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                onIncrement = onIncrementOne,
                onDecrement = onDecrementOne,
                enabled = true,
                modifier = Modifier.weight(1f),
                nameStyle = tennisNameStyle(),
                // Compact keeps the button row below the tiles, and the
                // editor's bottom padding already reserves the clock band:
                // don't pay the reserve twice.
                bottomPadding = if (compact) 12.dp else 10.dp,
            )
            TeamScoreButton(
                teamName = stringResource(R.string.team_default_2),
                score = if (isTiebreak) currentSet.tiebreakTeamTwo else currentSet?.teamTwo ?: 0,
                scoreLabel = if (isTiebreak) {
                    currentSet.tiebreakTeamTwo.toString()
                } else {
                    displayTennisPointForTeam(currentGame, TennisTeam.TWO)
                },
                container = MaterialTheme.colorScheme.tertiaryContainer,
                contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                onIncrement = onIncrementTwo,
                onDecrement = onDecrementTwo,
                enabled = true,
                modifier = Modifier.weight(1f),
                nameStyle = tennisNameStyle(),
                // Compact keeps the button row below the tiles, and the
                // editor's bottom padding already reserves the clock band:
                // don't pay the reserve twice.
                bottomPadding = if (compact) 12.dp else 10.dp,
            )
        }
        // Expressive connected actions instead of loose CompactButtons.
        // Compact keeps the row visible: hiding Next/Tie behind swipes alone
        // leaves sighted players at 227dp/2x with no control to tap. The
        // height comes from the header above (dropped in compact) and the
        // stepped-down score, not from the buttons.
        val nextSetSource = remember { MutableInteractionSource() }
        val tiebreakSource = remember { MutableInteractionSource() }
        ButtonGroup(Modifier.fillMaxWidth().roundListInset()) {
            Button(
                onClick = onNextSet,
                enabled = state.scoreSets.size < 5,
                modifier = Modifier.animateWidth(nextSetSource),
                interactionSource = nextSetSource,
            ) {
                TennisActionLabel(
                    text = stringResource(R.string.next_set),
                    short = stringResource(R.string.next_short),
                )
            }
            Button(onClick = onToggleTiebreak,
                modifier = Modifier.animateWidth(tiebreakSource),
                interactionSource = tiebreakSource,
            ) {
                TennisActionLabel(
                    text = stringResource(if (isTiebreak) R.string.games else R.string.tiebreak),
                    short = stringResource(if (isTiebreak) R.string.games else R.string.tiebreak_short),
                )
            }
        }
    }
}
