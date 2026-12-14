package dev.convocados.ui.screen.event

import dev.convocados.data.api.Player
import dev.convocados.data.api.TeamMember
import dev.convocados.data.api.TeamResult
import dev.convocados.data.api.UserProfile
import dev.convocados.ui.screen.event.story.DrawStep
import dev.convocados.ui.screen.event.story.NextGamePhase
import dev.convocados.ui.screen.event.story.TeamTitle
import dev.convocados.ui.screen.event.story.benchWithoutDrawn
import dev.convocados.ui.screen.event.story.defaultTeamName
import dev.convocados.ui.screen.event.story.drawGateOpen
import dev.convocados.ui.screen.event.story.breaksMidWord
import dev.convocados.ui.screen.event.story.drawStep
import dev.convocados.ui.screen.event.story.namesAfterRename
import dev.convocados.ui.screen.event.story.renamedTo
import dev.convocados.ui.screen.event.story.shortNames
import dev.convocados.ui.screen.event.story.showRatings
import dev.convocados.ui.screen.event.story.teamTitle
import dev.convocados.ui.screen.event.story.teamsBlockVisible
import dev.convocados.ui.screen.event.story.undrawnPlayers
import dev.convocados.ui.screen.event.story.viewerTeamIndex
import dev.convocados.util.normalizeForMatch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Kotlin twin of `src/test/teamsView.test.ts` (teams half). */
class TeamsLogicTest {
    private fun player(id: String, name: String, userId: String? = null) = Player(id = id, name = name, order = 0, userId = userId)
    private fun viewer(id: String, name: String) = UserProfile(id = id, name = name, email = "")
    private fun team(name: String, vararg members: String) =
        TeamResult(id = name, name = name, members = members.mapIndexed { i, m -> TeamMember(id = m, name = m, order = i) })

    @Test fun `stock names read as Team 1 and Team 2 and a chosen name is kept`() {
        assertEquals(TeamTitle.Stock, teamTitle("Ninjas", 0))
        assertEquals(TeamTitle.Stock, teamTitle("Gunas", 1))
        assertEquals(TeamTitle.Custom("Lions"), teamTitle("Lions", 0))
        // The stock name of the OTHER side is a choice here.
        assertEquals(TeamTitle.Custom("Gunas"), teamTitle("Gunas", 0))
    }

    @Test fun `the default name is the stock one, which reads as plain Team 1 and Team 2`() {
        assertEquals("Ninjas", defaultTeamName(0))
        assertEquals("Gunas", defaultTeamName(1))
        assertEquals(TeamTitle.Stock, teamTitle(defaultTeamName(0), 0))
        assertEquals(TeamTitle.Stock, teamTitle(defaultTeamName(1), 1))
    }

    private val teams = listOf(team("A", "Ana M"), team("B", "Jose Silva", "Rui"))
    private val players = listOf(player("1", "Ana M"), player("2", "Jose Silva", userId = "u-1"))

    @Test fun `the viewer's team is found through the linked account`() {
        assertEquals(1, viewerTeamIndex(teams, players, viewer("u-1", "Someone Else")))
    }

    @Test fun `the name is a fallback only for a row with no account, never someone else's linked row`() {
        assertEquals(0, viewerTeamIndex(teams, players, viewer("u-9", "ana m")))
        assertNull(viewerTeamIndex(teams, listOf(player("2", "Jose Silva", userId = "u-2")), viewer("u-1", "Jose Silva")))
    }

    @Test fun `no team for a signed-out viewer or one who is not in a team`() {
        assertNull(viewerTeamIndex(teams, players, null))
        assertNull(viewerTeamIndex(teams, players, viewer("u-5", "Nobody")))
    }

    @Test fun `drawing needs two names`() {
        assertFalse(drawGateOpen(0))
        assertFalse(drawGateOpen(1))
        assertTrue(drawGateOpen(2))
    }

    @Test fun `a draw asks before replacing teams, asks with a short list, and otherwise just draws`() {
        assertEquals(DrawStep.Redraw, drawStep(hasTeams = true, count = 16, max = 16))
        assertEquals(DrawStep.Redraw, drawStep(hasTeams = true, count = 9, max = 16))
        assertEquals(DrawStep.Early, drawStep(hasTeams = false, count = 9, max = 16))
        assertEquals(DrawStep.Now, drawStep(hasTeams = false, count = 16, max = 16))
    }

    @Test fun `ratings show only for a balanced game whose organizer did not hide them`() {
        assertTrue(showRatings(balanced = true, hideEloInTeams = false))
        assertFalse(showRatings(balanced = true, hideEloInTeams = true))
        assertFalse(showRatings(balanced = false, hideEloInTeams = false))
    }

    @Test fun `ratings always show to the owner or admin while elo is on`() {
        assertTrue(showRatings(balanced = true, hideEloInTeams = true, eloEnabled = true, isManager = true))
        assertTrue(showRatings(balanced = false, hideEloInTeams = true, eloEnabled = true, isManager = true))
        assertFalse(showRatings(balanced = true, hideEloInTeams = true, eloEnabled = false, isManager = true))
        assertFalse(showRatings(balanced = true, hideEloInTeams = true, eloEnabled = true, isManager = false))
    }

