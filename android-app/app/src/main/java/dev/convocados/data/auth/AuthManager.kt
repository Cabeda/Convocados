package dev.convocados.data.auth

import android.content.Context
import android.net.Uri
import android.util.Log
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import dagger.hilt.android.qualifiers.ApplicationContext
import dev.convocados.BuildConfig
import dev.convocados.data.api.ApiClient
import dev.convocados.data.api.OAuthTokenResponse
import io.ktor.client.*
import io.ktor.client.call.*
import io.ktor.client.engine.okhttp.*
import io.ktor.client.plugins.contentnegotiation.*
import io.ktor.client.request.*
import io.ktor.http.*
import io.ktor.http.content.TextContent
import io.ktor.serialization.kotlinx.json.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import javax.inject.Inject
import javax.inject.Singleton

private const val TAG = "AuthManager"

// ponytail: response for actions that don't return tokens (signup, magic-link)
@Serializable
data class MobileAuthMessage(
    val success: Boolean = false,
    val message: String = "",
    @Suppress("PropertyName") val requires_verification: Boolean = false,
    val error: String? = null,
)

/** Result of a native auth attempt. */
sealed interface AuthResult {
    data class Success(val tokens: OAuthTokens) : AuthResult
    data class NeedsVerification(val message: String) : AuthResult
    data class MagicLinkSent(val message: String) : AuthResult
    data class Error(val message: String) : AuthResult
    data object Cancelled : AuthResult
}

/** Server passkey ceremony options + the challenge cookie to echo back (#2311 PR-2). */
data class PasskeySignInOptions(val requestJson: String, val challengeCookie: String)

/** Build the Credential Manager request carrying the server's WebAuthn options. */
fun buildPasskeySignInRequest(requestJson: String): GetCredentialRequest =
    GetCredentialRequest.Builder()
        .addCredentialOption(GetPublicKeyCredentialOption(requestJson))
        .build()

