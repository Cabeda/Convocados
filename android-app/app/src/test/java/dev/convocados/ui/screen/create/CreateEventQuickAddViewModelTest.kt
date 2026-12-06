package dev.convocados.ui.screen.create

import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.CreateEventRequest
import dev.convocados.data.api.CreateEventResponse
import dev.convocados.data.api.EventCost
import dev.convocados.data.api.MyLocationsResponse
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import io.mockk.slot
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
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
import java.time.Instant
import java.util.TimeZone

/**
 * #1171 quick-add parity: the Android screen reuses the web submit contract —
 * POST /api/events, then optionally PUT /api/events/{id}/cost. Quick games stay
 * unlisted (#1166), and a cost failure never turns a successful create into an
 * error the user has to retry.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CreateEventQuickAddViewModelTest {
    private val api = mockk<ConvocadosApi>()
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        coEvery { api.fetchMyLocations() } returns MyLocationsResponse()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun create(
        vm: CreateEventViewModel,
        quick: Boolean,
        costTotal: Double? = null,
        costCurrency: String = "EUR",
        onSuccess: (String) -> Unit = {},
    ) {
        vm.create(
            title = "Tuesday 5-a-side",
            location = "Campo da Areosa",
            dateTime = Instant.parse("2026-06-17T18:00:00Z"),
            sport = "football-5v5",
            maxPlayers = 10,
            teamOneName = "Ninjas",
            teamTwoName = "Gunas",
            isRecurring = false,
            recurrenceFreq = null,
            quick = quick,
            costTotal = costTotal,
            costCurrency = costCurrency,
            onSuccess = onSuccess,
        )
    }

    @Test
    fun `quick add creates an unlisted game`() = runTest {
        coEvery { api.createEvent(any()) } returns CreateEventResponse("evt-quick")
        val body = slot<CreateEventRequest>()
        var createdId: String? = null

        val vm = CreateEventViewModel(api)
        create(vm, quick = true, onSuccess = { createdId = it })
        advanceUntilIdle()

        coVerify(exactly = 1) { api.createEvent(capture(body)) }
        assertEquals(false, body.captured.isPublic)
        assertEquals("evt-quick", createdId)
    }

    @Test
    fun `full create leaves visibility to the server default`() = runTest {
        coEvery { api.createEvent(any()) } returns CreateEventResponse("evt-full")
        val body = slot<CreateEventRequest>()

        val vm = CreateEventViewModel(api)
        create(vm, quick = false)
        advanceUntilIdle()

        coVerify(exactly = 1) { api.createEvent(capture(body)) }
        assertNull(body.captured.isPublic)
    }

    @Test
    fun `quick add sends a positive cost to the cost endpoint`() = runTest {
        coEvery { api.createEvent(any()) } returns CreateEventResponse("evt-cost")
        coEvery { api.setEventCost("evt-cost", 30.0, "GBP") } returns EventCost(eventId = "evt-cost")
        var createdId: String? = null

        val vm = CreateEventViewModel(api)
        create(vm, quick = true, costTotal = 30.0, costCurrency = "GBP", onSuccess = { createdId = it })
        advanceUntilIdle()

        coVerify(exactly = 1) { api.setEventCost("evt-cost", 30.0, "GBP") }
        assertEquals("evt-cost", createdId)
    }

    @Test
    fun `quick add without a positive cost skips the cost endpoint`() = runTest {
        coEvery { api.createEvent(any()) } returns CreateEventResponse("evt-no-cost")

        val vm = CreateEventViewModel(api)
        create(vm, quick = true, costTotal = 0.0)
        advanceUntilIdle()

        coVerify(exactly = 0) { api.setEventCost(any(), any(), any()) }
    }

    @Test
    fun `a cost failure never fails the create`() = runTest {
        coEvery { api.createEvent(any()) } returns CreateEventResponse("evt-cost-fail")
        coEvery { api.setEventCost(any(), any(), any()) } throws RuntimeException("cost endpoint down")
        var createdId: String? = null

        val vm = CreateEventViewModel(api)
        create(vm, quick = true, costTotal = 12.5, onSuccess = { createdId = it })
        advanceUntilIdle()

        assertEquals("evt-cost-fail", createdId)
        assertNull(vm.error.value)
    }

    @Test
    fun `the device timezone travels with the create request`() = runTest {
        coEvery { api.createEvent(any()) } returns CreateEventResponse("evt-tz")
        val body = slot<CreateEventRequest>()

        val vm = CreateEventViewModel(api)
        create(vm, quick = true)
        advanceUntilIdle()

        coVerify { api.createEvent(capture(body)) }
        assertEquals(TimeZone.getDefault().id, body.captured.timezone)
    }

    @Test
    fun `grouped cost amounts are parsed with the device locale`() {
        assertEquals(1234.5, parseCostAmount("1.234,50", java.util.Locale.GERMANY)!!, 0.0)
        assertEquals(1234.5, parseCostAmount("1,234.50", java.util.Locale.US)!!, 0.0)
        assertEquals(1234.0, parseCostAmount("1.234", java.util.Locale.GERMANY)!!, 0.0)
        assertEquals(1234.0, parseCostAmount("1,234", java.util.Locale.US)!!, 0.0)
        listOf("not a number", "1.2.3").forEach { assertNull(parseCostAmount(it, java.util.Locale.US)) }
    }
}
