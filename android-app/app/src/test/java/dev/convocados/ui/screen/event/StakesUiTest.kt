package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.StakesCrew
import dev.convocados.data.api.StakesLineupPlayer
import dev.convocados.data.api.StakesPlayer
import dev.convocados.data.api.StakesPreview
import dev.convocados.data.api.StakesScenario
import dev.convocados.data.api.TeamMember
import dev.convocados.data.api.TeamResult
import dev.convocados.ui.screen.event.story.CrewChip
import dev.convocados.ui.screen.event.story.PlayerStakeView
import dev.convocados.ui.screen.event.story.StakesSheet
import dev.convocados.ui.screen.event.story.TeamsSection
import dev.convocados.ui.screen.event.story.TeamsUi
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** "What's at stake": the entry under the teams, the sheet and its toggle, the crew names and the pitch chips. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h900dp")
class StakesUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun scenario(outcome: String, ana: Int, bruno: Int) = StakesScenario(
        outcome = outcome,
        players = listOf(
            StakesPlayer("Ana", "teamOne", "c1", "Reds", contribution = ana, rpDelta = if (ana == 3) 4 else -2),
            StakesPlayer("Bruno", "teamTwo", "c2", "Blues", contribution = bruno, rpDelta = 1),
        ),
        crews = listOf(
            StakesCrew("c1", "Reds", roundScore = ana, positionBefore = 2, positionAfter = if (ana == 3) 1 else 2, passed = if (ana == 3) 1 else 0),
            StakesCrew("c2", "Blues", roundScore = bruno, positionBefore = 1, positionAfter = if (ana == 3) 2 else 1, passed = if (ana == 3) -1 else 0),
        ),
    )

    private val preview = StakesPreview(
        seasonId = "s", seasonName = "Autumn", rankEnabled = true, roundAvailable = true, roundsCounted = 3, viewerName = "Ana",
        lineup = listOf(StakesLineupPlayer("Ana", "teamOne", "c1", "Reds", true), StakesLineupPlayer("Bruno", "teamTwo", "c2", "Blues", true)),
        scenarios = listOf(scenario("teamOne", 3, 0), scenario("draw", 1, 1), scenario("teamTwo", 0, 3)),
    )

    private val teams = listOf(
        TeamResult("t0", "Lions", listOf(TeamMember("a", "Ana", 0, slot = 0))),
        TeamResult("t1", "Tigers", listOf(TeamMember("b", "Bruno", 0, slot = 0))),
    )

    private fun themed(content: @androidx.compose.runtime.Composable () -> Unit) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) { Surface { Column { content() } } }
    }

    private fun sheet(data: StakesPreview, onScenario: (Int) -> Unit = {}, index: Int = 0, onDismiss: () -> Unit = {}): @androidx.compose.runtime.Composable () -> Unit = {
        StakesSheet(
            data = data, scenarioIndex = index, onScenario = onScenario, teamNames = "Lions" to "Tigers",
            crewOf = { mapOf("Ana" to "Reds", "Bruno" to "Blues")[it] },
            stakes = mapOf("Ana" to PlayerStakeView(3, 4, false), "Bruno" to PlayerStakeView(0, 1, false)),
            liveCrewScore = emptyMap(), onDismiss = onDismiss,
        )
    }

    @Test fun `the sheet names each result after the team and shows the standings under the chosen one`() {
        themed(sheet(preview))
        composeRule.onNodeWithTag("stakes-outcome-teamOne").assertIsDisplayed().assertIsSelected()
        composeRule.onNode(hasText("Lions win")).assertIsDisplayed()
        composeRule.onNode(hasText("Draw")).assertIsDisplayed()
        composeRule.onNode(hasText("Tigers win")).assertIsDisplayed()
        composeRule.onNode(hasText("Reds 3 pts #1 of the table ▲1")).assertIsDisplayed()
        composeRule.onNode(hasText("Blues 0 pts #2 of the table ▼1")).assertIsDisplayed()
    }

    @Test fun `choosing a result tells the page which one`() {
        val chosen = mutableListOf<Int>()
        themed(sheet(preview, onScenario = { chosen += it }))
        composeRule.onNodeWithTag("stakes-outcome-teamTwo").performClick()
        assertEquals(listOf(2), chosen)
    }

    @Test fun `the viewer sees their own Rank movement and their points`() {
        themed(sheet(preview))
        composeRule.onNodeWithTag("stakes-you").assertIsDisplayed()
        composeRule.onNode(hasText("+4 RP · 3 pts")).assertIsDisplayed()
    }

    @Test fun `a season with no round left says the table cannot change`() {
        themed(sheet(preview.copy(roundAvailable = false, scenarios = emptyList())))
        composeRule.onNodeWithTag("stakes-no-round").assertIsDisplayed()
        composeRule.onAllNodesWithTag("stakes-outcome-teamOne").assertCountEquals(0)
    }

    @Test fun `the close button leaves the sheet`() {
        var closed = false
        themed(sheet(preview, onDismiss = { closed = true }))
        composeRule.onNodeWithTag("stakes-close").performClick()
        assertEquals(true, closed)
    }

    private fun ui(hasStakes: Boolean, chips: List<List<CrewChip>>? = null) = TeamsUi(
        teams = teams, sport = "football-5v5", viewerTeam = null, viewerName = null, canMove = false, ratings = null,
        positions = emptyMap(), playerIds = emptyMap(), drawnEarly = false, arrived = null,
        crews = mapOf("Ana" to "Reds", "Bruno" to "Tigers"), hasStakes = hasStakes, crewChips = chips,
    )

    @Test fun `the teams block offers What's at stake only when there is one, and opens it`() {
        var opened = 0
        var has by mutableStateOf(false)
        themed { TeamsSection(ui(has), TeamViewMode.List, {}, { _, _, _ -> }, onProfile = {}, onOpenStakes = { opened++ }) }
        composeRule.onAllNodesWithTag("stakes-open").assertCountEquals(0)
        has = true
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("stakes-open").performClick()
        assertEquals(1, opened)
    }

    @Test fun `a crew shows under its person, unless it is only the team's own name`() {
        themed { TeamsSection(ui(true), TeamViewMode.List, {}, { _, _, _ -> }, onProfile = {}) }
        composeRule.onNode(hasText("Reds")).assertIsDisplayed()
        // Bruno's crew is called "Tigers", which is what his column is called: it would only repeat the heading.
        composeRule.onAllNodes(hasText("Tigers")).assertCountEquals(1)
    }

    private val chips = listOf(listOf(CrewChip("c1", "Reds", 3.0, 1, 1)), listOf(CrewChip("c2", "Blues", 0.0, 2, -1)))

    @Test fun `on a phone the pitch has no crew chips`() {
        themed { TeamsSection(ui(true, chips), TeamViewMode.Field, {}, { _, _, _ -> }, onProfile = {}) }
        composeRule.onAllNodesWithTag("crew-chips").assertCountEquals(0)
    }

    @Test @Config(qualifiers = "w720dp-h900dp")
    fun `on a tablet the pitch shows each team's crews with their score, place and movement`() {
        themed { TeamsSection(ui(true, chips), TeamViewMode.Field, {}, { _, _, _ -> }, onProfile = {}) }
        composeRule.onNodeWithTag("crew-chips").assertIsDisplayed()
        composeRule.onNode(hasText("Reds 3 pts ▲1 · #1")).assertIsDisplayed()
        composeRule.onNode(hasText("Blues 0 pts ▼1 · #2")).assertIsDisplayed()
    }
}
