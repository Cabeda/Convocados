package dev.convocados.ui.screen.login

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.pow

/**
 * Pure logic of the landing fairness demo (#2380): a Kotlin port of
 * `src/lib/fairnessDemo.ts`, so the Android login screen prices the proof
 * exactly like the web landing page. No Compose, no I/O: `FairnessDemoLogicTest`
 * covers the same fixtures as the web suite.
 *
 * Random Δ averages |win chance − 50%| over every unordered equal split;
 * balanced Δ is the same fresh-draw greedy + swap improvement the server's
 * `stableBalance` performs with no previous lineup.
 */

const val DEMO_PLAYER_COUNT = 10
const val DEMO_MIN_SKILL = 1
const val DEMO_MAX_SKILL = 10

private const val BALANCE_BAND = 0.05

/** What a visitor types for one demo player: a name and a 1–10 skill. */
data class DemoPlayerInput(val name: String, val skill: Int)

data class RatedDemoPlayer(val name: String, val rating: Double)

enum class DemoInvalidReason { COUNT, BLANK, DUPLICATE }

sealed interface DemoValidation {
    data class Ok(val players: List<RatedDemoPlayer>) : DemoValidation
    data class Invalid(val reason: DemoInvalidReason) : DemoValidation
}

/** Skill 5.5 is average (1000); one step is 80 rating points. Out-of-range picks clamp. */
fun skillToRating(skill: Int): Double {
    val clamped = skill.coerceIn(DEMO_MIN_SKILL, DEMO_MAX_SKILL)
    return 1000.0 + (clamped - 5.5) * 80.0
}

/** Ten distinct, non-blank names (trimmed, case-insensitive) or the tap stays off. */
fun validateDemoPlayers(inputs: List<DemoPlayerInput>): DemoValidation {
    if (inputs.size != DEMO_PLAYER_COUNT) return DemoValidation.Invalid(DemoInvalidReason.COUNT)
    val names = inputs.map { it.name.trim() }
    if (names.any { it.isEmpty() }) return DemoValidation.Invalid(DemoInvalidReason.BLANK)
    val seen = mutableSetOf<String>()
    for (name in names) {
        if (!seen.add(name.lowercase())) return DemoValidation.Invalid(DemoInvalidReason.DUPLICATE)
    }
    return DemoValidation.Ok(inputs.mapIndexed { i, input -> RatedDemoPlayer(names[i], skillToRating(input.skill)) })
}

data class FairnessDemoResult(
    /** Mean |win chance − 50%| over every unordered split, in percentage points. */
    val randomDelta: Double,
    /** |win chance − 50%| of the balanced draw, in percentage points. */
    val balancedDelta: Double,
    /** Team one's win chance under the balanced draw, 0..1. */
    val balancedChance: Double,
    /** Win chance per balanced side in whole percent, summing to 100. */
    val balancedPercent: Pair<Int, Int>,
    /** Inside the 45–55% balance band, judged on the shown percentages. */
    val balanced: Boolean,
    /** Player names per balanced side. */
    val teams: List<List<String>>,
    /** How many unordered splits the random average covers. */
    val splitsConsidered: Int,
)

private fun expectedScore(playerRating: Double, opponentRating: Double): Double =
    1.0 / (1.0 + 10.0.pow((opponentRating - playerRating) / 400.0))

private fun teamAverage(ratings: List<Double>): Double =
    if (ratings.isEmpty()) 1000.0 else ratings.average()

private fun winChance(one: List<Double>, two: List<Double>): Double =
    expectedScore(teamAverage(one), teamAverage(two))

private fun chanceOf(sides: List<List<RatedDemoPlayer>>): Double =
    winChance(sides[0].map { it.rating }, sides[1].map { it.rating })

/** The fresh-draw half of `stableBalance`: strongest first to the smaller/weaker side, then improving swaps. */
private fun balancedTeams(players: List<RatedDemoPlayer>): List<List<RatedDemoPlayer>> {
    val sides: List<MutableList<RatedDemoPlayer>> = listOf(mutableListOf(), mutableListOf())
    val sorted = players.sortedWith(compareByDescending<RatedDemoPlayer> { it.rating }.thenBy { it.name })
    for (player in sorted) {
        val target = when {
            sides[0].size != sides[1].size -> if (sides[0].size < sides[1].size) 0 else 1
            chanceOf(sides) <= 0.5 -> 0
            else -> 1
        }
        sides[target].add(player)
    }
    while (abs(chanceOf(sides) - 0.5) > BALANCE_BAND) {
        var bestI = -1
        var bestJ = -1
        var bestGap = abs(chanceOf(sides) - 0.5)
        for (i in sides[0].indices) {
            for (j in sides[1].indices) {
                val held = sides[0][i]
                sides[0][i] = sides[1][j]
                sides[1][j] = held
                val gap = abs(chanceOf(sides) - 0.5)
                sides[1][j] = sides[0][i]
                sides[0][i] = held
                if (gap < bestGap) {
                    bestGap = gap
                    bestI = i
                    bestJ = j
                }
            }
        }
        if (bestI == -1) break
        val held = sides[0][bestI]
        sides[0][bestI] = sides[1][bestJ]
        sides[1][bestJ] = held
    }
    return sides
}

/**
 * Price [players] two ways. Any even count of at least two works; the demo
 * always passes ten (126 unordered splits). Throws [IllegalArgumentException]
 * on an odd or empty count rather than pricing half a team.
 */
fun fairnessDemo(players: List<RatedDemoPlayer>): FairnessDemoResult {
    require(players.size >= 2 && players.size % 2 == 0) {
        "fairnessDemo needs an even player count of at least 2, got ${players.size}"
    }
    val half = players.size / 2
    var total = 0.0
    var splits = 0
    for (mask in 0 until (1 shl players.size)) {
        if ((mask and 1) == 0) continue
        if (Integer.bitCount(mask) != half) continue
        val one = players.filterIndexed { index, _ -> ((mask shr index) and 1) != 0 }.map { it.rating }
        val two = players.filterIndexed { index, _ -> ((mask shr index) and 1) == 0 }.map { it.rating }
        total += abs(winChance(one, two) - 0.5) * 100.0
        splits++
    }

    val teams = balancedTeams(players)
    val chance = chanceOf(teams)
    // Judge the percentages as shown, mirroring `teamBalanceView` on the web.
    val onePercent = floor(chance * 100.0 + 0.5).toInt()
    return FairnessDemoResult(
        randomDelta = total / splits,
        balancedDelta = abs(chance - 0.5) * 100.0,
        balancedChance = chance,
        balancedPercent = onePercent to (100 - onePercent),
        balanced = abs(onePercent - 50) <= (BALANCE_BAND * 100).toInt(),
        teams = teams.map { side -> side.map { it.name } },
        splitsConsidered = splits,
    )
}
