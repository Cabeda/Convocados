package dev.convocados.ui.screen.payments

import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.SettlementGame
import dev.convocados.data.api.SettlementRow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Who may settle which share on the Payments screen: managers, and the game's payer for their own game. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class SettlementGameCardTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val rows = listOf(
        SettlementRow("ep-bob", "Bob", 6.0, "pending"),
        SettlementRow("ep-cara", "Cara", 6.0, "pending"),
    )

    private fun show(
        isManager: Boolean,
        viewerIsPayer: Boolean,
        viewerEventPlayerId: String? = "ep-ana",
        onMarkPaid: (String) -> Unit = {},
        currency: String = "EUR",
    ) {
        val game = SettlementGame(
            gameId = "g1", dateTime = "2026-08-01T20:00:00Z", payerName = "Ana", payerIsPlayer = true,
            viewerIsPayer = viewerIsPayer, total = 12.0, debtorCount = 2, rows = rows,
        )
        composeRule.setContent {
            MaterialTheme {
                SettlementGameCard(game, isManager, busy = false, onMarkPaid = onMarkPaid, onSettleAll = {}, onReportSent = {}, viewerEventPlayerId = viewerEventPlayerId, currency = currency)
            }
        }
    }

    @Test
    fun `the payer sees every unpaid player and can mark each one paid`() {
        val marked = mutableListOf<String>()
        show(isManager = false, viewerIsPayer = true, onMarkPaid = { marked += it })

        composeRule.onNodeWithText("Bob").assertExists()
        composeRule.onNodeWithText("Cara").assertExists()
        composeRule.onAllNodesWithText("Mark paid").assertCountEquals(2)

        composeRule.onAllNodesWithText("Mark paid")[0].performClick()
        assertEquals(listOf("ep-bob"), marked)
    }

    @Test
    fun `each unpaid share shows its amount in the Event currency`() {
        show(isManager = false, viewerIsPayer = true, currency = "GBP")
        composeRule.onAllNodesWithText("6.00£").assertCountEquals(2)
    }

    @Test
    fun `a manager can mark each unpaid player paid`() {
        show(isManager = true, viewerIsPayer = false)
        composeRule.onAllNodesWithText("Mark paid").assertCountEquals(2)
    }

    @Test
    fun `a player who is not the payer cannot mark anyone paid`() {
        show(isManager = false, viewerIsPayer = false)
        composeRule.onAllNodesWithText("Mark paid").assertCountEquals(0)
    }
}
