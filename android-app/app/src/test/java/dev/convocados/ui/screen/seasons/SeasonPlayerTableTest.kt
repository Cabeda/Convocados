package dev.convocados.ui.screen.seasons

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.convocados.data.api.PlayerGameResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The shared Season player table (ADR 0058): shared Places, caption, the grid (every stat column, sortable headers), expandable rows, hidden data. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class SeasonPlayerTableTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val edges = listOf(0.0, 2.0, 5.0, 8.0, 11.0, 14.0)

    private val games = listOf(
        PlayerGameResult("g1", "2026-03-05T20:30:00.000Z", side = 1, ownScore = 3, opponentScore = 1, result = "W", rp = 3, goals = 2, assists = 0, mvp = true),
        PlayerGameResult("g2", "2026-03-12T20:30:00.000Z", side = 2, ownScore = 2, opponentScore = 2, result = "D", rp = 1, goals = 0, assists = 1, mvp = false),
    )

    private val rows = listOf(
        SeasonTableRow("Ana", place = 1, rp = 6, tier = 2, played = 3, wins = 2, draws = 0, losses = 1, goalsFor = 8, goalsAgainst = 4, goalDifference = 4, goals = 3, assists = 1, mvp = 1, decidedBy = "rp", games = games),
        SeasonTableRow("Bruno", place = 2, rp = 3, tier = 1, played = 2, wins = 1, losses = 1, decidedBy = null, goals = 5),
        SeasonTableRow("Carla", place = 2, rp = 3, tier = 1, played = 3, draws = 3, goalsFor = 6, goalsAgainst = 6, decidedBy = "rp"),
        SeasonTableRow("Dani", place = 4, rp = 0, tier = 0),
    )

    // Rows are one merged, clickable node for accessibility; the cells inside are reached through the unmerged tree.
    private fun tag(t: String) = composeRule.onNodeWithTag(t, useUnmergedTree = true)

    private fun show(table: SeasonTable = SeasonTable(rows, edges, showDetails = true), you: String? = "Ana") {
        composeRule.setContent {
            MaterialTheme { Column(Modifier.verticalScroll(rememberScrollState())) { SeasonPlayerTable(table = table, youName = you) } }
        }
    }

    @Test
    fun `rows that tie on every criterion show the same Place`() {
        show()
        tag("season-place-Ana").assertTextEquals("1")
        tag("season-place-Bruno").assertTextEquals("2")
        tag("season-place-Carla").assertTextEquals("2")
        tag("season-place-Dani").assertTextEquals("4")
    }

    @Test
    fun `a row without a Place shows a dash`() {
        show(SeasonTable(listOf(SeasonTableRow("Zed", place = 0, rp = 0, tier = 0)), edges, showDetails = true))
        tag("season-place-Zed").assertTextEquals("–")
    }

    @Test
    fun `every member shows a Tier and RP from game one and nothing says provisional`() {
        show()
        tag("season-rp-Dani").assertTextEquals("0")
        tag("season-tier-Dani").assertTextEquals("Bronze")
        composeRule.onNodeWithText("Provisional").assertDoesNotExist()
    }

    @Test
    fun `the caption states how the table is ranked`() {
        show()
        composeRule.onNodeWithTag("season-caption")
            .assertTextEquals("Ranked by RP, then fewer games, goal difference, goals for, wins")
    }

    @Test
    fun `the header row names every column, with RP last`() {
        show()
        val labels = mapOf(
            "place" to "#", "Name" to "Player", "Played" to "P", "Wins" to "W", "Draws" to "D", "Losses" to "L",
            "GoalsFor" to "GF", "GoalsAgainst" to "GA", "GoalDifference" to "GD", "Goals" to "G", "Assists" to "A", "Mvp" to "MVP", "Rp" to "RP",
        )
        labels.forEach { (key, label) -> tag("season-header-$key").assertExists().assertTextEquals(label) }
        // RP is the right-hand pinned column: always in view, to the right of the scrolling stat columns.
        tag("season-header-Rp").assertIsDisplayed()
        val statKeys = listOf("Played", "Wins", "Draws", "Losses", "GoalsFor", "GoalsAgainst", "GoalDifference", "Goals", "Assists", "Mvp")
        val lefts = statKeys.map { tag("season-header-$it").getUnclippedBoundsInRoot().left }
        assertEquals("the stat columns run left to right in this order", lefts.sortedBy { it.value }, lefts)
        assertTrue(lefts.first() < tag("season-header-Rp").getUnclippedBoundsInRoot().left)
    }

    @Test
    fun `the goals, assists and MVP columns are absent when nobody has any recorded`() {
        val bare = rows.map { it.copy(goals = 0, assists = 0, mvp = 0, games = emptyList()) }
        show(SeasonTable(bare, edges, showDetails = true))
        tag("season-header-Wins").assertExists()
        tag("season-header-Goals").assertDoesNotExist()
        tag("season-header-Assists").assertDoesNotExist()
        tag("season-header-Mvp").assertDoesNotExist()
        tag("season-cell-Ana-Goals").assertDoesNotExist()
    }

    @Test
    fun `a row shows W, D and L separately, the team goals and RP last`() {
        show()
        tag("season-cell-Ana-Played").assertTextEquals("3")
        tag("season-cell-Ana-Wins").assertTextEquals("2")
        tag("season-cell-Ana-Draws").assertTextEquals("0")
        tag("season-cell-Ana-Losses").assertTextEquals("1")
        tag("season-cell-Ana-GoalsFor").assertTextEquals("8")
        tag("season-cell-Ana-GoalsAgainst").assertTextEquals("4")
        tag("season-cell-Ana-GoalDifference").assertTextEquals("+4")
        tag("season-cell-Ana-Goals").assertTextEquals("3")
        tag("season-cell-Ana-Assists").assertTextEquals("1")
        tag("season-cell-Ana-Mvp").assertTextEquals("1")
        tag("season-cell-Carla-Draws").assertTextEquals("3")
        tag("season-rp-Ana").assertTextEquals("6")
        // RP is pinned right: in view, with the whole scrolling section to its left.
        tag("season-rp-Ana").assertIsDisplayed()
        assertTrue(tag("season-cell-Ana-Played").getUnclippedBoundsInRoot().left < tag("season-rp-Ana").getUnclippedBoundsInRoot().left)
        assertTrue(tag("season-cell-Ana-GoalDifference").getUnclippedBoundsInRoot().left < tag("season-cell-Ana-Mvp").getUnclippedBoundsInRoot().left)
    }

    @Test
    fun `the Tier chip sits under the player name`() {
        show()
        val name = tag("season-name-Ana").getUnclippedBoundsInRoot()
        val tier = tag("season-tier-Ana").getUnclippedBoundsInRoot()
        assertTrue("the chip is below the name", tier.top >= name.bottom - 1.dp)
        tag("season-tier-Ana").assertTextEquals("Gold")
        tag("season-name-Ana").assertTextEquals("Ana (you)")
    }

    @Test
    fun `a stat header sorts the rows and shows the arrow, the caption flips and the Place stays official`() {
        show()
        composeRule.onNodeWithContentDescription("Sort by Goals").performScrollTo().performClick()
        composeRule.onNodeWithTag("season-caption").assertTextEquals("Sorted by Goals (official order: RP)")
        tag("season-header-Goals").assertTextEquals("G ↓")
        // Bruno has the most own goals, so he leads the sorted list — with his official Place.
        assertTrue(tag("season-row-Bruno").getUnclippedBoundsInRoot().top < tag("season-row-Ana").getUnclippedBoundsInRoot().top)
        tag("season-place-Bruno").assertTextEquals("2")
        // The active header reverses on a second tap.
        composeRule.onNodeWithContentDescription("Sort by Goals").performClick()
        tag("season-header-Goals").assertTextEquals("G ↑")
        composeRule.onNodeWithTag("season-sort-reset").performClick()
        composeRule.onNodeWithTag("season-caption")
            .assertTextEquals("Ranked by RP, then fewer games, goal difference, goals for, wins")
        tag("season-header-Goals").assertTextEquals("G")
    }

    @Test
    fun `losses start fewest first`() {
        show()
        composeRule.onNodeWithContentDescription("Sort by Losses").performScrollTo().performClick()
        tag("season-header-Losses").assertTextEquals("L ↑")
        // Dani and Carla have no losses; Ana has one, so she is below them.
        assertTrue(tag("season-row-Carla").getUnclippedBoundsInRoot().top < tag("season-row-Ana").getUnclippedBoundsInRoot().top)
    }

    @Test
    fun `the Place header is a button that resets to the official order`() {
        show()
        composeRule.onNodeWithContentDescription("Sort by Goals").performScrollTo().performClick()
        composeRule.onNodeWithTag("season-caption").assertTextEquals("Sorted by Goals (official order: RP)")
        composeRule.onNodeWithContentDescription("Sort by Place").performClick()
        composeRule.onNodeWithTag("season-caption")
            .assertTextEquals("Ranked by RP, then fewer games, goal difference, goals for, wins")
        assertTrue(tag("season-row-Ana").getUnclippedBoundsInRoot().top < tag("season-row-Bruno").getUnclippedBoundsInRoot().top)
    }

    @Test
    fun `the team goal headers say they are team goals`() {
        show()
        composeRule.onNodeWithContentDescription("Sort by Team goals for").assertExists()
        composeRule.onNodeWithContentDescription("Sort by Team goals against").assertExists()
        composeRule.onNodeWithContentDescription("Sort by Team goal difference").assertExists()
    }

    @Test
    fun `the old sort chips are gone`() {
        show()
        // The chips spelled the column out ("Wins"); the grid headers are the letters.
        composeRule.onNodeWithText("Wins").assertDoesNotExist()
        composeRule.onNodeWithText("Draws").assertDoesNotExist()
        composeRule.onNodeWithText("Team goal difference").assertDoesNotExist()
    }

    @Test
    fun `header and rows scroll in lockstep`() {
        show()
        val before = tag("season-sort-Mvp").getUnclippedBoundsInRoot().left
        val rowBefore = tag("season-cell-Dani-Mvp").getUnclippedBoundsInRoot().left
        assertEquals(before, rowBefore)
        composeRule.onNodeWithContentDescription("Sort by MVP").performScrollTo()
        val after = tag("season-sort-Mvp").getUnclippedBoundsInRoot().left
        assertTrue("the middle section scrolled", after < before)
        assertEquals(after, tag("season-cell-Dani-Mvp").getUnclippedBoundsInRoot().left)
        assertEquals(after, tag("season-cell-Ana-Mvp").getUnclippedBoundsInRoot().left)
    }

    @Test
    fun `the pinned columns do not move when the stats scroll`() {
        show()
        val placeX = tag("season-place-Ana").getUnclippedBoundsInRoot().left
        val rpX = tag("season-rp-Ana").getUnclippedBoundsInRoot().left
        composeRule.onNodeWithContentDescription("Sort by MVP").performScrollTo()
        assertEquals(placeX, tag("season-place-Ana").getUnclippedBoundsInRoot().left)
        assertEquals(rpX, tag("season-rp-Ana").getUnclippedBoundsInRoot().left)
    }

    @Test
    fun `tapping a row opens the progress, the per-game list and the decided by line, and tapping again closes it`() {
        show()
        composeRule.onNodeWithTag("season-details-Ana").assertDoesNotExist()
        composeRule.onNodeWithTag("season-row-Ana").performClick()
        composeRule.onNodeWithTag("season-details-Ana").assertIsDisplayed()
        composeRule.onNodeWithTag("season-progress-Ana").assertTextEquals("2 RP to Platinum")
        composeRule.onNodeWithTag("season-game-g1").assertIsDisplayed()
        composeRule.onNodeWithTag("season-game-g2").assertIsDisplayed()
        // The history lists the result of each game and no per-game RP (the old scoring).
        composeRule.onNodeWithText("+3 RP", useUnmergedTree = true).assertDoesNotExist()
        composeRule.onNodeWithText("+1 RP", useUnmergedTree = true).assertDoesNotExist()
        val description = composeRule.onNodeWithTag("season-game-g1").fetchSemanticsNode()
            .config[androidx.compose.ui.semantics.SemanticsProperties.ContentDescription].joinToString()
        assertTrue(description, !description.contains("RP"))
        composeRule.onNodeWithTag("season-decided-by-Ana").assertTextEquals("Ahead of the next row on RP.")
        composeRule.onNodeWithTag("season-details-Ana").assertExists()
        // The grid row is what toggles it: the detail below must not collapse it.
        tag("season-place-Ana").performClick()
        composeRule.onNodeWithTag("season-details-Ana").assertDoesNotExist()
    }

    @Test
    fun `the progress bar lives in the expanded panel, not on the collapsed row`() {
        show()
        composeRule.onNodeWithTag("season-progress-Ana").assertDoesNotExist()
        composeRule.onNodeWithText("Top tier").assertDoesNotExist()
    }

    @Test
    fun `the expanded panel does not repeat the numbers the grid already shows`() {
        show()
        composeRule.onNodeWithTag("season-row-Ana").performClick()
        listOf("Played", "Wins", "Draws", "Losses", "Team goals for", "Team goals against", "Team goal difference", "Assists").forEach {
            composeRule.onAllNodesWithText(it, useUnmergedTree = true).assertCountEquals(0)
        }
        composeRule.onNodeWithText(
            "Team goals count the whole team while this player was on the pitch, not their own goals.",
            useUnmergedTree = true,
        ).assertIsDisplayed()
    }

    @Test
    fun `a row level with the one below says they share the Place`() {
        show()
        composeRule.onNodeWithTag("season-row-Bruno").performClick()
        composeRule.onNodeWithTag("season-decided-by-Bruno")
            .assertTextEquals("Level with the next row on every criterion, so they share this Place.")
    }

    @Test
    fun `the rules block spells out 3, 1 and 0 and the cut-offs of this season`() {
        show()
        composeRule.onNodeWithTag("season-rules").assertDoesNotExist()
        composeRule.onNodeWithTag("season-rules-toggle").performClick()
        composeRule.onNodeWithText("Win = 3 RP, draw = 1 RP, loss = 0 RP, counted from zero each Season.").assertIsDisplayed()
        composeRule.onNodeWithText("Tiers start at: Bronze 0 · Silver 2 · Gold 5 · Platinum 8 · Diamond 11 · Master 14").assertIsDisplayed()
    }

    @Test
    fun `when the server hides competitive data only Place, Player with Tier, P and RP remain`() {
        show(SeasonTable(rows.map { it.copy(games = emptyList()) }, edges, showDetails = false))
        listOf("place", "Name", "Played", "Rp").forEach { tag("season-header-$it").assertExists() }
        listOf("Wins", "Draws", "Losses", "GoalsFor", "GoalsAgainst", "GoalDifference", "Goals", "Assists", "Mvp").forEach {
            tag("season-header-$it").assertDoesNotExist()
            tag("season-cell-Ana-$it").assertDoesNotExist()
        }
        tag("season-cell-Ana-Played").assertTextEquals("3")
        tag("season-tier-Ana").assertTextEquals("Gold")
        tag("season-rp-Ana").assertTextEquals("6")
        // No sort controls and no expander.
        listOf("place", "Name", "Played", "Rp").forEach { composeRule.onNodeWithTag("season-sort-$it").assertDoesNotExist() }
        composeRule.onNodeWithContentDescription("Sort by Played").assertDoesNotExist()
        composeRule.onNodeWithTag("season-row-Ana").performClick()
        composeRule.onNodeWithTag("season-details-Ana").assertDoesNotExist()
    }
}
