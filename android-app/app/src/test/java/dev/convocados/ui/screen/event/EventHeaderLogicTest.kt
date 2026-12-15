package dev.convocados.ui.screen.event

import dev.convocados.data.api.PayerCandidate
import dev.convocados.data.api.PayerState
import dev.convocados.ui.screen.event.story.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EventHeaderLogicTest {
    private fun input(
        canEdit: Boolean = false, isOwnerless: Boolean = false, isAuthenticated: Boolean = false, ratingsOn: Boolean = true,
        calendarOpen: Boolean = true, showAttendance: Boolean = true, canWatch: Boolean = false, isCancelled: Boolean = false,
        canFollow: Boolean = false, paymentsReachable: Boolean = true, lineupOpen: Boolean = true,
    ) = MenuInput(canEdit, isOwnerless, isAuthenticated, ratingsOn, calendarOpen, showAttendance, canWatch, isCancelled, canFollow, paymentsReachable, lineupOpen)

    private fun ids(i: MenuInput) = menuGroups(i).map { it.id to it.items }

    @Test fun `rows with nowhere to go on this client are left out, and so is a group they empty`() {
        val groups = menuGroups(input(canEdit = true, canWatch = true, isAuthenticated = true))
        val trimmed = groups.without(setOf(MenuItemId.Watch, MenuItemId.Cancel))
        assertFalse(trimmed.flatMap { it.items }.contains(MenuItemId.Watch))
        assertFalse(trimmed.flatMap { it.items }.contains(MenuItemId.Cancel))
        assertTrue(trimmed.flatMap { it.items }.contains(MenuItemId.Settings))
        val onlyCancel = listOf(MenuGroup(MenuGroupId.Manage, listOf(MenuItemId.Cancel)))
        assertTrue(onlyCancel.without(setOf(MenuItemId.Cancel)).isEmpty())
    }

    @Test fun `a place opens a map search, and a link opens itself`() {
        assertEquals("geo:0,0?q=Campo%20da%20Luz%2C%20Lisboa", mapsUri("Campo da Luz, Lisboa"))
        assertEquals("https://maps.app.goo.gl/abc", mapsUri(" https://maps.app.goo.gl/abc "))
    }

    @Test fun `a signed-out viewer gets the calendar and the look-back pages, nothing personal or admin`() {
        assertEquals(
            listOf(
                MenuGroupId.Game to listOf(MenuItemId.Ics, MenuItemId.Gcal),
                MenuGroupId.Back to listOf(MenuItemId.History, MenuItemId.Seasons, MenuItemId.Attendance, MenuItemId.Log, MenuItemId.Payments),
            ),
            ids(input()),
        )
    }

    @Test fun `a signed-in viewer adds My notifications, after Follow`() {
        val you = menuGroups(input(isAuthenticated = true, canFollow = true)).first { it.id == MenuGroupId.You }
        assertEquals(listOf(MenuItemId.Follow, MenuItemId.Notifications), you.items)
        assertEquals(listOf(MenuItemId.Follow), menuGroups(input(canFollow = true)).first { it.id == MenuGroupId.You }.items)
    }

    @Test fun `an organizer manages edit, lineup, settings, then cancel last`() {
        val manage = menuGroups(input(canEdit = true)).first { it.id == MenuGroupId.Manage }
        assertEquals(listOf(MenuItemId.Edit, MenuItemId.Lineup, MenuItemId.Settings, MenuItemId.Cancel), manage.items)
    }

    @Test fun `a cancelled game cannot be cancelled again`() {
        val manage = menuGroups(input(canEdit = true, isCancelled = true)).first { it.id == MenuGroupId.Manage }
        assertFalse(MenuItemId.Cancel in manage.items)
    }

    @Test fun `lineup goes once the game has ended`() {
        assertFalse(MenuItemId.Lineup in menuGroups(input(canEdit = true, lineupOpen = false)).flatMap { it.items })
        assertTrue(MenuItemId.Lineup in menuGroups(input(canEdit = true, lineupOpen = true)).flatMap { it.items })
    }

    @Test fun `payments is left out where it would lead nowhere`() =
        assertFalse(menuGroups(input(paymentsReachable = false)).flatMap { it.items }.contains(MenuItemId.Payments))

    @Test fun `ratings is for organizers of owned events with ratings on`() {
        fun has(i: MenuInput) = MenuItemId.Ratings in menuGroups(i).flatMap { it.items }
        assertTrue(has(input(canEdit = true)))
        assertFalse(has(input(canEdit = true, isOwnerless = true)))
        assertFalse(has(input(canEdit = true, ratingsOn = false)))
        assertFalse(has(input(canEdit = false)))
    }

    @Test fun `calendar rows go once the game is over and attendance needs something to look at`() {
        val flat = menuGroups(input(calendarOpen = false, showAttendance = false)).flatMap { it.items }
        assertFalse(MenuItemId.Ics in flat)
        assertFalse(MenuItemId.Gcal in flat)
        assertFalse(MenuItemId.Attendance in flat)
    }

    @Test fun `watch score only when it can be used`() {
        assertTrue(MenuItemId.Watch in menuGroups(input(canWatch = true)).flatMap { it.items })
        assertFalse(MenuItemId.Watch in menuGroups(input(canWatch = false)).flatMap { it.items })
    }

    @Test fun `an empty group is dropped, not shown empty`() {
        val groups = menuGroups(input(calendarOpen = false)).map { it.id }
        assertFalse(MenuGroupId.Game in groups)
        assertFalse(MenuGroupId.You in groups)
        assertFalse(MenuGroupId.Manage in groups)
    }

    // ── canViewPrice ──────────────────────────────────────────────────────────
    @Test fun `the price is for the organizer, a participant and the link-is-the-key game nobody owns`() {
        assertTrue(canViewPrice(canEdit = true, isParticipant = false, isOwnerless = false, isPublic = true))
        assertTrue(canViewPrice(canEdit = false, isParticipant = true, isOwnerless = false, isPublic = true))
        assertTrue(canViewPrice(canEdit = false, isParticipant = false, isOwnerless = true, isPublic = false))
    }

    @Test fun `a bystander never sees the price`() {
        assertFalse(canViewPrice(canEdit = false, isParticipant = false, isOwnerless = false, isPublic = false))
        assertFalse(canViewPrice(canEdit = false, isParticipant = false, isOwnerless = true, isPublic = true))
    }

    // ── canEditEvent ──────────────────────────────────────────────────────────
    @Test fun `the organizer manages the event and so does anyone signed in on an ownerless unlisted one`() {
        assertTrue(canEditEvent(isAuthenticated = true, isOwner = true, isAdmin = false, isOwnerless = false, isPublic = true))
        assertTrue(canEditEvent(isAuthenticated = true, isOwner = false, isAdmin = true, isOwnerless = false, isPublic = true))
        assertTrue(canEditEvent(isAuthenticated = true, isOwner = false, isAdmin = false, isOwnerless = true, isPublic = false))
    }

    @Test fun `a signed-out guest never gets the organizer controls, even where the link is the key`() {
        // Every mutation is refused by the server for a guest, so the controls would be taps that can only fail.
        assertFalse(canEditEvent(isAuthenticated = false, isOwner = false, isAdmin = false, isOwnerless = true, isPublic = false))
        assertFalse(canEditEvent(isAuthenticated = false, isOwner = false, isAdmin = false, isOwnerless = true, isPublic = true))
    }

    @Test fun `an ownerless public event is read-only even for a signed-in viewer`() {
        // The web's `ownerlessOpen = isOwnerless && !isPublic`: a discoverable Open Pickup is read-only until adopted.
        assertFalse(canEditEvent(isAuthenticated = true, isOwner = false, isAdmin = false, isOwnerless = true, isPublic = true))
        assertFalse(canEditEvent(isAuthenticated = true, isOwner = false, isAdmin = false, isOwnerless = false, isPublic = true))
    }

    // ── showsGuestEntry ───────────────────────────────────────────────────────
    @Test fun `the guest entry is for a viewer with no session, not for a member whose profile fetch failed`() {
        // The old rule gated on a missing profile: a member offline or hitting a 5xx kept `user == null` and was
        // handed an entry whose only write is an unlinked row under a typed name — which the server rejects as a
        // duplicate of their own row, or leaves the organizer to reconcile.
        assertFalse(showsGuestEntry(hasProfile = false, hasSession = true))
        assertFalse(showsGuestEntry(hasProfile = true, hasSession = true))
        assertFalse(showsGuestEntry(hasProfile = true, hasSession = false))
        assertTrue(showsGuestEntry(hasProfile = false, hasSession = false))
    }

    // ── showsGuestAdd ─────────────────────────────────────────────────────────
    @Test fun `the guest add is offered once, until this device's name is on the roster`() {
        // A second submit is the natural next tap once the panel stayed open after a successful add; the server
        // answers it with 409 ALREADY_IN_ROSTER. The web hides "Or add just your name" the same way (`anonName`).
        assertTrue(showsGuestAdd(hasProfile = false, hasSession = false, addedHereOnRoster = false))
        assertFalse(showsGuestAdd(hasProfile = false, hasSession = false, addedHereOnRoster = true))
        assertFalse(showsGuestAdd(hasProfile = false, hasSession = true, addedHereOnRoster = false))
    }

    // ── venueParts ────────────────────────────────────────────────────────────
    @Test fun `the first comma part is the venue and the rest the address`() {
        assertEquals(VenueParts("Campo da Luz", "Lisboa"), venueParts("Campo da Luz, Lisboa"))
        assertEquals(VenueParts("A", "B, C"), venueParts("A, B, C"))
    }

    @Test fun `no comma or nothing after it leaves no address`() {
        assertEquals(VenueParts("Campo", null), venueParts("Campo"))
        assertNull(venueParts("Campo,  ").address)
        assertEquals(VenueParts(",x", null), venueParts(",x"))
    }

    @Test fun `a link is its host`() = assertEquals(VenueParts("maps.app.goo.gl", null), venueParts("https://www.maps.app.goo.gl/abc"))

    // ── whoCollectsLine ───────────────────────────────────────────────────────
    private val candidates = listOf(PayerCandidate("ep1", "Ana"), PayerCandidate("ep2", "Bruno"))

    private fun payer(
        mode: String = "tracked", hasCost: Boolean = true, name: String? = "Maria", isPayer: Boolean = false,
        roster: Boolean = true, vacant: Boolean = false, url: String? = null, details: Boolean? = true,
        canManage: Boolean = false, candidates: List<PayerCandidate> = emptyList(),
    ) = PayerState(
        gameId = "g", mode = mode, hasCost = hasCost, payerName = name, isPayer = isPayer, isRosterPlayer = roster,
        payerDetailsUrl = url, payerHasDetails = details, vacant = vacant, canManage = canManage, candidates = candidates,
    )

    private fun shown(state: PayerState?) = whoCollectsLine(state) as WhoCollectsLine.Shown

    @Test fun `nothing to say without a price, with untracked payments, or while unknown`() {
        assertEquals(WhoCollectsLine.Hidden, whoCollectsLine(null))
        assertEquals(WhoCollectsLine.Hidden, whoCollectsLine(payer(hasCost = false)))
        assertEquals(WhoCollectsLine.Hidden, whoCollectsLine(payer(mode = "untracked")))
    }

    @Test fun `a roster player may take over from someone else`() {
        val s = shown(payer())
        assertEquals("Maria", s.collector)
        assertTrue(s.canTakeOver); assertFalse(s.canClaim); assertFalse(s.mine)
    }

    @Test fun `an open role is claimed with I'll collect`() {
        val s = shown(payer(vacant = true, name = null))
        assertNull(s.collector)
        assertTrue(s.canClaim); assertFalse(s.canTakeOver)
    }

    @Test fun `a stood-down role is open even if a name lingers`() {
        val s = shown(payer(vacant = true, name = "Maria"))
        assertNull(s.collector)
        assertTrue(s.canClaim)
    }

    @Test fun `the collector can stand down and is told when they share no way to be paid`() {
        val s = shown(payer(isPayer = true, url = "/profile", details = false))
        assertTrue(s.mine); assertTrue(s.needsDetails)
        assertFalse(s.canClaim); assertFalse(s.canTakeOver)
        assertFalse(shown(payer(isPayer = true, url = "/profile", details = true)).needsDetails)
    }

    @Test fun `everyone else is told plainly when the collector shares nothing`() {
        assertTrue(shown(payer(details = false)).noDetails)
        assertFalse(shown(payer(details = null)).noDetails)
    }

    @Test fun `only a manager the server named may name someone else, and only with somebody to pick`() {
        val s = shown(payer(canManage = true, candidates = candidates))
        assertTrue(s.canChoose)
        assertEquals(candidates, s.candidates)
        // A roster player is never offered the picker, candidates in hand or not.
        assertFalse(shown(payer(canManage = false, candidates = candidates)).canChoose)
        // A manager with an empty roster has nobody to name.
        assertFalse(shown(payer(canManage = true, candidates = emptyList())).canChoose)
        // The vacant role is pickable too, not only a sitting collector.
        assertTrue(shown(payer(vacant = true, name = null, canManage = true, candidates = candidates)).canChoose)
    }

    @Test fun `a bystander off the roster has no action`() {
        val s = shown(payer(roster = false))
        assertFalse(s.canClaim); assertFalse(s.canTakeOver); assertFalse(s.mine)
    }
}
