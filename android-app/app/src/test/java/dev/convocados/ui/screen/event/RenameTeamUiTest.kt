package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import dev.convocados.data.api.TeamMember
import dev.convocados.data.api.TeamResult
import dev.convocados.ui.screen.event.story.TeamsSection
import dev.convocados.ui.screen.event.story.TeamsUi
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The organizer's pencil beside a team heading: open a field from the shown name, save it, or leave it unchanged. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w320dp-h900dp")
class RenameTeamUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val teams = listOf(
        TeamResult("t0", "Ninjas", listOf(TeamMember("a", "Ana", 0, slot = 0))),
        TeamResult("t1", "Gunas", listOf(TeamMember("b", "Bruno", 0, slot = 0))),
    )

    private fun ui(canRename: Boolean) = TeamsUi(
        teams = teams, sport = null, viewerTeam = null, viewerName = null, canMove = false, ratings = null,
        positions = emptyMap(), playerIds = emptyMap(), drawnEarly = false, arrived = null, canRename = canRename,
    )

    private fun show(canRename: Boolean, onRename: (Int, String) -> Unit) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) {
            Surface { Column { TeamsSection(ui(canRename), TeamViewMode.List, {}, { _, _, _ -> }, onProfile = {}, onRename = onRename) } }
        }
    }

    @Test fun `only the organizer gets a pencil`() {
        show(canRename = false) { _, _ -> }
        composeRule.onAllNodesWithTag("team-rename-0").assertCountEquals(0)
        composeRule.onAllNodesWithTag("team-rename-1").assertCountEquals(0)
    }

    @Test fun `saving a typed name renames that side once`() {
        val calls = mutableListOf<Pair<Int, String>>()
        show(canRename = true) { i, n -> calls += i to n }
        composeRule.onNodeWithTag("team-rename-1").performClick()
        composeRule.onNodeWithTag("team-rename-field-1").performTextClearance()
        composeRule.onNodeWithTag("team-rename-field-1").performTextInput("  Tigers ")
        composeRule.onNodeWithTag("team-rename-save-1").performClick()
        assertEquals(listOf(1 to "Tigers"), calls)
        // The field closes, the pencil is back.
        composeRule.onAllNodesWithTag("team-rename-field-1").assertCountEquals(0)
        composeRule.onAllNodesWithTag("team-rename-1").assertCountEquals(1)
    }

    @Test fun `saving the name the column already shows sends nothing`() {
        val calls = mutableListOf<Pair<Int, String>>()
        show(canRename = true) { i, n -> calls += i to n }
        composeRule.onNodeWithTag("team-rename-0").performClick()
        composeRule.onNodeWithTag("team-rename-save-0").performClick()
        assertTrue(calls.isEmpty())
    }

    @Test fun `cancel leaves the name alone`() {
        val calls = mutableListOf<Pair<Int, String>>()
        show(canRename = true) { i, n -> calls += i to n }
        composeRule.onNodeWithTag("team-rename-0").performClick()
        composeRule.onNodeWithTag("team-rename-field-0").performTextInput("Lions")
        composeRule.onNodeWithTag("team-rename-cancel-0").performClick()
        assertTrue(calls.isEmpty())
        composeRule.onAllNodesWithTag("team-rename-field-0").assertCountEquals(0)
    }
}
