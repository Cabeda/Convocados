package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.CoPlayer
import dev.convocados.data.api.CrewDraftInput
import dev.convocados.data.api.CrewProposalCandidate
import dev.convocados.data.api.LeaderboardCrewScore
import dev.convocados.data.api.SeasonMember
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** One shared answer for full / half / not-counted, rounds wording, balance and the co-play hint. */
class SeasonCrewDisplayTest {

    private fun score(credit: Double? = null, counted: Boolean = false) =
        LeaderboardCrewScore(gameId = "g", score = 2.0, counted = counted, credit = credit)

    @Test
    fun `v2 full, half and ninth round map to full, half and not counted`() {
        assertEquals(1.0, crewRoundCredit(score(credit = 1.0)), 0.0)
        assertEquals(0.5, crewRoundCredit(score(credit = 0.5)), 0.0)
        assertEquals(0.0, crewRoundCredit(score(credit = 0.0)), 0.0)
    }

    @Test
    fun `a legacy score without credit falls back to the counted flag`() {
        assertEquals(1.0, crewRoundCredit(score(counted = true)), 0.0)
        assertEquals(0.0, crewRoundCredit(score(counted = false)), 0.0)
    }

    @Test
    fun `v2 rounds count full and half games but not dropped ones`() {
        val games = List(6) { score(credit = 1.0) } + List(2) { score(credit = 0.5) } + listOf(score(credit = 0.0))
        assertEquals("8", crewRoundsLabel(6, 9, games, SEASON_RULE_V2))
    }

    @Test
    fun `v1 and legacy payloads keep the counted over represented fraction`() {
        val games = List(9) { score(counted = it < 6) }
        assertEquals("6/9", crewRoundsLabel(6, 9, games, "season-v1"))
        assertEquals("6/9", crewRoundsLabel(6, 9, games, null))
    }

    @Test
    fun `v3 rounds count full and half games with the scaled window`() {
        val games = List(3) { score(credit = 1.0) } + listOf(score(credit = 0.5), score(credit = 0.0))
        assertEquals("4", crewRoundsLabel(3, 4, games, "season-v3"))
        val longSeason = List(39) { score(credit = 1.0) } + List(13) { score(credit = 0.5) } + listOf(score(credit = 0.0))
        assertEquals("52", crewRoundsLabel(39, 52, longSeason, "season-v3"))
    }

    @Test
    fun `an empty or absent game list renders a zero rounds line, never a crash`() {
        assertEquals("0", crewRoundsLabel(0, 0, emptyList(), SEASON_RULE_V2))
        assertEquals("0", crewRoundsLabel(0, 0, emptyList(), "season-v3"))
        assertEquals("0/0", crewRoundsLabel(0, 0, emptyList(), "season-v1"))
        assertEquals("0/0", crewRoundsLabel(0, 0, emptyList(), null))
    }

    @Test
    fun `balance is one rounded average per crew and the spread between extremes`() {
        val drafts = listOf(
            CrewDraftInput(name = "Red", membershipIds = listOf("a", "b")),
            CrewDraftInput(name = "Blue", membershipIds = listOf("c")),
            CrewDraftInput(name = "Green", membershipIds = listOf("d")),
        )
        val members = listOf(
            SeasonMember(membershipId = "a", rating = 1200.0),
            SeasonMember(membershipId = "b", rating = 1301.0),
            SeasonMember(membershipId = "c", rating = 1000.0),
            SeasonMember(membershipId = "d", rating = 1100.0),
        )
        assertEquals(CrewBalance(strongest = 1251, weakest = 1000, spread = 251), crewBalance(drafts, members))
    }

    @Test
    fun `balance is hidden with fewer than two rated crews or unrated drafts`() {
        val one = listOf(CrewDraftInput(name = "Red", membershipIds = listOf("a")))
        val members = listOf(SeasonMember(membershipId = "a", rating = 1200.0))
        assertNull(crewBalance(one, members))
        assertNull(crewBalance(emptyList(), members))
        assertNull(crewBalance(one, listOf(SeasonMember(membershipId = "other", rating = 1200.0))))
    }

    @Test
    fun `co-play counts merge by user id and a higher count replaces a stale one`() {
        val candidates = listOf(
            CrewProposalCandidate(membershipId = "m1", userId = "u1", name = "Ana"),
            CrewProposalCandidate(userId = "u2", name = "Bruno"),
        )
        val merged = mergeCoPlayCounts(candidates, listOf(CoPlayer(name = "Ana", userId = "u1", coPlayCount = 3)))
        assertEquals(3, merged[0].coPlayCount)
        assertEquals(0, merged[1].coPlayCount)
        assertEquals("Ana", merged[0].name) // candidate identity is untouched
        assertEquals(0, candidates[0].coPlayCount) // inputs are never mutated
    }

    @Test
    fun `guests, zero counts, unmatched users and a failed fetch add no hint`() {
        val candidates = listOf(
            CrewProposalCandidate(membershipId = "m1", name = "Guest"),
            CrewProposalCandidate(userId = "u2", name = "Zero"),
            CrewProposalCandidate(userId = "u3", name = "Unmatched"),
        )
        val coPlayers = listOf(
            CoPlayer(name = "Guest", userId = null, coPlayCount = 9),
            CoPlayer(name = "Zero", userId = "u2", coPlayCount = 0),
            CoPlayer(name = "Other", userId = "u9", coPlayCount = 4),
        )
        val merged = mergeCoPlayCounts(candidates, coPlayers)
        assertEquals(listOf(0, 0, 0), merged.map { it.coPlayCount })
        assertEquals(listOf(0, 0, 0), mergeCoPlayCounts(candidates, emptyList()).map { it.coPlayCount })
    }
}
