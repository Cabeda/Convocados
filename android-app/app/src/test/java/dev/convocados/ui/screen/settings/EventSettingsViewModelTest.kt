package dev.convocados.ui.screen.settings

import dev.convocados.data.api.ApiException
import dev.convocados.data.api.AutoConfirmEnabledRequest
import dev.convocados.data.api.AutoConfirmThresholdRequest
import dev.convocados.data.api.AutoConfirmResponse
import dev.convocados.data.api.CompetitionRequest
import dev.convocados.data.api.CompetitionResponse
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.EventDetail
import dev.convocados.data.api.UserProfile
import dev.convocados.data.repository.EventRepository
import dev.convocados.data.repository.UserRepository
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
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class EventSettingsViewModelTest {
    private val api = mockk<ConvocadosApi>(relaxed = true)
    private val repository = mockk<EventRepository>(relaxed = true)
    private val userRepository = mockk<UserRepository>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        every { userRepository.userProfile } returns flowOf(null)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun event(
        eloEnabled: Boolean = true,
        rankEnabled: Boolean = true,
    ) = EventDetail(
        id = "e1",
        title = "Match",
        dateTime = "2026-01-01T10:00:00Z",
        maxPlayers = 10,
        eloEnabled = eloEnabled,
        rankEnabled = rankEnabled,
    )

    private fun viewModel() = EventSettingsViewModel(api, repository, userRepository)

    @Test
    fun `load populates event including competition settings`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val loaded = viewModel.event.value
        assertEquals("Match", loaded?.title)
        assertEquals(true, loaded?.rankEnabled)
        assertNull(viewModel.message.value)
    }

    @Test
    fun `toggleCompetition posts enabled payload then reloads`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()
        coEvery { api.updateCompetition("e1", any()) } returns CompetitionResponse()

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.toggleCompetition("e1", false)
        advanceUntilIdle()

        coVerify { api.updateCompetition("e1", CompetitionRequest(enabled = false)) }
        coVerify(atLeast = 2) { api.fetchEvent("e1") }
        assertNull(viewModel.message.value)
        assertEquals(false, viewModel.lockMessage.value)
    }

    @Test
    fun `toggleReminder sends only the changed field`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.toggleReminder("e1", "reminder1h", true)
        advanceUntilIdle()

        coVerify { api.updateReminderTiming("e1", "reminder1h", true) }
    }

    @Test
    fun `loadViewer exposes the signed-in viewer id so the owner alone can hand over`() = runTest {
        coEvery { api.fetchUserInfo() } returns dev.convocados.data.api.UserProfile(
            id = "owner-1", name = "Sam", email = "sam@example.com",
        )

        val viewModel = viewModel()
        viewModel.loadViewer()
        advanceUntilIdle()

        assertEquals("owner-1", viewModel.viewerId.value)
    }

    @Test
    fun `loadViewer leaves the viewer unknown when the session cannot be read`() = runTest {
        coEvery { api.fetchUserInfo() } throws ApiException(401, "unauthorized")

        val viewModel = viewModel()
        viewModel.loadViewer()
        advanceUntilIdle()

        assertNull(viewModel.viewerId.value)
    }

    @Test
    fun `loadViewer keeps the cached viewer when the profile refresh fails`() = runTest {
        every { userRepository.userProfile } returns
            flowOf(UserProfile(id = "owner-1", name = "Sam", email = "sam@example.com"))
        coEvery { api.fetchUserInfo() } throws ApiException(401, "unauthorized")

        val viewModel = viewModel()
        viewModel.loadViewer()
        advanceUntilIdle()

        assertEquals("owner-1", viewModel.viewerId.value)
    }

    @Test
    fun `transferOwnership posts the target then reloads the event`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val accepted = viewModel.transferOwnership("e1", "user-2")
        advanceUntilIdle()

        assertEquals(true, accepted)
        coVerify { api.transferOwnership("e1", "user-2") }
        coVerify(atLeast = 2) { api.fetchEvent("e1") }
    }

    @Test
    fun `a rejected transfer reports failure, shows the message and reloads`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()
        coEvery { api.transferOwnership("e1", "user-2") } throws
            ApiException(403, "Only the event owner can transfer ownership.")

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        val accepted = viewModel.transferOwnership("e1", "user-2")
        advanceUntilIdle()

        // The dialog keys off this result, so a rejected write must not look like success.
        assertEquals(false, accepted)
        assertEquals("Only the event owner can transfer ownership.", viewModel.message.value)
        coVerify(atLeast = 2) { api.fetchEvent("e1") }
    }

    @Test
    fun `competition lock 409 reloads the persisted event and raises the lock flag`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event(eloEnabled = true, rankEnabled = true)
        coEvery { api.updateCompetition("e1", any()) } throws
            ApiException(409, "Competitive settings are locked while a Season is active.")

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.toggleCompetition("e1", false)
        advanceUntilIdle()

        // The rejected write never becomes the shown state: the ViewModel re-reads the
        // persisted event instead of trusting the optimistic toggle.
        assertEquals(true, viewModel.event.value?.eloEnabled)
        assertEquals(true, viewModel.event.value?.rankEnabled)
        assertEquals(true, viewModel.lockMessage.value)
        assertNull(viewModel.message.value)
        coVerify(atLeast = 2) { api.fetchEvent("e1") }

        viewModel.clearMessage()
        assertEquals(false, viewModel.lockMessage.value)
    }

    @Test
    fun `unlocked competition toggle saves without a lock message`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()
        coEvery { api.updateCompetition("e1", any()) } returns CompetitionResponse()

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.toggleCompetition("e1", false)
        advanceUntilIdle()

        assertEquals(false, viewModel.lockMessage.value)
        assertNull(viewModel.message.value)
        coVerify { api.updateCompetition("e1", CompetitionRequest(enabled = false)) }
    }

    @Test
    fun `auto confirm toggle sends only the enabled flag and reloads`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()
        coEvery { api.updateAutoConfirm("e1", any()) } returns AutoConfirmResponse()

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        // The reverse path (turning it off) is a real write, not just local UI state.
        viewModel.toggleAutoConfirm("e1", false)
        advanceUntilIdle()

        coVerify { api.updateAutoConfirm("e1", AutoConfirmEnabledRequest(false)) }
        coVerify(atLeast = 2) { api.fetchEvent("e1") }
    }

    @Test
    fun `auto confirm threshold is clamped before it reaches the route`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()
        coEvery { api.updateAutoConfirm("e1", any()) } returns AutoConfirmResponse()

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.saveAutoConfirmThreshold("e1", 99)
        viewModel.saveAutoConfirmThreshold("e1", 0)
        advanceUntilIdle()

        coVerify { api.updateAutoConfirm("e1", AutoConfirmThresholdRequest(5)) }
        coVerify { api.updateAutoConfirm("e1", AutoConfirmThresholdRequest(2)) }
    }

    @Test
    fun `a rejected auto confirm write still re-reads the persisted event`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event()
        coEvery { api.updateAutoConfirm("e1", any()) } throws
            ApiException(403, "Only the event owner can do this.")

        val viewModel = viewModel()
        viewModel.load("e1")
        advanceUntilIdle()

        viewModel.toggleAutoConfirm("e1", true)
        advanceUntilIdle()

        // No optimistic state lives here: the screen follows the server's answer.
        assertEquals(false, viewModel.event.value?.autoConfirmEnabled)
        coVerify(atLeast = 2) { api.fetchEvent("e1") }
    }
}