/** Parse the mobile-native `passkey-signin-options` bridge response. */
fun parsePasskeySignInOptions(body: String): PasskeySignInOptions? {
    val root = runCatching { Json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return null
    val options = root["options"] ?: return null
    val cookie = (root["challengeCookie"] as? JsonPrimitive)?.content?.takeIf { it.isNotBlank() }
        ?: return null
    return PasskeySignInOptions(Json.encodeToString(options), cookie)
}

/** Body for the `passkey-signin` bridge action: assertion + echoed challenge cookie. */
fun buildPasskeySignInBody(assertionJson: String, challengeCookie: String): String {
    val assertion = Json.parseToJsonElement(assertionJson)
    return Json.encodeToString(
        buildJsonObject {
            put("action", "passkey-signin")
            put("assertion", assertion)
            put("challengeCookie", challengeCookie)
        },
    )
}

/** Result of linking a Google credential to the signed-in user (ADR 0040). */
sealed interface LinkResult {
    data object Success : LinkResult
    /** The Google account already belongs to a different user — pending merge captured. */
    data object Conflict : LinkResult
    data class Error(val message: String) : LinkResult
}

@Singleton
class AuthManager @Inject constructor(
    @ApplicationContext private val context: Context,
    private val tokenStore: TokenStore,
    private val wearAuthSync: WearAuthSync,
    private val restoreCredentialCoordinator: RestoreCredentialCoordinator,
) {
    private val scope = CoroutineScope(Dispatchers.IO)
    private val credentialManager = CredentialManager.create(context)

    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val httpClient = HttpClient(OkHttp) {
        install(ContentNegotiation) { json(this@AuthManager.json) }
    }

    private val baseUrl: String get() = tokenStore.getServerUrl()

    // ── Google Sign-In via Credential Manager ────────────────────────────────

    /** Build the Credential Manager request for Google Sign-In. */
    fun buildGoogleSignInRequest(): GetCredentialRequest {
        val clientId = getWebClientId()
        require(clientId.isNotBlank()) {
            "Google Sign-In not configured: default_web_client_id is missing. " +
                "Ensure google-services.json is present."
        }

        val googleIdOption = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(false)
            .setServerClientId(clientId)
            .setAutoSelectEnabled(true)
            .build()

        return GetCredentialRequest.Builder()
            .addCredentialOption(googleIdOption)
            .build()
    }

    /** Process the Credential Manager response and exchange for app tokens. */
    suspend fun handleGoogleCredential(response: GetCredentialResponse): AuthResult {
        return try {
            val credential = response.credential
            val googleIdTokenCredential = GoogleIdTokenCredential.createFrom(credential.data)
            val idToken = googleIdTokenCredential.idToken

            val tokenResponse = exchangeGoogleIdToken(idToken)
            storeTokens(tokenResponse)
            AuthResult.Success(tokenStore.getTokens()!!)
        } catch (e: Exception) {
            Log.e(TAG, "Google credential handling failed", e)
            AuthResult.Error(e.message ?: "Google sign-in failed")
        }
    }

    /** Handle Credential Manager errors. */
    fun handleCredentialError(e: GetCredentialException): AuthResult {
        return when (e) {
            is GetCredentialCancellationException -> AuthResult.Cancelled
            is NoCredentialException -> AuthResult.Error("No Google accounts available on this device")
            else -> {
                Log.e(TAG, "Credential Manager error", e)
                AuthResult.Error(e.message ?: "Authentication failed")
            }
        }
    }

    // ── Passkey Sign-In via Credential Manager (#2311 PR-2) ──────────────────
    // Sign-in only: passkeys are created/managed on the web (registration needs
    // a Better Auth session cookie, which the app doesn't hold). The same
    // credential works here because web and app share the RP ID via Digital
    // Asset Links. The challenge cookie bridges the two ceremony steps — the
    // app has no cookie jar, so the single cookie travels explicitly, in
    // memory only, for the duration of one attempt.

    /** Fetch WebAuthn authentication options (+ challenge cookie) from the bridge. */
    suspend fun fetchPasskeySignInOptions(): PasskeySignInOptions? {
        val response = httpClient.post("$baseUrl/api/auth/mobile-native") {
            contentType(ContentType.Application.Json)
            setBody(mapOf("action" to "passkey-signin-options"))
        }
        if (!response.status.isSuccess()) return null
        return parsePasskeySignInOptions(response.body<String>())
    }

    /** Exchange a Credential Manager passkey assertion for app tokens. */
    suspend fun handlePasskeyCredential(
        response: GetCredentialResponse,
        challengeCookie: String,
    ): AuthResult {
        return try {
            val failed = context.getString(dev.convocados.R.string.passkey_signin_failed)
            val credential = response.credential as? PublicKeyCredential
                ?: return AuthResult.Error(failed)
            val assertionJson = credential.authenticationResponseJson
                ?: return AuthResult.Error(failed)

            val tokenResponse = httpClient.post("$baseUrl/api/auth/mobile-native") {
                contentType(ContentType.Application.Json)
                setBody(TextContent(buildPasskeySignInBody(assertionJson, challengeCookie), ContentType.Application.Json))
            }
            if (!tokenResponse.status.isSuccess()) {
                // Never surface the raw server/Credential Manager text — the
                // login screen is localized, so failures map to resources.
                return AuthResult.Error(failed)
            }
            val tokens: OAuthTokenResponse = tokenResponse.body()
            storeTokens(tokens)
            AuthResult.Success(tokenStore.getTokens()!!)
        } catch (e: Exception) {
            Log.e(TAG, "Passkey credential handling failed", e)
            AuthResult.Error(context.getString(dev.convocados.R.string.passkey_signin_failed))
        }
    }

    /**
     * Map a Credential Manager failure on the passkey flow: cancellation is
     * silent, everything else surfaces the localized passkey failure —
     * never the raw (English) Credential Manager message.
     */
    fun handlePasskeyCredentialError(e: GetCredentialException): AuthResult =
        if (e is GetCredentialCancellationException) {
            AuthResult.Cancelled
        } else {
            Log.e(TAG, "Passkey credential error", e)
            AuthResult.Error(context.getString(dev.convocados.R.string.passkey_signin_failed))
        }

    // ── Account linking (ADR 0040) ───────────────────────────────────────────

    /**
     * Extract the Google idToken from a Credential Manager response without
     * exchanging it for tokens — linking keeps the existing session.
     */
    fun extractGoogleIdToken(response: GetCredentialResponse): String? = runCatching {
        GoogleIdTokenCredential.createFrom(response.credential.data).idToken
    }.getOrNull()

    /**
     * Link a Google credential to the signed-in user.
     *
     * Android has no browser session for the web linkSocial redirect flow, so
     * the idToken from Credential Manager is posted to mobile-native instead.
     */
    suspend fun linkGoogleCredential(idToken: String): LinkResult {
        val accessToken = tokenStore.getTokens()?.accessToken
            ?: return LinkResult.Error("Not authenticated")
        if (idToken.isBlank()) return LinkResult.Error("idToken is required")

        return try {
            val response = httpClient.post("$baseUrl/api/auth/mobile-native") {
                contentType(ContentType.Application.Json)
                header("Authorization", "Bearer $accessToken")
                setBody(mapOf("action" to "google-link", "idToken" to idToken))
            }
            when {
                response.status == HttpStatusCode.Conflict -> LinkResult.Conflict
                response.status.isSuccess() -> LinkResult.Success
                else -> {
                    val err = runCatching { response.body<MobileAuthMessage>() }.getOrNull()
                    LinkResult.Error(err?.error ?: err?.message ?: "Could not link Google")
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Google link failed", e)
            LinkResult.Error(e.message ?: "Could not link Google")
        }
    }

    // ── Email/Password Sign-In ───────────────────────────────────────────────
    suspend fun signInWithEmail(email: String, password: String): AuthResult {
        return try {
            val response = httpClient.post("$baseUrl/api/auth/mobile-native") {
                contentType(ContentType.Application.Json)
                setBody(mapOf("action" to "email-signin", "email" to email, "password" to password))
            }
            if (!response.status.isSuccess()) {
                val err = runCatching { response.body<MobileAuthMessage>() }.getOrNull()
                return AuthResult.Error(err?.error ?: err?.message ?: "Invalid email or password")
            }
            val tokenResponse: OAuthTokenResponse = response.body()
            storeTokens(tokenResponse)
            AuthResult.Success(tokenStore.getTokens()!!)
        } catch (e: Exception) {
            Log.e(TAG, "Email sign-in failed", e)
            AuthResult.Error(e.message ?: "Sign-in failed")
        }
    }

    // ── Email/Password Sign-Up ───────────────────────────────────────────────

    suspend fun signUpWithEmail(name: String, email: String, password: String): AuthResult {
        return try {
            val response = httpClient.post("$baseUrl/api/auth/mobile-native") {
                contentType(ContentType.Application.Json)
                setBody(mapOf("action" to "email-signup", "name" to name, "email" to email, "password" to password))
            }
            if (response.status.value == 201) {
                val msg: MobileAuthMessage = response.body()
                return AuthResult.NeedsVerification(msg.message)
            }
            if (!response.status.isSuccess()) {
                val err = runCatching { response.body<MobileAuthMessage>() }.getOrNull()
                return AuthResult.Error(err?.error ?: err?.message ?: "Sign-up failed")
            }
            // Shouldn't reach here (signup always returns 201), but handle gracefully
            AuthResult.NeedsVerification("Account created. Check your email to verify.")
        } catch (e: Exception) {
            Log.e(TAG, "Email sign-up failed", e)
            AuthResult.Error(e.message ?: "Sign-up failed")
        }
    }

    // ── Magic Link ───────────────────────────────────────────────────────────

    suspend fun sendMagicLink(email: String): AuthResult {
        return try {
            // Bind the one-time code to this device (RFC 8252): only the S256
            // challenge goes to the server; the verifier stays in TokenStore
            // until the deep link comes back.
            val verifier = Pkce.generateVerifier()
            tokenStore.setPkceVerifier(verifier)
            val response = httpClient.post("$baseUrl/api/auth/mobile-native") {
                contentType(ContentType.Application.Json)
                setBody(
                    mapOf(
                        "action" to "magic-link",
                        "email" to email,
                        "code_challenge" to Pkce.challenge(verifier),
                        "code_challenge_method" to "S256",
                    )
                )
            }
            if (!response.status.isSuccess()) {
                val err = runCatching { response.body<MobileAuthMessage>() }.getOrNull()
                return AuthResult.Error(err?.error ?: "Could not send magic link")
            }
            val msg: MobileAuthMessage = response.body()
            AuthResult.MagicLinkSent(msg.message)
        } catch (e: Exception) {
            Log.e(TAG, "Magic link request failed", e)
            AuthResult.Error(e.message ?: "Could not send magic link")
        }
    }

    // ── Deep Link Callback (magic link returns via existing mobile-callback) ─

    suspend fun handleCallback(uri: Uri): Boolean {
        val code = uri.getQueryParameter("code") ?: return false
        val verifier = tokenStore.getPkceVerifier() ?: return false
        return try {
            val response = httpClient.post("$baseUrl/api/auth/mobile-callback") {
                contentType(ContentType.Application.Json)
                setBody(mapOf("code" to code, "code_verifier" to verifier))
            }
            if (!response.status.isSuccess()) return false
            val tokenResponse: OAuthTokenResponse = response.body()
            storeTokens(tokenResponse)
            tokenStore.clearPkceVerifier()
            true
        } catch (e: Exception) {
            Log.e(TAG, "Callback handling failed", e)
            false
        }
    }

    // ── Logout ───────────────────────────────────────────────────────────────

    fun logout() {
        tokenStore.clearTokens()
        scope.launch {
            restoreCredentialCoordinator.clearCredentialState()
            wearAuthSync.clearTokens()
        }
    }

    // ── Private Helpers ──────────────────────────────────────────────────────

    private suspend fun exchangeGoogleIdToken(idToken: String): OAuthTokenResponse {
        val response = httpClient.post("$baseUrl/api/auth/mobile-native") {
            contentType(ContentType.Application.Json)
            setBody(mapOf("action" to "google-id-token", "idToken" to idToken))
        }
        if (!response.status.isSuccess()) {
            val errBody = runCatching { response.body<MobileAuthMessage>() }.getOrNull()
            val msg = errBody?.error ?: errBody?.message ?: "Google token exchange failed (${response.status})"
            Log.e(TAG, "Token exchange failed: status=${response.status}, error=$msg")
            throw Exception(msg)
        }
        return response.body()
    }

    private fun storeTokens(tokenResponse: OAuthTokenResponse) {
        tokenStore.setTokens(
            OAuthTokens(
                accessToken = tokenResponse.accessToken,
                refreshToken = tokenResponse.refreshToken ?: "",
                expiresAt = System.currentTimeMillis() + tokenResponse.expiresIn * 1000,
            )
        )
        scope.launch {
            wearAuthSync.syncTokens()
            restoreCredentialCoordinator.ensureCreated()
        }
    }

    private fun getWebClientId(): String {
        // ponytail: reads web client ID from BuildConfig (injected via local.properties in CI).
        // Same approach as wear module — avoids dependency on google-services.json oauth_client.
        return BuildConfig.GOOGLE_SERVER_CLIENT_ID
    }
}
