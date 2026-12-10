package dev.convocados.data.api

import kotlinx.serialization.Serializable

/** `POST /api/events/{id}/stakes-preview`: `active` is false when there is nothing to project (no Season, scored game). */
@Serializable
data class StakesPreviewResponse(
    val active: Boolean = false,
    val preview: StakesPreview? = null,
)

@Serializable
data class StakesPreviewRequest(val teamOne: List<String>, val teamTwo: List<String>)

/** The Season's standings under each possible result of the next game (ADR 0050). */
@Serializable
data class StakesPreview(
    val seasonId: String = "",
    val seasonName: String = "",
    val rankEnabled: Boolean = false,
    val roundAvailable: Boolean = false,
    val roundsCounted: Int = 0,
    /** The viewer's lineup name: per-player Rank movement is theirs alone. */
    val viewerName: String = "",
    val lineup: List<StakesLineupPlayer> = emptyList(),
    /** Empty when the Season has no round left. Always teamOne, draw, teamTwo, in that order. */
    val scenarios: List<StakesScenario> = emptyList(),
)

@Serializable
data class StakesLineupPlayer(
    val name: String,
    val side: String = "teamOne",
    val crewId: String? = null,
    val crewName: String? = null,
    /** A Season participant (has a Rank; may be a free agent with no Crew). */
    val participant: Boolean = false,
)

@Serializable
data class StakesScenario(
    /** `teamOne`, `draw` or `teamTwo`. */
    val outcome: String,
    val players: List<StakesPlayer> = emptyList(),
    val crews: List<StakesCrew> = emptyList(),
)

@Serializable
data class StakesPlayer(
    val name: String,
    val side: String = "teamOne",
    val crewId: String? = null,
    val crewName: String? = null,
    /** 3 for a win, 1 for a draw, 0 for a loss. */
    val contribution: Int = 0,
    /** Exact RP this result pays: +3 win, +1 draw, +0 loss. */
    val rpDelta: Int = 0,
    /** RP before and after the result (RP = the Season's points). */
    val rankBefore: Int = 0,
    val rankAfter: Int = 0,
    val tierBefore: Int = 0,
    val tierAfter: Int = 0,
    /** The shared Place this result would give; 0 from a server that predates Places. */
    val placeAfter: Int = 0,
    /** Places climbed on the Rank ladder (positive = up). */
    val passed: Int = 0,
)

@Serializable
data class StakesCrew(
    val crewId: String,
    val name: String,
    val roundScore: Int = 0,
    val membersInLineup: Int = 0,
    val positionBefore: Int = 0,
    val positionAfter: Int = 0,
    /** Places climbed in the standings (positive = up). */
    val passed: Int = 0,
)
