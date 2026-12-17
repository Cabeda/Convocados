package dev.convocados.ui.screen.history

import dev.convocados.data.api.*
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PlayerRerankViewModelTest {
    private val api = mockk<ConvocadosApi>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    private val event = EventDetail(id = "e1", title = "T", ownerId = "u1", isAdmin = false, eloEnabled = true)
    private val user = UserProfile(id = "u1", name = "Owner", email = "o@x.com")

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        coEvery { api.fetchUserInfo() } returns user
        coEvery { api.fetchEvent("e1") } returns event
        coEvery { api.fetchRatings("e1", null) } returns PaginatedRatings(
            data = listOf(
                PlayerRating(id = "r1", name = "Rookie", rating = 1000, gamesPlayed = 1),
                PlayerRating(id = "r2", name = "Veteran", rating = 1200, gamesPlayed = 9),
                PlayerRating(id = "r3", name = "Owner", rating = 1100, gamesPlayed = 0),
            ),
        )
        coEvery { api.fetchKnowPlayerNext("e1", any()) } returns KnowPlayerNext(
            done = false, candidateName = "Rookie", anchorName = "Ana",
        )
        coEvery { api.postKnowPlayerReset("e1", any()) } returns OkResponse()
    }

    @After
    fun tearDown() { Dispatchers.resetMain() }

    private fun loaded(): PlayerRerankViewModel {
        val vm = PlayerRerankViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        return vm
    }

    @Test
    fun `gate excludes veterans and the viewer's own row`() = runTest {
        val vm = loaded()
        assertEquals(1, vm.gamesPlayedFor("Rookie"))
        assertNull(vm.gamesPlayedFor("Veteran"))
        assertNull(vm.gamesPlayedFor("Owner"))
        assertEquals(setOf("rookie"), vm.eligible.value.keys)
    }

    @Test
    fun `a failed ratings page offers nothing — an unknown count is never zero`() = runTest {
        coEvery { api.fetchRatings("e1", null) } throws RuntimeException("network")
        val vm = loaded()
        assertTrue(vm.eligible.value.isEmpty())
        assertNull(vm.gamesPlayedFor("Rookie"))
    }

    @Test
    fun `all pages are loaded before anything is offered`() = runTest {
        coEvery { api.fetchRatings("e1", null) } returns PaginatedRatings(
            data = listOf(PlayerRating(id = "r1", name = "Rookie", rating = 1000, gamesPlayed = 1)),
            hasMore = true, nextCursor = "c1",
        )
        coEvery { api.fetchRatings("e1", "c1") } returns PaginatedRatings(
            data = listOf(PlayerRating(id = "r4", name = "Late", rating = 1000, gamesPlayed = 2)),
        )
        val vm = loaded()
        assertEquals(2, vm.eligible.value.size)
        assertEquals(2, vm.gamesPlayedFor("Late"))
    }

    @Test
    fun `non-manager or ratings off offers nothing`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event.copy(isAdmin = false, ownerId = "someone-else")
        var vm = loaded()
        assertTrue(vm.eligible.value.isEmpty())

        coEvery { api.fetchEvent("e1") } returns event.copy(eloEnabled = false)
        vm = loaded()
        assertTrue(vm.eligible.value.isEmpty())
    }

    @Test
    fun `confirm posts the reset then opens the candidate deck`() = runTest {
        val vm = loaded()
        vm.open("Rookie", 1)
        vm.confirmRerank()
        advanceUntilIdle()

        coVerify { api.postKnowPlayerReset("e1", "Rookie") }
        coVerify { api.fetchKnowPlayerNext("e1", "Rookie") }
        assertTrue(vm.deckOpen.value)
        assertNull(vm.target.value)
        assertEquals("Rookie", vm.requestedName.value)
    }

    @Test
    fun `a 400 refusal is localized by the host flag, other errors stay verbatim`() = runTest {
        coEvery { api.postKnowPlayerReset("e1", "Veteran") } throws ApiException(400, "already has games")
        val vm = loaded()
        vm.open("Veteran", 9)
        vm.confirmRerank()
        advanceUntilIdle()
        assertTrue(vm.refused.value)
        assertNull(vm.message.value)
        assertFalse(vm.deckOpen.value)

        coEvery { api.postKnowPlayerReset("e1", "Rookie") } throws ApiException(403, "Only the event owner or admin can reset a ranking.")
        vm.open("Rookie", 1)
        vm.confirmRerank()
        advanceUntilIdle()
        assertFalse(vm.refused.value)
        assertEquals("Only the event owner or admin can reset a ranking.", vm.message.value)
        assertNotNull(vm.target.value) // confirm stays open
    }

    @Test
    fun `dismiss posts nothing and closing the deck clears it`() = runTest {
        val vm = loaded()
        vm.open("Rookie", 1)
        vm.dismiss()
        vm.confirmRerank()
        advanceUntilIdle()
        coVerify(exactly = 0) { api.postKnowPlayerReset(any(), any()) }

        vm.open("Rookie", 1)
        vm.confirmRerank()
        advanceUntilIdle()
        vm.closeDeck()
        assertFalse(vm.deckOpen.value)
        assertNull(vm.deck.value)
    }

    @Test
    fun `answering posts a vote and an unavailable deck still reports the landing`() = runTest {
        val vm = loaded()
        vm.open("Rookie", 1)
        vm.confirmRerank()
        advanceUntilIdle()

        coEvery { api.postKnowPlayerVote("e1", "Rookie", "Ana", "candidate") } returns KnowPlayerVoteResponse(
            next = KnowPlayerNext(done = true),
        )
        vm.answer("candidate")
        advanceUntilIdle()
        coVerify { api.postKnowPlayerVote("e1", "Rookie", "Ana", "candidate") }
        assertNull(vm.requestedName.value) // a completed deck is not the "nothing to ask" notice

        coEvery { api.fetchKnowPlayerNext("e1", "Rookie") } returns KnowPlayerNext(done = true)
        vm.open("Rookie", 1)
        vm.confirmRerank()
        advanceUntilIdle()
        assertTrue(vm.deck.value!!.done)
        assertEquals("Rookie", vm.requestedName.value)
    }
}
