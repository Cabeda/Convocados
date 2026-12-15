package dev.convocados.wear.data.auth

import android.app.Activity
import android.content.Context
import android.util.Log
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.convocados.wear.data.api.WearApiClient
import kotlinx.coroutines.CancellationException
import javax.inject.Inject
import javax.inject.Singleton

/** Outcome of an interactive passkey sign-in attempt (sign-in only, #2314). */
sealed interface WearPasskeySignInResult {
    /** Assertion exchanged for app tokens; the caller is now authenticated. */
    data object Success : WearPasskeySignInResult

    /** The user dismissed the Credential Manager sheet — not an error. */
    data object Cancelled : WearPasskeySignInResult

    /** No usable passkey for this RP on the watch. */
    data object NoCredential : WearPasskeySignInResult

    data class Error(val message: String?) : WearPasskeySignInResult
}

/** Build the Credential Manager request carrying the server's WebAuthn options. */
fun buildPasskeySignInRequest(requestJson: String): GetCredentialRequest =
    GetCredentialRequest.Builder()
        .addCredentialOption(GetPublicKeyCredentialOption(requestJson))
        .build()

private const val PASSKEY_REJECTED = "Passkey rejected the sign-in. Try again."
private const val PASSKEY_UNAVAILABLE = "Passkey sign-in is unavailable right now."

/**
 * Sign in with a passkey on Wear OS via Credential Manager (#2314).
 *
 * Sign-in only: passkeys can't be *created* on Wear OS and the watch has no
 * biometric-unlock parity with phones, so — like the phone (#2311 PR-2) — this
 * only asserts a credential the wearer created on web or phone. The ceremony
 * rides the same `mobile-native` bridge actions (`passkey-signin-options` /
 * `passkey-signin`) and the shared RP ID; the watch shares the phone's
 * applicationId (`com.cabeda.Convocados`), so the Digital Asset Links entry
 * that already trusts the phone covers the watch with no server change. The
 * single-use challenge cookie bridges the two ceremony steps in memory only,
 * for the duration of one attempt — the watch has no cookie jar either.
 *
 * There is deliberately no silent/zero-tap attempt (the phone has none for
 * passkeys either): an assertion is always one explicit tap on the watch.
 */
@Singleton
class WearPasskeySignIn @Inject constructor(
    @ApplicationContext private val context: Context,
    private val apiClient: WearApiClient,
    private val tokenStore: WearTokenStore,
) {
    private val credentialManager = CredentialManager.create(context)

    /**
     * Interactive passkey sign-in. Must be called with an Activity so Credential
     * Manager can present its sign-in sheet on the watch.
     */
    suspend fun signIn(activity: Activity): WearPasskeySignInResult {
        // Options first, outside the Credential Manager try: its failures are
        // network/server failures, mapped by the same wearer copy as every
        // other sign-in path (#2270) instead of the sheet's own text.
        val options = try {
            apiClient.fetchPasskeySignInOptions()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Passkey options fetch failed", e)
            return WearPasskeySignInResult.Error(e.toSignInMessage(PASSKEY_REJECTED))
        } ?: return WearPasskeySignInResult.Error(PASSKEY_UNAVAILABLE)

        return try {
            val response = credentialManager.getCredential(
                activity,
                buildPasskeySignInRequest(options.requestJson),
            )
            handlePasskeyCredential(response, options.challengeCookie)
        } catch (e: GetCredentialCancellationException) {
            Log.d(TAG, "Passkey sign-in cancelled: ${e.message}")
            WearPasskeySignInResult.Cancelled
        } catch (e: NoCredentialException) {
            Log.d(TAG, "No passkey on this watch: ${e.message}")
            WearPasskeySignInResult.NoCredential
        } catch (e: GetCredentialException) {
            Log.e(TAG, "Credential Manager passkey failed", e)
            WearPasskeySignInResult.Error(e.toSignInMessage(PASSKEY_REJECTED))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Unexpected passkey sign-in failure", e)
            WearPasskeySignInResult.Error(e.toSignInMessage(PASSKEY_REJECTED))
        }
    }

    /**
     * Exchange a Credential Manager passkey assertion for app tokens and store
     * them, mirroring the Google exchange. A non-passkey credential or a
     * missing assertion is an impossible state for a request that only asked
     * for a public-key credential, so it reports the generic failure
     * (`Error(null)`) exactly as the Google path does for an unexpected type.
     */
    internal suspend fun handlePasskeyCredential(
        response: GetCredentialResponse,
        challengeCookie: String,
    ): WearPasskeySignInResult {
        val credential = response.credential as? PublicKeyCredential
            ?: return WearPasskeySignInResult.Error(null)
        val assertionJson = credential.authenticationResponseJson?.takeIf { it.isNotBlank() }
            ?: return WearPasskeySignInResult.Error(null)
        return try {
            val tokenResponse = apiClient.exchangePasskeyAssertion(assertionJson, challengeCookie)
            tokenStore.setTokens(
                OAuthTokens(
                    accessToken = tokenResponse.accessToken,
                    refreshToken = tokenResponse.refreshToken ?: "",
                    expiresAt = System.currentTimeMillis() + tokenResponse.expiresIn * 1000,
                )
            )
            Log.d(TAG, "Passkey sign-in successful")
            WearPasskeySignInResult.Success
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.e(TAG, "Passkey token exchange failed", e)
            WearPasskeySignInResult.Error(e.toSignInMessage(PASSKEY_REJECTED))
        }
    }

    private companion object {
        const val TAG = "WearPasskeySignIn"
    }
}
