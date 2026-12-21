package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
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

    private fun line(
        collector: String? = null, mine: Boolean = false, canClaim: Boolean = false, canTakeOver: Boolean = false,
        canChoose: Boolean = false, needsDetails: Boolean = false, noDetails: Boolean = false,
    ) = WhoCollectsLine.Shown(collector, mine, canClaim, canTakeOver, canChoose, needsDetails, noDetails)

    private val calls = mutableListOf<String>()
    private val failedState = mutableStateOf(false)
    private val generationState = mutableStateOf(0)

    private fun show(
        line: WhoCollectsLine.Shown, recap: Boolean = false, busy: Boolean = false, failed: Boolean = false, said: String = "",
        path: String? = null, dark: Boolean = false,
        candidates: List<PayerCandidate> = emptyList(), assignGeneration: Int = 0,
    ) {
        failedState.value = failed
        generationState.value = assignGeneration
        composeRule.setContent {
            ConvocadosTheme(themeMode = if (dark) ThemeMode.Dark else ThemeMode.Light) {
                Surface {
                    Column(Modifier.padding(16.dp)) {
                        WhoCollectsView(
                            line, recap, busy, failedState.value, said, path,
                            candidates = candidates,
                            assignGeneration = generationState.value,
                            onClaim = { calls += "claim" }, onStandDown = { calls += "standDown" },
                            onAssign = { calls += "assign:$it" },
                            onDismissError = { failedState.value = false; calls += "dismissError" },
                            onAddDetails = { calls += "details:$it" },
                        )
                    }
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

    @Test fun `the organizer's link opens the picker for the roster`() {
        show(line(canChoose = true), candidates = listOf(PayerCandidate("ep1", "Ana"), PayerCandidate("ep2", "Bruno")))
        composeRule.onNode(hasText("Choose who")).assertIsDisplayed()
        composeRule.onNodeWithTag("collect-choose").performClick()
        assertEquals(emptyList<String>(), calls)
        composeRule.onNodeWithTag("collect-choose-dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("collect-candidate-ep1").assertIsDisplayed()
        composeRule.onNodeWithTag("collect-candidate-ep2").assertIsDisplayed()
    }

    @Test fun `with a collector the organizer's link says Change`() {
        show(line(collector = "Maria", canChoose = true))
        composeRule.onNode(hasText("Change")).assertIsDisplayed()
    }

    @Test fun `someone who may not choose gets no link`() {
        show(line(collector = "Maria", canClaim = false, canTakeOver = false, canChoose = false))
        composeRule.onAllNodesWithTag("collect-choose").assertCountEquals(0)
    }

    @Test fun `Save waits for a pick, assigns it, and closes once the assignment succeeds`() {
        show(line(canChoose = true), candidates = listOf(PayerCandidate("ep1", "Ana"), PayerCandidate("ep2", "Bruno")))
        composeRule.onNodeWithTag("collect-choose").performClick()
        composeRule.onNodeWithTag("collect-choose-save").assertIsNotEnabled()

        composeRule.onNodeWithTag("collect-candidate-ep2").performClick()
        composeRule.onNodeWithTag("collect-choose-save").assertIsEnabled()
        composeRule.onNodeWithTag("collect-choose-save").performClick()
        assertEquals(listOf("assign:ep2"), calls)
        // The dialog stays until the server answers.
        composeRule.onNodeWithTag("collect-choose-dialog").assertIsDisplayed()

        generationState.value = 1
        composeRule.waitForIdle()
        composeRule.onAllNodesWithTag("collect-choose-dialog").assertCountEquals(0)
    }

    @Test fun `a refusal stays in the dialog and Cancel forgets the pick and the error`() {
        show(line(canChoose = true), failed = true, candidates = listOf(PayerCandidate("ep2", "Bruno")))
        composeRule.onNodeWithTag("collect-choose").performClick()
        composeRule.onNodeWithTag("collect-choose-error").assertIsDisplayed()
        // The error is shown once — inside the dialog, not also underneath it.
        composeRule.onAllNodesWithTag("collect-error").assertCountEquals(0)

        composeRule.onNodeWithTag("collect-candidate-ep2").performClick()
        composeRule.onNodeWithTag("collect-choose-save").performClick()
        composeRule.onNodeWithTag("collect-choose-dialog").assertIsDisplayed()
        assertEquals(listOf("assign:ep2"), calls)

        composeRule.onNodeWithTag("collect-choose-cancel").performClick()
        composeRule.onAllNodesWithTag("collect-choose-dialog").assertCountEquals(0)
        assertEquals(listOf("assign:ep2", "dismissError"), calls)

        composeRule.onNodeWithTag("collect-choose").performClick()
        composeRule.onNodeWithTag("collect-choose-save").assertIsNotEnabled()
        composeRule.onAllNodesWithTag("collect-choose-error").assertCountEquals(0)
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
        composeRule.onNodeWithText("That didn't work. Try again.").assertIsDisplayed()
    }

    @Test fun `while a change is in flight the buttons are shut`() {
        show(line(canClaim = true), busy = true)
        composeRule.onNodeWithTag("collect-claim").assertIsNotEnabled()
    }

    @Test fun `what the viewer just did is said once, politely, by a live region`() {
        show(line(collector = "Ana", mine = true), said = "You're collecting for the next game")
        composeRule.onNodeWithTag("collect-announcement").assertContentDescriptionEquals("You're collecting for the next game")
    }
}
