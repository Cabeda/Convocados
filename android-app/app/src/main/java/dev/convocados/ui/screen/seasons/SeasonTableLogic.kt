package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.LeaderboardPayload
import dev.convocados.data.api.LeaderboardPlayer
import dev.convocados.data.api.PlayerGameResult
import dev.convocados.data.api.SeasonRankPayload
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.roundToInt

/**
 * Pure rules of the Season player table (ADR 0058): no Compose, no I/O. A port of the logic of the web
 * `SeasonRankTable`. The official order comes from the server (Place, then name); this file only merges the two
 * payloads that describe a player, applies the viewer's optional re-sort, and derives the small facts a row shows.
 */

/** How often the table refetches itself while its screen is resumed (the web polls at the same rhythm). */
const val SEASON_POLL_MS = 15_000L

/** The columns the table can be re-sorted by. The Place column is always the official one, whatever is picked. */
enum class SeasonSortKey { Name, Rp, Played, Wins, Draws, Losses, GoalsFor, GoalsAgainst, GoalDifference, Goals, Assists, Mvp }

/** A viewer's sort: null (no [SeasonSort] at all) is the official order. */
data class SeasonSort(val key: SeasonSortKey, val descending: Boolean)

/** One row of the table: everything a collapsed row and its expanded detail need. */
data class SeasonTableRow(
    val name: String,
    val crewName: String? = null,
    /** The shared Place (1, 2, 2, 4); 0 when the server did not say. */
    val place: Int,
    /** Rank Points: the player's Season points. */
    val rp: Int,
    /** The Tier index, or null when no cut-offs are known (never provisional: every member has a Tier from game one). */
    val tier: Int?,
    val played: Int = 0,
    val wins: Int = 0,
    val draws: Int = 0,
    val losses: Int = 0,
    /** TEAM goals while the player was on the pitch. */
    val goalsFor: Int = 0,
    val goalsAgainst: Int = 0,
    val goalDifference: Int = 0,
    /** The player's own goals, assists and MVP awards in the Season. */
    val goals: Int = 0,
    val assists: Int = 0,
    val mvp: Int = 0,
    /** First criterion separating this row from the one below: `rp`, `games`, `goalDifference`, `goalsFor` or `wins`. */
    val decidedBy: String? = null,
    val games: List<PlayerGameResult> = emptyList(),
)

/** The table: [showDetails] is false when the server hid the competitive data from this viewer. */
data class SeasonTable(
    val rows: List<SeasonTableRow>,
    val edges: List<Double>,
    val showDetails: Boolean,
)

private fun nameKey(name: String): String = name.trim().lowercase()

/**
 * Merges the ungated `/rank` payload (Place, RP, Tier for every member) with the gated leaderboard (W-D-L, team goals,
 * own goals/assists/MVP, per-game rows). Either may be missing: a hidden or failed leaderboard leaves a table of
 * Place, Tier and RP only; a missing `/rank` falls back to the leaderboard's own Place and RP.
 */
fun buildSeasonTable(rank: SeasonRankPayload?, leaderboard: LeaderboardPayload?): SeasonTable {
    val edges = rank?.edges.orEmpty()
    val stats = leaderboard?.takeIf { !it.hidden }?.players.orEmpty()
    val showDetails = stats.isNotEmpty()
    val statsByName = stats.associateBy { nameKey(it.name) }

    val rows = mutableListOf<SeasonTableRow>()
    val seen = mutableSetOf<String>()
    for (p in rank?.players.orEmpty()) {
        val s = statsByName[nameKey(p.name)]
        val rp = p.display.roundToInt()
        rows += rowOf(
            name = p.name,
            place = if (p.place > 0) p.place else s?.rank ?: 0,
            rp = rp,
            tier = p.tier,
            decidedBy = s?.decidedBy ?: p.decidedBy,
            stats = s,
            playedFallback = p.games,
        )
        seen += nameKey(p.name)
    }
    for (s in stats) {
        if (nameKey(s.name) in seen) continue
        val rp = s.points.roundToInt()
        rows += rowOf(s.name, s.rank, rp, if (edges.isEmpty()) null else tierFor(rp, edges), s.decidedBy, s, s.played)
    }
    return SeasonTable(rows = officialOrder(rows), edges = edges, showDetails = showDetails)
}

private fun rowOf(
    name: String,
    place: Int,
    rp: Int,
    tier: Int?,
    decidedBy: String?,
    stats: LeaderboardPlayer?,
    playedFallback: Int,
) = SeasonTableRow(
    name = name,
    crewName = stats?.crewName,
    place = place,
    rp = rp,
    tier = tier,
    played = stats?.played ?: playedFallback,
    wins = stats?.wins ?: 0,
    draws = stats?.draws ?: 0,
    losses = stats?.losses ?: 0,
    goalsFor = stats?.goalsFor ?: 0,
    goalsAgainst = stats?.goalsAgainst ?: 0,
    goalDifference = stats?.goalDifference ?: 0,
    goals = stats?.goals ?: 0,
    assists = stats?.assists ?: 0,
    mvp = stats?.mvp ?: 0,
    decidedBy = decidedBy,
    games = stats?.games.orEmpty(),
)

/**
 * Crewed rows first, then the uncrewed: a presentational sectioning of the order already
 * chosen (official or sorted), never a re-ranking — Places stay overall.
 */
fun sectionedRows(rows: List<SeasonTableRow>): List<SeasonTableRow> =
    rows.filter { !it.crewName.isNullOrBlank() } + rows.filter { it.crewName.isNullOrBlank() }

