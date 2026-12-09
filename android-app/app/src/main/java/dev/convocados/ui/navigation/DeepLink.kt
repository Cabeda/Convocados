package dev.convocados.ui.navigation

import android.content.Intent
import android.net.Uri

/**
 * What [AppNavigation] does with a deep link once authentication allows it.
 *
 * [replacesLoginWall] travels with the action so a caller cannot apply it
 * without first leaving Login — a payment link opens outside the nav graph.
 */
sealed interface DeepLinkAction {
    val replacesLoginWall: Boolean

    data class Navigate(
        val route: String,
        override val replacesLoginWall: Boolean,
    ) : DeepLinkAction

    data class OpenWebPaymentDetails(
        val url: String,
        override val replacesLoginWall: Boolean,
    ) : DeepLinkAction
}

/**
 * Deep-link entry point for the Android app.
 *
 * Two consumers share the `Intent` delivered to [MainActivity]:
 *
 * 1. **Navigation deep links** — `convocados://events/<id>`, `https://.../events/<id>`,
 *    `convocados://games`, `convocados://create`. These must be resolved to a
 *    Compose [Route] and navigated to. The flow is:
 *    `MainActivity` → `DeepLink.extract(intent)` → `LaunchedEffect(deepLink, isAuthenticated)`
 *    in [AppNavigation] → `DeepLink.deepLinkToRoute(url)` → `navController.navigate(route)`.
 *
 * 2. **OAuth callback** — `convocados://auth?code=...`. Handled by
 *    `RootViewModel.handleIntent` which exchanges the code for tokens. The URL is
 *    NOT a navigation target — `deepLinkToRoute` returns null for it.
 *
 * The fix from ADR-0012 (Convocados-04z) is that `extract()` now reads
 * `intent.data` (the actual URI of the deep link) **first**, then falls back
 * to the `getStringExtra` paths for backward compat with explicit test/dev
 * injections. Before the fix, only the extras were read, so scheme URLs
 * from push notifications or share buttons were silently dropped.
 */
object DeepLink {

    /** Extra keys that callers (tests, dev shortcuts) can use to inject a deep link. */
    const val EXTRA_DEEP_LINK = "deep_link"
    const val EXTRA_NAVIGATE_TO = "navigate_to"
    const val EXTRA_URL = "url"

    /**
     * Read the deep link from an [Intent]. Returns the URL string (any scheme/host)
     * the caller can hand to [deepLinkToRoute], or `null` if no deep link is present.
     *
     * Priority: extras first (explicit, debug-grade), then `intent.data` (the
     * default for real scheme/web links from notifications/shares). The `url`
     * extra comes last — FCM merges a message's data payload into the launch
     * intent as raw extras when it auto-displays a `notification`-block message,
     * so the server's `url` key lands here verbatim.
     */
    fun extract(intent: Intent?): String? {
        if (intent == null) return null
        intent.getStringExtra(EXTRA_DEEP_LINK)?.let { return it }
        intent.getStringExtra(EXTRA_NAVIGATE_TO)?.let { return it }
        intent.getStringExtra(EXTRA_URL)?.let { return it }
        return intent.data?.toString()
    }

    /** Return an event id when the URL targets an Event Detail deep link. */
    fun eventId(url: String): String? {
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        if (uri.scheme == "convocados" && uri.host == "auth") return null
        val segments = deepLinkPath(uri).trim('/').split('/')
        return segments.getOrNull(1)
            ?.takeIf { segments.firstOrNull() == "event" || segments.firstOrNull() == "events" }
            ?.substringBefore('?')
            ?.takeIf(String::isNotBlank)
    }

    /**
     * Return a user id when the URL targets a Player Profile deep link.
     *
     * The path — not the fragment — carries the id, so
     * `/users/<id>#payment-details` resolves to `<id>` and the fragment selects
     * the card to open (GH #1722).
     */
    fun userId(url: String): String? {
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        if (uri.scheme == "convocados" && uri.host == "auth") return null
        val segments = deepLinkPath(uri).trim('/').split('/')
        return segments.getOrNull(1)
            ?.takeIf { segments.firstOrNull() == "user" || segments.firstOrNull() == "users" }
            ?.takeIf(String::isNotBlank)
    }

