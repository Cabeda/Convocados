package dev.convocados.wear.ui.screen.score

import android.view.HapticFeedbackConstants
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.wear.compose.material3.*
import dev.convocados.wear.R
import dev.convocados.wear.data.repository.ScorePlayer
import dev.convocados.wear.data.api.TennisTeam
import dev.convocados.wear.data.api.displayTennisPoint
import dev.convocados.wear.data.api.displayTennisPointForTeam
import dev.convocados.wear.data.api.tennisGameScore
import dev.convocados.wear.ui.LocalAmbientMode
import dev.convocados.wear.ui.RememberKeepScreenOn
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.ui.scoreContentPadding
import dev.convocados.wear.ui.scoreEdgePadding
import androidx.compose.ui.graphics.RectangleShape
import dev.convocados.wear.ui.roundListInset
import dev.convocados.wear.ui.roundSafeWidth
import dev.convocados.wear.ui.ongoing.OngoingLaunch
import dev.convocados.wear.ui.ongoing.RememberOngoingActivity
import dev.convocados.wear.ui.ongoing.ongoingScoreText
import dev.convocados.wear.ui.ongoing.shouldShowLiveGameOngoing
import dev.convocados.wear.ui.theme.Warning
import dev.convocados.wear.util.GameScorePhase
import dev.convocados.wear.util.formatRelativeTime
import dev.convocados.wear.util.gameScorePhase
import dev.convocados.wear.util.parseInstant
import dev.convocados.wear.util.sportDurationMinutes
import kotlinx.coroutines.delay
import java.time.Instant


