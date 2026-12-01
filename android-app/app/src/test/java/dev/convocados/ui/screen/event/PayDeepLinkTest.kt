package dev.convocados.ui.screen.event

import dev.convocados.ui.screen.event.story.PayDeepLinkStep
import dev.convocados.ui.screen.event.story.payDeepLinkStep
import org.junit.Assert.assertEquals
import org.junit.Test

class PayDeepLinkTest {
    @Test fun `a pay row in the recap is where the link lands, balance or not`() {
        assertEquals(PayDeepLinkStep.Highlight, payDeepLinkStep(recapPayRowShown = true, recapSettled = true, hasBalance = false))
        assertEquals(PayDeepLinkStep.Highlight, payDeepLinkStep(recapPayRowShown = true, recapSettled = false, hasBalance = true))
    }

    @Test fun `it waits for the recap to answer before it calls the recap hidden`() {
        assertEquals(PayDeepLinkStep.Wait, payDeepLinkStep(recapPayRowShown = false, recapSettled = false, hasBalance = true))
    }

    @Test fun `with the recap hidden and a balance, the payment dialog is the fallback`() {
        assertEquals(PayDeepLinkStep.Nudge, payDeepLinkStep(recapPayRowShown = false, recapSettled = true, hasBalance = true))
    }

    @Test fun `with the recap hidden and no balance there is nothing to open yet`() {
        assertEquals(PayDeepLinkStep.Wait, payDeepLinkStep(recapPayRowShown = false, recapSettled = true, hasBalance = false))
    }
}
