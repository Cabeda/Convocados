package dev.convocados.wear.ui.screen.recap

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import io.mockk.Runs
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.slot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ResultShareIntentTest {

    private val text = "Northside 5\u20133 Riverside\nSpring: +3 RP \u00b7 Gold \u00b7 #2\nhttps://x.dev/events/e1"

    @Test
    fun `share launches a text chooser carrying the full result`() {
        val context = mockk<Context>(relaxed = true)
        val launched = slot<Intent>()
        every { context.startActivity(capture(launched)) } just Runs

        assertTrue(ResultShareIntent.share(context, text, "Share result via"))

        val chooser = launched.captured
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        assertNotNull("chooser has no ACTION_SEND inside it", send)
        assertEquals(Intent.ACTION_SEND, send!!.action)
        assertEquals("text/plain", send.type)
        assertEquals(text, send.getStringExtra(Intent.EXTRA_TEXT))
        assertEquals("Northside 5\u20133 Riverside", send.getStringExtra(Intent.EXTRA_SUBJECT))
    }

    @Test
    fun `a missing share target is reported honestly so the share is not counted`() {
        val context = mockk<Context>(relaxed = true)
        every { context.startActivity(any()) } throws ActivityNotFoundException()

        assertFalse(ResultShareIntent.share(context, text, "Share result via"))
    }
}
