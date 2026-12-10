package dev.convocados.wear.ui.screen.teams

import dev.convocados.wear.data.api.StakesPlayer
import dev.convocados.wear.data.api.StakesPreview
import dev.convocados.wear.data.api.StakesScenario

/** A burst of roster moves is one request: the web's `useStakes` waits this long. */
const val STAKES_DEBOUNCE_MS = 250L

fun StakesPreview.scenarioAt(index: Int): StakesScenario? = scenarios.getOrNull(index) ?: scenarios.firstOrNull()

/** The viewer's own projected Rank movement: the server strips everyone else's. */
fun viewerStake(data: StakesPreview, scenario: StakesScenario?): StakesPlayer? = scenario?.players?.firstOrNull { it.name == data.viewerName }

/** " ▲2", " ▼1", or empty when the place holds (the leading space is the web's). */
fun crewMove(passed: Int): String = if (passed > 0) " ▲$passed" else if (passed < 0) " ▼${-passed}" else ""

/** The lineup players whose points make up a Crew's projected round score, in lineup order. */
fun countedMembers(scenario: StakesScenario, crewName: String): List<String> =
    scenario.players.filter { it.crewName == crewName }.map { it.name }

/** The crew colours, in the order of `src/lib/crewColors.ts`. */
private val CREW_COLORS = longArrayOf(
    0xFF5B8DEF, 0xFFE0629B, 0xFF3FA8A0, 0xFFC9A227,
    0xFF9B6BFF, 0xFFEF6C50, 0xFF4DB6AC, 0xFFF06292,
)

fun crewColorArgb(crewId: String): Long {
    var hash = 0L
    for (ch in crewId) hash = (hash * 31 + ch.code) and 0xFFFFFFFFL
    return CREW_COLORS[(hash % CREW_COLORS.size).toInt()]
}
