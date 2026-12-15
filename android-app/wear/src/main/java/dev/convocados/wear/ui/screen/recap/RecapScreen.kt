package dev.convocados.wear.ui.screen.recap

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.*
import androidx.wear.compose.material3.lazy.rememberTransformationSpec
import androidx.wear.compose.material3.lazy.transformedHeight
import dev.convocados.wear.R
import dev.convocados.wear.ui.WearListChip
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.ui.roundListContentPadding
import dev.convocados.wear.ui.roundListInset
import dev.convocados.wear.ui.roundSafeWidth
import kotlinx.coroutines.launch

/**
 * The post-game recap Finish lands on: the final score (and the sets and
 * season lines when there are any), a Share result action, and Done. There is
 * no phone in this loop — the watch app is standalone — so Share hands the
 * same text the web and phone recaps send to the watch's own system chooser.
 */
@Composable
fun RecapScreen(
    viewModel: RecapViewModel,
    eventId: String,
    onDone: () -> Unit = {},
) {
    LaunchedEffect(eventId) { viewModel.load(eventId) }
    val state by viewModel.uiState.collectAsState()
    val context = LocalContext.current
    val chooserTitle = stringResource(R.string.share_result_chooser)
    val scope = rememberCoroutineScope()

    RecapContent(
        state = state,
        onDone = onDone,
        onShare = {
            scope.launch {
                // Re-read at the tap, then count only a chooser that launched.
                val text = viewModel.prepareShareText() ?: return@launch
                if (launchResultShare(context, text, chooserTitle)) {
                    viewModel.onShareLaunched()
                } else {
                    viewModel.onShareUnavailable()
                }
            }
        },
    )
}

/**
 * Stateless renderer for deterministic round/square assertions. Every row
 * rides [WearListChip] or the round list inset, so the score, the sets and
 * season lines, and both actions wrap inside the bezel-safe band on round
 * displays and fill the display on square ones.
 */
@Composable
internal fun RecapContent(
    state: RecapUiState,
    onDone: () -> Unit = {},
    onShare: () -> Unit = {},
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
                            text = stringResource(R.string.recap_title),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }

                if (state.isLoading) {
                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth().roundListInset(),
                            horizontalArrangement = Arrangement.Center,
                        ) {
                            CircularProgressIndicator()
                        }
                    }
                } else {
                    item {
                        val setsLine = state.setsLine
                        val seasonLine = state.seasonLine
                        val secondaryLabel: (@Composable () -> Unit)? = if (setsLine == null && seasonLine == null) {
                            null
                        } else {
                            {
                                Column {
                                    setsLine?.let {
                                        Text(
                                            text = it,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    seasonLine?.let {
                                        Text(
                                            text = it,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                        }
                        WearListChip(
                            containerColor = MaterialTheme.colorScheme.primaryContainer,
                            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                            label = {
                                Text(
                                    text = state.scoreLine,
                                    style = MaterialTheme.typography.labelLarge,
                                )
                            },
                            secondaryLabel = secondaryLabel,
                        )
                    }

                    if (!state.hasFinalScore) {
                        item {
                            Text(
                                text = stringResource(
                                    if (state.isTennisScoring && state.scoreSets.isNotEmpty()) {
                                        R.string.recap_match_unfinished
                                    } else {
                                        R.string.recap_no_score
                                    },
                                ),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.fillMaxWidth().roundListInset().padding(vertical = 8.dp),
                            )
                        }
                    }

                    // The bragging-rights row: only once there is a final score
                    // to send, exactly like the web/phone recap tiles.
                    if (state.shareText != null) {
                        item {
                            WearListChip(
                                onClick = onShare,
                                containerColor = MaterialTheme.colorScheme.tertiaryContainer,
                                contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                                label = {
                                    Text(
                                        text = stringResource(R.string.share_result),
                                        style = MaterialTheme.typography.labelLarge,
                                    )
                                },
                            )
                        }
                    }

                    if (state.shareUnavailable) {
                        item {
                            Text(
                                text = stringResource(R.string.share_unavailable),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.fillMaxWidth().roundListInset().padding(vertical = 4.dp),
                            )
                        }
                    }
                }

                item {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Button(
                            onClick = onDone,
                            // Keep the trailing action clear of the round bezel.
                            modifier = Modifier.roundSafeWidth(),
                            colors = ButtonDefaults.filledTonalButtonColors(),
                        ) {
                            Text(stringResource(R.string.done_label))
                        }
                        Spacer(modifier = Modifier.height(16.dp))
                    }
                }
            }
        }
    }
}

/**
 * Hands [text] to the watch's system share chooser. Returns whether the
 * chooser launched: a watch with no share target throws
 * [android.content.ActivityNotFoundException], and the caller must not count
 * that as a share.
 */
internal fun launchResultShare(context: Context, text: String, chooserTitle: String): Boolean {
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_SUBJECT, text.substringBefore("\n"))
        putExtra(Intent.EXTRA_TEXT, text)
    }
    return runCatching { context.startActivity(Intent.createChooser(send, chooserTitle)) }.isSuccess
}
