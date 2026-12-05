package dev.convocados.wear.ui

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import dev.convocados.wear.data.local.entity.WearGameEntity
import dev.convocados.wear.ui.screen.games.GamesScreen
import dev.convocados.wear.ui.screen.games.GamesUiState
import dev.convocados.wear.ui.screen.games.GamesViewModel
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
        val density = composeRule.density
        val bezelInset = with(density) { ROUND_BEZEL_INSET.toPx() }
        val listInset = with(density) { ROUND_LIST_INSET.toPx() }
        val tolerance = with(density) { 2.dp.toPx() }

        assertTrue(
            ("the games row starts %.1fpx from the left, expected no more than %.1fpx " +
                "(bezel %.1fpx + list inset %.1fpx) — the scaffold's horizontal padding is " +
                "being paid on top of the list inset again")
                .format(row.left, bezelInset + listInset + tolerance, bezelInset, listInset),
            row.left <= bezelInset + listInset + tolerance,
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
