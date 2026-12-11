package dev.convocados.data.api

import dev.convocados.data.auth.OAuthTokenStorage
import dev.convocados.data.auth.OAuthTokens
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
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
    fun `a signed-out guest can take back the name they added here`() = runTest {
        val store = FakeTokenStore()
        var authorization: String? = "not-sent"
        var method: String? = null
        var path: String? = null
        var body: String? = null
        val engine = MockEngine { request ->
            authorization = request.headers[HttpHeaders.Authorization]
            method = request.method.value
            path = request.url.encodedPath
            body = (request.body as? io.ktor.http.content.TextContent)?.text
            respond("""{"ok":true,"undo":null}""", HttpStatusCode.OK, jsonHeaders())
        }

        val response = ConvocadosApi(client(engine, store)).removePlayer("evt-1", "p-ana")

        // The row the visitor added is theirs to remove: the DELETE goes out signed-out (the server
        // accepts anonymous-row removal) instead of dying on the client's "Not authenticated" check.
        assertNull(authorization)
        assertEquals("DELETE", method)
        assertEquals("/api/events/evt-1/players", path)
        assertTrue(body.orEmpty().contains("p-ana"))
        assertEquals(true, response.ok)
    }

    @Test
    fun `a signed-out guest undo of that removal also reaches the server`() = runTest {
        val store = FakeTokenStore()
        var authorization: String? = "not-sent"
        var path: String? = null
        val engine = MockEngine { request ->
            authorization = request.headers[HttpHeaders.Authorization]
            path = request.url.encodedPath
            respond("""{"ok":true}""", HttpStatusCode.OK, jsonHeaders())
        }

        ConvocadosApi(client(engine, store)).undoRemovePlayer(
            "evt-1",
            UndoData(name = "Ana", order = 3, userId = null, removedAt = 1L),
        )

        assertNull(authorization)
        assertEquals("/api/events/evt-1/undo-remove", path)
    }

    @Test
    fun `a stored session still sends its bearer on a removal`() = runTest {
        val store = FakeTokenStore(OAuthTokens("access-1", "refresh-1", System.currentTimeMillis() + 3_600_000))
        var authorization: String? = null
        val engine = MockEngine { request ->
            authorization = request.headers[HttpHeaders.Authorization]
            respond("""{"ok":true,"undo":null}""", HttpStatusCode.OK, jsonHeaders())
        }

        ConvocadosApi(client(engine, store)).removePlayer("evt-1", "p-ana")

        assertEquals("Bearer access-1", authorization)
    }

    @Test
    fun `a duplicate guest add carries the server error code beside its English sentence`() = runTest {
        val store = FakeTokenStore()
        val engine = MockEngine { _ ->
            respond(
                """{"error":"\"Ana\" is already in the list.","code":"ALREADY_IN_ROSTER"}""",
                HttpStatusCode.Conflict,
                jsonHeaders(),
            )
        }

        try {
            client(engine, store).postAllowGuest<AddPlayerResponse>(
                "/api/events/evt-1/players",
                AddPlayerRequest(name = "Ana", linkToAccount = false),
            )
            fail("Expected ApiException")
        } catch (e: ApiException) {
            assertEquals(409, e.code)
            // The code is what lets the page say this in the viewer's language instead of showing the sentence.
            assertEquals("ALREADY_IN_ROSTER", e.serverCode)
        }
    }

    @Test
    fun `a locked event shell parses before the password is granted`() = runTest {
        val store = FakeTokenStore()
        var path: String? = null
        val engine = MockEngine { request ->
            path = request.url.encodedPath
            // The server answers a password-protected, unverified read with only the shell.
            respond(
                """{"locked":true,"id":"evt-1","title":"Private game","hasPassword":true}""",
                HttpStatusCode.OK,
                jsonHeaders(),
            )
        }

        val locked: EventDetail = client(engine, store).getAllowGuest("/api/events/evt-1")

        // Decoded by the production client's configured Json, not a test-local copy: the path the app really uses.
        assertEquals("/api/events/evt-1", path)
        assertTrue(locked.locked)
        assertTrue(locked.hasPassword)
        assertEquals("Private game", locked.title)
    }
}
