package dev.convocados.ui.screen.notifications

import dev.convocados.data.api.ApiException
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.NotificationPrefs
import dev.convocados.data.datastore.SettingsStore
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test

/** ADR 0018 :app digest writes: the two fields travel on separate PUTs, like the web. */
@OptIn(ExperimentalCoroutinesApi::class)
class NotificationPrefsDigestViewModelTest {
    private val api = mockk<ConvocadosApi>(relaxed = true)
    private val settingsStore = mockk<SettingsStore>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        every { settingsStore.notificationPermissionRequested } returns flowOf(false)
        coEvery { api.fetchNotificationPrefs() } returns NotificationPrefs()
        coEvery { api.updateNotificationPrefs(any()) } returns NotificationPrefs()
        coEvery { api.updateDigestTime(any()) } returns NotificationPrefs()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel() = NotificationPrefsViewModel(api, settingsStore)

    @Test
    fun `digest toggle posts only digestMode so the chosen time survives`() = runTest {
        coEvery { api.fetchNotificationPrefs() } returns
            NotificationPrefs(pushEnabled = true, digestMode = false, digestTime = "08:30")

        val viewModel = viewModel()
        advanceUntilIdle()

        viewModel.toggle("digestMode", true)
        advanceUntilIdle()

        coVerify { api.updateNotificationPrefs(mapOf("digestMode" to true)) }
        coVerify(exactly = 0) { api.updateDigestTime(any()) }
        assertEquals(true, viewModel.prefs.value?.digestMode)
        assertEquals("08:30", viewModel.prefs.value?.digestTime)
        assertEquals(true, viewModel.getPrefValue(NotificationPrefs(digestMode = true), "digestMode"))
    }

    @Test
    fun `turning digest off posts the reverse toggle and keeps the time`() = runTest {
        coEvery { api.fetchNotificationPrefs() } returns
            NotificationPrefs(pushEnabled = true, digestMode = true, digestTime = "07:15")

        val viewModel = viewModel()
        advanceUntilIdle()

        viewModel.toggle("digestMode", false)
        advanceUntilIdle()

        coVerify { api.updateNotificationPrefs(mapOf("digestMode" to false)) }
        assertEquals(false, viewModel.prefs.value?.digestMode)
        assertEquals("07:15", viewModel.prefs.value?.digestTime)
    }

    @Test
    fun `summary time posts only digestTime and is normalised`() = runTest {
        coEvery { api.fetchNotificationPrefs() } returns
            NotificationPrefs(pushEnabled = true, digestMode = true, digestTime = "09:00")

        val viewModel = viewModel()
        advanceUntilIdle()

        viewModel.saveDigestTime("9:5")
        advanceUntilIdle()

        coVerify { api.updateDigestTime("09:05") }
        coVerify(exactly = 0) { api.updateNotificationPrefs(any()) }
        assertEquals("09:05", viewModel.prefs.value?.digestTime)
        // The mode is not touched by a time write.
        assertEquals(true, viewModel.prefs.value?.digestMode)
    }

    @Test
    fun `an invalid summary time never reaches the route`() = runTest {
        val viewModel = viewModel()
        advanceUntilIdle()

        viewModel.saveDigestTime("25:00")
        viewModel.saveDigestTime("nine")
        advanceUntilIdle()

        coVerify(exactly = 0) { api.updateDigestTime(any()) }
        coVerify(exactly = 0) { api.updateNotificationPrefs(any()) }
        assertEquals("09:00", viewModel.prefs.value?.digestTime)
    }

    @Test
    fun `a rejected summary time reverts the optimistic value`() = runTest {
        coEvery { api.updateDigestTime("08:30") } throws ApiException(400, "Field digestTime must be HH:MM")

        val viewModel = viewModel()
        advanceUntilIdle()

        viewModel.saveDigestTime("08:30")
        advanceUntilIdle()

        assertEquals("09:00", viewModel.prefs.value?.digestTime)
        assertFalse(viewModel.prefs.value?.digestMode ?: true)
    }
}
