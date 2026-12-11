package dev.convocados.data.auth

import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.exceptions.GetCredentialCancellationException
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PasskeySignInTest {

    @Test
    fun `passkey request carries the server options JSON with the RP ID`() {
        val requestJson = """{"challenge":"abc","rpId":"convocados.cabeda.dev","userVerification":"required"}"""
        val request = buildPasskeySignInRequest(requestJson)

        assertEquals(1, request.credentialOptions.size)
        val option = request.credentialOptions.single()
        assertTrue(option is GetPublicKeyCredentialOption)
        assertEquals(requestJson, (option as GetPublicKeyCredentialOption).requestJson)
    }

    @Test
    fun `bridge options response parses into requestJson and challenge cookie`() {
        val body = """{"options":{"challenge":"abc","rpId":"convocados.cabeda.dev"},"challengeCookie":"__Secure-better-auth-passkey=tok.sig"}"""
        val parsed = parsePasskeySignInOptions(body)

        assertNotNull(parsed)
        assertEquals("__Secure-better-auth-passkey=tok.sig", parsed!!.challengeCookie)
        assertTrue(parsed.requestJson.contains("\"rpId\":\"convocados.cabeda.dev\""))
        assertTrue(parsed.requestJson.contains("\"challenge\":\"abc\""))
    }

    @Test
    fun `signin request body forwards assertion and challenge cookie`() {
        val body = buildPasskeySignInBody(
            assertionJson = """{"id":"cred-1","response":{"clientDataJSON":"e30"}}""",
            challengeCookie = "__Secure-better-auth-passkey=tok.sig",
        )

        assertTrue(body.contains("\"action\":\"passkey-signin\""))
        assertTrue(body.contains("\"id\":\"cred-1\""))
        assertTrue(body.contains("better-auth-passkey=tok.sig"))
    }

    @Test
    fun `a non-passkey credential yields the localized failure string`() = runTest {
        val context = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
        val tokenStore = mockk<TokenStore>(relaxed = true)
        io.mockk.every { tokenStore.getServerUrl() } returns "https://convocados.cabeda.dev"
        val manager = AuthManager(
            context = context,
            tokenStore = tokenStore,
            wearAuthSync = mockk(relaxed = true),
            restoreCredentialCoordinator = mockk(relaxed = true),
        )
        val response = mockk<GetCredentialResponse> {
            every { credential } returns mockk<androidx.credentials.Credential>(relaxed = true)
        }
        val result = manager.handlePasskeyCredential(response, "cookie")
        assertTrue(result is AuthResult.Error)
        // Resolved from resources (English default under Robolectric), never raw text.
        assertEquals(
            context.getString(dev.convocados.R.string.passkey_signin_failed),
            (result as AuthResult.Error).message,
        )
    }

    @Test
    fun `unknown credential errors map to the localized passkey failure`() {
        val context = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
        val tokenStore = mockk<TokenStore>(relaxed = true)
        io.mockk.every { tokenStore.getServerUrl() } returns "https://convocados.cabeda.dev"
        val manager = AuthManager(
            context = context,
            tokenStore = tokenStore,
            wearAuthSync = mockk(relaxed = true),
            restoreCredentialCoordinator = mockk(relaxed = true),
        )
        val result = manager.handlePasskeyCredentialError(
            mockk<androidx.credentials.exceptions.GetCredentialUnknownException>(),
        )
        assertTrue(result is AuthResult.Error)
        assertEquals(
            context.getString(dev.convocados.R.string.passkey_signin_failed),
            (result as AuthResult.Error).message,
        )
    }

    @Test
    fun `passkey cancellation maps to AuthResult Cancelled`() {
        val context = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
        val tokenStore = mockk<TokenStore>(relaxed = true)
        io.mockk.every { tokenStore.getServerUrl() } returns "https://convocados.cabeda.dev"
        val manager = AuthManager(
            context = context,
            tokenStore = tokenStore,
            wearAuthSync = mockk(relaxed = true),
            restoreCredentialCoordinator = mockk(relaxed = true),
        )
        val result = manager.handlePasskeyCredentialError(mockk<GetCredentialCancellationException>())
        assertEquals(AuthResult.Cancelled, result)
    }

    @Test
    fun `cancellation maps to AuthResult Cancelled`() {
        val context = mockk<android.content.Context>(relaxed = true)
        val tokenStore = mockk<TokenStore>(relaxed = true)
        io.mockk.every { tokenStore.getServerUrl() } returns "https://convocados.cabeda.dev"
        val manager = AuthManager(
            context = context,
            tokenStore = tokenStore,
            wearAuthSync = mockk(relaxed = true),
            restoreCredentialCoordinator = mockk(relaxed = true),
        )
        val result = manager.handleCredentialError(mockk<GetCredentialCancellationException>())
        assertEquals(AuthResult.Cancelled, result)
    }
}
