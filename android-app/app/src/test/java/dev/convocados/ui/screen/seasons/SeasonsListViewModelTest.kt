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
    fun `cadence wire values map to choices and back, with manual as null`() {
        assertEquals(SeasonCadenceChoice.Quarterly, SeasonCadenceChoice.fromWire("quarterly"))
        assertEquals(SeasonCadenceChoice.Yearly, SeasonCadenceChoice.fromWire("yearly"))
        assertEquals(SeasonCadenceChoice.PortugueseLeague, SeasonCadenceChoice.fromWire("portuguese-league"))
        assertEquals(SeasonCadenceChoice.Manual, SeasonCadenceChoice.fromWire(null))
        assertEquals(SeasonCadenceChoice.Manual, SeasonCadenceChoice.fromWire("unknown"))
        assertEquals("quarterly", SeasonCadenceChoice.Quarterly.wireValue())
        assertEquals("yearly", SeasonCadenceChoice.Yearly.wireValue())
        assertEquals("portuguese-league", SeasonCadenceChoice.PortugueseLeague.wireValue())
        assertNull(SeasonCadenceChoice.Manual.wireValue())
    }

    @Test
    fun `load surfaces the cadence and the locked shell`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(seasonCadence = "yearly")

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        assertEquals(SeasonCadenceChoice.Yearly, vm.seasonCadence.value)
        assertFalse(vm.locked.value)

        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(locked = true)
        vm.load("e1")
        advanceUntilIdle()

        assertTrue(vm.locked.value)
        assertFalse(vm.canManage.value)
        assertEquals(SeasonCadenceChoice.Manual, vm.seasonCadence.value)
    }

    @Test
    fun `setSeasonCadence puts the wire value and reloads the created seasons`() = runTest {
        coEvery { api.fetchSeasons(any()) } returnsMany listOf(
            SeasonsResponse(canManage = true),
            SeasonsResponse(
                seasons = listOf(SeasonSummary(id = "s1", name = "2026 Q3", status = "registration")),
                canManage = true,
                seasonCadence = "quarterly",
            ),
        )
        coEvery { api.setSeasonCadence(any(), any()) } returns SeasonCadenceResponse(seasonCadence = "quarterly", created = 2)

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        vm.setSeasonCadence("e1", SeasonCadenceChoice.Quarterly)
        advanceUntilIdle()

        coVerify { api.setSeasonCadence("e1", "quarterly") }
        coVerify(atLeast = 2) { api.fetchSeasons("e1") }
        assertEquals(SeasonCadenceChoice.Quarterly, vm.seasonCadence.value)
        assertEquals(1, vm.seasons.value.size)
        assertFalse(vm.savingCadence.value)
        assertNull(vm.cadenceError.value)
    }

    @Test
    fun `setSeasonCadence back to manual puts null and reloads`() = runTest {
        coEvery { api.fetchSeasons(any()) } returnsMany listOf(
            SeasonsResponse(canManage = true, seasonCadence = "portuguese-league"),
            SeasonsResponse(canManage = true),
        )
        coEvery { api.setSeasonCadence(any(), any()) } returns SeasonCadenceResponse()

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        assertEquals(SeasonCadenceChoice.PortugueseLeague, vm.seasonCadence.value)

        vm.setSeasonCadence("e1", SeasonCadenceChoice.Manual)
        advanceUntilIdle()

        coVerify { api.setSeasonCadence("e1", null) }
        assertEquals(SeasonCadenceChoice.Manual, vm.seasonCadence.value)
        assertFalse(vm.savingCadence.value)
    }

    @Test
    fun `setSeasonCadence failure keeps the previous choice and does not reload`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(canManage = true)
        coEvery { api.setSeasonCadence(any(), any()) } throws
            ApiException(409, "Season registration requires ELO and balanced teams.")

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        vm.setSeasonCadence("e1", SeasonCadenceChoice.Yearly)
        advanceUntilIdle()

        coVerify(exactly = 1) { api.fetchSeasons("e1") }
        assertEquals(SeasonCadenceChoice.Manual, vm.seasonCadence.value)
        assertEquals("Season registration requires ELO and balanced teams.", vm.cadenceError.value)
        assertFalse(vm.savingCadence.value)
    }

    @Test
    fun `setSeasonCadence to the current choice is a no-op`() = runTest {
        coEvery { api.fetchSeasons(any()) } returns SeasonsResponse(canManage = true, seasonCadence = "yearly")

        val vm = SeasonsListViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        vm.setSeasonCadence("e1", SeasonCadenceChoice.Yearly)
        advanceUntilIdle()

        coVerify(exactly = 0) { api.setSeasonCadence(any(), any()) }
        assertEquals(SeasonCadenceChoice.Yearly, vm.seasonCadence.value)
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
}
