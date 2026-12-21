package dev.convocados.data.api

import dev.convocados.data.auth.OAuthTokenStorage
import dev.convocados.data.auth.OAuthTokens
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR 0018 fail-first regressions: the shared bounds mirror the web routes, and
 * old servers / the password-locked shell still decode to the safe defaults.
 */
class OrganizerAutomationTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `threshold is clamped to the same bounds the route enforces`() {
        assertEquals(2, OrganizerAutomation.AUTO_CONFIRM_MIN)
        assertEquals(5, OrganizerAutomation.AUTO_CONFIRM_MAX)
        assertEquals(2, OrganizerAutomation.clampThreshold(0))
        assertEquals(2, OrganizerAutomation.clampThreshold(2))
        assertEquals(3, OrganizerAutomation.clampThreshold(3))
        assertEquals(5, OrganizerAutomation.clampThreshold(5))
        assertEquals(5, OrganizerAutomation.clampThreshold(99))
        // Compose `steps` counts interior ticks: 2,3,4,5 has two of them.
        assertEquals(2, OrganizerAutomation.AUTO_CONFIRM_STEPS)
    }

    @Test
    fun `digest time is normalised to zero padded HH MM`() {
        assertEquals("09:05", OrganizerAutomation.normalizeDigestTime("9:5"))
        assertEquals("09:00", OrganizerAutomation.normalizeDigestTime(" 09:00 "))
        assertEquals("00:00", OrganizerAutomation.normalizeDigestTime("0:0"))
        assertEquals("23:59", OrganizerAutomation.normalizeDigestTime("23:59"))
        assertNull(OrganizerAutomation.normalizeDigestTime("24:00"))
        assertNull(OrganizerAutomation.normalizeDigestTime("09:60"))
        assertNull(OrganizerAutomation.normalizeDigestTime("9"))
        assertNull(OrganizerAutomation.normalizeDigestTime("abc"))
    }

    @Test
    fun `digest time validation rejects what PUT notification preferences rejects`() {
        assertTrue(OrganizerAutomation.isValidDigestTime("00:00"))
        assertTrue(OrganizerAutomation.isValidDigestTime("23:59"))
        assertTrue(OrganizerAutomation.isValidDigestTime("9:00"))
        assertFalse(OrganizerAutomation.isValidDigestTime("24:00"))
    }

    @Test
    fun `auto confirm writes carry exactly one field and never a null`() {
        // The route 400s on `"autoConfirmThreshold": null`, so a nullable
        // combined request body is not an option.
        val enabled = json.encodeToString(AutoConfirmEnabledRequest(false))
        val threshold = json.encodeToString(AutoConfirmThresholdRequest(2))
        assertEquals("""{"autoConfirmEnabled":false}""", enabled)
        assertEquals("""{"autoConfirmThreshold":2}""", threshold)
        assertFalse(enabled.contains("autoConfirmThreshold"))
        assertFalse(threshold.contains("autoConfirmEnabled"))
    }

    @Test
    fun `older server event decodes to auto confirm off at the safe threshold`() {
        val event = json.decodeFromString<EventDetail>(
            """{"id":"e1","title":"Match","isRecurring":true}""",
        )
        assertFalse(event.autoConfirmEnabled)
        assertEquals(3, event.autoConfirmThreshold)
    }

    @Test
    fun `password locked shell still decodes with auto confirm defaults`() {
        val event = json.decodeFromString<EventDetail>(
            """{"locked":true,"id":"e1","title":"Match","hasPassword":true}""",
        )
        assertFalse(event.autoConfirmEnabled)
        assertEquals(3, event.autoConfirmThreshold)
    }

    @Test
    fun `explicit auto confirm values survive the decode`() {
        val event = json.decodeFromString<EventDetail>(
            """{"id":"e1","title":"Match","isRecurring":true,"autoConfirmEnabled":true,"autoConfirmThreshold":5}""",
        )
        assertTrue(event.autoConfirmEnabled)
        assertEquals(5, event.autoConfirmThreshold)
    }

    @Test
    fun `older server notification prefs decode to digest off at 09 00`() {
        val prefs = json.decodeFromString<NotificationPrefs>("""{"pushEnabled":true}""")
        assertFalse(prefs.digestMode)
        assertEquals("09:00", prefs.digestTime)
    }

    @Test
    fun `explicit digest values survive the decode`() {
        val prefs = json.decodeFromString<NotificationPrefs>(
            """{"pushEnabled":true,"digestMode":true,"digestTime":"08:30"}""",
        )
        assertTrue(prefs.digestMode)
        assertEquals("08:30", prefs.digestTime)
    }

    @Test
    fun `auto confirm writes serialise through the real API seam with exactly one field`() = runTest {
        val store = object : OAuthTokenStorage {
            override fun getTokens() = OAuthTokens("access", "refresh", Long.MAX_VALUE)
            override fun setTokens(tokens: OAuthTokens) = Unit
            override fun clearTokens() = Unit
            override fun getServerUrl() = "https://example.test"
        }
        val bodies = mutableListOf<String>()
        val engine = MockEngine { request ->
            bodies += (request.body as? TextContent)?.text ?: "<no-text-body>"
            respond(
                content = """{"autoConfirmEnabled":true,"autoConfirmThreshold":3}""",
                status = HttpStatusCode.OK,
                headers = headersOf(HttpHeaders.ContentType, "application/json"),
            )
        }
        val api = ConvocadosApi(ApiClient(store, engine))

        api.updateAutoConfirm("e1", AutoConfirmEnabledRequest(false))
        api.updateAutoConfirm("e1", AutoConfirmThresholdRequest(5))

        assertEquals("""{"autoConfirmEnabled":false}""", bodies[0])
        assertEquals("""{"autoConfirmThreshold":5}""", bodies[1])
    }
}
