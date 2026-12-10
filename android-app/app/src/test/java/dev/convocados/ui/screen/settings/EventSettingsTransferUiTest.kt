package dev.convocados.ui.screen.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.Player
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Handing the game over: owner only, account-backed players only, and a confirm that names the person. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h900dp")
class EventSettingsTransferUiTest {
    @get:Rule val composeRule = createComposeRule()

    private val owner = Player("p1", "Sam", 0, userId = "owner-1")
    private val ana = Player("p2", "Ana", 1, userId = "ana-1")
    private val guest = Player("p3", "Guest", 2, userId = null)

    private fun show(
        viewerId: String?,
        players: List<Player> = listOf(owner, ana, guest),
        onTransfer: suspend (String) -> Boolean = { true },
    ) =
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                Surface { Column { TransferOwnershipSection(ownerId = owner.userId, viewerId = viewerId, players = players, onTransfer = onTransfer) } }
            }
        }

    @Test fun `the owner sees the hand-over row`() {
        show("owner-1")
        composeRule.onNodeWithTag("transfer-open").assertIsDisplayed()
    }

    @Test fun `an admin never sees it`() {
        show("admin-2")
        composeRule.onAllNodesWithTag("transfer-open").assertCountEquals(0)
    }

    @Test fun `a signed-out viewer never sees it`() {
        show(null)
        composeRule.onAllNodesWithTag("transfer-open").assertCountEquals(0)
    }

    @Test fun `only players with an account are listed, never the owner`() {
        show("owner-1")
        composeRule.onNodeWithTag("transfer-open").performClick()
        composeRule.onNodeWithTag("transfer-candidate-p2").assertIsDisplayed()
        composeRule.onAllNodesWithTag("transfer-candidate-p1").assertCountEquals(0)
        composeRule.onAllNodesWithTag("transfer-candidate-p3").assertCountEquals(0)
    }

    @Test fun `choosing a person names them, and only the confirm sends`() {
        val sent = mutableListOf<String>()
        show("owner-1", onTransfer = { sent += it; true })
        composeRule.onNodeWithTag("transfer-open").performClick()
        composeRule.onNodeWithTag("transfer-candidate-p2").performClick()
        assertEquals(emptyList<String>(), sent)
        composeRule.onNodeWithText("Ana").assertIsDisplayed()
        composeRule.onNodeWithTag("transfer-confirm").performClick()
        assertEquals(listOf("ana-1"), sent)
    }

    @Test fun `a rejected transfer leaves the confirm open`() {
        show("owner-1", onTransfer = { false })
        composeRule.onNodeWithTag("transfer-open").performClick()
        composeRule.onNodeWithTag("transfer-candidate-p2").performClick()
        composeRule.onNodeWithTag("transfer-confirm").performClick()
        // The organizer still owns the game: the dialog must not close as if it worked.
        composeRule.onNodeWithTag("transfer-dialog").assertIsDisplayed()
        composeRule.onNodeWithText("Ana").assertIsDisplayed()
    }

    @Test fun `no account-backed candidate leaves the row disabled`() {
        show("owner-1", players = listOf(owner))
        composeRule.onNodeWithTag("transfer-open").assertIsNotEnabled()
    }
}
