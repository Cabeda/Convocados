package dev.convocados.wear.ui.screen.teams

import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollToNode
import dev.convocados.wear.data.api.TeamBalance
import dev.convocados.wear.data.local.entity.WearPlayerEntity
import dev.convocados.wear.ui.assertNotLineLimited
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
 * GH #2070 — the Wear teams screen shows each side's win chance as one short
 * line under the Teams heading, with the same wording web and phone use:
 * "Team 1 52% · 48% Team 2 · Balanced" (suffix only inside the balance band).
 *
 * The line is absent whenever the server sends no balance (teams undrawn,
 * ratings untracked, competitive data hidden, a move in flight) and for a
 * malformed percent. Verified on round, square and small-round displays
 * (CODING_STANDARDS → Wear UI: verify on round and square): the row carries
 * the round-safe inset and its text wraps instead of clipping.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TeamsScreenBalanceTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val balancedLine = "Ninjas 52% · 48% Gunas · Balanced"
    private val unbalancedLine = "Ninjas 61% · 39% Gunas"

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `round display shows the balanced line inside the bezel`() {
        render(state(balance = TeamBalance(percent = listOf(52, 48), balanced = true))

        scrollTo(balancedLine)
        composeRule.onNodeWithText(balancedLine).assertExists()
        assertRowInsideBezel(composeRule, "team balance", boundsOf(composeRule, "team balance", hasText(balancedLine)))
        assertNotLineLimited(composeRule, "team balance", hasText(balancedLine))
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun `square display shows the unbalanced line without the balanced suffix`() {
        render(state(balance = TeamBalance(percent = listOf(61, 39), balanced = false))

        scrollTo(unbalancedLine)
        composeRule.onNodeWithText(unbalancedLine).assertExists()
        composeRule.onNodeWithText("$unbalancedLine · Balanced").assertDoesNotExist()
        assertNotLineLimited(composeRule, "team balance", hasText(unbalancedLine))
    }

    @Test
    @Config(qualifiers = "w227dp-h227dp-round")
    fun `small round display still shows the balance line`() {
        render(state(balance = TeamBalance(percent = listOf(52, 48), balanced = true))

        scrollTo(balancedLine)
        composeRule.onNodeWithText(balancedLine).assertExists()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `no balance from the server hides the line`() {
        render(state(balance = null))

        composeRule.onNodeWithText(balancedLine).assertDoesNotExist()
        composeRule.onNodeWithText(unbalancedLine).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `a malformed percent hides the line`() {
        render(state(balance = TeamBalance(percent = listOf(52), balanced = true))

        composeRule.onNodeWithText("Ninjas 52%").assertDoesNotExist()
    }

    private fun state(balance: TeamBalance?) = TeamsUiState(
        teamOneName = "Ninjas",
        teamTwoName = "Gunas",
        teamOnePlayers = listOf(player("p1", "teamOne", 0, "Ana Filipa Rodrigues")),
        teamTwoPlayers = listOf(player("p2", "teamTwo", 1, "Carlos Eduardo Ferreira")),
        isLoading = false,
        teamBalance = balance,
    )

    private fun scrollTo(text: String) {
        composeRule.onNode(hasScrollAction()).performScrollToNode(hasText(text, substring = true))
        composeRule.waitForIdle()
    }

    private fun render(state: TeamsUiState) {
        val teamsViewModel = mockk<TeamsViewModel>(relaxed = true)
        every { teamsViewModel.uiState } returns MutableStateFlow(state)
        val settingsViewModel = mockk<GameSettingsViewModel>(relaxed = true)
        every { settingsViewModel.uiState } returns
            MutableStateFlow(GameSettingsUiState(isLoading = false, canScheduleExact = true))

        composeRule.setContent {
            ConvocadosWearTheme {
                TeamsScreen(
                    eventId = "event-1",
                    viewModel = teamsViewModel,
                    settingsViewModel = settingsViewModel,
                )
            }
        }
        composeRule.waitForIdle()
    }

    private fun player(id: String, team: String, order: Int, name: String) =
        WearPlayerEntity(id = id, eventId = "event-1", name = name, order = order, teamAssignment = team)
}
