package dev.convocados.ui.screen.seasons

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.Modifier
import dev.convocados.data.api.PlayerGameResult
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The shared Season player table (ADR 0058): shared Places, caption, sort chips, expandable rows, hidden data. */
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
        SeasonTableRow("Carla", place = 2, rp = 3, tier = 1, played = 2, wins = 1, losses = 1, decidedBy = "rp"),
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
    fun `every member shows a Tier and RP from game one and nothing says provisional`() {
        show()
        tag("season-rp-Dani").assertTextEquals("0")
        composeRule.onNodeWithText("Bronze", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("Provisional").assertDoesNotExist()
    }

    @Test
    fun `the caption states how the table is ranked`() {
        show()
        composeRule.onNodeWithTag("season-caption")
            .assertTextEquals("Ranked by RP, then fewer games, goal difference, goals for, wins")
    }

    @Test
    fun `a sort chip flips the caption, keeps the official Place and Reset brings the order back`() {
        show()
        composeRule.onNodeWithTag("season-sort-Goals").performScrollTo().performClick()
        composeRule.onNodeWithTag("season-caption").assertTextEquals("Sorted by Goals (official order: RP)")
        // Bruno has the most own goals, so he leads the sorted list — with his official Place.
        tag("season-place-Bruno").assertTextEquals("2")
        composeRule.onNodeWithTag("season-sort-reset").performClick()
        composeRule.onNodeWithTag("season-caption")
            .assertTextEquals("Ranked by RP, then fewer games, goal difference, goals for, wins")
    }

    @Test
    fun `tapping a row opens every stat, the per-game list and the decided by line, and tapping again closes it`() {
        show()
        composeRule.onNodeWithTag("season-details-Ana").assertDoesNotExist()
        composeRule.onNodeWithTag("season-row-Ana").performClick()
        composeRule.onNodeWithTag("season-details-Ana").assertIsDisplayed()
        composeRule.onNodeWithTag("season-game-g1").assertIsDisplayed()
        composeRule.onNodeWithTag("season-game-g2").assertIsDisplayed()
        composeRule.onNodeWithText("+3 RP", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("+1 RP", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("season-decided-by-Ana").assertTextEquals("Ahead of the next row on RP.")
        // The header is what toggles the row: the centre of an open row is its detail, which must not collapse it.
        tag("season-place-Ana").performClick()
        composeRule.onNodeWithTag("season-details-Ana").assertDoesNotExist()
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
    fun `when the server hides competitive data only Place, Tier and RP remain`() {
        show(SeasonTable(rows.map { it.copy(games = emptyList()) }, edges, showDetails = false))
        tag("season-rp-Ana").assertTextEquals("6")
        composeRule.onNodeWithTag("season-sort-Goals").assertDoesNotExist()
        composeRule.onNodeWithTag("season-row-Ana").performClick()
        composeRule.onNodeWithTag("season-details-Ana").assertDoesNotExist()
    }
}
