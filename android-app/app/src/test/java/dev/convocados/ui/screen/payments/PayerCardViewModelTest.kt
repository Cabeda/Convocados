package dev.convocados.ui.screen.payments

import dev.convocados.data.api.ApiException
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.OkResponse
import dev.convocados.data.api.PayerCandidate
import dev.convocados.data.api.PayerState
import dev.convocados.data.api.PaymentConfigRequest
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
class PayerCardViewModelTest {
    private val api = mockk<ConvocadosApi>()
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() { Dispatchers.setMain(testDispatcher) }

    @After
    fun tearDown() { Dispatchers.resetMain() }

    private fun state(
        payerName: String? = null,
        isPayer: Boolean = false,
        vacant: Boolean = false,
        gameId: String? = "g1",
        canManage: Boolean = false,
        candidates: List<PayerCandidate> = emptyList(),
    ) = PayerState(
        gameId = gameId,
        mode = "tracked",
        hasCost = true,
        payerName = payerName,
        isPayer = isPayer,
        isRosterPlayer = true,
        canClaim = true,
        vacant = vacant,
        canManage = canManage,
        candidates = candidates,
    )

    @Test
    fun `unclaimed payer transitions to claimed`() = runTest {
        coEvery { api.fetchPayer("e1") } returnsMany listOf(
            state(),
            state(payerName = "Ana", isPayer = true),
        )
        coEvery { api.claimPayer("e1") } returns OkResponse()

        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        assertNull(vm.state.value?.payerName)

        vm.claim("e1")
        advanceUntilIdle()

        assertEquals("Ana", vm.state.value?.payerName)
        assertTrue(vm.state.value!!.isPayer)
        assertFalse(vm.state.value!!.vacant)
        coVerify { api.claimPayer("e1") }
    }

    @Test
    fun `claimed payer transitions to stood down`() = runTest {
        coEvery { api.fetchPayer("e1") } returnsMany listOf(
            state(payerName = "Ana", isPayer = true),
            state(vacant = true),
        )
        coEvery { api.standDownPayer("e1") } returns OkResponse()

        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        assertTrue(vm.state.value!!.isPayer)

        vm.standDown("e1")
        advanceUntilIdle()

        assertNull(vm.state.value?.payerName)
        assertTrue(vm.state.value!!.vacant)
        assertFalse(vm.state.value!!.isPayer)
        coVerify { api.standDownPayer("e1") }
    }

    @Test
    fun `vacant payer transitions to claimed`() = runTest {
        coEvery { api.fetchPayer("e1") } returnsMany listOf(
            state(vacant = true),
            state(payerName = "Ana", isPayer = true),
        )
        coEvery { api.claimPayer("e1") } returns OkResponse()

        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        assertTrue(vm.state.value!!.vacant)

        vm.claim("e1")
        advanceUntilIdle()

        assertEquals("Ana", vm.state.value?.payerName)
        assertFalse(vm.state.value!!.vacant)
        coVerify { api.claimPayer("e1") }
    }

    @Test
    fun `a 403 surfaces the server message instead of failing silently`() = runTest {
        coEvery { api.fetchPayer("e1") } returns state()
        coEvery { api.claimPayer("e1") } throws ApiException(
            403,
            "Only an active roster player can claim the payer role.",
        )

        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.claim("e1")
        advanceUntilIdle()

        assertEquals(
            "Only an active roster player can claim the payer role.",
            vm.error.value,
        )
    }

    @Test
    fun `a claim and a stand-down are each announced once, and clearing forgets it`() = runTest {
        coEvery { api.fetchPayer("e1") } returnsMany listOf(state(), state(payerName = "Ana", isPayer = true), state(vacant = true))
        coEvery { api.claimPayer("e1") } returns OkResponse()
        coEvery { api.standDownPayer("e1") } returns OkResponse()
        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        assertNull(vm.announcement.value)

        vm.claim("e1")
        advanceUntilIdle()
        assertEquals(PayerAnnouncement.Claimed, vm.announcement.value)
        vm.clearAnnouncement()
        assertNull(vm.announcement.value)

        vm.standDown("e1")
        advanceUntilIdle()
        assertEquals(PayerAnnouncement.StoodDown, vm.announcement.value)
    }

    @Test
    fun `a refused change announces nothing`() = runTest {
        coEvery { api.fetchPayer("e1") } returns state()
        coEvery { api.claimPayer("e1") } throws ApiException(403, "no")
        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        vm.claim("e1")
        advanceUntilIdle()
        assertNull(vm.announcement.value)
        assertEquals("no", vm.error.value)
    }

    @Test
    fun `a second tap while one is in flight does nothing`() = runTest {
        coEvery { api.fetchPayer("e1") } returns state()
        coEvery { api.claimPayer("e1") } returns OkResponse()
        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        vm.claim("e1")
        vm.claim("e1")
        advanceUntilIdle()
        coVerify(exactly = 1) { api.claimPayer("e1") }
    }

    // ── owner/admin payer picker (GH #2216) ───────────────────────────────────
    private val managerCandidates = listOf(PayerCandidate("ep1", "Ana"), PayerCandidate("ep2", "Bruno"))

    @Test
    fun `an admin assigns another player by patching the game config`() = runTest {
        coEvery { api.fetchPayer("e1") } returnsMany listOf(
            state(canManage = true, candidates = managerCandidates),
            state(payerName = "Bruno", canManage = true, candidates = managerCandidates),
        )
        coEvery { api.setPaymentConfig("e1", any()) } returns OkResponse()

        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.assign("e1", "ep2")
        advanceUntilIdle()

        coVerify {
            api.setPaymentConfig(
                "e1",
                PaymentConfigRequest(gameId = "g1", mode = "tracked", payerEventPlayerId = "ep2"),
            )
        }
        assertEquals("Bruno", vm.state.value?.payerName)
        assertNull(vm.announcement.value) // naming someone else is not a self-claim
        assertEquals(1, vm.assignGeneration.value)
    }

    @Test
    fun `a refused assignment keeps the error, announces nothing and does not reload`() = runTest {
        coEvery { api.fetchPayer("e1") } returns state(canManage = true, candidates = managerCandidates)
        coEvery { api.setPaymentConfig("e1", any()) } throws ApiException(403, "not allowed")

        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.assign("e1", "ep2")
        advanceUntilIdle()

        assertEquals("not allowed", vm.error.value)
        assertNull(vm.announcement.value)
        assertEquals(0, vm.assignGeneration.value)
        coVerify(exactly = 1) { api.fetchPayer("e1") }
    }

    @Test
    fun `a second assignment while one is in flight sends only one patch`() = runTest {
        coEvery { api.fetchPayer("e1") } returns state(canManage = true, candidates = managerCandidates)
        coEvery { api.setPaymentConfig("e1", any()) } returns OkResponse()
        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.assign("e1", "ep2")
        vm.assign("e1", "ep1")
        advanceUntilIdle()

        coVerify(exactly = 1) { api.setPaymentConfig("e1", any()) }
        assertEquals(1, vm.assignGeneration.value)
    }

    @Test
    fun `assigning without a game or a pick sends nothing`() = runTest {
        coEvery { api.fetchPayer("e1") } returns state(gameId = null, canManage = true, candidates = managerCandidates)
        val vm = PayerCardViewModel(api)
        vm.load("e1")
        advanceUntilIdle()

        vm.assign("e1", "ep2")
        vm.assign("e1", "")
        advanceUntilIdle()

        coVerify(exactly = 0) { api.setPaymentConfig(any(), any()) }
    }
}
