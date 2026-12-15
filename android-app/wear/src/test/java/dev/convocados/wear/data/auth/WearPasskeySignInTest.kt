package dev.convocados.wear.data.auth

import androidx.credentials.Credential
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import dev.convocados.wear.data.api.ApiException
import dev.convocados.wear.data.api.OAuthTokenResponse
import dev.convocados.wear.data.api.WearApiClient
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.every
import io.mockk.mockk
import io.mockk.slot
import io.mockk.verify
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException

/**
 * Passkey sign-in on the watch (#2314): sign-in only, over the same
 * `mobile-native` bridge actions as the phone (#2311). The Credential Manager
 * sheet itself (activity-scoped, cancellation/no-credential mapping) follows
 * the WearGoogleSignIn shape and is pinned at the ViewModel layer; here the
 * assertion handling and the wearer-copy mapping are pinned directly.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class WearPasskeySignInTest {

    private val apiClient = mockk<WearApiClient>(relaxed = true)
    private val tokenStore = mockk<WearTokenStore>(relaxed = true)

    private fun signIn() = WearPasskeySignIn(
        context = RuntimeEnvironment.getApplication(),
        apiClient = apiClient,
        tokenStore = tokenStore,
    )

    private fun responseWith(givenCredential: Credential): GetCredentialResponse =
        mockk<GetCredentialResponse> {
            every { credential } returns givenCredential
        }

    private fun passkeyResponse(assertionJson: String?): GetCredentialResponse {
        val publicKey = mockk<PublicKeyCredential> {
            every { authenticationResponseJson } returns assertionJson
        }
        return responseWith(publicKey)
    }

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
    fun `a verified assertion exchanges for tokens and stores them`() = runTest {
        coEvery { apiClient.exchangePasskeyAssertion(any(), any()) } returns
            OAuthTokenResponse(accessToken = "access-123", refreshToken = "refresh-456", expiresIn = 3600)

        val result = signIn().handlePasskeyCredential(
            passkeyResponse("""{"id":"cred-1","response":{"clientDataJSON":"e30"}}"""),
            "__Secure-better-auth-passkey=tok.sig",
        )

        assertEquals(WearPasskeySignInResult.Success, result)
        coVerify {
            apiClient.exchangePasskeyAssertion(
                """{"id":"cred-1","response":{"clientDataJSON":"e30"}}""",
                "__Secure-better-auth-passkey=tok.sig",
            )
        }
        val slot = slot<OAuthTokens>()
        verify { tokenStore.setTokens(capture(slot)) }
        assertEquals("access-123", slot.captured.accessToken)
        assertEquals("refresh-456", slot.captured.refreshToken)
        assertTrue(slot.captured.expiresAt > System.currentTimeMillis())
    }

    @Test
    fun `a non-passkey credential is a generic failure and never reaches the server`() = runTest {
        val result = signIn().handlePasskeyCredential(
            responseWith(mockk<Credential>(relaxed = true)),
            "cookie",
        )

        assertEquals(WearPasskeySignInResult.Error(null), result)
        coVerify(exactly = 0) { apiClient.exchangePasskeyAssertion(any(), any()) }
    }

    @Test
    fun `a missing assertion is a generic failure and never reaches the server`() = runTest {
        val result = signIn().handlePasskeyCredential(passkeyResponse(null), "cookie")

        assertEquals(WearPasskeySignInResult.Error(null), result)
        coVerify(exactly = 0) { apiClient.exchangePasskeyAssertion(any(), any()) }
    }

    @Test
    fun `a blank assertion is a generic failure and never reaches the server`() = runTest {
        val result = signIn().handlePasskeyCredential(passkeyResponse("  "), "cookie")

        assertEquals(WearPasskeySignInResult.Error(null), result)
        coVerify(exactly = 0) { apiClient.exchangePasskeyAssertion(any(), any()) }
    }

    // #2270/#2314: the server's text belongs in logcat, never on the watch face.
    @Test
    fun `a rejected assertion shows passkey copy, not the server's text`() = runTest {
        coEvery { apiClient.exchangePasskeyAssertion(any(), any()) } throws
            ApiException(401, "Invalid passkey assertion")

        val result = signIn().handlePasskeyCredential(passkeyResponse("""{"id":"cred-1"}"""), "cookie")

        assertEquals(
            WearPasskeySignInResult.Error("Passkey rejected the sign-in. Try again."),
            result,
        )
    }

    @Test
    fun `a server error is not reported as a rejected passkey`() = runTest {
        coEvery { apiClient.exchangePasskeyAssertion(any(), any()) } throws
            ApiException(500, "Internal server error")

        val result = signIn().handlePasskeyCredential(passkeyResponse("""{"id":"cred-1"}"""), "cookie")

        assertEquals(
            WearPasskeySignInResult.Error("Convocados is having trouble. Try again."),
            result,
        )
    }

    @Test
    fun `a rate limit asks the wearer to wait`() = runTest {
        coEvery { apiClient.exchangePasskeyAssertion(any(), any()) } throws
            ApiException(429, "slow down")

        val result = signIn().handlePasskeyCredential(passkeyResponse("""{"id":"cred-1"}"""), "cookie")

        assertEquals(
            WearPasskeySignInResult.Error("Too many attempts. Try again later."),
            result,
        )
    }

    @Test
    fun `a dropped connection reads as a network problem`() = runTest {
        coEvery { apiClient.exchangePasskeyAssertion(any(), any()) } throws
            IOException("Unable to resolve host")

        val result = signIn().handlePasskeyCredential(passkeyResponse("""{"id":"cred-1"}"""), "cookie")

        assertEquals(
            WearPasskeySignInResult.Error("No network. Check the watch's connection."),
            result,
        )
    }
}
