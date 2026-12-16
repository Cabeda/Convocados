package dev.convocados.ui.screen.login

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Kotlin twin of `src/test/fairness-demo.test.ts`: same fixtures, same numbers. */
class FairnessDemoLogicTest {

    private fun inputs(patch: Map<Int, DemoPlayerInput>) =
        (1..10).map { i -> patch[i] ?: DemoPlayerInput("P$i", 5) }

    private fun rated(vararg entries: Pair<String, Int>) =
        entries.map { (name, rating) -> RatedDemoPlayer(name, rating.toDouble()) }

    @Test fun `skill maps symmetrically around average and clamps at the ends`() {
        assertEquals(640.0, skillToRating(1), 0.0)
        assertEquals(960.0, skillToRating(5), 0.0)
        assertEquals(1040.0, skillToRating(6), 0.0)
        assertEquals(1360.0, skillToRating(10), 0.0)
        assertEquals(skillToRating(DEMO_MIN_SKILL), skillToRating(0), 0.0)
        assertEquals(skillToRating(DEMO_MIN_SKILL), skillToRating(-3), 0.0)
        assertEquals(skillToRating(DEMO_MAX_SKILL), skillToRating(99), 0.0)
    }

    @Test fun `validation accepts ten distinct names and rates them`() {
        val result = validateDemoPlayers(
            inputs(mapOf(1 to DemoPlayerInput(" Ana ", 10), 2 to DemoPlayerInput("Ben", 1))),
        )
        assertTrue(result is DemoValidation.Ok)
        val players = (result as DemoValidation.Ok).players
        assertEquals(RatedDemoPlayer("Ana", 1360.0), players[0])
        assertEquals(RatedDemoPlayer("Ben", 640.0), players[1])
        assertEquals(10, players.size)
    }

    @Test fun `validation refuses the wrong count, blank names and duplicates`() {
        assertEquals(
            DemoValidation.Invalid(DemoInvalidReason.COUNT),
            validateDemoPlayers(inputs(emptyMap()).dropLast(1)),
        )
        assertEquals(
            DemoValidation.Invalid(DemoInvalidReason.COUNT),
            validateDemoPlayers(inputs(emptyMap()) + DemoPlayerInput("P11", 5)),
        )
        assertEquals(
            DemoValidation.Invalid(DemoInvalidReason.BLANK),
            validateDemoPlayers(inputs(mapOf(3 to DemoPlayerInput("   ", 5)))),
        )
        assertEquals(
            DemoValidation.Invalid(DemoInvalidReason.DUPLICATE),
            validateDemoPlayers(inputs(mapOf(1 to DemoPlayerInput("Ana", 5), 2 to DemoPlayerInput(" ana ", 5)))),
        )
    }

    @Test fun `a lone star prices the same randomly and balanced`() {
        val result = fairnessDemo(rated("A" to 1400, "B" to 1000, "C" to 1000, "D" to 1000))
        assertEquals(3, result.splitsConsidered)
        assertEquals(25.97, result.randomDelta, 0.05)
        assertEquals(25.97, result.balancedDelta, 0.05)
        assertEquals(76 to 24, result.balancedPercent)
        assertFalse(result.balanced)
        assertTrue("A" in result.teams[0])
        assertEquals(listOf(2, 2), result.teams.map { it.size })
    }

    @Test fun `every split is 50-50 when all ten skills are equal`() {
        val result = fairnessDemo((1..10).map { RatedDemoPlayer("P$it", 1000.0) })
        assertEquals(126, result.splitsConsidered)
        assertEquals(0.0, result.randomDelta, 0.0)
        assertEquals(0.0, result.balancedDelta, 0.0)
        assertEquals(50 to 50, result.balancedPercent)
        assertTrue(result.balanced)
    }

    @Test fun `balanced beats the random average for five stars against five weaker players`() {
        val players = (1..5).map { RatedDemoPlayer("S$it", 1200.0) } +
            (1..5).map { RatedDemoPlayer("W$it", 800.0) }
        val result = fairnessDemo(players)
        assertEquals(126, result.splitsConsidered)
        assertEquals(11.31, result.balancedDelta, 0.05)
        assertTrue(result.balancedDelta < result.randomDelta)
        assertEquals(61 to 39, result.balancedPercent)
        assertEquals(100, result.balancedPercent.first + result.balancedPercent.second)
        assertEquals(listOf(5, 5), result.teams.map { it.size })
        assertEquals(players.map { it.name }.sorted(), result.teams.flatten().sorted())
    }

    @Test fun `the default descending skills balance into the band`() {
        val validation = validateDemoPlayers(
            listOf(10, 9, 8, 7, 6, 5, 4, 3, 2, 1).mapIndexed { i, skill -> DemoPlayerInput("P${i + 1}", skill) },
        )
        assertTrue(validation is DemoValidation.Ok)
        val result = fairnessDemo((validation as DemoValidation.Ok).players)
        assertTrue(result.balanced)
        assertTrue(result.balancedDelta < result.randomDelta)
        assertEquals(52 to 48, result.balancedPercent)
    }

    @Test fun `the demo is deterministic`() {
        val players = rated("A" to 1300, "B" to 900, "C" to 1100, "D" to 800, "E" to 1000, "F" to 700)
        assertEquals(fairnessDemo(players), fairnessDemo(players))
    }

    @Test fun `an odd or empty player count is refused`() {
        assertThrows(IllegalArgumentException::class.java) { fairnessDemo(rated("A" to 1000)) }
        assertThrows(IllegalArgumentException::class.java) {
            fairnessDemo(rated("A" to 1000, "B" to 1000, "C" to 1000))
        }
        assertThrows(IllegalArgumentException::class.java) { fairnessDemo(emptyList()) }
    }
}
