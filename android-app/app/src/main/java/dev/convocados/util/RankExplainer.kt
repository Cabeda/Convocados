package dev.convocados.util

/**
 * Renders a number the way JavaScript's `String(n)` does — no trailing `.0` —
 * so RP and cut-offs read as whole numbers, like the web.
 */
internal fun jsNumber(value: Double): String =
    if (value == value.toLong().toDouble()) value.toLong().toString() else value.toString()

/**
 * The per-event Rank explainer URL (ADR 0058). The page explains the Season's rules itself (3 / 1 / 0 RP, the Tier
 * cut-offs from the Season's own edges, the tie-break chain), so the link only names the Season; there are no game
 * numbers to pre-fill any more. Mirrors the web `buildRankExplainerHref`.
 */
fun buildRankExplainerUrl(
    serverUrl: String,
    eventId: String,
    seasonId: String? = null,
): String {
    val query = if (seasonId.isNullOrBlank()) "" else "?seasonId=${encodeQuery(seasonId)}"
    return "${serverUrl.trimEnd('/')}/events/$eventId/rank-explainer$query"
}

private fun encodeQuery(value: String): String =
    java.net.URLEncoder.encode(value, "UTF-8")
