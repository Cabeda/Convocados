package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.ui.screen.event.story.PlayAgain
import dev.convocados.ui.screen.event.story.PlayAgainView
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** "Play again?" on the JVM: who is offered what, and what the buttons do. Device behaviour is not covered here. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h800dp")
class PlayAgainUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun show(
        view: PlayAgainView = PlayAgainView.Manage,
        busy: Boolean = false,
        error: String? = null,
        dark: Boolean = false,
        onWeekly: () -> Unit = {},
        onPlan: () -> Unit = {},
        onDismiss: () -> Unit = {},
    ) = composeRule.setContent {
        ConvocadosTheme(themeMode = if (dark) ThemeMode.Dark else ThemeMode.Light) {
            Surface { Column(Modifier.padding(16.dp)) { PlayAgain(view, busy, error, onWeekly, onPlan, onDismiss) } }
        }
    }

    @Test fun `a manager sees the question and both ways to play again`() {
        show()
        composeRule.onNode(hasText("Play again?")).assertIsDisplayed()
        composeRule.onNode(hasText("Make this a weekly game, or plan one more.")).assertIsDisplayed()
        composeRule.onNodeWithTag("play-again-weekly").assertIsDisplayed().assertIsEnabled()
        composeRule.onNodeWithTag("play-again-plan").assertIsDisplayed()
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_play_again_manage_light.png")
    }

    @Test fun `the two buttons do what they say`() {
        val calls = mutableListOf<String>()
        show(onWeekly = { calls += "weekly" }, onPlan = { calls += "plan" })
        composeRule.onNodeWithTag("play-again-weekly").performClick()
        composeRule.onNodeWithTag("play-again-plan").performClick()
        assertEquals(listOf("weekly", "plan"), calls)
    }

    @Test fun `while it is saving the weekly button is shut, so a second tap does nothing`() {
        show(busy = true)
        composeRule.onNodeWithTag("play-again-weekly").assertIsNotEnabled()
    }

    @Test fun `a refusal is said in words and can be dismissed`() {
        var dismissed = false
        show(error = "Couldn't make it weekly. Try again.", onDismiss = { dismissed = true })
        composeRule.onNode(hasText("Couldn't make it weekly. Try again.")).assertIsDisplayed()
        composeRule.onNodeWithTag("play-again-error-dismiss").performClick()
        assertEquals(true, dismissed)
        composeRule.onNodeWithTag("play-again-weekly").assertIsEnabled()
    }

    @Test fun `everyone else is told who to ask and gets no buttons`() {
        show(view = PlayAgainView.Ask("Sam"), dark = true)
        composeRule.onNode(hasText("Ask Sam to plan the next one.")).assertIsDisplayed()
        composeRule.onAllNodesWithTag("play-again-weekly").assertCountEquals(0)
        composeRule.onAllNodesWithTag("play-again-plan").assertCountEquals(0)
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_play_again_ask_dark.png")
    }

    @Test fun `with nobody to name it says to ask the organizer`() {
        show(view = PlayAgainView.Ask(null))
        composeRule.onNode(hasText("Ask the organizer to plan the next one.")).assertIsDisplayed()
    }

    @Test fun `no error row without an error`() {
        show()
        composeRule.onAllNodesWithTag("play-again-error").assertCountEquals(0)
    }
}
