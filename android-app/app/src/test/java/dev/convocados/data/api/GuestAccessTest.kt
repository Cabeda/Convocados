package dev.convocados.data.api

import dev.convocados.data.auth.OAuthTokenStorage
import dev.convocados.data.auth.OAuthTokens
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A signed-out event link is a guest visit, not a failed session: the read and
 * the "add just your name" write go out without an Authorization header, and the
 * server's own guest and password rules decide what is allowed (#2182).
 */
class GuestAccessTest {

    private class FakeTokenStore(var stored: OAuthTokens? = null) : OAuthTokenStorage {
        override fun getTokens(): OAuthTokens? = stored
        override fun setTokens(tokens: OAuthTokens) { stored = tokens }
        override fun clearTokens() { stored = null }
        override fun getServerUrl(): String = "https://example.test"
    }

    private fun jsonHeaders() = headersOf(HttpHeaders.ContentType, "application/json")

    private fun client(engine: MockEngine, store: FakeTokenStore) = ApiClient(store, engine)

    @Test
    fun `a signed-out guest read sends no Authorization header`() = runTest {
        val store = FakeTokenStore()
        var authorization: String? = "not-sent"
        val engine = MockEngine { request ->
            authorization = request.headers[HttpHeaders.Authorization]
            respond(
                """{"id":"evt-1","title":"Tuesday football","dateTime":"2026-03-10T19:30:00Z","maxPlayers":10,"players":[]}""",
                HttpStatusCode.OK,
                jsonHeaders(),
            )
        }

        val event: EventDetail = client(engine, store).getAllowGuest("/api/events/evt-1")

        assertNull("A guest visit must not carry a stale-looking Authorization header", authorization)
        assertEquals("Tuesday football", event.title)
    }

    @Test
    fun `a guest self-add keeps its idempotency key and stays unauthenticated`() = runTest {
        val store = FakeTokenStore()
        var authorization: String? = "not-sent"
        var idempotencyKey: String? = null
        val engine = MockEngine { request ->
            authorization = request.headers[HttpHeaders.Authorization]
            idempotencyKey = request.headers["Idempotency-Key"]
            respond("""{"ok":true,"resolvedName":"Ana"}""", HttpStatusCode.OK, jsonHeaders())
        }

        val response: AddPlayerResponse = client(engine, store).postAllowGuest(
            "/api/events/evt-1/players",
            AddPlayerRequest(name = "Ana", linkToAccount = false),
            mapOf("Idempotency-Key" to "key-1"),
        )

        assertNull(authorization)
        assertEquals("key-1", idempotencyKey)
        assertEquals("Ana", response.resolvedName)
    }

    @Test
    fun `a stored session still sends its bearer token`() = runTest {
        val store = FakeTokenStore(OAuthTokens("access-1", "refresh-1", System.currentTimeMillis() + 3_600_000))
        var authorization: String? = null
        val engine = MockEngine { request ->
            authorization = request.headers[HttpHeaders.Authorization]
            respond(
                """{"id":"evt-1","title":"Tuesday football","dateTime":"2026-03-10T19:30:00Z","maxPlayers":10}""",
                HttpStatusCode.OK,
                jsonHeaders(),
            )
        }

        client(engine, store).getAllowGuest<EventDetail>("/api/events/evt-1")

        assertEquals("Bearer access-1", authorization)
    }

    @Test
    fun `a locked event shell parses before the password is granted`() {
        val locked = Json { ignoreUnknownKeys = true; coerceInputValues = true }
            .decodeFromString<EventDetail>("""{"locked":true,"id":"evt-1","title":"Private game","hasPassword":true}""")

        assertTrue(locked.locked)
        assertTrue(locked.hasPassword)
        assertEquals("Private game", locked.title)
    }
}
