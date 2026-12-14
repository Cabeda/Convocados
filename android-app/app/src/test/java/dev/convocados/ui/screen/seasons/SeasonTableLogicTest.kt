package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.LeaderboardPayload
import dev.convocados.data.api.LeaderboardPlayer
import dev.convocados.data.api.PlayerGameResult
import dev.convocados.data.api.SeasonRankPayload
import dev.convocados.data.api.SeasonRankPlayer
import java.time.ZoneId
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Season player table's pure rules (ADR 0058): merge, order, sort, progress, "decided by". */
class SeasonTableLogicTest {
    private val edges = listOf(0.0, 2.0, 5.0, 8.0, 11.0, 14.0)

    private fun rankPlayer(name: String, rp: Int, tier: Int, place: Int, games: Int = 0, decidedBy: String? = null) =
        SeasonRankPlayer(name = name, hidden = rp.toDouble(), display = rp.toDouble(), tier = tier, tierName = "T$tier", games = games, place = place, decidedBy = decidedBy)

    private fun lb(name: String, place: Int, rp: Int, played: Int, wins: Int = 0, draws: Int = 0, losses: Int = 0, gd: Int = 0, goals: Int = 0, assists: Int = 0, mvp: Int = 0, decidedBy: String? = null, games: List<PlayerGameResult> = emptyList()) =
        LeaderboardPlayer(rank = place, name = name, points = rp.toDouble(), played = played, wins = wins, draws = draws, losses = losses, goalDifference = gd, goals = goals, assists = assists, mvp = mvp, decidedBy = decidedBy, games = games)

    private val rank = SeasonRankPayload(
        seasonId = "s1",
        players = listOf(
            rankPlayer("Ana", 6, 2, 1, games = 3, decidedBy = "rp"),
            rankPlayer("Bruno", 3, 1, 2, games = 2, decidedBy = null),
            rankPlayer("Carla", 3, 1, 2, games = 2, decidedBy = "rp"),
            rankPlayer("Dani", 0, 0, 4, games = 0),
        ),
        edges = edges,
        expectedGames = 5,
        maxPoints = 15,
    )

    private val board = LeaderboardPayload(
        players = listOf(
            lb("Ana", 1, 6, 3, wins = 2, gd = 4, goals = 3, assists = 1, mvp = 1, decidedBy = "rp"),
            lb("Bruno", 2, 3, 2, wins = 1, losses = 1, gd = 0),
            lb("Carla", 2, 3, 2, wins = 1, losses = 1, gd = 0, decidedBy = "rp"),
        ),
        gamesCount = 3,
    )

    @Test fun `merges Place, Tier and RP from rank with the stats of the leaderboard`() {
        val table = buildSeasonTable(rank, board)
        assertTrue(table.showDetails)
        assertEquals(listOf("Ana", "Bruno", "Carla", "Dani"), table.rows.map { it.name })
        assertEquals(listOf(1, 2, 2, 4), table.rows.map { it.place })
        val ana = table.rows.first()
        assertEquals(6, ana.rp)
        assertEquals(2, ana.tier)
        assertEquals(2, ana.wins)
        assertEquals(3, ana.goals)
        assertEquals(1, ana.mvp)
        // Dani has no games: still ranked, still in a Tier from game one.
        assertEquals(0, table.rows.last().tier)
        assertEquals(0, table.rows.last().played)
    }

    @Test fun `a hidden leaderboard leaves Place, Tier and RP only`() {
        val table = buildSeasonTable(rank, board.copy(hidden = true, players = emptyList()))
        assertFalse(table.showDetails)
        assertEquals(4, table.rows.size)
        assertEquals(3, table.rows[1].rp)
        assertEquals(2, table.rows[1].played)
        assertTrue(table.rows.all { it.games.isEmpty() })
    }

    @Test fun `without a rank payload the leaderboard supplies Place and RP, and the Tier is unknown without edges`() {
        val table = buildSeasonTable(null, board)
        assertEquals(listOf(1, 2, 2), table.rows.map { it.place })
        assertEquals(listOf(6, 3, 3), table.rows.map { it.rp })
        assertTrue(table.rows.all { it.tier == null })
    }

    @Test fun `official order is Place then name, and the name never splits a Place`() {
        val shuffled = rank.copy(players = rank.players.reversed())
        val table = buildSeasonTable(shuffled, board)
        assertEquals(listOf("Ana", "Bruno", "Carla", "Dani"), table.rows.map { it.name })
        assertEquals(2, table.rows[1].place)
        assertEquals(2, table.rows[2].place)
    }

