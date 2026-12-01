package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Surface
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.onAllNodesWithTag
import dev.convocados.data.api.Player
import dev.convocados.data.api.TeamMember
import dev.convocados.data.api.TeamResult
import dev.convocados.ui.screen.event.story.RemoveRule
import dev.convocados.ui.screen.event.story.RosterRows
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

/** "That's me" on the row an organizer added under the viewer's name: it exists on that row only and sends one claim. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h800dp")
class ClaimUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val roster = listOf(
        Player(id = "a", name = "Ana", order = 0),
        Player(id = "b", name = "João Silva", order = 1),
    )

    private fun themed(content: @androidx.compose.runtime.Composable () -> Unit) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) { Surface { Column { content() } } }
    }

    @Test fun `the roster offers That's me on the claimable row only, and a tap sends one claim`() {
        var claims = 0
        themed {
            RosterRows(roster, "me", { RemoveRule.None }, {}, {}, claimId = "b", onClaim = { claims++ })
        }
        composeRule.onAllNodesWithTag("claim-mine").assertCountEquals(1)
        composeRule.onNodeWithTag("claim-mine").performClick()
        assertEquals(1, claims)
    }

    @Test fun `with nothing to claim the roster shows no claim button`() {
        themed { RosterRows(roster, "me", { RemoveRule.None }, {}, {}) }
        composeRule.onAllNodesWithTag("claim-mine").assertCountEquals(0)
    }

    @Test fun `a claim in flight disables the button`() {
        themed { RosterRows(roster, "me", { RemoveRule.None }, {}, {}, claimId = "b", claimBusy = true) }
        composeRule.onNodeWithTag("claim-mine").assertIsNotEnabled()
    }

    @Test fun `a drawn team offers the claim on the named row`() {
        var claims = 0
        val teams = listOf(
            TeamResult("t0", "Ninjas", listOf(TeamMember("a", "Ana", 0, slot = 0))),
            TeamResult("t1", "Gunas", listOf(TeamMember("b", "João Silva", 0, slot = 0))),
        )
        val ui = TeamsUi(
            teams = teams, sport = null, viewerTeam = null, viewerName = null, canMove = false, ratings = null,
            positions = emptyMap(), playerIds = emptyMap(), drawnEarly = false, arrived = null, claimName = "João Silva",
        )
        themed { TeamsSection(ui, TeamViewMode.List, {}, { _, _, _ -> }, onProfile = {}, onClaim = { claims++ }) }
        composeRule.onAllNodesWithTag("claim-mine").assertCountEquals(1)
        composeRule.onNodeWithTag("claim-mine").performClick()
        assertEquals(1, claims)
    }
}
