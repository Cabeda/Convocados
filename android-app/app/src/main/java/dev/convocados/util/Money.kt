package dev.convocados.util

object Money {
    private val decimalInput = Regex("""\d+(?:[.,]\d{1,2})?""")
    private val groupedInput = Regex("""[1-9]\d{0,2}([., \u00a0\u202f])\d{3}(?:\1\d{3})*""")
    private val groupedDecimalInput = Regex("""(.+)([.,])(\d{1,2})""")

    /** A dot or comma with one/two trailing digits means cents; grouping must use full triples. */
    fun parseAmount(raw: String): Double? {
        val text = raw.trim()
        val normalized = when {
            decimalInput.matches(text) -> text.replace(',', '.')
            groupedInput.matches(text) -> text.filter(Char::isDigit)
            else -> {
                val parts = groupedDecimalInput.matchEntire(text)?.groupValues ?: return null
                if (!groupedInput.matches(parts[1]) || parts[1].contains(parts[2])) return null
                "${parts[1].filter(Char::isDigit)}.${parts[3]}"
            }
        }
        return normalized.toDoubleOrNull()?.takeIf { it.isFinite() }
    }

    private val symbols = mapOf(
        "EUR" to "€",
        "USD" to "$",
        "GBP" to "£",
        "BRL" to "R$",
    )

    /** Canonical money format: two decimals, then the symbol, no space (e.g. `50.00€`). */
    fun formatMoney(cents: Int, currency: String?): String {
        val code = currency?.trim()?.uppercase().orEmpty().ifBlank { "EUR" }
        val symbol = symbols[code] ?: code
        return "%.2f%s".format(cents / 100.0, symbol)
    }

    /** Convenience for legacy float amounts. */
    fun formatMoney(amount: Double, currency: String?): String =
        formatMoney(kotlin.math.round(amount * 100).toInt(), currency)

    fun toCents(amount: Double): Int = kotlin.math.round(amount * 100).toInt()
}

/** Top-level alias mirroring `src/lib/money.ts`. */
fun formatMoney(cents: Int, currency: String?): String = Money.formatMoney(cents, currency)

/** Top-level alias for legacy float amounts. */
fun formatMoney(amount: Double, currency: String?): String = Money.formatMoney(amount, currency)