    /** True when a Player Profile link points at the payment-details card. */
    fun isPaymentDetailsLink(url: String?): Boolean {
        if (url == null) return false
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        return userId(url) != null && uri.fragment == PAYMENT_DETAILS_FRAGMENT
    }

    /**
     * Absolute web URL for a payment-details link. Android has no payment
     * editor, so the payer nudge opens the web card in a Custom Tab instead of
     * a silent no-op (GH #1722, ADR 0055).
     */
    fun paymentDetailsWebUrl(url: String, serverUrl: String): String? {
        if (!isPaymentDetailsLink(url)) return null
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        if (uri.scheme == "http" || uri.scheme == "https") return url
        val id = userId(url) ?: return null
        val fragment = uri.fragment ?: PAYMENT_DETAILS_FRAGMENT
        return "${serverUrl.trimEnd('/')}/users/$id#$fragment"
    }

    /**
     * Resolve [url] to what [AppNavigation] does once authentication allows it,
     * or null when the URL is not handled (OAuth callback, unknown host).
     * [onLogin] is carried into [DeepLinkAction.replacesLoginWall] so the
     * payment branch is reached only after the Login wall is replaced (#1722).
     */
    fun actionFor(url: String, serverUrl: String, onLogin: Boolean): DeepLinkAction? {
        paymentDetailsWebUrl(url, serverUrl)?.let {
            return DeepLinkAction.OpenWebPaymentDetails(it, replacesLoginWall = onLogin)
        }
        if (eventId(url) != null) {
            // No dashboard on Android — event pushes land on Games, which
            // selects the event from the unchanged deep link.
            return DeepLinkAction.Navigate(Route.Games.route, replacesLoginWall = onLogin)
        }
        val route = deepLinkToRoute(url) ?: return null
        return DeepLinkAction.Navigate(route, replacesLoginWall = onLogin)
    }

    /** Return whether an event deep link requests the payment prompt. */
    fun shouldAutoOpenPayment(url: String): Boolean {
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        return eventId(url) != null && uri.getQueryParameter("action") == "pay"
    }

    /** Return whether an event deep link requests the share sheet. */
    fun shouldAutoOpenShare(url: String): Boolean {
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        return eventId(url) != null && uri.getQueryParameter("action") == "share"
    }

    /** Return whether a pending payment action belongs to the selected event. */
    fun shouldAutoOpenPaymentForEvent(
        pending: Boolean,
        targetEventId: String,
        deepLink: String,
    ): Boolean = pending && eventId(deepLink) == targetEventId

    /** Return whether a pending share action belongs to the selected event. */
    fun shouldAutoOpenShareForEvent(
        pending: Boolean,
        targetEventId: String,
        deepLink: String,
    ): Boolean = pending && eventId(deepLink) == targetEventId

    private fun deepLinkPath(uri: Uri): String = when {
        uri.scheme == "convocados" -> "/" + (uri.host.orEmpty() + uri.path.orEmpty()).removePrefix("/")
        else -> uri.path.orEmpty()
    }

    /** True when [url] is the OAuth callback that completes sign-in. */
    fun isAuthCallback(url: String?): Boolean {
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        return uri.scheme == "convocados" && uri.host == "auth"
    }

    /** True when [url] targets the invite screen. */
    fun isInviteLink(url: String?): Boolean {
        if (url == null) return false
        return deepLinkToRoute(url)?.startsWith(INVITE_ROUTE_PREFIX) == true
    }

