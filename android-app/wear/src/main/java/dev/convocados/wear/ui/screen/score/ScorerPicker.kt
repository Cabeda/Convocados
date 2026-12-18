package dev.convocados.wear.ui.screen.score

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.items
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.ListHeader
import androidx.wear.compose.material3.ListHeaderDefaults
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.SurfaceTransformation
import androidx.wear.compose.material3.Text
import androidx.wear.compose.material3.lazy.rememberTransformationSpec
import androidx.wear.compose.material3.lazy.transformedHeight
import dev.convocados.wear.R
import dev.convocados.wear.data.repository.ScorePlayer
import dev.convocados.wear.ui.WearListChip
import dev.convocados.wear.ui.roundBezelClip

/**
 * Full-screen second tap of live goal capture: the tapped team's players plus
 * the unattributed "No scorer" escape. Back cancels without scoring.
 */
@Composable
internal fun ScorerPicker(
    state: ScoreUiState,
    team: Team,
    onPickScorer: (ScorePlayer?) -> Unit,
    onCancel: () -> Unit,
) {
    BackHandler(onBack = onCancel)
    val players = if (team == Team.ONE) state.goalRoster.teamOne else state.goalRoster.teamTwo
    val teamName = if (team == Team.ONE) state.teamOneName else state.teamTwoName
    val columnState = rememberTransformingLazyColumnState()
    val transformationSpec = rememberTransformationSpec()

    Box(Modifier.fillMaxSize().roundBezelClip()) {
        ScreenScaffold(scrollState = columnState) { contentPadding ->
            TransformingLazyColumn(
                state = columnState,
                contentPadding = contentPadding,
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
                            text = stringResource(R.string.goal_picker_title, teamName),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.primary,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                items(players) { player ->
                    WearListChip(
                        label = {
                            Text(
                                text = player.name,
                                style = MaterialTheme.typography.titleSmall,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                        onClick = { onPickScorer(player) },
                    )
                }
                item {
                    WearListChip(
                        label = {
                            Text(
                                text = stringResource(R.string.goal_no_scorer),
                                style = MaterialTheme.typography.titleSmall,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        },
                        onClick = { onPickScorer(null) },
                        containerColor = MaterialTheme.colorScheme.surfaceContainer,
                    )
                }
            }
        }
    }
}
