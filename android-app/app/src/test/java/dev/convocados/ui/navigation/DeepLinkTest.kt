package dev.convocados.ui.navigation

import android.content.Intent
import android.net.Uri
import io.mockk.every
import io.mockk.mockk
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Regression tests for the deep-link round-trip (ADR-0012, Convocados-04z).
 *
 * Before the fix, `MainActivity.extractDeepLink` only checked `intent.getStringExtra`,
 * so a `convocados://events/<id>` link from a push notification or share button never
 * reached the navigation layer — the user landed on Login or Games, never on the event.
 *
 * The fix reads `intent.data` first, then falls back to the extras for backward compat
 * with explicit test/dev injections.
 *
 * Robolectric is required because [DeepLink] uses [Uri.parse] to normalize the URL.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class DeepLinkTest {

    @Test
    fun `convocados scheme event URL is resolved from intent dot data`() {
        val intent = mockk<Intent>()
        every { intent.data } returns Uri.parse("convocados://events/evt-abc")
        every { intent.getStringExtra(any()) } returns null

        assertEquals("convocados://events/evt-abc", DeepLink.extract(intent))
    }

    @Test
    fun `https web event URL is resolved from intent dot data`() {
        val intent = mockk<Intent>()
        every { intent.data } returns Uri.parse("https://convocados.cabeda.dev/events/evt-abc")
        every { intent.getStringExtra(any()) } returns null

        assertEquals("https://convocados.cabeda.dev/events/evt-abc", DeepLink.extract(intent))
    }

    @Test
    fun `convocados scheme with port for local dev is resolved`() {
        val intent = mockk<Intent>()
        every { intent.data } returns Uri.parse("http://localhost:4321/events/evt-abc")
        every { intent.getStringExtra(any()) } returns null

        assertEquals("http://localhost:4321/events/evt-abc", DeepLink.extract(intent))
    }

    @Test
    fun `getStringExtra deep_link takes priority over intent dot data (backward compat)`() {
        val intent = mockk<Intent>()
        every { intent.data } returns Uri.parse("convocados://events/from-data")
        every { intent.getStringExtra("deep_link") } returns "https://example.com/from-extras"
        every { intent.getStringExtra("navigate_to") } returns null

        // Extras win — they represent an explicit, debug-grade override
        assertEquals("https://example.com/from-extras", DeepLink.extract(intent))
    }

    @Test
    fun `getStringExtra navigate_to is used as fallback when no deep_link extra`() {
        val intent = mockk<Intent>()
        every { intent.data } returns null
        every { intent.getStringExtra("deep_link") } returns null
        every { intent.getStringExtra("navigate_to") } returns "https://example.com/from-navigate"

        assertEquals("https://example.com/from-navigate", DeepLink.extract(intent))
    }

    @Test
    fun `getStringExtra url is used as last-resort fallback (FCM data extras)`() {
        // When an FCM message carries a `notification` block, Firebase auto-displays it
        // and merges the data payload into the launch intent as raw extras — the key
        // is the server's data map key ("url"), not our "deep_link" convention.
        val intent = mockk<Intent>()
        every { intent.data } returns null
        every { intent.getStringExtra("deep_link") } returns null
        every { intent.getStringExtra("navigate_to") } returns null
        every { intent.getStringExtra("url") } returns "/events/evt-fcm"

        assertEquals("/events/evt-fcm", DeepLink.extract(intent))
    }

    @Test
    fun `null intent returns null without throwing`() {
        assertNull(DeepLink.extract(null))
    }

    @Test
    fun `intent with no data and no extras returns null`() {
        val intent = mockk<Intent>()
        every { intent.data } returns null
        every { intent.getStringExtra(any()) } returns null

        assertNull(DeepLink.extract(intent))
    }

    @Test
    fun `OAuth callback URI is still extractable (consumed by RootViewModel separately)`() {
        // The OAuth callback (convocados://auth?code=...) is handled by RootViewModel.handleIntent
        // which exchanges the code for tokens. It is NOT a navigation deep link. We still want
        // extract() to return it so the AppNavigation effect doesn't navigate to "auth" by mistake
        // — the LaunchedEffect in AppNavigation will filter it via deepLinkToRoute.
        val intent = mockk<Intent>()
        every { intent.data } returns Uri.parse("convocados://auth?code=mcode_xxx")
        every { intent.getStringExtra(any()) } returns null

        assertEquals("convocados://auth?code=mcode_xxx", DeepLink.extract(intent))
    }

    // ── deepLinkToRoute resolution ───────────────────────────────────────────

    @Test
    fun `deepLinkToRoute resolves convocados events url to EventDetail route`() {
        val route = DeepLink.deepLinkToRoute("convocados://events/evt-abc")
        assertEquals("event/evt-abc", route)
    }

    @Test
    fun `deepLinkToRoute resolves https eventos url to EventDetail route`() {
        val route = DeepLink.deepLinkToRoute("https://convocados.cabeda.dev/events/evt-abc")
        assertEquals("event/evt-abc", route)
    }

    @Test
    fun `deepLinkToRoute preserves action=pay query param`() {
        val route = DeepLink.deepLinkToRoute("convocados://events/evt-abc?action=pay")
        assertEquals("event/evt-abc?action=pay", route)
    }

    @Test
    fun `deepLinkToRoute preserves action=share query param`() {
        val route = DeepLink.deepLinkToRoute("convocados://events/evt-abc?action=share")
        assertEquals("event/evt-abc?action=share", route)
    }

    @Test
    fun `deepLinkToRoute returns null for OAuth callback (auth is not a navigation target)`() {
        val route = DeepLink.deepLinkToRoute("convocados://auth?code=mcode_xxx")
        assertNull(route)
    }

    @Test
    fun `deepLinkToRoute resolves games`() {
        val route = DeepLink.deepLinkToRoute("convocados://games")
        assertEquals("games", route)
    }

    @Test
    fun `deepLinkToRoute resolves create`() {
        val route = DeepLink.deepLinkToRoute("convocados://create")
        assertEquals("create?quick=false", route)
    }

    @Test
    fun `deepLinkToRoute resolves court watches url`() {
        // Server sends absolute APP_URL/court-watches from the court-watch cron
        assertEquals(
            "public-games",
            DeepLink.deepLinkToRoute("https://convocados.cabeda.dev/court-watches"),
        )
    }

    @Test
    fun `deepLinkToRoute resolves convocados court watches url`() {
        val route = DeepLink.deepLinkToRoute("convocados://court-watches")
        assertEquals("public-games", route)
    }

    @Test
    fun `deepLinkToRoute maps organizer dashboard url to games`() {
        // No dashboard screen on Android — organizer digest notifications land on Games
        assertEquals("games", DeepLink.deepLinkToRoute("/dashboard"))
    }

    @Test
    fun `deepLinkToRoute does not treat similarly named actions as payment`() {
        assertEquals(
            "event/evt-abc",
            DeepLink.deepLinkToRoute("convocados://events/evt-abc?action=payroll"),
        )
    }

    // ── payer nudge lands on the payment-details card (GH #1722) ─────────────

    @Test
    fun `deepLinkToRoute resolves a user profile url over https and the scheme`() {
        assertEquals(
            "user/user-abc",
            DeepLink.deepLinkToRoute("https://convocados.cabeda.dev/users/user-abc"),
        )
        assertEquals("user/user-abc", DeepLink.deepLinkToRoute("convocados://users/user-abc"))
    }

    @Test
    fun `deepLinkToRoute ignores the payment-details fragment when reading the user id`() {
        assertEquals(
            "user/user-abc",
            DeepLink.deepLinkToRoute("https://convocados.cabeda.dev/users/user-abc#payment-details"),
        )
        assertEquals(
            "user/user-abc",
            DeepLink.deepLinkToRoute("/users/user-abc#payment-details"),
        )
    }

    @Test
    fun `user id parsing does not swallow invites, events or the oauth callback`() {
        assertNull(DeepLink.userId("convocados://invite/tok-123"))
        assertNull(DeepLink.userId("convocados://events/evt-abc"))
        assertNull(DeepLink.userId("convocados://auth?code=abc"))
    }

    @Test
    fun `payment details links are recognized so the tap opens the web card`() {
        assertTrue(DeepLink.isPaymentDetailsLink("/users/user-abc#payment-details"))
        assertTrue(
            DeepLink.isPaymentDetailsLink("https://convocados.cabeda.dev/users/user-abc#payment-details"),
        )
        assertTrue(DeepLink.isPaymentDetailsLink("convocados://users/user-abc#payment-details"))
        assertFalse(DeepLink.isPaymentDetailsLink("/users/user-abc"))
        assertFalse(DeepLink.isPaymentDetailsLink("convocados://events/evt-abc#payment-details"))
    }

    @Test
    fun `payment details link becomes an absolute Custom Tab url on the configured server`() {
        assertEquals(
            "https://staging.example/users/user-abc#payment-details",
            DeepLink.paymentDetailsWebUrl(
                "/users/user-abc#payment-details",
                "https://staging.example/",
            ),
        )
        assertEquals(
            "https://convocados.cabeda.dev/users/user-abc#payment-details",
            DeepLink.paymentDetailsWebUrl(
                "https://convocados.cabeda.dev/users/user-abc#payment-details",
                "https://staging.example",
            ),
        )
        assertEquals(
            "https://staging.example/users/user-abc#payment-details",
            DeepLink.paymentDetailsWebUrl(
                "convocados://users/user-abc#payment-details",
                "https://staging.example",
            ),
        )
        assertNull(DeepLink.paymentDetailsWebUrl("/users/user-abc", "https://staging.example"))
    }

    // A signed-out payer who signs in from the nudge must not stay on Login (#1722).
    @Test
    fun `payment details deep link replaces the login wall before opening the card`() {
        assertEquals(
            DeepLinkAction.OpenWebPaymentDetails(
                "https://staging.example/users/user-abc#payment-details",
                replacesLoginWall = true,
            ),
            DeepLink.actionFor(
                "/users/user-abc#payment-details",
                serverUrl = "https://staging.example",
                onLogin = true,
            ),
        )
    }

    @Test
    fun `payment details deep link opened while signed in does not reset navigation`() {
        assertEquals(
            DeepLinkAction.OpenWebPaymentDetails(
                "https://convocados.cabeda.dev/users/user-abc#payment-details",
                replacesLoginWall = false,
            ),
            DeepLink.actionFor(
                "https://convocados.cabeda.dev/users/user-abc#payment-details",
                serverUrl = "https://convocados.cabeda.dev",
                onLogin = false,
            ),
        )
    }

    @Test
    fun `profile and event links keep their post-auth destination`() {
        assertEquals(
            DeepLinkAction.Navigate("user/user-abc", replacesLoginWall = true),
            DeepLink.actionFor("/users/user-abc", "https://staging.example", onLogin = true),
        )
        assertEquals(
            DeepLinkAction.Navigate("games", replacesLoginWall = false),
            DeepLink.actionFor("convocados://events/evt-abc", "https://staging.example", onLogin = false),
        )
    }

    @Test
    fun `unhandled links have no post-auth action`() {
        assertNull(DeepLink.actionFor("convocados://auth?code=abc", "https://staging.example", onLogin = true))
        assertNull(
            DeepLink.actionFor(
                "https://convocados.cabeda.dev/unknown",
                "https://staging.example",
                onLogin = true,
            ),
        )
    }

    // ── invite link survives sign-in ─────────────────────────────────────────

    @Test
    fun `invite link is recognized over https and the convocados scheme`() {
        assertTrue(DeepLink.isInviteLink("https://convocados.cabeda.dev/invite/tok-123"))
        assertTrue(DeepLink.isInviteLink("convocados://invite/tok-123"))
        assertTrue(DeepLink.isInviteLink("/invite/tok-123"))
        assertFalse(DeepLink.isInviteLink("https://convocados.cabeda.dev/events/evt-1"))
        assertFalse(DeepLink.isInviteLink("convocados://auth?code=abc"))
        assertFalse(DeepLink.isInviteLink(null))
    }

    @Test
    fun `pending invite survives the OAuth callback that completes sign-in`() {
        val invite = "https://convocados.cabeda.dev/invite/tok-123"

        val pending = DeepLink.nextDeepLink(invite, null)
        val afterCallback = DeepLink.nextDeepLink(pending, "convocados://auth?code=abc")

        assertEquals(invite, afterCallback)
    }

    @Test
    fun `signed-out invite deep link resolves to the invite route after sign-in`() {
        // Regression: AppNavigation's deep-link effect used to drop the link
        // while signed out. The link must still be there when auth flips.
        val invite = "https://convocados.cabeda.dev/invite/tok-123"
        val afterSignIn = DeepLink.nextDeepLink(invite, "convocados://auth?code=abc")

        assertEquals("invite/tok-123", DeepLink.deepLinkToRoute(afterSignIn!!))
    }

    @Test
    fun `a later non-auth link replaces the pending deep link`() {
        val invite = "https://convocados.cabeda.dev/invite/tok-123"
        val event = "https://convocados.cabeda.dev/events/evt-1"

        assertEquals(event, DeepLink.nextDeepLink(invite, event))
    }

    @Test
    fun `auth callback is kept when nothing else is pending`() {
        assertEquals(
            "convocados://auth?code=abc",
            DeepLink.nextDeepLink(null, "convocados://auth?code=abc"),
        )
    }

    // ── signed-out start destination (#2182) ─────────────────────────────────

    @Test
    fun `a signed-out event link starts on the event page for guest entry`() {
        assertEquals(
            "event/evt-abc",
            DeepLink.startRoute(
                isAuthenticated = false,
                processingAuth = false,
                deepLink = "https://convocados.cabeda.dev/events/evt-abc",
            ),
        )
        assertEquals(
            "event/evt-abc?action=share",
            DeepLink.startRoute(
                isAuthenticated = false,
                processingAuth = false,
                deepLink = "convocados://events/evt-abc?action=share",
            ),
        )
    }

    @Test
    fun `a signed-out non-event link still starts on Login`() {
        assertEquals(
            Route.Login.route,
            DeepLink.startRoute(isAuthenticated = false, processingAuth = false, deepLink = null),
        )
        assertEquals(
            Route.Login.route,
            DeepLink.startRoute(
                isAuthenticated = false,
                processingAuth = false,
                deepLink = "convocados://games",
            ),
        )
    }

    @Test
    fun `signed-in and auth-processing starts are unchanged`() {
        assertEquals(
            Route.Games.route,
            DeepLink.startRoute(
                isAuthenticated = true,
                processingAuth = false,
                deepLink = "https://convocados.cabeda.dev/events/evt-abc",
            ),
        )
        assertEquals(
            Route.Login.route,
            DeepLink.startRoute(
                isAuthenticated = false,
                processingAuth = true,
                deepLink = "https://convocados.cabeda.dev/events/evt-abc",
            ),
        )
    }

    // ── post-create destination (#1171) ──────────────────────────────────────

    @Test
    fun `quick create opens the share sheet and full create opens the plain event`() {
        val quick = postCreateTarget("evt-1", quick = true)
        assertEquals("event/evt-1?action=share", quick.route)
        assertEquals(Route.CreateEvent.PATTERN, quick.popUpTo)
        assertTrue(quick.inclusive)

        val full = postCreateTarget("evt-2", quick = false)
        assertEquals("event/evt-2", full.route)
        assertEquals(Route.CreateEvent.PATTERN, full.popUpTo)
        assertTrue(full.inclusive)
    }
}