@Composable
fun ScoreScreen(
    eventId: String,
    viewModel: ScoreViewModel,
    onTeams: () -> Unit = {},
    onFinish: () -> Unit = {},
) {
    LaunchedEffect(eventId) { viewModel.load(eventId) }
    // Returning from Teams refreshes the roster so goal mode turns on once
    // players are assigned.
    LifecycleResumeEffect(eventId) {
        viewModel.refreshRoster(eventId)
        onPauseOrDispose {}
    }

    // ADR 0031 pilot: tier-up after a scored point buzzes once per history.
    val hapticFeedback = LocalHapticFeedback.current
    LaunchedEffect(Unit) {
        viewModel.tierUp.collect { hapticFeedback.performHapticFeedback(HapticFeedbackType.LongPress) }
    }

    val state by viewModel.uiState.collectAsState()
    val isAmbient = LocalAmbientMode.current
    val view = LocalView.current
    LaunchedEffect(isAmbient) {
        if (isAmbient) viewModel.closeScorerPicker()
    }
    LaunchedEffect(state.goalFlash) {
        if (state.goalFlash != null) {
            view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
        }
    }
    val scorePhase = gameScorePhase(
        dateTime = state.game?.dateTime,
        kickoffEpochMs = state.kickoffEpochMs,
    )

    // Hold the screen awake whenever the per-event setting is on — including
    // the pre-start state, so a solo organizer can set up without the watch
    // sleeping mid-game.
    RememberKeepScreenOn(state.keepScreenOn)

    // Play policy: a live scoring session must surface an Ongoing Activity.
    RememberOngoingActivity(
        enabled = shouldShowLiveGameOngoing(isScoring = state.history != null),
        title = state.game?.title ?: stringResource(R.string.ongoing_score_title),
        text = ongoingScoreText(state.teamOneName, state.scoreOne, state.teamTwoName, state.scoreTwo),
        launch = OngoingLaunch(eventId = eventId),
    )

    Box(
        Modifier
            .fillMaxSize()
            .roundBezelClip(),
    ) {
        ScreenScaffold { contentPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .scoreEdgePadding(contentPadding),
                contentAlignment = Alignment.Center,
            ) {
                when {
                    state.isLoading -> {
                        CircularProgressIndicator()
                    }
                    // Gate by game phase so a game that hasn't started never
                    // shows a dead "Start scoring" button. We explain why and
                    // offer a useful alternative instead. A running game is
                    // never locked by the clock (#1360): the organizer closes
                    // it with the Finish action.
                    scorePhase == GameScorePhase.NOT_STARTED -> {
                        OffWindowGameContent(
                            state = state,
                            onTeams = onTeams,
                        )
                    }
                    state.history == null -> {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            // Horizontal only: a full vertical padding eats the budget the trailing
                            // button needs, and Column squeezes its last child before it overflows.
                            modifier = Modifier.padding(horizontal = 16.dp),
                        ) {
                            Text(
                                text = state.game?.title ?: stringResource(R.string.score_title),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                                textAlign = TextAlign.Center,
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            if (state.isStarting) {
                                CircularProgressIndicator(modifier = Modifier.size(24.dp))
                            } else {
                                Button(
                                    onClick = { viewModel.startGame() },
                                    modifier = Modifier.fillMaxWidth(),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = MaterialTheme.colorScheme.primary,
                                        contentColor = MaterialTheme.colorScheme.onPrimary,
                                    ),
                                ) {
                                    Text(stringResource(R.string.start_scoring))
                                }
                            }
                            state.error?.let { error ->
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = error,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.error,
                                    textAlign = TextAlign.Center,
                                )
                            }
                            Spacer(modifier = Modifier.height(4.dp))
                            Button(
                                onClick = onTeams,
                                modifier = Modifier.fillMaxWidth().roundListInset(),
                                colors = ButtonDefaults.filledTonalButtonColors(),
                            ) {
                                Text(stringResource(R.string.teams_title))
                            }
                        }
                    }
                    else -> {
                        val pickerTeam = state.pickerTeam
                        if (isAmbient) {
                            AmbientScoreDisplay(state = state)
                        } else if (pickerTeam != null) {
                            ScorerPicker(
                                state = state,
                                team = pickerTeam,
                                onPickScorer = { scorer -> viewModel.recordGoal(pickerTeam, scorer) },
                                onCancel = viewModel::closeScorerPicker,
                            )
                        } else if (state.isTennisScoring) {
                            TennisScoreEditor(
                                state = state,
                                onIncrementOne = viewModel::incrementScoreOne,
                                onDecrementOne = viewModel::decrementScoreOne,
                                onIncrementTwo = viewModel::incrementScoreTwo,
                                onDecrementTwo = viewModel::decrementScoreTwo,
                                onNextSet = viewModel::advanceSet,
                                onToggleTiebreak = viewModel::toggleTiebreak,
                                onTeams = onTeams,
                                onFinish = onFinish,
                                onUndo = {
                                    viewModel.undoLastScore()
                                    view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                                },
                            )
                        } else {
                            ScoreEditor(
                                state = state,
                                onIncrementOne = viewModel::incrementScoreOne,
                                onDecrementOne = viewModel::decrementScoreOne,
                                onIncrementTwo = viewModel::incrementScoreTwo,
                                onDecrementTwo = viewModel::decrementScoreTwo,
                                onTeams = onTeams,
                                onFinish = onFinish,
                                onSelectTeam = viewModel::selectTeamForGoal,
                                onUndo = {
                                    viewModel.undoLastScore()
                                    view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * Stateless live-score renderer for deterministic previews and screenshot fixtures.
 * Production navigation keeps lifecycle, loading, and repository orchestration in
 * [ScoreScreen]; this function only renders a supplied state.
 */
@Composable
fun ScoreFixtureContent(
    state: ScoreUiState,
    isAmbient: Boolean = false,
    now: Instant,
    onTeams: () -> Unit = {},
    onFinish: () -> Unit = {},
    onIncrementOne: () -> Unit = {},
    onDecrementOne: () -> Unit = {},
    onIncrementTwo: () -> Unit = {},
    onDecrementTwo: () -> Unit = {},
    onNextSet: () -> Unit = {},
    onToggleTiebreak: () -> Unit = {},
    onUndo: () -> Unit = {},
    onSelectTeam: (Team) -> Unit = {},
    onPickScorer: (Team, ScorePlayer?) -> Unit = { _, _ -> },
    onCancelPicker: () -> Unit = {},
) {
    Box(
        Modifier
            .fillMaxSize()
            .roundBezelClip(),
    ) {
        ScreenScaffold { contentPadding ->
            Box(
                Modifier
                    .fillMaxSize()
                    .scoreEdgePadding(contentPadding),
                contentAlignment = Alignment.Center,
            ) {
                val pickerTeam = state.pickerTeam
                if (isAmbient) {
                    AmbientScoreDisplay(state)
                } else if (pickerTeam != null) {
                    ScorerPicker(
                        state = state,
                        team = pickerTeam,
                        onPickScorer = { scorer -> onPickScorer(pickerTeam, scorer) },
                        onCancel = onCancelPicker,
                    )
                } else if (state.isTennisScoring) {
                    TennisScoreEditor(
                        state = state,
                        onIncrementOne = onIncrementOne,
                        onDecrementOne = onDecrementOne,
                        onIncrementTwo = onIncrementTwo,
                        onDecrementTwo = onDecrementTwo,
                        onNextSet = onNextSet,
                        onToggleTiebreak = onToggleTiebreak,
                        onTeams = onTeams,
                        onFinish = onFinish,
                        onUndo = onUndo,
                        nowOverride = now,
                    )
                } else {
                    ScoreEditor(
                        state = state,
                        onIncrementOne = onIncrementOne,
                        onDecrementOne = onDecrementOne,
                        onIncrementTwo = onIncrementTwo,
                        onDecrementTwo = onDecrementTwo,
                        onTeams = onTeams,
                        onFinish = onFinish,
                        onSelectTeam = onSelectTeam,
                        onUndo = onUndo,
                        nowOverride = now,
                    )
                }
            }
        }
    }
}

@Composable
private fun OffWindowGameContent(
    state: ScoreUiState,
    onTeams: () -> Unit,
) {
    val startsIn = remember(state.game?.dateTime, state.kickoffEpochMs) {
        when {
            state.kickoffEpochMs != null -> formatRelativeTime(Instant.ofEpochMilli(state.kickoffEpochMs).toString())
            else -> state.game?.dateTime?.let { formatRelativeTime(it) }.orEmpty()
        }
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        // Horizontal only: a full vertical padding eats the budget the trailing
        // button needs, and Column squeezes its last child before it overflows.
        modifier = Modifier.padding(horizontal = 16.dp),
    ) {
        Text(
            text = state.game?.title ?: stringResource(R.string.score_title),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.primary,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = stringResource(R.string.game_starts_in, startsIn),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = stringResource(R.string.game_get_ready),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(modifier = Modifier.height(8.dp))
        Button(
            onClick = onTeams,
            modifier = Modifier.fillMaxWidth().roundListInset(),
            colors = ButtonDefaults.filledTonalButtonColors(),
        ) {
            Text(stringResource(R.string.open_teams))
        }
    }
}

@Composable
internal fun TennisScoreEditor(
    state: ScoreUiState,
    onIncrementOne: () -> Unit,
    onDecrementOne: () -> Unit,
    onIncrementTwo: () -> Unit,
    onDecrementTwo: () -> Unit,
    onNextSet: () -> Unit,
    onToggleTiebreak: () -> Unit,
    onTeams: () -> Unit,
    onFinish: () -> Unit,
    onUndo: () -> Unit,
    nowOverride: Instant? = null,
) {
    val currentSet = state.scoreSets.lastOrNull()
    val currentGame = currentSet?.tennisGameScore() ?: dev.convocados.wear.data.api.TennisGameScore()
    val now = nowOverride ?: Instant.now()
    val largeFont = LocalDensity.current.fontScale >= LARGE_FONT_SCALE
    val configuration = LocalConfiguration.current
    val shortDisplay = configuration.screenHeightDp < MIN_DISPLAY_DP_FOR_SET_HISTORY
    // The sets won are the only place the match history appears on the watch,
    // so the history only steps aside where the score needs the room: on a
    // 227dp round display at 2x the tiles are left about 77dp and a tile needs
    // about 132dp (#1463). There the screen drops its header and both action
    // rows and the tiles take the whole display, exactly as they do on the
    // football screen; the offline status joins the clock band.
    val compact = largeFont && shortDisplay
    val condensedHeader = shortDisplay && !largeFont
    val tilePadding = if (condensedHeader) 2.dp else 10.dp
    val setLabel = "${if (state.isTiebreakScoring) "Tiebreak" else "Set"} ${state.scoreSets.size.coerceAtLeast(1)}"
    val history = state.scoreSets.joinToString(" · ") { set ->
        if (set.tiebreakTeamOne != null && set.tiebreakTeamTwo != null) "${set.teamOne}-${set.teamTwo} (${set.tiebreakTeamOne}-${set.tiebreakTeamTwo})" else "${set.teamOne}-${set.teamTwo}"
    }.ifEmpty { "New set" }
    Box(
        Modifier
            .fillMaxSize()
            .pointerInput(compact) {
                val threshold = 64.dp.toPx()
                if (compact) {
                    // The tight layout has no action row: swipe up opens Teams,
                    // down undoes the last score edit (as everywhere), left
                    // advances the set and right toggles the tiebreak.
                    var drag = Offset.Zero
                    detectDragGestures(
                        onDragStart = { drag = Offset.Zero },
                        onDragEnd = {
                            if (kotlin.math.abs(drag.x) > kotlin.math.abs(drag.y)) {
                                when {
                                    drag.x < -threshold && state.scoreSets.size < 5 -> onNextSet()
                                    drag.x > threshold -> onToggleTiebreak()
                                }
                            } else {
                                when {
                                    drag.y < -threshold -> onTeams()
                                    drag.y > threshold -> onUndo()
                                }
                            }
                        },
                    ) { _, delta -> drag += delta }
                } else {
                    // Same gestures as the football editor: swipe up opens
                    // Teams, swipe down undoes the last score edit.
                    var dragY = 0f
                    detectVerticalDragGestures(
                        onDragStart = { dragY = 0f },
                        onDragEnd = {
                            when {
                                dragY < -threshold -> onTeams()
                                dragY > threshold -> onUndo()
                            }
                        },
                    ) { _, dy -> dragY += dy }
                }
            },
    ) {
        val nextSetLabel = stringResource(R.string.next_set)
        val tiebreakLabel = stringResource(if (state.isTiebreakScoring) R.string.games else R.string.tiebreak)
        val teamsLabel = stringResource(R.string.teams_title)
        val undoLabel = stringResource(R.string.undo_last_point)
        Column(
            // Bottom reserve keeps the two action rows clear of the
            // GameClock pill overlay (BottomCenter) on short round screens.
            Modifier.fillMaxSize()
                // Compact drops both action rows for swipes; expose the same
                // actions as TalkBack custom actions so they stay reachable
                // without sighted touch (WCAG 2.5.7 / 4.1.2).
                .semantics {
                    if (compact) {
                        customActions = listOfNotNull(
                            if (state.scoreSets.size < 5) {
                                CustomAccessibilityAction(nextSetLabel) { onNextSet(); true }
                            } else {
                                null
                            },
                            CustomAccessibilityAction(tiebreakLabel) { onToggleTiebreak(); true },
                            CustomAccessibilityAction(teamsLabel) { onTeams(); true },
                            CustomAccessibilityAction(undoLabel) { onUndo(); true },
                        )
                    }
                }
                .padding(
                    start = 4.dp,
                    end = 4.dp,
                    // Give the set history room inside the round display's top arc.
                    top = when {
                        compact -> 0.dp
                        configuration.isScreenRound && condensedHeader -> 14.dp
                        configuration.isScreenRound && largeFont -> 12.dp
                        configuration.isScreenRound -> SCORE_HINT_TOP_INSET
                        else -> 4.dp
                    },
                    // At 227dp/2x the clock band draws over the tiles, whose
                    // content leaves room for it.
                    bottom = if (compact) 0.dp else 22.dp,
                ),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (!compact) {
                Text(
                    text = when {
                        condensedHeader -> "$setLabel · $history"
                        largeFont || configuration.isScreenRound -> history
                        else -> "$history  ·  ${displayTennisPoint(currentGame)}"
                    },
                    style = if (largeFont || condensedHeader) {
                        MaterialTheme.typography.labelSmall
                    } else {
                        MaterialTheme.typography.titleMedium
                    },
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    maxLines = if (largeFont || condensedHeader) 1 else 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.roundSafeWidth(if (condensedHeader) 0.5f else 0.42f),
                )
            }
            state.legacyScalarScore?.let { (one, two) ->
                Text(
                    text = "Legacy result $one-$two · tap a team to start point scoring",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (!compact && !condensedHeader) {
                Text(
                    setLabel,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            // At 227dp/2x the offline status moves into the clock band below,
            // where the live-score screen has drawn it since #1462.
            if (!compact && (state.isOfflineQueued || state.isLocalStart)) {
                Text(
                    text = offlineStatusText(state.signInRequired),
                    style = MaterialTheme.typography.labelSmall,
                    color = Warning,
                    textAlign = TextAlign.Center,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(Modifier.weight(1f).fillMaxWidth().roundListInset(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TeamScoreButton(
                    teamName = state.teamOneName,
                    score = if (state.isTiebreakScoring) currentSet?.tiebreakTeamOne ?: 0 else currentSet?.teamOne ?: 0,
                    scoreLabel = if (state.isTiebreakScoring) {
                        (currentSet?.tiebreakTeamOne ?: 0).toString()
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
                    verticalPadding = tilePadding,
                )
                TeamScoreButton(
                    teamName = state.teamTwoName,
                    score = if (state.isTiebreakScoring) currentSet?.tiebreakTeamTwo ?: 0 else currentSet?.teamTwo ?: 0,
                    scoreLabel = if (state.isTiebreakScoring) {
                        (currentSet?.tiebreakTeamTwo ?: 0).toString()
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
                    verticalPadding = tilePadding,
                )
            }
            // Expressive ButtonGroups (connected buttons with animated width)
            // instead of loose CompactButtons: two rows of two fit narrow round
            // screens at default font size.
            //
            // At 227dp at a large font there is no row at all (#1463): the
            // tiles take the display, Teams becomes the swipe up, Undo the
            // swipe down, and the Finish moves to the top button the football
            // screen already draws there. Two labels do not fit one row at 2x
            // beside a third button, and a row costs the score its height.
            if (!compact) {
                val setSource = remember { MutableInteractionSource() }
                val tiebreakSource = remember { MutableInteractionSource() }
                val teamsSource = remember { MutableInteractionSource() }
                val finishSource = remember { MutableInteractionSource() }
                ButtonGroup(Modifier.fillMaxWidth().roundListInset()) {
                    Button(
                        onClick = onNextSet,
                        enabled = state.scoreSets.size < 5,
                        modifier = Modifier.animateWidth(setSource),
                        interactionSource = setSource,
                    ) { TennisActionLabel(stringResource(R.string.next_set), stringResource(R.string.next_short)) }
                    Button(
                        onClick = onToggleTiebreak,
                        modifier = Modifier.animateWidth(tiebreakSource),
                        interactionSource = tiebreakSource,
                    ) {
                        TennisActionLabel(
                            text = stringResource(if (state.isTiebreakScoring) R.string.games else R.string.tiebreak),
                            short = stringResource(if (state.isTiebreakScoring) R.string.games else R.string.tiebreak_short),
                        )
                    }
                }
                Spacer(modifier = Modifier.height(4.dp))
                ButtonGroup(Modifier.fillMaxWidth().roundListInset()) {
                    Button(
                        onClick = onTeams,
                        modifier = Modifier.animateWidth(teamsSource),
                        interactionSource = teamsSource,
                    ) { TennisActionLabel(stringResource(R.string.teams_title)) }
                    // The Finish is always there: the clock never ends the game
                    // (#1360), so the organizer closes it whenever they want.
                    Button(
                        onClick = onFinish,
                        modifier = Modifier.animateWidth(finishSource),
                        interactionSource = finishSource,
                    ) { TennisActionLabel(stringResource(R.string.finish_game), stringResource(R.string.end_short)) }
                }
            }
        }
        ScoreTimeOverlay(
            state = state,
            onFinish = onFinish,
            nowOverride = nowOverride,
            // Only the tight layout moves the Finish to the top and folds the
            // offline status into the clock band; every bigger display keeps
            // both in their own place.
            showTopStatus = compact,
            showOfflineStatus = compact,
        )
    }
}

@Composable
internal fun ScoreEditor(
    state: ScoreUiState,
    onIncrementOne: () -> Unit,
    onDecrementOne: () -> Unit,
    onIncrementTwo: () -> Unit,
    onDecrementTwo: () -> Unit,
    onTeams: () -> Unit,
    onFinish: () -> Unit,
    onUndo: () -> Unit,
    onSelectTeam: (Team) -> Unit = {},
    nowOverride: Instant? = null,
) {
    // Stable callbacks so the tiles skip recomposition when the time overlay
    // ticks every second (the tiles themselves don't depend on time).
    val goalMode = state.isGoalMode
    val incOne = remember(onIncrementOne, onSelectTeam, goalMode) {
        if (goalMode) ({ onSelectTeam(Team.ONE) }) else onIncrementOne
    }
    val decOne = remember(onDecrementOne) { onDecrementOne }
    val incTwo = remember(onIncrementTwo, onSelectTeam, goalMode) {
        if (goalMode) ({ onSelectTeam(Team.TWO) }) else onIncrementTwo
    }
    val decTwo = remember(onDecrementTwo) { onDecrementTwo }
    val selectLabelOne = stringResource(R.string.goal_pick_scorer_for, state.teamOneName)
    val selectLabelTwo = stringResource(R.string.goal_pick_scorer_for, state.teamTwoName)
    val undoLabel = stringResource(R.string.undo_last_point)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .semantics {
                if (goalMode) {
                    customActions = listOf(
                        CustomAccessibilityAction(undoLabel) { onUndo(); true },
                    )
                }
            }
            .pointerInput(Unit) {
                // Swipe up opens Teams; swipe down undoes the last score edit.
                val threshold = 64.dp.toPx()
                var dragY = 0f
                detectVerticalDragGestures(
                    onDragStart = { dragY = 0f },
                    onDragEnd = {
                        when {
                            dragY < -threshold -> onTeams()
                            dragY > threshold -> onUndo()
                        }
                    },
                ) { _, dy -> dragY += dy }
            },
    ) {
        // The whole display is the control: left half scores team one, right
        // half team two. The progress ring, the hint pill and the clock draw
        // over it, so nothing is reserved for them. On a round display
        // roundBezelClip cuts the pair into the circle; on square both halves
        // fill the display, so every point in a half adds or removes a point.
        val isRound = LocalConfiguration.current.isScreenRound
        Row(
            modifier = Modifier.fillMaxSize(),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            TeamScoreButton(
                teamName = state.teamOneName,
                score = state.scoreOne,
                container = MaterialTheme.colorScheme.primaryContainer,
                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                onIncrement = incOne,
                onDecrement = decOne,
                enabled = true,
                modifier = Modifier.weight(1f),
                shape = RectangleShape,
                nameStyle = tennisNameStyle(),
                onClickLabel = if (goalMode) selectLabelOne else "Add a point to ${state.teamOneName}",
                allowDecrement = !goalMode,
            )
            TeamScoreButton(
                teamName = state.teamTwoName,
                score = state.scoreTwo,
                container = MaterialTheme.colorScheme.tertiaryContainer,
                contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                onIncrement = incTwo,
                onDecrement = decTwo,
                enabled = true,
                modifier = Modifier.weight(1f),
                // Same sharp tile on square as team one; round keeps the theme's
                // rounded second half it has always had.
                shape = if (isRound) MaterialTheme.shapes.large else RectangleShape,
                nameStyle = tennisNameStyle(),
                onClickLabel = if (goalMode) selectLabelTwo else "Add a point to ${state.teamTwoName}",
                allowDecrement = !goalMode,
            )
        }

        // Time-dependent overlays live in their own tick-scoped composable so
        // the per-second clock/progress redraw doesn't recompose the tiles.
        ScoreTimeOverlay(state = state, onFinish = onFinish, nowOverride = nowOverride)
    }
}

@Composable
internal fun ScoreTimeOverlay(
    state: ScoreUiState,
    onFinish: () -> Unit,
    nowOverride: Instant? = null,
    showTopStatus: Boolean = true,
    showOfflineStatus: Boolean = true,
) {
    var now by remember(nowOverride) { mutableStateOf(nowOverride ?: Instant.now()) }
    if (nowOverride == null) {
        LaunchedEffect(Unit) {
            while (true) {
                now = Instant.now()
                delay(1000)
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        // Hoisted out of the game block so the clock and the offline status can
        // share one bottom band below.
        var clockText: String? = null
        state.game?.let { game ->
            val kickoffMs = state.kickoffEpochMs ?: parseInstant(game.dateTime)?.toEpochMilli()
            if (kickoffMs != null) {
                val durationMs = sportDurationMinutes(game.sport) * 60_000L
                val elapsedMs = now.toEpochMilli() - kickoffMs
                GameEdgeProgress(
                    progress = (elapsedMs.toFloat() / durationMs).coerceIn(0f, 1f),
                    alarmFractions = state.alarmFractions,
                    nextAlarmFraction = state.nextAlarmFraction,
                    modifier = Modifier.fillMaxSize(),
                )
                if (elapsedMs >= 0) {
                    val s = elapsedMs / 1000
                    clockText = "%d:%02d".format(s / 60, s % 60)
                }
            }
        }

        if (showTopStatus) {
            // The Finish is always available: the clock never ends a game
            // (#1360), so the organizer closes it whenever they want. A full
            // Button (52dp) rather than the 32dp CompactButton it used to be:
            // this is the one control that ends the game and it has to be
            // hittable (#1361). The teams hint stays under it so the swipe
            // that opens the roster is still discoverable.
            Column(
                // Clears the whole 12-o'clock progress band (stroke + next tick)
                // rather than a magic number kept in sync by hand.
                modifier = Modifier.align(Alignment.TopCenter).padding(top = SCORE_HINT_TOP_INSET),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Button(onClick = onFinish) {
                    Text(stringResource(R.string.finish_game))
                }
                val flash = state.goalFlash
                if (flash != null) {
                    Spacer(modifier = Modifier.height(4.dp))
                    val noScorer = stringResource(R.string.goal_no_scorer)
                    val flashText = when {
                        flash.failed -> stringResource(R.string.goal_save_failed)
                        flash.nothingToUndo -> stringResource(R.string.nothing_to_undo)
                        flash.undo -> stringResource(R.string.undo_goal_flash, flash.scorerName ?: noScorer)
                        else -> stringResource(R.string.goal_flash, flash.scorerName ?: noScorer)
                    }
                    Text(
                        text = flashText,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                            .padding(horizontal = 12.dp)
                            .clip(RoundedCornerShape(50))
                            .background(MaterialTheme.colorScheme.primaryContainer)
                            .padding(horizontal = 10.dp, vertical = 2.dp),
                    )
                } else {
                    // The hint is a nicety: under the Finish button it would sit on
                    // the team names. It only shows where the display has room for
                    // both the button and the hint.
                    val showTeamsHint = LocalConfiguration.current.screenWidthDp >= 320 &&
                        LocalDensity.current.fontScale < LARGE_FONT_SCALE
                    if (showTeamsHint) {
                        Spacer(modifier = Modifier.height(4.dp))
                        // Pill background (same treatment as GameClock) so the hint stays
                        // legible where the edge-progress marker crosses 12 o'clock.
                        Text(
                            text = stringResource(R.string.teams_hint),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .clip(RoundedCornerShape(50))
                                .background(MaterialTheme.colorScheme.surfaceContainer)
                                .padding(horizontal = 10.dp, vertical = 2.dp),
                        )
                    }
                }
            }
        }

        val offline = showOfflineStatus && (state.isOfflineQueued || state.isLocalStart)
        if (offline || clockText != null) {
            // One bottom band: stacking (instead of anchoring both to
            // BottomCenter) lets a large font scale push the status up over the
            // clock rather than drawing it through the clock and the bezel.
            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = if (clockText == null) 26.dp else 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (offline) {
                    // The full sentence is wider than the chord of a round
                    // display at ~2x, so it gets a short form that fits.
                    Text(
                        text = offlineStatusText(state.signInRequired),
                        style = MaterialTheme.typography.labelSmall,
                        color = Warning,
                        textAlign = TextAlign.Center,
                        // One line: at a large font scale a second line grows
                        // up into the score and out through the bezel.
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(horizontal = 12.dp),
                    )
                    // Wear's tight line height lets glyphs paint past the
                    // text's layout bounds, so without this gap the status
                    // descenders run under the clock pill (the default-font
                    // cut-off Play flagged). The overflow scales with font.
                    Spacer(
                        modifier = Modifier.height(
                            3.dp * LocalDensity.current.fontScale,
                        ),
                    )
                }
                clockText?.let { GameClock(text = it) }
            }
        }
    }
}

@Composable
private fun offlineStatusText(signInRequired: Boolean): String {
    val compact = LocalDensity.current.fontScale >= LARGE_FONT_SCALE
    return stringResource(
        when {
            signInRequired && compact -> R.string.sign_in_again_short
            signInRequired -> R.string.sign_in_again
            compact -> R.string.will_sync_online_short
            else -> R.string.will_sync_online
        },
    )
}

/**
 * A full-height team tile: tap to add a point, long-press to subtract one.
 * The team name stays visible above the score so each side is clearly labelled.
 * NOTE: Moved to ScoreComponents.kt as internal — kept here as delegation.
 */

/** Game-progress indicator — see ScoreComponents.kt */

/** Simplified white-on-black score display for ambient (always-on) mode. */
@Composable
private fun AmbientScoreDisplay(state: ScoreUiState) {
    var now by remember { mutableStateOf(Instant.now()) }
    // Update once per minute in ambient to save power
    LaunchedEffect(Unit) {
        while (true) {
            now = Instant.now()
            delay(60_000)
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(androidx.compose.ui.graphics.Color.Black),
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            // Score
            Text(
                text = "${state.scoreOne} - ${state.scoreTwo}",
                style = MaterialTheme.typography.displayMedium,
                color = androidx.compose.ui.graphics.Color.White,
            )
            if (state.isTennisScoring) {
                state.scoreSets.lastOrNull()?.let { activeSet ->
                    val setDetails = if (activeSet.tiebreakTeamOne != null && activeSet.tiebreakTeamTwo != null) {
                        "${activeSet.teamOne}-${activeSet.teamTwo} (${activeSet.tiebreakTeamOne}-${activeSet.tiebreakTeamTwo})"
                    } else {
                        "${activeSet.teamOne}-${activeSet.teamTwo} · ${displayTennisPoint(activeSet.tennisGameScore())}"
                    }
                    Text(
                        text = setDetails,
                        style = MaterialTheme.typography.labelMedium,
                        color = androidx.compose.ui.graphics.Color.White.copy(alpha = 0.8f),
                    )
                }
            }
            // Team names
            Text(
                text = "${state.teamOneName} vs ${state.teamTwoName}",
                style = MaterialTheme.typography.labelSmall,
                color = androidx.compose.ui.graphics.Color.White.copy(alpha = 0.7f),
            )
            // Game clock (or "Ended" once the game window has elapsed).
            val kickoffMs = state.kickoffEpochMs
            if (kickoffMs != null) {
                val durationMs = state.game?.let { sportDurationMinutes(it.sport) * 60_000L } ?: 0L
                val elapsedMs = now.toEpochMilli() - kickoffMs
                val ended = durationMs > 0 && elapsedMs >= durationMs
                if (elapsedMs >= 0) {
                    val s = elapsedMs / 1000
                    Text(
                        text = if (ended) stringResource(R.string.ended_label) else "%d:%02d".format(s / 60, s % 60),
                        style = MaterialTheme.typography.labelMedium,
                        color = androidx.compose.ui.graphics.Color.White.copy(alpha = 0.5f),
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
            }
        }
    }
}
