package dev.convocados.ui.screen.event

import app.cash.turbine.test
import dev.convocados.data.api.*
import dev.convocados.data.auth.TokenStore
import dev.convocados.data.datastore.SettingsStore
import dev.convocados.data.repository.EventRepository
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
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

/**
 * The participant "Know this player?" deck on the event page (#2296): the
 * general queue the page loads for a signed-in participant, and the post-add
 * offer for whoever just added a player — the same two surfaces the web
 * `KnowPlayerCard` serves (event page + `AddFriendPanel`).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EventDetailViewModelKnowPlayerTest {
    private val repository = mockk<EventRepository>(relaxUnitFun = true)
    private val api = mockk<ConvocadosApi>(relaxed = true)
    private val tokenStore = mockk<TokenStore>(relaxed = true)
    private val client = mockk<ApiClient>(relaxed = true)
    private val settingsStore = mockk<SettingsStore>(relaxed = true) {
        every { autoPayOnJoin } returns flowOf(false)
        every { addedHereNames(any()) } returns flowOf(emptySet())
    }
    private val testDispatcher = StandardTestDispatcher()

    private val eventId = "event-123"
    private val pair = KnowPlayerNext(done = false, candidateName = "Jay", anchorName = "Carol", informativeVotes = 1, votesNeeded = 5)
    private val nextPair = KnowPlayerNext(done = false, candidateName = "Jay", anchorName = "Dave", informativeVotes = 2, votesNeeded = 5)

    private fun event(eloEnabled: Boolean = true) = EventDetail(
        id = eventId,
        title = "Test Event",
        dateTime = "2024-01-01T10:00:00Z",
        maxPlayers = 10,
        players = emptyList(),
        ownerId = "user-1",
        eloEnabled = eloEnabled,
    )

    private fun stubEventFlow(ev: EventDetail = event()) {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(ev)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
    }

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        coEvery { repository.refreshEventDetail(any()) } returns true
        every { tokenStore.isAuthenticated } returns MutableStateFlow(true)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `load fetches the general know-player pair for the event card`() = runTest {
        stubEventFlow()
        coEvery { api.fetchKnowPlayerNext(eventId) } returns pair

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertEquals(pair, state.knowNext)
            assertNull(state.knowPostAddName)
            assertFalse(state.knowAnswered)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a failed know-player fetch leaves the event card invisible`() = runTest {
        stubEventFlow()
        // Signed-out, ineligible, ratings off or offline: the web card stays
        // invisible on the same failure, so the page simply has no card.
        coEvery { api.fetchKnowPlayerNext(eventId) } throws RuntimeException("401")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertNull(state.knowNext)
            assertNull(state.knowPostAddName)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `answering advances to the server next pair and clears busy`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId) } returns pair
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", "candidate") } returns
            KnowPlayerVoteResponse(ok = true, next = nextPair)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.loadKnowPlayer(eventId)
            advanceUntilIdle()
            assertEquals(pair, expectMostRecentItem().knowNext)

            viewModel.answerKnowPlayer(eventId, "candidate")
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertEquals(nextPair, state.knowNext)
            assertFalse(state.knowBusy)
            assertFalse(state.knowAnswered)
            coVerify { api.postKnowPlayerVote(eventId, "Jay", "Carol", "candidate") }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `answering the last pair informatively raises the done flag`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId) } returns pair
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", "anchor") } returns
            KnowPlayerVoteResponse(ok = true, next = KnowPlayerNext(done = true))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.loadKnowPlayer(eventId)
            advanceUntilIdle()

            viewModel.answerKnowPlayer(eventId, "anchor")
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertTrue(state.knowNext?.done == true)
            assertTrue("the thanks shows only after an informative finish", state.knowAnswered)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `skipping the last pair stays silent`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId) } returns pair
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", "skip") } returns
            KnowPlayerVoteResponse(ok = true, next = KnowPlayerNext(done = true))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.loadKnowPlayer(eventId)
            advanceUntilIdle()

            viewModel.answerKnowPlayer(eventId, "skip")
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertTrue(state.knowNext?.done == true)
            assertFalse("done straight after a skip never celebrates (web parity)", state.knowAnswered)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a failed answer reloads the current pair`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId) } returnsMany listOf(pair, nextPair)
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", "candidate") } throws RuntimeException("offline")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.loadKnowPlayer(eventId)
            advanceUntilIdle()

            viewModel.answerKnowPlayer(eventId, "candidate")
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertEquals(nextPair, state.knowNext)
            assertFalse(state.knowBusy)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a successful friend add offers the preferred deck for the added player`() = runTest {
        stubEventFlow()
        coEvery { api.fetchKnowPlayerNext(eventId) } returns KnowPlayerNext(done = true)
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } returns pair
        coEvery { repository.addPlayer(eventId, "Jay", false, null, any()) } coAnswers { Result.success("Jay") }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.addPlayer(eventId, "Jay", link = false, offerRankGame = true)
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertEquals("Jay", state.knowPostAddName)
            assertEquals(pair, state.knowNext)
            coVerify { api.fetchKnowPlayerNext(eventId, "Jay") }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a self-join add does not offer the post-add deck`() = runTest {
        stubEventFlow()
        coEvery { api.fetchKnowPlayerNext(eventId) } returns KnowPlayerNext(done = true)
        coEvery { repository.addPlayer(eventId, "Jay", true, null, any()) } coAnswers { Result.success(null as String?) }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            // Joining yourself (link = true, no offer) never asks you to rank yourself.
            viewModel.addPlayer(eventId, "Jay", link = true)
            advanceUntilIdle()

            assertNull(expectMostRecentItem().knowPostAddName)
            coVerify(exactly = 0) { api.fetchKnowPlayerNext(eventId, "Jay") }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `the post-add offer is not made when ratings are off`() = runTest {
        stubEventFlow(event(eloEnabled = false))
        coEvery { api.fetchKnowPlayerNext(eventId) } returns KnowPlayerNext(done = true)
        coEvery { repository.addPlayer(eventId, "Jay", false, null, any()) } coAnswers { Result.success("Jay") }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.addPlayer(eventId, "Jay", link = false, offerRankGame = true)
            advanceUntilIdle()

            assertNull(expectMostRecentItem().knowPostAddName)
            coVerify(exactly = 0) { api.fetchKnowPlayerNext(eventId, "Jay") }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `the post-add offer is not made signed out`() = runTest {
        every { tokenStore.isAuthenticated } returns MutableStateFlow(false)
        coEvery { api.fetchUserInfo() } throws RuntimeException("401")
        stubEventFlow()
        coEvery { api.fetchKnowPlayerNext(eventId) } throws RuntimeException("401")
        coEvery { repository.addPlayer(eventId, "Jay", false, null, any()) } coAnswers { Result.success("Jay") }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.addPlayer(eventId, "Jay", link = false, offerRankGame = true)
            advanceUntilIdle()

            assertNull(expectMostRecentItem().knowPostAddName)
            coVerify(exactly = 0) { api.fetchKnowPlayerNext(eventId, "Jay") }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a preferred candidate that is not rankable hands the deck back to the general queue`() = runTest {
        // The server answers done for a preferred candidate this voter cannot
        // rank; the panel deck closes and the event-page queue takes over.
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } returns KnowPlayerNext(done = true)
        coEvery { api.fetchKnowPlayerNext(eventId) } returns nextPair

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.offerKnowPlayer(eventId, "Jay")
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertNull(state.knowPostAddName)
            assertEquals(nextPair, state.knowNext)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a failed preferred fetch hands the deck back to the general queue`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } throws RuntimeException("403")
        coEvery { api.fetchKnowPlayerNext(eventId) } returns nextPair

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.offerKnowPlayer(eventId, "Jay")
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertNull(state.knowPostAddName)
            assertEquals(nextPair, state.knowNext)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `dismissing the post-add offer hands the pair to the event card`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } returns pair

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.offerKnowPlayer(eventId, "Jay")
            advanceUntilIdle()
            assertEquals(pair, expectMostRecentItem().knowNext)

            // Closing the add panel: the same pair now belongs to the event-page card.
            viewModel.dismissKnowPostAdd(eventId)
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertNull(state.knowPostAddName)
            assertEquals(pair, state.knowNext)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a failed answer during the post-add deck reloads the preferred pair`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } returnsMany listOf(pair, nextPair)
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", "tie") } throws RuntimeException("offline")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.offerKnowPlayer(eventId, "Jay")
            advanceUntilIdle()

            viewModel.answerKnowPlayer(eventId, "tie")
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertEquals("Jay", state.knowPostAddName)
            assertEquals(nextPair, state.knowNext)
            assertFalse(state.knowBusy)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `knowPostAddCandidate accepts names and refuses blanks and email-like values`() {
        assertEquals("Jay", knowPostAddCandidate("Jay"))
        assertEquals("Jay Silva", knowPostAddCandidate("  Jay Silva  "))
        assertNull(knowPostAddCandidate(null))
        assertNull(knowPostAddCandidate("   "))
        assertNull(knowPostAddCandidate("jay@example.com"))
    }
}
