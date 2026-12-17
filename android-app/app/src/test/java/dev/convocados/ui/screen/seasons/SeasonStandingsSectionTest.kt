package dev.convocados.ui.screen.seasons

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import dev.convocados.data.api.LeaderboardCrew
import dev.convocados.data.api.LeaderboardCrewScore
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Player and Crew tabs: one visible at a time, same data and order. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class SeasonStandingsSectionTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val table = SeasonTable(
        rows = listOf(
            SeasonTableRow("Ana", place = 1, rp = 6, tier = 2, played = 3, wins = 2),
            SeasonTableRow("Bruno", place = 2, rp = 3, tier = 1, played = 3, wins = 1),
        ),
        edges = listOf(0.0, 2.0, 5.0),
        showDetails = true,
    )
    private val crews = listOf(
        LeaderboardCrew(rank = 1, crewId = "crew-1", name = "Red", points = 10.0),
        LeaderboardCrew(rank = 2, crewId = "crew-2", name = "Blue", points = 8.0),
    )

    private fun show(
        showPlayers: Boolean = true,
        crews: List<LeaderboardCrew> = this.crews,
        ruleVersion: String? = null,
    ) {
        composeRule.setContent {
            var tab by remember { mutableIntStateOf(0) }
            MaterialTheme {
                SeasonStandingsSection(table, showPlayers, crews, "Ana", tab, { tab = it }, ruleVersion = ruleVersion)
            }
        }
    }

    @Test
    fun `defaults to the Player tab and switches to Crews without mixing the two`() {
        show()
        composeRule.onNodeWithText("Season standings").assertIsDisplayed()
        composeRule.onNodeWithTag("season-standings-player").assertExists()
        composeRule.onNodeWithText("Ana (you)").assertExists()
        composeRule.onNodeWithText("Red").assertDoesNotExist()
        composeRule.onNodeWithText("Crews").performClick()
        composeRule.onNodeWithTag("season-standings-player").assertDoesNotExist()
        composeRule.onNodeWithTag("season-standings-crew-crew-1").assertExists()
        composeRule.onNodeWithText("Red").assertIsDisplayed()
        composeRule.onNodeWithText("10.00").assertIsDisplayed()
        composeRule.onNodeWithText("Players").performClick()
        composeRule.onNodeWithTag("season-standings-crew-crew-1").assertDoesNotExist()
        composeRule.onNodeWithText("Ana (you)").assertExists()
    }

    @Test
    fun `the Crew list keeps the server order under the tab`() {
        show()
        composeRule.onNodeWithText("Crews").performClick()
        val red = composeRule.onNodeWithTag("season-standings-crew-crew-1").getUnclippedBoundsInRoot()
        val blue = composeRule.onNodeWithTag("season-standings-crew-crew-2").getUnclippedBoundsInRoot()
        assertTrue("Red is above Blue", red.top < blue.top)
    }

    @Test
    fun `a Crew-only Season shows no tabs and still renders the Crew list`() {
        show(showPlayers = false)
        composeRule.onAllNodesWithText("Players").assertCountEquals(0)
        composeRule.onAllNodesWithText("Crews").assertCountEquals(0)
        composeRule.onNodeWithTag("season-standings-player").assertDoesNotExist()
        composeRule.onNodeWithTag("season-standings-crew-crew-1").assertExists()
        composeRule.onNodeWithText("Red").assertIsDisplayed()
    }

    @Test
    fun `v2 chips label full, half and not counted, and rounds carry the v2 tooltip`() {
        val crew = LeaderboardCrew(
            rank = 1, crewId = "v2", name = "Red", points = 19.0,
            roundsCounted = 6, roundsRepresented = 8,
            gameScores = listOf(
                LeaderboardCrewScore("g1", 3.0, true, 1.0),
                LeaderboardCrewScore("g2", 1.0, false, 0.5),
                LeaderboardCrewScore("g3", 2.0, false, 0.0),
            ),
        )
        show(crews = listOf(crew), ruleVersion = SEASON_RULE_V2)
        composeRule.onNodeWithText("Crews").performClick()
        composeRule.onNodeWithTag("season-standings-crew-v2").assertIsDisplayed()
        composeRule.onAllNodesWithText("Full").assertCountEquals(1)
        composeRule.onAllNodesWithText("Half").assertCountEquals(1)
        composeRule.onAllNodesWithText("Not counted").assertCountEquals(1)
        composeRule.onNodeWithTag("crew-rounds-v2", useUnmergedTree = true).assertTextEquals("2 Rounds")
        composeRule.onNodeWithContentDescription("The best six count fully, the next two count half").assertExists()
    }

    @Test
    fun `v3 rounds carry the credited count and the v3 tooltip`() {
        val crew = LeaderboardCrew(
            rank = 1, crewId = "v3", name = "Red", points = 10.0,
            roundsCounted = 3, roundsRepresented = 4,
            gameScores = listOf(
                LeaderboardCrewScore("g1", 3.0, true, 1.0),
                LeaderboardCrewScore("g2", 3.0, true, 1.0),
                LeaderboardCrewScore("g3", 3.0, true, 1.0),
                LeaderboardCrewScore("g4", 1.0, false, 0.5),
            ),
        )
        show(crews = listOf(crew), ruleVersion = "season-v3")
        composeRule.onNodeWithText("Crews").performClick()
        composeRule.onNodeWithTag("crew-rounds-v3", useUnmergedTree = true).assertTextEquals("4 Rounds")
        composeRule.onNodeWithContentDescription("The best games count fully, the rest count half").assertExists()
    }

    @Test
    fun `v1 and absent rule keep counted over represented rounds and the v1 tooltip`() {
        val crew = LeaderboardCrew(
            rank = 1, crewId = "v1", name = "Blue", points = 12.0,
            roundsCounted = 6, roundsRepresented = 9,
            gameScores = listOf(
                LeaderboardCrewScore("g1", 3.0, true, 1.0),
                LeaderboardCrewScore("g2", 2.0, false, 0.0),
            ),
        )
        show(crews = listOf(crew), ruleVersion = "season-v1")
        composeRule.onNodeWithText("Crews").performClick()
        composeRule.onNodeWithTag("crew-rounds-v1", useUnmergedTree = true).assertTextEquals("6/9 Rounds")
        composeRule.onNodeWithContentDescription("Games counted / games represented").assertExists()
        composeRule.onAllNodesWithText("Full").assertCountEquals(1)
        composeRule.onAllNodesWithText("Not counted").assertCountEquals(1)
    }

    @Test
    fun `a legacy score without credit falls back to the counted flag`() {
        val crew = LeaderboardCrew(
            rank = 1, crewId = "legacy", name = "Old",
            gameScores = listOf(
                LeaderboardCrewScore("g1", 3.0, true, null),
                LeaderboardCrewScore("g2", 1.0, false, null),
            ),
        )
        show(crews = listOf(crew))
        composeRule.onNodeWithText("Crews").performClick()
        composeRule.onAllNodesWithText("Full").assertCountEquals(1)
        composeRule.onAllNodesWithText("Not counted").assertCountEquals(1)
    }

    @Test
    fun `an empty game list shows no chips and a zero rounds line`() {
        val crew = LeaderboardCrew(
            rank = 1, crewId = "empty", name = "Empty",
            roundsCounted = 0, roundsRepresented = 0, gameScores = emptyList(),
        )
        show(crews = listOf(crew), ruleVersion = SEASON_RULE_V2)
        composeRule.onNodeWithText("Crews").performClick()
        composeRule.onNodeWithTag("crew-game-scores-empty").assertDoesNotExist()
        composeRule.onNodeWithTag("crew-rounds-empty", useUnmergedTree = true).assertTextEquals("0 Rounds")
    }
}