    @Test fun `tier for rp is the last band at or below it`() {
        assertEquals(0, tierFor(0, edges))
        assertEquals(0, tierFor(1, edges))
        assertEquals(1, tierFor(2, edges))
        assertEquals(2, tierFor(7, edges))
        assertEquals(5, tierFor(99, edges))
    }

    @Test fun `sorting by a column leaves the Place of every row alone`() {
        val official = buildSeasonTable(rank, board).rows
        val sorted = sortRows(official, SeasonSort(SeasonSortKey.Goals, descending = true))
        assertEquals("Ana", sorted.first().name)
        val byName = sortRows(official, defaultSort(SeasonSortKey.Name).copy(descending = true))
        assertEquals(listOf("Dani", "Carla", "Bruno", "Ana"), byName.map { it.name })
        // The Place is the row's, not its position in the sorted list.
        assertEquals(listOf(4, 2, 2, 1), byName.map { it.place })
    }

    @Test fun `ties keep the official order, and no sort is the official order`() {
        val official = buildSeasonTable(rank, board).rows
        assertEquals(official, sortRows(official, null))
        val byWins = sortRows(official, defaultSort(SeasonSortKey.Wins))
        assertEquals(listOf("Ana", "Bruno", "Carla", "Dani"), byWins.map { it.name })
    }

    @Test fun `tapping the active chip reverses it and another chip starts at its natural direction`() {
        val first = toggleSort(null, SeasonSortKey.Rp)
        assertEquals(SeasonSort(SeasonSortKey.Rp, descending = true), first)
        assertEquals(SeasonSort(SeasonSortKey.Rp, descending = false), toggleSort(first, SeasonSortKey.Rp))
        assertEquals(SeasonSort(SeasonSortKey.Name, descending = false), toggleSort(first, SeasonSortKey.Name))
    }

    @Test fun `every grid column has a sort key and a natural direction`() {
        // Names A-Z, losses and goals against FEWEST first, every other number biggest first.
        assertEquals(SeasonSort(SeasonSortKey.Draws, descending = true), defaultSort(SeasonSortKey.Draws))
        assertEquals(SeasonSort(SeasonSortKey.Losses, descending = false), defaultSort(SeasonSortKey.Losses))
        assertEquals(SeasonSort(SeasonSortKey.GoalsFor, descending = true), defaultSort(SeasonSortKey.GoalsFor))
        assertEquals(SeasonSort(SeasonSortKey.GoalsAgainst, descending = false), defaultSort(SeasonSortKey.GoalsAgainst))
        assertEquals(SeasonSort(SeasonSortKey.Name, descending = false), defaultSort(SeasonSortKey.Name))
        assertEquals(SeasonSort(SeasonSortKey.Rp, descending = true), defaultSort(SeasonSortKey.Rp))
    }

    @Test fun `the new sort keys order draws, losses, goals for and goals against`() {
        val official = listOf(
            SeasonTableRow("Ana", place = 1, rp = 6, tier = 2, draws = 0, losses = 3, goalsFor = 4, goalsAgainst = 9),
            SeasonTableRow("Bruno", place = 2, rp = 5, tier = 2, draws = 2, losses = 0, goalsFor = 9, goalsAgainst = 4),
            SeasonTableRow("Carla", place = 3, rp = 4, tier = 1, draws = 1, losses = 1, goalsFor = 6, goalsAgainst = 6),
        )
        fun names(key: SeasonSortKey, descending: Boolean? = null) =
            sortRows(official, defaultSort(key).let { if (descending == null) it else it.copy(descending = descending) }).map { it.name }
        assertEquals(listOf("Bruno", "Carla", "Ana"), names(SeasonSortKey.Draws))
        assertEquals(listOf("Bruno", "Carla", "Ana"), names(SeasonSortKey.Losses))
        assertEquals(listOf("Ana", "Carla", "Bruno"), names(SeasonSortKey.Losses, descending = true))
        assertEquals(listOf("Bruno", "Carla", "Ana"), names(SeasonSortKey.GoalsFor))
        assertEquals(listOf("Bruno", "Carla", "Ana"), names(SeasonSortKey.GoalsAgainst))
        // Tapping the active column reverses it; the Place stays the row's own.
        val reversed = toggleSort(defaultSort(SeasonSortKey.Losses), SeasonSortKey.Losses)
        assertEquals(SeasonSort(SeasonSortKey.Losses, descending = true), reversed)
        assertEquals(listOf(1, 3, 2), sortRows(official, reversed).map { it.place })
    }

