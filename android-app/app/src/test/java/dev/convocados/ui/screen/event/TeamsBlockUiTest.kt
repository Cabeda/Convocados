package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.TeamBalance
import dev.convocados.data.api.TeamMember
import dev.convocados.data.api.TeamResult
import dev.convocados.ui.screen.event.story.DrawRow
import dev.convocados.ui.screen.event.story.breaksMidWord
import dev.convocados.ui.screen.event.story.TeamsSection
import dev.convocados.ui.screen.event.story.TeamsUi
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The Teams block, rendered on the JVM: two columns of whole names, a move arrow that works, a pitch whose markers do
 * not overlap as drawn, and the organizer's one draw control. Goldens are recorded with `:app:recordRoborazziDebug`;
 * a plain test run does not rewrite them. What these cannot say is how it feels in a hand: that needs a device.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w320dp-h900dp")
class TeamsBlockUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val names = listOf(
        "Ana Silva", "Bruno", "Marta Silva-Nogueira", "李小龍", "Rui Costa", "Zé", "João Pedro Albuquerque Mendonça", "Inês Ribeiro",
        "Tomás Ventura", "Beatriz Lopes", "Nuno Matos", "Sara Pinto", "Vasco Rocha", "Xavier Teles", "Yara Uchoa", "Wilson Xu",
        "Eva Faria", "Hugo Inácio", "Carla Dias", "Diogo Eira", "Filipe Gomes", "Gabriela Henriques",
    )

    private fun teams(per: Int, stock: Boolean = true): List<TeamResult> = (0..1).map { t ->
        TeamResult(
            id = "t$t",
            name = if (stock) listOf("Ninjas", "Gunas")[t] else listOf("Lions", "Tigers")[t],
            members = (0 until per).map { i -> TeamMember(id = "m$t$i", name = names[t * 11 + i], order = i, slot = i) },
            formation = null,
        )
    }

    private fun ui(
        teams: List<TeamResult> = teams(5),
        canMove: Boolean = true,
        viewerTeam: Int? = 0,
        viewerName: String? = "Ana Silva",
        ratings: Map<String, Int>? = null,
        positions: Map<String, String> = emptyMap(),
        drawnEarly: Boolean = false,
        userIds: Map<String, String> = emptyMap(),
    ) = TeamsUi(
        teams = teams, sport = "football-5v5", viewerTeam = viewerTeam, viewerName = viewerName, canMove = canMove, ratings = ratings,
        positions = positions, playerIds = teams.flatMap { it.members }.associate { it.name to "id-${it.name}" },
        drawnEarly = drawnEarly, arrived = null, userIds = userIds,
    )

    private fun themed(dark: Boolean = false, content: @androidx.compose.runtime.Composable () -> Unit) = composeRule.setContent {
        ConvocadosTheme(themeMode = if (dark) ThemeMode.Dark else ThemeMode.Light) { Surface { Column(Modifier.padding(16.dp)) { content() } } }
    }

    private fun section(
        ui: TeamsUi,
        mode: TeamViewMode = TeamViewMode.List,
        onMode: (TeamViewMode) -> Unit = {},
        onMove: (String, String, Boolean) -> Unit = { _, _, _ -> },
    ): @androidx.compose.runtime.Composable () -> Unit = { TeamsSection(ui, mode, onMode, onMove, onProfile = {}) }

    // ── columns ────────────────────────────────────────────────────────

    @Test fun `two columns say Team 1 and Team 2 until the group chose names, then keep them`() {
        themed(content = section(ui()))
        composeRule.onNodeWithTag("team-heading-0").assertIsDisplayed()
        composeRule.onNode(hasText("Team 1")).assertIsDisplayed()
        composeRule.onNode(hasText("Team 2")).assertIsDisplayed()
    }

    @Test fun `a name the group chose is kept`() {
        themed(content = section(ui(teams = teams(5, stock = false))))
        composeRule.onNode(hasText("Lions")).assertIsDisplayed()
        composeRule.onNode(hasText("Tigers")).assertIsDisplayed()
        composeRule.onNode(hasText("Team 1")).assertDoesNotExist()
    }

    @Test fun `names are whole, the longest one wraps and is neither cut nor ellipsized at 320 dp`() {
        val longName = "João Pedro Albuquerque Mendonça"
        val withLong = listOf(
            TeamResult("t0", "Ninjas", listOf(TeamMember("a", longName, 0, slot = 0), TeamMember("b", "Ana Silva", 1, slot = 1))),
            TeamResult("t1", "Gunas", listOf(TeamMember("c", "Marta Silva-Nogueira", 0, slot = 0))),
        )
        themed(content = section(ui(teams = withLong)))
        listOf(longName, "Marta Silva-Nogueira").forEach { full ->
            val node = composeRule.onNode(hasText(full)).fetchSemanticsNode()
            composeRule.onNode(hasText(full)).assertIsDisplayed()
            val results = mutableListOf<TextLayoutResult>()
            node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(results)
            val layout = results.single()
            assertEquals(full, layout.layoutInput.text.text)
            assertFalse("$full overflowed", layout.hasVisualOverflow)
            assertEquals("$full is not cut to fewer characters", full.length, layout.getLineEnd(layout.lineCount - 1, visibleEnd = true))
        }
    }

    @Test fun `at 320 dp a long name is never cut in the middle of a word, and its arrow still works`() {
        val longNames = listOf("João Pedro Albuquerque Mendonça", "Marta Silva-Nogueira", "Maximiliano Vasconcelos")
        val withLong = listOf(
            TeamResult("t0", "Ninjas", longNames.take(2).mapIndexed { i, n -> TeamMember("a$i", n, i, slot = i) }),
            TeamResult("t1", "Gunas", listOf(TeamMember("b0", longNames[2], 0, slot = 0), TeamMember("b1", "Zé", 1, slot = 1))),
        )
        var moved: String? = null
        themed(content = section(ui(teams = withLong), onMove = { _, name, _ -> moved = name }))
        longNames.forEach { full ->
            val node = composeRule.onNode(hasText(full)).fetchSemanticsNode()
            val results = mutableListOf<TextLayoutResult>()
            node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(results)
            val layout = results.single()
            val ends = (0 until layout.lineCount).map { layout.getLineEnd(it, visibleEnd = false) }
            assertFalse("$full was cut in the middle of a word: $ends", breaksMidWord(full, ends))
        }
        composeRule.onNodeWithTag("team-player-move-${longNames[0]}").assertIsDisplayed().performClick()
        assertEquals(longNames[0], moved)
        // A short name keeps its arrow beside it, on one line.
        composeRule.onNodeWithTag("team-player-move-Zé").assertIsDisplayed()
    }

    @Test fun `the viewer's own row is announced as them and their team heading says so`() {
        themed(content = section(ui(viewerTeam = 0, viewerName = "Ana Silva")))
        composeRule.onNode(hasContentDescription("Team 1 (you)")).assertIsDisplayed()
        composeRule.onNode(hasContentDescription("Ana Silva (you)", substring = true)).assertExists()
    }

    @Test fun `a move arrow on every person sends them to the other team`() {
        val moves = mutableListOf<Triple<String, String, Boolean>>()
        themed(content = section(ui(), onMove = { id, name, toOne -> moves += Triple(id, name, toOne) }))
        composeRule.onNodeWithTag("team-player-move-Ana Silva").performClick()
        composeRule.onNodeWithTag("team-player-move-${names[11]}").performClick()
        assertEquals(listOf(Triple("id-Ana Silva", "Ana Silva", false), Triple("id-${names[11]}", names[11], true)), moves)
        // The arrow says where it goes, in words a screen reader reads.
        composeRule.onNode(hasContentDescription("Move Ana Silva to Team 2")).assertExists()
        composeRule.onNode(hasContentDescription("Move ${names[11]} to Team 1")).assertExists()
    }

    @Test fun `someone who may not move people gets no arrows`() {
        themed(content = section(ui(canMove = false)))
        composeRule.onAllNodesWithTag("team-player-move-Ana Silva").assertCountEquals(0)
        composeRule.onNodeWithTag("team-player-Ana Silva").assertIsDisplayed()
    }

    @Test fun `a rating and a position sit under the name when the game shows them`() {
        themed(content = section(ui(ratings = mapOf("Ana Silva" to 1203), positions = mapOf("Ana Silva" to "GK"))))
        composeRule.onNode(hasText("Goalkeeper · 1203")).assertIsDisplayed()
    }

    @Test fun `the win chance line shows both sides and says Balanced only inside the band`() {
        themed(content = section(ui().copy(balance = TeamBalance(percent = listOf(52, 48), balanced = true))))
        composeRule.onNodeWithTag("team-balance").assertTextEquals("Team 1 52% · 48% Team 2 · Balanced")
    }

    @Test fun `a lopsided draw shows the numbers without Balanced`() {
        themed(content = section(ui().copy(balance = TeamBalance(percent = listOf(61, 39), balanced = false))))
        composeRule.onNodeWithTag("team-balance").assertTextEquals("Team 1 61% · 39% Team 2")
    }

    @Test fun `no balance from the server shows no line`() {
        themed(content = section(ui()))
        composeRule.onNodeWithTag("team-balance").assertDoesNotExist()
    }

    @Test fun `a team drawn before the list was full says so`() {
        themed(content = section(ui(drawnEarly = true)))
        composeRule.onNodeWithTag("teams-drawn-early").assertIsDisplayed()
        composeRule.onNode(hasText("Drawn early")).assertIsDisplayed()
    }

    @Test fun `a tap on a name linked to an account opens the profile`() {
        var opened: String? = null
        themed { TeamsSection(ui(userIds = mapOf("Ana Silva" to "u-1")), TeamViewMode.List, {}, { _, _, _ -> }, onProfile = { opened = it }) }
        composeRule.onNode(hasText("Ana Silva")).performClick()
        assertEquals("u-1", opened)
    }

    @Test fun `without teams the section draws nothing`() {
        themed(content = section(ui(teams = emptyList())))
        composeRule.onAllNodesWithTag("teams").assertCountEquals(0)
    }

    // ── the view toggle ────────────────────────────────────────────────

    @Test fun `the toggle offers the pitch from the list and the list from the pitch`() {
        var mode by mutableStateOf(TeamViewMode.List)
        themed { TeamsSection(ui(), mode, { mode = it }, { _, _, _ -> }, onProfile = {}) }
        composeRule.onNode(hasText("Pitch view")).assertIsDisplayed()
        composeRule.onNodeWithTag("teams-view-toggle").performClick()
        assertEquals(TeamViewMode.Field, mode)
        composeRule.onNode(hasText("List")).assertIsDisplayed()
        composeRule.onNodeWithTag("team-field").assertIsDisplayed()
        composeRule.onAllNodesWithTag("team-columns").assertCountEquals(0)
    }

    // ── announcement ───────────────────────────────────────────────────

    @Test fun `teams there from the start are not announced, teams that appear are, once`() {
        var drawn by mutableStateOf(false)
        themed { TeamsSection(ui(teams = if (drawn) teams(5) else emptyList()), TeamViewMode.List, {}, { _, _, _ -> }, onProfile = {}) }
        composeRule.onNodeWithTag("teams-announcement").assertContentDescriptionEquals("")
        composeRule.runOnIdle { drawn = true }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("teams-announcement").assertContentDescriptionEquals("Teams are ready")
    }

    @Test fun `opening the page onto teams drawn yesterday announces nothing`() {
        themed(content = section(ui()))
        composeRule.onNodeWithTag("teams-announcement").assertContentDescriptionEquals("")
    }

    // ── the pitch, as drawn ────────────────────────────────────────────

    private fun assertDrawnWithoutOverlap(per: Int) {
        themed(content = section(ui(teams = teams(per)), mode = TeamViewMode.Field))
        val nodes = (0..1).flatMap { t -> (0 until per).map { i -> names[t * 11 + i] } }
        val bounds = nodes.map { it to composeRule.onNodeWithTag("field-player-$it").getBoundsInRoot() }
        assertEquals(per * 2, bounds.size)
        for (i in bounds.indices) for (j in i + 1 until bounds.size) {
            val a = bounds[i].second
            val b = bounds[j].second
            val intersects = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
            assertFalse("${bounds[i].first} overlaps ${bounds[j].first}: $a vs $b", intersects)
        }
    }

    @Test fun `the markers of five a side do not overlap as drawn at 320 dp`() = assertDrawnWithoutOverlap(5)

    @Test fun `the markers of eleven a side do not overlap as drawn at 320 dp`() = assertDrawnWithoutOverlap(11)

    @Config(qualifiers = "w390dp-h900dp")
    @Test fun `the markers of eleven a side do not overlap as drawn at 390 dp`() = assertDrawnWithoutOverlap(11)

    @Test fun `a tap on a marker moves that person to the other team`() {
        val moves = mutableListOf<Triple<String, String, Boolean>>()
        themed(content = section(ui(), mode = TeamViewMode.Field, onMove = { id, name, one -> moves += Triple(id, name, one) }))
        composeRule.onNodeWithTag("field-player-Ana Silva").performClick()
        composeRule.onNodeWithTag("field-player-${names[11]}").performClick()
        assertEquals(listOf(Triple("id-Ana Silva", "Ana Silva", false), Triple("id-${names[11]}", names[11], true)), moves)
    }

    @Test fun `a read-only pitch has no empty places and no move action`() {
        themed(content = section(ui(canMove = false), mode = TeamViewMode.Field))
        composeRule.onAllNodesWithTag("field-slot-0-4").assertCountEquals(0)
        composeRule.onNode(hasContentDescription("Move Ana Silva", substring = true)).assertDoesNotExist()
    }

    // ── goldens ────────────────────────────────────────────────────────

    @Test fun `golden - columns light at 320 dp`() {
        themed(content = section(ui(teams = teams(7), ratings = names.associateWith { 1000 + it.length * 9 })))
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_teams_columns_light.png")
    }

    @Test fun `golden - columns dark`() {
        themed(dark = true, content = section(ui(teams = teams(5, stock = false), viewerTeam = 1, viewerName = names[11])))
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_teams_columns_dark.png")
    }

    @Test fun `golden - pitch light with eleven a side`() {
        themed(content = section(ui(teams = teams(11)), mode = TeamViewMode.Field))
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_teams_pitch_light.png")
    }

    @Test fun `golden - pitch dark`() {
        themed(dark = true, content = section(ui(teams = teams(5)), mode = TeamViewMode.Field))
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_teams_pitch_dark.png")
    }

    // ── the draw control ───────────────────────────────────────────────

    private fun drawRow(
        hasTeams: Boolean, count: Int, max: Int = 10, canBalance: Boolean = false, balancedDefault: Boolean = false,
        onDraw: (Boolean) -> Unit = {},
    ) = themed { DrawRow(hasTeams, count, max, canBalance, balancedDefault, busy = false, onDraw = onDraw) }

    @Test fun `before teams it says Draw teams now, after them Draw again`() {
        drawRow(hasTeams = false, count = 10)
        composeRule.onNode(hasText("Draw teams now")).assertIsDisplayed()
    }

    @Test fun `after teams it says Draw again`() {
        drawRow(hasTeams = true, count = 10)
        composeRule.onNode(hasText("Draw again")).assertIsDisplayed()
    }

    @Test fun `a full list draws at once`() {
        val draws = mutableListOf<Boolean>()
        drawRow(hasTeams = false, count = 10, onDraw = { draws += it })
        composeRule.onNodeWithTag("draw-button").performClick()
        assertEquals(listOf(false), draws)
        composeRule.onAllNodesWithTag("draw-dialog").assertCountEquals(0)
    }

    @Test fun `a short list asks first, and only draws once confirmed`() {
        val draws = mutableListOf<Boolean>()
        drawRow(hasTeams = false, count = 7, onDraw = { draws += it })
        composeRule.onNodeWithTag("draw-button").performClick()
        composeRule.onNode(hasText("Draw teams now?")).assertIsDisplayed()
        composeRule.onNode(hasText("Not everyone is in yet. Draw teams with the 7 who are?")).assertIsDisplayed()
        assertTrue(draws.isEmpty())
        composeRule.onNodeWithTag("draw-confirm").performClick()
        assertEquals(listOf(false), draws)
    }

    @Test fun `replacing teams asks first, and cancelling draws nothing`() {
        val draws = mutableListOf<Boolean>()
        drawRow(hasTeams = true, count = 10, onDraw = { draws += it })
        composeRule.onNodeWithTag("draw-button").performClick()
        composeRule.onNode(hasText("Draw again?")).assertIsDisplayed()
        composeRule.onNode(hasText("The teams you see now will be replaced.")).assertIsDisplayed()
        composeRule.onNode(hasText("Cancel")).performClick()
        assertTrue(draws.isEmpty())
        composeRule.onAllNodesWithTag("draw-dialog").assertCountEquals(0)
    }

    @Test fun `a game that keeps ratings asks how, starting from what the event does`() {
        val draws = mutableListOf<Boolean>()
        drawRow(hasTeams = true, count = 10, canBalance = true, balancedDefault = true, onDraw = { draws += it })
        composeRule.onNodeWithTag("draw-button").performClick()
        composeRule.onNodeWithTag("draw-how-even").assertIsDisplayed()
        composeRule.onNodeWithTag("draw-how-random").performClick()
        composeRule.onNodeWithTag("draw-confirm").performClick()
        assertEquals(listOf(false), draws)
    }

    @Test fun `an even draw is what a balanced event starts with`() {
        val draws = mutableListOf<Boolean>()
        drawRow(hasTeams = true, count = 10, canBalance = true, balancedDefault = true, onDraw = { draws += it })
        composeRule.onNodeWithTag("draw-button").performClick()
        composeRule.onNodeWithTag("draw-confirm").performClick()
        assertEquals(listOf(true), draws)
    }

    @Test fun `a game without ratings is not asked how`() {
        drawRow(hasTeams = true, count = 10, canBalance = false)
        composeRule.onNodeWithTag("draw-button").performClick()
        composeRule.onAllNodesWithTag("draw-how-even").assertCountEquals(0)
    }

    @Test fun `fewer than two names say why the button is shut instead of vanishing`() {
        drawRow(hasTeams = false, count = 1)
        composeRule.onNodeWithTag("draw-button").assertIsNotEnabled()
        composeRule.onNodeWithTag("draw-reason").assertIsDisplayed()
        composeRule.onNode(hasText("Add at least 2 players to draw teams.")).assertIsDisplayed()
    }

    @Test fun `two names open the button and take the reason away`() {
        drawRow(hasTeams = false, count = 2)
        composeRule.onNodeWithTag("draw-button").assertIsEnabled()
        composeRule.onAllNodesWithTag("draw-reason").assertCountEquals(0)
    }

    @Test fun `other quiet actions share the draw row`() {
        themed { DrawRow(true, 10, 10, false, false, false, {}, adminActions = { androidx.compose.material3.TextButton(onClick = {}) { androidx.compose.material3.Text("Manage lineup") } }) }
        composeRule.onNode(hasText("Manage lineup")).assertIsDisplayed()
        composeRule.onNode(hasText("Draw again")).assertIsDisplayed()
    }
}
