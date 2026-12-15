package dev.convocados.wear.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollToNode
import dev.convocados.wear.BuildConfig
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.ui.fixture.WearFixtures
import dev.convocados.wear.ui.fixture.WearGamesFixtureContent
import dev.convocados.wear.ui.screen.auth.AuthScreen
import dev.convocados.wear.ui.screen.auth.AuthUiState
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
import org.robolectric.annotation.GraphicsMode

/**
 * #2271: the build footer (`v<versionName> (<versionCode>)`) is the last
 * item of the auth and games lists — present in every branch of both lists
 * that is actually a list, inside the display horizontally on round, square
 * and small-round shapes, and absent from the non-list games states.
 * Fixed version values are injected so the asserted text is stable; the
 * `DefaultsToBuildConfig` cases pin the production wiring instead.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AppVersionFooterTest {

    @get:Rule
    val composeRule = createComposeRule()

    // ── Auth: the signed-out screen ─────────────────────────────────────

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun authGoogleBranchRoundShowsFooter() {
        renderAuth(AuthUiState())
        scrollToFooterAndAssertDisplayed()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun authGoogleBranchSquareShowsFooter() {
        renderAuth(AuthUiState())
        scrollToFooterAndAssertDisplayed()
    }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun authSmallRoundShowsFooter() {
        renderAuth(AuthUiState())
        scrollToFooterAndAssertDisplayed()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun authEmailBranchWithErrorShowsFooter() {
        renderAuth(AuthUiState(showEmailLogin = true, error = "Login failed: boom"))
        scrollToFooterAndAssertDisplayed()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun authDefaultsToBuildConfigVersion() {
        renderAuth(AuthUiState(), fixedVersion = false)
        scrollToFooterAndAssertDisplayed(
            formatAppVersion(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
        )
    }

    // ── Games: the list signed-in wearers land on ───────────────────────

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesRoundShowsFooter() {
        renderGames(GamesUiState(games = listOf(game), isLoading = false))
        scrollToFooterAndAssertDisplayed()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun gamesSquareShowsFooter() {
        renderGames(GamesUiState(games = listOf(game), isLoading = false))
        scrollToFooterAndAssertDisplayed()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesDefaultsToBuildConfigVersion() {
        renderGames(GamesUiState(games = listOf(game), isLoading = false), fixedVersion = false)
        scrollToFooterAndAssertDisplayed(
            formatAppVersion(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE),
        )
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesEmptyStateHasNoFooter() {
        renderGames(GamesUiState(isLoading = false))

        composeRule.onNodeWithText(FOOTER_TEXT).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesLoadingStateHasNoFooter() {
        renderGames(GamesUiState(isLoading = true))

        composeRule.onNodeWithText(FOOTER_TEXT).assertDoesNotExist()
    }

    // ── The shared label and its games fixture mirror ───────────────────

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun labelDefaultsToBuildConfigVersion() {
        composeRule.setContent {
            ConvocadosWearTheme {
                Box(Modifier.fillMaxSize()) {
                    AppVersionLabel()
                }
            }
        }
        composeRule.waitForIdle()

        composeRule
            .onNodeWithText(formatAppVersion(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE))
            .assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun gamesFixtureShowsDeterministicFooter() {
        composeRule.setContent {
            ConvocadosWearTheme {
                WearGamesFixtureContent(games = WearFixtures.games, now = WearFixtures.now)
            }
        }
        composeRule.waitForIdle()

        scrollToFooterAndAssertDisplayed()
    }

    // ── Helpers ─────────────────────────────────────────────────────────

    private fun renderAuth(state: AuthUiState, fixedVersion: Boolean = true) {
        val viewModel = mockk<AuthViewModel>(relaxed = true)
        every { viewModel.isAuthenticated } returns MutableStateFlow(false)
        every { viewModel.uiState } returns MutableStateFlow(state)

        composeRule.setContent {
            ConvocadosWearTheme {
                if (fixedVersion) {
                    AuthScreen(
                        onAuthenticated = {},
                        viewModel = viewModel,
                        appVersionName = FIXED_VERSION_NAME,
                        appVersionCode = FIXED_VERSION_CODE,
                    )
                } else {
                    AuthScreen(onAuthenticated = {}, viewModel = viewModel)
                }
            }
        }
        composeRule.waitForIdle()
    }

    private fun renderGames(state: GamesUiState, fixedVersion: Boolean = true) {
        val viewModel = mockk<GamesViewModel>(relaxed = true)
        every { viewModel.uiState } returns MutableStateFlow(state)

        composeRule.setContent {
            ConvocadosWearTheme {
                if (fixedVersion) {
                    GamesScreen(
                        viewModel = viewModel,
                        onGameSelected = {},
                        onSignOut = {},
                        appVersionName = FIXED_VERSION_NAME,
                        appVersionCode = FIXED_VERSION_CODE,
                    )
                } else {
                    GamesScreen(viewModel = viewModel, onGameSelected = {}, onSignOut = {})
                }
            }
        }
        composeRule.waitForIdle()
    }

    private fun scrollToFooterAndAssertDisplayed(expected: String = FOOTER_TEXT) {
        composeRule.onNode(hasScrollAction()).performScrollToNode(hasText(expected))
        composeRule.waitForIdle()

        val footer = composeRule.onNodeWithText(expected)
            .assertIsDisplayed()
            .fetchSemanticsNode("app version footer")
            .boundsInRoot
        val root = composeRule.onRoot().fetchSemanticsNode().boundsInRoot
        val tolerance = 2f

        assertTrue(
            "footer \"$expected\" bounds $footer escape the display $root horizontally — " +
                "clipped by the bezel on round or by the edge on square",
            footer.left >= root.left - tolerance && footer.right <= root.right + tolerance,
        )
    }

    private val game = WearGameEntity(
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

    private companion object {
        const val FIXED_VERSION_NAME = "1.0.2"
        const val FIXED_VERSION_CODE = 29946270
        const val FOOTER_TEXT = "v1.0.2 (29946270)"
    }
}
