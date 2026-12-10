package dev.convocados.ui.screen.event

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The event page's two quiet affordances: the push notification permission row
 * and the timestamped offline line. The composables are thin; the rules that
 * decide what they say live here and are proven without a device.
 */
class EventQuietAffordancesTest {

    private fun pushRow(
        isAuthenticated: Boolean = true,
        notificationsEnabled: Boolean = false,
        canRequestInApp: Boolean = true,
        permissionGranted: Boolean = false,
        shouldShowRationale: Boolean = false,
        hasRequested: Boolean = false,
        dismissedAt: Long? = null,
        nowMs: Long = 0L,
    ) = eventPushRowState(
        isAuthenticated, notificationsEnabled, canRequestInApp, permissionGranted,
        shouldShowRationale, hasRequested, dismissedAt, nowMs,
    )

    private fun offline(
        refreshFailed: Boolean = true,
        hasCachedEvent: Boolean = true,
        isOnline: Boolean = false,
        lastSyncedAt: Long? = 1_234L,
        eventUpdatedAt: String? = null,
    ) = offlineLineState(refreshFailed, hasCachedEvent, isOnline, lastSyncedAt, eventUpdatedAt)

    // ── notification permission states ──────────────────────────────────

    @Test
    fun `signed-out viewers never see the push row`() {
        assertEquals(EventPushRowState.Hidden, pushRow(isAuthenticated = false))
    }

    @Test
    fun `notifications already on leave no row to show`() {
        assertEquals(EventPushRowState.Hidden, pushRow(notificationsEnabled = true, permissionGranted = true))
    }

    @Test
    fun `a permission that can still be asked for is one quiet prompt`() {
        assertEquals(EventPushRowState.Prompt, pushRow())
    }

    @Test
    fun `a blocked permission is the settings row, never a second system prompt`() {
        assertEquals(EventPushRowState.Blocked, pushRow(shouldShowRationale = false, hasRequested = true))
    }

    @Test
    fun `before Android 13 with notifications off only system settings can enable them`() {
        assertEquals(EventPushRowState.Blocked, pushRow(canRequestInApp = false))
    }

    @Test
    fun `a dismissed row stays hidden for the cooldown and then returns`() {
        val dismissedAt = 1_000L
        assertEquals(EventPushRowState.Hidden, pushRow(dismissedAt = dismissedAt, nowMs = dismissedAt + 13L * 24 * 60 * 60 * 1000))
        assertEquals(EventPushRowState.Prompt, pushRow(dismissedAt = dismissedAt, nowMs = dismissedAt + 15L * 24 * 60 * 60 * 1000))
    }

    // ── offline line, and the return online ─────────────────────────────

    @Test
    fun `the offline line is quiet while the page can reach the server`() {
        val state = offline(refreshFailed = false, isOnline = true)
        assertFalse(state.visible)
        assertEquals(1_234L, state.since)
    }

    @Test
    fun `the line appears after a failed read with content on screen, carrying the last good time`() {
        val state = offline()
        assertTrue(state.visible)
        assertEquals(1_234L, state.since)
    }

    @Test
    fun `coming back online hides the line but keeps the timestamp for the next drop`() {
        val state = offline(refreshFailed = false, isOnline = true)
        assertFalse(state.visible)
        assertEquals(1_234L, state.since)
    }

    @Test
    fun `a failed read with nothing cached is the error page, not an offline line`() {
        assertFalse(offline(hasCachedEvent = false).visible)
    }

    @Test
    fun `a missing local sync time falls back to when the cached event was last updated`() {
        val updatedAt = "2026-12-01T05:31:00Z"
        assertEquals(Instant.parse(updatedAt).toEpochMilli(), offline(lastSyncedAt = null, eventUpdatedAt = updatedAt).since)
    }

    @Test
    fun `with no sync time at all the line is withheld rather than given a false time`() {
        val state = offline(lastSyncedAt = null, eventUpdatedAt = "")
        assertNull(state.since)
        assertFalse(state.visible)
    }
}
