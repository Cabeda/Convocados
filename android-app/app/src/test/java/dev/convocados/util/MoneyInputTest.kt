package dev.convocados.util

import java.util.Locale
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

@RunWith(Parameterized::class)
class MoneyInputTest(private val localeTag: String) {
    private lateinit var previousLocale: Locale
    private lateinit var previousDisplayLocale: Locale
    private lateinit var previousFormatLocale: Locale

    @Before
    fun setDeviceLocale() {
        previousLocale = Locale.getDefault()
        previousDisplayLocale = Locale.getDefault(Locale.Category.DISPLAY)
        previousFormatLocale = Locale.getDefault(Locale.Category.FORMAT)
        Locale.setDefault(Locale.forLanguageTag(localeTag))
    }

    @After
    fun restoreDeviceLocale() {
        Locale.setDefault(previousLocale)
        Locale.setDefault(Locale.Category.DISPLAY, previousDisplayLocale)
        Locale.setDefault(Locale.Category.FORMAT, previousFormatLocale)
    }

    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun locales() = listOf("en-US", "de-DE", "es-ES", "fr-FR", "it-IT", "pt-PT").map { arrayOf(it) }
    }

    @Test
    fun `decimal amounts cannot be multiplied by a device grouping convention`() {
        listOf("1.50", "1,50", " 1.50 ").forEach { assertEquals(1.5, Money.parseAmount(it)!!, 0.0) }
        listOf("30.50", "30,50").forEach { assertEquals(30.5, Money.parseAmount(it)!!, 0.0) }
        assertEquals(0.5, Money.parseAmount("0,50")!!, 0.0)
    }

    @Test
    fun `strictly grouped amounts retain cents and bare thousands`() {
        listOf("1.234,50", "1,234.50", "1 234,50", "1\u202f234,50", "1\u00a0234.50")
            .forEach { assertEquals(1234.5, Money.parseAmount(it)!!, 0.0) }
        listOf("1234", "1.234", "1,234").forEach { assertEquals(1234.0, Money.parseAmount(it)!!, 0.0) }
        assertEquals(1234567.89, Money.parseAmount("1.234.567,89")!!, 0.0)
        assertEquals(0.0, Money.parseAmount("0")!!, 0.0)
    }

    @Test
    fun `malformed and incomplete values are rejected rather than filtered or partially parsed`() {
        listOf("", " ", "not a number", "1.2.3", "1.234.50", "12,34,567", "1,23.45", "1e3",
            "1x50", "1,50 EUR", "-1.50", "0.001", "12.3456", "9".repeat(400))
            .forEach { assertNull("must reject $it", Money.parseAmount(it)) }
    }
}
