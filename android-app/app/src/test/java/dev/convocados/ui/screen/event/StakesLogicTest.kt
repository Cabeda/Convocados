package dev.convocados.ui.screen.event

import dev.convocados.data.api.StakesCrew
import dev.convocados.data.api.StakesLineupPlayer
import dev.convocados.data.api.StakesPlayer
import dev.convocados.data.api.StakesPreview
import dev.convocados.data.api.StakesScenario
import dev.convocados.ui.screen.event.story.CrewChip
import dev.convocados.ui.screen.event.story.CrewRef
import dev.convocados.ui.screen.event.story.OUTCOMES
import dev.convocados.ui.screen.event.story.contributionFor
import dev.convocados.ui.screen.event.story.countedMembers
import dev.convocados.ui.screen.event.story.crewChips
import dev.convocados.ui.screen.event.story.crewColorArgb
import dev.convocados.ui.screen.event.story.crewMapFromLineup
import dev.convocados.ui.screen.event.story.liveContribution
import dev.convocados.ui.screen.event.story.liveCrewMembers
import dev.convocados.ui.screen.event.story.liveCrewRoundScore
import dev.convocados.ui.screen.event.story.scenarioAt
import dev.convocados.ui.screen.event.story.stakeMap
import dev.convocados.ui.screen.event.story.stakesLineups
import kotlinx.serialization.json.Json
import dev.convocados.data.api.StakesPreviewResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Kotlin twin of the client half of `src/lib/stakesPreview.ts` (and the stakes part of `useTeamsState.ts`). */
class StakesLogicTest {
    @Test fun `a win is 3 points, a draw 1, a loss 0, from whichever side you are on`() {
        assertEquals(3, contributionFor("teamOne", "teamOne"))
        assertEquals(0, contributionFor("teamOne", "teamTwo"))
        assertEquals(1, contributionFor("teamTwo", "draw"))
        assertEquals(3, contributionFor("teamTwo", "teamTwo"))
    }

    @Test fun `the results are always teamOne, draw, teamTwo`() {
        assertEquals(listOf("teamOne", "draw", "teamTwo"), OUTCOMES)
    }

    @Test fun `live contribution follows the lineups as they are now`() {
        assertEquals(mapOf("Ana" to 3, "Bruno" to 0), liveContribution(listOf("Ana"), listOf("Bruno"), "teamOne"))
        assertEquals(mapOf("Ana" to 1, "Bruno" to 1), liveContribution(listOf("Ana"), listOf("Bruno"), "draw"))
    }

    @Test fun `a non-participant has no crew entry at all, a free agent has a null one`() {
        val map = crewMapFromLineup(
            listOf(
                StakesLineupPlayer("Ana", "teamOne", "c1", "Reds", participant = true),
                StakesLineupPlayer("Bruno", "teamTwo", null, null, participant = true),
                StakesLineupPlayer("Guest", "teamTwo", null, null, participant = false),
            ),
        )
        assertEquals(CrewRef("c1", "Reds"), map["Ana"])
        assertTrue("Bruno" in map && map["Bruno"] == null)
        assertFalse("Guest" in map)
    }

    @Test fun `the live members are the current lineup grouped by crew`() {
        val crews = mapOf("Ana" to CrewRef("c1", "Reds"), "Bia" to CrewRef("c1", "Reds"), "Guest" to null)
        assertEquals(mapOf("c1" to listOf("Ana", "Bia")), liveCrewMembers(listOf("Ana", "Bia", "Guest"), crews))
    }

    @Test fun `a crew's round score is the mean of its people in the lineup`() {
        val crews = mapOf("Ana" to CrewRef("c1", "Reds"), "Bia" to CrewRef("c1", "Reds"), "Rui" to CrewRef("c2", "Blues"), "Guest" to null)
        val points = mapOf("Ana" to 3, "Bia" to 0, "Rui" to 1, "Guest" to 3)
        val score = liveCrewRoundScore(listOf("Ana", "Bia", "Rui", "Guest"), crews, points)
        assertEquals(1.5, score["c1"]!!, 0.0)
        assertEquals(1.0, score["c2"]!!, 0.0)
        assertEquals(2, score.size)
    }

