package dev.convocados.wear.data.api

import dev.convocados.wear.data.auth.OAuthTokens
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
        every { getTokens() } returns OAuthTokens("access-123", "refresh-456", Long.MAX_VALUE)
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

    @Test
    fun `recording a result share posts to the share endpoint`() = runTest {
        val requests = mutableListOf<HttpRequestData>()

        client(requests).recordResultShare("e1")

        assertEquals("expected exactly one request", 1, requests.size)
        val request = requests.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("https://convocados.test/api/events/e1/share", request.url.toString())
    }

    private companion object {
        const val TOKENS =
            """{"access_token":"access-123","refresh_token":"refresh-456",""" +
                """"token_type":"Bearer","expires_in":3600}"""
    }
}
