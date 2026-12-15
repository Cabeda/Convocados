package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.PayerCandidate
import dev.convocados.ui.screen.event.story.WhoCollectsLine
import dev.convocados.ui.screen.event.story.WhoCollectsView
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** "Who's collecting?" under the next game, on the JVM: the four states and what each button does. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h800dp")
class WhoCollectsUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val roster = listOf(PayerCandidate("ep1", "Ana"), PayerCandidate("ep2", "Bruno"))

    private fun line(
        collector: String? = null, mine: Boolean = false, canClaim: Boolean = false, canTakeOver: Boolean = false,
        canChoose: Boolean = false, needsDetails: Boolean = false, noDetails: Boolean = false,
        candidates: List<PayerCandidate> = roster,
    ) = WhoCollectsLine.Shown(collector, mine, canClaim, canTakeOver, canChoose, needsDetails, noDetails, candidates)

    private val calls = mutableListOf<String>()

    private fun show(
        line: WhoCollectsLine.Shown, recap: Boolean = false, busy: Boolean = false, failed: Boolean = false, said: String = "",
        path: String? = null, dark: Boolean = false, assignOk: Boolean = true,
    ) = composeRule.setContent {
        var failedNow by remember { mutableStateOf(failed) }
        ConvocadosTheme(themeMode = if (dark) ThemeMode.Dark else ThemeMode.Light) {
            Surface {
                Column(Modifier.padding(16.dp)) {
                    WhoCollectsView(
                        line, recap, busy, failedNow, said, path,
                        onClaim = { calls += "claim" },
                        onStandDown = { calls += "standDown" },
                        onAssign = { id, onResult ->
                            calls += "assign:$id"
                            if (!assignOk) failedNow = true
                            onResult(assignOk)
                        },
                        onDismissChoose = { calls += "dismissChoose"; failedNow = false },
                        onAddDetails = { calls += "details:$it" },
                    )
                }
            }
        }
    }

    @Test fun `an open role says so and a roster player takes it with one tap`() {
        show(line(canClaim = true))
        composeRule.onNode(hasText("Nobody's collecting yet")).assertIsDisplayed()
        composeRule.onNodeWithTag("collect-claim").performClick()
        assertEquals(listOf("claim"), calls)
        composeRule.onAllNodesWithTag("collect-stand-down").assertCountEquals(0)
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_who_collects_open_light.png")
    }

    @Test fun `when someone else collects, Take over asks before it takes`() {
        show(line(collector = "Maria", canTakeOver = true))
        composeRule.onNode(hasText("Maria is collecting")).assertIsDisplayed()
        composeRule.onNodeWithTag("collect-take-over").assertContentDescriptionEquals("Take over from Maria")
        composeRule.onNodeWithTag("collect-take-over").performClick()
        composeRule.onNode(hasText("Take over collecting?")).assertIsDisplayed()
        composeRule.onNode(hasText("Maria is collecting. Take over?")).assertIsDisplayed()
        assertEquals(emptyList<String>(), calls)
        composeRule.onNodeWithTag("collect-take-over-confirm").performClick()
        assertEquals(listOf("claim"), calls)
    }

    @Test fun `cancelling the take-over changes nothing`() {
        show(line(collector = "Maria", canTakeOver = true))
        composeRule.onNodeWithTag("collect-take-over").performClick()
        composeRule.onNode(hasText("Cancel")).performClick()
        assertEquals(emptyList<String>(), calls)
        composeRule.onAllNodesWithTag("collect-take-over-dialog").assertCountEquals(0)
    }

    @Test fun `the collector is told so and can give it back for the week`() {
        show(line(collector = "Ana", mine = true), dark = true)
        composeRule.onNode(hasText("You're collecting")).assertIsDisplayed()
        composeRule.onNodeWithTag("collect-stand-down").performClick()
        assertEquals(listOf("standDown"), calls)
        composeRule.onAllNodesWithTag("collect-claim").assertCountEquals(0)
        composeRule.onAllNodesWithTag("collect-take-over").assertCountEquals(0)
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_who_collects_mine_dark.png")
    }

    @Test fun `the organizer picks who collects, and Save names them`() {
        show(line(canChoose = true))
        composeRule.onNode(hasText("Choose who")).assertIsDisplayed()
        composeRule.onNodeWithTag("collect-choose").performClick()

        // The dialog lists the roster and nothing is picked yet.
        composeRule.onNode(hasText("Choose who collects")).assertIsDisplayed()
        composeRule.onNode(hasText("Ana")).assertIsDisplayed()
        composeRule.onNode(hasText("Bruno")).assertIsDisplayed()
        composeRule.onNodeWithTag("collect-choose-confirm").assertIsNotEnabled()
        assertEquals(emptyList<String>(), calls)

        composeRule.onNodeWithTag("collect-candidate-ep2").performClick()
        composeRule.onNodeWithTag("collect-choose-confirm").performClick()

        assertEquals(listOf("assign:ep2", "dismissChoose"), calls)
        composeRule.onAllNodesWithTag("collect-choose-dialog").assertCountEquals(0)
    }

    @Test fun `with a collector the organizer's link says Change, and still opens the picker`() {
        show(line(collector = "Maria", canChoose = true))
        composeRule.onNode(hasText("Change")).assertIsDisplayed()
        composeRule.onNodeWithTag("collect-choose").performClick()
        composeRule.onNodeWithTag("collect-choose-dialog").assertIsDisplayed()
    }

    @Test fun `cancelling the picker assigns nobody and forgets the pick`() {
        show(line(canChoose = true))
        composeRule.onNodeWithTag("collect-choose").performClick()
        composeRule.onNodeWithTag("collect-candidate-ep2").performClick()
        composeRule.onNodeWithTag("collect-choose-cancel").performClick()

        assertEquals(listOf("dismissChoose"), calls)
        composeRule.onAllNodesWithTag("collect-choose-dialog").assertCountEquals(0)

        composeRule.onNodeWithTag("collect-choose").performClick()
        composeRule.onNodeWithTag("collect-choose-confirm").assertIsNotEnabled()
    }

    @Test fun `a refused assign stays in the dialog, pick kept, until dismissed`() {
        show(line(canChoose = true), assignOk = false)
        composeRule.onNodeWithTag("collect-choose").performClick()
        composeRule.onNodeWithTag("collect-candidate-ep2").performClick()
        composeRule.onNodeWithTag("collect-choose-confirm").performClick()

        assertEquals(listOf("assign:ep2"), calls)
        composeRule.onNodeWithTag("collect-choose-dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("collect-choose-error").assertIsDisplayed()
        composeRule.onNode(hasText("That didn't work. Try again.")).assertIsDisplayed()

        composeRule.onNodeWithTag("collect-choose-cancel").performClick()
        assertEquals(listOf("assign:ep2", "dismissChoose"), calls)
        composeRule.onAllNodesWithTag("collect-choose-dialog").assertCountEquals(0)
        composeRule.onAllNodesWithTag("collect-choose-error").assertCountEquals(0)
    }

    @Test fun `someone who may not choose gets no link`() {
        show(line(collector = "Maria", canClaim = false, canTakeOver = false, canChoose = false))
        composeRule.onAllNodesWithTag("collect-choose").assertCountEquals(0)
    }

    @Test fun `beside a recap the line says it is about the next game`() {
        show(line(collector = "Maria"), recap = true)
        composeRule.onNode(hasText("Next game: Maria is collecting")).assertIsDisplayed()
    }

    @Test fun `without a recap above it, the line says no more than it has to`() {
        show(line(collector = "Maria"), recap = false)
        composeRule.onNode(hasText("Next game: Maria is collecting")).assertDoesNotExist()
    }

    @Test fun `a collector who shares nothing is asked where to add it, and the link goes there`() {
        show(line(collector = "Ana", mine = true, needsDetails = true), path = "/users/u-1#payment-details")
        composeRule.onNodeWithTag("collect-needs-details").assertIsDisplayed()
        composeRule.onNodeWithTag("collect-add-details").performClick()
        assertEquals(listOf("details:/users/u-1#payment-details"), calls)
    }

    @Test fun `everyone else is told plainly that the collector has not said how to pay`() {
        show(line(collector = "Maria", noDetails = true))
        composeRule.onNode(hasText("Maria hasn't said how to pay yet")).assertIsDisplayed()
    }

    @Test fun `a refusal says so in words`() {
        show(line(canClaim = true), failed = true)
        composeRule.onNode(hasText("That didn't work. Try again.")).assertIsDisplayed()
    }

    @Test fun `while a change is in flight the buttons are shut`() {
        show(line(canClaim = true), busy = true)
        composeRule.onNodeWithTag("collect-claim").assertIsNotEnabled()
    }

    @Test fun `while a change is in flight the picker cannot be opened`() {
        show(line(canChoose = true), busy = true)
        composeRule.onNodeWithTag("collect-choose").assertIsNotEnabled()
    }

    @Test fun `what the viewer just did is said once, politely, by a live region`() {
        show(line(collector = "Ana", mine = true), said = "You're collecting for the next game")
        composeRule.onNodeWithTag("collect-announcement").assertContentDescriptionEquals("You're collecting for the next game")
    }
}
