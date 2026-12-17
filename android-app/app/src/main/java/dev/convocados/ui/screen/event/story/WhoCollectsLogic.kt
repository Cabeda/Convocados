package dev.convocados.ui.screen.event.story

import dev.convocados.data.api.PayerState

/**
 * The "Who's collecting?" line under the next game's meta, as data. Mirrors `WhoCollects.tsx`: it says nothing for
 * a game with no price or untracked payments, and offers the viewer only what they may do.
 */
sealed interface WhoCollectsLine {
    /** Nothing to say (no price, untracked, or not allowed to read it). */
    data object Hidden : WhoCollectsLine

    data class Shown(
        /** Null while the role is vacant. */
        val collector: String?,
        /** The viewer is the collector: "I'm collecting" + "I can't this week". */
        val mine: Boolean,
        /** "I'll collect": the role is open and the viewer is on the roster. */
        val canClaim: Boolean,
        /** "Take over": someone else collects and the viewer is on the roster. */
        val canTakeOver: Boolean,
        /** "Choose who" / "Change": the organizer names someone else. */
        val canChoose: Boolean,
        /** The collector is the viewer and shares nothing yet: where to add how they are paid. */
        val needsDetails: Boolean,
        /** Someone else collects and shares nothing: say so plainly. */
        val noDetails: Boolean,
    ) : WhoCollectsLine
}

fun whoCollectsLine(state: PayerState?): WhoCollectsLine {
    if (state == null || state.mode == "untracked" || !state.hasCost) return WhoCollectsLine.Hidden
    val collector = if (!state.vacant) state.payerName else null
    val mine = collector != null && state.isPayer
    return WhoCollectsLine.Shown(
        collector = collector,
        mine = mine,
        canClaim = !mine && state.isRosterPlayer && collector == null,
        canTakeOver = !mine && state.isRosterPlayer && collector != null,
        // The server says who may assign and hands the roster; never a second local source of truth.
        canChoose = state.canManage && state.candidates.isNotEmpty(),
        needsDetails = mine && state.payerHasDetails != true && !state.payerDetailsUrl.isNullOrBlank(),
        noDetails = collector != null && !mine && state.payerHasDetails == false,
    )
}

/** Where "Add payment details" goes: the server hands back a path on the site (`/users/{id}#payment-details`). */
fun paymentDetailsUrl(serverUrl: String, path: String): String =
    if (path.startsWith("http://") || path.startsWith("https://")) path else serverUrl.trimEnd('/') + "/" + path.trimStart('/')

/**
 * Whether a successful assignment should close the picker. The generation is sticky (the ViewModel
 * survives rotation), so compare it with the one observed when the picker opened rather than with zero.
 */
fun assignmentAdvancedSinceOpen(assignGeneration: Int, generationAtOpen: Int): Boolean =
    assignGeneration > generationAtOpen
