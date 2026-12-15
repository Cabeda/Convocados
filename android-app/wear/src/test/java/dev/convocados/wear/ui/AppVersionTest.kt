package dev.convocados.wear.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** #2271: the footer format — version name and version code, in that order. */
class AppVersionTest {

    @Test
    fun `formats a debug build`() {
        assertEquals("v1.0.2 (29939699)", formatAppVersion("1.0.2", 29939699))
    }

    @Test
    fun `formats a release build`() {
        assertEquals("v3.305.1 (29946270)", formatAppVersion("3.305.1", 29946270))
    }

    @Test
    fun `version code appears after the version name`() {
        val label = formatAppVersion("3.305.1", 29946270)

        assertTrue("name missing from \"$label\"", label.contains("3.305.1"))
        assertTrue("code missing from \"$label\"", label.contains("29946270"))
        assertTrue(
            "name must precede code in \"$label\"",
            label.indexOf("3.305.1") < label.indexOf("29946270"),
        )
    }
}
