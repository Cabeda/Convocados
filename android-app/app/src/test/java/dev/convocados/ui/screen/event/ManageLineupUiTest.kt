package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.dp
import dev.convocados.data.api.Player
import dev.convocados.ui.screen.event.story.ManageLineupSheet
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Manage lineup: "Reset order" asks first, sends once, and offers the old order back; a drag drops a player where
 * the finger let go; a removal made in the sheet offers Undo without closing it.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h900dp")
class ManageLineupUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val players = listOf(Player("a", "Ana", 0), Player("b", "Bia", 1))
    private val threePlayers = listOf(Player("a", "Ana", 0), Player("b", "Bia", 1), Player("c", "Caio", 2))

    private fun show(
        resetUndo: Boolean = false,
        onReset: () -> Unit = {},
        onUndo: () -> Unit = {},
        roster: List<Player> = players,
        maxPlayers: Int = 2,
        onMoveTo: (Player, Int) -> Unit = { _, _ -> },
        removedName: String? = null,
        onUndoRemove: () -> Unit = {},
        onRemove: (Player) -> Unit = {},
        error: String? = null,
        onDismissError: () -> Unit = {},
    ) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) {
            Surface {
                Column {
                    ManageLineupSheet(
                        players = roster, maxPlayers = maxPlayers, viewerId = null, onMoveUp = {}, onMoveDown = {}, onSetPosition = { _, _ -> },
                        onRemove = onRemove, onDismiss = {}, resetUndo = resetUndo, onResetOrder = onReset, onUndoReset = onUndo,
                        onMoveTo = onMoveTo, removedName = removedName, onUndoRemove = onUndoRemove,
                        error = error, onDismissError = onDismissError,
                    )
                }
            }
        }
    }

    @Test fun `reset order asks first, then sends once`() {
        var resets = 0
        show(onReset = { resets++ })
        composeRule.onNodeWithTag("order-reset-open").performClick()
        composeRule.onNodeWithTag("order-reset-dialog").assertIsDisplayed()
        assertEquals(0, resets)
        composeRule.onNodeWithTag("order-reset-confirm").performClick()
        assertEquals(1, resets)
        composeRule.onAllNodesWithTag("order-reset-dialog").assertCountEquals(0)
    }

    @Test fun `no undo is offered until an order was reset`() {
        show(resetUndo = false)
        composeRule.onAllNodesWithTag("order-reset").assertCountEquals(0)
    }

    @Test fun `after a reset the old order can be taken back`() {
        var undone = 0
        show(resetUndo = true, onUndo = { undone++ })
        composeRule.onNodeWithTag("order-reset").assertIsDisplayed()
        composeRule.onNodeWithTag("order-reset-undo").performClick()
        assertEquals(1, undone)
    }

    @Test fun `dragging the grip drops the player on the row it lands on`() {
        var moved: Pair<String, Int>? = null
        show(roster = threePlayers, maxPlayers = 3, onMoveTo = { p, index -> moved = p.id to index })
        // Rows are 44 dp with a 1 dp divider, so one row down is two places farther.
        composeRule.onNodeWithTag("drag-a", useUnmergedTree = true).performTouchInput {
            swipe(center, center + Offset(0f, 90.dp.toPx()), durationMillis = 200)
        }
        assertEquals("a" to 2, moved)
    }

    @Test fun `a drag that lands on its own row sends nothing`() {
        var moved: Pair<String, Int>? = null
        show(onMoveTo = { p, index -> moved = p.id to index })
        composeRule.onNodeWithTag("drag-a", useUnmergedTree = true).performTouchInput { swipe(center, center + Offset(0f, 2.dp.toPx())) }
        assertEquals(null, moved)
    }

    @Test fun `a second drag lands where the finger lets go, after the first reordered the rows`() {
        var roster by mutableStateOf(threePlayers)
        val moves = mutableListOf<Pair<String, Int>>()
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                Surface { Column {
                    ManageLineupSheet(
                        players = roster, maxPlayers = 3, viewerId = null, onMoveUp = {}, onMoveDown = {}, onSetPosition = { _, _ -> },
                        onRemove = {}, onDismiss = {},
                        onMoveTo = { p, index ->
                            moves += p.id to index
                            val ids = roster.map { it.id }.toMutableList()
                            ids.add(index, ids.removeAt(ids.indexOf(p.id)))
                            roster = ids.map { id -> roster.first { it.id == id } }
                        },
                    )
                } }
            }
        }
        // A onto B's row, leaving [B, A, C] — the case where a stale order would misplace the next drop.
        composeRule.onNodeWithTag("drag-a", useUnmergedTree = true).performTouchInput { swipe(center, center + Offset(0f, 45.dp.toPx()), durationMillis = 200) }
        // C up onto B's row, now the top one: the drop is row 0 of the current order.
        composeRule.onNodeWithTag("drag-c", useUnmergedTree = true).performTouchInput { swipe(center, center + Offset(0f, -90.dp.toPx()), durationMillis = 200) }
        assertEquals(listOf("a" to 1, "c" to 0), moves)
    }

    @Test fun `a removal made here offers Undo without closing the sheet`() {
        var undone = 0
        show(removedName = "Ana", onUndoRemove = { undone++ })
        composeRule.onNodeWithTag("remove-undo").assertIsDisplayed()
        composeRule.onNodeWithTag("remove-undo-action").performClick()
        assertEquals(1, undone)
        composeRule.onNodeWithTag("manage-lineup").assertIsDisplayed()
    }

    @Test fun `no removal undo is offered when nothing was just removed`() {
        show()
        composeRule.onAllNodesWithTag("remove-undo").assertCountEquals(0)
    }

    @Test fun `dragging a bench player up onto the playing rows moves them there`() {
        var moved: Pair<String, Int>? = null
        show(roster = threePlayers, maxPlayers = 2, onMoveTo = { p, index -> moved = p.id to index })
        // Well past the first row, so the bench heading between the groups cannot change the nearest row.
        composeRule.onNodeWithTag("drag-c", useUnmergedTree = true).performTouchInput {
            swipe(center, center + Offset(0f, -170.dp.toPx()), durationMillis = 200)
        }
        assertEquals("c" to 0, moved)
    }

    @Test fun `dragging past the last row drops on the last row`() {
        var moved: Pair<String, Int>? = null
        show(roster = threePlayers, maxPlayers = 3, onMoveTo = { p, index -> moved = p.id to index })
        composeRule.onNodeWithTag("drag-a", useUnmergedTree = true).performTouchInput {
            swipe(center, center + Offset(0f, 150.dp.toPx()), durationMillis = 200)
        }
        assertEquals("a" to 2, moved)
    }

    @Test fun `removing a player here offers Undo here, and Undo brings them back without closing`() {
        var roster by mutableStateOf(threePlayers)
        var removedName by mutableStateOf<String?>(null)
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                Surface { Column {
                    ManageLineupSheet(
                        players = roster, maxPlayers = 3, viewerId = null, onMoveUp = {}, onMoveDown = {}, onSetPosition = { _, _ -> },
                        onRemove = { p ->
                            roster = roster.filterNot { it.id == p.id }
                            removedName = p.name
                        },
                        onDismiss = {},
                        removedName = removedName,
                        onUndoRemove = {
                            roster = threePlayers
                            removedName = null
                        },
                    )
                } }
            }
        }
        composeRule.onNodeWithTag("player-remove-a", useUnmergedTree = true).performClick()
        composeRule.onAllNodesWithTag("drag-a", useUnmergedTree = true).assertCountEquals(0)
        composeRule.onNodeWithTag("remove-undo").assertIsDisplayed()
        composeRule.onNodeWithTag("manage-lineup").assertIsDisplayed()

        composeRule.onNodeWithTag("remove-undo-action").performClick()
        composeRule.onNodeWithTag("drag-a", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onAllNodesWithTag("remove-undo").assertCountEquals(0)
        composeRule.onNodeWithTag("manage-lineup").assertIsDisplayed()
    }

    @Test fun `a failed change made here is said here, and dismissing it clears it`() {
        var dismissed = 0
        show(error = "Couldn't save the change.", onDismissError = { dismissed++ })
        composeRule.onNodeWithTag("manage-error").assertIsDisplayed()
        composeRule.onNodeWithTag("manage-error-dismiss").performClick()
        assertEquals(1, dismissed)
        composeRule.onNodeWithTag("manage-lineup").assertIsDisplayed()
    }

    @Test fun `no error is shown when nothing failed`() {
        show()
        composeRule.onAllNodesWithTag("manage-error").assertCountEquals(0)
    }
}
