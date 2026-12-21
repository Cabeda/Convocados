package dev.convocados.ui.screen.seasons

import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.CrewCaptain
import dev.convocados.data.api.CrewCaptainMember
import dev.convocados.data.api.CoPlayer
import dev.convocados.data.api.CoPlayersResponse
import dev.convocados.data.api.CrewDraftInput
import dev.convocados.data.api.CrewProposal
import dev.convocados.data.api.CrewProposalCandidate
import dev.convocados.data.api.CrewProposalResponse
import dev.convocados.data.api.CrewProposalsResponse
import dev.convocados.data.api.EventDetail
import dev.convocados.data.api.OkResponse
import dev.convocados.data.api.RecommendCrewsResponse
import dev.convocados.data.api.SeasonDetailResponse
import dev.convocados.data.api.SeasonRankPayload
import dev.convocados.data.api.SeasonRankPlayer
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SeasonDetailViewModelTest {
    private val api = mockk<ConvocadosApi>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setup() { Dispatchers.setMain(testDispatcher) }

    @After
    fun tearDown() { Dispatchers.resetMain() }

    private fun stubLoad(proposals: CrewProposalsResponse = CrewProposalsResponse()) {
        coEvery { api.fetchEvent(any()) } returns EventDetail(id = "e1", title = "Event", dateTime = "2026-01-01T10:00:00Z", maxPlayers = 10)
        coEvery { api.fetchSeasonDetail(any(), any()) } returns SeasonDetailResponse()
        coEvery { api.fetchCrewProposals(any(), any()) } returns proposals
    }

    @Test
    fun `load surfaces proposals and the propose and review flags`() = runTest {
        stubLoad(
            CrewProposalsResponse(
                proposals = listOf(
                    CrewProposal(
                        id = "p1",
                        name = "Rockets",
                        status = "pending",
                        proposerName = "Alice",
                        memberNames = listOf("Alice", "Bob", "Carol"),
                    ),
                ),
                candidates = listOf(
                    CrewProposalCandidate(membershipId = "m1", name = "Alice"),
                    CrewProposalCandidate(membershipId = "m2", name = "Bob"),
                ),
                proposerMembershipId = "m1",
                canPropose = true,
                canReview = false,
            ),
        )

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        assertEquals(1, vm.proposals.value.size)
        assertEquals("Rockets", vm.proposals.value[0].name)
        assertEquals(2, vm.proposalCandidates.value.size)
        assertTrue(vm.canPropose.value)
        assertFalse(vm.canReview.value)
        assertEquals("m1", vm.proposerMembershipId.value)
    }

    @Test
    fun `load surfaces the crew a participant captains`() = runTest {
        stubLoad(
            CrewProposalsResponse(
                captainOf = CrewCaptain(
                    crewId = "crew-1",
                    crewName = "North",
                    members = listOf(CrewCaptainMember(membershipId = "m1", name = "Alice")),
                ),
            ),
        )

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        assertEquals("crew-1", vm.captainOf.value?.crewId)
        assertEquals("North", vm.captainOf.value?.crewName)
        assertEquals(listOf("m1"), vm.captainOf.value?.members?.map { it.membershipId })
    }

    @Test
    fun `a participant who is not a captain has no captain crew`() = runTest {
        stubLoad(CrewProposalsResponse(captainOf = null))

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        assertEquals(null, vm.captainOf.value)
    }

    @Test
    fun `submitCrewChange posts the action and target membership, then reloads`() = runTest {
        stubLoad()
        coEvery { api.submitCrewChange(any(), any(), any(), any(), any()) } returns CrewProposalResponse(CrewProposal(id = "p2", kind = "add"))

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        vm.submitCrewChange("e1", "s1", "add", "crew-1", listOf("m9"))
        advanceUntilIdle()

        coVerify { api.submitCrewChange("e1", "s1", "add", "crew-1", listOf("m9")) }
        coVerify(atLeast = 2) { api.fetchCrewProposals("e1", "s1") }
        assertTrue(vm.crewChangeSent.value)
    }

    @Test
    fun `submitCrewChange surfaces a rejection instead of claiming success`() = runTest {
        stubLoad()
        coEvery { api.submitCrewChange(any(), any(), any(), any(), any()) } throws RuntimeException("Only this Crew's captain can propose a player change.")

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        vm.submitCrewChange("e1", "s1", "remove", "crew-1", listOf("m1"))
        advanceUntilIdle()

        assertEquals("Only this Crew's captain can propose a player change.", vm.message.value)
        assertFalse(vm.crewChangeSent.value)
    }

    @Test
    fun `submitProposal posts the members and reloads proposals`() = runTest {
        stubLoad()
        coEvery { api.submitCrewProposal(any(), any(), any(), any()) } returns CrewProposalResponse(CrewProposal(id = "p1", name = "Rockets"))

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        vm.submitProposal("e1", "s1", "Rockets", listOf("m1", "m2", "m3"))
        advanceUntilIdle()

        coVerify { api.submitCrewProposal("e1", "s1", "Rockets", listOf("m1", "m2", "m3")) }
        coVerify(atLeast = 1) { api.fetchCrewProposals("e1", "s1") }
    }

    @Test
    fun `decideProposal approves through the API and reloads the season`() = runTest {
        stubLoad()
        coEvery { api.decideCrewProposal(any(), any(), any(), any(), any()) } returns CrewProposalResponse(CrewProposal(id = "p1", status = "approved"))

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        vm.decideProposal("e1", "s1", "p1", "approve")
        advanceUntilIdle()

        coVerify { api.decideCrewProposal("e1", "s1", "p1", "approve", null) }
        coVerify(atLeast = 2) { api.fetchSeasonDetail("e1", "s1") }
    }

    @Test
    fun `decideProposal forwards a rejection reason`() = runTest {
        stubLoad()
        coEvery { api.decideCrewProposal(any(), any(), any(), any(), any()) } returns CrewProposalResponse(CrewProposal(id = "p1", status = "rejected"))

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        vm.decideProposal("e1", "s1", "p1", "reject", "Too strong")
        advanceUntilIdle()

        coVerify { api.decideCrewProposal("e1", "s1", "p1", "reject", "Too strong") }
    }

    @Test
    fun `load also fetches the season rank for the player table`() = runTest {
        stubLoad()
        val rank = SeasonRankPayload(seasonId = "s1", players = listOf(SeasonRankPlayer(name = "Ana", display = 3.0, place = 1)), edges = listOf(0.0, 2.0))
        coEvery { api.fetchSeasonRank("e1", "s1") } returns rank

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        assertEquals(rank, vm.rank.value)
    }

    @Test
    fun `the refresh tick refetches the season and its ranks without a spinner or reloading proposals`() = runTest {
        stubLoad()
        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        val next = SeasonRankPayload(seasonId = "s1", players = listOf(SeasonRankPlayer(name = "Ana", display = 4.0, place = 1)))
        coEvery { api.fetchSeasonRank("e1", "s1") } returns next
        vm.refreshTable("e1", "s1")
        advanceUntilIdle()

        assertEquals(next, vm.rank.value)
        assertFalse(vm.loading.value)
        coVerify(exactly = 2) { api.fetchSeasonDetail("e1", "s1") }
        coVerify(exactly = 1) { api.fetchCrewProposals("e1", "s1") }
    }

    @Test
    fun `a failed refresh tick keeps the table and raises no message`() = runTest {
        stubLoad()
        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        coEvery { api.fetchSeasonDetail("e1", "s1") } throws RuntimeException("offline")
        vm.refreshTable("e1", "s1")
        advanceUntilIdle()

        assertEquals(null, vm.message.value)
    }

    private fun recommendResponse() = RecommendCrewsResponse(
        crews = listOf(
            CrewDraftInput(name = "Red", membershipIds = listOf("m1", "m2"), keptFromPreviousSeason = 2),
            CrewDraftInput(name = "Blue", membershipIds = listOf("m3", "m4"), keptFromPreviousSeason = 1),
        ),
    )

    @Test
    fun `recommendCrews shows the drafts and the members kept from last Season`() = runTest {
        stubLoad()
        coEvery { api.recommendCrews(any(), any(), any()) } returns recommendResponse()

        val vm = SeasonDetailViewModel(api)
        vm.recommendCrews("e1", "s1", 2)
        advanceUntilIdle()

        assertEquals(2, vm.crewDrafts.value.size)
        assertEquals(3, vm.recommendKept.value)
    }

    @Test
    fun `a failed re-recommend keeps the previous hint and drafts`() = runTest {
        stubLoad()
        coEvery { api.recommendCrews(any(), any(), any()) } returns recommendResponse()
        val vm = SeasonDetailViewModel(api)
        vm.recommendCrews("e1", "s1", 2)
        advanceUntilIdle()

        coEvery { api.recommendCrews(any(), any(), any()) } throws RuntimeException("offline")
        vm.recommendCrews("e1", "s1", 3)
        advanceUntilIdle()

        assertEquals(3, vm.recommendKept.value)
        assertEquals(2, vm.crewDrafts.value.size)
        assertEquals("offline", vm.message.value)
    }

    @Test
    fun `a successful save clears the drafts and the kept hint`() = runTest {
        stubLoad()
        coEvery { api.recommendCrews(any(), any(), any()) } returns recommendResponse()
        coEvery { api.saveCrews(any(), any(), any()) } returns OkResponse()
        val vm = SeasonDetailViewModel(api)
        vm.recommendCrews("e1", "s1", 2)
        advanceUntilIdle()

        vm.saveCrews("e1", "s1")
        advanceUntilIdle()

        assertTrue(vm.crewDrafts.value.isEmpty())
        assertEquals(null, vm.recommendKept.value)
    }

    @Test
    fun `a failed save keeps the drafts and the hint`() = runTest {
        stubLoad()
        coEvery { api.recommendCrews(any(), any(), any()) } returns recommendResponse()
        coEvery { api.saveCrews(any(), any(), any()) } throws RuntimeException("offline")
        val vm = SeasonDetailViewModel(api)
        vm.recommendCrews("e1", "s1", 2)
        advanceUntilIdle()

        vm.saveCrews("e1", "s1")
        advanceUntilIdle()

        assertEquals(2, vm.crewDrafts.value.size)
        assertEquals(3, vm.recommendKept.value)
        assertEquals("offline", vm.message.value)
    }

    @Test
    fun `a proposer gets the co-play counts merged into candidate rows`() = runTest {
        stubLoad(
            CrewProposalsResponse(
                candidates = listOf(CrewProposalCandidate(membershipId = "m1", userId = "u1", name = "Ana")),
                canPropose = true,
            ),
        )
        coEvery { api.fetchCoPlayers() } returns CoPlayersResponse(
            players = listOf(CoPlayer(name = "Ana", userId = "u1", coPlayCount = 4)),
        )

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        assertEquals(4, vm.proposalCandidates.value[0].coPlayCount)
        coVerify { api.fetchCoPlayers() }
    }

    @Test
    fun `a non-proposer never fetches co-players and shows no hint`() = runTest {
        stubLoad(
            CrewProposalsResponse(
                candidates = listOf(CrewProposalCandidate(membershipId = "m1", userId = "u1", name = "Ana")),
                canPropose = false,
            ),
        )

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        coVerify(exactly = 0) { api.fetchCoPlayers() }
        assertEquals(0, vm.proposalCandidates.value[0].coPlayCount)
    }

    @Test
    fun `a failed co-players fetch leaves the candidates with no hint and no error`() = runTest {
        stubLoad(
            CrewProposalsResponse(
                candidates = listOf(CrewProposalCandidate(membershipId = "m1", userId = "u1", name = "Ana")),
                canPropose = true,
            ),
        )
        coEvery { api.fetchCoPlayers() } throws RuntimeException("offline")

        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        assertEquals(0, vm.proposalCandidates.value[0].coPlayCount)
        assertEquals(null, vm.message.value)
    }

    @Test
    fun `submitting a proposal reloads and re-merges the co-play hint`() = runTest {
        stubLoad(
            CrewProposalsResponse(
                candidates = listOf(CrewProposalCandidate(membershipId = "m1", userId = "u1", name = "Ana")),
                canPropose = true,
            ),
        )
        coEvery { api.fetchCoPlayers() } returns CoPlayersResponse(
            players = listOf(CoPlayer(name = "Ana", userId = "u1", coPlayCount = 2)),
        )
        coEvery { api.submitCrewProposal(any(), any(), any(), any()) } returns CrewProposalResponse(CrewProposal(id = "p1"))
        val vm = SeasonDetailViewModel(api)
        vm.load("e1", "s1")
        advanceUntilIdle()

        vm.submitProposal("e1", "s1", "Rockets", listOf("m1"))
        advanceUntilIdle()

        assertEquals(2, vm.proposalCandidates.value[0].coPlayCount)
        coVerify(atLeast = 2) { api.fetchCoPlayers() }
    }
}