    /**
     * Pick the deep link to keep when the activity receives a new intent.
     *
     * Sign-in completes with a `convocados://auth?code=...` intent on the same
     * activity. Overwriting a pending invite with it drops the token before
     * the auth state flips, so the invite must win until it is honored
     * (ADR-0012: the post-auth destination survives login).
     */
    fun nextDeepLink(current: String?, incoming: String?): String? = when {
        incoming == null -> current
        isAuthCallback(incoming) && isInviteLink(current) -> current
        else -> incoming
    }

    private const val INVITE_ROUTE_PREFIX = "invite/"
    private const val PAYMENT_DETAILS_FRAGMENT = "payment-details"

    /**
     * Resolve a deep-link URL to a Compose [Route] path. Returns `null` when the
     * URL is not a navigation target (e.g. the OAuth callback, or an unknown host).
     *
     * Supported inputs:
     * - `convocados://events/<id>` → `event/<id>`
     * - `convocados://events/<id>?action=pay` → `event/<id>?action=pay`
     * - `convocados://events/<id>?action=share` → `event/<id>?action=share`
     * - `https://convocados.cabeda.dev/events/<id>` → `event/<id>`
     * - `http://localhost:4321/events/<id>` → `event/<id>`
     * - `https://convocados.cabeda.dev/users/<id>#payment-details` → `user/<id>`
     * - `convocados://users/<id>` → `user/<id>`
     * - `convocados://games` → `games`
     * - `convocados://create` → `create`
     * - `convocados://auth?code=...` → null (OAuth callback, not a nav target)
     */
    fun deepLinkToRoute(url: String): String? {
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null

        // OAuth callback is never a navigation target
        if (uri.scheme == "convocados" && uri.host == "auth") return null
        val path = deepLinkPath(uri)

        // Event detail: /events/<id> or /event/<id>
        val id = eventId(url)
        if (id != null) {
            val action = uri.getQueryParameter("action")
            // Sub-routes of an event: /events/<id>/payments (and friends) must
            // not collapse onto the event detail screen.
            if (path.trimEnd('/').endsWith("/payments")) {
                return Route.EventPayments.create(id)
            }
            val supportedAction = action?.takeIf { it == "pay" || it == "share" }
            return Route.EventDetail.create(id) + if (supportedAction != null) "?action=$supportedAction" else ""
        }

        // Player profile: /users/<id> or /user/<id>, fragment ignored
        val profileUserId = userId(url)
        if (profileUserId != null) {
            return Route.UserProfile.create(profileUserId)
        }

        // Invite link: /invite/<token> (https or convocados://)
        val inviteMatch = Regex("^/?invite/([^/?]+)").find(path)
        if (inviteMatch != null) {
            val token = inviteMatch.groupValues[1]
            return Route.Invite.create(token)
        }

        // Top-level routes
        return when (path.removePrefix("/")) {
            "games" -> Route.Games.route
            // No dashboard screen on Android — organizer digest notifications land on Games
            "dashboard" -> Route.Games.route
            "create" -> Route.CreateEvent.create()
            "court-watches" -> Route.PublicGames.route
            else -> null
        }
    }

    /**
     * The event route a signed-out link may open directly, or null when the link
     * is not an event page. A guest link is the event itself — not Games, which
     * needs a session — so the page can offer "add just your name" (#2182).
     */
    fun guestEventRoute(deepLink: String?): String? {
        if (deepLink == null) return null
        val id = eventId(deepLink) ?: return null
        val route = deepLinkToRoute(deepLink) ?: return null
        return route.takeIf { it.substringBefore('?') == Route.EventDetail.create(id) }
    }

    /**
     * Where the nav graph starts. Signed-in starts are unchanged (Games, which
     * selects a deep-linked event); a signed-out event link starts on the event
     * page for guest entry, and every other signed-out start is Login.
     */
    fun startRoute(isAuthenticated: Boolean, processingAuth: Boolean, deepLink: String?): String {
        if (processingAuth) return Route.Login.route
        if (isAuthenticated) return Route.Games.route
        return guestEventRoute(deepLink) ?: Route.Login.route
    }
}
