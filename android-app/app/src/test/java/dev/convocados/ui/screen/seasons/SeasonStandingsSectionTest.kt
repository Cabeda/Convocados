package dev.convocados.ui.screen.seasons

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import dev.convocados.data.api.LeaderboardCrew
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

    private fun show(showPlayers: Boolean = true) {
        composeRule.setContent {
            var tab by remember { mutableIntStateOf(0) }
            MaterialTheme {
                SeasonStandingsSection(table, showPlayers, crews, "Ana", tab, { tab = it })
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
}
