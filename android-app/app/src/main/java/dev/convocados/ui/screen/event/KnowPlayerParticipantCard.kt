package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.KnowPlayerNext
import dev.convocados.ui.screen.rankings.KnowPlayerDeck

/**
 * The participant-facing "who's stronger?" card. It reuses the Rankings swipe
 * deck and the shared `/know-player` endpoints: names and progress only, so raw
 * ratings stay owner/admin-only. The caller omits it entirely when no pair is
 * pending (signed out, ineligible, ratings off) — the same invisible-on-error
 * rule as the web component.
 */
@Composable
fun KnowPlayerParticipantCard(
    next: KnowPlayerNext,
    busy: Boolean,
    doneAcknowledged: Boolean,
    onAnswer: (String) -> Unit,
    onDismissDone: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(Modifier.padding(16.dp)) {
            if (doneAcknowledged) {
                Text(
                    stringResource(R.string.know_player_done),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                TextButton(onClick = onDismissDone) { Text(stringResource(R.string.continue_action)) }
            } else {
                Text(
                    stringResource(R.string.know_player_title, next.candidateName.orEmpty()),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    stringResource(R.string.know_player_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                KnowPlayerDeck(next, busy, onAnswer)
            }
        }
    }
}
