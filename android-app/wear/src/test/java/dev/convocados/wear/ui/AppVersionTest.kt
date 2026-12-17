package dev.convocados.wear.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The version line is a plain string, so its format is pinned without Compose.
 * The timestamp-derived versionCode is the only value that distinguishes two
 * builds — versionName is hardcoded to "1.0.2" on every debug APK — so both
 * values must appear, in that order, with the code in parentheses.
 */
class AppVersionTest {

    @Test
    fun formatShowsNameThenCode() {
        assertEquals("v3.305.1 (29946270)", appVersionText("3.305.1", 29946270))
    }

    @Test
    fun formatNeverDropsTheCodeEvenWhenTheNameLooksCurrent() {
        val text = appVersionText("1.0.2", 29939699)

        assertTrue("name missing from $text", text.contains("1.0.2"))
        assertTrue("code missing from $text", text.contains("29939699"))
        assertTrue(
            "code must follow the name in $text",
            text.indexOf("1.0.2") < text.indexOf("29939699"),
        )
    }

    @Test
    fun formatUsesParenthesesAroundTheCode() {
        val text = appVersionText("1.0.2", 42)

        assertEquals("v1.0.2 (42)", text)
        assertTrue("code is not parenthesised in $text", text.endsWith(" (42)"))
    }
}
