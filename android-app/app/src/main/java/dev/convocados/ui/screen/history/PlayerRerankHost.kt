package dev.convocados.ui.screen.history

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.convocados.R
import dev.convocados.ui.screen.rankings.KnowPlayerDeck

/**
 * The shared confirm → reset → deck dialog pair for history surfaces. Both
 * EventHistoryScreen and HistoryDetailScreen host this once; the gate and the
 * request live in PlayerRerankViewModel so the two surfaces cannot drift.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlayerRerankHost(viewModel: PlayerRerankViewModel) {
    val target by viewModel.target.collectAsStateWithLifecycle()
    val refused by viewModel.refused.collectAsStateWithLifecycle()
    val message by viewModel.message.collectAsStateWithLifecycle()
    val busy by viewModel.busy.collectAsStateWithLifecycle()
    val deckOpen by viewModel.deckOpen.collectAsStateWithLifecycle()
    val deck by viewModel.deck.collectAsStateWithLifecycle()
    val requestedName by viewModel.requestedName.collectAsStateWithLifecycle()

    target?.let { t ->
        val rerank = t.gamesPlayed > 0
        AlertDialog(
            onDismissRequest = { viewModel.dismiss() },
            title = { Text(stringResource(if (rerank) R.string.know_player_rerank_seed else R.string.know_player_reset_seed)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        stringResource(if (rerank) R.string.know_player_rerank_confirm else R.string.know_player_reset_confirm, t.name),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    // A 400 is the server's "past the ≤3-game window" refusal —
                    // show the localized copy. Any other error is shown verbatim.
                    if (refused) {
                        Text(stringResource(R.string.know_player_rerank_refused), color = MaterialTheme.colorScheme.error)
                    }
                    message?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
            },
            confirmButton = {
                TextButton(onClick = { if (!busy) viewModel.confirmRerank() }) {
                    Text(
                        stringResource(if (rerank) R.string.know_player_rerank_seed else R.string.know_player_reset_seed),
                        color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.Bold,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.dismiss() }) {
                    Text(stringResource(R.string.cancel), color = MaterialTheme.colorScheme.outline)
                }
            },
        )
    }

    if (deckOpen) {
        AlertDialog(
            onDismissRequest = { viewModel.closeDeck() },
            title = { Text(stringResource(R.string.know_player_rank_button)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    when {
                        deck == null -> CircularProgressIndicator()
                        deck!!.done && requestedName != null -> Text(
                            stringResource(R.string.know_player_rerank_requested, requestedName!!),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        deck!!.done -> Text(
                            stringResource(R.string.know_player_all_done),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        else -> KnowPlayerDeck(deck!!, busy) { choice -> viewModel.answer(choice) }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { viewModel.closeDeck() }) {
                    Text(stringResource(R.string.continue_action), color = MaterialTheme.colorScheme.primary)
                }
            },
        )
    }
}
