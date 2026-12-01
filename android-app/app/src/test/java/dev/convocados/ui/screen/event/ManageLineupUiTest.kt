package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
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

/** Manage lineup: "Reset order" asks first, sends once, and offers the old order back. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h900dp")
class ManageLineupUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val players = listOf(Player("a", "Ana", 0), Player("b", "Bia", 1))

    private fun show(resetUndo: Boolean = false, onReset: () -> Unit = {}, onUndo: () -> Unit = {}) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) {
            Surface {
                Column {
                    ManageLineupSheet(
                        players = players, maxPlayers = 2, viewerId = null, onMoveUp = {}, onMoveDown = {}, onSetPosition = { _, _ -> },
                        onRemove = {}, onDismiss = {}, resetUndo = resetUndo, onResetOrder = onReset, onUndoReset = onUndo,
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
}
