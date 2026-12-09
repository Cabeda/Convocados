package dev.convocados.wear.data.auth

import dev.convocados.wear.data.api.ApiException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.io.IOException
import java.net.UnknownHostException

/**
 * #2270: a failed sign-in must read as something the wearer can act on. The raw
 * exception (a host name, an HTTP body, a Java stack message) stays in logcat.
 */
class SignInErrorMessageTest {

    private val rejected = "Google rejected the sign-in. Try again."

    @Test
    fun `a dropped connection reads as a network problem`() {
        assertEquals(
            "No network. Check the watch's connection.",
            UnknownHostException("Unable to resolve host \"convocados.cabeda.dev\"").toSignInMessage(rejected),
        )
    }

    @Test
    fun `a timeout reads as a network problem`() {
        assertEquals(
            "No network. Check the watch's connection.",
            IOException("Connect timeout has expired [url=https://convocados.cabeda.dev]").toSignInMessage(rejected),
        )
    }

    @Test
    fun `a rejected credential keeps the flow's copy`() {
        assertEquals(
            rejected,
            ApiException(401, "Invalid or expired Google ID token").toSignInMessage(rejected),
        )
    }

    @Test
    fun `a server error is not reported as a rejected sign-in`() {
        assertEquals(
            "Convocados is having trouble. Try again.",
            ApiException(500, "Internal server error").toSignInMessage(rejected),
        )
    }

    @Test
    fun `a rate limit asks the wearer to wait`() {
        assertEquals(
            "Too many attempts. Try again later.",
            ApiException(429, "slow down").toSignInMessage(rejected),
        )
    }

    @Test
    fun `an unexpected exception never leaks its text`() {
        val message = IllegalStateException("java.lang.NullPointerException at WearApiClient.kt:42")
            .toSignInMessage(rejected)

        assertEquals(rejected, message)
        assertFalse(message.contains("NullPointerException"))
    }
}
