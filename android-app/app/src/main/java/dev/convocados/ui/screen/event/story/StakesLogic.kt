package dev.convocados.ui.screen.event.story

import dev.convocados.data.api.StakesLineupPlayer
import dev.convocados.data.api.StakesPreview
import dev.convocados.data.api.StakesScenario

/**
 * Pure rules of "What's at stake": a port of the client half of `src/lib/stakesPreview.ts` and of the stakes part of
 * `useTeamsState.ts`. No Compose, no I/O. The server works out the standings (the hidden Skill Rating never leaves
 * it); what is derived here is only what depends on which side a person is on, so a move shows at once.
 */

/** A burst of moves is one request: the web's `useStakes` waits this long. */
const val STAKES_DEBOUNCE_MS = 250L

/** The three results, always in this order (the sheet's toggle follows it). */
val OUTCOMES: List<String> = listOf("teamOne", "draw", "teamTwo")

/** A person's Crew, or no entry for someone who is not a Season participant. */
data class CrewRef(val crewId: String, val crewName: String)

/** Season Contribution for a player on [side] under [outcome]: 3 for a win, 1 for a draw, 0 for a loss. */
fun contributionFor(side: String, outcome: String): Int = if (outcome == "draw") 1 else if (outcome == side) 3 else 0

/** Crew per lineup name: null for a Season participant with no Crew; a non-participant has no entry at all (no chip). */
fun crewMapFromLineup(lineup: List<StakesLineupPlayer>): Map<String, CrewRef?> {
    val map = LinkedHashMap<String, CrewRef?>()
    for (p in lineup) {
        if (!p.participant) continue
        map[p.name] = if (p.crewId != null && p.crewName != null) CrewRef(p.crewId, p.crewName) else null
    }
    return map
}

/** Season Contribution per name for the lineups as they are now and the selected result. */
fun liveContribution(teamOne: List<String>, teamTwo: List<String>, outcome: String): Map<String, Int> {
    val map = LinkedHashMap<String, Int>()
    teamOne.forEach { map[it] = contributionFor("teamOne", outcome) }
    teamTwo.forEach { map[it] = contributionFor("teamTwo", outcome) }
    return map
}

/** The roster names behind each Crew's live score, from the same roster and Crew map. */
fun liveCrewMembers(roster: List<String>, crewByPlayer: Map<String, CrewRef?>): Map<String, List<String>> {
    val members = LinkedHashMap<String, MutableList<String>>()
    for (name in roster) {
        val crew = crewByPlayer[name] ?: continue
        members.getOrPut(crew.crewId) { mutableListOf() }.add(name)
    }
    return members
}

/** A Crew's round score: the mean of its members in the lineup. */
fun liveCrewRoundScore(roster: List<String>, crewByPlayer: Map<String, CrewRef?>, contributionByPlayer: Map<String, Int>): Map<String, Double> =
    liveCrewMembers(roster, crewByPlayer).mapValues { (_, names) -> names.sumOf { contributionByPlayer[it] ?: 0 }.toDouble() / names.size }

/**
 * The lineup players whose points make up a Crew's projected round score, in lineup order. A guest,
 * a withdrawn member and a free agent carry no Crew id in the scenario, so their name never appears
 * here — and the projected score and place are exactly what the server computed from these rows.
 */
fun countedMembers(scenario: StakesScenario, crewId: String): List<String> =
    scenario.players.filter { it.crewId == crewId }.map { it.name }

/** A Crew's projected bottom line for one team's header chip. */
data class CrewChip(val crewId: String, val name: String, val roundScore: Double, val positionAfter: Int, val passed: Int) {
    /** The chip's text: "Crew 3 pts ▲1 · #2". Whole points; the arrow only when the place changes. */
    fun label(pts: String): String = "$name $pts${move()} · #$positionAfter"

    /** The sheet's line: "Crew 3 pts #1 of the table ▲2" (the place in words, the arrow last). */
    fun tableLabel(pts: String, place: String): String = "$name $pts $place${move()}"

    private fun move(): String = if (passed > 0) " ▲$passed" else if (passed < 0) " ▼${-passed}" else ""
}

/** The Crews of each team ([teamOne, teamTwo]) with their round score for the selected result, live. */
fun crewChips(scenario: StakesScenario, liveScore: Map<String, Double>): List<List<CrewChip>> =
    listOf("teamOne", "teamTwo").map { side ->
        scenario.players.filter { it.side == side }.mapNotNull { it.crewId }.distinct().mapNotNull { id ->
            scenario.crews.firstOrNull { it.crewId == id }?.let { c ->
                CrewChip(id, c.name, liveScore[id] ?: c.roundScore.toDouble(), c.positionAfter, c.passed)
            }
        }
    }

/**
 * What the selected result means for one person (theirs alone): their points and the exact RP it pays (+3 win, +1 draw,
 * +0 loss, ADR 0058), the RP they would have then, and the Tier and shared Place that RP would give. [tierAfter] and
 * [placeAfter] are null while the lineup has moved since the server's answer: the delta and the RP are known at once,
 * the Tier and Place wait for the next answer rather than guessing.
 */
data class PlayerStakeView(
    val contribution: Int,
    val rpDelta: Int,
    val rankAfter: Int? = null,
    val tierAfter: Int? = null,
    val placeAfter: Int? = null,
)

/** Per-name stakes for the selected result, with the live contribution where the lineup moved since the answer. */
fun stakeMap(scenario: StakesScenario, livePoints: Map<String, Int>): Map<String, PlayerStakeView> =
    scenario.players.associate { p ->
        val live = livePoints[p.name] ?: p.contribution
        // RP is the Season's points, so the delta of a result IS the contribution of the side the person is on now.
        val answered = live == p.contribution
        p.name to if (answered) {
            PlayerStakeView(live, p.rpDelta, p.rankAfter, p.tierAfter, p.placeAfter.takeIf { it > 0 })
        } else {
            PlayerStakeView(live, live, p.rankBefore + live, null, null)
        }
    }

/** The lineups that go to the server: both sides need someone, in the order shown. */
fun stakesLineups(teamOne: List<String>, teamTwo: List<String>): Pair<List<String>, List<String>>? =
    if (teamOne.isNotEmpty() && teamTwo.isNotEmpty()) teamOne to teamTwo else null

/** Which scenario the toggle shows: the chosen one, else the first. */
fun StakesPreview.scenarioAt(index: Int): StakesScenario? = scenarios.getOrNull(index) ?: scenarios.firstOrNull()

/** The crew colours, in the order of `src/lib/crewColors.ts`. */
private val CREW_COLORS = longArrayOf(0xFF5B8DEF, 0xFFE0629B, 0xFF3FA8A0, 0xFFC9A227, 0xFF9B6BFF, 0xFFEF6C50, 0xFF4DB6AC, 0xFFF06292)

/** The same colour per Crew everywhere (a port of `crewColor`: a 32-bit hash of the id's UTF-16 units). */
fun crewColorArgb(crewId: String): Long {
    var hash = 0L
    for (ch in crewId) hash = (hash * 31 + ch.code) and 0xFFFFFFFFL
    return CREW_COLORS[(hash % CREW_COLORS.size).toInt()]
}
