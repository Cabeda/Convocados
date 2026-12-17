package dev.convocados.ui.screen.event

import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertExists
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.KnowPlayerNext
import dev.convocados.ui.theme.ConvocadosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The participant card is the web `KnowPlayerCard` on `:app`: it shows the
 * shared deck and its title/hint for a pending pair, and a short acknowledgement
 * once a non-skip answer finishes. Signed-out/ineligible/ratings-off viewers are
 * hidden by the caller (no pair), so no card — and no raw rating — is rendered.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "en-rUS-w360dp-h800dp")
class KnowPlayerParticipantCardTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val pair = KnowPlayerNext(
        done = false, candidateName = "Jay", anchorName = "Carol",
        informativeVotes = 1, votesNeeded = 5,
    )

    @Test
    fun `a pending pair shows the deck and forwards answers`() {
        val answers = mutableListOf<String>()
        composeRule.setContent {
            ConvocadosTheme {
                KnowPlayerParticipantCard(
                    next = pair,
                    busy = false,
                    doneAcknowledged = false,
                    onAnswer = { answers += it },
                    onDismissDone = {},
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("know_player_swipe_card").assertExists()
        composeRule.onNodeWithText("Know Jay? Let's rank them").assertExists()
        composeRule.onNodeWithText("Don't know").performClick()
        assertEquals(listOf("skip"), answers)
    }

    @Test
    fun `the acknowledgement replaces the deck and can be dismissed`() {
        var dismissed = false
        composeRule.setContent {
            ConvocadosTheme {
                KnowPlayerParticipantCard(
                    next = pair,
                    busy = false,
                    doneAcknowledged = true,
                    onAnswer = {},
                    onDismissDone = { dismissed = true },
                )
            }
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("know_player_swipe_card").assertDoesNotExist()
        composeRule.onNodeWithText("Done — thanks! Teams just got fairer.").assertExists()
        composeRule.onNodeWithText("Continue").performClick()
        assertEquals(true, dismissed)
    }
}
