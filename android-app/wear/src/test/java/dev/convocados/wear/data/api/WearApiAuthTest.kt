package dev.convocados.wear.data.api

import dev.convocados.wear.data.auth.WearTokenStore
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The watch signs in through /api/auth/mobile-native, the same endpoint the
 * phone uses (#2270). The old path — better-auth session cookie, then a PKCE
 * exchange through mobile-callback — answered 400 on builds that predate PKCE,
 * which the UI flattened into "Sign-in failed. Try again."
 */
class WearApiAuthTest {

    private val tokenStore = mockk<WearTokenStore>(relaxed = true) {
        every { getServerUrl() } returns "https://convocados.test"
    }

    private fun client(
        requests: MutableList<HttpRequestData>,
        status: HttpStatusCode = HttpStatusCode.OK,
        body: String = TOKENS,
    ): WearApiClient {
        val engine = MockEngine { request ->
            requests += request
            respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        return WearApiClient(tokenStore, engine)
    }

    private fun HttpRequestData.jsonBody(): String = (body as TextContent).text

    @Test
    fun `google sign-in posts the id token to mobile-native`() = runTest {
        val requests = mutableListOf<HttpRequestData>()

        client(requests).exchangeGoogleToken("id-token-123")

        assertEquals("expected exactly one request", 1, requests.size)
        val request = requests.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("https://convocados.test/api/auth/mobile-native", request.url.toString())
        assertTrue(request.jsonBody(), request.jsonBody().contains("\"action\":\"google-id-token\""))
        assertTrue(request.jsonBody(), request.jsonBody().contains("\"idToken\":\"id-token-123\""))
    }

    @Test
    fun `google sign-in surfaces the server's error message`() = runTest {
        val requests = mutableListOf<HttpRequestData>()
        val api = client(
            requests,
            HttpStatusCode.BadRequest,
            """{"error":"Invalid or expired Google ID token"}""",
        )

        val failure = runCatching { api.exchangeGoogleToken("bad-token") }.exceptionOrNull()

        val exception = failure as? ApiException
        assertNotNull("expected ApiException, got $failure", exception)
        assertEquals(400, exception!!.code)
        assertEquals("Invalid or expired Google ID token", exception.message)
    }

    @Test
    fun `email sign-in posts the email action to mobile-native`() = runTest {
        val requests = mutableListOf<HttpRequestData>()

        val tokens = client(requests).signInWithEmail("player@example.com", "secret")

        assertEquals("access-123", tokens.accessToken)
        val request = requests.single()
        assertEquals("https://convocados.test/api/auth/mobile-native", request.url.toString())
        assertTrue(request.jsonBody(), request.jsonBody().contains("\"action\":\"email-signin\""))
        assertTrue(request.jsonBody(), request.jsonBody().contains("\"email\":\"player@example.com\""))
    }

    // ── Passkey sign-in bridge (#2314, same actions as the phone #2311) ──────

    @Test
    fun `passkey options fetch posts the options action and parses requestJson plus challenge cookie`() = runTest {
        val requests = mutableListOf<HttpRequestData>()
        val body = """{"options":{"challenge":"abc","rpId":"convocados.cabeda.dev"},""" +
            """"challengeCookie":"__Secure-better-auth-passkey=tok.sig"}"""

        val options = client(requests, body = body).fetchPasskeySignInOptions()

        assertNotNull(options)
        assertEquals("__Secure-better-auth-passkey=tok.sig", options!!.challengeCookie)
        assertTrue(options.requestJson, options.requestJson.contains("\"rpId\":\"convocados.cabeda.dev\""))
        assertTrue(options.requestJson, options.requestJson.contains("\"challenge\":\"abc\""))
        val request = requests.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("https://convocados.test/api/auth/mobile-native", request.url.toString())
        assertTrue(request.jsonBody(), request.jsonBody().contains("\"action\":\"passkey-signin-options\""))
    }

    @Test
    fun `passkey options fetch returns null when a 200 body has no challenge cookie`() = runTest {
        val requests = mutableListOf<HttpRequestData>()
        val body = """{"options":{"challenge":"abc","rpId":"convocados.cabeda.dev"}}"""

        val options = client(requests, body = body).fetchPasskeySignInOptions()

        // The ceremony cannot continue without the cookie to echo back; the
        // caller maps this to "unavailable" rather than a rejected assertion.
        assertEquals(null, options)
    }

    @Test
    fun `passkey options fetch surfaces a server failure instead of returning null`() = runTest {
        val requests = mutableListOf<HttpRequestData>()
        val api = client(
            requests,
            HttpStatusCode.InternalServerError,
            """{"error":"boom"}""",
        )

        val failure = runCatching { api.fetchPasskeySignInOptions() }.exceptionOrNull()

        val exception = failure as? ApiException
        assertNotNull("expected ApiException, got $failure", exception)
        assertEquals(500, exception!!.code)
    }

    @Test
    fun `passkey sign-in posts assertion and challenge cookie to mobile-native and returns tokens`() = runTest {
        val requests = mutableListOf<HttpRequestData>()

        val tokens = client(requests).exchangePasskeyAssertion(
            assertionJson = """{"id":"cred-1","response":{"clientDataJSON":"e30"}}""",
            challengeCookie = "__Secure-better-auth-passkey=tok.sig",
        )

        assertEquals("access-123", tokens.accessToken)
        val request = requests.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("https://convocados.test/api/auth/mobile-native", request.url.toString())
        assertTrue(request.jsonBody(), request.jsonBody().contains("\"action\":\"passkey-signin\""))
        assertTrue(request.jsonBody(), request.jsonBody().contains("\"id\":\"cred-1\""))
        assertTrue(request.jsonBody(), request.jsonBody().contains("better-auth-passkey=tok.sig"))
    }

    @Test
    fun `passkey sign-in surfaces a rejected assertion as ApiException`() = runTest {
        val requests = mutableListOf<HttpRequestData>()
        val api = client(
            requests,
            HttpStatusCode.Unauthorized,
            """{"error":"Invalid passkey assertion"}""",
        )

        val failure = runCatching {
            api.exchangePasskeyAssertion("""{"id":"cred-1"}""", "cookie")
        }.exceptionOrNull()

        val exception = failure as? ApiException
        assertNotNull("expected ApiException, got $failure", exception)
        assertEquals(401, exception!!.code)
        assertEquals("Invalid passkey assertion", exception.message)
    }

    private companion object {
        const val TOKENS =
            """{"access_token":"access-123","refresh_token":"refresh-456",""" +
                """"token_type":"Bearer","expires_in":3600}"""
    }
}
