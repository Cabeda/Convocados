package dev.convocados.wear.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.unit.dp
import dev.convocados.wear.BuildConfig
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.ui.screen.auth.AuthUiState
import dev.convocados.wear.ui.screen.auth.AuthScreen
import dev.convocados.wear.ui.screen.auth.AuthViewModel
import dev.convocados.wear.ui.screen.games.GamesScreen
import dev.convocados.wear.ui.screen.games.GamesUiState
import dev.convocados.wear.ui.screen.games.GamesViewModel
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The version footer on both screens, on the shapes the Wear UI rule requires.
 *
 * These are semantics assertions rather than Roborazzi goldens on purpose: the
 * timestamp-derived versionCode changes on every build, so pinning the line's
 * pixels would make `verifyRoborazziDebug` drift on each CI run. The format is
 * pinned by [AppVersionTest]; here the same string is read from BuildConfig and
 * checked for presence and the round list-inset band at 390dp round, 390dp
 * square and 227dp round (the repo's definition of bezel-safe for a full-width
 * row — its box corners legitimately reach the bezel near a pole). Existing
 * goldens opt out via `showVersion = false` so they
 * keep verifying the rest of the UI without a timestamp in the image.
 */
@RunWith(RobolectricTestRunner::class)
class AppVersionFooterTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val versionText = appVersionText(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE)

    // ── Signed-out / auth screen ────────────────────────────────────────────

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun authRoundShowsVersionInsideBezel() {
        showAuth(AuthUiState())
        assertFooterReachable()
        assertInsideRoundBezel()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun authSquareShowsVersion() {
        showAuth(AuthUiState())
        assertFooterReachable()
        assertInsideSquareDisplay()
    }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun authSmallRoundShowsVersionInsideBezel() {
        showAuth(AuthUiState())
        assertFooterReachable()
        assertInsideRoundBezel()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun authEmailAndErrorBranchStillShowsVersion() {
        // The line sits outside the debug-only backend selector and outside the
        // Google/email branch, so a broken sign-in reports its build either way.
        showAuth(AuthUiState(showEmailLogin = true, error = "Login failed: boom"))
        assertFooterReachable()
        assertInsideRoundBezel()
    }

    // ── Games list footer ───────────────────────────────────────────────────

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesRoundShowsVersionInsideBezel() {
        showGames(listOf(game), loading = false)
        assertFooterReachable()
        assertInsideRoundBezel()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun gamesSquareShowsVersion() {
        showGames(listOf(game), loading = false)
        assertFooterReachable()
        assertInsideSquareDisplay()
    }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun gamesSmallRoundShowsVersionInsideBezel() {
        showGames(listOf(game), loading = false)
        assertFooterReachable()
        assertInsideRoundBezel()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesLoadingStateHasNoVersionFooter() {
        showGames(emptyList(), loading = true)
        composeRule.waitForIdle()
        composeRule.onNodeWithText(versionText).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesEmptyStateHasNoVersionFooter() {
        showGames(emptyList(), loading = false)
        composeRule.waitForIdle()
        composeRule.onNodeWithText(versionText).assertDoesNotExist()
    }

    private fun showAuth(state: AuthUiState) {
        val viewModel = mockk<AuthViewModel>(relaxed = true)
        every { viewModel.isAuthenticated } returns MutableStateFlow(false)
        every { viewModel.uiState } returns MutableStateFlow(state)
        composeRule.setContent {
            ConvocadosWearTheme { AuthScreen(onAuthenticated = {}, viewModel = viewModel) }
        }
    }

    private fun showGames(games: List<WearGameEntity>, loading: Boolean) {
        val viewModel = mockk<GamesViewModel>(relaxed = true)
        every { viewModel.uiState } returns MutableStateFlow(
            GamesUiState(
                games = games,
                suggestedGameId = games.firstOrNull()?.id,
                canScoreGameIds = games.map { it.id }.toSet(),
                isLoading = loading,
            ),
        )
        composeRule.setContent {
            ConvocadosWearTheme {
                GamesScreen(viewModel = viewModel, onGameSelected = {}, onSignOut = {})
            }
        }
    }

    private fun assertFooterReachable() {
        composeRule.waitForIdle()
        // The footer is the last list item; scroll it into view before checking
        // that it is displayed, exactly as a wearer would to read it.
        composeRule.onNode(hasScrollAction()).performScrollToNode(hasText(versionText))
        composeRule.waitForIdle()
        composeRule.onNodeWithText(versionText).assertIsDisplayed()
    }

    private fun assertInsideRoundBezel() {
        val bounds = composeRule.onNodeWithText(versionText)
            .fetchSemanticsNode("version line").boundsInRoot
        val density = composeRule.density
        val bezelInset = with(density) { ROUND_BEZEL_INSET.toPx() }
        val listInset = with(density) { ROUND_LIST_INSET.toPx() }
        val tolerance = with(density) { 2.dp.toPx() }
        val displayWidth = composeRule.onRoot().fetchSemanticsNode().boundsInRoot.width
        val minWidth = displayWidth - 2 * bezelInset - 2 * listInset - tolerance
        // The repo's bezel-safe invariant for a list row: it occupies the band
        // left by the bezel plus roundListInset, so its centred text is not
        // clipped. A content-width row centred by the lazy column would be far
        // narrower; its box corners reaching the bezel near a pole is expected.
        assertTrue(
            ("version line spans %.1fpx, expected at least %.1fpx (display less the bezel " +
                "and the round list inset) — a row without " +
                "`Modifier.fillMaxWidth().roundListInset()` would be clipped or centred")
                .format(bounds.width, minWidth),
            bounds.width >= minWidth,
        )
    }

    private fun assertInsideSquareDisplay() {
        val bounds = composeRule.onNodeWithText(versionText)
            .fetchSemanticsNode("version line").boundsInRoot
        val display = composeRule.onRoot().fetchSemanticsNode().boundsInRoot
        assertTrue(
            "version line starts outside the square display: ${bounds.left} < ${display.left}",
            bounds.left >= display.left - 1f,
        )
        assertTrue(
            "version line runs past the square display: ${bounds.right} > ${display.right}",
            bounds.right <= display.right + 1f,
        )
    }

    private val game = WearGameEntity(
        id = "e1", title = "Friday football", location = "Field",
        dateTime = "2026-08-28T18:00:00Z", sport = "Soccer", maxPlayers = 10, playerCount = 8,
        teamOneName = "Team 1", teamTwoName = "Team 2", isRecurring = false, type = "owned",
    )
}