    private val scenario = StakesScenario(
        outcome = "teamOne",
        players = listOf(
            StakesPlayer("Ana", "teamOne", "c1", "Reds", contribution = 3, rpDelta = 3, rankBefore = 6, rankAfter = 9, tierBefore = 1, tierAfter = 2, placeAfter = 2),
            StakesPlayer("Bia", "teamOne", "c1", "Reds", contribution = 3, rpDelta = 3, rankBefore = 0, rankAfter = 3, tierBefore = 0, tierAfter = 1, placeAfter = 4),
            StakesPlayer("Rui", "teamTwo", "c2", "Blues", contribution = 0, rpDelta = 0, rankBefore = 4, rankAfter = 4, tierBefore = 1, tierAfter = 1, placeAfter = 3),
            StakesPlayer("Guest", "teamTwo", null, null, contribution = 0),
        ),
        crews = listOf(
            StakesCrew("c1", "Reds", roundScore = 3, positionBefore = 3, positionAfter = 1, passed = 2),
            StakesCrew("c2", "Blues", roundScore = 0, positionBefore = 1, positionAfter = 2, passed = -1),
            StakesCrew("c3", "Greens", roundScore = 0, positionBefore = 2, positionAfter = 3, passed = 0),
        ),
    )

    @Test fun `each team's chips are the crews that have someone on it, once`() {
        val chips = crewChips(scenario, emptyMap())
        assertEquals(listOf("c1"), chips[0].map { it.crewId })
        assertEquals(listOf("c2"), chips[1].map { it.crewId })
    }

    @Test fun `a chip's score is the live one when the lineup moved, else the server's`() {
        assertEquals(3.0, crewChips(scenario, emptyMap())[0][0].roundScore, 0.0)
        assertEquals(1.5, crewChips(scenario, mapOf("c1" to 1.5))[0][0].roundScore, 0.0)
    }

    @Test fun `the counting members are the lineup people with that Crew, never a guest or free agent`() {
        assertEquals(listOf("Ana", "Bia"), countedMembers(scenario, "c1"))
        assertEquals(listOf("Rui"), countedMembers(scenario, "c2"))
        assertEquals(emptyList<String>(), countedMembers(scenario, "c3"))
        assertEquals(emptyList<String>(), countedMembers(scenario, "no-crew"))
    }

    @Test fun `a chip says the place and an arrow only when the place changes`() {
        assertEquals("Reds 3 pts ▲2 · #1", CrewChip("c1", "Reds", 3.0, 1, 2).label("3 pts"))
        assertEquals("Blues 0 pts ▼1 · #2", CrewChip("c2", "Blues", 0.0, 2, -1).label("0 pts"))
        assertEquals("Greens 0 pts · #3", CrewChip("c3", "Greens", 0.0, 3, 0).label("0 pts"))
    }

    @Test fun `the sheet's line puts the place in words and the arrow last`() {
        assertEquals("Reds 3 pts #1 of the table ▲2", CrewChip("c1", "Reds", 3.0, 1, 2).tableLabel("3 pts", "#1 of the table"))
        assertEquals("Greens 0 pts #3 of the table", CrewChip("c3", "Greens", 0.0, 3, 0).tableLabel("0 pts", "#3 of the table"))
    }

    @Test fun `a person's stake is the exact RP of the result with the RP, Tier and Place it gives`() {
        val ana = stakeMap(scenario, emptyMap())["Ana"]!!
        assertEquals(3, ana.rpDelta)
        assertEquals(9, ana.rankAfter)
        assertEquals(2, ana.tierAfter)
        assertEquals(2, ana.placeAfter)
        val rui = stakeMap(scenario, emptyMap())["Rui"]!!
        assertEquals(0, rui.rpDelta)
        assertEquals(4, rui.rankAfter)
    }

