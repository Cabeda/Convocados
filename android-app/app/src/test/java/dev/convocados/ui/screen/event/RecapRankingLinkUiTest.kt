package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.ui.screen.event.story.LastGameRecap
import dev.convocados.ui.screen.event.story.LastGameRecapState
import dev.convocados.ui.screen.event.story.RecapLink
import dev.convocados.ui.screen.event.story.RecapRole
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The Ranking row under the recap renders whatever target [EventRecap] resolved, and nothing when it resolved none. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h900dp")
class RecapRankingLinkUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val state = LastGameRecapState(
        teamOneName = "Team 1", teamTwoName = "Team 2", scoreOne = 5, scoreTwo = 3, dateLabel = "Tue 10 Mar",
        summary = "You won", stripOutcome = "You won", role = RecapRole.Played, tasks = emptyList(),
        canCollapse = false, hasCost = false, mvpWinners = emptyList(), mvpCandidates = emptyList(),
    )

    private fun show(link: RecapLink?, shareLink: RecapLink? = null) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) {
            Surface {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    LastGameRecap(
                        state = state, expanded = true, onToggle = {}, formatMoney = { "€%.2f".format(it) },
                        onSaveScore = { _, _ -> }, onVote = {}, onPaid = {}, onOpenPayments = {},
                        rankingLink = link, shareLink = shareLink, onOpenHistory = {},
                    )
                }
            }
        }
    }

    @Test fun `the resolved Season target is the row that renders`() {
        var opened = false
        show(RecapLink("Season") { opened = true })
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Season").assertIsDisplayed().performClick()
        assertTrue(opened)
    }

    @Test fun `no target means no Ranking row`() {
        show(null)
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Ranking").assertDoesNotExist()
    }

    @Test fun `a scored game outside any season still offers Share result in the links row`() {
        var shared = false
        show(null, shareLink = RecapLink("Share result") { shared = true })
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Share result").assertIsDisplayed().performClick()
        assertTrue(shared)
    }

    @Test fun `with payments and ranking present, share stays whole inside the card at phone width`() {
        // The pt combination (Pagamentos + Classificação + Partilhar resultado)
        // needs ~500dp in one row against ~366dp: the links row must wrap.
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                Surface {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        LastGameRecap(
                            state = state.copy(hasCost = true), expanded = true, onToggle = {},
                            formatMoney = { "€%.2f".format(it) },
                            onSaveScore = { _, _ -> }, onVote = {}, onPaid = {}, onOpenPayments = {},
                            rankingLink = RecapLink("Classificação") {}, shareLink = RecapLink("Partilhar resultado") {},
                            onOpenHistory = {},
                        )
                    }
                }
            }
        }
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        val card = composeRule.onNodeWithTag("last-game-recap").getBoundsInRoot()
        val share = composeRule.onNodeWithTag("recap_share_link").getBoundsInRoot()
        assertTrue("share right ${share.right} beyond card right ${card.right}", share.right <= card.right)
        assertTrue("share bottom ${share.bottom} beyond card bottom ${card.bottom}", share.bottom <= card.bottom)
        composeRule.onNodeWithTag("recap_share_link").assertIsDisplayed()
    }

    @Test fun `no share link means no Share result row`() {
        show(null)
        composeRule.mainClock.advanceTimeBy(1_000)
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Share result").assertDoesNotExist()
    }
}
