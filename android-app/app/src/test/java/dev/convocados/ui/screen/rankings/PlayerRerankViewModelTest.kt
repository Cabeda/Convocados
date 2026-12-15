package dev.convocados.ui.screen.rankings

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
    private val api = mockk<ConvocadosApi>()
    private val testDispatcher = StandardTestDispatcher()

    private val boss = UserProfile("u1", "Boss", "boss@test.com")
    private val roster = listOf(
        Player("p1", "Boss", 0, userId = "u1"),
        Player("p2", "Bob", 1),
        Player("p3", "Veteran", 2),
    )

    private fun event(eloEnabled: Boolean = true, ownerId: String? = "u1") = EventDetail(
        id = "e1",
        title = "Game",
        dateTime = "2024-01-01T10:00:00Z",
        maxPlayers = 10,
        ownerId = ownerId,
        eloEnabled = eloEnabled,
        players = roster,
    )

    private fun rating(name: String, gamesPlayed: Int) = PlayerRating(
        id = "r-$name",
        name = name,
        rating = 1000,
        initialRating = null,
        gamesPlayed = gamesPlayed,
        wins = 0,
        draws = 0,
        losses = 0,
    )

    private fun stubPages(vararg pages: Pair<String?, PaginatedRatings>) {
        for ((cursor, page) in pages) {
            coEvery { api.fetchRatings("e1", cursor) } returns page
        }
    }

    private fun singlePage() = PaginatedRatings(
        data = listOf(rating("Bob", 1), rating("Veteran", 9)),
    )

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        coEvery { api.fetchUserInfo() } returns boss
        coEvery { api.fetchEvent("e1") } returns event()
        stubPages(null to singlePage())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun TestScope.loadedVm(): PlayerRerankViewModel {
        val vm = PlayerRerankViewModel(api)
        vm.load("e1")
        advanceUntilIdle()
        return vm
    }

    @Test
    fun `gate offers early-career players only, never the manager's own row`() = runTest {
        val vm = loadedVm()

        assertTrue(vm.canRerank("Bob")) // 1 rating game
        assertFalse(vm.canRerank("Veteran")) // 9 rating games — past the window
        assertFalse(vm.canRerank("Boss")) // linked self row
        assertTrue(vm.canRerank("New")) // no rating row reads as 0 games
        assertEquals(1, vm.gamesPlayed("Bob"))
        assertEquals(0, vm.gamesPlayed("New"))
    }

    @Test
    fun `gate stays closed for a non-manager even when ratings load`() = runTest {
        coEvery { api.fetchUserInfo() } returns UserProfile("u2", "Stranger", "s@test.com")

        val vm = loadedVm()

        assertFalse(vm.canRerank("Bob"))
        assertFalse(vm.canRerank("New"))
    }

    @Test
    fun `gate stays closed when ratings are off`() = runTest {
        coEvery { api.fetchEvent("e1") } returns event(eloEnabled = false)

        val vm = loadedVm()

        assertFalse(vm.canRerank("Bob"))
    }

    @Test
    fun `gate stays closed when the ratings load fails — no count is known`() = runTest {
        coEvery { api.fetchRatings("e1", null) } throws ApiException(403, "Ratings are hidden for this event.")

        val vm = loadedVm()

        assertTrue(vm.ratingsUnavailable.value)
        assertTrue(vm.gateReady.value)
        assertFalse(vm.canRerank("Bob"))
    }

    @Test
    fun `gate reads every ratings page — a veteran on page two is not early-career`() = runTest {
        stubPages(
            null to PaginatedRatings(data = listOf(rating("Bob", 1)), nextCursor = "c2", hasMore = true),
            "c2" to PaginatedRatings(data = listOf(rating("Veteran", 9))),
        )

        val vm = loadedVm()

        assertTrue(vm.canRerank("Bob"))
        assertFalse(vm.canRerank("Veteran"))
        assertEquals(9, vm.gamesPlayed("Veteran"))
    }

    @Test
    fun `confirm posts the reset and opens the deck for that player`() = runTest {
        val pair = KnowPlayerNext(done = false, candidateName = "Bob", anchorName = "Ana", informativeVotes = 1, votesNeeded = 5)
        coEvery { api.postKnowPlayerReset("e1", "Bob") } returns OkResponse()
        coEvery { api.fetchKnowPlayerNext("e1", "Bob") } returns pair

        val vm = loadedVm()
        vm.requestRerank("Bob")
        assertEquals(RerankTarget("Bob", 1), vm.resetTarget.value)
        assertNull(vm.deckFor.value)

        vm.confirmRerank("e1")
        advanceUntilIdle()

        coVerify { api.postKnowPlayerReset("e1", "Bob") }
        assertNull(vm.resetTarget.value)
        assertEquals("Bob", vm.deckFor.value)
        assertEquals(pair, vm.knowNext.value)
    }

    @Test
    fun `deck answers advance to the server's next pair`() = runTest {
        val pair = KnowPlayerNext(done = false, candidateName = "Bob", anchorName = "Ana")
        coEvery { api.postKnowPlayerReset("e1", "Bob") } returns OkResponse()
        coEvery { api.fetchKnowPlayerNext("e1", "Bob") } returns pair
        coEvery { api.postKnowPlayerVote("e1", "Bob", "Ana", "candidate") } returns
            KnowPlayerVoteResponse(ok = true, next = KnowPlayerNext(done = true))

        val vm = loadedVm()
        vm.requestRerank("Bob")
        vm.confirmRerank("e1")
        advanceUntilIdle()

        vm.answerKnowPlayer("e1", "candidate")
        advanceUntilIdle()

        assertTrue(vm.knowNext.value?.done == true)
        coVerify { api.postKnowPlayerVote("e1", "Bob", "Ana", "candidate") }
    }

    @Test
    fun `a too-many-games refusal keeps the confirm open and flags the localized copy`() = runTest {
        coEvery { api.postKnowPlayerReset("e1", "Bob") } throws ApiException(
            400,
            "This player already has games — edit their initial rating instead of re-ranking by opinion.",
        )

        val vm = loadedVm()
        vm.requestRerank("Bob")
        vm.confirmRerank("e1")
        advanceUntilIdle()

        assertTrue(vm.tooManyGamesRefused.value)
        assertNull(vm.resetError.value)
        assertEquals(RerankTarget("Bob", 1), vm.resetTarget.value) // confirm stays open
        assertNull(vm.deckFor.value)
    }

    @Test
    fun `any other refusal keeps the server's own reason and the confirm open`() = runTest {
        coEvery { api.postKnowPlayerReset("e1", "Bob") } throws ApiException(400, "That player is not in this game.")

        val vm = loadedVm()
        vm.requestRerank("Bob")
        vm.confirmRerank("e1")
        advanceUntilIdle()

        assertFalse(vm.tooManyGamesRefused.value)
        assertEquals("That player is not in this game.", vm.resetError.value)
        assertEquals(RerankTarget("Bob", 1), vm.resetTarget.value)
        assertNull(vm.deckFor.value)
    }

    @Test
    fun `when no comparison can be asked the landed reset is announced instead of a deck`() = runTest {
        coEvery { api.postKnowPlayerReset("e1", "Bob") } returns OkResponse()
        coEvery { api.fetchKnowPlayerNext("e1", "Bob") } returns KnowPlayerNext(done = true)

        val vm = loadedVm()
        vm.requestRerank("Bob")
        vm.confirmRerank("e1")
        advanceUntilIdle()

        assertNull(vm.resetTarget.value)
        assertNull(vm.deckFor.value)
        assertEquals("Bob", vm.noticeFor.value)
    }

    @Test
    fun `cancel posts nothing`() = runTest {
        val vm = loadedVm()
        vm.requestRerank("Bob")
        vm.cancelRerank()

        assertNull(vm.resetTarget.value)
        coVerify(exactly = 0) { api.postKnowPlayerReset(any(), any()) }
    }
}
