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
import org.junit.Test

/**
 * The know-player endpoints carry names and progress only. The post-add deck
 * names the just-added player in the `candidate` query parameter, however
 * awkward the name is (#2296).
 */
class KnowPlayerApiTest {

    private class FakeTokenStore(var stored: OAuthTokens? = null) : OAuthTokenStorage {
        override fun getTokens(): OAuthTokens? = stored
        override fun setTokens(tokens: OAuthTokens) { stored = tokens }
        override fun clearTokens() { stored = null }
        override fun getServerUrl(): String = "https://example.test"
    }

    private fun jsonHeaders() = headersOf(HttpHeaders.ContentType, "application/json")

    @Test
    fun `fetch without a candidate asks for the general queue pair`() = runTest {
        var path: String? = null
        var candidate: String? = "not-sent"
        val engine = MockEngine { request ->
            path = request.url.encodedPath
            candidate = request.url.parameters["candidate"]
            respond(
                """{"done":false,"candidateName":"Jay","anchorName":"Carol","informativeVotes":1,"votesNeeded":5}""",
                HttpStatusCode.OK,
                jsonHeaders(),
            )
        }

        val store = FakeTokenStore(OAuthTokens("access-1", "refresh-1", System.currentTimeMillis() + 3_600_000))
        val next = ConvocadosApi(ApiClient(store, engine)).fetchKnowPlayerNext("evt-1")

        assertEquals("/api/events/evt-1/know-player", path)
        assertNull(candidate)
        assertEquals(false, next.done)
        assertEquals("Jay", next.candidateName)
        assertEquals("Carol", next.anchorName)
        assertEquals(1, next.informativeVotes)
    }

    @Test
    fun `fetch with a candidate encodes the name into the query`() = runTest {
        var candidate: String? = null
        val engine = MockEngine { request ->
            candidate = request.url.parameters["candidate"]
            respond("""{"done":true}""", HttpStatusCode.OK, jsonHeaders())
        }

        val store = FakeTokenStore(OAuthTokens("access-1", "refresh-1", System.currentTimeMillis() + 3_600_000))
        val next = ConvocadosApi(ApiClient(store, engine))
            .fetchKnowPlayerNext("evt-1", "Jay Silva & Co")

        assertEquals("Jay Silva & Co", candidate)
        assertEquals(true, next.done)
    }
}
