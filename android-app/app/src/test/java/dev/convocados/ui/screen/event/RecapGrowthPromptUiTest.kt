package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.platform.testTag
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

/** #2381: the growth card occupies the slot right after the rank movement, and its two buttons act. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h900dp")
class RecapGrowthPromptUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val state = LastGameRecapState(
        teamOneName = "Team 1", teamTwoName = "Team 2", scoreOne = 5, scoreTwo = 3, dateLabel = "Tue 10 Mar",
        summary = "You won", stripOutcome = "You won", role = RecapRole.Played, tasks = emptyList(),
        canCollapse = false, hasCost = false, mvpWinners = emptyList(), mvpCandidates = emptyList(),
    )

    @Test
    fun `the growth slot sits below the rank movement and both actions fire`() {
        var added = false
        var dismissed = false
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                Surface {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        LastGameRecap(
                            state = state, expanded = true, onToggle = {}, formatMoney = { "€%.2f".format(it) },
                            onSaveScore = { _, _ -> }, onVote = {}, onPaid = {}, onOpenPayments = {},
                            rankingLink = null, onOpenHistory = {},
                            rankContent = { Text("Rank moved", modifier = Modifier.testTag("recap_rank_slot")) },
                            growthContent = {
                                AddGamesPromptCard(onAdd = { added = true }, onDismiss = { dismissed = true })
                            },
                        )
                    }
                }
            }
        }
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()

        val rank = composeRule.onNodeWithTag("recap_rank_slot").getBoundsInRoot()
        val prompt = composeRule.onNodeWithText("Add your other games").getBoundsInRoot()
        assertTrue("growth prompt must sit below the rank movement", prompt.top >= rank.bottom)

        composeRule.onNodeWithText("Add a game").performClick()
        composeRule.onNodeWithText("Dismiss").performClick()
        composeRule.runOnIdle {
            assertTrue(added)
            assertTrue(dismissed)
        }
    }
}
