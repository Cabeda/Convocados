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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The post-add offer asks the server for a specific newcomer. The name must be
 * encoded into `?candidate=` so a space or an `&` cannot become a second query
 * parameter; the general event-page queue sends no candidate at all.
 */
class KnowPlayerApiTest {
    private class FakeTokenStore : OAuthTokenStorage {
        override fun getTokens(): OAuthTokens? = OAuthTokens("access-1", "refresh-1", Long.MAX_VALUE)
        override fun setTokens(tokens: OAuthTokens) = Unit
        override fun clearTokens() = Unit
        override fun getServerUrl(): String = "https://example.test"
    }

    private fun api(onUrl: (String) -> Unit): ConvocadosApi {
        val engine = MockEngine { request ->
            onUrl(request.url.toString())
            respond(
                """{"done":true}""",
                HttpStatusCode.OK,
                headersOf(HttpHeaders.ContentType, "application/json"),
            )
        }
        return ConvocadosApi(ApiClient(FakeTokenStore(), engine))
    }

    @Test
    fun `general queue sends no candidate parameter`() = runTest {
        var requested = ""
        val api = api { requested = it }

        api.fetchKnowPlayerNext("e1")

        assertTrue(requested, requested.contains("/api/events/e1/know-player"))
        assertFalse(requested, requested.contains("candidate="))
    }

    @Test
    fun `post-add offer sends the encoded candidate name`() = runTest {
        var requested = ""
        val api = api { requested = it }

        api.fetchKnowPlayerNext("e1", "Ana Silva")

        assertTrue(requested, requested.contains("/api/events/e1/know-player?candidate="))
        assertTrue(requested, requested.contains("Ana"))
        assertFalse("A raw space must never be sent in a URL", requested.contains("Ana Silva"))
    }

    @Test
    fun `an ampersand in a name cannot split into a second parameter`() = runTest {
        var requested = ""
        val api = api { requested = it }

        api.fetchKnowPlayerNext("e1", "João & Jay")

        assertTrue(requested, requested.contains("candidate="))
        assertEquals("No raw '&' in the URL — it must be percent-encoded", 0, requested.count { it == '&' })
    }
}