    @Test fun `the reading columns show only when somebody has a goal, an assist or an MVP`() {
        val none = listOf(SeasonTableRow("Ana", place = 1, rp = 3, tier = 0), SeasonTableRow("Bruno", place = 2, rp = 1, tier = 0))
        assertFalse(hasReadingStats(none))
        assertTrue(hasReadingStats(none + SeasonTableRow("Carla", place = 3, rp = 0, tier = 0, goals = 1)))
        assertTrue(hasReadingStats(none + SeasonTableRow("Dani", place = 3, rp = 0, tier = 0, assists = 2)))
        assertTrue(hasReadingStats(none + SeasonTableRow("Eli", place = 3, rp = 0, tier = 0, mvp = 1)))
    }

    @Test fun `tier progress is the share of the band and what is left to the next tier`() {
        val p = tierProgress(rp = 6, tier = 2, edges = edges)!!
        assertEquals(1f / 3f, p.fraction, 0.001f)
        assertEquals(2, p.toNext)
        assertEquals(3, p.nextTier)
    }

    @Test fun `there is no progress at the top tier`() {
        assertNull(tierProgress(rp = 20, tier = 5, edges = edges))
    }

    @Test fun `decided by names the criterion, says level for a shared Place and nothing for the last row`() {
        val official = buildSeasonTable(rank, board).rows
        assertEquals(DecidedBy.Rp, decidedByFor(official, 0))
        // Bruno shares his Place with Carla: nothing separated them.
        assertEquals(DecidedBy.Level, decidedByFor(official, 1))
        assertEquals(DecidedBy.Rp, decidedByFor(official, 2))
        assertNull(decidedByFor(official, 3))
    }

    @Test fun `each tie-break criterion maps to its own line`() {
        fun row(by: String?, place: Int) = SeasonTableRow(name = "x$place", place = place, rp = 1, tier = 0, decidedBy = by)
        val rows = listOf(row("games", 1), row("goalDifference", 2), row("goalsFor", 3), row("wins", 4), row(null, 5))
        assertEquals(DecidedBy.Games, decidedByFor(rows, 0))
        assertEquals(DecidedBy.GoalDifference, decidedByFor(rows, 1))
        assertEquals(DecidedBy.GoalsFor, decidedByFor(rows, 2))
        assertEquals(DecidedBy.Wins, decidedByFor(rows, 3))
    }

    @Test fun `cut-offs come from the season's own edges`() {
        assertEquals(listOf(0 to 0, 1 to 2, 2 to 5, 3 to 8, 4 to 11, 5 to 14), tierCutoffs(edges))
    }

    @Test fun `a game pays plus three, plus one or plus zero`() {
        assertEquals("+3", formatRpDelta(3))
        assertEquals("+1", formatRpDelta(1))
        assertEquals("+0", formatRpDelta(0))
    }

    @Test fun `uncrewed players form their own section below the crewed rows, keeping their Place`() {
        fun row(name: String, place: Int, crew: String?) = SeasonTableRow(name = name, crewName = crew, place = place, rp = 3, tier = 0)
        val rows = listOf(row("Ana", 1, "Sharks"), row("Guest", 2, null), row("Bruno", 3, "Wolves"), row("Sub", 4, ""))
        val sectioned = sectionedRows(rows)
        assertEquals(listOf("Ana", "Bruno", "Guest", "Sub"), sectioned.map { it.name })
        assertEquals(listOf(1, 3, 2, 4), sectioned.map { it.place })
        assertTrue(hasUncrewedSection(rows))
        assertFalse(hasUncrewedSection(rows.filter { !it.crewName.isNullOrBlank() }))
        assertFalse(hasUncrewedSection(rows.filter { it.crewName.isNullOrBlank() }))
    }

    @Test fun `a game date is formatted for the viewer and survives garbage`() {
        val formatted = formatGameDate("2026-03-05T20:30:00.000Z", Locale.US, ZoneId.of("UTC"))
        assertNotNull(formatted)
        assertTrue(formatted, formatted.contains("2026"))
        assertEquals("not-a-date", formatGameDate("not-a-date", Locale.US, ZoneId.of("UTC")))
    }
}
