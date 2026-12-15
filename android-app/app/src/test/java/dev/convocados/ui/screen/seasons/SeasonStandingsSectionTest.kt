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
        crewsOverride: List<LeaderboardCrew>? = null,
        ruleVersion: String? = null,
    ) {
        val shownCrews = crewsOverride ?: crews
        composeRule.setContent {
            var tab by remember { mutableIntStateOf(0) }
            MaterialTheme {
                SeasonStandingsSection(table, showPlayers, shownCrews, "Ana", tab, { tab = it }, ruleVersion = ruleVersion)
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

    private fun scoredCrew() = LeaderboardCrew(
        rank = 1,
        crewId = "crew-1",
        name = "Red",
        points = 19.0,
        roundsCounted = 6,
        roundsRepresented = 9,
        gameScores = listOf(
            LeaderboardCrewScore("g1", 3.0, counted = true, credit = 1.0),
            LeaderboardCrewScore("g2", 3.0, counted = true, credit = 1.0),
            LeaderboardCrewScore("g3", 3.0, counted = true, credit = 1.0),
            LeaderboardCrewScore("g4", 3.0, counted = true, credit = 1.0),
            LeaderboardCrewScore("g5", 3.0, counted = true, credit = 1.0),
            LeaderboardCrewScore("g6", 3.0, counted = true, credit = 1.0),
            LeaderboardCrewScore("g7", 2.0, counted = false, credit = 0.5),
            LeaderboardCrewScore("g8", 2.0, counted = false, credit = 0.5),
            LeaderboardCrewScore("g9", 1.0, counted = false, credit = 0.0),
        ),
    )

    @Test
    fun `season-v2 labels half and not-counted rounds and uses the v2 rounds tooltip`() {
        show(showPlayers = false, crewsOverride = listOf(scoredCrew()), ruleVersion = "season-v2")
        composeRule.onAllNodesWithText("3 · Full").assertCountEquals(6)
        composeRule.onAllNodesWithText("2 · Half").assertCountEquals(2)
        composeRule.onNodeWithText("1 · Not counted").assertExists()
        composeRule.onNodeWithTag("season-standings-crew-score-crew-1-9").assertDoesNotExist()
        composeRule.onNodeWithTag("season-standings-crew-score-crew-1-8").assertExists()
        composeRule.onNodeWithText("8 Rounds · The best six count fully, the next two count half").assertIsDisplayed()
    }

    @Test
    fun `season-v1 keeps the counted over represented rounds line`() {
        show(showPlayers = false, crewsOverride = listOf(scoredCrew()), ruleVersion = "season-v1")
        composeRule.onNodeWithText("6/9 Rounds · Games counted / games represented").assertIsDisplayed()
    }
}
