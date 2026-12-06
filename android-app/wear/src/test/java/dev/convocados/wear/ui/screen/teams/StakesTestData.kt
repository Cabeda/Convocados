package dev.convocados.wear.ui.screen.teams

import dev.convocados.wear.data.api.StakesCrew
import dev.convocados.wear.data.api.StakesPlayer
import dev.convocados.wear.data.api.StakesPreview
import dev.convocados.wear.data.api.StakesScenario

internal fun stakesPreview(
    viewerName: String = "Alice",
    roundAvailable: Boolean = true,
    roundsCounted: Int = 3,
    rankEnabled: Boolean = true,
): StakesPreview {
    if (!roundAvailable) return StakesPreview("Autumn League", rankEnabled, false, roundsCounted, viewerName)
    val players = listOf(
        StakesPlayer("Alice", "teamOne", "Reds", 3, 2),
        StakesPlayer("Bob", "teamTwo", "Blues", 0, 9),
    )
    val crews = listOf(StakesCrew("c1", "Reds", 3, 1, 1), StakesCrew("c2", "Blues", 0, 2, -1))
    fun scenario(outcome: String) = StakesScenario(
        outcome,
        players.map { it.copy(contribution = if (outcome == "draw") 1 else if (it.side == outcome) 3 else 0) },
        crews,
    )
    return StakesPreview("Autumn League", rankEnabled, true, roundsCounted, viewerName, listOf(scenario("teamOne"), scenario("draw"), scenario("teamTwo")))
}
