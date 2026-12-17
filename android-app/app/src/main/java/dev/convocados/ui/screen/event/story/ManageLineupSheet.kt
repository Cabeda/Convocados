package dev.convocados.ui.screen.event.story

import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DragIndicator
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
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
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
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
import kotlin.math.abs

/**
 * The organizer's tools for the list, off the page: reorder (drag the grip, or the arrows for keyboards and screen
 * readers), one position per player, and remove. The first `maxPlayers` play; the rest wait on the bench. The page
 * itself stays one plain list of names.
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
    /** The order was just reset and can still be taken back. */
    resetUndo: Boolean = false,
    onResetOrder: () -> Unit = {},
    onUndoReset: () -> Unit = {},
    /** The player was dragged: send them to this place in the whole list. */
    onMoveTo: (Player, Int) -> Unit = { _, _ -> },
    /** The player just removed here, while the server still takes the undo; null when there is nothing to take back. */
    removedName: String? = null,
    onUndoRemove: () -> Unit = {},
    /** A change made in the sheet failed. Shown here, where it happened — a snackbar behind a modal is invisible. */
    error: String? = null,
    onDismissError: () -> Unit = {},
) {
    val split = splitRoster(players, maxPlayers)
    var asking by rememberSaveable { mutableStateOf(false) }
    // Where each row sits on screen, so a drag knows which row the finger let go on.
    val rowBounds = remember { mutableStateMapOf<String, Rect>() }
    var draggingId by remember { mutableStateOf<String?>(null) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.navigationBarsPadding().padding(horizontal = 16.dp).testTag("manage-lineup")) {
            Text(
                stringResource(R.string.story_ng_manage_title),
                style = StoryTextRole.Section.style(),
                modifier = Modifier.padding(bottom = 8.dp).semantics { heading() },
            )
            if (error != null) {
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                    // Tag the text, not the Row: a Row does not merge its children's text semantics, so
                    // assertTextContains on the row would see no text even while the message is displayed.
                    Text(error, color = MaterialTheme.colorScheme.error, style = StoryTextRole.Caption.style(), modifier = Modifier.weight(1f).testTag("manage-error"))
                    TextButton(onClick = onDismissError, modifier = Modifier.heightIn(min = 48.dp).testTag("manage-error-dismiss")) {
                        Text(stringResource(R.string.dismiss), style = StoryTextRole.Label.style())
                    }
                }
            }
            if (removedName != null) {
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("remove-undo"), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        stringResource(R.string.story_undo_remove_desc, removedName),
                        style = StoryTextRole.Caption.style(),
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = onUndoRemove, modifier = Modifier.heightIn(min = 48.dp).testTag("remove-undo-action")) {
                        Text(stringResource(R.string.story_undo_remove), style = StoryTextRole.Label.style())
                    }
                }
            }
            if (resetUndo) {
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("order-reset"), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.story_ng_order_reset), style = StoryTextRole.Caption.style(), modifier = Modifier.weight(1f))
                    TextButton(onClick = onUndoReset, modifier = Modifier.heightIn(min = 48.dp).testTag("order-reset-undo")) {
                        Text(stringResource(R.string.story_undo_remove), style = StoryTextRole.Label.style())
                    }
                }
            }
            if (players.isEmpty()) {
                Text(stringResource(R.string.story_ng_manage_empty), style = StoryTextRole.Caption.style(), modifier = Modifier.padding(vertical = 16.dp))
            } else Column(Modifier.verticalScroll(rememberScrollState()).fillMaxWidth()) {
                Text(
                    stringResource(R.string.story_ng_manage_playing, split.active.size, maxPlayers),
                    style = StoryTextRole.Label.style(),
                    modifier = Modifier.padding(vertical = 8.dp),
                )
                Rows(split.active, 0, players, viewerId, onMoveUp, onMoveDown, onSetPosition, onRemove, onMoveTo, rowBounds, draggingId, { draggingId = it }, isBench = false)
                if (split.bench.isNotEmpty()) {
                    Text(
                        stringResource(R.string.story_ng_bench_heading, split.bench.size),
                        style = StoryTextRole.Label.style(),
                        modifier = Modifier.padding(top = 16.dp, bottom = 8.dp),
                    )
                    Rows(split.bench, split.active.size, players, viewerId, onMoveUp, onMoveDown, onSetPosition, onRemove, onMoveTo, rowBounds, draggingId, { draggingId = it }, isBench = true)
                }
                TextButton(onClick = { asking = true }, modifier = Modifier.heightIn(min = 48.dp).padding(top = 8.dp).testTag("order-reset-open")) {
                    Icon(Icons.Default.Refresh, null, Modifier.size(18.dp))
                    Text(stringResource(R.string.story_ng_reset_order), style = StoryTextRole.Label.style(), modifier = Modifier.padding(start = 8.dp))
                }
            }
        }
    }
    if (asking) {
        AlertDialog(
            onDismissRequest = { asking = false },
            modifier = Modifier.testTag("order-reset-dialog"),
            title = { Text(stringResource(R.string.story_ng_reset_title)) },
            text = { Text(stringResource(R.string.story_ng_reset_body)) },
            confirmButton = {
                TextButton(onClick = { asking = false; onResetOrder() }, modifier = Modifier.testTag("order-reset-confirm")) {
                    Text(stringResource(R.string.story_ng_reset_confirm))
                }
            },
            dismissButton = { TextButton(onClick = { asking = false }) { Text(stringResource(R.string.story_ng_reset_keep)) } },
        )
    }
}

