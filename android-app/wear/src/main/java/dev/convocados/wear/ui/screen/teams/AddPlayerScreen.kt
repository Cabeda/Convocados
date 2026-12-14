package dev.convocados.wear.ui.screen.teams

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.*
import androidx.wear.compose.material3.lazy.rememberTransformationSpec
import androidx.wear.compose.material3.lazy.transformedHeight
import dev.convocados.wear.R
import dev.convocados.wear.ui.RememberKeepScreenOn
import dev.convocados.wear.ui.WearListChip
import dev.convocados.wear.ui.roundListInset
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.ui.roundListContentPadding
import dev.convocados.wear.ui.theme.Warning
import dev.convocados.wear.ui.screen.settings.GameSettingsViewModel

@Composable
fun AddPlayerScreen(
    eventId: String,
    viewModel: AddPlayerViewModel,
    settingsViewModel: GameSettingsViewModel,
    onDone: () -> Unit = {},
) {
    LaunchedEffect(eventId) {
        viewModel.load(eventId)
        settingsViewModel.load(eventId)
    }
    val state by viewModel.uiState.collectAsState()
    val settingsState by settingsViewModel.uiState.collectAsState()
    RememberKeepScreenOn(settingsState.keepScreenOn && !settingsState.isLoading)

    AddPlayerContent(
        state = state,
        onAdd = { viewModel.add(eventId, it) },
        onDone = onDone,
    )
}

@Composable
internal fun AddPlayerContent(
    state: AddPlayerUiState,
    onAdd: (String) -> Unit,
    onDone: () -> Unit,
) {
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
                            text = stringResource(R.string.add_player_title),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }

                if (state.isLoading) {
                    item { CircularProgressIndicator(modifier = Modifier.fillMaxWidth().padding(8.dp)) }
                } else if (state.known.isEmpty()) {
                    item {
                        Text(
                            text = stringResource(R.string.no_known_players),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.fillMaxWidth().roundListInset().padding(vertical = 8.dp),
                        )
                    }
                } else {
                    items(state.known, key = { it.name }) { player ->
                        val queued = player.name in state.queuedNames
                        WearListChip(
                            onClick = { onAdd(player.name) },
                            enabled = state.adding == null && !queued,
                            // The Queued label carries the state; dimming
                            // would also drop the queued row's text below
                            // AA contrast on the sage container.
                            dimWhenDisabled = false,
                            containerColor = MaterialTheme.colorScheme.primaryContainer,
                            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            label = {
                                Text(
                                    text = player.name,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = MaterialTheme.colorScheme.onPrimaryContainer,
                                )
                            },
                            secondaryLabel = {
                                when {
                                    queued -> Text(
                                        text = stringResource(R.string.queued_label),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                                    )
                                    state.adding == player.name -> Text(
                                        text = stringResource(R.string.adding_label),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                                    )
                                }
                            },
                        )
                    }
                }

                if (state.signInRequired) {
                    item {
                        Text(
                            text = stringResource(R.string.sign_in_again),
                            style = MaterialTheme.typography.labelSmall,
                            color = Warning,
                            modifier = Modifier.fillMaxWidth().roundListInset().padding(vertical = 8.dp),
                        )
                    }
                }

                state.error?.let { error ->
                    item {
                        Text(
                            text = error,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.fillMaxWidth().roundListInset().padding(vertical = 8.dp),
                        )
                    }
                }

                item {
                    Button(
                        onClick = onDone,
                        modifier = Modifier.fillMaxWidth().roundListInset(),
                        colors = ButtonDefaults.filledTonalButtonColors(),
                    ) {
                        Text(stringResource(R.string.done_label))
                    }
                }
            }
        }
    }
}
