package dev.convocados.ui.screen.rankings

import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.test.swipeUp
import dev.convocados.data.api.KnowPlayerNext
import dev.convocados.ui.theme.ConvocadosTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The deck's gesture vocabulary (parity with web): horizontal swipes answer,
 * vertical drags never post — on web they are page scrolls, here they spring
 * back. Pins the removal of the old up="skip" / down="tie" mapping.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "en-rUS-w360dp-h800dp")
class KnowPlayerDeckTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val answered = mutableListOf<String>()

    private fun show() {
        composeRule.setContent {
            ConvocadosTheme {
                KnowPlayerDeck(
                    next = KnowPlayerNext(
                        done = false,
                        candidateName = "Jay",
                        anchorName = "Carol",
                        informativeVotes = 1,
                        votesNeeded = 5,
                    ),
                    busy = false,
                    onAnswer = { answered += it },
                )
            }
        }
        composeRule.waitForIdle()
    }

    @Test
    fun `vertical drag past the threshold posts nothing`() {
        show()
        composeRule.onNodeWithTag("know_player_swipe_card").performTouchInput { swipeUp() }
        composeRule.waitForIdle()
        assertTrue("expected no answer, got $answered", answered.isEmpty())
    }

    @Test
    fun `horizontal drag past the threshold posts the winner`() {
        show()
        composeRule.onNodeWithTag("know_player_swipe_card").performTouchInput { swipeRight() }
        composeRule.waitForIdle()
        assertEquals(listOf("candidate"), answered)
    }
}