@Composable
private fun Rows(
    list: List<Player>,
    startIndex: Int,
    players: List<Player>,
    viewerId: String?,
    onMoveUp: (Player) -> Unit,
    onMoveDown: (Player) -> Unit,
    onSetPosition: (Player, String?) -> Unit,
    onRemove: (Player) -> Unit,
    onMoveTo: (Player, Int) -> Unit,
    rowBounds: MutableMap<String, Rect>,
    draggingId: String?,
    onDragging: (String?) -> Unit,
    isBench: Boolean,
) {
    list.forEachIndexed { i, p ->
        val index = startIndex + i
        Box(Modifier.onGloballyPositioned { rowBounds[p.id] = it.boundsInWindow() }) {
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
                dimmed = draggingId == p.id,
                dragHandle = {
                    DragGrip(
                        playerName = p.name,
                        modifier = Modifier.testTag("drag-${p.id}"),
                        onDragStart = { onDragging(p.id) },
                        onDragEnd = { windowY ->
                            onDragging(null)
                            // The row whose centre is nearest the finger; the list does not scroll during a drag.
                            val target = players.withIndex().minByOrNull { (_, row) ->
                                abs((rowBounds[row.id]?.center?.y ?: Float.MAX_VALUE) - windowY)
                            }?.index ?: index
                            if (target != index) onMoveTo(p, target)
                        },
                        onDragCancel = { onDragging(null) },
                    )
                },
            )
        }
        if (i < list.lastIndex) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** The grip a row is dragged by: it moves the row only when the finger lets go. */
@Composable
private fun DragGrip(playerName: String, modifier: Modifier = Modifier, onDragStart: () -> Unit, onDragEnd: (Float) -> Unit, onDragCancel: () -> Unit) {
    var coordinates by remember { mutableStateOf<LayoutCoordinates?>(null) }
    Icon(
        Icons.Default.DragIndicator,
        contentDescription = stringResource(R.string.story_ng_manage_drag, playerName),
        tint = MaterialTheme.colorScheme.outline,
        modifier = modifier
            .size(32.dp)
            .onGloballyPositioned { coordinates = it }
            .pointerInput(playerName) {
                var startWindowY = 0f
                var moved = 0f
                detectDragGestures(
                    onDragStart = { offset ->
                        startWindowY = coordinates?.localToWindow(offset)?.y ?: offset.y
                        moved = 0f
                        onDragStart()
                    },
                    onDrag = { change, amount ->
                        change.consume()
                        moved += amount.y
                    },
                    onDragEnd = { onDragEnd(startWindowY + moved) },
                    onDragCancel = onDragCancel,
                )
            },
    )
}
