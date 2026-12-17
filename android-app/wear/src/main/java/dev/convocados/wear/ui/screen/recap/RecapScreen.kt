package dev.convocados.wear.ui.screen.recap

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.ButtonDefaults
import androidx.wear.compose.material3.CircularProgressIndicator
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.Text
import dev.convocados.wear.R
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.ui.roundListContentPadding
import dev.convocados.wear.ui.roundListInset
import dev.convocados.wear.ui.roundSafeWidth
import kotlinx.coroutines.launch

/**
 * Post-game recap reached from the score screen's Finish action. It shows the
 * final score, the sets line (tennis/padel) and the season payout line when the
 * game counted, and offers one Share action that sends the same text the phone
 * and web recaps send.
 */
@Composable
fun RecapScreen(
    eventId: String,
    viewModel: RecapViewModel,
    onFinish: () -> Unit = {},
) {
    LaunchedEffect(eventId) { viewModel.load(eventId) }

    val state by viewModel.uiState.collectAsState()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val chooserTitle = stringResource(R.string.share_result_chooser)
    var shareUnavailable by remember { mutableStateOf(false) }

    val share: () -> Unit = {
        scope.launch {
            val text = viewModel.shareText() ?: return@launch
            val launched = ResultShareIntent.share(context, text, chooserTitle)
            // Count only where a completion signal exists: the chooser launching.
            if (launched) {
                shareUnavailable = false
                viewModel.recordResultShare()
            } else {
                shareUnavailable = true
            }
        }
    }

    RecapContent(
        state = state,
        shareUnavailable = shareUnavailable,
        onShare = share,
        onDone = onFinish,
    )
}

/**
 * Stateless renderer for deterministic previews and round/square shape tests.
 * Production lifecycle, repository reads and share counting live in [RecapScreen].
 */
@Composable
internal fun RecapContent(
    state: RecapUiState,
    shareUnavailable: Boolean = false,
    onShare: () -> Unit = {},
    onDone: () -> Unit = {},
) {
    val columnState = rememberTransformingLazyColumnState()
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
                    Text(
                        text = stringResource(R.string.recap_title),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.fillMaxWidth().roundListInset(),
                    )
                }
                if (state.isLoading) {
                    item {
                        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator()
                        }
                    }
                } else {
                    item {
                        Text(
                            text = ResultShareText.scoreLine(
                                state.teamOneName, state.scoreOne, state.teamTwoName, state.scoreTwo,
                            ),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth().roundListInset(),
                        )
                    }
                    state.setsLine?.let { line ->
                        item {
                            Text(
                                text = line,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.fillMaxWidth().roundListInset(),
                            )
                        }
                    }
                    state.seasonLine?.let { line ->
                        item {
                            Text(
                                text = line,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.fillMaxWidth().roundListInset(),
                            )
                        }
                    }
                    if (state.hasFinalScore) {
                        item {
                            Button(
                                onClick = onShare,
                                modifier = Modifier.fillMaxWidth().roundSafeWidth(),
                                colors = ButtonDefaults.filledTonalButtonColors(),
                            ) {
                                Text(stringResource(R.string.share_result))
                            }
                        }
                        if (shareUnavailable) {
                            item {
                                Text(
                                    text = stringResource(R.string.share_result_no_target),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.error,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().roundListInset(),
                                )
                            }
                        }
                    }
                    item {
                        Button(
                            onClick = onDone,
                            modifier = Modifier.fillMaxWidth().roundSafeWidth(),
                            colors = ButtonDefaults.filledTonalButtonColors(),
                        ) {
                            Text(stringResource(R.string.done_label))
                        }
                    }
                }
            }
        }
    }
}
