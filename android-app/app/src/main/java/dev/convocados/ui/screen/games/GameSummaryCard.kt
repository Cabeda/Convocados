package dev.convocados.ui.screen.games

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.PublicEvent
import dev.convocados.designsystem.MatchDayTokens

internal fun gameSummaryColumns(width: Dp): Int {
    val gap = MatchDayTokens.CARD_GAP.dp
    return ((width + gap) / (MatchDayTokens.CARD_GRID_MIN.dp + gap)).toInt().coerceAtLeast(1)
}

@Composable
internal fun GameSummaryRow(
    games: List<PublicEvent>,
    columns: Int,
    onOpen: (String) -> Unit,
    cardModifier: @Composable (String) -> Modifier = { Modifier },
) {
    Row(
        Modifier.fillMaxWidth().height(IntrinsicSize.Min),
        horizontalArrangement = Arrangement.spacedBy(MatchDayTokens.CARD_GAP.dp),
    ) {
        games.forEach { game ->
            key(game.id) {
                GameSummaryCard(
                    game,
                    onOpen = { onOpen(game.id) },
                    modifier = Modifier.weight(1f).fillMaxHeight().then(cardModifier(game.id)),
                )
            }
        }
        repeat(columns - games.size) { Spacer(Modifier.weight(1f)) }
    }
}

/** A public game summary opens the event, where its available RSVP actions are shown. */
@Composable
private fun GameSummaryCard(game: PublicEvent, onOpen: () -> Unit, modifier: Modifier) {
    val palette = MaterialTheme.colorScheme
    val gap = MatchDayTokens.CARD_GAP.dp
    OutlinedCard(
        onClick = onOpen,
        modifier = modifier.fillMaxWidth().heightIn(min = MatchDayTokens.TOUCH_TARGET.dp)
            .testTag("game_summary_card_${game.id}"),
        shape = RoundedCornerShape(MatchDayTokens.CARD_RADIUS.dp),
    ) {
        Column(
            Modifier.padding(MatchDayTokens.CARD_INSET.dp),
            verticalArrangement = Arrangement.spacedBy(gap),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(gap)) {
                Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                    SportIcon(game.sport, modifier = Modifier.size(20.dp), tint = palette.onSurfaceVariant)
                    Text(
                        game.title,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                Text(
                    stringResource(R.string.event_meta, formatRelativeDate(game.dateTime), game.playerCount, game.maxPlayers),
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.onSurfaceVariant,
                )
                if (game.location.isNotBlank()) {
                    Text(game.location, style = MaterialTheme.typography.bodyMedium, color = palette.onSurfaceVariant)
                }
            }
            val availability = when {
                game.spotsLeft <= 0 -> stringResource(R.string.full)
                game.spotsLeft == 1 -> stringResource(R.string.story_ng_spot_left_one)
                else -> stringResource(R.string.story_ng_spots_left, game.spotsLeft.toString())
            }
            Text(availability, style = MaterialTheme.typography.labelLarge, color = palette.onSurfaceVariant)
        }
    }
}
