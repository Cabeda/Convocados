package dev.convocados.wear.ui.screen.quick

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.*
import androidx.wear.compose.material3.lazy.rememberTransformationSpec
import androidx.wear.compose.material3.lazy.transformedHeight
import dev.convocados.wear.R
import dev.convocados.wear.data.local.QUICK_SPORT_PADEL
import dev.convocados.wear.data.local.QUICK_SPORT_STANDARD
import dev.convocados.wear.data.local.QUICK_SPORT_TENNIS
import dev.convocados.wear.data.local.QuickGameState
import dev.convocados.wear.ui.MIN_TOUCH_TARGET
import dev.convocados.wear.ui.WearChoiceRow
import dev.convocados.wear.ui.WearStepButton
import dev.convocados.wear.ui.roundListInset
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.ui.roundListContentPadding
import dev.convocados.wear.ui.roundSafeWidth

@Composable
fun QuickSetupScreen(
    onStart: (durationMinutes: Int, alarmIntervalMinutes: Int, sport: String) -> Unit,
    activeGame: QuickGameState? = null,
    onContinue: () -> Unit = {},
    onRestart: () -> Unit = {},
) {
    var sport by remember(activeGame?.sport) { mutableStateOf(activeGame?.sport ?: QUICK_SPORT_STANDARD) }
    var duration by remember { mutableIntStateOf(60) }
    var vibrationEnabled by remember { mutableStateOf(false) }
    var alarmInterval by remember { mutableIntStateOf(5) }
    val columnState = rememberTransformingLazyColumnState()
    val transformationSpec = rememberTransformationSpec()

    Box(
        Modifier
            .fillMaxSize()
            .roundBezelClip(),
    ) {
        ScreenScaffold(scrollState = columnState) { contentPadding ->
            TransformingLazyColumn(
                state = columnState,
                contentPadding = roundListContentPadding(contentPadding),
                modifier = Modifier.fillMaxSize(),
            ) {
                item {
                    ListHeader(
                        modifier = Modifier
                            .fillMaxWidth()
                            .transformedHeight(this, transformationSpec)
                            .minimumVerticalContentPadding(ListHeaderDefaults.minimumTopListContentPadding),
                        transformation = SurfaceTransformation(transformationSpec),
                    ) {
                        Text(
                            text = stringResource(R.string.quick_setup_title),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                           }
    }

                // Continue an in-progress quick game (timer kept anchored to its start).
                if (activeGame != null) {
                    item {
                        Button(
                            onClick = onContinue,
                            modifier = Modifier.fillMaxWidth().roundListInset(),
                            colors = ButtonDefaults.filledTonalButtonColors(),
                        ) {
                            Text(stringResource(R.string.continue_quick_game))
                        }
                    }
                    item {
                        Button(
                            onClick = onRestart,
                            modifier = Modifier.fillMaxWidth().roundListInset(),
                            colors = ButtonDefaults.filledTonalButtonColors(),
                        ) {
                            Text(stringResource(R.string.restart_quick_game))
                        }
                    }
                }

                // Sport picker stays at the top so the scoring mode is chosen before
                // the timer starts and cannot be accidentally changed mid-game.
                item {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = stringResource(R.string.quick_sport_label),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Column(
                            modifier = Modifier.fillMaxWidth().roundListInset(),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            listOf(
                                QUICK_SPORT_STANDARD to R.string.sport_standard,
                                QUICK_SPORT_TENNIS to R.string.sport_tennis,
                                QUICK_SPORT_PADEL to R.string.sport_padel,
                            ).forEach { (value, labelRes) ->
                                Button(
                                    onClick = { sport = value },
                                    modifier = Modifier.fillMaxWidth(),
                                    colors = if (sport == value) {
                                        ButtonDefaults.buttonColors()
                                    } else {
                                        ButtonDefaults.filledTonalButtonColors()
                                    },
                                ) {
                                    Text(stringResource(labelRes))
                                }
                            }
                        }
                    }
                }

                // Game duration picker
                item {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = stringResource(R.string.duration_label),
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
                                contentDescription = "Decrease duration by 10 minutes",
                                onClick = { duration = maxOf(10, duration - 10) },
                            )
                            Text(
                                text = stringResource(R.string.minutes_value, duration),
                                style = MaterialTheme.typography.titleMedium,
                            )
                            WearStepButton(
                                label = "+",
                                contentDescription = "Increase duration by 10 minutes",
                                onClick = { duration = minOf(120, duration + 10) },
                            )
                        }
                    }
                }

                // Vibration toggle
                item {
                    SwitchButton(
                        checked = vibrationEnabled,
                        onCheckedChange = { vibrationEnabled = it },
                        label = { Text("Vibration alerts") },
                        modifier = Modifier.fillMaxWidth().roundListInset().heightIn(min = MIN_TOUCH_TARGET),
                    )
                }

                // Alarm interval picker (only when vibration enabled)
                if (vibrationEnabled) {
                    item {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = stringResource(R.string.rotation_interval_label),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            // Rotation presets (padel/tennis-friendly intervals).
                            WearChoiceRow(modifier = Modifier.roundListInset()) {
                                listOf(5, 10, 15).forEach { preset ->
                                    Button(
                                        onClick = { alarmInterval = preset },
                                        modifier = Modifier.weight(1f),
                                        colors = if (alarmInterval == preset) {
                                            ButtonDefaults.buttonColors()
                                        } else {
                                            ButtonDefaults.filledTonalButtonColors()
                                        },
                                    ) { Text("$preset") }
                                }
                            }
                            WearChoiceRow(
                                modifier = Modifier.roundListInset(),
                                arrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                WearStepButton(
                                    label = "−",
                                    contentDescription = "Decrease rotation interval by 1 minute",
                                    onClick = { alarmInterval = maxOf(1, alarmInterval - 1) },
                                )
                                Text(
                                    text = stringResource(R.string.minutes_value, alarmInterval),
                                    style = MaterialTheme.typography.titleMedium,
                                    modifier = Modifier.weight(1f),
                                    textAlign = TextAlign.Center,
                                )
                                WearStepButton(
                                    label = "+",
                                    contentDescription = "Increase rotation interval by 1 minute",
                                    onClick = { alarmInterval = minOf(30, alarmInterval + 1) },
                                )
                            }
                        }
                    }
                }

                // Start button
                item {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Spacer(modifier = Modifier.height(8.dp))
                        Button(
                            onClick = { onStart(duration, if (vibrationEnabled) alarmInterval else 0, sport) },
                            // Full-width bottom CTAs get their corners cut by the
                            // round bezel (Play "Watch shapes"); keep it inside the
                            // inscribed square.
                            modifier = Modifier.roundSafeWidth(),
                        ) {
                            Text(stringResource(R.string.start_quick_game))
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }
            }
    
 }
    }
}
