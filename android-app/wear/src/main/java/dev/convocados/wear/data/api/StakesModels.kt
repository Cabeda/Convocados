package dev.convocados.wear.data.api

import kotlinx.serialization.Serializable
@Serializable
data class StakesPreviewResponse(val active: Boolean = false, val preview: StakesPreview? = null)
@Serializable
data class StakesPreviewRequest(val teamOne: List<String>, val teamTwo: List<String>)

/** The Season's standings under each possible result of the next game (ADR 0050). */
@Serializable
data class StakesPreview(
    val seasonName: String = "",
    val rankEnabled: Boolean = false,
    val roundAvailable: Boolean = false,
    val roundsCounted: Int = 0,
    val viewerName: String = "",
    val scenarios: List<StakesScenario> = emptyList(),
)
@Serializable
data class StakesScenario(val outcome: String, val players: List<StakesPlayer> = emptyList(), val crews: List<StakesCrew> = emptyList())
@Serializable
data class StakesPlayer(
    val name: String,
    val side: String = "teamOne",
    val crewName: String? = null,
    val contribution: Int = 0,
    val rpDelta: Int = 0,
    val provisional: Boolean = false,
)
@Serializable
data class StakesCrew(
    val crewId: String,
    val name: String,
    val roundScore: Int = 0,
    val positionAfter: Int = 0,
    val passed: Int = 0,
)
