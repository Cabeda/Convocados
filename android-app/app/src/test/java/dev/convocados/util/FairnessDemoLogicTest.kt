package dev.convocados.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Kotlin twin of `src/test/fairness-demo.test.ts` — one test per path through the seam. */
class FairnessDemoLogicTest {
    private val names = listOf("Ada", "Ben", "Cleo", "Dio", "Elle", "Finn", "Gia", "Hugo", "Ivy", "Jo")

    private fun lineup(skills: List<Int>) =
        names.zip(skills).map { (name, skill) -> DemoPlayer(name, skill) }

    @Test fun `skill mapping is monotonic and centred`() {
        assertTrue(skillToRating(DEMO_MIN_SKILL) < skillToRating(DEMO_MAX_SKILL))
        assertEquals(1000.0, skillToRating(5.5), 0.0001)
        for (s in DEMO_MIN_SKILL..DEMO_MAX_SKILL) {
            assertTrue(skillToRating(s) >= 500.0)
            assertTrue(skillToRating(s) <= 1500.0)
        }
    }

    @Test fun `all 126 unordered 5v5 splits are complete and unique`() {
        val rated = names.mapIndexed { i, name -> RatedPlayer(name, skillToRating(i + 1)) }
        val splits = allFiveVsFiveSplits(rated)
        assertEquals(126, splits.size)
        val signatures = mutableSetOf<String>()
        for ((a, b) in splits) {
            assertEquals(5, a.size)
            assertEquals(5, b.size)
            assertEquals(DEMO_PLAYER_COUNT, (a + b).map { it.name }.toSet().size)
            signatures.add(a.map { it.name }.sorted().joinToString(","))
        }
        assertEquals(splits.size, signatures.size)
    }

    @Test fun `a roster that is not ten yields no splits`() {
        val rated = names.mapIndexed { i, name -> RatedPlayer(name, skillToRating(i + 1)) }
        assertTrue(allFiveVsFiveSplits(rated.drop(1)).isEmpty())
    }

    @Test fun `a varied group is visibly fairer when balanced than at random`() {
        val proof = computeFairnessDemo(lineup((1..10).toList()))!!
        assertTrue(proof.randomDelta > proof.balancedDelta)
        assertTrue(proof.balanced)
        assertEquals(100, proof.winPercent.first + proof.winPercent.second)
        assertTrue(proof.winPercent.first in 45..55)
        assertEquals(5, proof.teams[0].size)
        assertEquals(5, proof.teams[1].size)
        assertEquals(names.toSet(), (proof.teams[0] + proof.teams[1]).toSet())
    }

    @Test fun `an evenly matched group has zero delta and a 50-50 chance`() {
        val proof = computeFairnessDemo(lineup(List(10) { 5 }))!!
        assertEquals(0, proof.randomDelta)
        assertEquals(0, proof.balancedDelta)
        assertEquals(50 to 50, proof.winPercent)
        assertTrue(proof.balanced)
        assertFalse(proof.randomDelta > proof.balancedDelta)
    }

    @Test fun `the proof is deterministic and independent of input order`() {
        val players = lineup((1..10).toList())
        val first = computeFairnessDemo(players)
        assertEquals(first, computeFairnessDemo(players))
        assertEquals(first, computeFairnessDemo(players.drop(5) + players.take(5)))
    }

    @Test fun `an incomplete roster returns null rather than a NaN proof`() {
        assertNull(computeFairnessDemo(lineup((1..9).toList())))
    }
}
