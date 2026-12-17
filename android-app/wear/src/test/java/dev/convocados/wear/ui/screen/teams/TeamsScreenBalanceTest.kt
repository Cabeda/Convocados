package dev.convocados.wear.ui.screen.teams

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.matchParentSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import dev.convocados.wear.data.api.TeamBalance
import dev.convocados.wear.ui.RoundListContentReferenceRow
import dev.convocados.wear.ui.assertRowInsideBezel
import dev.convocados.wear.ui.boundsOf
import dev.convocados.wear.ui.screen.settings.GameSettingsUiState
import dev.convocados.wear.ui.screen.settings.GameSettingsViewModel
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
 * The win-chance line is a new full-width row on the teams screen. Like every
 * other row there it must carry `roundListInset()`: on a round display a plain
 * full-width Text is clipped mid-line by the bezel, while on a square display
 * the inset is a documented no-op and the row must still fill the screen. A fix
 * written against only one shape silently no-ops on the other, so both shapes
 * (including a small round watch) are asserted here.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TeamsScreenBalanceTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val balanced = TeamBalance(percent = listOf(52, 48), balanced = true)
    private val lineMatcher = hasText("52% · 48%", substring = true)

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `round display shows the balanced line inside the bezel`() {
        render(state(balanced))

        composeRule.onNode(lineMatcher).assertExists()
        composeRule.onNode(hasText("· Balanced", substring = true)).assertExists()
        assertRowInsideBezel(composeRule, "balance line", boundsOf(composeRule, "balance line", lineMatcher))
    }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun `small round display shows the balanced line inside the bezel`() {
        render(state(balanced))

        composeRule.onNode(lineMatcher).assertExists()
        assertRowInsideBezel(composeRule, "balance line", boundsOf(composeRule, "balance line", lineMatcher))
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun `square display shows the balance line filling the display`() {
        render(state(balanced))

        composeRule.onNode(lineMatcher).assertExists()
        val displayWidth = composeRule.onRoot().fetchSemanticsNode().size.width.toFloat()
        val bounds = boundsOf(composeRule, "balance line", lineMatcher)
        val fraction = bounds.width / displayWidth
        assertTrue(
            ("balance line spans %.1f%% of a square display, expected >= %.1f%% — the " +
                "round-only inset must not shrink it").format(fraction * 100, MIN_SQUARE_FILL_FRACTION * 100),
            fraction >= MIN_SQUARE_FILL_FRACTION,
        )
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `a lopsided draw shows both percents without the balanced label`() {
        render(state(TeamBalance(percent = listOf(72, 28), balanced = false)))

        composeRule.onNode(hasText("72%", substring = true)).assertExists()
        composeRule.onNode(hasText("28%", substring = true)).assertExists()
        composeRule.onNode(hasText("Balanced", substring = true)).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `no balance means no win-chance line`() {
        render(state(null))

        composeRule.onNode(hasText("%", substring = true)).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `unnamed teams fall back to the generic labels`() {
        render(state(balanced).copy(teamOneName = "", teamTwoName = ""))

        composeRule.onNode(hasText("Team 1 52% · 48% Team 2", substring = true)).assertExists()
    }

    private fun state(balance: TeamBalance?) = TeamsUiState(
        teamOneName = "Ninjas",
        teamTwoName = "Gunas",
        teamBalance = balance,
        isLoading = false,
    )

    private fun render(state: TeamsUiState) {
        val teamsViewModel = mockk<TeamsViewModel>(relaxed = true)
        every { teamsViewModel.uiState } returns MutableStateFlow(state)
        val settingsViewModel = mockk<GameSettingsViewModel>(relaxed = true)
        every { settingsViewModel.uiState } returns
            MutableStateFlow(GameSettingsUiState(isLoading = false, canScheduleExact = true))

        composeRule.setContent {
            ConvocadosWearTheme {
                Box(Modifier.fillMaxSize()) {
                    TeamsScreen(
                        eventId = "event-1",
                        viewModel = teamsViewModel,
                        settingsViewModel = settingsViewModel,
                    )
                    // Same measurement reference the other round-safe tests use.
                    Box(Modifier.matchParentSize()) { RoundListContentReferenceRow() }
                }
            }
        }
        composeRule.waitForIdle()
    }

    private companion object {
        const val MIN_SQUARE_FILL_FRACTION = 0.85f
    }
}