    @Test fun `the teams block is drawn only while the game is ahead or running`() {
        assertTrue(teamsBlockVisible(NextGamePhase.Open))
        assertTrue(teamsBlockVisible(NextGamePhase.Live))
        assertFalse(teamsBlockVisible(NextGamePhase.SignupsSoon))
        assertFalse(teamsBlockVisible(NextGamePhase.None))
        assertFalse(teamsBlockVisible(NextGamePhase.Cancelled))
    }

    @Test fun `someone who joined after the draw is listed on their own and nobody in a team is called benched`() {
        val roster = listOf(player("1", "Ana M"), player("3", "João"), player("4", "Late Joiner"))
        assertEquals(listOf("Late Joiner"), undrawnPlayers(roster, listOf(team("A", "Ana M"), team("B", "joao")), ::normalizeForMatch).map { it.name })
        assertEquals(emptyList<Player>(), undrawnPlayers(roster, emptyList(), ::normalizeForMatch))
        val bench = listOf(player("5", "Bench One"), player("6", "Ana M"))
        assertEquals(listOf("Bench One"), benchWithoutDrawn(bench, teams, ::normalizeForMatch).map { it.name })
        assertEquals(bench, benchWithoutDrawn(bench, emptyList(), ::normalizeForMatch))
    }

    @Test fun `short names keep the first word whole and drop the last to an initial`() {
        assertEquals(listOf("Ana M.", "Bruno", "Rui C."), shortNames(listOf("Ana Maria Silva Mendes", "Bruno", "Rui Costa")))
        assertEquals(listOf("Ana S.", "Bruno", "João A."), shortNames(listOf("Ana Silva", "  Bruno ", "João Pedro Albuquerque")))
    }

    @Test fun `names that would collide stay in full`() {
        assertEquals(listOf("Ana Silva", "Ana Souza"), shortNames(listOf("Ana Silva", "Ana Souza")))
        assertEquals(listOf("Ana Mendes Costa", "Ana Costa"), shortNames(listOf("Ana Mendes Costa", "Ana Costa")))
    }

    @Test fun `a CJK name is one word and an initial outside the BMP is one whole character`() {
        assertEquals(listOf("李小龍", "Ana \uD83D\uDE00."), shortNames(listOf("李小龍", "Ana \uD83D\uDE00")))
    }

    // ── rename (organizer) ─────────────────────────────────────────────

    @Test fun `typing a new name renames the team to it, trimmed`() {
        assertEquals("Lions", renamedTo(0, team = "Ninjas", label = "Team 1", typed = "  Lions "))
    }

    @Test fun `the name the column already shows changes nothing`() {
        assertNull(renamedTo(0, team = "Ninjas", label = "Team 1", typed = "Team 1"))
        assertNull(renamedTo(1, team = "Lions", label = "Lions", typed = "Lions"))
    }

    @Test fun `typing the stored name again changes nothing`() {
        assertNull(renamedTo(0, team = "Lions", label = "Lions", typed = "Lions "))
    }

    @Test fun `an empty name puts the team back to its stock name`() {
        assertEquals("Ninjas", renamedTo(0, team = "Lions", label = "Lions", typed = "   "))
        assertEquals("Gunas", renamedTo(1, team = "Tigers", label = "Tigers", typed = ""))
    }

    @Test fun `a name already stock and an empty field change nothing`() {
        assertNull(renamedTo(0, team = "Ninjas", label = "Team 1", typed = ""))
    }

    @Test fun `a name is cut to 50 characters, the server's limit`() {
        assertEquals("x".repeat(50), renamedTo(0, team = "Ninjas", label = "Team 1", typed = "x".repeat(80)))
    }

    @Test fun `a rename sends both names, the other side unchanged`() {
        assertEquals("Lions" to "Gunas", namesAfterRename(0, "Lions", one = "Ninjas", two = "Gunas"))
        assertEquals("Ninjas" to "Tigers", namesAfterRename(1, "Tigers", one = "Ninjas", two = "Gunas"))
    }

    // ── a name that wraps in the middle of a word ──────────────────────

    @Test fun `a line that ends at a space or after a hyphen is a clean break`() {
        assertFalse(breaksMidWord("João Pedro Albuquerque", listOf(11, 22)))
        assertFalse(breaksMidWord("Silva-Nogueira", listOf(6, 14)))
    }

    @Test fun `a word cut in two is a break in the middle of a word`() {
        assertTrue(breaksMidWord("João Pedro Albuquerque", listOf(11, 21, 22)))
        assertTrue(breaksMidWord("Constantinopolitano", listOf(11, 19)))
    }

    @Test fun `one line, or nothing, never breaks`() {
        assertFalse(breaksMidWord("Ana", listOf(3)))
        assertFalse(breaksMidWord("", emptyList()))
    }

    @Test fun `a hard newline is a clean break`() {
        assertFalse(breaksMidWord("Ana\nBia", listOf(4, 7)))
    }
}
