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
        ruleVersion: String? = null,
        data: List<LeaderboardCrew> = crews,
    ) {
        composeRule.setContent {
            var tab by remember { mutableIntStateOf(0) }
            MaterialTheme {
                SeasonStandingsSection(table, showPlayers, data, ruleVersion, "Ana", tab, { tab = it })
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
    fun `season-v2 labels half rounds as Half and a ninth round as Not counted`() {
        val v2Crew = LeaderboardCrew(
            rank = 1,
            crewId = "crew-v2",
            name = "Red",
            points = 9.0,
            roundsCounted = 6,
            roundsRepresented = 9,
            gameScores = listOf(
                LeaderboardCrewScore("g1", 3.0, true, 1.0),
                LeaderboardCrewScore("g7", 2.0, false, 0.5),
                LeaderboardCrewScore("g8", 2.0, false, 0.5),
                LeaderboardCrewScore("g9", 1.0, false, 0.0),
            ),
        )
        show(showPlayers = false, ruleVersion = "season-v2", data = listOf(v2Crew))

        composeRule.onNodeWithText("Full").assertIsDisplayed()
        composeRule.onAllNodesWithText("Half").assertCountEquals(2)
        composeRule.onNodeWithText("Not counted").assertIsDisplayed()
        // v2 rounds = every credited round (full + half), not the counted/represented fraction.
        composeRule.onNodeWithText("3 Rounds").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("The best six count fully, the next two count half").assertIsDisplayed()
    }

    @Test
    fun `season-v1 keeps the counted-represented rounds and the legacy counted flag`() {
        val v1Crew = LeaderboardCrew(
            rank = 1,
            crewId = "crew-v1",
            name = "Blue",
            points = 12.0,
            roundsCounted = 6,
            roundsRepresented = 8,
            gameScores = listOf(
                LeaderboardCrewScore("g1", 3.0, true, null),
                LeaderboardCrewScore("g9", 1.0, false, null),
            ),
        )
        show(showPlayers = false, ruleVersion = "season-v1", data = listOf(v1Crew))

        composeRule.onNodeWithText("Full").assertIsDisplayed()
        composeRule.onNodeWithText("Not counted").assertIsDisplayed()
        composeRule.onAllNodesWithText("Half").assertCountEquals(0)
        composeRule.onNodeWithText("6/8 Rounds").assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Games counted / games represented").assertIsDisplayed()
    }

    @Test
    fun `a Crew with no game scores renders no round chips`() {
        show(showPlayers = false, data = listOf(LeaderboardCrew(rank = 1, crewId = "empty", name = "Empty")))

        composeRule.onAllNodesWithText("Full").assertCountEquals(0)
        composeRule.onAllNodesWithText("Half").assertCountEquals(0)
        composeRule.onAllNodesWithText("Not counted").assertCountEquals(0)
        composeRule.onNodeWithText("0/0 Rounds").assertIsDisplayed()
    }
}
