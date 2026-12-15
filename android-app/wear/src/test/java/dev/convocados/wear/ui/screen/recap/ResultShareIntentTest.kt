package dev.convocados.wear.ui.screen.recap

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import io.mockk.every
import io.mockk.mockk
import io.mockk.slot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * The hand-off itself: the chooser carries the exact recap text, and a watch
 * with no share target is a reported failure — never a counted share.
 */
@RunWith(RobolectricTestRunner::class)
class ResultShareIntentTest {

    private val text = "Red 5\u20133 Blue\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1"

    @Test
    fun `launch hands the text to the system chooser`() {
        val context = mockk<Context>(relaxed = true)
        val launched = slot<Intent>()
        every { context.startActivity(capture(launched)) } returns Unit

        assertTrue(launchResultShare(context, text, "Share result via"))

        val chooser = launched.captured
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        val send = chooser.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
        assertEquals(Intent.ACTION_SEND, send?.action)
        assertEquals("text/plain", send?.type)
        assertEquals(text, send?.getStringExtra(Intent.EXTRA_TEXT))
        assertEquals("Red 5\u20133 Blue", send?.getStringExtra(Intent.EXTRA_SUBJECT))
    }

    @Test
    fun `no share target reports failure instead of throwing`() {
        val context = mockk<Context>(relaxed = true)
        every { context.startActivity(any<Intent>()) } throws ActivityNotFoundException("no target")

        assertFalse(launchResultShare(context, text, "Share result via"))
    }
}
