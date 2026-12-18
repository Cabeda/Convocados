package dev.convocados.wear.ui.fixture

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.wear.data.api.MvpParticipant
import dev.convocados.wear.data.api.MvpResponse
import dev.convocados.wear.data.local.entity.WearPlayerEntity
import dev.convocados.wear.ui.screen.auth.AuthScreen
import dev.convocados.wear.ui.screen.auth.AuthUiState
import dev.convocados.wear.ui.screen.auth.AuthViewModel
import dev.convocados.wear.ui.screen.games.GamesScreen
import dev.convocados.wear.ui.screen.games.GamesUiState
import dev.convocados.wear.ui.screen.games.GamesViewModel
import dev.convocados.wear.ui.screen.history.HistoryRow
import dev.convocados.wear.ui.screen.history.HistoryScreen
import dev.convocados.wear.ui.screen.history.HistoryUiState
import dev.convocados.wear.ui.screen.history.HistoryViewModel
import dev.convocados.wear.ui.screen.mvp.MvpVotingScreen
import dev.convocados.wear.ui.screen.mvp.MvpVotingUiState
import dev.convocados.wear.ui.screen.mvp.MvpVotingViewModel
import dev.convocados.wear.ui.screen.quick.QuickScoreContent
import dev.convocados.wear.ui.screen.quick.QuickSetupScreen
import dev.convocados.wear.ui.screen.quick.SaveQuickGameContent
import dev.convocados.wear.ui.screen.score.ScoreFixtureContent
import dev.convocados.wear.ui.screen.score.TennisActionLabel
import dev.convocados.wear.ui.screen.settings.GameSettingsUiState
import dev.convocados.wear.ui.screen.settings.GameSettingsViewModel
import dev.convocados.wear.ui.screen.teams.AddPlayerContent
import dev.convocados.wear.ui.screen.teams.AddPlayerUiState
import dev.convocados.wear.data.api.KnownPlayer
import dev.convocados.wear.ui.screen.teams.TeamsScreen
import dev.convocados.wear.ui.screen.teams.TeamsUiState
import dev.convocados.wear.ui.screen.teams.TeamsViewModel
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The Play font-size sweep, as a gate.
 *
 * Play rejected the Wear app twice for text cut off at the default and at
 * large font sizes — on controls included. The screens it could not see were
 * the ones with no fixture at all (Teams, Auth, MVP), and bounds the reviewer
 * could see were overlays painting over each other (offline status under the
 * clock). This sweep renders every screen at fontScale 1.0 and 2.0 on the
 * 227dp stress case, the 320dp shipping minimum and a square display. Round
 * captures at 390dp cover screens whose existing images used replica content
 * or were absent. The sweep asserts these visual invariants:
 *
 * 1. No text node lies (even partly) outside the display horizontally.
 *    Vertically only fixed (non-scroll) screens are held to it — on a list a
 *    row below the fold is not cut off, it is scrolled to.
 * 2. No two text nodes overlap. An overlay (clock pill, hint pill, Finish)
 *    drawn over another text is a cut-off text, even when both bounds are
 *    on-screen. Overlapping is judged on layout bounds; glyph overflow past
 *    a tight line height is what the goldens are for — open the PNGs. That
 *    residue (glyphs painting past layout bounds into neighbouring chrome)
 *    has no mechanical oracle here and stays a review step, by design.
 * 3. No text has visual overflow (ellipsised or clipped inside its
 *    container), except the deliberate truncations named at the call site.
 *    Semantics bounds cannot see this class: the full string is present and
 *    inside the display while the user reads half of it.
 *
 * Goldens are captured for the screens that had none (Teams/Auth/MVP and the
 * 2x variants of QuickSetup/QuickSave/AddPlayer). A green verify only proves
 * the render did not change; CODING_STANDARDS requires opening the PNGs.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WearFontScaleTest {

    @get:Rule
    val composeRule = createComposeRule()

    private var defaultTimezone: java.util.TimeZone? = null

    /**
     * The Teams kickoff row renders an absolute HH:mm from the fixture
     * instant in the system zone, so the goldens encode the recorder's
     * timezone (Europe/Lisbon: "11:30") while CI runs UTC ("10:30") — a
     * pixel diff with no layout meaning. Pin the zone the goldens were
     * recorded in; restored after each test.
     */
    @Before
    fun pinGoldenTimezone() {
        defaultTimezone = java.util.TimeZone.getDefault()
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Europe/Lisbon"))
    }

    @After
    fun restoreTimezone() {
        defaultTimezone?.let { java.util.TimeZone.setDefault(it) }
    }

    // ── Smallest round display ───────────────────────────────────────────

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun gamesSmallRound() = sweep("games", scrollable = true, golden = "small_round_games_font", sentinel = "Friday Futsal", scrollTo = "History") { games() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun historySmallRound() = sweep("history", scrollable = true, golden = "small_round_history_font", sentinel = "Friday Futsal at the Sports Hall", scrollTo = "United") { history() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun liveScoreSmallRound() = sweep("live_score", scrollable = false, golden = "small_round_live_score_font", sentinel = "Northside", allowOverflow = { it == "Northside" || it == "Riverside" }) { liveScore() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun tennisSmallRound() = sweep("tennis", scrollable = false, golden = "small_round_tennis_font", sentinel = "Northside", allowOverflow = { it == "Northside" || it == "Riverside" || it.startsWith("6-4") }) { tennis() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun quickScoreSmallRound() = sweep("quick_score", scrollable = false, golden = "small_round_quick_score_font", sentinel = "Team 1", allowOverflow = { it == "Team 1" || it == "Team 2" }) { quickScore() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun quickTennisSmallRound() = sweep("quick_tennis", scrollable = false, golden = "small_round_quick_tennis", sentinel = "Team 1", allowOverflow = { it == "Team 1" || it == "Team 2" || it.startsWith("6-4") }) { quickTennis() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun quickSetupSmallRound() = sweep("quick_setup", scrollable = true, golden = "small_round_quick_setup_font", sentinel = "Standard", scrollTo = "Start") { quickSetup() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun quickSaveSmallRound() = sweep("quick_save", scrollable = true, golden = "small_round_quick_save_font", sentinel = "Score 1 - 0", scrollTo = "Done") { quickSave() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun addPlayerSmallRound() = sweep("add_player", scrollable = true, golden = "small_round_add_player_font", sentinel = "Bernardo Maria Silva Carvalho e Sousa", scrollTo = "Done") { addPlayer() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun teamsSmallRound() = sweep("teams", scrollable = true, golden = "small_round_teams_font", sentinel = "Real Sporting Clube de Braga", scrollTo = "Kick off now") { teams() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun authSmallRound() = sweep("auth", scrollable = true, golden = "small_round_auth_font", sentinel = "Convocados", scrollTo = "Quick Game") { auth() }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun mvpSmallRound() = sweep("mvp", scrollable = true, golden = "small_round_mvp_font", sentinel = "Vote for MVP", scrollTo = "Almeida") { mvp() }

    // ── Smallest supported round display ─────────────────────────────────

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun gamesSmallestSupportedRound() =
        sweepSmallestSupportedRound("games", "Friday Futsal", scrollTo = "History") { games() }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun historySmallestSupportedRound() =
        sweepSmallestSupportedRound("history", "Friday Futsal at the Sports Hall", scrollTo = "United") { history() }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun liveScoreSmallestSupportedRound() =
        sweepSmallestSupportedRound("live_score", "Northside", allowOverflow = { it == "Northside" || it == "Riverside" }) {
            liveScore()
        }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun quickScoreSmallestSupportedRound() =
        sweepSmallestSupportedRound("quick_score", "Team 1", allowOverflow = { it == "Team 1" || it == "Team 2" }) {
            quickScore()
        }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun quickSetupSmallestSupportedRound() =
        sweepSmallestSupportedRound("quick_setup", "Standard", scrollTo = "Start") { quickSetup() }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun quickSaveSmallestSupportedRound() =
        sweepSmallestSupportedRound("quick_save", "Score 1 - 0", scrollTo = "Done") { quickSave() }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun addPlayerSmallestSupportedRound() =
        sweepSmallestSupportedRound("add_player", "Bernardo Maria Silva Carvalho e Sousa", scrollTo = "Done") { addPlayer() }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun teamsSmallestSupportedRound() =
        sweepSmallestSupportedRound("teams", "Real Sporting Clube de Braga", scrollTo = "Kick off now") { teams() }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun authSmallestSupportedRound() =
        sweepSmallestSupportedRound("auth", "Convocados", scrollTo = "Quick Game") { auth() }

    @Test
    @Config(qualifiers = "w320dp-h320dp-round")
    fun mvpSmallestSupportedRound() =
        sweepSmallestSupportedRound("mvp", "Vote for MVP", scrollTo = "Almeida") { mvp() }

    // ── Production screens missing from the 390dp round coverage ─────────

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesRound() =
        sweep("games", scrollable = true, golden = "round_games_font", sentinel = "Friday Futsal", scrollTo = "History") {
            games()
        }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun historyRound() =
        sweep("history", scrollable = true, golden = "round_history_font", sentinel = "Friday Futsal at the Sports Hall", scrollTo = "United") {
            history()
        }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun teamsRound() =
        sweep("teams", scrollable = true, golden = "round_teams_font", sentinel = "Real Sporting Clube de Braga", scrollTo = "Kick off now") {
            teams()
        }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun authRound() =
        sweep("auth", scrollable = true, golden = "round_auth_font", sentinel = "Convocados", scrollTo = "Quick Game") {
            auth()
        }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun mvpRound() =
        sweep("mvp", scrollable = true, golden = "round_mvp_font", sentinel = "Vote for MVP", scrollTo = "Almeida") {
            mvp()
        }

    // ── Square display ───────────────────────────────────────────────────

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun gamesSquare() = sweep("games", scrollable = true, golden = "square_games_font", sentinel = "Friday Futsal", scrollTo = "History") { games() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun historySquare() = sweep("history", scrollable = true, golden = "square_history_font", sentinel = "Friday Futsal at the Sports Hall", scrollTo = "United") { history() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun liveScoreSquare() = sweep("live_score", scrollable = false, golden = "square_live_score_font", sentinel = "Northside", allowOverflow = { it == "Northside" || it == "Riverside" }) { liveScore() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun tennisSquare() = sweep("tennis", scrollable = false, golden = "square_tennis_font", sentinel = "Northside", allowOverflow = { it == "Northside" || it == "Riverside" || it.startsWith("6-4") }) { tennis() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun quickScoreSquare() = sweep("quick_score", scrollable = false, golden = "square_quick_score_font", sentinel = "Team 1", allowOverflow = { it == "Team 1" || it == "Team 2" }) { quickScore() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun quickTennisSquare() = sweep("quick_tennis", scrollable = false, golden = "square_quick_tennis_font", sentinel = "Team 1", allowOverflow = { it == "Team 1" || it == "Team 2" || it.startsWith("6-4") }) { quickTennis() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun quickSetupSquare() = sweep("quick_setup", scrollable = true, golden = "square_quick_setup_font", sentinel = "Standard", scrollTo = "Start") { quickSetup() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun quickSaveSquare() = sweep("quick_save", scrollable = true, golden = "square_quick_save_font", sentinel = "Score 1 - 0", scrollTo = "Done") { quickSave() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun addPlayerSquare() = sweep("add_player", scrollable = true, golden = "square_add_player_font", sentinel = "Bernardo Maria Silva Carvalho e Sousa", scrollTo = "Done") { addPlayer() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun teamsSquare() = sweep("teams", scrollable = true, golden = "square_teams_font", sentinel = "Real Sporting Clube de Braga", scrollTo = "Kick off now") { teams() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun authSquare() = sweep("auth", scrollable = true, golden = "square_auth_font", sentinel = "Convocados", scrollTo = "Quick Game") { auth() }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun mvpSquare() = sweep("mvp", scrollable = true, golden = "square_mvp_font", sentinel = "Vote for MVP", scrollTo = "Almeida") { mvp() }

    // ── Small-round action label scale ───────────────────────────────────

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun tennisActionLabelKeepsLabelSmallAtDefaultFont() =
        assertActionLabelScale(fontScale = 1f, expectedFactor = 1f)

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun tennisActionLabelStepsDownOnlyAtLargeFont() =
        assertActionLabelScale(fontScale = 2f, expectedFactor = 0.8f)

    /**
     * The short form's height compared with a labelSmall reference in the same
     * composition: the 0.8 step-down is for large font only. Measuring bounds
     * avoids pinning the private semantics representation of a style.
     */
    private fun assertActionLabelScale(fontScale: Float, expectedFactor: Float) {
        composeRule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                ConvocadosWearTheme {
                    Box(Modifier.fillMaxSize()) {
                        Column {
                            TennisActionLabel("Next set", "Next")
                            Text("measure", style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }
        }
        val actionHeight = composeRule.onNode(hasText("Next")).fetchSemanticsNode().boundsInRoot.height
        val referenceHeight = composeRule.onNode(hasText("measure")).fetchSemanticsNode().boundsInRoot.height
        assertEquals(
            "small-round action label must be ${expectedFactor}x labelSmall at fontScale $fontScale",
            expectedFactor,
            actionHeight / referenceHeight,
            0.05f,
        )
    }

    // ── Sweep ────────────────────────────────────────────────────────────

    /**
     * Renders [content] at fontScale 1.0 and 2.0, asserting the invariants at
     * each scale — at the top of the list and, when [scrollTo] is set, scrolled
     * to that row too, because below-fold lazy rows are where Play's "even in
     * the controls" cut-offs hide. When [golden] is set, captures at both
     * scales so a pixel diff in CI pins the exact render a reviewer would see.
     *
     * [sentinel] must be among the rendered texts at the top, so an empty or
     * loading-only fixture cannot pass vacuously. [allowOverflow] names the
     * texts whose truncation is deliberate (score-tile team names and the
     * set summary header) — everything else must lay out
     * with no visual overflow.
     */
    private fun sweepSmallestSupportedRound(
        screen: String,
        sentinel: String,
        scrollTo: String? = null,
        allowOverflow: (String) -> Boolean = { false },
        content: @Composable () -> Unit,
    ) = sweep(
        screen = screen,
        scrollable = scrollTo != null,
        golden = "smallest_round_${screen}_font",
        sentinel = sentinel,
        scrollTo = scrollTo,
        allowOverflow = allowOverflow,
        content = content,
    )

    private fun sweep(
        screen: String,
        scrollable: Boolean,
        golden: String?,
        sentinel: String,
        scrollTo: String? = null,
        allowOverflow: (String) -> Boolean = { false },
        content: @Composable () -> Unit,
    ) {
        val scale = androidx.compose.runtime.mutableFloatStateOf(1f)
        composeRule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(
                LocalDensity provides Density(density.density, scale.floatValue),
            ) {
                ConvocadosWearTheme(content = content)
            }
        }
        composeRule.waitForIdle()
        assertScrollMatches(screen, scrollable)
        assertTextOnScreen(screen, scale.floatValue, scrollable, sentinel, allowOverflow)
        if (golden != null) {
            composeRule.onRoot().captureRoboImage("src/test/screenshots/shapes/$golden.png")
        }
        scrollToAndAssert(screen, scale.floatValue, scrollable, scrollTo, allowOverflow)
        if (scrollTo != null) {
            composeRule.onNode(hasScrollAction()).performScrollToIndex(0)
            composeRule.waitForIdle()
        }

        scale.floatValue = 2f
        composeRule.waitForIdle()
        assertTextOnScreen(screen, scale.floatValue, scrollable, sentinel, allowOverflow)
        if (golden != null) {
            composeRule.onRoot().captureRoboImage("src/test/screenshots/shapes/${golden}_2x.png")
        }
        scrollToAndAssert(screen, scale.floatValue, scrollable, scrollTo, allowOverflow)
        if (golden != null && scrollTo != null) {
            composeRule.onRoot()
                .captureRoboImage("src/test/screenshots/shapes/${golden}_bottom_2x.png")
        }
    }

    /** The hand-passed [scrollable] flag must match the rendered tree. */
    private fun assertScrollMatches(screen: String, scrollable: Boolean) {
        val hasScroll = composeRule.onAllNodes(hasScrollAction())
            .fetchSemanticsNodes().isNotEmpty()
        assertTrue(
            "$screen: scrollable=$scrollable but the tree ${if (hasScroll) "has" else "has no"} scroll action",
            hasScroll == scrollable,
        )
    }

    private fun scrollToAndAssert(
        screen: String,
        fontScale: Float,
        scrollable: Boolean,
        scrollTo: String?,
        allowOverflow: (String) -> Boolean,
    ) {
        if (scrollTo == null) return
        composeRule.onNode(hasScrollAction())
            .performScrollToNode(hasText(scrollTo, substring = true))
        composeRule.waitForIdle()
        assertTextOnScreen(screen, fontScale, scrollable, sentinel = null, allowOverflow)
    }

    private fun assertTextOnScreen(
        screen: String,
        fontScale: Float,
        scrollable: Boolean,
        sentinel: String?,
        allowOverflow: (String) -> Boolean,
    ) {
        val root = composeRule.onRoot().fetchSemanticsNode().boundsInRoot
        val tolerance = 2f
        val texts = composeRule.onAllNodes(
            androidx.compose.ui.test.SemanticsMatcher("any node") { true },
            useUnmergedTree = true,
        ).fetchSemanticsNodes()
            .mapNotNull { node ->
                val text = node.config.getOrNull(SemanticsProperties.Text)
                    ?.firstOrNull()?.text?.takeIf { it.isNotBlank() }
                    ?: return@mapNotNull null
                Triple(text, node.boundsInRoot, node)
            }
            // The same text at the same rect (a semantics wrapper around its
            // own child) is one text; different texts sharing a rect are two
            // co-located texts and must both survive for the overlap check.
            .distinctBy { it.first to it.second }

        if (sentinel != null) {
            assertTrue(
                "$screen at ${fontScale}x: sentinel \"$sentinel\" not rendered — " +
                    "the fixture is empty or still loading, so this sweep asserts nothing",
                texts.any { it.first == sentinel },
            )
        }

        val outside = texts.filter { (_, bounds, _) ->
            bounds.left < -tolerance || bounds.right > root.right + tolerance ||
                (!scrollable && (bounds.top < -tolerance || bounds.bottom > root.bottom + tolerance))
        }
        assertTrue(
            "$screen at ${fontScale}x: text outside the display (cut off by an edge): " +
                outside.map { "\"${it.first}\" ${it.second}" },
            outside.isEmpty(),
        )

        val visible = texts.filter { it.second.overlaps(root) }
        val overlaps = mutableListOf<String>()
        for (i in visible.indices) {
            for (j in i + 1 until visible.size) {
                val (textA, boundsA, _) = visible[i]
                val (textB, boundsB, _) = visible[j]
                if (boundsA.overlapWidth(boundsB) > tolerance &&
                    boundsA.overlapHeight(boundsB) > tolerance
                ) {
                    overlaps += "\"$textA\" ${boundsA} x \"$textB\" ${boundsB}"
                }
            }
        }
        assertTrue(
            "$screen at ${fontScale}x: texts overlap (one is drawn over the other): $overlaps",
            overlaps.isEmpty(),
        )

        // Truncation inside a control keeps the full string in semantics and
        // the bounds inside the display; only the layout result reveals it.
        val overflowing = texts.mapNotNull { (text, _, node) ->
            if (allowOverflow(text)) return@mapNotNull null
            val results = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            node.config.getOrNull(SemanticsActions.GetTextLayoutResult)
                ?.action?.invoke(results)
            val layout = results.firstOrNull() ?: return@mapNotNull null
            if (layout.hasVisualOverflow) "\"$text\"" else null
        }
        assertTrue(
            "$screen at ${fontScale}x: text has visual overflow (ellipsised/clipped inside its container): $overflowing",
            overflowing.isEmpty(),
        )
    }

    private fun Rect.overlapWidth(other: Rect) =
        (minOf(right, other.right) - maxOf(left, other.left)).coerceAtLeast(0f)

    private fun Rect.overlapHeight(other: Rect) =
        (minOf(bottom, other.bottom) - maxOf(top, other.top)).coerceAtLeast(0f)

    // ── Screen fixtures ──────────────────────────────────────────────────

    @Composable
    private fun games() {
        val viewModel = mockk<GamesViewModel>(relaxed = true)
        // A cached game stays ended regardless of when Roborazzi runs.
        val cachedGames = WearFixtures.games.map { it.copy(dateTime = "2000-01-01T10:00:00Z") }
        val suggestedGame = cachedGames.first()
        every { viewModel.uiState } returns MutableStateFlow(
            GamesUiState(
                games = cachedGames,
                suggestedGameId = suggestedGame.id,
                canScoreGameIds = setOf(suggestedGame.id),
                isLoading = false,
                pendingSyncCount = 1,
            ),
        )
        GamesScreen(viewModel = viewModel, onGameSelected = {}, onSignOut = {}, showVersion = false)
    }

    @Composable
    private fun history() {
        val viewModel = mockk<HistoryViewModel>(relaxed = true)
        every { viewModel.uiState } returns MutableStateFlow(
            HistoryUiState(
                rows = listOf(
                    HistoryRow(
                        historyId = "h1",
                        eventId = "e1",
                        title = "Friday Futsal at the Sports Hall",
                        dateTime = "2026-08-28T10:15:00Z",
                        scoreOne = 3,
                        scoreTwo = 2,
                        teamOneName = "Northside",
                        teamTwoName = "Riverside",
                    ),
                    HistoryRow(
                        historyId = "h2",
                        eventId = "e2",
                        title = "Evening Five-a-side",
                        dateTime = "2026-08-27T18:00:00Z",
                        scoreOne = 1,
                        scoreTwo = 1,
                        teamOneName = "Harbor",
                        teamTwoName = "United",
                    ),
                ),
                isLoading = false,
            ),
        )
        HistoryScreen(viewModel = viewModel)
    }

    @Composable
    private fun liveScore() = ScoreFixtureContent(
        state = WearFixtures.liveScore,
        now = WearFixtures.now,
        onIncrementOne = {},
        onIncrementTwo = {},
        onDecrementOne = {},
        onDecrementTwo = {},
        onUndo = {},
    )

    @Composable
    private fun tennis() = ScoreFixtureContent(
        state = WearFixtures.tennisScore,
        now = WearFixtures.now,
        onIncrementOne = {},
        onIncrementTwo = {},
        onDecrementOne = {},
        onDecrementTwo = {},
        onNextSet = {},
        onToggleTiebreak = {},
        onTeams = {},
        onUndo = {},
    )

    @Composable
    private fun quickScore() = QuickScoreContent(
        state = WearFixtures.quickScore,
        nowOverride = WearFixtures.now,
        onIncrementOne = {},
        onIncrementTwo = {},
        onDecrementOne = {},
        onDecrementTwo = {},
        onNextSet = {},
        onToggleTiebreak = {},
    )

    @Composable
    private fun quickTennis() = QuickScoreContent(
        state = WearFixtures.quickTennis,
        nowOverride = WearFixtures.now,
        onIncrementOne = {},
        onIncrementTwo = {},
        onDecrementOne = {},
        onDecrementTwo = {},
        onNextSet = {},
        onToggleTiebreak = {},
    )

    @Composable
    private fun quickSetup() = QuickSetupScreen(onStart = { _, _, _ -> })

    @Composable
    private fun quickSave() = SaveQuickGameContent(state = WearFixtures.quickSave)

    @Composable
    private fun addPlayer() = AddPlayerContent(
        state = AddPlayerUiState(
            known = listOf(
                KnownPlayer("Bernardo Maria Silva Carvalho e Sousa"),
                KnownPlayer("Ana Filipa Rodrigues Mendes de Almeida"),
                KnownPlayer("Carlos Eduardo Ferreira Pires da Cunha"),
            ),
            isLoading = false,
        ),
        onAdd = {},
        onDone = {},
    )

    @Composable
    private fun teams() {
        val teamsViewModel = mockk<TeamsViewModel>(relaxed = true)
        every { teamsViewModel.uiState } returns MutableStateFlow(
            TeamsUiState(
                teamOneName = "Real Sporting Clube de Braga",
                teamTwoName = "Futebol Clube do Porto Alegre",
                teamOnePlayers = listOf(
                    player("p1", "teamOne", "Bernardo Maria Silva Carvalho e Sousa"),
                ),
                teamTwoPlayers = listOf(
                    player("p2", "teamTwo", "Ana Filipa Rodrigues Mendes de Almeida"),
                ),
                unassigned = listOf(
                    player("u1", "unassigned", "Carlos Eduardo Ferreira Pires da Cunha"),
                ),
                bench = listOf(
                    player("b1", "bench", "Daniela Sofia Goncalves Costa Pinto"),
                ),
                isLoading = false,
            ),
        )
        val settingsViewModel = mockk<GameSettingsViewModel>(relaxed = true)
        every { settingsViewModel.uiState } returns MutableStateFlow(
            GameSettingsUiState(
                isLoading = false,
                kickoffEpochMs = WearFixtures.now.toEpochMilli(),
                vibrationEnabled = true,
                canScheduleExact = false,
            ),
        )
        TeamsScreen(
            eventId = "event-1",
            viewModel = teamsViewModel,
            settingsViewModel = settingsViewModel,
        )
    }

    private fun player(id: String, team: String, name: String) =
        WearPlayerEntity(id = id, eventId = "event-1", name = name, order = 0, teamAssignment = team)

    @Composable
    private fun auth() {
        val viewModel = mockk<AuthViewModel>(relaxed = true)
        // The email branch: more controls than the Google branch (same Button
        // mechanics), and a long typed email is the cut-off risk.
        every { viewModel.uiState } returns MutableStateFlow(
            AuthUiState(
                showEmailLogin = true,
                email = "bernardo.maria.silva@exemplo-futebol.com",
                password = "segredo",
            ),
        )
        every { viewModel.isAuthenticated } returns MutableStateFlow(false)
        AuthScreen(onAuthenticated = {}, viewModel = viewModel, showVersion = false)
    }

    @Composable
    private fun mvp() {
        val viewModel = mockk<MvpVotingViewModel>(relaxed = true)
        every { viewModel.uiState } returns MutableStateFlow(
            MvpVotingUiState(
                response = MvpResponse(
                    isVotingOpen = true,
                    hasVoted = false,
                    participants = listOf(
                        MvpParticipant("p1", "Bernardo Maria Silva Carvalho e Sousa", 3),
                        MvpParticipant("p2", "Ana Filipa Rodrigues Mendes de Almeida", 1),
                    ),
                ),
                isLoading = false,
            ),
        )
        MvpVotingScreen(viewModel = viewModel, eventId = "event-1", historyId = "history-1")
    }
}
