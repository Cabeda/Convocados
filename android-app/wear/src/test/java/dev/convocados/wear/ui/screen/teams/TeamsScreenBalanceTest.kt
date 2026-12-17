package dev.convocados.wear.ui.screen.teams

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import dev.convocados.wear.data.api.TeamBalance
import dev.convocados.wear.data.local.entity.WearPlayerEntity
import dev.convocados.wear.ui.assertRowInsideBezel
import dev.convocados.wear.ui.boundsOf
import dev.convocados.wear.ui.screen.settings.GameSettingsUiState
import dev.convocados.wear.ui.screen.settings.GameSettingsViewModel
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

/**
 * GH #2070 — the teams screen shows the server-gated win-chance line from web
 * and phone. Wear is authored on two layout axes: the line must render on round
 * and square, and stay inside the bezel on the smallest round (CODING_STANDARDS
 * → Wear UI: verify on round and square).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TeamsScreenBalanceTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val balanceLine = "Team 1 52% · 48% Team 2 · Balanced"

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `round displays the balance line inside the bezel`() {
        render(stateWithBalance())

        composeRule.onNodeWithTag("team-balance").assertIsDisplayed().assertTextEquals(balanceLine)
        assertRowInsideBezel(
            composeRule,
            "balance line",
            boundsOf(composeRule, "balance line", hasTestTag("team-balance")),
        )
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun `square displays the balance line`() {
        render(stateWithBalance())

        composeRule.onNodeWithTag("team-balance").assertIsDisplayed().assertTextEquals(balanceLine)
    }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun `small round displays the balance line inside the bezel`() {
        render(stateWithBalance())

        composeRule.onNodeWithTag("team-balance").assertIsDisplayed().assertTextEquals(balanceLine)
        assertRowInsideBezel(
            composeRule,
            "balance line",
            boundsOf(composeRule, "balance line", hasTestTag("team-balance")),
        )
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `no line when the server withholds the balance`() {
        render(stateWithBalance().copy(teamBalance = null))

        composeRule.onNodeWithTag("team-balance").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `no line when the percent is malformed`() {
        render(stateWithBalance().copy(teamBalance = TeamBalance(percent = listOf(52), balanced = true)))

        composeRule.onNodeWithTag("team-balance").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `unbalanced draw omits the Balanced suffix`() {
        render(
            stateWithBalance().copy(
                teamBalance = TeamBalance(percent = listOf(61, 39), balanced = false),
            )
        )

        composeRule.onNodeWithTag("team-balance").assertTextEquals("Team 1 61% · 39% Team 2")
    }

    private fun stateWithBalance() = TeamsUiState(
        teamOneName = "Team 1",
        teamTwoName = "Team 2",
        teamOnePlayers = listOf(WearPlayerEntity("p1", "event1", "Alice", 0, "teamOne")),
        teamTwoPlayers = listOf(WearPlayerEntity("p2", "event1", "Bob", 0, "teamTwo")),
        isLoading = false,
        teamBalance = TeamBalance(percent = listOf(52, 48), balanced = true),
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
                        eventId = "event1",
                        viewModel = teamsViewModel,
                        settingsViewModel = settingsViewModel,
                    )
                }
            }
        }
        composeRule.waitForIdle()
    }
}
