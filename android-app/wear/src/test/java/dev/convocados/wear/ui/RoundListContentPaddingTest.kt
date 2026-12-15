package dev.convocados.wear.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.ScreenScaffold
import dev.convocados.wear.data.api.MvpResponse
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.data.local.entity.WearPlayerEntity
import dev.convocados.wear.ui.fixture.WearFixtures
import dev.convocados.wear.ui.fixture.WearGamesFixtureContent
import dev.convocados.wear.ui.fixture.WearHistoryFixtureContent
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
import dev.convocados.wear.ui.screen.settings.GameSettingsUiState
import dev.convocados.wear.ui.screen.settings.GameSettingsViewModel
import dev.convocados.wear.ui.screen.teams.TeamsScreen
import dev.convocados.wear.ui.screen.teams.TeamsUiState
import dev.convocados.wear.ui.screen.teams.TeamsViewModel
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The ceiling for a screen that has been migrated to [roundListContentPadding].
 *
 * [RoundSafeReferenceRow] deliberately keeps the raw scaffold padding, because
 * it is the control for a list that still pays it. A migrated list produces
 * rows wider than that band, so measuring it against the raw reference would
 * corner-check ordinary rows. The migrated screens that need a ceiling
 * (`SaveQuickGameScreenRoundSafeTest`, `TeamsScreenRoundSafeTest`,
 * `MvpVotingScreenRoundSafeTest`) render this reference instead. The tags are
 * shared with [RoundSafeReferenceRow]; a composition renders one reference or
 * the other, never both.
 */
@Composable
internal fun RoundListContentReferenceRow() {
    val columnState = rememberTransformingLazyColumnState()
    Box(
        Modifier
            .fillMaxSize()
            .roundBezelClip(),
    ) {
        ScreenScaffold(scrollState = columnState) { contentPadding ->
            TransformingLazyColumn(
                state = columnState,
                contentPadding = roundListContentPadding(contentPadding),
                modifier = Modifier.testTag(ROUND_SAFE_ANCHOR_LIST_TAG),
            ) {
                item {
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .roundListInset()
                            .fillMaxWidth()
                            .height(2.dp)
                            .testTag(ROUND_SAFE_ANCHOR_TAG),
                    )
                }
            }
        }
    }
}

