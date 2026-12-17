package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.ApiException
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.OkResponse
import dev.convocados.data.api.SeasonCadenceResponse
import dev.convocados.data.api.SeasonSummary
import dev.convocados.data.api.SeasonsResponse
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SeasonsListViewModelTest {
    private val api = mockk<ConvocadosApi>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() { Dispatchers.setMain(testDispatcher) }

    @After
    fun tearDown() { Dispatchers.resetMain() }

    @Test
    fun `createSeason posts the period and reloads the list`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(
            seasons = listOf(SeasonSummary(id = "s1", name = "Spring", status = "registration")),
            canManage = true,
        )
        coEvery { api.createSeason(any(), any(), any(), any()) } returns OkResponse()

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.createSeason("e1", "Spring", "2026-01-01", "2026-02-01")
        advanceUntilIdle()

        coVerify { api.createSeason("e1", "Spring", "2026-01-01", "2026-02-01") }
        coVerify(atLeast = 2) { api.fetchSeasons("e1") }
        assertTrue(vm.created.value)
        assertFalse(vm.creating.value)
        assertNull(vm.createError.value)
        assertEquals(1, vm.seasons.value.size)
        assertTrue(vm.canManage.value)
    }

    @Test
    fun `createSeason surfaces a rejection and does not reload`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(canManage = true)
        coEvery { api.createSeason(any(), any(), any(), any()) } throws
            ApiException(409, "This event already has an open Season")

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.createSeason("e1", "Spring", "2026-01-01", "2026-02-01")
        advanceUntilIdle()

        coVerify(exactly = 1) { api.fetchSeasons("e1") }
        assertEquals("This event already has an open Season", vm.createError.value)
        assertFalse(vm.created.value)
        assertFalse(vm.creating.value)
    }

    @Test
    fun `clearCreateError drops the previous rejection`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(canManage = true)
        coEvery { api.createSeason(any(), any(), any(), any()) } throws ApiException(409, "nope")

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        vm.createSeason("e1", "Spring", "2026-01-01", "2026-02-01")
        advanceUntilIdle()

        vm.clearCreateError()

        assertNull(vm.createError.value)
    }

    // ── ADR 0059: Season cadence (issue #2249) ─────────────────────────────

    @Test
    fun `load maps a stored cadence and a null cadence to manual`() = runTest {
        coEvery { api.fetchSeasons(any()) } returnsMany listOf(
            SeasonsResponse(canManage = true, seasonCadence = "quarterly"),
            SeasonsResponse(canManage = true, seasonCadence = null),
        )

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        assertEquals("quarterly", vm.cadence.value)

        vm.load("e1")
        advanceUntilIdle()
        assertEquals(SeasonCadences.MANUAL, vm.cadence.value)
        assertFalse(vm.locked.value)
    }

    @Test
    fun `choosing a calendar saves it and reloads the list`() = runTest {
        // The re-read sees the cadence the write just saved.
        coEvery { api.fetchSeasons(any()) } returnsMany listOf(
            SeasonsResponse(canManage = true),
            SeasonsResponse(canManage = true, seasonCadence = "quarterly"),
        )
        coEvery { api.setSeasonCadence("e1", "quarterly") } returns SeasonCadenceResponse()

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.chooseCadence("e1", SeasonCadences.QUARTERLY)
        advanceUntilIdle()

        coVerify { api.setSeasonCadence("e1", "quarterly") }
        coVerify(atLeast = 2) { api.fetchSeasons("e1") }
        assertEquals(SeasonCadences.QUARTERLY, vm.cadence.value)
        assertFalse(vm.savingCadence.value)
        assertNull(vm.cadenceError.value)
    }

    @Test
    fun `choosing manual sends an explicit null and reloads`() = runTest {
        // The reverse operation: the re-read sees null (manual) after the write.
        coEvery { api.fetchSeasons(any()) } returnsMany listOf(
            SeasonsResponse(canManage = true, seasonCadence = "yearly"),
            SeasonsResponse(canManage = true, seasonCadence = null),
        )
        coEvery { api.setSeasonCadence("e1", null) } returns SeasonCadenceResponse()

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        // The reverse operation: turning the calendar off leaves existing Seasons alone.
        vm.chooseCadence("e1", SeasonCadences.MANUAL)
        advanceUntilIdle()

        coVerify { api.setSeasonCadence("e1", null) }
        coVerify(atLeast = 2) { api.fetchSeasons("e1") }
        assertEquals(SeasonCadences.MANUAL, vm.cadence.value)
        assertNull(vm.cadenceError.value)
    }

    @Test
    fun `a refused pick keeps the server cadence and shows the error`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(canManage = true, seasonCadence = "yearly")
        coEvery { api.setSeasonCadence(any(), any()) } throws
            ApiException(409, "Season registration requires ELO and balanced teams.")

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.chooseCadence("e1", SeasonCadences.QUARTERLY)
        advanceUntilIdle()

        assertEquals("yearly", vm.cadence.value)
        assertEquals("Season registration requires ELO and balanced teams.", vm.cadenceError.value)
        // A failed pick is not a failed read: the card and the Season lists stay.
        coVerify(exactly = 1) { api.fetchSeasons("e1") }
        assertFalse(vm.savingCadence.value)
    }

    @Test
    fun `choosing the current cadence sends no request`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(canManage = true, seasonCadence = "quarterly")

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.chooseCadence("e1", SeasonCadences.QUARTERLY)
        advanceUntilIdle()

        coVerify(exactly = 0) { api.setSeasonCadence(any(), any()) }
    }

    @Test
    fun `a locked event keeps the picker off and the list empty`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(locked = true)

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        assertTrue(vm.locked.value)
        assertTrue(vm.seasons.value.isEmpty())
        assertFalse(vm.canManage.value)
    }

    @Test
    fun `clearCadenceError drops the previous rejection`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(canManage = true)
        coEvery { api.setSeasonCadence(any(), any()) } throws ApiException(409, "nope")

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        vm.chooseCadence("e1", SeasonCadences.YEARLY)
        advanceUntilIdle()

        vm.clearCadenceError()

        assertNull(vm.cadenceError.value)
    }
}