/** True when both sections exist, so the table shows the "Uncrewed players" heading between them. */
fun hasUncrewedSection(rows: List<SeasonTableRow>): Boolean =
    rows.any { !it.crewName.isNullOrBlank() } && rows.any { it.crewName.isNullOrBlank() }

/** Place first, then name: the name only orders the display, it never splits a Place. */
fun officialOrder(rows: List<SeasonTableRow>): List<SeasonTableRow> =
    rows.sortedWith(compareBy<SeasonTableRow> { if (it.place > 0) it.place else Int.MAX_VALUE }.thenBy { it.name.lowercase() })

/** The Tier for [rp]: the last band whose cut-off is at or below it (mirrors the web `tierOf`). */
fun tierFor(rp: Int, edges: List<Double>): Int {
    var tier = 0
    for ((i, edge) in edges.withIndex()) if (rp >= edge) tier = i
    return tier
}

/**
 * The sort a header starts with: names A-Z, every number biggest first, except the two where fewer is better
 * (losses and team goals against), which start fewest first.
 */
fun defaultSort(key: SeasonSortKey): SeasonSort =
    SeasonSort(key, descending = key != SeasonSortKey.Name && key != SeasonSortKey.Losses && key != SeasonSortKey.GoalsAgainst)

/** Tapping the active header reverses it; tapping another starts that column at its natural direction. */
fun toggleSort(current: SeasonSort?, key: SeasonSortKey): SeasonSort =
    if (current?.key == key) current.copy(descending = !current.descending) else defaultSort(key)

/** The rows in the viewer's order. Equal values keep the official order, and a null [sort] is the official order. */
fun sortRows(official: List<SeasonTableRow>, sort: SeasonSort?): List<SeasonTableRow> {
    if (sort == null) return official
    val base: Comparator<SeasonTableRow> = when (sort.key) {
        SeasonSortKey.Name -> compareBy { it.name.lowercase() }
        SeasonSortKey.Rp -> compareBy { it.rp }
        SeasonSortKey.Played -> compareBy { it.played }
        SeasonSortKey.Wins -> compareBy { it.wins }
        SeasonSortKey.Draws -> compareBy { it.draws }
        SeasonSortKey.Losses -> compareBy { it.losses }
        SeasonSortKey.GoalsFor -> compareBy { it.goalsFor }
        SeasonSortKey.GoalsAgainst -> compareBy { it.goalsAgainst }
        SeasonSortKey.GoalDifference -> compareBy { it.goalDifference }
        SeasonSortKey.Goals -> compareBy { it.goals }
        SeasonSortKey.Assists -> compareBy { it.assists }
        SeasonSortKey.Mvp -> compareBy { it.mvp }
    }
    // sortedWith is stable, so a tie falls back to the official order the list came in.
    return official.sortedWith(if (sort.descending) base.reversed() else base)
}

/** The own goals / assists / MVP columns are worth a column only once somebody has one recorded (they are optional). */
fun hasReadingStats(rows: List<SeasonTableRow>): Boolean = rows.any { it.goals > 0 || it.assists > 0 || it.mvp > 0 }

/** How far a player is through their Tier and what is left to the next one; null at the top Tier. */
data class TierProgress(val fraction: Float, val toNext: Int, val nextTier: Int)

fun tierProgress(rp: Int, tier: Int, edges: List<Double>): TierProgress? {
    val hi = edges.getOrNull(tier + 1) ?: return null
    val lo = edges.getOrNull(tier) ?: 0.0
    val span = hi - lo
    val fraction = if (span <= 0.0) 1f else ((rp - lo) / span).coerceIn(0.0, 1.0).toFloat()
    return TierProgress(fraction, toNext = (hi - rp).roundToInt().coerceAtLeast(0), nextTier = tier + 1)
}

/** What separated a row from the one under it, in the order the criteria are applied. */
enum class DecidedBy { Rp, Games, GoalDifference, GoalsFor, Wins, Level }

/**
 * The "decided by" fact for the row at [index] of the OFFICIAL order. Null for the last row; [DecidedBy.Level] for a
 * row that shares its Place with the one below (nothing separated them).
 */
fun decidedByFor(official: List<SeasonTableRow>, index: Int): DecidedBy? {
    val row = official.getOrNull(index) ?: return null
    val next = official.getOrNull(index + 1) ?: return null
    return when (row.decidedBy) {
        "rp" -> DecidedBy.Rp
        "games" -> DecidedBy.Games
        "goalDifference" -> DecidedBy.GoalDifference
        "goalsFor" -> DecidedBy.GoalsFor
        "wins" -> DecidedBy.Wins
        else -> if (row.place > 0 && row.place == next.place) DecidedBy.Level else null
    }
}

/** The Tier cut-offs in RP, from the Season's own edges: `(tier index, first RP of that Tier)`. */
fun tierCutoffs(edges: List<Double>): List<Pair<Int, Int>> = edges.mapIndexed { i, e -> i to e.roundToInt() }

/** `+3`, `+1`, `+0` for what a game pays (a result never takes RP away). */
fun formatRpDelta(delta: Int): String = if (delta >= 0) "+$delta" else "$delta"

/** A game's date for the per-game list, in the viewer's locale and zone; the raw date part if it cannot be parsed. */
fun formatGameDate(iso: String, locale: Locale = Locale.getDefault(), zone: ZoneId = ZoneId.systemDefault()): String =
    runCatching {
        DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).format(Instant.parse(iso).atZone(zone))
    }.getOrDefault(iso.take(10))
