package dev.convocados.wear.ui.screen.recap

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertExists
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import dev.convocados.wear.ui.ROUND_BEZEL_INSET
import dev.convocados.wear.ui.assertCornersInsideBezel
import dev.convocados.wear.ui.assertFillsDisplay
import dev.convocados.wear.ui.displayWidth
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The recap is a new Wear surface, so it must hold on both shapes — and on the
 * 227dp round watch where a wider control silently crosses the bezel.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RecapScreenRoundSafeTest {

    @get:Rule
    val rule = createComposeRule()

    private val state = RecapUiState(
        hasFinalScore = true,
        isLoading = false,
        teamOneName = "Northside",
        teamTwoName = "Riverside",
        scoreOne = 5,
        scoreTwo = 3,
        seasonLine = "Spring: +3 RP \u00b7 Gold \u00b7 #2",
    )

    private val scoreText = "Northside 5\u20133 Riverside"
    private val shareText = "Share result"

    private fun render(s: RecapUiState = state, unavailable: Boolean = false) {
        rule.setContent {
            ConvocadosWearTheme {
                RecapContent(state = s, shareUnavailable = unavailable)
            }
        }
        rule.waitForIdle()
    }

    private fun bezelInset() = with(rule.density) { ROUND_BEZEL_INSET.toPx() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `round recap keeps the score and share action inside the bezel`() {
        render()
        val display = rule.onRoot().fetchSemanticsNode().boundsInRoot
        val score = rule.onNode(hasText(scoreText)).fetchSemanticsNode().boundsInRoot
        assertCornersInsideBezel(
            "score", score, display, bezelInset(),
            "a round recap must not paint into the cut corners",
        )
        val share = rule.onNode(hasText(shareText) and hasClickAction()).fetchSemanticsNode().boundsInRoot
        assertCornersInsideBezel(
            "share", share, display, bezelInset(),
            "the share action must stay inside the round bezel",
        )
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp")
    fun `square recap still fills the display width`() {
        render()
        val score = rule.onNode(hasText(scoreText)).fetchSemanticsNode().boundsInRoot
        assertFillsDisplay("score", score, displayWidth(rule))
    }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun `small round recap keeps the score and share action inside the bezel`() {
        render()
        val display = rule.onRoot().fetchSemanticsNode().boundsInRoot
        val score = rule.onNode(hasText(scoreText)).fetchSemanticsNode().boundsInRoot
        assertCornersInsideBezel(
            "score", score, display, bezelInset(),
            "a 227dp recap must not paint into the cut corners",
        )
        val share = rule.onNode(hasText(shareText) and hasClickAction()).fetchSemanticsNode().boundsInRoot
        assertCornersInsideBezel(
            "share", share, display, bezelInset(),
            "the share action must stay inside the small-round bezel",
        )
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `no share action is offered without a final score`() {
        render(state.copy(hasFinalScore = false, scoreOne = null, scoreTwo = null))
        rule.onNode(hasText(shareText)).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `a missing share target is explained instead of a dead tap`() {
        render(unavailable = true)
        rule.onNode(hasText("No app can share \u2014 nothing sent")).assertExists()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `the season payout line is not clipped on a round face`() {
        render()
        val node = rule.onNode(hasText("Spring: +3 RP \u00b7 Gold \u00b7 #2")).fetchSemanticsNode()
        val results = mutableListOf<TextLayoutResult>()
        node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(results)
        val layout = results.firstOrNull() ?: throw AssertionError("season line carries no text layout")
        assertFalse("season line is clipped", layout.hasVisualOverflow)
    }
}
