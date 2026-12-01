package dev.convocados.ui.screen.event.story

import dev.convocados.data.api.Player
import dev.convocados.data.api.UserProfile
import dev.convocados.util.findSelfRosterRow

/**
 * The row the page asks "That's you?" about: an organizer added it under the viewer's own name before they signed in,
 * so it carries no account. Only the viewer who has no linked row of their own sees it, and only on an unlinked row:
 * a name is never allowed to take a row that belongs to someone else's account (#1331). Pure, no I/O; the page
 * sends the claim to `POST /api/events/{id}/claim-player` when the viewer taps "That's me".
 */
fun claimableRow(players: List<Player>, viewer: UserProfile?): Player? =
    findSelfRosterRow(players, viewer)?.takeIf { it.userId == null }
