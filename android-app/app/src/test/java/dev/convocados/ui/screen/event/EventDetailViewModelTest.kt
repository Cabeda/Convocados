package dev.convocados.ui.screen.event

import app.cash.turbine.test
import dev.convocados.data.api.*
import dev.convocados.data.auth.TokenStore
import dev.convocados.data.local.dao.EventDao
import dev.convocados.data.local.dao.EventDetailDao
import dev.convocados.data.local.dao.RecentlyViewedDao
import dev.convocados.data.repository.EventRepository
import dev.convocados.ui.UiEventManager
import io.mockk.coEvery
import io.mockk.coJustRun
import io.mockk.slot
import kotlinx.coroutines.flow.flowOf
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Ignore
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class EventDetailViewModelTest {
    private val repository = mockk<EventRepository>(relaxUnitFun = true)
    private val api = mockk<ConvocadosApi>(relaxed = true)
    private val tokenStore = mockk<TokenStore>(relaxed = true)
    private val client = mockk<ApiClient>(relaxed = true)
    private val settingsStore = mockk<dev.convocados.data.datastore.SettingsStore>(relaxed = true) {
        every { autoPayOnJoin } returns flowOf(false)
        every { addedHereNames(any()) } returns flowOf(emptySet())
    }
    private val testDispatcher = StandardTestDispatcher()

    private val eventId = "event-123"
    private val mockEvent = EventDetail(
        id = eventId,
        title = "Test Event",
        location = "Test Location",
        dateTime = "2024-01-01T10:00:00Z",
        maxPlayers = 10,
        players = emptyList(),
        ownerId = "user-1",
        isAdmin = true
    )

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        // Default: loads succeed. Individual tests override for offline paths.
        coEvery { repository.refreshEventDetail(any()) } returns true
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `enabled event exposes player ratings for team totals`() = runTest {
        val eloEvent = mockEvent.copy(
            eloEnabled = true,
            showCompetitiveData = true,
            players = listOf(Player("p1", "Alice", 0), Player("p2", "Bob", 1)),
            teamResults = listOf(
                TeamResult("t1", "Ninjas", listOf(TeamMember("p1", "Alice", 0))),
                TeamResult("t2", "Gunas", listOf(TeamMember("p2", "Bob", 0))),
            ),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(eloEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(eloEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchRatings(eventId, null) } returns PaginatedRatings(
            data = listOf(
                PlayerRating("r1", "Alice", 1200),
                PlayerRating("r2", "Bob", 980),
            )
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            assertEquals(mapOf("Alice" to 1200, "Bob" to 980), expectMostRecentItem().teamRatings)
            coVerify { api.fetchRatings(eventId, null) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `an admin fetches team ratings even when elo is hidden in teams`() = runTest {
        val hiddenEvent = mockEvent.copy(
            eloEnabled = true,
            hideEloInTeams = true,
            showCompetitiveData = false,
            players = listOf(Player("p1", "Alice", 0), Player("p2", "Bob", 1)),
            teamResults = listOf(
                TeamResult("t1", "Ninjas", listOf(TeamMember("p1", "Alice", 0))),
                TeamResult("t2", "Gunas", listOf(TeamMember("p2", "Bob", 0))),
            ),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(hiddenEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(hiddenEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.getFollowState(eventId) } returns FollowStateResponse(following = true, isAdmin = true)
        coEvery { api.fetchRatings(eventId, null) } returns PaginatedRatings(
            data = listOf(
                PlayerRating("r1", "Alice", 1200),
                PlayerRating("r2", "Bob", 980),
            )
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            assertEquals(mapOf("Alice" to 1200, "Bob" to 980), expectMostRecentItem().teamRatings)
            coVerify { api.fetchRatings(eventId, null) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `an owner whose profile fetch failed at startup still fetches team ratings on load`() = runTest {
        val hiddenEvent = mockEvent.copy(
            eloEnabled = true,
            hideEloInTeams = true,
            showCompetitiveData = false,
            players = listOf(Player("p1", "Alice", 0), Player("p2", "Bob", 1)),
            teamResults = listOf(
                TeamResult("t1", "Ninjas", listOf(TeamMember("p1", "Alice", 0))),
                TeamResult("t2", "Gunas", listOf(TeamMember("p2", "Bob", 0))),
            ),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(hiddenEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(hiddenEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        // Owner, but not a follow-admin: manager status can only come from the profile.
        coEvery { api.getFollowState(eventId) } returns FollowStateResponse(following = true, isAdmin = false)
        // The one-shot profile fetch in init fails; the retry in load() must recover the owner.
        var profileCalls = 0
        coEvery { api.fetchUserInfo() } coAnswers {
            profileCalls++
            if (profileCalls == 1) throw java.io.IOException("offline")
            UserProfile(id = "user-1", name = "Owner", email = "owner@test.com")
        }
        coEvery { api.fetchRatings(eventId, null) } returns PaginatedRatings(
            data = listOf(
                PlayerRating("r1", "Alice", 1200),
                PlayerRating("r2", "Bob", 980),
            )
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            assertEquals(mapOf("Alice" to 1200, "Bob" to 980), expectMostRecentItem().teamRatings)
            coVerify { api.fetchRatings(eventId, null) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `hidden competitive data does not fetch team ratings`() = runTest {
        val hiddenEvent = mockEvent.copy(eloEnabled = true, showCompetitiveData = false)
        coEvery { repository.getEventDetail(eventId) } returns flowOf(hiddenEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            assertNull(expectMostRecentItem().teamRatings)
            coVerify(exactly = 0) { api.fetchRatings(any(), any()) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `moving a player updates visible teams before the network request completes`() = runTest {
        val teamEvent = mockEvent.copy(
            players = listOf(
                Player("p1", "Alice", 0),
                Player("p2", "Bob", 1),
            ),
            teamResults = listOf(
                TeamResult("t1", "Ninjas", listOf(TeamMember("p1", "Alice", 0))),
                TeamResult("t2", "Gunas", listOf(TeamMember("p2", "Bob", 0))),
            ),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(teamEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(teamEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val releaseUpdate = CompletableDeferred<OkResponse>()
        coEvery { api.updateTeams(eventId, any(), any()) } coAnswers { releaseUpdate.await() }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.movePlayerToTeam(eventId, "p1", "Alice", toTeamOne = false)
            runCurrent()

            val visibleTeams = expectMostRecentItem().event?.teamResults
            assertEquals(emptyList<TeamMember>(), visibleTeams?.get(0)?.members)
            assertEquals(listOf("Bob", "Alice"), visibleTeams?.get(1)?.members?.map { it.name })

            releaseUpdate.complete(OkResponse(true))
            advanceUntilIdle()
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a moved player takes a free slot on the destination team`() = runTest {
        val teamEvent = mockEvent.copy(
            sport = "football-5v5",
            players = listOf(
                Player("p1", "Alice", 0),
                Player("p2", "Bob", 1),
                Player("p3", "Caio", 2),
            ),
            teamResults = listOf(
                TeamResult("t1", "Ninjas", listOf(TeamMember("p1", "Alice", 0, slot = 1))),
                TeamResult("t2", "Gunas", listOf(TeamMember("p2", "Bob", 0, slot = 0))),
            ),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(teamEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(teamEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val releaseUpdate = CompletableDeferred<OkResponse>()
        coEvery { api.updateTeams(eventId, any(), any()) } coAnswers { releaseUpdate.await() }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.movePlayerToTeam(eventId, "p1", "Alice", toTeamOne = false)
            runCurrent()

            val destination = expectMostRecentItem().event?.teamResults?.get(1)
            assertEquals(1, destination?.members?.first { it.name == "Alice" }?.slot)

            releaseUpdate.complete(OkResponse(true))
            advanceUntilIdle()
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `movePlayerUp reorders from the rendered event`() = runTest {
        val rosterEvent = mockEvent.copy(
            players = listOf(
                Player("p1", "Alice", 0),
                Player("p2", "Bob", 1),
                Player("p3", "Caio", 2),
            ),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.movePlayerUp(eventId, "p3")
            advanceUntilIdle()

            coVerify(exactly = 1) { api.reorderPlayers(eventId, listOf("p1", "p3", "p2")) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a dropped player sends the whole order with them at the dropped place`() = runTest {
        val rosterEvent = mockEvent.copy(
            players = listOf(
                Player("p1", "Alice", 0),
                Player("p2", "Bob", 1),
                Player("p3", "Caio", 2),
            ),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.movePlayerTo(eventId, "p1", 2)
            advanceUntilIdle()

            coVerify(exactly = 1) { api.reorderPlayers(eventId, listOf("p2", "p3", "p1")) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a drop on the place the player already has sends nothing`() = runTest {
        val rosterEvent = mockEvent.copy(
            players = listOf(Player("p1", "Alice", 0), Player("p2", "Bob", 1)),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.movePlayerTo(eventId, "p2", 1)
            advanceUntilIdle()

            coVerify(exactly = 0) { api.reorderPlayers(any(), any()) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a failed reorder surfaces the server error`() = runTest {
        val rosterEvent = mockEvent.copy(
            players = listOf(
                Player("p1", "Alice", 0),
                Player("p2", "Bob", 1),
                Player("p3", "Caio", 2),
            ),
        )
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.reorderPlayers(eventId, any()) } throws RuntimeException(
            """{"error":"playerIds must contain exactly the current players."}"""
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.movePlayerUp(eventId, "p3")
            advanceUntilIdle()

            assertEquals(
                "playerIds must contain exactly the current players.",
                expectMostRecentItem().error,
            )
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `load fetches event details and history`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.event.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(mockEvent, expectMostRecentItem())
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `load sets locked state when event is password protected`() = runTest {
        val lockedEvent = mockEvent.copy(locked = true)
        coEvery { repository.getEventDetail(eventId) } returns flowOf(lockedEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(true, expectMostRecentItem().locked)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `addPlayer calls api and reloads event`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "New Player", true, null, any()) } coAnswers { Result.success(null as String?) }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.addPlayer(eventId, "New Player")
        advanceUntilIdle()

        coVerify { repository.addPlayer(eventId, "New Player", true, null, any()) }
    }

    @Test
    fun `a signed-out guest adds a name without linking an account`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "Ana", false, null, any()) } coAnswers { Result.success("Ana") }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.addPlayer(eventId, "Ana", link = false)
        advanceUntilIdle()

        coVerify { repository.addPlayer(eventId, "Ana", false, null, any()) }
    }

    @Test
    fun `a successful guest add is remembered for this device, a failed one is not`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "Ana", false, null, any()) } coAnswers { Result.success("Ana") }
        coEvery { repository.addPlayer(eventId, "Rui", false, null, any()) } coAnswers {
            Result.failure(java.io.IOException("offline"))
        }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.addPlayer(eventId, "Ana", link = false)
        advanceUntilIdle()
        viewModel.addPlayer(eventId, "Rui", link = false)
        advanceUntilIdle()

        // Only the name the server accepted is the visitor's to take back; a failed add leaves the entry as it was.
        coVerify(exactly = 1) { settingsStore.rememberAddedHere(any(), any(), any()) }
        coVerify { settingsStore.rememberAddedHere(eventId, "Ana", any()) }
    }

    @Test
    fun `a guest add reports itself in flight until the server answers`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        // The server has not answered yet: the submit must stay disabled in that window.
        val answer = CompletableDeferred<Result<String?>>()
        coEvery { repository.addPlayer(eventId, "Ana", false, null, any()) } coAnswers { answer.await() }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.addPlayer(eventId, "Ana", link = false)
            advanceUntilIdle()

            assertTrue("The add must be in flight while the server has not answered", expectMostRecentItem().addingPlayer)

            answer.complete(Result.success("Ana"))
            advanceUntilIdle()

            assertFalse("The submit re-enables once the add settles", expectMostRecentItem().addingPlayer)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a duplicate guest add surfaces a named roster error, never the server English`() = runTest {
        val rosterEvent = mockEvent.copy(players = listOf(Player("p-ana", "Ana", 0)))
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "Ana", false, null, any()) } coAnswers {
            Result.failure(ApiException(409, "\"Ana\" is already in the list.", "ALREADY_IN_ROSTER"))
        }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.addPlayer(eventId, "Ana", link = false)
            advanceUntilIdle()

            val after = expectMostRecentItem()
            assertNull("The raw server sentence must not reach the snackbar", after.error)
            assertEquals(
                RosterAddErrorNotice(RosterAddErrorKind.AlreadyIn, "Ana", rosterEvent.maxPlayers),
                after.rosterAddError,
            )
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a bench-full add surfaces its named roster error too`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "Ana", false, null, any()) } coAnswers {
            Result.failure(ApiException(400, "The bench is full (maximum 10 bench players)."))
        }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.addPlayer(eventId, "Ana", link = false)
            advanceUntilIdle()

            val after = expectMostRecentItem()
            assertNull(after.error)
            assertEquals(
                RosterAddErrorNotice(RosterAddErrorKind.BenchFull, "Ana", mockEvent.maxPlayers),
                after.rosterAddError,
            )
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a cancelled-event add surfaces its named roster error too`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "Ana", false, null, any()) } coAnswers {
            Result.failure(ApiException(409, "This event was cancelled."))
        }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.addPlayer(eventId, "Ana", link = false)
            advanceUntilIdle()

            val after = expectMostRecentItem()
            assertNull(after.error)
            assertEquals(
                RosterAddErrorNotice(RosterAddErrorKind.Cancelled, "Ana", mockEvent.maxPlayers),
                after.rosterAddError,
            )
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `an ended-game add surfaces its named roster error too`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "Ana", false, null, any()) } coAnswers {
            Result.failure(ApiException(403, "This game has already ended."))
        }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.addPlayer(eventId, "Ana", link = false)
            advanceUntilIdle()

            val after = expectMostRecentItem()
            assertNull(after.error)
            assertEquals(
                RosterAddErrorNotice(RosterAddErrorKind.GameEnded, "Ana", mockEvent.maxPlayers),
                after.rosterAddError,
            )
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a rate-limited add surfaces its named roster error too`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "Ana", false, null, any()) } coAnswers {
            Result.failure(ApiException(429, "Too many requests."))
        }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.addPlayer(eventId, "Ana", link = false)
            advanceUntilIdle()

            val after = expectMostRecentItem()
            assertNull(after.error)
            assertEquals(
                RosterAddErrorNotice(RosterAddErrorKind.TooFast, "Ana", mockEvent.maxPlayers),
                after.rosterAddError,
            )
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `taking back a name added here forgets it, so the entry can be used again`() = runTest {
        val rosterEvent = mockEvent.copy(players = listOf(Player("p-ana", "Ana", 0)))
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.removePlayer(eventId, "p-ana") } returns Result.success(null as UndoData?)
        every { settingsStore.addedHereNames(any(), any()) } returns flowOf(setOf("ana"))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(setOf("ana"), expectMostRecentItem().addedHereNames)

            viewModel.removePlayer(eventId, "p-ana")
            advanceUntilIdle()

            cancelAndIgnoreRemainingEvents()
        }
        assertNull(viewModel.state.value.error)
        coVerify { settingsStore.forgetAddedHere(eventId, "Ana") }
    }

    @Test
    fun `undoing the removal of a name added here remembers it again`() = runTest {
        val rosterEvent = mockEvent.copy(players = listOf(Player("p-ana", "Ana", 0)))
        val undo = UndoData(name = "Ana", order = 0, userId = null, removedAt = 1L)
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.removePlayer(eventId, "p-ana") } returns Result.success(undo)
        coEvery { api.undoRemovePlayer(eventId, undo) } returns OkResponse()
        every { settingsStore.addedHereNames(any(), any()) } returns flowOf(setOf("ana"))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(setOf("ana"), expectMostRecentItem().addedHereNames)

            viewModel.removePlayer(eventId, "p-ana")
            runCurrent()
            assertEquals(undo, expectMostRecentItem().undoData)

            // The visitor undoes within the window: the row comes back, and with it their hold on it.
            viewModel.undoRemove(eventId)
            runCurrent()

            assertNull(expectMostRecentItem().undoData)
            cancelAndIgnoreRemainingEvents()
        }

        coVerify { settingsStore.forgetAddedHere(eventId, "Ana") }
        coVerify(exactly = 1) { settingsStore.rememberAddedHere(eventId, "Ana", any()) }
    }

    @Test
    fun `undoing a removal that forgot nothing remembers nothing`() = runTest {
        // An organizer undoing the removal of someone else's row: this device never held it.
        val rosterEvent = mockEvent.copy(players = listOf(Player("p-bob", "Bob", 0, userId = "u-bob")))
        val undo = UndoData(name = "Bob", order = 0, userId = "u-bob", removedAt = 1L)
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.removePlayer(eventId, "p-bob") } returns Result.success(undo)
        coEvery { api.undoRemovePlayer(eventId, undo) } returns OkResponse()

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.removePlayer(eventId, "p-bob")
            runCurrent()
            assertEquals(undo, expectMostRecentItem().undoData)

            viewModel.undoRemove(eventId)
            runCurrent()
            cancelAndIgnoreRemainingEvents()
        }

        coVerify(exactly = 0) { settingsStore.forgetAddedHere(eventId, "Bob") }
        coVerify(exactly = 0) { settingsStore.rememberAddedHere(eventId, "Bob", any()) }
    }

    @Test
    fun `a failed undo does not remember the name again`() = runTest {
        val rosterEvent = mockEvent.copy(players = listOf(Player("p-ana", "Ana", 0)))
        val undo = UndoData(name = "Ana", order = 0, userId = null, removedAt = 1L)
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.removePlayer(eventId, "p-ana") } returns Result.success(undo)
        coEvery { api.undoRemovePlayer(eventId, undo) } throws java.io.IOException("offline")
        every { settingsStore.addedHereNames(any(), any()) } returns flowOf(setOf("ana"))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.removePlayer(eventId, "p-ana")
            runCurrent()
            assertEquals(undo, expectMostRecentItem().undoData)

            viewModel.undoRemove(eventId)
            runCurrent()
            cancelAndIgnoreRemainingEvents()
        }

        // The undo never landed, so the row stays gone and the forget stands.
        coVerify { settingsStore.forgetAddedHere(eventId, "Ana") }
        coVerify(exactly = 0) { settingsStore.rememberAddedHere(eventId, "Ana", any()) }
    }

    @Test
    fun `a failed undo followed by a successful retry remembers the name again`() = runTest {
        val rosterEvent = mockEvent.copy(players = listOf(Player("p-ana", "Ana", 0)))
        val undo = UndoData(name = "Ana", order = 0, userId = null, removedAt = 1L)
        var undoAttempts = 0
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.removePlayer(eventId, "p-ana") } returns Result.success(undo)
        coEvery { api.undoRemovePlayer(eventId, undo) } coAnswers {
            undoAttempts++
            if (undoAttempts == 1) throw java.io.IOException("offline") else OkResponse()
        }
        every { settingsStore.addedHereNames(any(), any()) } returns flowOf(setOf("ana"))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.removePlayer(eventId, "p-ana")
            runCurrent()
            assertEquals(undo, expectMostRecentItem().undoData)

            // First tap drops offline: nothing is remembered, and the undo stays on offer for a retry.
            viewModel.undoRemove(eventId)
            runCurrent()
            assertEquals(undo, viewModel.state.value.undoData)

            // The retry lands within the same window: the row and this device's hold on it both return.
            viewModel.undoRemove(eventId)
            runCurrent()

            assertNull(expectMostRecentItem().undoData)
            cancelAndIgnoreRemainingEvents()
        }

        assertEquals(2, undoAttempts)
        coVerify { settingsStore.forgetAddedHere(eventId, "Ana") }
        coVerify(exactly = 1) { settingsStore.rememberAddedHere(eventId, "Ana", any()) }
    }

    @Test
    fun `an undo landing after a second removal keeps the second removal's undo`() = runTest {
        val rosterEvent = mockEvent.copy(
            players = listOf(Player("p-ana", "Ana", 0), Player("p-bob", "Bob", 1)),
        )
        val firstUndo = UndoData(name = "Ana", order = 0, userId = null, removedAt = 1L)
        val secondUndo = UndoData(name = "Bob", order = 1, userId = null, removedAt = 2L)
        val releaseUndo = CompletableDeferred<Unit>()
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.removePlayer(eventId, "p-ana") } returns Result.success(firstUndo)
        coEvery { repository.removePlayer(eventId, "p-bob") } returns Result.success(secondUndo)
        coEvery { api.undoRemovePlayer(eventId, firstUndo) } coAnswers {
            releaseUndo.await()
            OkResponse()
        }
        coEvery { api.undoRemovePlayer(eventId, secondUndo) } returns OkResponse()
        every { settingsStore.addedHereNames(any(), any()) } returns flowOf(setOf("ana", "bob"))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.removePlayer(eventId, "p-ana")
            runCurrent()
            assertEquals(firstUndo, viewModel.state.value.undoData)

            // The undo of Ana's removal is in flight when Bob is removed as well.
            viewModel.undoRemove(eventId)
            runCurrent()
            viewModel.removePlayer(eventId, "p-bob")
            runCurrent()
            assertEquals(secondUndo, viewModel.state.value.undoData)

            // Ana's undo lands: her hold returns, and Bob's undo keeps its own window.
            releaseUndo.complete(Unit)
            runCurrent()
            assertEquals(secondUndo, viewModel.state.value.undoData)

            viewModel.undoRemove(eventId)
            runCurrent()
            assertNull(viewModel.state.value.undoData)
            cancelAndIgnoreRemainingEvents()
        }

        coVerify(exactly = 1) { settingsStore.rememberAddedHere(eventId, "Ana", any()) }
        coVerify(exactly = 1) { settingsStore.rememberAddedHere(eventId, "Bob", any()) }
    }

    @Test
    fun `undoing a second removal restores only the second name`() = runTest {
        val rosterEvent = mockEvent.copy(
            players = listOf(Player("p-ana", "Ana", 0), Player("p-bob", "Bob", 1)),
        )
        val firstUndo = UndoData(name = "Ana", order = 0, userId = null, removedAt = 1L)
        val secondUndo = UndoData(name = "Bob", order = 1, userId = null, removedAt = 2L)
        coEvery { repository.getEventDetail(eventId) } returns flowOf(rosterEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(rosterEvent.players)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.removePlayer(eventId, "p-ana") } returns Result.success(firstUndo)
        coEvery { repository.removePlayer(eventId, "p-bob") } returns Result.success(secondUndo)
        coEvery { api.undoRemovePlayer(eventId, secondUndo) } returns OkResponse()
        every { settingsStore.addedHereNames(any(), any()) } returns flowOf(setOf("ana", "bob"))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            viewModel.removePlayer(eventId, "p-ana")
            runCurrent()
            viewModel.removePlayer(eventId, "p-bob")
            runCurrent()
            assertEquals(secondUndo, expectMostRecentItem().undoData)

            viewModel.undoRemove(eventId)
            runCurrent()
            cancelAndIgnoreRemainingEvents()
        }

        coVerify(exactly = 1) { settingsStore.rememberAddedHere(eventId, "Bob", any()) }
        coVerify(exactly = 0) { settingsStore.rememberAddedHere(eventId, "Ana", any()) }
    }

    @Test
    fun `the session, not the fetched profile, decides that a viewer is signed in`() = runTest {
        every { tokenStore.isAuthenticated } returns kotlinx.coroutines.flow.MutableStateFlow(true)
        coEvery { api.fetchUserInfo() } throws java.io.IOException("offline")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        advanceUntilIdle()

        // A failed profile call leaves `user` null; the guest entry must still stay away from this member.
        assertNull(viewModel.user.value)
        assertTrue(viewModel.hasSession.value)
    }

    @Test
    fun `addPlayer generates a fresh Idempotency-Key per call`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val keySlot1 = slot<String>()
        val keySlot2 = slot<String>()
        coEvery { repository.addPlayer(eventId, "P1", true, null, capture(keySlot1)) } coAnswers { Result.success(null as String?) }
        coEvery { repository.addPlayer(eventId, "P2", true, null, capture(keySlot2)) } coAnswers { Result.success(null as String?) }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.addPlayer(eventId, "P1")
        viewModel.addPlayer(eventId, "P2")
        advanceUntilIdle()

        // Two distinct UUID-shaped keys.
        val k1 = keySlot1.captured
        val k2 = keySlot2.captured
        assertTrue(k1.matches(Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")))
        assertTrue(k2.matches(Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")))
        assertTrue(k1 != k2)
    }

    @Test
    fun `addPlayer carries the chosen position`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.addPlayer(eventId, "P", true, null, any(), "MID") } coAnswers { Result.success(null as String?) }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.addPlayer(eventId, "P", position = "MID")
        advanceUntilIdle()

        coVerify { repository.addPlayer(eventId, "P", true, null, any(), "MID") }
    }

    @Test
    fun `setPlayerPosition calls repository with the chosen position`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.setPlayerPosition(eventId, "New Player", "GK") } coAnswers { Result.success(Unit) }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.setPlayerPosition(eventId, "New Player", "GK")
        advanceUntilIdle()

        coVerify { repository.setPlayerPosition(eventId, "New Player", "GK") }
    }

    @Test
    fun `reportError puts a refused reset on the same error seam as every other sheet mutation`() = runTest {
        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        // state is stateIn(WhileSubscribed): it mirrors _state only while collected. Reading
        // state.value without a subscriber returns the initial value, so collect it via turbine.
        viewModel.state.test {
            viewModel.reportError("Couldn't save the change. Check your connection and try again.")
            advanceUntilIdle()
            assertEquals("Couldn't save the change. Check your connection and try again.", expectMostRecentItem().error)
            viewModel.dismissError()
            advanceUntilIdle()
            assertNull(expectMostRecentItem().error)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Ignore("MockK cannot handle kotlin.Result inline class — ClassCastException at runtime (pre-existing)")
    @Test
    fun `removePlayer calls repository`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val undo = UndoData(name = "Player One", order = 1, userId = "p-1", removedAt = 123456789L)
        coEvery { repository.removePlayer(eventId, "p-1") } returns Result.success(undo)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.removePlayer(eventId, "p-1")
        advanceUntilIdle()

        coVerify { repository.removePlayer(eventId, "p-1") }
    }

    @Ignore("MockK cannot handle kotlin.Result inline class — ClassCastException at runtime (pre-existing)")
    @Test
    fun `verifyPassword calls repository`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent.copy(locked = true))
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.verifyPassword(eventId, "secret") } returns Result.success(Unit)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.verifyPassword(eventId, "secret")
        advanceUntilIdle()

        coVerify { repository.verifyPassword(eventId, "secret") }
    }

    @Test
    fun `load fetches post-game status and exposes it in state`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val postGame = PostGameStatus(
            gameEnded = true,
            hasScore = false,
            hasCost = true,
            allPaid = false,
            allComplete = false,
            isParticipant = true,
            latestHistoryId = "hist-1",
            hasPendingPastPayments = false,
        )
        coEvery { api.fetchPostGameStatus(eventId) } returns postGame

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            val state = expectMostRecentItem()
            assertNotNull(state.postGame)
            assertEquals(true, state.postGame?.gameEnded)
            assertEquals(false, state.postGame?.hasScore)
            assertEquals(true, state.postGame?.hasCost)
            assertEquals(false, state.postGame?.allPaid)
            assertEquals("hist-1", state.postGame?.latestHistoryId)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.fetchPostGameStatus(eventId) }
    }

    @Test
    fun `load handles post-game status fetch failure gracefully`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchPostGameStatus(eventId) } throws RuntimeException("Network error")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertNull(expectMostRecentItem().postGame)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `follow refreshes cached games list so followed section updates`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.followEvent(eventId) } returns FollowStateResponse(following = true)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.toggleFollow(eventId)
        advanceUntilIdle()

        coVerify { api.followEvent(eventId) }
        coVerify { repository.refreshMyGames() }
    }

    @Test
    fun `unfollow refreshes cached games list so followed section updates`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        // Start already-following so toggleFollow goes down the unfollow path.
        coEvery { api.getFollowState(eventId) } returns FollowStateResponse(following = true)
        coEvery { api.unfollowEvent(eventId) } returns FollowStateResponse(following = false)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.load(eventId)
        advanceUntilIdle()
        viewModel.toggleFollow(eventId)
        advanceUntilIdle()

        coVerify { api.unfollowEvent(eventId) }
        coVerify { repository.refreshMyGames() }
    }

    @Test
    fun `leaving the player list re-syncs follow state so the toggle returns`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        // Loaded as an active player who auto-follows.
        coEvery { api.getFollowState(eventId) } returnsMany listOf(
            FollowStateResponse(following = true, isPlayer = true),
            FollowStateResponse(following = false, isPlayer = false),
        )
        coEvery { repository.removePlayer(eventId, any()) } returns Result.success(null as UndoData?)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertTrue(expectMostRecentItem().isPlayer)

            viewModel.removePlayer(eventId, "p1")
            advanceUntilIdle()

            val after = expectMostRecentItem()
            assertFalse(after.isPlayer)
            assertFalse(after.isFollowing)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a second removal keeps its own undo after the first window closes`() = runTest {
        // Through a real repository: MockK cannot return a non-null `kotlin.Result` (inline class).
        val repo = EventRepository(api, mockk(relaxed = true), mockk(relaxed = true), mockk(relaxed = true), UiEventManager())
        val first = UndoData(name = "Alice", order = 0, userId = "p1", removedAt = 1L)
        val second = UndoData(name = "Bob", order = 1, userId = "p2", removedAt = 2L)
        coEvery { api.fetchEvent(eventId) } returns mockEvent
        coEvery { api.fetchHistory(eventId) } returns PaginatedHistory()
        coEvery { api.removePlayer(eventId, "p1") } returns RemovePlayerResponse(undo = first)
        coEvery { api.removePlayer(eventId, "p2") } returns RemovePlayerResponse(undo = second)

        val viewModel = EventDetailViewModel(repo, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.removePlayer(eventId, "p1")
            runCurrent()
            advanceTimeBy(30_000)
            viewModel.removePlayer(eventId, "p2")
            runCurrent()
            // The first removal's minute is over; the second's has 30 s left, so its undo must still be offered.
            advanceTimeBy(30_000)
            runCurrent()

            assertEquals(second, expectMostRecentItem().undoData)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `invite opt-out flips state optimistically and calls the endpoint`() = runTest {
        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.updateInviteOptOut(eventId, true)
            advanceUntilIdle()
            assertTrue(expectMostRecentItem().inviteOptedOut)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.setInvitationOptOut(eventId, true) }
    }

    @Test
    fun `invite opt-out failure rolls back the optimistic state`() = runTest {
        coEvery { api.setInvitationOptOut(eventId, true) } throws ApiException(404, "You are not a player in this event.")
        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.updateInviteOptOut(eventId, true)
            advanceUntilIdle()
            assertFalse(expectMostRecentItem().inviteOptedOut)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.setInvitationOptOut(eventId, true) }
    }

    @Test
    fun `load maps inviteOptedOut from follow state`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.getFollowState(eventId) } returns FollowStateResponse(following = true, inviteOptedOut = true)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertTrue(expectMostRecentItem().inviteOptedOut)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `resend invite calls api and surfaces success notice`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.resendInvite(eventId, "inv-1") } returns InviteResendResponse(ok = true, channels = InviteChannels(email = true))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.resendInvite(eventId, "inv-1", "Bob")
            advanceUntilIdle()

            coVerify { api.resendInvite(eventId, "inv-1") }
            val last = expectMostRecentItem()
            assertTrue(last.resendingInviteId == null)
            assertEquals(InviteResendNotice(playerName = "Bob"), last.resendNotice)
        }
    }

    @Test
    fun `resend invite failure surfaces error`() = runTest {
        coEvery { api.resendInvite(eventId, "inv-1") } throws ApiException(400, "boom")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.resendInvite(eventId, "inv-1", "Bob")
            advanceUntilIdle()

            assertEquals("boom", expectMostRecentItem().error)
        }
    }

    @Test
    fun `resend invite cooldown surfaces retry notice`() = runTest {
        coEvery { api.resendInvite(eventId, "inv-1") } throws ApiException(
            429,
            """{"error":"cooldown","retryAfterSeconds":6000}""",
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.resendInvite(eventId, "inv-1", "Bob")
            advanceUntilIdle()

        assertEquals(
            InviteResendNotice(playerName = "Bob", cooldownSeconds = 6000),
            expectMostRecentItem().resendNotice,
        )
    }

    @Test
    fun `invite with no notification channel surfaces share invite`() = runTest {
        coEvery { api.sendInvite(eventId, "u-new", any()) } returns InviteCreateResponse(
            ok = true,
            inviteUrl = "https://convocados.cabeda.dev/invite/abc",
            channels = InviteChannels(email = false, webPush = false, appPush = false),
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.inviteSuggestion(eventId, "u-new", "Luís")
            advanceUntilIdle()

            assertEquals(
                PendingShareInvite("https://convocados.cabeda.dev/invite/abc", "Luís"),
                expectMostRecentItem().pendingShareInvite,
            )
        }
    }

    @Test
    fun `invite with a notification channel does not offer share`() = runTest {
        coEvery { api.sendInvite(eventId, "u-new", any()) } returns InviteCreateResponse(
            ok = true,
            inviteUrl = "https://convocados.cabeda.dev/invite/abc",
            channels = InviteChannels(email = true, webPush = false, appPush = false),
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.inviteSuggestion(eventId, "u-new", "Luís")
            advanceUntilIdle()

            assertNull(expectMostRecentItem().pendingShareInvite)
        }
    }

    @Test
    fun `share-link invite requests silent delivery and always surfaces share`() = runTest {
        // Even when the invitee HAS channels, the share-a-link flow must stay
        // silent server-side and hand the URL to the inviter.
        coEvery { api.sendInvite(eventId, "u-luis", false) } returns InviteCreateResponse(
            ok = true,
            inviteUrl = "https://convocados.cabeda.dev/invite/xyz",
            channels = InviteChannels(email = true, webPush = true, appPush = true),
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.shareInviteLink(eventId, "u-luis", "Luís")
            advanceUntilIdle()

            coVerify(exactly = 1) { api.sendInvite(eventId, "u-luis", false) }
            assertEquals(
                PendingShareInvite("https://convocados.cabeda.dev/invite/xyz", "Luís"),
                expectMostRecentItem().pendingShareInvite,
            )
        }
    }

    @Test
    fun `share-link invite failure surfaces error`() = runTest {
        coEvery { api.sendInvite(eventId, "u-luis", false) } throws ApiException(409, "This user already has a pending invite.")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.shareInviteLink(eventId, "u-luis", "Luís")
            advanceUntilIdle()

            assertNull(expectMostRecentItem().pendingShareInvite)
            assertEquals("This user already has a pending invite.", expectMostRecentItem().error)
        }
    }

    @Test
    fun `retract invite calls api and surfaces removed notice`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.retractInvite(eventId, "inv-1") } returns OkResponse(true)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.retractInvite(eventId, "inv-1", "Bob")
            advanceUntilIdle()

            coVerify { api.retractInvite(eventId, "inv-1") }
            val last = expectMostRecentItem()
            assertTrue(last.retractingInviteId == null)
            assertEquals("Bob", last.removedInviteName)
        }
    }

    }

    @Test
    fun `load marks loadFailed when refresh fails and nothing is cached`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(null)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.refreshEventDetail(eventId) } returns false

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            val state = expectMostRecentItem()
            assertNull(state.event)
            assertTrue(state.loadFailed)
            assertFalse(state.isStale)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `load keeps cached event visible and flags stale when refresh fails`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.refreshEventDetail(eventId) } returns false

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            val state = expectMostRecentItem()
            // Offline-first: stale cache stays on screen, never a blank page.
            assertEquals(mockEvent, state.event)
            assertTrue(state.isStale)
            assertTrue(!state.loadFailed)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a failed refresh keeps the last successful sync time, so the offline line never lies`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.refreshEventDetail(eventId) } returnsMany listOf(true, false)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            val first = expectMostRecentItem()
            assertNotNull(first.lastSyncedAt)

            // A failed refresh keeps the cached page and reuses the last good time.
            viewModel.refresh(eventId)
            advanceUntilIdle()
            val offline = expectMostRecentItem()
            assertEquals(first.lastSyncedAt, offline.lastSyncedAt)
            assertEquals(mockEvent, offline.event)
            assertTrue(offline.refreshFailed)

            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `retry clears loadFailed and reloads`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(null)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { repository.refreshEventDetail(eventId) } returnsMany listOf(false, true)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertTrue(expectMostRecentItem().loadFailed)

            viewModel.retry(eventId)
            advanceUntilIdle()

            val s = expectMostRecentItem()
            assertTrue(!s.loadFailed)
            assertTrue(!s.loading)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `refresh re-fetches post-game status`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val postGame = PostGameStatus(gameEnded = true, hasScore = true, allPaid = true, allComplete = true)
        coEvery { api.fetchPostGameStatus(eventId) } returns postGame

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.refresh(eventId)
            advanceUntilIdle()
            cancelAndIgnoreRemainingEvents()
        }
        coVerify(exactly = 2) { api.fetchPostGameStatus(eventId) }
    }

    @Test
    fun `load seeds editable past-game payment snapshot from status`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())

        val postGame = PostGameStatus(
            gameEnded = false, // post-reset: next game upcoming
            hasScore = true,
            hasCost = true,
            allPaid = false,
            hasPendingPastPayments = true,
            latestHistoryId = "hist-1",
            paymentsSnapshot = listOf(
                PaymentSnapshotEntry("coutinho", 5.0, "pending"),
                PaymentSnapshotEntry("José Cabeda", 5.0, "paid"),
            ),
        )
        coEvery { api.fetchPostGameStatus(eventId) } returns postGame

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)

        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            val state = expectMostRecentItem()
            // The banner edits the PAST game snapshot, not the live next-game payments.
            assertEquals(2, state.postGamePayments?.size)
            assertEquals("pending", state.postGamePayments?.first { it.playerName == "coutinho" }?.status)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `togglePostGamePayment flips status locally and marks dirty`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchPostGameStatus(eventId) } returns PostGameStatus(
            gameEnded = true, hasScore = true, hasCost = true, allPaid = false,
            latestHistoryId = "hist-1",
            paymentsSnapshot = listOf(PaymentSnapshotEntry("coutinho", 5.0, "pending")),
        )

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()

            viewModel.togglePostGamePayment("coutinho")
            advanceUntilIdle()
            val state = expectMostRecentItem()
            assertEquals("paid", state.postGamePayments?.first()?.status)
            assertTrue(state.postGamePaymentsDirty)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `savePostGamePayments PATCHes history snapshot and clears dirty`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val pending = PostGameStatus(
            gameEnded = true, hasScore = true, hasCost = true, allPaid = false,
            latestHistoryId = "hist-1",
            paymentsSnapshot = listOf(PaymentSnapshotEntry("coutinho", 5.0, "pending")),
        )
        val settled = pending.copy(
            allPaid = true, allComplete = true,
            paymentsSnapshot = listOf(PaymentSnapshotEntry("coutinho", 5.0, "paid")),
        )
        coEvery { api.fetchPostGameStatus(eventId) } returnsMany listOf(pending, settled)
        coEvery { api.updateHistoryPayments(eventId, "hist-1", any()) } returns
            GameHistory(id = "hist-1", dateTime = "2026-06-22T18:00:00Z")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            viewModel.togglePostGamePayment("coutinho")
            viewModel.savePostGamePayments(eventId)
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertEquals(false, state.postGamePaymentsDirty)
            assertEquals(true, state.postGame?.allComplete)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.updateHistoryPayments(eventId, "hist-1", match { it.first().status == "paid" }) }
    }

    @Test
    fun `savePostGamePayments surfaces error on 403 and keeps dirty`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchPostGameStatus(eventId) } returns PostGameStatus(
            gameEnded = true, hasScore = true, hasCost = true, allPaid = false,
            latestHistoryId = "hist-1",
            paymentsSnapshot = listOf(PaymentSnapshotEntry("coutinho", 5.0, "pending")),
        )
        coEvery { api.updateHistoryPayments(eventId, "hist-1", any()) } throws
            ApiException(403, "{\"error\":\"Only the event owner can do this.\"}")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            viewModel.togglePostGamePayment("coutinho")
            viewModel.savePostGamePayments(eventId)
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertTrue(state.postGamePaymentsDirty)
            assertNotNull(state.error)
            assertEquals(false, state.postGameSaving)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `togglePostGameShare settles via the settlement API, not the snapshot`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val pending = PostGameStatus(
            gameEnded = true, hasScore = true, hasCost = true, allPaid = false,
            latestHistoryId = "hist-1",
            gamePayments = listOf(SettlementRow("ep-1", "Rui", 5.0, "pending")),
            gameConfig = PostGamePaymentConfig(gameId = "game-1", mode = "tracked", payerName = "Payer"),
        )
        val settled = pending.copy(
            allPaid = true,
            gamePayments = listOf(SettlementRow("ep-1", "Rui", 5.0, "paid")),
        )
        coEvery { api.fetchPostGameStatus(eventId) } returnsMany listOf(pending, settled)
        coEvery { api.settleShare(eventId, "game-1", "ep-1") } returns OkResponse()

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals("pending", expectMostRecentItem().postGame?.gamePayments?.first()?.status)

            viewModel.togglePostGameShare(eventId, "game-1", "ep-1", "pending")
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertEquals("paid", state.postGame?.gamePayments?.first()?.status)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.settleShare(eventId, "game-1", "ep-1") }
        coVerify(exactly = 0) { api.updateHistoryPayments(any(), any(), any()) }
    }

    @Test
    fun `makeWeekly sets recurrence and reports success`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchPostGameStatus(eventId) } returns
            PostGameStatus(gameEnded = true, hasScore = true, allPaid = true, allComplete = true, isRecurring = false)
        coEvery { api.setRecurrence(eventId, true, "weekly", 1) } returns
            RecurrenceResponse(isRecurring = true, recurrenceRule = "{\"freq\":\"weekly\"}")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(false, expectMostRecentItem().postGame?.isRecurring)

            var reported: Pair<Boolean, String?>? = null
            viewModel.makeWeekly(eventId) { ok, msg -> reported = ok to msg }
            advanceUntilIdle()

            assertEquals(true, expectMostRecentItem().postGame?.isRecurring)
            assertEquals(true to null, reported)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.setRecurrence(eventId, true, "weekly", 1) }
        // The page reads the event again (once on load, once after the change), so the next game shows at once.
        coVerify(exactly = 2) { repository.refreshEventDetail(eventId) }
    }

    @Test
    fun `makeWeekly can leave the failure to the caller instead of raising it twice`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchPostGameStatus(eventId) } returns
            PostGameStatus(gameEnded = true, hasScore = true, allPaid = true, allComplete = true, isRecurring = false)
        coEvery { api.setRecurrence(eventId, true, "weekly", 1) } throws ApiException(403, "Only the event owner can do this.")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()
            var reported: Boolean? = null
            viewModel.makeWeekly(eventId, reportError = false) { ok, _ -> reported = ok }
            advanceUntilIdle()
            assertEquals(false, reported)
            assertEquals(null, viewModel.state.value.error)
            cancelAndIgnoreRemainingEvents()
        }
        // Only the load read: a refusal changes nothing on the page.
        coVerify(exactly = 1) { repository.refreshEventDetail(eventId) }
    }

    @Test
    fun `makeWeekly surfaces an API failure and leaves recurrence off`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchPostGameStatus(eventId) } returns
            PostGameStatus(gameEnded = true, hasScore = true, allPaid = true, allComplete = true, isRecurring = false)
        coEvery { api.setRecurrence(eventId, true, "weekly", 1) } throws ApiException(403, "Only the event owner can do this.")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            var reported: Pair<Boolean, String?>? = null
            viewModel.makeWeekly(eventId) { ok, msg -> reported = ok to msg }
            advanceUntilIdle()

            val state = expectMostRecentItem()
            assertEquals(false, state.postGame?.isRecurring)
            assertEquals(false, reported?.first)
            cancelAndIgnoreRemainingEvents()
        }
    }


    @Test
    fun `renaming a team sends both names and reads the event again`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.updateTeamNames(eventId, "Lions", "Gunas") } returns OkResponse(true)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()
            var reported: Boolean? = null
            viewModel.renameTeam(eventId, 0, "Lions", one = "Ninjas", two = "Gunas") { reported = it }
            advanceUntilIdle()
            assertEquals(true, reported)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.updateTeamNames(eventId, "Lions", "Gunas") }
        coVerify(exactly = 2) { repository.refreshEventDetail(eventId) }
    }

    @Test
    fun `a refused rename says so to the caller and reads the event again`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.updateTeamNames(eventId, "Ninjas", "Tigers") } throws ApiException(403, "Only the event owner can do this.")

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()
            var reported: Boolean? = null
            viewModel.renameTeam(eventId, 1, "Tigers", one = "Ninjas", two = "Gunas") { reported = it }
            advanceUntilIdle()
            assertEquals(false, reported)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify(exactly = 2) { repository.refreshEventDetail(eventId) }
    }

    private fun stakesViewModel(): EventDetailViewModel {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        return EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
    }

    private val preview = StakesPreview(seasonId = "s1", seasonName = "Autumn", roundAvailable = true)

    @Test
    fun `stakes are asked for once after a burst of moves, with the lineups as they ended`() = runTest {
        coEvery { api.fetchStakesPreview(eventId, any(), any()) } returns StakesPreviewResponse(active = true, preview = preview)
        val viewModel = stakesViewModel()
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()
            viewModel.loadStakes(eventId, listOf("Ana"), listOf("Bruno"))
            advanceTimeBy(100)
            viewModel.loadStakes(eventId, listOf("Ana", "Bia"), listOf("Bruno"))
            advanceUntilIdle()
            assertEquals(preview, expectMostRecentItem().stakes)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify(exactly = 1) { api.fetchStakesPreview(eventId, any(), any()) }
        coVerify { api.fetchStakesPreview(eventId, listOf("Ana", "Bia"), listOf("Bruno")) }
    }

    @Test
    fun `an inactive answer or a refusal clears the stakes, offline keeps the last answer`() = runTest {
        val viewModel = stakesViewModel()
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            coEvery { api.fetchStakesPreview(eventId, any(), any()) } returns StakesPreviewResponse(active = true, preview = preview)
            viewModel.loadStakes(eventId, listOf("Ana"), listOf("Bruno"))
            advanceUntilIdle()
            assertEquals(preview, expectMostRecentItem().stakes)

            coEvery { api.fetchStakesPreview(eventId, any(), any()) } throws java.io.IOException("offline")
            viewModel.loadStakes(eventId, listOf("Ana"), listOf("Bruno"))
            advanceUntilIdle()
            assertEquals(preview, viewModel.state.value.stakes)

            coEvery { api.fetchStakesPreview(eventId, any(), any()) } throws ApiException(403, "Only Season participants can view the Stakes Preview.")
            viewModel.loadStakes(eventId, listOf("Ana"), listOf("Bruno"))
            advanceUntilIdle()
            assertNull(viewModel.state.value.stakes)

            coEvery { api.fetchStakesPreview(eventId, any(), any()) } returns StakesPreviewResponse(active = true, preview = preview)
            viewModel.loadStakes(eventId, listOf("Ana"), listOf("Bruno"))
            advanceUntilIdle()
            coEvery { api.fetchStakesPreview(eventId, any(), any()) } returns StakesPreviewResponse(active = false)
            viewModel.loadStakes(eventId, listOf("Ana"), listOf("Bruno"))
            advanceUntilIdle()
            assertNull(viewModel.state.value.stakes)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `no teams means no request and no stakes`() = runTest {
        val viewModel = stakesViewModel()
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()
            viewModel.loadStakes(eventId, emptyList(), emptyList())
            advanceUntilIdle()
            assertNull(viewModel.state.value.stakes)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify(exactly = 0) { api.fetchStakesPreview(any(), any(), any()) }
    }

    private val threePlayers = listOf(Player("p3", "Cris", 0), Player("p1", "Ana", 1), Player("p2", "Bia", 2))

    private fun orderViewModel(): EventDetailViewModel {
        val event = mockEvent.copy(players = threePlayers)
        coEvery { repository.getEventDetail(eventId) } returns flowOf(event)
        coEvery { repository.getPlayers(eventId) } returns flowOf(threePlayers)
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        return EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
    }

    @Test
    fun `resetting the order keeps the old one to take back, for a minute`() = runTest {
        coEvery { api.resetPlayerOrder(eventId) } returns OkResponse(true)
        coEvery { api.reorderPlayers(eventId, any()) } returns OkResponse(true)
        val viewModel = orderViewModel()
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()

            var reported: Boolean? = null
            viewModel.resetPlayerOrder(eventId) { reported = it }
            runCurrent()
            assertEquals(true, reported)
            assertEquals(listOf("p3", "p1", "p2"), viewModel.state.value.resetUndo)

            viewModel.undoResetOrder(eventId)
            advanceUntilIdle()
            assertNull(viewModel.state.value.resetUndo)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.reorderPlayers(eventId, listOf("p3", "p1", "p2")) }
    }

    @Test
    fun `the old order is let go after the undo window`() = runTest {
        coEvery { api.resetPlayerOrder(eventId) } returns OkResponse(true)
        val viewModel = orderViewModel()
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()
            viewModel.resetPlayerOrder(eventId)
            runCurrent()
            assertNotNull(viewModel.state.value.resetUndo)
            advanceUntilIdle()
            assertNull(viewModel.state.value.resetUndo)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a refused reset offers no undo and says so`() = runTest {
        coEvery { api.resetPlayerOrder(eventId) } throws ApiException(403, "Only the event owner can reset player order.")
        val viewModel = orderViewModel()
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            expectMostRecentItem()
            var reported: Boolean? = null
            viewModel.resetPlayerOrder(eventId) { reported = it }
            advanceUntilIdle()
            assertEquals(false, reported)
            assertNull(viewModel.state.value.resetUndo)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `can't make it shows at once and is sent as a no`() = runTest {
        coEvery { api.fetchMyRsvp(eventId) } returns RsvpStatusResponse(null)
        val release = CompletableDeferred<OkResponse>()
        coEvery { api.submitRsvp(eventId, "no") } coAnswers { release.await() }
        val viewModel = orderViewModel()
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertNull(expectMostRecentItem().myRsvp)

            var reported: Boolean? = null
            viewModel.declineRsvp(eventId) { reported = it }
            runCurrent()
            assertEquals("no", viewModel.state.value.myRsvp)
            assertNull(reported)
            release.complete(OkResponse(true))
            advanceUntilIdle()
            assertEquals(true, reported)
            cancelAndIgnoreRemainingEvents()
        }
        coVerify { api.submitRsvp(eventId, "no") }
    }

    @Test
    fun `a refused can't make it puts the old answer back and says so`() = runTest {
        coEvery { api.fetchMyRsvp(eventId) } returns RsvpStatusResponse("maybe")
        coEvery { api.submitRsvp(eventId, "no") } throws ApiException(409, "The game has already started.")
        val viewModel = orderViewModel()
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals("maybe", expectMostRecentItem().myRsvp)
            var reported: Boolean? = null
            viewModel.declineRsvp(eventId) { reported = it }
            advanceUntilIdle()
            assertEquals(false, reported)
            assertEquals("maybe", viewModel.state.value.myRsvp)
            cancelAndIgnoreRemainingEvents()
        }
    }
    @Test
    fun `live score loads and a tap takes the server's new score`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchLiveScore(eventId) } returns LiveScore(1, 0)
        coEvery { api.incrementLiveScore(eventId, "one") } returns LiveScore(2, 0)
        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(LiveScore(1, 0), expectMostRecentItem().liveScore)
            viewModel.incrementLiveScore(eventId, "one")
            advanceUntilIdle()
            assertEquals(LiveScore(2, 0), expectMostRecentItem().liveScore)
            coVerify { api.incrementLiveScore(eventId, "one") }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a remote score change reaches the screen on a score refresh alone`() = runTest {
        // Another phone scored. No local tap and no leave/reopen — just the foreground read.
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchLiveScore(eventId) } returnsMany listOf(LiveScore(1, 0), LiveScore(3, 1))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(LiveScore(1, 0), expectMostRecentItem().liveScore)

            viewModel.refreshLiveScore(eventId)
            advanceUntilIdle()
            assertEquals(LiveScore(3, 1), expectMostRecentItem().liveScore)
            coVerify(exactly = 2) { api.fetchLiveScore(eventId) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a remote score reset reaches the screen on a score refresh alone`() = runTest {
        // A scorer corrected the score back to zero from another device.
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        coEvery { api.fetchLiveScore(eventId) } returnsMany listOf(LiveScore(4, 2), LiveScore(0, 0))

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(LiveScore(4, 2), expectMostRecentItem().liveScore)

            viewModel.refreshLiveScore(eventId)
            advanceUntilIdle()
            assertEquals(LiveScore(0, 0), expectMostRecentItem().liveScore)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a failed score refresh keeps the last score and shows no error`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        var reads = 0
        coEvery { api.fetchLiveScore(eventId) } coAnswers {
            reads++
            if (reads == 1) LiveScore(2, 1) else throw java.io.IOException("offline")
        }

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(LiveScore(2, 1), expectMostRecentItem().liveScore)

            viewModel.refreshLiveScore(eventId)
            advanceUntilIdle()
            // A failed read emits nothing on purpose — assert the flow's current value, not a new item.
            val after = viewModel.state.value
            assertEquals(LiveScore(2, 1), after.liveScore)
            assertNull(after.error)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a score read that began before a local tap lands is dropped`() = runTest {
        // The background read started with the old score, the local tap landed a newer one, and the
        // read's stale answer must not overwrite it when it finally arrives.
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val stalledRead = CompletableDeferred<LiveScore>()
        var reads = 0
        coEvery { api.fetchLiveScore(eventId) } coAnswers {
            reads++
            if (reads == 1) LiveScore(1, 0) else stalledRead.await()
        }
        coEvery { api.incrementLiveScore(eventId, "one") } returns LiveScore(5, 0)

        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(LiveScore(1, 0), expectMostRecentItem().liveScore)

            viewModel.refreshLiveScore(eventId) // starts before the tap, stalls
            runCurrent()
            viewModel.incrementLiveScore(eventId, "one")
            advanceUntilIdle()
            assertEquals(LiveScore(5, 0), expectMostRecentItem().liveScore)

            stalledRead.complete(LiveScore(1, 0)) // pre-tap answer arrives late
            advanceUntilIdle()
            // The stale read is dropped without emitting — assert the flow's current value.
            assertEquals(LiveScore(5, 0), viewModel.state.value.liveScore)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a set tap writes the whole list and adopts the server's derived score`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val sets = listOf(SetScore(6, 4))
        coEvery { api.fetchLiveScore(eventId) } returns LiveScore(0, 0, emptyList())
        coEvery { api.saveLiveScoreSets(eventId, sets) } returns LiveScore(1, 0, sets)
        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.state.test {
            viewModel.load(eventId)
            advanceUntilIdle()
            assertEquals(LiveScore(0, 0, emptyList()), expectMostRecentItem().liveScore)
            viewModel.saveLiveScoreSets(eventId, sets)
            advanceUntilIdle()
            assertEquals(LiveScore(1, 0, sets), expectMostRecentItem().liveScore)
            coVerify { api.saveLiveScoreSets(eventId, sets) }
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `a failed set write reverts to the previous score and shows an error`() = runTest {
        coEvery { repository.getEventDetail(eventId) } returns flowOf(mockEvent)
        coEvery { repository.getPlayers(eventId) } returns flowOf(emptyList())
        coEvery { repository.getHistory(eventId) } returns flowOf(emptyList())
        val previous = LiveScore(0, 0, emptyList())
        coEvery { api.fetchLiveScore(eventId) } returns previous
        coEvery { api.saveLiveScoreSets(eventId, any()) } throws java.io.IOException("offline")
        val viewModel = EventDetailViewModel(repository, api, tokenStore, client, settingsStore)
        viewModel.load(eventId)
        advanceUntilIdle()
        assertEquals(previous, viewModel.state.value.liveScore)
        viewModel.saveLiveScoreSets(eventId, listOf(SetScore(6, 4)))
        advanceUntilIdle()
        assertEquals(previous, viewModel.state.value.liveScore)
        assertNotNull(viewModel.state.value.error)
    }

}
