package dev.convocados.wear.ui.screen.teams

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.*
import androidx.wear.compose.material3.lazy.rememberTransformationSpec
import androidx.wear.compose.material3.lazy.transformedHeight
import dev.convocados.wear.R
import dev.convocados.wear.data.local.entity.WearPlayerEntity
import dev.convocados.wear.ui.RememberKeepScreenOn
import dev.convocados.wear.ui.MIN_TOUCH_TARGET
import dev.convocados.wear.ui.WearChoiceRow
import dev.convocados.wear.ui.WearListChip
import dev.convocados.wear.ui.WearSwitchRow
import dev.convocados.wear.ui.WearStepButton
import dev.convocados.wear.ui.roundListInset
import dev.convocados.wear.ui.roundListContentPadding
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.ui.screen.settings.GameSettingsViewModel
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val timeFormat = DateTimeFormatter.ofPattern("HH:mm")

@Composable
fun TeamsScreen(
    eventId: String,
    viewModel: TeamsViewModel,
    settingsViewModel: GameSettingsViewModel,
    onDone: () -> Unit = {},
    onKickoff: () -> Unit = {},
    onAddPlayer: () -> Unit = {},
) {
    LaunchedEffect(eventId) {
        viewModel.load(eventId)
        settingsViewModel.load(eventId)
    }

    val state by viewModel.uiState.collectAsState()
    val settingsState by settingsViewModel.uiState.collectAsState()
    val context = LocalContext.current
    val columnState = rememberTransformingLazyColumnState()
    val transformationSpec = rememberTransformationSpec()

    val teamOneNames = state.teamOnePlayers.map { it.name }
    val teamTwoNames = state.teamTwoPlayers.map { it.name }
    // A substitution needs two active rows; one row alone has no partner.
    val swappableCount = state.teamOnePlayers.size + state.teamTwoPlayers.size
    LaunchedEffect(eventId, teamOneNames, teamTwoNames) {
        viewModel.loadStakes(eventId, teamOneNames, teamTwoNames)
    }

    // Honor the per-event "Keep screen on" setting here too (roster editing),
    // mirroring the scoring screen — otherwise the watch sleeps while the
    // organizer is adding players.
    RememberKeepScreenOn(settingsState.keepScreenOn && !settingsState.isLoading)

    // Pull down at top -> back to score
    val pullThreshold = with(LocalDensity.current) { 72.dp.toPx() }
    var pulled by remember { mutableFloatStateOf(0f) }
    val edgeNav = remember(onDone) {
        object : NestedScrollConnection {
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                if (available.y > 0f && !columnState.canScrollBackward) {
                    pulled += available.y
                    if (pulled >= pullThreshold) { pulled = 0f; onDone() }
                } else if (available.y < 0f) pulled = 0f
                return Offset.Zero
            }
        }
    }

    Box(
        Modifier
            .fillMaxSize()
            .roundBezelClip(),
    ) {
        ScreenScaffold(scrollState = columnState) { contentPadding ->
            when {
                state.isLoading -> {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                           }
    }
                else -> {
                    TransformingLazyColumn(
                        state = columnState,
                        contentPadding = roundListContentPadding(contentPadding),
                        modifier = Modifier.fillMaxSize().nestedScroll(edgeNav),
                    ) {
                        // ── Teams section ──────────────────────────────────
                        item {
                            ListHeader(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .transformedHeight(this, transformationSpec)
                                    .minimumVerticalContentPadding(ListHeaderDefaults.minimumTopListContentPadding),
                                transformation = SurfaceTransformation(transformationSpec),
                            ) {
                                Text(
                                    text = stringResource(R.string.teams_title),
                                    style = MaterialTheme.typography.titleMedium,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }

                        // One short, round-safe line under the heading: each
                        // side's win chance from the server-gated event payload,
                        // the same line web and phone show.
                        state.teamBalance?.takeIf { it.percent.size == 2 }?.let { balance ->
                            item {
                                val line = "${state.teamOneName.ifBlank { "Team 1" }} ${balance.percent[0]}% · " +
                                    "${balance.percent[1]}% ${state.teamTwoName.ifBlank { "Team 2" }}"
                                Text(
                                    text = if (balance.balanced) "$line · Balanced" else line,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                        }

                        if (state.swapMode) {
                            item {
                                Text(
                                    text = stringResource(
                                        if (state.swapFirstId == null) R.string.swap_prompt
                                        else R.string.swap_prompt_partner,
                                    ),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                        }

                        item {
                            Text(
                                text = state.teamOneName,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.fillMaxWidth().roundListInset(),
                            )
                        }

                        if (state.teamOnePlayers.isEmpty()) {
                            item {
                                Text(
                                    text = stringResource(R.string.no_players),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                        }

                        items(state.teamOnePlayers, key = { "t1-${it.id}" }) { player ->
                            if (state.isReadOnly) {
                                ReadOnlyPlayerChip(player)
                            } else {
                                PlayerChip(
                                    player = player,
                                    targetTeam = state.teamTwoName.ifBlank { "2" },
                                    isArrived = player.id in state.arrivedIds,
                                    onMove = { viewModel.movePlayerToTeamTwo(player) },
                                    onToggleArrived = { viewModel.toggleArrived(player.id) },
                                    swapMode = state.swapMode,
                                    selectedForSwap = state.swapFirstId == player.id,
                                    onSwap = { viewModel.swapPlayer(player) },
                                )
                            }
                        }

                        item { Spacer(modifier = Modifier.height(6.dp)) }

                        item {
                            Text(
                                text = state.teamTwoName,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.secondary,
                                modifier = Modifier.fillMaxWidth().roundListInset(),
                            )
                        }

                        if (state.teamTwoPlayers.isEmpty()) {
                            item {
                                Text(
                                    text = stringResource(R.string.no_players),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                        }

                        items(state.teamTwoPlayers, key = { "t2-${it.id}" }) { player ->
                            if (state.isReadOnly) {
                                ReadOnlyPlayerChip(player)
                            } else {
                                PlayerChip(
                                    player = player,
                                    targetTeam = state.teamOneName.ifBlank { "1" },
                                    isArrived = player.id in state.arrivedIds,
                                    onMove = { viewModel.movePlayerToTeamOne(player) },
                                    onToggleArrived = { viewModel.toggleArrived(player.id) },
                                    swapMode = state.swapMode,
                                    selectedForSwap = state.swapFirstId == player.id,
                                    onSwap = { viewModel.swapPlayer(player) },
                                )
                            }
                        }

                        if (state.unassigned.isNotEmpty()) {
                            item { Spacer(modifier = Modifier.height(6.dp)) }
                            item {
                                Text(
                                    text = stringResource(R.string.unassigned),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                            items(state.unassigned, key = { "u-${it.id}" }) { player ->
                                UnassignedPlayerChip(
                                    player = player,
                                    teamOneName = state.teamOneName.ifBlank { "1" },
                                    teamTwoName = state.teamTwoName.ifBlank { "2" },
                                    onMoveToOne = { viewModel.movePlayerToTeamOne(player) },
                                    onMoveToTwo = { viewModel.movePlayerToTeamTwo(player) },
                                )
                            }
                        }

                        if (state.bench.isNotEmpty()) {
                            item { Spacer(modifier = Modifier.height(6.dp)) }
                            item {
                                Text(
                                    text = stringResource(R.string.bench),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                            items(state.bench, key = { "b-${it.id}" }) { player ->
                                Text(
                                    text = player.name,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                    textAlign = TextAlign.Center,
                                )
                            }
                        }

                        state.stakes?.let { data ->
                            item {
                                StakesSection(
                                    data = data,
                                    scenarioIndex = state.stakesScenario,
                                    teamNames = state.teamOneName to state.teamTwoName,
                                    onScenario = viewModel::setStakesScenario,
                                )
                            }
                        }

                        if (state.isSaving) {
                            item {
                                Text(
                                    text = stringResource(R.string.saving),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                        }

                        state.error?.let { error ->
                            item {
                                Text(
                                    text = error,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.error,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                        }

                        // ── Game Settings section ─────────────────────────
                        item { Spacer(modifier = Modifier.height(12.dp)) }
                        item {
                            ListHeader(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .transformedHeight(this, transformationSpec)
                                    .minimumVerticalContentPadding(ListHeaderDefaults.minimumTopListContentPadding),
                                transformation = SurfaceTransformation(transformationSpec),
                            ) { Text("Game settings", color = MaterialTheme.colorScheme.primary) }
                        }

                        // Kickoff
                        item {
                            val time = Instant.ofEpochMilli(settingsState.kickoffEpochMs)
                                .atZone(ZoneId.systemDefault()).format(timeFormat)
                            Text(
                                text = "Kickoff $time" + if (settingsState.isKickoffOverridden) " (set)" else "",
                                style = MaterialTheme.typography.labelMedium,
                                modifier = Modifier.fillMaxWidth(),
                                textAlign = TextAlign.Center,
                            )
                        }
                        item {
                            // A chip, not a Button: every remaining Button in
                            // this section caps its content height, which is
                            // what made the 2x sweep platform-borderline here.
                            WearListChip(
                                onClick = {
                                    settingsViewModel.kickoffNow()
                                    onKickoff()
                                },
                                containerColor = MaterialTheme.colorScheme.primaryContainer,
                                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                                label = {
                                    Text(
                                        "Kick off now",
                                        style = MaterialTheme.typography.labelLarge,
                                        modifier = Modifier.fillMaxWidth(),
                                        textAlign = TextAlign.Center,
                                    )
                                },
                            )
                        }
                        item {
                            WearChoiceRow(modifier = Modifier.roundListInset()) {
                                WearListChip(
                                    onClick = { settingsViewModel.nudgeKickoff(-1) },
                                    modifier = Modifier.weight(1f),
                                    inset = false,
                                    label = {
                                        Text(
                                            "−1m",
                                            modifier = Modifier.fillMaxWidth(),
                                            textAlign = TextAlign.Center,
                                        )
                                    },
                                )
                                WearListChip(
                                    onClick = { settingsViewModel.nudgeKickoff(1) },
                                    modifier = Modifier.weight(1f),
                                    inset = false,
                                    label = {
                                        Text(
                                            "+1m",
                                            modifier = Modifier.fillMaxWidth(),
                                            textAlign = TextAlign.Center,
                                        )
                                    },
                                )
                                if (settingsState.isKickoffOverridden) {
                                    WearListChip(
                                        onClick = { settingsViewModel.resetKickoff() },
                                        modifier = Modifier.weight(1f),
                                        inset = false,
                                        label = {
                                            Text(
                                                "Reset",
                                                modifier = Modifier.fillMaxWidth(),
                                                textAlign = TextAlign.Center,
                                            )
                                        },
                                    )
                                }
                            }
                        }

                        // Keep Screen On Toggle
                        item {
                            WearSwitchRow(
                                label = stringResource(R.string.keep_screen_on_label),
                                checked = settingsState.keepScreenOn,
                                onCheckedChange = { settingsViewModel.setKeepScreenOn(it) },
                            )
                        }

                        // Full-time chime toggle
                        item {
                            WearSwitchRow(
                                label = stringResource(R.string.game_end_vibration_label),
                                checked = settingsState.gameEndVibration,
                                onCheckedChange = { settingsViewModel.setGameEndVibration(it) },
                            )
                        }

                        // Vibration alerts toggle
                        item {
                            WearSwitchRow(
                                label = "Vibration alerts",
                                checked = settingsState.vibrationEnabled,
                                onCheckedChange = { settingsViewModel.setVibrationEnabled(it) },
                            )
                        }

                        if (settingsState.vibrationEnabled) {
                            item {
                                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = "Every",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    WearChoiceRow(
                                        modifier = Modifier.roundListInset(),
                                        arrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        WearStepButton(
                                            label = "−",
                                            contentDescription = "Decrease rotation interval by 1 minute",
                                            onClick = { settingsViewModel.setVibrationInterval(settingsState.vibrationIntervalMinutes - 1) },
                                        )
                                        Text(
                                            text = "${settingsState.vibrationIntervalMinutes} min",
                                            style = MaterialTheme.typography.titleMedium,
                                            modifier = Modifier.weight(1f),
                                            textAlign = TextAlign.Center,
                                        )
                                        WearStepButton(
                                            label = "+",
                                            contentDescription = "Increase rotation interval by 1 minute",
                                            onClick = { settingsViewModel.setVibrationInterval(settingsState.vibrationIntervalMinutes + 1) },
                                        )
                                    }
                                }
                            }

                            // Exact-alarm permission
                            if (!settingsState.canScheduleExact) {
                                item {
                                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                        Text(
                                            text = "Alarms may be delayed. Allow exact alarms for on-time buzzes.",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.error,
                                            textAlign = TextAlign.Center,
                                        )
                                        WearListChip(
                                            onClick = {
                                                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
                                                    runCatching {
                                                        context.startActivity(
                                                            Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                                                                .setData(android.net.Uri.parse("package:${context.packageName}"))
                                                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                                                        )
                                                    }
                                                }
                                            },
                                            label = {
                                                Text(
                                                    "Allow",
                                                    modifier = Modifier.fillMaxWidth(),
                                                    textAlign = TextAlign.Center,
                                                )
                                            },
                                        )
                                    }
                                }
                            }
                        }

                        // In-game substitution (#1441): opt-in, nothing changes
                        // until two active rows are picked; Undo offers the
                        // previous order back once.
                        if (!state.isReadOnly && swappableCount >= 2) {
                            item {
                                WearListChip(
                                    onClick = { if (state.swapMode) viewModel.cancelSwap() else viewModel.startSwap() },
                                    containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                    contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                                    label = {
                                        Text(
                                            stringResource(
                                                if (state.swapMode) R.string.swap_cancel else R.string.swap_players,
                                            ),
                                            style = MaterialTheme.typography.labelLarge,
                                            modifier = Modifier.fillMaxWidth(),
                                            textAlign = TextAlign.Center,
                                        )
                                    },
                                )
                            }
                        }
                        if (!state.isReadOnly && !state.swapMode && state.lastSwap != null) {
                            item {
                                WearListChip(
                                    onClick = { viewModel.undoSwap() },
                                    label = {
                                        Text(
                                            stringResource(R.string.swap_undo),
                                            style = MaterialTheme.typography.labelLarge,
                                            modifier = Modifier.fillMaxWidth(),
                                            textAlign = TextAlign.Center,
                                        )
                                    },
                                )
                            }
                        }

                        // Add player button
                        item {
                            Spacer(modifier = Modifier.height(4.dp))
                            WearListChip(
                                onClick = onAddPlayer,
                                containerColor = MaterialTheme.colorScheme.primaryContainer,
                                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                                label = {
                                    Text(
                                        stringResource(R.string.add_player_button),
                                        style = MaterialTheme.typography.labelLarge,
                                        modifier = Modifier.fillMaxWidth(),
                                        textAlign = TextAlign.Center,
                                    )
                                },
                            )
                        }

                        // Done button
                        item {
                            Spacer(modifier = Modifier.height(8.dp))
                            WearListChip(
                                onClick = onDone,
                                label = {
                                    Text(
                                        stringResource(R.string.done),
                                        style = MaterialTheme.typography.labelLarge,
                                        modifier = Modifier.fillMaxWidth(),
                                        textAlign = TextAlign.Center,
                                    )
                                },
                            )
                        }
                    }
                }
            }
    
 }
    }
}

@Composable
private fun ReadOnlyPlayerChip(player: WearPlayerEntity) {
    Text(
        text = player.name,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.fillMaxWidth().roundListInset().padding(vertical = 2.dp),
        textAlign = TextAlign.Center,
    )
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun PlayerChip(
    player: WearPlayerEntity,
    targetTeam: String,
    isArrived: Boolean,
    onMove: () -> Unit,
    onToggleArrived: () -> Unit,
    swapMode: Boolean = false,
    selectedForSwap: Boolean = false,
    onSwap: () -> Unit = {},
) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .roundListInset()
                            .clip(MaterialTheme.shapes.large)
                            .background(MaterialTheme.colorScheme.secondaryContainer)
                            .combinedClickable(
                                onClick = if (swapMode) onSwap else onMove,
                                onLongClick = onToggleArrived,
                            )
                            .heightIn(min = MIN_TOUCH_TARGET)
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                    ) {
        Text(
            text = if (isArrived) "✓ ${player.name}" else player.name,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSecondaryContainer,
        )
        val hint = when {
            swapMode && selectedForSwap -> stringResource(R.string.swap_selected)
            swapMode -> stringResource(R.string.swap_pick)
            else -> stringResource(R.string.move_to_team, targetTeam)
        }
        Text(
            text = hint + if (isArrived) " · " + stringResource(R.string.arrived_label) else "",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSecondaryContainer.copy(alpha = 0.7f),
        )
    }
}

@Composable
private fun UnassignedPlayerChip(
    player: WearPlayerEntity,
    teamOneName: String,
    teamTwoName: String,
    onMoveToOne: () -> Unit,
    onMoveToTwo: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth().roundListInset(), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            text = player.name,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.fillMaxWidth(),
            textAlign = TextAlign.Center,
        )
        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
            horizontalArrangement = Arrangement.Center,
        ) {
            WearChoiceRow {
                WearListChip(
                    onClick = onMoveToOne,
                    modifier = Modifier.weight(1f),
                    inset = false,
                    label = {
                        Text(text = stringResource(R.string.move_to_team, teamOneName))
                    },
                )
                WearListChip(
                    onClick = onMoveToTwo,
                    modifier = Modifier.weight(1f),
                    inset = false,
                    label = {
                        Text(text = stringResource(R.string.move_to_team, teamTwoName))
                    },
                )
            }
        }
    }
}
