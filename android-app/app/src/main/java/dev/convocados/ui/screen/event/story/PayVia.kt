package dev.convocados.ui.screen.event.story

import dev.convocados.data.api.PaymentMethod
import java.net.URI
import java.net.URLEncoder
import java.util.Locale

/**
 * How to pay the collector, as things to do: open Revolut with the amount filled in, call, or copy an MB Way number.
 * Only what the collector chose to share arrives here. Cash and free text are read, not tapped. A port of the rules in
 * `src/lib/paymentMethods.ts` and `PayVia.tsx`; no Compose, tested in `PayViaTest`.
 */
sealed interface PayViaItem {
    val method: PaymentMethod

    /** " — label" the collector added to it, or empty. */
    val note: String get() = method.label?.takeIf { it.isNotBlank() }?.let { " — $it" } ?: ""

    /** Revolut, with the amount in the link. */
    data class OpenRevolut(override val method: PaymentMethod, val href: String) : PayViaItem

    data class Call(override val method: PaymentMethod, val href: String, val shown: String) : PayViaItem

    /** MB Way and IBAN have no public link: the value is shown (masked for an IBAN) and copied. */
    data class CopyValue(override val method: PaymentMethod, val shown: String) : PayViaItem

    /** Cash and free text. */
    data class Read(override val method: PaymentMethod, val shown: String) : PayViaItem
}

/** The deep link for a method, or null when there is none to open (MB Way, cash, other). */
fun paymentDeepLink(method: PaymentMethod, amount: Double? = null, currency: String? = null): String? = when (method.type) {
    "phone" -> "tel:${method.value}"
    "revolut_tag" -> {
        val base = "https://revolut.me/${method.value}"
        if (amount != null && amount > 0) {
            // Revolut's wire format: a plain decimal, no symbol, no separator. A transport value, not money a person reads.
            val params = buildList {
                add("amount=" + String.format(Locale.ROOT, "%.2f", amount))
                if (!currency.isNullOrEmpty()) add("currency=" + URLEncoder.encode(currency, "UTF-8"))
            }
            "$base?${params.joinToString("&")}"
        } else {
            base
        }
    }
    "revolut_link" -> method.value
    else -> null
}

/** A value as the person reads it: "@tag" for a Revolut tag, the path for a Revolut link, a masked IBAN. */
fun paymentDisplayValue(method: PaymentMethod): String = when (method.type) {
    "revolut_tag" -> "@${method.value}"
    "revolut_link" -> runCatching { URI(method.value).path.removePrefix("/") }.getOrNull()?.takeIf { it.isNotEmpty() } ?: method.value
    "iban" -> {
        val iban = method.value.replace(Regex("\\s+"), "").uppercase(Locale.ROOT)
        if (iban.length <= 8) iban else iban.take(4) + " •••• " + iban.takeLast(4)
    }
    else -> method.value
}

/** What to offer for each method the collector shares, in their order. A method the app does not know is left out. */
fun payViaItems(methods: List<PaymentMethod>, amount: Double, currency: String?): List<PayViaItem> = methods.mapNotNull { m ->
    val shown = paymentDisplayValue(m)
    val href = paymentDeepLink(m, amount, currency)
    when (m.type) {
        "revolut_tag", "revolut_link" -> href?.let { PayViaItem.OpenRevolut(m, it) }
        "phone" -> href?.let { PayViaItem.Call(m, it, shown) }
        "mbway", "iban" -> PayViaItem.CopyValue(m, shown)
        "cash", "other" -> PayViaItem.Read(m, shown)
        else -> null
    }
}

/** What the pay row says under the amount: the way to pay, or plainly that the collector has not said. */
sealed interface PayHow {
    data class Methods(val items: List<PayViaItem>) : PayHow

    /** The collector shares nothing: said in words, so nobody taps through to an empty page. */
    data object NoDetails : PayHow

    /** The server told us they have details but sent none to show: the "How to pay" link to the payments page stays. */
    data object OpenPayments : PayHow
}

fun payHowOf(methods: List<PaymentMethod>, hasPaymentDetails: Boolean?, amount: Double, currency: String?): PayHow {
    val items = payViaItems(methods, amount, currency)
    return when {
        hasPaymentDetails == false -> PayHow.NoDetails
        items.isNotEmpty() -> PayHow.Methods(items)
        // true with nothing to show, or unknown (an older server): the link to the payments page stays.
        else -> PayHow.OpenPayments
    }
}