    @Test fun `a person's stake uses the live points where the lineup moved and waits for the server's Tier and Place`() {
        // Ana was moved to the losing side since the answer: she would now get +0, not +3.
        val stakes = stakeMap(scenario, mapOf("Ana" to 0))
        assertEquals(0, stakes["Ana"]!!.contribution)
        assertEquals(0, stakes["Ana"]!!.rpDelta)
        assertEquals(6, stakes["Ana"]!!.rankAfter)
        assertNull(stakes["Ana"]!!.tierAfter)
        assertNull(stakes["Ana"]!!.placeAfter)
        assertEquals(3, stakes["Bia"]!!.contribution)
        assertEquals(1, stakes["Bia"]!!.tierAfter)
    }

    @Test fun `a server that does not know Places gives no Place`() {
        val old = scenario.copy(players = listOf(StakesPlayer("Ana", "teamOne", contribution = 3, rpDelta = 3, rankBefore = 6, rankAfter = 9)))
        assertNull(stakeMap(old, emptyMap())["Ana"]!!.placeAfter)
    }

    @Test fun `both sides need someone before the server is asked`() {
        assertNull(stakesLineups(emptyList(), listOf("a")))
        assertNull(stakesLineups(listOf("a"), emptyList()))
        assertEquals(listOf("a") to listOf("b"), stakesLineups(listOf("a"), listOf("b")))
    }

    @Test fun `the toggle falls back to the first result`() {
        val preview = StakesPreview(scenarios = listOf(scenario, scenario.copy(outcome = "draw")))
        assertEquals("draw", preview.scenarioAt(1)?.outcome)
        assertEquals("teamOne", preview.scenarioAt(9)?.outcome)
        assertNull(StakesPreview().scenarioAt(0))
    }

    @Test fun `crew colours are the web's, from the same hash`() {
        assertEquals(0xFFEF6C50, crewColorArgb("crew-1"))
        assertEquals(0xFFE0629B, crewColorArgb("a"))
        assertEquals(0xFFEF6C50, crewColorArgb("cmp0abcdefghijklmnopqrstuv"))
        assertEquals(0xFF3FA8A0, crewColorArgb("Ünï-ç😀"))
        assertEquals(0xFF5B8DEF, crewColorArgb("x".repeat(40)))
    }

    @Test fun `the server's answer is read, and an inactive one has no preview`() {
        val json = Json { ignoreUnknownKeys = true }
        val answer = json.decodeFromString<StakesPreviewResponse>(
            """{"active":true,"preview":{"seasonId":"s","seasonName":"Autumn","rankEnabled":true,"roundAvailable":true,"roundsCounted":3,
            "viewerName":"Ana","lineup":[{"name":"Ana","side":"teamOne","crewId":"c1","crewName":"Reds","participant":true}],
            "scenarios":[{"outcome":"draw","players":[{"name":"Ana","side":"teamOne","crewId":"c1","crewName":"Reds","contribution":1,"rpDelta":1,"rankBefore":10,"rankAfter":11,"tierBefore":2,"tierAfter":2,"placeAfter":3,"provisional":false,"passed":0}],
            "crews":[{"crewId":"c1","name":"Reds","roundScore":1,"membersInLineup":1,"positionBefore":1,"positionAfter":1,"passed":0}]}]}}""",
        )
        assertTrue(answer.active)
        assertEquals("Autumn", answer.preview?.seasonName)
        val ana = answer.preview?.scenarios?.single()?.players?.single()
        assertEquals(1, ana?.contribution)
        assertEquals(1, ana?.rpDelta)
        assertEquals(11, ana?.rankAfter)
        assertEquals(3, ana?.placeAfter)
        assertNull(json.decodeFromString<StakesPreviewResponse>("""{"active":false}""").preview)
        assertNotNull(answer.preview)
    }
}
