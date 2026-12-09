package dev.convocados.ui.screen.event

import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.PaymentMethod
import dev.convocados.ui.screen.event.story.LastGameRecap
import dev.convocados.ui.screen.event.story.LastGameRecapState
import dev.convocados.ui.screen.event.story.PayHow
import dev.convocados.ui.screen.event.story.RecapReminder
import dev.convocados.ui.screen.event.story.RecapRole
import dev.convocados.ui.screen.event.story.RecapTask
import dev.convocados.ui.screen.event.story.payHowOf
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
 * The pay row of the last game's recap (and its game-day reminder) opens the payer's own methods, or says they have
 * not said how to pay (web commit e7809e3a). Opening Revolut or the dialer is handed to the system: here it is the
 * URI that is checked, not what the other app does with it.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h900dp")
class PayRowUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val opened = mutableListOf<String>()
    private val handler = object : UriHandler { override fun openUri(uri: String) { opened += uri } }
    private val money: (Double) -> String = { "€%.2f".format(it) }

    private fun m(type: String, value: String, label: String? = null) = PaymentMethod(type, value, label)

    private fun recapState(methods: List<PaymentMethod>, hasDetails: Boolean) = LastGameRecapState(
        teamOneName = "Team 1", teamTwoName = "Team 2", scoreOne = 5, scoreTwo = 3, dateLabel = "Tue 10 Mar", summary = "You won",
        stripOutcome = "You won", role = RecapRole.Played,
        tasks = listOf(RecapTask.Pay(needsYou = true, amount = 5.0, payerName = "Maria", eventPlayerId = "ep1", hasPaymentDetails = hasDetails)),
        canCollapse = false, hasCost = true, mvpWinners = emptyList(), mvpCandidates = emptyList(),
        payerMethods = methods, currency = "EUR",
    )

    private fun showRecap(methods: List<PaymentMethod>, hasDetails: Boolean, dark: Boolean = false, onOpenPayments: () -> Unit = {}) {
        setRecap(methods, hasDetails, dark, onOpenPayments)
        // The card unfolds; wait for it to finish before looking.
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
    }

    private fun setRecap(methods: List<PaymentMethod>, hasDetails: Boolean, dark: Boolean, onOpenPayments: () -> Unit) = composeRule.setContent {
        ConvocadosTheme(themeMode = if (dark) ThemeMode.Dark else ThemeMode.Light) {
            CompositionLocalProvider(LocalUriHandler provides handler) {
                Surface {
                    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                        LastGameRecap(
                            state = recapState(methods, hasDetails), expanded = true, onToggle = {}, formatMoney = money, onSaveScore = { _, _ -> },
                            onVote = {}, onPaid = {}, onOpenPayments = onOpenPayments, rankingLink = null, onOpenHistory = {},
                        )
                    }
                }
            }
        }
    }

    @Test fun `the pay row lists the collector's methods as things to do`() {
        showRecap(listOf(m("mbway", "912345678", "main"), m("revolut_tag", "maria"), m("phone", "+351900000000"), m("cash", "at the door")), hasDetails = true)
        composeRule.onNode(hasText("MB Way 912345678 — main")).assertIsDisplayed()
        composeRule.onNode(hasText("Pay with Revolut")).assertIsDisplayed()
        composeRule.onNode(hasText("Call +351900000000")).assertIsDisplayed()
        composeRule.onNode(hasText("Cash: at the door")).assertIsDisplayed()
        composeRule.onAllNodesWithTag("pay-no-details").assertCountEquals(0)
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_pay_row_methods_light.png")
    }

    @Test fun `Revolut opens with the amount and currency filled in, and a phone opens the dialer`() {
        showRecap(listOf(m("revolut_tag", "maria"), m("phone", "+351900000000")), hasDetails = true)
        composeRule.onNode(hasText("Pay with Revolut")).performClick()
        composeRule.onNode(hasText("Call +351900000000")).performClick()
        assertEquals(listOf("https://revolut.me/maria?amount=5.00&currency=EUR", "tel:+351900000000"), opened)
    }

    @Test fun `an MB Way number is copied to the clipboard and the button says so`() {
        showRecap(listOf(m("mbway", "912345678")), hasDetails = true)
        composeRule.onNode(hasText("Copy")).performClick()
        composeRule.waitForIdle()
        composeRule.onNode(hasText("Copied!")).assertIsDisplayed()
        val clip = ApplicationProvider.getApplicationContext<Context>().getSystemService(ClipboardManager::class.java).primaryClip
        assertEquals("912345678", clip?.getItemAt(0)?.text?.toString())
    }

    @Test fun `a collector who has said nothing is named plainly, with no link to an empty page`() {
        showRecap(emptyList(), hasDetails = false, dark = true)
        composeRule.onNode(hasText("Maria hasn't said how to pay yet")).assertIsDisplayed()
        composeRule.onAllNodesWithTag("pay-how-to").assertCountEquals(0)
        composeRule.onAllNodesWithTag("pay-via").assertCountEquals(0)
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_pay_row_no_details_dark.png")
    }

    @Test fun `details the app was not sent keep the link to the payments page`() {
        var opened = 0
        showRecap(emptyList(), hasDetails = true, onOpenPayments = { opened++ })
        composeRule.onNodeWithTag("pay-how-to").performClick()
        assertEquals(1, opened)
    }

    // ── the game-day reminder ──────────────────────────────────────────

    private fun showReminder(how: PayHow?) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) {
            CompositionLocalProvider(LocalUriHandler provides handler) {
                Surface {
                    Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                        RecapReminder(
                            pay = RecapTask.Pay(true, 5.0, "Maria", "ep1", how !is PayHow.NoDetails), formatMoney = money, onPaid = {}, reported = null,
                            how = how,
                        )
                    }
                }
            }
        }
    }

    @Test fun `on game day the reminder offers the same ways to pay`() {
        showReminder(payHowOf(listOf(m("revolut_tag", "maria")), true, 5.0, "EUR"))
        composeRule.onNode(hasText("You still owe €5.00")).assertIsDisplayed()
        composeRule.onNode(hasText("Pay with Revolut")).assertIsDisplayed()
    }

    @Test fun `on game day a collector who has said nothing is named plainly`() {
        showReminder(PayHow.NoDetails)
        composeRule.onNode(hasText("Maria hasn't said how to pay yet")).assertIsDisplayed()
    }
}
