package dev.convocados.data.datastore

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class SettingsStoreTest {

    @Test
    fun `dismissRankReveal persists the dismissal keyed by history id`() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val store = SettingsStore(context)

        assertTrue("no reveal should start dismissed", store.dismissedRankReveals.first().isEmpty())

        store.dismissRankReveal("history-1")

        val dismissed = store.dismissedRankReveals.first()
        assertTrue("history-1 should be dismissed", "history-1" in dismissed)
        assertFalse("history-2 must stay visible", "history-2" in dismissed)
    }

    @Test
    fun `added-here names are remembered per event, normalized, and forgotten on removal`() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val store = SettingsStore(context)
        val now = 1_700_000_000_000L
        val day = 86_400_000L

        store.rememberAddedHere("added-e1", "José Costa", now)
        assertEquals(setOf("jose costa"), store.addedHereNames("added-e1", now + 1_000).first())
        assertTrue("another event's list is not this one's", store.addedHereNames("added-e2", now + 1_000).first().isEmpty())

        // A name stays "mine" for three days, like the web: a weekly game's list is gone by then.
        assertEquals(setOf("jose costa"), store.addedHereNames("added-e1", now + 2 * day).first())
        assertTrue(store.addedHereNames("added-e1", now + 4 * day).first().isEmpty())

        store.forgetAddedHere("added-e1", "JOSE COSTA")
        assertTrue(store.addedHereNames("added-e1", now + 1_000).first().isEmpty())
    }
}
