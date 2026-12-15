package dev.convocados.wear.ui.screen.games

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Before/after pair for the stuck offline-action surface (#1457). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w390dp-h390dp-round")
class GamesScreenStuckScreenshotTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun beforeNoStuckActions() = shot("round_games_stuck_before", 0)

    @Test
    fun afterStuckActions() = shot("round_games_stuck_after", 2)

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun squareAfterStuckActions() = shot("square_games_stuck_after", 2)

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun smallRoundAfterStuckActions() = shot("small_round_games_stuck_after", 2)

    @Test
    fun roundConfirmsDiscard() = shot("round_games_stuck_confirm", 2, confirming = true)

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun squareConfirmsDiscard() = shot("square_games_stuck_confirm", 2, confirming = true)

    private fun shot(name: String, stuck: Int, confirming: Boolean = false) {
        val viewModel = mockk<GamesViewModel>(relaxed = true)
        every { viewModel.uiState } returns MutableStateFlow(
            GamesUiState(
                games = listOf(game), suggestedGameId = game.id, canScoreGameIds = setOf(game.id),
                isLoading = false, pendingSyncCount = 1, stuckCount = stuck, confirmingDiscard = confirming,
            ),
        )
        composeRule.setContent {
            ConvocadosWearTheme {
                GamesScreen(
                    viewModel = viewModel,
                    onGameSelected = {},
                    onSignOut = {},
                    // Fixed so the goldens stay stable across builds (#2271).
                    appVersionName = "1.0.2",
                    appVersionCode = 29946270,
                )
            }
        }
        composeRule.onRoot().captureRoboImage("src/test/screenshots/shapes/$name.png")
    }

    private val game = WearGameEntity(
        id = "e1", title = "Friday football", location = "Field",
        dateTime = "2026-08-28T18:00:00Z", sport = "Soccer", maxPlayers = 10, playerCount = 8,
        teamOneName = "Team 1", teamTwoName = "Team 2", isRecurring = false, type = "owned",
    )
}
