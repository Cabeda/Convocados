package dev.convocados.util

import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.round

/**
 * Kotlin twin of `src/lib/fairnessDemo.ts` — the landing page's fairness proof.
 *
 * Pure and random-free: "Random Δ" is the exact mean over all 126 unordered
 * 5v5 splits, and "Balanced Δ" is the app's own stable-balance fresh draw,
 * priced the same way the event page prices a two-team draw. The UI entry
 * point is a separate, mechanical follow-up; this module is the shared answer
 * both platforms will call, so the numbers cannot drift apart.
 */
const val DEMO_PLAYER_COUNT = 10
const val DEMO_MIN_SKILL = 1
const val DEMO_MAX_SKILL = 10
const val DEMO_BALANCE_BAND = 0.05

data class DemoPlayer(val name: String, val skill: Int)
data class RatedPlayer(val name: String, val rating: Double)
data class BalancedTeams(val sides: List<List<String>>, val chance: Double)
data class FairnessProof(
    val randomDelta: Int,
    val balancedDelta: Int,
    val winPercent: Pair<Int, Int>,
    val balanced: Boolean,
    val teams: List<List<String>>,
)

/** One skill step is 100 ELO points, centred so a 5.5 averages to 1000. */
fun skillToRating(skill: Int): Double = 1000.0 + (skill - 5.5) * 100

fun expectedScore(player: Double, opponent: Double): Double =
    1.0 / (1.0 + 10.0.pow((opponent - player) / 400.0))

fun winChance(one: List<Double>, two: List<Double>): Double =
    if (one.isEmpty() || two.isEmpty()) 0.5 else expectedScore(one.average(), two.average())

/** All 126 unordered 5v5 splits. Player zero stays on side A, so each appears once. */
fun allFiveVsFiveSplits(players: List<RatedPlayer>): List<Pair<List<RatedPlayer>, List<RatedPlayer>>> {
    if (players.size != DEMO_PLAYER_COUNT) return emptyList()
    val first = players[0]
    val rest = players.drop(1)
    val splits = mutableListOf<Pair<List<RatedPlayer>, List<RatedPlayer>>>()
    val chosen = mutableListOf<RatedPlayer>()
    fun walk(start: Int) {
        if (chosen.size == DEMO_PLAYER_COUNT / 2 - 1) {
            val a = listOf(first) + chosen
            val inA = a.map { it.name }.toSet()
            splits.add(a to rest.filterNot { it.name in inA })
            return
        }
        for (i in start until rest.size) {
            chosen.add(rest[i])
            walk(i + 1)
            chosen.removeAt(chosen.lastIndex)
        }
    }
    walk(0)
    return splits
}

/** A fresh stable-balance draw, mirroring the no-history path of the web's `stableBalance`. */
fun stableBalance(players: List<RatedPlayer>): BalancedTeams {
    val rating = players.associate { it.name to it.rating }
    val sides = mutableListOf(mutableListOf<String>(), mutableListOf<String>())
    val ratingsOf = { side: List<String> -> side.map { rating[it] ?: 1000.0 } }
    val chanceOf = { winChance(ratingsOf(sides[0]), ratingsOf(sides[1])) }
    val gap = { abs(chanceOf() - 0.5) }

    for (p in players.sortedWith(compareByDescending<RatedPlayer> { it.rating }.thenBy { it.name })) {
        val target = if (sides[0].size != sides[1].size) {
            if (sides[0].size < sides[1].size) 0 else 1
        } else {
            if (chanceOf() <= 0.5) 0 else 1
        }
        sides[target].add(p.name)
    }

    while (abs(sides[0].size - sides[1].size) > 1) {
        val from = if (sides[0].size > sides[1].size) 0 else 1
        var best = -1
        var bestGap = Double.POSITIVE_INFINITY
        for (i in sides[from].indices) {
            val name = sides[from][i]
            sides[from].removeAt(i)
            sides[1 - from].add(name)
            val g = gap()
            sides[1 - from].removeAt(sides[1 - from].lastIndex)
            sides[from].add(i, name)
            if (g < bestGap) {
                bestGap = g
                best = i
            }
        }
        val name = sides[from].removeAt(best)
        sides[1 - from].add(name)
    }

    while (gap() > DEMO_BALANCE_BAND) {
        val before = gap()
        var bestSwap: Pair<Int, Int>? = null
        var bestGap = before
        for (i in sides[0].indices) {
            for (j in sides[1].indices) {
                val tmp = sides[0][i]
                sides[0][i] = sides[1][j]
                sides[1][j] = tmp
                val g = gap()
                val back = sides[0][i]
                sides[0][i] = sides[1][j]
                sides[1][j] = back
                if (g < bestGap) {
                    bestGap = g
                    bestSwap = i to j
                }
            }
        }
        if (bestSwap == null) break
        val (i, j) = bestSwap!!
        val tmp = sides[0][i]
        sides[0][i] = sides[1][j]
        sides[1][j] = tmp
    }

    return BalancedTeams(listOf(sides[0].toList(), sides[1].toList()), chanceOf())
}

/** Null for an incomplete roster, so no caller divides by zero. */
fun computeFairnessDemo(players: List<DemoPlayer>): FairnessProof? {
    if (players.size != DEMO_PLAYER_COUNT) return null
    val rated = players.map { RatedPlayer(it.name, skillToRating(it.skill)) }
    val splits = allFiveVsFiveSplits(rated)
    val randomDelta = round(
        (splits.sumOf { (a, b) -> abs(winChance(a.map { it.rating }, b.map { it.rating }) - 0.5) } / splits.size) * 100,
    ).toInt()
    val balanced = stableBalance(rated)
    val one = round(balanced.chance * 100).toInt()
    return FairnessProof(
        randomDelta = randomDelta,
        balancedDelta = abs(one - 50),
        winPercent = one to (100 - one),
        balanced = abs(one - 50) <= DEMO_BALANCE_BAND * 100,
        teams = balanced.sides,
    )
}
