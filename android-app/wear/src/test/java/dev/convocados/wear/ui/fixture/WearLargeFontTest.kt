package dev.convocados.wear.ui.fixture

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.TextUnit
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.MaterialTheme
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.wear.ui.screen.quick.QuickScoreContent
import dev.convocados.wear.ui.screen.score.ScoreFixtureContent
import dev.convocados.wear.ui.screen.score.ScoreUiState
import dev.convocados.wear.ui.screen.score.TennisActionLabel
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Renders the screens with a second text line at a 2x font scale — the setting
 * Play's large-font sweep uses. The captures show what a reviewer sees; the
 * status/clock assertion guards the overlap that shipped.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WearLargeFontTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesRound() = shot2x("round_games_2x") { games() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun historyRound() = shot2x("round_history_2x") { history() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun liveScoreRound() {
        shot2x("round_live_score_2x") { liveScore() }
        assertStatusAboveClock(expectedStatus = "Will sync")
    }

    // The strictest bezel: the offline status sits just above the clock.
    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun liveScoreSmallRound() {
        shot2x("small_round_live_score_2x") { liveScore() }
        assertStatusAboveClock(expectedStatus = "Will sync")
    }

    // The longer of the two statuses: it is the one that used to run widest.
    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun liveScoreSignInSmallRound() {
        shot2x("small_round_live_score_sign_in_2x") {
            liveScore(WearFixtures.liveScore.copy(signInRequired = true))
        }
        assertStatusAboveClock(expectedStatus = "Sign in again")
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun liveScoreSquare() {
        shot2x("square_live_score_2x") { liveScore() }
        assertStatusAboveClock(expectedStatus = "Will sync")
    }

    // A large round display carries the full sentence on one line.
    @Test
    @Config(qualifiers = "w454dp-h454dp-round")
    fun liveScoreLargeRound() {
        shot2x("large_round_live_score_2x") { liveScore() }
        assertStatusAboveClock(expectedStatus = "Will sync")
    }

    // A 227dp round display has no room for the full tennis screen at 2x: the
    // tiles need about 132dp and the display leaves about 77dp. The screen
    // gives up everything but the score and the clock (#1463): the offline
    // status joins the clock band, the header and both action rows are not
    // drawn, and the Finish moves to the top button the football screen
    // already uses there. With no row left the sharing gestures take over.
    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun tennisSmallRound() {
        shot2x("small_round_tennis_2x") { tennis() }
        assertStatusAboveClock(expectedStatus = "Will sync")
        for (label in listOf("Set 2", "Next", "Tie", "Teams")) assertNoText(label)
        // The clock never ends the game (#1360), so the Finish stays reachable
        // even where both rows are gone.
        assertText("Finish")
        // The band and the top button are overlays: neither may reach the
        // score, the only thing this screen is for.
        assertScoreClearOfChrome()
    }

    /** The gestures are the only way to reach the actions at 227dp/2x. */
    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun tennisSmallRoundSwipes() {
        val calls = mutableListOf<String>()
        render2x {
            tennis(
                onNextSet = { calls += "next" },
                onToggleTiebreak = { calls += "tiebreak" },
                onTeams = { calls += "teams" },
                onUndo = { calls += "undo" },
            )
        }
        composeRule.onRoot().performTouchInput { swipeLeft() }
        composeRule.onRoot().performTouchInput { swipeRight() }
        composeRule.onRoot().performTouchInput { swipeUp() }
        composeRule.onRoot().performTouchInput { swipeDown() }
        assertEquals(listOf("next", "tiebreak", "teams", "undo"), calls)
    }

    /** The quick editor's compact layout: horizontal swipes carry Next/Tie. */
    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun quickTennisSmallRoundSwipes() {
        val calls = mutableListOf<String>()
        render2x {
            QuickScoreContent(
                state = WearFixtures.quickTennis,
                nowOverride = WearFixtures.now,
                onIncrementOne = { calls += "inc1" },
                onIncrementTwo = { calls += "inc2" },
                onDecrementOne = { calls += "dec1" },
                onDecrementTwo = { calls += "dec2" },
                onNextSet = { calls += "next" },
                onToggleTiebreak = { calls += "tiebreak" },
                onEnd = { calls += "end" },
                onSave = { calls += "save" },
            )
        }
        // The compact layout the swipes supplement: the Next/Tie buttons stay
        // visible (short labels at this size) and the End/Save hint pill is
        // visible above the tiles. All four actions also exist as TalkBack
        // custom actions (End/Save have no buttons) — proven below by
        // performing them from the merged tree, the tree TalkBack traverses.
        assertText("Next")
        assertText("Tie")
        assertText("↑ End · ↓ Save")
        composeRule.onRoot().performTouchInput { swipeLeft() }
        composeRule.onRoot().performTouchInput { swipeRight() }
        assertEquals(listOf("next", "tiebreak"), calls)
        performMergedCustomActions("Next set", "Tiebreak", "End game", "Save game")
        assertEquals(listOf("next", "tiebreak", "next", "tiebreak", "end", "save"), calls)
    }

    /**
     * The live tennis editor at 227dp/2x drops both action rows: Next/Tie/
     * Teams/Undo are swipes for a sighted player and must be performable
     * TalkBack custom actions from the merged tree for everyone else.
     */
    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun tennisSmallRoundCustomActions() {
        val calls = mutableListOf<String>()
        render2x {
            tennis(
                onNextSet = { calls += "next" },
                onToggleTiebreak = { calls += "tiebreak" },
                onTeams = { calls += "teams" },
                onUndo = { calls += "undo" },
            )
        }
        performMergedCustomActions("Next set", "Tiebreak", "Teams", "Undo")
        assertEquals(listOf("next", "tiebreak", "teams", "undo"), calls)
    }

    /**
     * Outside compact the quick tennis editor draws Next/Tie buttons, but
     * End/Save have no buttons at any size or font scale — only swipes when
     * a TalkBack player cannot swipe. Their custom actions are unconditional.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun quickTennisCustomActionsOutsideCompact() {
        val calls = mutableListOf<String>()
        render1x {
            QuickScoreContent(
                state = WearFixtures.quickTennis,
                nowOverride = WearFixtures.now,
                onIncrementOne = {},
                onIncrementTwo = {},
                onDecrementOne = {},
                onDecrementTwo = {},
                onNextSet = { calls += "next" },
                onToggleTiebreak = { calls += "tiebreak" },
                onEnd = { calls += "end" },
                onSave = { calls += "save" },
            )
        }
        performMergedCustomActions("End game", "Save game")
        assertEquals(listOf("end", "save"), calls)
    }

    /**
     * The non-structured quick editor is the other End/Save path: two plain
     * score tiles and the same parent-box swipes, with no editor Column to
     * carry custom actions. It exposes End/Save the same way.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun quickStandardCustomActions() {
        val calls = mutableListOf<String>()
        render1x {
            QuickScoreContent(
                state = WearFixtures.quickScore,
                nowOverride = WearFixtures.now,
                onIncrementOne = {},
                onIncrementTwo = {},
                onDecrementOne = {},
                onDecrementTwo = {},
                onNextSet = { calls += "next" },
                onToggleTiebreak = { calls += "tiebreak" },
                onEnd = { calls += "end" },
                onSave = { calls += "save" },
            )
        }
        performMergedCustomActions("End game", "Save game")
        assertEquals(listOf("end", "save"), calls)
    }

    /**
     * The live football editor: Teams (swipe up) and Undo (swipe down) are
     * swipe-only at every size, with only the Finish button on screen. Both
     * are TalkBack custom actions from the merged tree.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun liveFootballCustomActions() {
        val calls = mutableListOf<String>()
        render1x {
            liveScore(
                onTeams = { calls += "teams" },
                onUndo = { calls += "undo" },
            )
        }
        performMergedCustomActions("Teams", "Undo")
        assertEquals(listOf("teams", "undo"), calls)
    }

    /**
     * A small round display's tight tennis label takes its short form at any
     * font scale, but the step below labelSmall is only forced at a large
     * font scale (~47dp of half-row width at 2x). At 1x the short form is
     * complete at labelSmall, so it stays there.
     */
    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun tennisActionLabelAtLabelSmallAtDefaultFont() {
        var labelSmallFontSize: TextUnit? = null
        render1x {
            labelSmallFontSize = MaterialTheme.typography.labelSmall.fontSize
            Button(onClick = {}) {
                TennisActionLabel(text = "Next set", short = "Next")
            }
        }
        assertEquals(labelSmallFontSize, renderedTextFontSize("Next"))
    }

    /** The same label at 2x keeps the step down below labelSmall. */
    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun tennisActionLabelStepsDownAtLargeFont() {
        var labelSmallFontSize: TextUnit? = null
        render2x {
            labelSmallFontSize = MaterialTheme.typography.labelSmall.fontSize
            Button(onClick = {}) {
                TennisActionLabel(text = "Next set", short = "Next")
            }
        }
        assertEquals(labelSmallFontSize!! * 0.8f, renderedTextFontSize("Next"))
    }

    /** The smallest display the app ships on keeps the full screen at 2x. */
    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun tennisSmallestSupportedRoundKeepsFullScreen() {
        render2x { tennis() }
        assertText("Set 2")
        assertText("Teams")
        assertText("End")
    }

    // The smallest display the app ships on: the score and every action label
    // must be readable at 2x.
    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun tennisSmallestSupportedRound() {
        shot2x("smallest_round_tennis_2x") { tennis() }
        for (score in listOf("40", "30")) {
            assertNotNull(
                "score $score not rendered",
                composeRule.onAllNodes(
                    hasContentDescription(score),
                    useUnmergedTree = true,
                ).fetchSemanticsNodes().firstOrNull(),
            )
        }
        for (label in listOf("Next", "Tie", "Teams", "End")) {
            assertNotNull(
                "action label $label not rendered",
                composeRule.onAllNodes(
                    hasText(label),
                    useUnmergedTree = true,
                ).fetchSemanticsNodes().firstOrNull(),
            )
        }
    }

    // The quick-game tennis editor has its own header and its own action row,
    // so it carries the same defect class: the labels wrapped and the header
    // ran outside the bezel.
    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun quickTennisSmallestSupportedRound() {
        shot2x("smallest_round_quick_tennis_2x") { quickTennis() }
        for (label in listOf("Next", "Tie")) {
            assertNotNull(
                "quick action label $label not rendered",
                composeRule.onAllNodes(
                    hasText(label),
                    useUnmergedTree = true,
                ).fetchSemanticsNodes().firstOrNull(),
            )
        }
    }

    // The square leg: a square display has the room for the full labels, so
    // the short forms are a round-only concession.
    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun tennisSquare() {
        shot2x("square_tennis_2x") { tennis() }
        for (label in listOf("Next set", "Tiebreak")) {
            assertNotNull(
                "action label $label not rendered",
                composeRule.onAllNodes(
                    hasText(label),
                    useUnmergedTree = true,
                ).fetchSemanticsNodes().firstOrNull(),
            )
        }
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun quickTennisSquare() {
        shot2x("square_quick_tennis_2x") { quickTennis() }
        for (label in listOf("Next set", "Tiebreak")) {
            assertNotNull(
                "quick action label $label not rendered",
                composeRule.onAllNodes(
                    hasText(label),
                    useUnmergedTree = true,
                ).fetchSemanticsNodes().firstOrNull(),
            )
        }
    }

    @Composable
    private fun quickTennis(
        onNextSet: () -> Unit = {},
        onToggleTiebreak: () -> Unit = {},
    ) = QuickScoreContent(
        state = WearFixtures.quickTennis,
        nowOverride = WearFixtures.now,
        onIncrementOne = {},
        onIncrementTwo = {},
        onDecrementOne = {},
        onDecrementTwo = {},
        onNextSet = onNextSet,
        onToggleTiebreak = onToggleTiebreak,
    )

    private fun render1x(content: @Composable () -> Unit) {
        composeRule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, 1f)) {
                ConvocadosWearTheme(content = content)
            }
        }
    }

    private fun render2x(content: @Composable () -> Unit) {
        composeRule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, 2f)) {
                ConvocadosWearTheme(content = content)
            }
        }
    }

    private fun shot2x(name: String, content: @Composable () -> Unit) {
        render2x(content)
        composeRule.onRoot().captureRoboImage("src/test/screenshots/shapes/$name.png")
    }

    /** Proves the 227dp/2x concession did not leak into the full screen. */
    private fun assertText(label: String) {
        assertNotNull(
            "\"$label\" not rendered",
            composeRule.onAllNodes(hasText(label), useUnmergedTree = true)
                .fetchSemanticsNodes().firstOrNull(),
        )
    }

    /**
     * Performs each labelled custom action from the *merged* tree — the tree
     * TalkBack traverses — and proves its callback fired. Scanning the
     * unmerged tree for labels (the old assertion) passed for nodes no
     * screen reader can land on; a label missing from the merged tree, or
     * an action reporting failure, fails here.
     */
    private fun performMergedCustomActions(vararg labels: String) {
        val actions = composeRule.onAllNodes(
            SemanticsMatcher("any node") { true },
        ).fetchSemanticsNodes()
            .flatMap { node ->
                node.config.mapNotNull { it.value as? List<*> }
                    .flatten()
                    .filterIsInstance<CustomAccessibilityAction>()
            }
        for (label in labels) {
            val action = actions.firstOrNull { it.label == label }
            assertNotNull(
                "custom action \"$label\" not exposed in the merged tree " +
                    "(found ${actions.map { it.label }})",
                action,
            )
            assertTrue(
                "custom action \"$label\" reported failure",
                action!!.action(),
            )
        }
    }

    /** The font size the rendered [text] node was laid out with. */
    private fun renderedTextFontSize(text: String): TextUnit {
        val node = composeRule.onAllNodes(hasText(text), useUnmergedTree = true)
            .fetchSemanticsNodes().firstOrNull()
        assertNotNull("\"$text\" not rendered", node)
        val results = mutableListOf<TextLayoutResult>()
        node!!.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(results)
        assertTrue("\"$text\" has no text layout result", results.isNotEmpty())
        return results.first().layoutInput.style.fontSize
    }

    private fun assertNoText(label: String) {
        assertTrue(
            "\"$label\" is drawn where the score needs the room",
            composeRule.onAllNodes(hasText(label), useUnmergedTree = true)
                .fetchSemanticsNodes().isEmpty(),
        )
    }

    /**
     * The clock band and the top Finish are overlays on full-bleed tiles, so
     * on a short display they can reach the score. They must not (#1463).
     */
    private fun assertScoreClearOfChrome() {
        val score = composeRule.onAllNodes(hasContentDescription("40"), useUnmergedTree = true)
            .fetchSemanticsNodes().firstOrNull()
        assertNotNull("score not rendered", score)
        val status = composeRule.onAllNodes(hasText("Will sync"), useUnmergedTree = true)
            .fetchSemanticsNodes().firstOrNull()
        assertNotNull("offline status not rendered", status)
        val finish = composeRule.onAllNodes(hasText("Finish"))
            .fetchSemanticsNodes().firstOrNull()
        assertNotNull("Finish not rendered", finish)
        assertTrue(
            "score ${score!!.boundsInRoot} runs into the bottom band ${status!!.boundsInRoot}",
            score.boundsInRoot.bottom <= status.boundsInRoot.top + 1f,
        )
        assertTrue(
            "score ${score.boundsInRoot} runs under the Finish ${finish!!.boundsInRoot}",
            score.boundsInRoot.top >= finish.boundsInRoot.bottom - 1f,
        )
    }

    /**
     * Both the offline status and the clock are anchored to the bottom, so a
     * large font scale used to draw the status over the clock. Matching the
     * text exactly also proves the compact form — not the full sentence that
     * happens to fit — is what rendered.
     */
    private fun assertStatusAboveClock(expectedStatus: String) {
        val status = composeRule.onAllNodes(
            hasText(expectedStatus),
            useUnmergedTree = true,
        ).fetchSemanticsNodes().firstOrNull()
        assertNotNull("\"$expectedStatus\" not rendered", status)
        val clock = composeRule.onAllNodes(
            SemanticsMatcher("clock text") { node ->
                node.config.getOrNull(SemanticsProperties.Text)
                    ?.any { Regex("""\d+:\d{2}""").matches(it.text) } == true
            },
            useUnmergedTree = true,
        ).fetchSemanticsNodes().firstOrNull()
        assertNotNull("clock not rendered", clock)
        assertTrue(
            "offline status ${status!!.boundsInRoot} overlaps clock ${clock!!.boundsInRoot}",
            status.boundsInRoot.bottom <= clock.boundsInRoot.top + 1f,
        )
    }

    @Composable
    private fun games() = WearGamesFixtureContent(
        games = WearFixtures.games,
        pendingSyncCount = 1,
        now = WearFixtures.now,
    )

    @Composable
    private fun history() =
        WearHistoryFixtureContent(WearFixtures.history, now = WearFixtures.now)

    @Composable
    private fun liveScore(
        state: ScoreUiState = WearFixtures.liveScore,
        onTeams: () -> Unit = {},
        onUndo: () -> Unit = {},
    ) =
        ScoreFixtureContent(
            state = state,
            now = WearFixtures.now,
            onIncrementOne = {},
            onIncrementTwo = {},
            onDecrementOne = {},
            onDecrementTwo = {},
            onTeams = onTeams,
            onUndo = onUndo,
        )

    @Composable
    private fun tennis(
        onNextSet: () -> Unit = {},
        onToggleTiebreak: () -> Unit = {},
        onTeams: () -> Unit = {},
        onUndo: () -> Unit = {},
    ) = ScoreFixtureContent(
        state = WearFixtures.tennisScore,
        now = WearFixtures.now,
        onIncrementOne = {},
        onIncrementTwo = {},
        onDecrementOne = {},
        onDecrementTwo = {},
        onNextSet = onNextSet,
        onToggleTiebreak = onToggleTiebreak,
        onTeams = onTeams,
        onUndo = onUndo,
    )
}
