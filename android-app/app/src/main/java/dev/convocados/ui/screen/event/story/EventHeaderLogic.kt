package dev.convocados.ui.screen.event.story

import java.net.URI

/**
 * What the overflow sheet on the event page offers, as data: one list per group, in reading order.
 * A 1:1 port of `menuGroups` in `src/lib/eventHeader.ts`, pure so every visibility rule is a unit test.
 */
enum class MenuItemId {
    Ics, Gcal, Cancel,
    History, Seasons, Attendance, Log, Ratings, Payments, Watch,
    Notifications, Lineup, Settings, Follow, Edit,
}

enum class MenuGroupId { Game, Back, You, Manage }

data class MenuGroup(val id: MenuGroupId, val items: List<MenuItemId>)

data class MenuInput(
    /** Owner or event admin. */
    val canEdit: Boolean,
    val isOwnerless: Boolean,
    val isAuthenticated: Boolean,
    /** Skill ratings are enabled for this event. */
    val ratingsOn: Boolean,
    /** The game has not ended yet, so a calendar entry still makes sense. */
    val calendarOpen: Boolean,
    /** The game is over or repeats, so there is attendance to look at. */
    val showAttendance: Boolean,
    /** Teams are drawn: the watch scorer can start. */
    val canWatch: Boolean,
    val isCancelled: Boolean,
    /** Follow is offered (not on a cancelled game). It is in the sheet as well as the title row. */
    val canFollow: Boolean = false,
    /** The payments page would show something to this viewer. */
    val paymentsReachable: Boolean,
    /** The lineup can still be managed: false once the game has ended, when corrections move to the history editor. */
    val lineupOpen: Boolean = true,
)

fun menuGroups(i: MenuInput): List<MenuGroup> {
    val game = if (i.calendarOpen) listOf(MenuItemId.Ics, MenuItemId.Gcal) else emptyList()
    val back = buildList {
        add(MenuItemId.History); add(MenuItemId.Seasons)
        if (i.showAttendance) add(MenuItemId.Attendance)
        add(MenuItemId.Log)
        if (i.canEdit && !i.isOwnerless && i.ratingsOn) add(MenuItemId.Ratings)
        if (i.paymentsReachable) add(MenuItemId.Payments)
        if (i.canWatch) add(MenuItemId.Watch)
    }
    val you = buildList {
        if (i.canFollow) add(MenuItemId.Follow)
        if (i.isAuthenticated) add(MenuItemId.Notifications)
    }
    // Cancel game is the destructive row: last, away from the calendar rows it used to sit beside.
    val manage = if (i.canEdit) buildList {
        add(MenuItemId.Edit); if (i.lineupOpen) add(MenuItemId.Lineup); add(MenuItemId.Settings)
        if (!i.isCancelled) add(MenuItemId.Cancel)
    } else emptyList()
    return listOf(
        MenuGroup(MenuGroupId.Game, game), MenuGroup(MenuGroupId.Back, back),
        MenuGroup(MenuGroupId.You, you), MenuGroup(MenuGroupId.Manage, manage),
    ).filter { it.items.isNotEmpty() }
}

/**
 * Who may manage the event on this client: the owner or an event admin, or anyone signed in on an ownerless unlisted
 * event (the share link is the capability — the web's `ownerlessOpen`). A signed-out viewer never may: the server
 * refuses every such mutation, so those controls would be taps that can only fail (#2182).
 */
fun canEditEvent(
    isAuthenticated: Boolean,
    isOwner: Boolean,
    isAdmin: Boolean,
    isOwnerless: Boolean,
    isPublic: Boolean,
): Boolean = isAuthenticated && (isOwner || isAdmin || (isOwnerless && !isPublic))

/**
 * Whether the quiet guest entry belongs on screen: a viewer with no session at all. A member whose profile call failed
 * still has a session, and must join as themselves rather than post an unlinked row under a typed name (#2182).
 */
fun showsGuestEntry(hasProfile: Boolean, hasSession: Boolean): Boolean = !hasProfile && !hasSession

/**
 * Whether the quiet signed-out add is still offered. Once the name this device added is on the roster the entry is
 * done: the web hides "Or add just your name" the same way (`anonName` in NextGame.tsx), so a tap the page left open
 * after a successful add cannot become a 409 ALREADY_IN_ROSTER the guest did not mean to make.
 */
fun showsGuestAdd(hasProfile: Boolean, hasSession: Boolean, addedHereOnRoster: Boolean): Boolean =
    showsGuestEntry(hasProfile, hasSession) && !addedHereOnRoster

/** Who may ask the server for the price: the same people it will answer (`canReadEventFinances`). */
fun canViewPrice(canEdit: Boolean, isParticipant: Boolean, isOwnerless: Boolean, isPublic: Boolean): Boolean =
    canEdit || isParticipant || (isOwnerless && !isPublic)

/** The venue and the address of a free-text location: "Campo da Luz, Lisboa" is "Campo da Luz" over "Lisboa". */
data class VenueParts(val venue: String, val address: String?)

fun venueParts(location: String): VenueParts {
    val text = location.trim()
    if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(text)) {
        val host = runCatching { URI(text).host }.getOrNull()
        if (!host.isNullOrBlank()) return VenueParts(host.removePrefix("www."), null)
    }
    val comma = text.indexOf(',')
    if (comma <= 0) return VenueParts(text, null)
    val rest = text.substring(comma + 1).trim()
    return VenueParts(text.substring(0, comma).trim(), rest.ifEmpty { null })
}

/**
 * The groups without the rows this client has nowhere to send the viewer to (the web's watch scorer, say), and
 * without a group that this leaves empty. A row is left out rather than shown as a dead end.
 */
fun List<MenuGroup>.without(hidden: Set<MenuItemId>): List<MenuGroup> =
    map { g -> g.copy(items = g.items.filterNot { it in hidden }) }.filter { it.items.isNotEmpty() }

/** The maps link a place opens: the address itself when it is one, else a map search for it. */
fun mapsUri(location: String): String =
    if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(location.trim())) location.trim()
    else "geo:0,0?q=" + java.net.URLEncoder.encode(location.trim(), "UTF-8").replace("+", "%20")