/**
 * A list screen's rows must not pay the [androidx.wear.compose.material3.ScreenScaffold]
 * horizontal padding on round displays: the scaffold term and [roundListInset]
 * used to stack, so the equator row was capped before the circle ran out.
 *
 * `roundListContentPadding` drops only the horizontal half and keeps the
 * vertical one, the same bargain the score screen struck. Square displays keep
 * the scaffold padding untouched, because [roundListInset] is a no-op there.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RoundListContentPaddingTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val scaffoldPadding = PaddingValues(
        start = 12.25.dp,
        end = 12.25.dp,
        top = 10.dp,
        bottom = 11.dp,
    )

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun roundDropsHorizontalPaddingAndKeepsVerticalPadding() {
        val result = paddingUnder(scaffoldPadding)

        assertDpEquals("start", 0.dp, result.calculateLeftPadding(LayoutDirection.Ltr))
        assertDpEquals("end", 0.dp, result.calculateRightPadding(LayoutDirection.Ltr))
        assertDpEquals("top", scaffoldPadding.calculateTopPadding(), result.calculateTopPadding())
        assertDpEquals("bottom", scaffoldPadding.calculateBottomPadding(), result.calculateBottomPadding())
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun squareKeepsTheScaffoldPaddingWhole() {
        val result = paddingUnder(scaffoldPadding)

        assertDpEquals("start", scaffoldPadding.calculateLeftPadding(LayoutDirection.Ltr), result.calculateLeftPadding(LayoutDirection.Ltr))
        assertDpEquals("end", scaffoldPadding.calculateRightPadding(LayoutDirection.Ltr), result.calculateRightPadding(LayoutDirection.Ltr))
        assertDpEquals("top", scaffoldPadding.calculateTopPadding(), result.calculateTopPadding())
        assertDpEquals("bottom", scaffoldPadding.calculateBottomPadding(), result.calculateBottomPadding())
    }

    /**
     * The production Games list, not a fixture: its first game row must start
     * inside the bezel plus the list inset alone. Before the scaffold term was
     * stripped the same row also paid 12.25dp on the left, which is the gap this
     * test refuses to let back in.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesListRowDoesNotPayTheScaffoldHorizontalPadding() {
        val game = WearGameEntity(
            id = "e1",
            title = "Friday football",
            location = "Field",
            dateTime = "2026-08-28T18:00:00Z",
            sport = "Soccer",
            maxPlayers = 10,
            playerCount = 8,
            teamOneName = "Team 1",
            teamTwoName = "Team 2",
            isRecurring = false,
            type = "owned",
        )
        val viewModel = mockk<GamesViewModel>(relaxed = true)
        every { viewModel.uiState } returns MutableStateFlow(
            GamesUiState(
                games = listOf(game),
                suggestedGameId = game.id,
                canScoreGameIds = setOf(game.id),
                isLoading = false,
            ),
        )

        composeRule.setContent {
            ConvocadosWearTheme {
                GamesScreen(viewModel = viewModel, onGameSelected = {}, onSignOut = {})
            }
        }
        composeRule.waitForIdle()

        val row = composeRule
            .onNode(hasText("Friday football").and(hasClickAction()))
            .fetchSemanticsNode("games row")
            .boundsInRoot

        assertStartsInsideBezel("games row", row)
    }

    /**
     * The production History list, same defect and same bargain as Games: the
     * history row must start inside the bezel plus the list inset, with no
     * scaffold horizontal term on top. Nothing else exercises the production
     * `HistoryScreen`, so reverting its `roundListContentPadding` call site
     * would otherwise leave the whole suite green.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun historyListRowDoesNotPayTheScaffoldHorizontalPadding() {
        val row = HistoryRow(
            historyId = "h1",
            eventId = "e1",
            title = "Sunday derby",
            dateTime = "2026-08-30T18:00:00Z",
            scoreOne = 3,
            scoreTwo = 1,
            teamOneName = "Team 1",
            teamTwoName = "Team 2",
        )
        val viewModel = mockk<HistoryViewModel>(relaxed = true)
        every { viewModel.uiState } returns MutableStateFlow(
            HistoryUiState(rows = listOf(row), isLoading = false),
        )

        composeRule.setContent {
            ConvocadosWearTheme {
                HistoryScreen(viewModel = viewModel)
            }
        }
        composeRule.waitForIdle()

        val bounds = composeRule
            .onNode(hasText("Sunday derby").and(hasClickAction()))
            .fetchSemanticsNode("history row")
            .boundsInRoot

        assertStartsInsideBezel("history row", bounds)
    }

    /**
     * The production Teams roster. Its team-name row fills the list width, so
     * the row must start inside the bezel plus the list inset alone — the
     * scaffold's horizontal term is the 12.25dp gap this test refuses to let
     * back in. Reverting the `roundListContentPadding` call site keeps the
     * existing round-safe suite green (those rows stay inside the bezel), so
     * this call-site assertion is the one that fails.
     *
     * The empty state is a plain `Text` with no clickable row of its own, so
     * unlike the roster chips it was easy to leave un-inset when the scaffold
     * term was stripped. It therefore also has to prove the inset is there, not
     * merely that it is not wider than the circle allows.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun teamsListRowDoesNotPayTheScaffoldHorizontalPadding() {
        val teamsViewModel = mockk<TeamsViewModel>(relaxed = true)
        every { teamsViewModel.uiState } returns MutableStateFlow(
            TeamsUiState(
                teamOneName = "Northside Futsal",
                teamTwoName = "Riverside",
                // One player in team two leaves exactly one empty state to
                // measure; with both teams empty the "No players" text appears
                // twice and neither is addressable.
                teamTwoPlayers = listOf(
                    WearPlayerEntity(
                        id = "p2",
                        eventId = "e1",
                        name = "Ana",
                        order = 0,
                        teamAssignment = "teamTwo",
                    ),
                ),
                isLoading = false,
            ),
        )
        val settingsViewModel = mockk<GameSettingsViewModel>(relaxed = true)
        every { settingsViewModel.uiState } returns
            MutableStateFlow(GameSettingsUiState(isLoading = false))

        composeRule.setContent {
            ConvocadosWearTheme {
                TeamsScreen(
                    eventId = "e1",
                    viewModel = teamsViewModel,
                    settingsViewModel = settingsViewModel,
                )
            }
        }
        composeRule.waitForIdle()

        val row = composeRule
            .onNode(hasText("Northside Futsal"))
            .fetchSemanticsNode("teams row")
            .boundsInRoot
        val emptyState = composeRule
            .onNode(hasText("No players"))
            .fetchSemanticsNode("teams empty state")
            .boundsInRoot

        assertStartsInsideBezel("teams row", row)
        assertSpansInsetBand("teams empty state", emptyState)
        assertStartsInsideBezel("teams empty state", emptyState)
    }

    /**
     * The production MVP voting list, same defect and same bargain as Teams.
     * `Voting closed` is a full-width round-list row, so its left edge exposes
     * the scaffold term if the call site regresses.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun mvpListRowDoesNotPayTheScaffoldHorizontalPadding() {
        val viewModel = mockk<MvpVotingViewModel>(relaxed = true)
        every { viewModel.uiState } returns MutableStateFlow(
            MvpVotingUiState(
                response = MvpResponse(isVotingOpen = false, hasVoted = true),
                isLoading = false,
            ),
        )

        composeRule.setContent {
            ConvocadosWearTheme {
                MvpVotingScreen(viewModel = viewModel, eventId = "e1", historyId = "h1")
            }
        }
        composeRule.waitForIdle()

        val row = composeRule
            .onNode(hasText("Voting closed"))
            .fetchSemanticsNode("mvp row")
            .boundsInRoot

        assertStartsInsideBezel("mvp row", row)
    }

    /**
     * The production Auth list. Its Google sign-in button is a full-width row
     * in the same scaffold as the other screens; without the scaffold-stripping
     * it started ~5dp further in, which is what this call-site test pins.
     *
     * Stripping the scaffold term only works if the row then carries the list
     * inset: otherwise the button runs out to the bezel clip. The upper bound
     * alone cannot tell the two layouts apart — both start no further left than
     * the inset — so this test also requires the row to start *inside* the
     * inset, not at the bezel.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun authListRowDoesNotPayTheScaffoldHorizontalPadding() {
        val viewModel = mockk<AuthViewModel>(relaxed = true)
        every { viewModel.isAuthenticated } returns MutableStateFlow(false)
        every { viewModel.uiState } returns MutableStateFlow(AuthUiState())

        composeRule.setContent {
            ConvocadosWearTheme {
                AuthScreen(onAuthenticated = {}, viewModel = viewModel)
            }
        }
        composeRule.waitForIdle()

        val row = composeRule
            .onNode(hasText("Sign in with Google").and(hasClickAction()))
            .fetchSemanticsNode("auth row")
            .boundsInRoot

        assertStartsAtListInset("auth row", row)
    }

    /**
     * The passkey button (#2314) sits directly under the Google button in the
     * same scaffold list, so it carries the same fillMaxWidth + roundListInset
     * band: at least the width the flat inset would leave (the position-aware
     * inset only ever widens a row the circle has room for), which is what
     * [assertSpansInsetBand] pins without assuming a fixed inset for this row.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun authPasskeyRowSpansTheRoundListBand() {
        val viewModel = mockk<AuthViewModel>(relaxed = true)
        every { viewModel.isAuthenticated } returns MutableStateFlow(false)
        every { viewModel.uiState } returns MutableStateFlow(AuthUiState())

        composeRule.setContent {
            ConvocadosWearTheme {
                AuthScreen(onAuthenticated = {}, viewModel = viewModel)
            }
        }
        composeRule.waitForIdle()

        val row = composeRule
            .onNode(hasText("Sign in with a passkey").and(hasClickAction()))
            .fetchSemanticsNode("auth passkey row")
            .boundsInRoot

        assertSpansInsetBand("auth passkey row", row)
    }

    /**
     * Square counterpart (#2314): [roundListInset] is a no-op on square
     * displays, so the passkey row must fill the display there — the round
     * inset must not shrink the square layout.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun authPasskeyRowFillsSquareDisplay() {
        val viewModel = mockk<AuthViewModel>(relaxed = true)
        every { viewModel.isAuthenticated } returns MutableStateFlow(false)
        every { viewModel.uiState } returns MutableStateFlow(AuthUiState())

        composeRule.setContent {
            ConvocadosWearTheme {
                AuthScreen(onAuthenticated = {}, viewModel = viewModel)
            }
        }
        composeRule.waitForIdle()

        val row = composeRule
            .onNode(hasText("Sign in with a passkey").and(hasClickAction()))
            .fetchSemanticsNode("square auth passkey row")
            .boundsInRoot

        assertFillsDisplay("square auth passkey row", row, displayWidth(composeRule))
    }

    /**
     * Auth is the one migrated screen that already had its own square-era side
     * padding: the email/password `Column` and the error `Text` carried
     * `padding(horizontal = 10.dp)`. [roundListInset] is a no-op on square
     * displays, so replacing that term with the inset alone widened both rows by
     * 10dp a side on a square watch — Issue #2163 asks for the square layout to
     * be preserved, not widened. [squareHorizontalPadding] keeps the term where
     * the inset does nothing and defers to the inset on round.
     *
     * Measured against the "Sign In" button below, a plain list item with no
     * horizontal padding on either shape: a row that keeps its 10dp side padding
     * starts 10dp further in than it does.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun squareAuthEmailAndErrorRowsKeepTheirSidePadding() {
        val viewModel = mockk<AuthViewModel>(relaxed = true)
        every { viewModel.isAuthenticated } returns MutableStateFlow(false)
        every { viewModel.uiState } returns MutableStateFlow(
            AuthUiState(showEmailLogin = true, error = "Login failed: boom"),
        )

        composeRule.setContent {
            ConvocadosWearTheme {
                AuthScreen(onAuthenticated = {}, viewModel = viewModel)
            }
        }
        composeRule.waitForIdle()

        val reference = composeRule
            .onNode(hasText("Sign In").and(hasClickAction()))
            .fetchSemanticsNode("square auth sign-in button")
            .boundsInRoot
        val emailField = composeRule
            .onNode(hasText("Email").and(hasClickAction()))
            .fetchSemanticsNode("square auth email field")
            .boundsInRoot
        val errorText = composeRule
            .onNode(hasText("Login failed: boom"))
            .fetchSemanticsNode("square auth error")
            .boundsInRoot

        assertSquareSidePadding("square auth email field", reference, emailField)
        assertSquareSidePadding("square auth error", reference, errorText)
    }

    /**
     * The Games store-listing/shape renderer feeds the Play screenshots, so it
     * has to follow the production list it mirrors. Otherwise the store asset
     * would keep showing the narrower, pre-fix row.
     */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesFixtureRowDoesNotPayTheScaffoldHorizontalPadding() {
        composeRule.setContent {
            ConvocadosWearTheme {
                WearGamesFixtureContent(games = WearFixtures.games, now = WearFixtures.now)
            }
        }
        composeRule.waitForIdle()

        val row = composeRule
            .onNode(hasText("Friday Futsal").and(hasClickAction()))
            .fetchSemanticsNode("games fixture row")
            .boundsInRoot

        assertStartsInsideBezel("games fixture row", row)
    }

    /** The history counterpart of the Games fixture renderer. */
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun historyFixtureRowDoesNotPayTheScaffoldHorizontalPadding() {
        composeRule.setContent {
            ConvocadosWearTheme {
                WearHistoryFixtureContent(WearFixtures.history, now = WearFixtures.now)
            }
        }
        composeRule.waitForIdle()

        val row = composeRule
            .onNode(hasText("Northside · Riverside").and(hasClickAction()))
            .fetchSemanticsNode("history fixture row")
            .boundsInRoot

        assertStartsInsideBezel("history fixture row", row)
    }

    /**
     * The row has to occupy the bezel-plus-list-inset band, not merely stay
     * narrower than the circle. [assertStartsInsideBezel] is an upper bound
     * only, so it accepts a row with no inset at all (left edge at the bezel)
     * and a narrow, content-centred row (left edge near the middle); both are
     * the layouts this test has to refuse. A row missing
     * `Modifier.fillMaxWidth().roundListInset()` fails on one side or the other.
     *
     * Only used for rows near the top of the list, where `roundListInset` is
     * clamped to the flat [ROUND_LIST_INSET]; an equator row legitimately gets
     * a smaller inset.
     */
    private fun assertStartsAtListInset(label: String, row: Rect) {
        val density = composeRule.density
        val bezelInset = with(density) { ROUND_BEZEL_INSET.toPx() }
        val listInset = with(density) { ROUND_LIST_INSET.toPx() }
        val tolerance = with(density) { 2.dp.toPx() }
        val lowest = bezelInset + listInset - tolerance
        val highest = bezelInset + listInset + tolerance

        assertTrue(
            ("the %s starts %.1fpx from the left, expected between %.1fpx and %.1fpx " +
                "(bezel %.1fpx + list inset %.1fpx) — a row without " +
                "`Modifier.fillMaxWidth().roundListInset()` either runs to the bezel clip or " +
                "centres its content instead of occupying the inset band")
                .format(label, row.left, lowest, highest, bezelInset, listInset),
            row.left >= lowest && row.left <= highest,
        )
    }

    /**
     * A full-width row with the list inset spans at least the width left by the
     * flat [ROUND_LIST_INSET] (the inset is capped there near a pole and only
     * gets smaller at the equator). A text that kept its content width and was
     * merely centred by the lazy column does not, which is how a row that lost
     * `Modifier.fillMaxWidth().roundListInset()` is caught without assuming a
     * fixed inset for a position-aware row.
     */
    private fun assertSpansInsetBand(label: String, row: Rect) {
        val density = composeRule.density
        val bezelInset = with(density) { ROUND_BEZEL_INSET.toPx() }
        val listInset = with(density) { ROUND_LIST_INSET.toPx() }
        val tolerance = with(density) { 2.dp.toPx() }
        val displayWidth = composeRule.onRoot().fetchSemanticsNode().boundsInRoot.width
        val minWidth = displayWidth - 2 * bezelInset - 2 * listInset - tolerance

        assertTrue(
            ("the %s spans %.1fpx, expected at least %.1fpx (the display less the bezel and " +
                "the flat list inset) — a content-width row centred by the lazy column has not " +
                "got `Modifier.fillMaxWidth().roundListInset()`")
                .format(label, row.width, minWidth),
            row.width >= minWidth,
        )
    }

    private fun assertStartsInsideBezel(label: String, row: Rect) {
        val density = composeRule.density
        val bezelInset = with(density) { ROUND_BEZEL_INSET.toPx() }
        val listInset = with(density) { ROUND_LIST_INSET.toPx() }
        val tolerance = with(density) { 2.dp.toPx() }

        assertTrue(
            ("the %s starts %.1fpx from the left, expected no more than %.1fpx " +
                "(bezel %.1fpx + list inset %.1fpx) — the scaffold's horizontal padding is " +
                "being paid on top of the list inset again")
                .format(label, row.left, bezelInset + listInset + tolerance, bezelInset, listInset),
            row.left <= bezelInset + listInset + tolerance,
        )
    }

    /**
     * A row that keeps its 10dp square-era side padding starts 10dp further in
     * than [reference], a list item with no horizontal padding on either shape.
     */
    private fun assertSquareSidePadding(label: String, reference: Rect, row: Rect) {
        val density = composeRule.density
        val expected = with(density) { 10.dp.toPx() }
        val tolerance = with(density) { 2.dp.toPx() }

        assertTrue(
            ("the %s starts %.1fpx from the list edge, expected %.1fpx (10dp) — replacing " +
                "`padding(horizontal = 10.dp)` with `roundListInset()` drops the side padding " +
                "on square displays, where the inset is a no-op")
                .format(label, row.left - reference.left, expected),
            row.left - reference.left >= expected - tolerance &&
                row.left - reference.left <= expected + tolerance,
        )
    }

    private fun paddingUnder(input: PaddingValues): PaddingValues {
        var captured: PaddingValues? = null
        composeRule.setContent { captured = roundListContentPadding(input) }
        composeRule.waitForIdle()
        return checkNotNull(captured)
    }

    private fun assertDpEquals(label: String, expected: androidx.compose.ui.unit.Dp, actual: androidx.compose.ui.unit.Dp) {
        assertEquals("$label padding changed", expected.value, actual.value, 0.01f)
    }
}
