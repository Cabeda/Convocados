package dev.convocados.wear.ui.screen.recap

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNode
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollToNode
import dev.convocados.wear.ui.RoundListContentReferenceRow
import dev.convocados.wear.ui.assertFillsDisplay
import dev.convocados.wear.ui.assertNotLineLimited
import dev.convocados.wear.ui.assertRowInsideBezel
import dev.convocados.wear.ui.boundsOf
import dev.convocados.wear.ui.displayWidth
import dev.convocados.wear.ui.screenList
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The recap is a new screen, so it proves the round/square/small-round
 * geometry the watch standards require: the score, its season/sets lines and
 * the Share result row wrap inside the bezel-safe band on round displays
 * (390dp and the 227dp small round where controls clip first) and keep
 * filling the display on square ones, where the inset is a no-op.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RecapScreenRoundSafeTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val finishedState = RecapUiState(
        eventId = "event-1",
        isLoading = false,
        teamOneName = LONG_TEAM_ONE,
        teamTwoName = LONG_TEAM_TWO,
        scoreLine = SCORE_LINE,
        scoreOne = 5,
        scoreTwo = 3,
        hasFinalScore = true,
        seasonLine = SEASON_LINE,
        shareText = "$SCORE_LINE\n$SEASON_LINE\nhttps://x.dev/events/event-1",
    )

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `round score season and share rows stay inside the bezel`() {
        setContent(finishedState)

        assertRowInsideBezel(composeRule, "score line", boundsOf(composeRule, "score line", hasText(SCORE_LINE)))
        assertRowInsideBezel(composeRule, "season line", boundsOf(composeRule, "season line", hasText(SEASON_LINE)))
        assertRowInsideBezel(composeRule, "share result", boundsOf(composeRule, "share result", hasText(SHARE_RESULT)))
    }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun `small round score and share rows stay inside the bezel`() {
        setContent(finishedState)

        assertRowInsideBezel(composeRule, "score line", boundsOf(composeRule, "score line", hasText(SCORE_LINE)))
        assertRowInsideBezel(composeRule, "share result", boundsOf(composeRule, "share result", hasText(SHARE_RESULT)))
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun `square share row keeps filling the display`() {
        // The share chip is the merged clickable row, so its bounds are the
        // chip's: on square the round inset must stay a no-op and the row
        // keeps the full list width (the score chip is the same WearListChip
        // geometry, proven on round above).
        setContent(finishedState)

        val width = displayWidth(composeRule)
        assertFillsDisplay("share result", boundsOf(composeRule, "share result", hasText(SHARE_RESULT)), width)
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `round score and share keep their full line budget`() {
        setContent(finishedState)

        assertNotLineLimited(composeRule, "score line", hasText(SCORE_LINE))
        assertNotLineLimited(composeRule, "share result", hasText(SHARE_RESULT))
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `without a final score there is no share row, only the reason`() {
        setContent(
            finishedState.copy(
                scoreOne = null,
                scoreTwo = null,
                hasFinalScore = false,
                seasonLine = null,
                shareText = null,
                scoreLine = NO_SCORE_LINE,
            ),
        )

        composeRule.onNodeWithText(SHARE_RESULT).assertDoesNotExist()
        composeRule.onNode(screenList()).performScrollToNode(hasText(NO_SCORE))
        composeRule.onNodeWithText(NO_SCORE).assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `an unavailable share target is reported on the recap, not a dead tap`() {
        setContent(finishedState.copy(shareUnavailable = true))

        composeRule.onNode(screenList()).performScrollToNode(hasText(SHARE_UNAVAILABLE))
        composeRule.onNodeWithText(SHARE_UNAVAILABLE).assertIsDisplayed()
        assertRowInsideBezel(
            composeRule,
            "share unavailable",
            boundsOf(composeRule, "share unavailable", hasText(SHARE_UNAVAILABLE)),
        )
    }

    // ── helpers ──────────────────────────────────────────────────────────

    private fun setContent(state: RecapUiState) {
        composeRule.setContent {
            ConvocadosWearTheme {
                Column(Modifier.fillMaxSize()) {
                    Box(Modifier.weight(1f)) {
                        RecapContent(state = state)
                    }
                    // The recap list uses `roundListContentPadding`, so its
                    // ceiling is the band that skeleton produces.
                    Box(Modifier.weight(1f)) { RoundListContentReferenceRow() }
                }
            }
        }
        composeRule.waitForIdle()
    }

    private companion object {
        const val LONG_TEAM_ONE = "Real Sporting Clube de Braga"
        const val LONG_TEAM_TWO = "Futebol Clube do Porto Alegre"
        const val SCORE_LINE = "Real Sporting Clube de Braga 5\u20133 Futebol Clube do Porto Alegre"
        const val SEASON_LINE = "Spring Season: +3 RP \u00b7 Gold \u00b7 #2"
        const val NO_SCORE_LINE = "Real Sporting Clube de Braga \u2013\u2013\u2013 Futebol Clube do Porto Alegre"
        const val SHARE_RESULT = "Share result"
        const val NO_SCORE = "No score yet"
        const val SHARE_UNAVAILABLE = "No app available to share this result"
    }
}
