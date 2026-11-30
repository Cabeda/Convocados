package dev.convocados.ui.screen.event.story

import dev.convocados.data.api.EventDetail
import java.time.Instant

/**
 * What the next-game block shows for this moment of the game. A 1:1 port of
 * `nextGamePhase` in `src/lib/nextGame.ts`:
 * - [Open]: before kickoff — RSVP and lineup.
 * - [Live]: kickoff to the end — the roster stays open.
 * - [SignupsSoon]: a weekly game that has ended but not been reset yet; the roster is still the
 *   finished game's, so nobody can join it.
 * - [None]: a one-off that ended — there is no next game.
 * - [Cancelled]: nothing to join.
 */
enum class NextGamePhase { Open, Live, SignupsSoon, None, Cancelled }

fun nextGamePhase(nowMs: Long, startMs: Long, durationMinutes: Int, weekly: Boolean, cancelled: Boolean): NextGamePhase {
    if (cancelled) return NextGamePhase.Cancelled
    val endMs = startMs + durationMinutes * 60_000L
    if (nowMs >= endMs) return if (weekly) NextGamePhase.SignupsSoon else NextGamePhase.None
    return if (nowMs >= startMs) NextGamePhase.Live else NextGamePhase.Open
}

/**
 * The roster accepts joins and adds only while the game is ahead or running: the server answers 403 once
 * it has ended and 409 once it is cancelled, so the controls are left out rather than shown to fail.
 */
fun NextGamePhase.rosterOpen(): Boolean = this == NextGamePhase.Open || this == NextGamePhase.Live

/** The phase of an event's current game, read from the payload (a weekly game repeats; "cancelled" is the game's status). */
fun nextGamePhaseOf(event: EventDetail, nowMs: Long): NextGamePhase {
    val startMs = runCatching { Instant.parse(event.dateTime).toEpochMilli() }.getOrNull() ?: return NextGamePhase.Open
    return nextGamePhase(
        nowMs = nowMs,
        startMs = startMs,
        durationMinutes = event.durationMinutes,
        weekly = event.isRecurring,
        cancelled = event.gameStatus == "cancelled",
    )
}
