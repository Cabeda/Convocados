package dev.convocados.ui.screen.event

import dev.convocados.data.api.ApiException
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.EventDetail
import dev.convocados.data.api.KnowPlayerNext
import dev.convocados.data.api.KnowPlayerVoteResponse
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
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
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
 * Every path through the participant "Know this player?" seam on the event
 * page: the general queue, the post-add offer, and their shared deck state.
 * The server owns eligibility; the VM only decides when to show the pair and
 * never exposes a rating.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class EventDetailViewModelKnowPlayerTest {
    private val repository = mockk<EventRepository>(relaxUnitFun = true)
    private val api = mockk<ConvocadosApi>(relaxed = true)
    private val tokenStore = mockk<TokenStore>(relaxed = true)
    private val client = mockk<dev.convocados.data.api.ApiClient>(relaxed = true)
    private val settingsStore = mockk<SettingsStore>(relaxed = true) {
        every { autoPayOnJoin } returns flowOf(false)
        every { addedHereNames(any()) } returns flowOf(emptySet())
    }
    private val testDispatcher = StandardTestDispatcher()

    private val eventId = "event-123"
    private val auth = MutableStateFlow(true)
    private val pair = KnowPlayerNext(
        done = false, candidateName = "Jay", anchorName = "Carol",
        informativeVotes = 1, votesNeeded = 5,
    )
    private val done = KnowPlayerNext(done = true)

    /**
     * `state` is a `stateIn(WhileSubscribed)` flow: reading `.value` without a
     * subscriber only ever returns its initial value. Keep a background collector
     * alive so assertions observe the state the screen actually sees.
     */
    private fun TestScope.viewModel() = EventDetailViewModel(repository, api, tokenStore, client, settingsStore).also { vm ->
        backgroundScope.launch { vm.state.collect { } }
    }

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        every { tokenStore.isAuthenticated } returns auth
        coEvery { api.fetchUserInfo() } returns dev.convocados.data.api.UserProfile("u1", "Me", "me@example.test")
        auth.value = true
    }

    @After
    fun tearDown() { Dispatchers.resetMain() }

    @Test
    fun `general queue shows the pair for a signed-in participant`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId, null) } returns pair
        val vm = viewModel()

        vm.loadKnowPlayer(eventId)
        advanceUntilIdle()

        assertEquals(pair, vm.state.value.knowNext)
        assertNull(vm.state.value.knowPreferred)
        assertFalse(vm.state.value.knowBusy)
    }

    @Test
    fun `signed-out viewer stays invisible and never calls the endpoint`() = runTest {
        auth.value = false
        val vm = viewModel()

        vm.loadKnowPlayer(eventId)
        advanceUntilIdle()

        assertNull(vm.state.value.knowNext)
        coVerify(exactly = 0) { api.fetchKnowPlayerNext(any(), any()) }
    }

    @Test
    fun `ineligible or ratings-off viewer stays invisible on a server error`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId, null) } throws ApiException(403, "Ratings are turned off")
        val vm = viewModel()

        vm.loadKnowPlayer(eventId)
        advanceUntilIdle()

        assertNull(vm.state.value.knowNext)
    }

    @Test
    fun `an empty queue renders no card`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId, null) } returns done
        val vm = viewModel()

        vm.loadKnowPlayer(eventId)
        advanceUntilIdle()

        assertNull(vm.state.value.knowNext)
    }

    @Test
    fun `answering advances to the server's next pair`() = runTest {
        val next = pair.copy(candidateName = "Rui", anchorName = "Jay", informativeVotes = 2)
        coEvery { api.fetchKnowPlayerNext(eventId, null) } returns pair
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", "candidate") } returns
            KnowPlayerVoteResponse(next = next)
        val vm = viewModel()
        vm.loadKnowPlayer(eventId)
        advanceUntilIdle()

        vm.answerKnowPlayer(eventId, "candidate")
        advanceUntilIdle()

        assertEquals(next, vm.state.value.knowNext)
        assertFalse(vm.state.value.knowBusy)
        coVerify { api.postKnowPlayerVote(eventId, "Jay", "Carol", "candidate") }
    }

    @Test
    fun `a non-skip finish acknowledges, a skip finish stays silent`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId, null) } returns pair
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", any()) } returns
            KnowPlayerVoteResponse(next = done)
        val vm = viewModel()

        vm.loadKnowPlayer(eventId)
        advanceUntilIdle()
        vm.answerKnowPlayer(eventId, "candidate")
        advanceUntilIdle()
        // The exact tuple KnowPlayerParticipantCardTest renders to prove the
        // acknowledgement reaches the screen: no pair, but acknowledged.
        assertNull(vm.state.value.knowNext)
        assertTrue(vm.state.value.knowDoneAcknowledged)

        vm.dismissKnowPlayerDone()
        advanceUntilIdle()
        assertFalse(vm.state.value.knowDoneAcknowledged)

        vm.loadKnowPlayer(eventId)
        advanceUntilIdle()
        vm.answerKnowPlayer(eventId, "skip")
        advanceUntilIdle()
        assertNull(vm.state.value.knowNext)
        assertFalse(vm.state.value.knowDoneAcknowledged)
    }

    @Test
    fun `a failed answer reloads the queue`() = runTest {
        coEvery { api.fetchKnowPlayerNext(eventId, null) } returns pair
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", "candidate") } throws ApiException(500, "boom")
        val vm = viewModel()
        vm.loadKnowPlayer(eventId)
        advanceUntilIdle()

        vm.answerKnowPlayer(eventId, "candidate")
        advanceUntilIdle()

        assertEquals(pair, vm.state.value.knowNext)
        assertFalse(vm.state.value.knowBusy)
        coVerify(atLeast = 2) { api.fetchKnowPlayerNext(eventId, null) }
    }

    private fun stubLoadedEvent() {
        val ev = EventDetail(id = eventId, title = "Game", dateTime = "2024-01-01T10:00:00Z", maxPlayers = 10, eloEnabled = true)
        coEvery { repository.getEventDetail(eventId) } returns flowOf(ev)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.refreshEventDetail(eventId) } returns true
        // Keep the load-time general queue quiet so the post-add offer is the only deck.
        coEvery { api.fetchKnowPlayerNext(eventId, null) } returns KnowPlayerNext(done = true)
    }

    @Test
    fun `post-add offer targets the just-added friend`() = runTest {
        stubLoadedEvent()
        coEvery { repository.addPlayer(any(), any(), any(), any(), any(), any()) } returns Result.success("Jay")
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } returns pair
        val vm = viewModel()
        vm.load(eventId)
        advanceUntilIdle()

        vm.addPlayer(eventId, "Jay", link = false)
        advanceUntilIdle()

        assertEquals("Jay", vm.state.value.knowPreferred)
        assertEquals(pair, vm.state.value.knowNext)
        coVerify { api.fetchKnowPlayerNext(eventId, "Jay") }
    }

    @Test
    fun `self-join never offers the post-add deck`() = runTest {
        stubLoadedEvent()
        coEvery { repository.addPlayer(any(), any(), any(), any(), any(), any()) } returns Result.success("Me")
        val vm = viewModel()
        vm.load(eventId)
        advanceUntilIdle()

        vm.addPlayer(eventId, "Me", link = true)
        advanceUntilIdle()

        assertNull(vm.state.value.knowPreferred)
        assertNull(vm.state.value.knowNext)
        coVerify(exactly = 0) { api.fetchKnowPlayerNext(eventId, "Me") }
    }

    @Test
    fun `unavailable candidate hands back to the general queue`() = runTest {
        stubLoadedEvent()
        coEvery { repository.addPlayer(any(), any(), any(), any(), any(), any()) } returns Result.success("Jay")
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } returns done
        coEvery { api.fetchKnowPlayerNext(eventId, null) } returns pair
        val vm = viewModel()
        vm.load(eventId)
        advanceUntilIdle()

        vm.addPlayer(eventId, "Jay", link = false)
        advanceUntilIdle()

        assertNull(vm.state.value.knowPreferred)
        assertEquals(pair, vm.state.value.knowNext)
    }

    @Test
    fun `post-add finish keeps the acknowledgement in the add panel until dismiss`() = runTest {
        stubLoadedEvent()
        coEvery { repository.addPlayer(any(), any(), any(), any(), any(), any()) } returns Result.success("Jay")
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } returns pair
        coEvery { api.postKnowPlayerVote(eventId, "Jay", "Carol", "candidate") } returns
            KnowPlayerVoteResponse(next = done)
        val vm = viewModel()
        vm.load(eventId)
        advanceUntilIdle()
        vm.addPlayer(eventId, "Jay", link = false)
        advanceUntilIdle()

        vm.answerKnowPlayer(eventId, "candidate")
        advanceUntilIdle()

        assertEquals("Jay", vm.state.value.knowPreferred)
        assertTrue(vm.state.value.knowDoneAcknowledged)
        assertNull(vm.state.value.knowNext)
        // Same finish tuple as the general queue, kept in the post-add panel:
        // the second call site must render this acknowledgement with no pair.

        vm.dismissKnowPlayerOffer(eventId)
        advanceUntilIdle()
        assertNull(vm.state.value.knowPreferred)
    }

    @Test
    fun `dismissing the add panel hands back to the general queue`() = runTest {
        stubLoadedEvent()
        coEvery { repository.addPlayer(any(), any(), any(), any(), any(), any()) } returns Result.success("Jay")
        coEvery { api.fetchKnowPlayerNext(eventId, "Jay") } returns pair
        coEvery { api.fetchKnowPlayerNext(eventId, null) } returns pair.copy(candidateName = "Rui", anchorName = "Jay")
        val vm = viewModel()
        vm.load(eventId)
        advanceUntilIdle()
        vm.addPlayer(eventId, "Jay", link = false)
        advanceUntilIdle()
        assertEquals("Jay", vm.state.value.knowPreferred)

        vm.dismissKnowPlayerOffer(eventId)
        advanceUntilIdle()

        assertNull(vm.state.value.knowPreferred)
        assertEquals("Rui", vm.state.value.knowNext?.candidateName)
    }
}
