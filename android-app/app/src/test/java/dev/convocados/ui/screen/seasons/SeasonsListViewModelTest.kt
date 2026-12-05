package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.ApiException
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.OkResponse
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
}
