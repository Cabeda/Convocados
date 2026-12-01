package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import dev.convocados.ui.screen.event.story.LastGameRecap
import dev.convocados.ui.screen.event.story.LastGameRecapState
import dev.convocados.ui.screen.event.story.RecapReminder
import dev.convocados.ui.screen.event.story.RecapRole
import dev.convocados.ui.screen.event.story.RecapTask
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * `?action=pay` lands on the recap's pay row: it scrolls into view. Whether the flash that follows looks right is
 * for a device; what is checked here is that a row far down the page is brought up to the viewer, and only on request.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h640dp")
class PayHighlightUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val pay = RecapTask.Pay(needsYou = true, amount = 5.0, payerName = "Maria", eventPlayerId = "ep1", hasPaymentDetails = true)
    private val state = LastGameRecapState(
        teamOneName = "Team 1", teamTwoName = "Team 2", scoreOne = 5, scoreTwo = 3, dateLabel = "Tue 10 Mar", summary = "You won",
        stripOutcome = "You won", role = RecapRole.Played, tasks = listOf(pay), canCollapse = false, hasCost = true,
        mvpWinners = emptyList(), mvpCandidates = emptyList(), currency = "EUR",
    )
    private val money: (Double) -> String = { "€%.2f".format(it) }
    private val payRow = hasText("Maria", substring = true)

    private fun page(highlight: () -> Boolean, content: @androidx.compose.runtime.Composable (Boolean) -> Unit) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) {
            Surface {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Spacer(Modifier.height(2_500.dp))
                    content(highlight())
                }
            }
        }
    }

    @Test fun `a pay row far down the page stays where it is until a link asks for it`() {
        page({ false }) { h ->
            LastGameRecap(state.copy(highlightPay = h), expanded = true, onToggle = {}, formatMoney = money, onSaveScore = { _, _ -> }, onVote = {}, onPaid = {}, onOpenPayments = {}, onOpenRanking = {}, onOpenHistory = {})
        }
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.onNode(payRow).assertIsNotDisplayed()
    }

    @Test fun `the recap's pay row is scrolled into view when the link asks for it`() {
        var asked by mutableStateOf(false)
        page({ asked }) { h ->
            LastGameRecap(state.copy(highlightPay = h), expanded = true, onToggle = {}, formatMoney = money, onSaveScore = { _, _ -> }, onVote = {}, onPaid = {}, onOpenPayments = {}, onOpenRanking = {}, onOpenHistory = {})
        }
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.onNode(payRow).assertIsNotDisplayed()
        asked = true
        composeRule.mainClock.advanceTimeBy(2_000)
        composeRule.waitForIdle()
        composeRule.onNode(payRow).assertIsDisplayed()
    }

    @Test fun `the game-day reminder row is scrolled into view too`() {
        var asked by mutableStateOf(false)
        page({ asked }) { h -> RecapReminder(pay, money, onPaid = {}, reported = null, highlight = h) }
        composeRule.mainClock.advanceTimeBy(500)
        composeRule.onNode(payRow).assertIsNotDisplayed()
        asked = true
        composeRule.mainClock.advanceTimeBy(2_000)
        composeRule.waitForIdle()
        composeRule.onNode(payRow).assertIsDisplayed()
    }
}
