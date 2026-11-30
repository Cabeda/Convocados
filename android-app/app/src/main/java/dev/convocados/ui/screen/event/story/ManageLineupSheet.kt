package dev.convocados.ui.screen.event.story

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.convocados.R
import dev.convocados.data.api.Player
import dev.convocados.designsystem.StoryTextRole
import dev.convocados.ui.screen.event.PlayerRow
import dev.convocados.ui.theme.style

/**
 * The organizer's tools for the list, off the page: reorder (the arrows), one position per player, and remove. The
 * first `maxPlayers` play; the rest wait on the bench. The page itself stays one plain list of names.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ManageLineupSheet(
    players: List<Player>,
    maxPlayers: Int,
    viewerId: String?,
    onMoveUp: (Player) -> Unit,
    onMoveDown: (Player) -> Unit,
    onSetPosition: (Player, String?) -> Unit,
    onRemove: (Player) -> Unit,
    onDismiss: () -> Unit,
) {
    val split = splitRoster(players, maxPlayers)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.navigationBarsPadding().padding(horizontal = 16.dp).testTag("manage-lineup")) {
            Text(
                stringResource(R.string.story_ng_manage_title),
                style = StoryTextRole.Section.style(),
                modifier = Modifier.padding(bottom = 8.dp).semantics { heading() },
            )
            if (players.isEmpty()) {
                Text(stringResource(R.string.story_ng_manage_empty), style = StoryTextRole.Caption.style(), modifier = Modifier.padding(vertical = 16.dp))
            } else Column(Modifier.verticalScroll(rememberScrollState()).fillMaxWidth()) {
                Text(
                    stringResource(R.string.story_ng_manage_playing, split.active.size, maxPlayers),
                    style = StoryTextRole.Label.style(),
                    modifier = Modifier.padding(vertical = 8.dp),
                )
                Rows(split.active, viewerId, onMoveUp, onMoveDown, onSetPosition, onRemove, isBench = false)
                if (split.bench.isNotEmpty()) {
                    Text(
                        stringResource(R.string.story_ng_bench_heading, split.bench.size),
                        style = StoryTextRole.Label.style(),
                        modifier = Modifier.padding(top = 16.dp, bottom = 8.dp),
                    )
                    Rows(split.bench, viewerId, onMoveUp, onMoveDown, onSetPosition, onRemove, isBench = true)
                }
            }
        }
    }
}

@Composable
private fun Rows(
    list: List<Player>,
    viewerId: String?,
    onMoveUp: (Player) -> Unit,
    onMoveDown: (Player) -> Unit,
    onSetPosition: (Player, String?) -> Unit,
    onRemove: (Player) -> Unit,
    isBench: Boolean,
) {
    list.forEachIndexed { i, p ->
        PlayerRow(
            player = p,
            isMe = !viewerId.isNullOrEmpty() && p.userId == viewerId,
            isBench = isBench,
            canRemove = true,
            onRemove = { onRemove(p) },
            canEditPosition = true,
            onPositionChange = { onSetPosition(p, it) },
            canReorder = true,
            onMoveUp = { onMoveUp(p) },
            onMoveDown = { onMoveDown(p) },
        )
        if (i < list.lastIndex) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}
