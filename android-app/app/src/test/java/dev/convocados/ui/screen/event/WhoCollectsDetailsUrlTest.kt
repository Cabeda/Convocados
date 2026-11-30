package dev.convocados.ui.screen.event

import dev.convocados.ui.screen.event.story.paymentDetailsUrl
import org.junit.Assert.assertEquals
import org.junit.Test

class WhoCollectsDetailsUrlTest {
    @Test fun `a path on the site is joined to the server without doubling the slash`() {
        assertEquals("https://app.example/users/u-1#payment-details", paymentDetailsUrl("https://app.example/", "/users/u-1#payment-details"))
        assertEquals("https://app.example/users/u-1#payment-details", paymentDetailsUrl("https://app.example", "users/u-1#payment-details"))
    }

    @Test fun `an address that is already whole is left alone`() {
        assertEquals("https://other.example/x", paymentDetailsUrl("https://app.example", "https://other.example/x"))
    }
}
