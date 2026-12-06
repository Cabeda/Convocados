package dev.convocados.ui.navigation

sealed class Route(val route: String) {
    data object Login : Route("login")
    data object Games : Route("games")
    data object Stats : Route("stats")
    data object Profile : Route("profile")
    data class CreateEvent(val quick: Boolean = false) : Route("create?quick={quick}") {
        companion object {
            const val PATTERN = "create?quick={quick}"
            /** Same destination, two densities — quick-add never gets a screen of its own (#1171). */
            fun create(quick: Boolean = false): String = "create?quick=$quick"
        }
    }
    data object PublicGames : Route("public-games")
    data object NotificationPrefs : Route("notification-prefs")
    data class MapPicker(val lat: Double? = null, val lng: Double? = null) : Route("map-picker?lat={lat}&lng={lng}") {
        companion object {
            /**
             * Open the map centred on the currently-selected location when there
             * is one, so "Pick on map" starts where the user already pointed
             * instead of the default city.
             */
            fun create(lat: Double?, lng: Double?): String =
                if (lat != null && lng != null) "map-picker?lat=$lat&lng=$lng" else "map-picker"
        }
    }
    data class EventDetail(val id: String = "{eventId}") : Route("event/{eventId}") {
        companion object { fun create(id: String) = "event/$id" }
    }
    data class EventSettings(val id: String = "{eventId}") : Route("event/{eventId}/settings") {
        companion object { fun create(id: String) = "event/$id/settings" }
    }
    data class EventRankings(val id: String = "{eventId}") : Route("event/{eventId}/rankings") {
        companion object { fun create(id: String) = "event/$id/rankings" }
    }
    data class EventSeasons(val id: String = "{eventId}") : Route("event/{eventId}/seasons") {
        companion object { fun create(id: String) = "event/$id/seasons" }
    }
    data class SeasonDetail(val eventId: String = "{eventId}", val seasonId: String = "{seasonId}") : Route("event/{eventId}/seasons/{seasonId}") {
        companion object { fun create(eventId: String, seasonId: String) = "event/$eventId/seasons/$seasonId" }
    }
    data class EventPayments(val id: String = "{eventId}") : Route("event/{eventId}/payments") {
        companion object { fun create(id: String) = "event/$id/payments" }
    }
    data class EventAttendance(val id: String = "{eventId}") : Route("event/{eventId}/attendance") {
        companion object { fun create(id: String) = "event/$id/attendance" }
    }
    data class EventLog(val id: String = "{eventId}") : Route("event/{eventId}/log") {
        companion object { fun create(id: String) = "event/$id/log" }
    }
    data class UserProfile(val id: String = "{userId}") : Route("user/{userId}") {
        companion object { fun create(id: String) = "user/$id" }
    }
    data class HistoryDetail(val eventId: String = "{eventId}", val historyId: String = "{historyId}") : Route("event/{eventId}/history/{historyId}") {
        companion object { fun create(eventId: String, historyId: String) = "event/$eventId/history/$historyId" }
    }
    data class EventHistory(val id: String = "{eventId}") : Route("event/{eventId}/history") {
        companion object { fun create(id: String) = "event/$id/history" }
    }
    data class Invite(val token: String = "{token}") : Route("invite/{token}") {
        companion object { fun create(token: String) = "invite/$token" }
    }
}

/** #1171 post-create: quick opens the share sheet; both replace the create entry. */
data class PostCreateTarget(val route: String, val popUpTo: String, val inclusive: Boolean)
fun postCreateTarget(eventId: String, quick: Boolean) = PostCreateTarget(
    route = Route.EventDetail.create(eventId) + if (quick) "?action=share" else "",
    popUpTo = Route.CreateEvent.PATTERN,
    inclusive = true,
)
