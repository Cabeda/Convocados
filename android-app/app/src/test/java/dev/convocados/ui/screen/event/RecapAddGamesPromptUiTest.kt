package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.ui.screen.event.story.LastGameRecap
import dev.convocados.ui.screen.event.story.LastGameRecapState
import dev.convocados.ui.screen.event.story.RecapRole
import dev.convocados.ui.screen.games.AddGamesPromptCard
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The growth prompt (#2381) inside the recap card, in the rank slot [EventRecap]
 * fills it from: shown expanded with working Add/Dismiss, gone from the collapsed
 * strip. Whether it shows at all is the pure rule in `EventStoryTest`.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h900dp")
class RecapAddGamesPromptUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val state = LastGameRecapState(
        teamOneName = "Team 1", teamTwoName = "Team 2", scoreOne = 5, scoreTwo = 3, dateLabel = "Tue 10 Mar",
        summary = "You won", stripOutcome = "You won", role = RecapRole.Played, tasks = emptyList(),
        canCollapse = false, hasCost = false, mvpWinners = emptyList(), mvpCandidates = emptyList(),
    )

    private fun show(expanded: Boolean, onAdd: () -> Unit, onDismiss: () -> Unit) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) {
            Surface {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    LastGameRecap(
                        state = state, expanded = expanded, onToggle = {}, formatMoney = { "€%.2f".format(it) },
                        onSaveScore = { _, _ -> }, onVote = {}, onPaid = {}, onOpenPayments = {},
                        rankingLink = null, onOpenHistory = {},
                        rankContent = {
                            AddGamesPromptCard(
                                onAdd = onAdd, onDismiss = onDismiss,
                                modifier = Modifier.testTag("recap-add-games-prompt"),
                            )
                        },
                    )
                }
            }
        }
    }

    @Test fun `the prompt renders in the expanded card and both actions fire`() {
        var added = false
        var dismissed = false
        show(expanded = true, onAdd = { added = true }, onDismiss = { dismissed = true })
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("recap-add-games-prompt").assertIsDisplayed()
        composeRule.onNodeWithText("Add your other games").assertIsDisplayed()
        composeRule.onNodeWithText("Add a game").assertIsDisplayed().performClick()
        assertTrue(added)
        composeRule.onNodeWithText("Dismiss").assertIsDisplayed().performClick()
        assertTrue(dismissed)
    }

    @Test fun `the prompt is not in the collapsed strip`() {
        show(expanded = false, onAdd = {}, onDismiss = {})
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("recap-add-games-prompt").assertDoesNotExist()
        composeRule.onNodeWithText("Add your other games").assertDoesNotExist()
    }
}
