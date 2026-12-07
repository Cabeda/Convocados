package dev.convocados.ui.screen.event

import dev.convocados.data.api.PaymentMethod
import dev.convocados.ui.screen.event.story.PayHow
import dev.convocados.ui.screen.event.story.PayViaItem
import dev.convocados.ui.screen.event.story.payHowOf
import dev.convocados.ui.screen.event.story.paymentDeepLink
import dev.convocados.ui.screen.event.story.paymentDisplayValue
import dev.convocados.ui.screen.event.story.payViaItems
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Kotlin twin of the deep-link cases in `src/test/paymentMethods.test.ts` and the rules of `PayVia.tsx`. */
class PayViaTest {
    private fun m(type: String, value: String, label: String? = null) = PaymentMethod(type, value, label)

    @Test fun `a phone is a tel link, MB Way IBAN cash and other have none`() {
        assertEquals("tel:+351912345678", paymentDeepLink(m("phone", "+351912345678")))
        assertNull(paymentDeepLink(m("mbway", "912345678")))
        assertNull(paymentDeepLink(m("iban", "PT50000201231234567890154")))
        assertNull(paymentDeepLink(m("cash", "at the door")))
        assertNull(paymentDeepLink(m("other", "anything")))
        assertNull(paymentDeepLink(m("bitcoin", "x")))
    }

    @Test fun `a Revolut tag carries the amount and currency, in the plain decimal Revolut parses`() {
        assertEquals("https://revolut.me/ana?amount=5.00&currency=EUR", paymentDeepLink(m("revolut_tag", "ana"), 5.0, "EUR"))
        assertEquals("https://revolut.me/ana?amount=12.50", paymentDeepLink(m("revolut_tag", "ana"), 12.5, null))
        assertEquals("https://revolut.me/ana", paymentDeepLink(m("revolut_tag", "ana"), 0.0, "EUR"))
        assertEquals("https://revolut.me/ana", paymentDeepLink(m("revolut_tag", "ana")))
    }

    @Test fun `a Revolut link is the link itself, whatever the amount`() {
        assertEquals("https://revolut.me/pay/abc", paymentDeepLink(m("revolut_link", "https://revolut.me/pay/abc"), 5.0, "EUR"))
    }

    @Test fun `values read the way a person reads them`() {
        assertEquals("@ana", paymentDisplayValue(m("revolut_tag", "ana")))
        assertEquals("pay/abc", paymentDisplayValue(m("revolut_link", "https://revolut.me/pay/abc")))
        assertEquals("https://x", paymentDisplayValue(m("revolut_link", "https://x")))
        assertEquals("912345678", paymentDisplayValue(m("mbway", "912345678")))
        assertEquals("PT50 •••• 0154", paymentDisplayValue(m("iban", "pt50 0002 0123 1234 5678 9015 4")))
    }

    @Test fun `each shared method becomes the one thing a person can do with it, in the collector's order`() {
        val items = payViaItems(
            listOf(m("mbway", "912345678", "main"), m("revolut_tag", "ana"), m("phone", "+351900000000"), m("cash", "at the door"), m("alien", "x")),
            amount = 5.0, currency = "EUR",
        )
        assertEquals(4, items.size)
        assertTrue(items[0] is PayViaItem.CopyValue)
        assertEquals(" — main", items[0].note)
        assertEquals("https://revolut.me/ana?amount=5.00&currency=EUR", (items[1] as PayViaItem.OpenRevolut).href)
        assertEquals("tel:+351900000000", (items[2] as PayViaItem.Call).href)
        assertEquals("at the door", (items[3] as PayViaItem.Read).shown)
        assertEquals("", items[3].note)
    }

    @Test fun `an IBAN is shown masked and only its full value is copied`() {
        val item = payViaItems(listOf(m("iban", "PT50000201231234567890154")), 5.0, "EUR").single()
        assertTrue(item is PayViaItem.CopyValue)
        assertEquals("PT50 •••• 0154", (item as PayViaItem.CopyValue).shown)
        assertEquals("PT50000201231234567890154", item.method.value)
    }

    @Test fun `a blank label adds nothing`() {
        assertEquals("", payViaItems(listOf(m("cash", "x", "  ")), 1.0, null).single().note)
    }

    @Test fun `the pay row opens the payer's own methods when they share any`() {
        val how = payHowOf(listOf(m("mbway", "912345678")), hasPaymentDetails = true, amount = 5.0, currency = "EUR")
        assertTrue(how is PayHow.Methods)
    }

    @Test fun `a collector with nothing shared is named plainly, never a dead link`() {
        assertEquals(PayHow.NoDetails, payHowOf(emptyList(), hasPaymentDetails = false, amount = 5.0, currency = "EUR"))
        // Whatever the list says, no details means no details.
        assertEquals(PayHow.NoDetails, payHowOf(listOf(m("mbway", "912345678")), hasPaymentDetails = false, amount = 5.0, currency = "EUR"))
    }

    @Test fun `an older server that does not say keeps the How to pay link, never a plain no-details`() {
        assertEquals(PayHow.OpenPayments, payHowOf(emptyList(), hasPaymentDetails = null, amount = 5.0, currency = "EUR"))
        assertTrue(payHowOf(listOf(m("mbway", "912345678")), hasPaymentDetails = null, amount = 5.0, currency = "EUR") is PayHow.Methods)
    }

    @Test fun `details the server did not spell out keep the link to the payments page`() {
        assertEquals(PayHow.OpenPayments, payHowOf(emptyList(), hasPaymentDetails = true, amount = 5.0, currency = "EUR"))
    }
}
