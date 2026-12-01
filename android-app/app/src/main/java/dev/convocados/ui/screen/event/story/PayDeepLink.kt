package dev.convocados.ui.screen.event.story

/** What `?action=pay` (a link, or the payment-nudge push) does once the page can tell. */
enum class PayDeepLinkStep {
    /** Not yet: the recap has not said whether it shows a pay row, or there is no balance to nudge about. */
    Wait,

    /** The recap shows the viewer's pay row: scroll to it and light it up, as the web does. */
    Highlight,

    /** The recap is hidden (or has no pay row) and the viewer has a balance: the payment dialog is the way in. */
    Nudge,
}

/**
 * The recap's pay row is where `?action=pay` lands (web: `highlight` on the recap's task row); the payment dialog
 * is only the fallback for a page whose recap is hidden. [recapSettled] is true once the post-game status has
 * answered (or we stopped waiting for it), so a slow answer is not mistaken for "no recap".
 */
fun payDeepLinkStep(recapPayRowShown: Boolean, recapSettled: Boolean, hasBalance: Boolean): PayDeepLinkStep = when {
    recapPayRowShown -> PayDeepLinkStep.Highlight
    !recapSettled -> PayDeepLinkStep.Wait
    hasBalance -> PayDeepLinkStep.Nudge
    else -> PayDeepLinkStep.Wait
}

/** How long a pay link waits for the recap to answer before it falls back to the payment dialog. */
const val PAY_DEEP_LINK_WAIT_MS = 4_000L
