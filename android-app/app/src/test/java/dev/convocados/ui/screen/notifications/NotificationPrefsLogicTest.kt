package dev.convocados.ui.screen.notifications

import dev.convocados.data.api.NotificationPrefs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationPrefsLogicTest {

    @Test
    fun `digestMode toggles on and back off without touching the digest time`() {
        val base = NotificationPrefs(digestMode = false, digestTime = "07:30")
        val on = updatedNotificationPref(base, "digestMode", true)
        assertTrue(on.digestMode)
        assertEquals("07:30", on.digestTime)
        assertTrue(notificationPrefValue(on, "digestMode"))

        val off = updatedNotificationPref(on, "digestMode", false)
        assertFalse(off.digestMode)
        // The reverse operation keeps the chosen summary time for the next opt-in.
        assertEquals("07:30", off.digestTime)
    }

    @Test
    fun `the digest defaults off at 09-00`() {
        val prefs = NotificationPrefs()
        assertFalse(prefs.digestMode)
        assertEquals("09:00", prefs.digestTime)
        assertFalse(notificationPrefValue(prefs, "digestMode"))
    }

    @Test
    fun `toggling push or an unknown key leaves the digest alone`() {
        val prefs = NotificationPrefs(digestMode = true, digestTime = "18:15")
        val pushOff = updatedNotificationPref(prefs, "pushEnabled", false)
        assertFalse(pushOff.pushEnabled)
        assertTrue(pushOff.digestMode)
        assertEquals("18:15", pushOff.digestTime)

        assertEquals(prefs, updatedNotificationPref(prefs, "noSuchPref", true))
        assertFalse(notificationPrefValue(prefs, "noSuchPref"))
    }
}
