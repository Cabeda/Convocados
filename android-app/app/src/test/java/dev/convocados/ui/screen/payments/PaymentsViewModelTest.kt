package dev.convocados.ui.screen.payments

import dev.convocados.data.api.*
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PaymentsViewModelTest {
    private val api = mockk<ConvocadosApi>()
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() { Dispatchers.setMain(testDispatcher) }

    @After
    fun tearDown() { Dispatchers.resetMain() }

    @Test
    fun `load fetches settlement summary`() = runTest {
        val response = SettlementSummary(
            games = listOf(SettlementGame("g1", dateTime = "2026-08-20T19:00:00Z", payerName = "Alice", total = 10.0, rows = listOf(SettlementRow("ep1", "Bob", 5.0, "pending")))),
            people = listOf(SettlementPerson("Alice", isPlayer = true, isPayer = true, owedToAmount = 10.0)),
            viewerRole = "owner",
        )
        coEvery { api.fetchSettlement("e1") } returns response

        val vm = PaymentsViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        assertEquals(response, vm.data.value)
        assertEquals(false, vm.loading.value)
        assertNull(vm.error.value)
    }

    @Test
    fun `settle calls api and reloads`() = runTest {
        val response = SettlementSummary(viewerRole = "owner")
        coEvery { api.fetchSettlement("e1") } returnsMany listOf(response.copy(games = listOf(SettlementGame("g1"))), response)
        coEvery { api.settleShare("e1", "g1", "ep1") } returns OkResponse()

        val vm = PaymentsViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.settle("e1", "g1", "ep1")
        advanceUntilIdle()

        coVerify { api.settleShare("e1", "g1", "ep1") }
        coVerify(atLeast = 2) { api.fetchSettlement("e1") }
    }

    @Test
    fun `settling one share keeps the list on screen instead of showing the spinner again`() = runTest {
        val before = SettlementSummary(
            viewerRole = "player",
            games = listOf(SettlementGame("g1", viewerIsPayer = true, rows = listOf(SettlementRow("ep1", "Bob", 6.0, "pending"), SettlementRow("ep2", "Cara", 6.0, "pending")))),
        )
        val after = SettlementSummary(
            viewerRole = "player",
            games = listOf(SettlementGame("g1", viewerIsPayer = true, rows = listOf(SettlementRow("ep1", "Bob", 6.0, "paid"), SettlementRow("ep2", "Cara", 6.0, "pending")))),
        )
        coEvery { api.fetchSettlement("e1") } returnsMany listOf(before, after)
        coEvery { api.settleShare("e1", "g1", "ep1") } returns OkResponse()

        val vm = PaymentsViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        val loadingAfterFirstLoad = mutableListOf<Boolean>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.loading.toList(loadingAfterFirstLoad) }
        val dataSeen = mutableListOf<SettlementSummary?>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.data.toList(dataSeen) }

        vm.settle("e1", "g1", "ep1")
        advanceUntilIdle()

        assertFalse("the page went back to the spinner", loadingAfterFirstLoad.drop(1).any { it })
        assertTrue("the list was blanked while refreshing", dataSeen.none { it == null })
        assertEquals("paid", vm.data.value!!.games.single().rows.first { it.eventPlayerId == "ep1" }.status)
    }

    @Test
    fun `a refresh that fails after settling keeps the last summary`() = runTest {
        val before = SettlementSummary(viewerRole = "owner", games = listOf(SettlementGame("g1", rows = listOf(SettlementRow("ep1", "Bob", 6.0, "pending")))))
        coEvery { api.fetchSettlement("e1") } returns before andThenThrows ApiException(500, "boom")
        coEvery { api.settleShare("e1", "g1", "ep1") } returns OkResponse()

        val vm = PaymentsViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        vm.settle("e1", "g1", "ep1")
        advanceUntilIdle()

        assertNotNull(vm.data.value)
        assertEquals(1, vm.data.value!!.games.single().rows.size)
    }

    @Test
    fun `settleAll calls api and reloads`() = runTest {
        val response = SettlementSummary(viewerRole = "owner")
        coEvery { api.fetchSettlement("e1") } returnsMany listOf(response, response)
        coEvery { api.settleAll("e1", "g1") } returns OkResponse()

        val vm = PaymentsViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.settleAll("e1", "g1")
        advanceUntilIdle()

        coVerify { api.settleAll("e1", "g1") }
    }

    @Test
    fun `payerSettleAll calls the payer check-in endpoint and reloads`() = runTest {
        val response = SettlementSummary(viewerRole = "player")
        coEvery { api.fetchSettlement("e1") } returnsMany listOf(response, response)
        coEvery { api.payerMarkAllPaid("e1", "g1") } returns OkResponse()

        val vm = PaymentsViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.payerSettleAll("e1", "g1")
        advanceUntilIdle()

        coVerify { api.payerMarkAllPaid("e1", "g1") }
        coVerify(atLeast = 2) { api.fetchSettlement("e1") }
    }

    @Test
    fun `reportSent calls api and reloads`() = runTest {
        val response = SettlementSummary(viewerRole = "player", viewerEventPlayerId = "ep1")
        coEvery { api.fetchSettlement("e1") } returnsMany listOf(response, response)
        coEvery { api.selfReportSent("e1", "g1", "ep1") } returns OkResponse()

        val vm = PaymentsViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.reportSent("e1", "g1", "ep1")
        advanceUntilIdle()

        coVerify { api.selfReportSent("e1", "g1", "ep1") }
    }

    @Test
    fun `mutation surfaces error on failure`() = runTest {
        val response = SettlementSummary(viewerRole = "owner")
        coEvery { api.fetchSettlement("e1") } returns response
        coEvery { api.settleAll("e1", "g1") } throws ApiException(403, "Only the event owner can do this.")

        val vm = PaymentsViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.settleAll("e1", "g1")
        advanceUntilIdle()

        assertNotNull(vm.error.value)
    }
}
