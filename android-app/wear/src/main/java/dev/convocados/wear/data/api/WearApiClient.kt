package dev.convocados.wear.data.api

import android.util.Log
import dev.convocados.wear.BuildConfig
import dev.convocados.wear.data.auth.OAuthTokens
import dev.convocados.wear.data.auth.WearTokenStore
import io.ktor.client.*
import io.ktor.client.call.*
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.okhttp.*
import io.ktor.client.plugins.*
import io.ktor.client.plugins.contentnegotiation.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.http.content.TextContent
import io.ktor.serialization.kotlinx.json.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.security.SecureRandom
import java.security.cert.X509Certificate
import javax.inject.Inject
import javax.inject.Singleton
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

@Singleton
class WearApiClient @Inject constructor(private val tokenStore: WearTokenStore) {

    internal constructor(tokenStore: WearTokenStore, engine: HttpClientEngine) : this(tokenStore) {
        client = buildClient(engine)
    }

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        coerceInputValues = true
        explicitNulls = false
    }

    private var client: HttpClient = buildClient(defaultEngine())

    /** Debug builds talk to a local dev server with a self-signed certificate. */
    private fun defaultEngine(): HttpClientEngine = OkHttp.create {
        if (BuildConfig.DEBUG) config {
            sslSocketFactory(
                trustAllSslContext.socketFactory,
                trustAllCerts[0] as X509TrustManager,
            )
            hostnameVerifier { _, _ -> true }
        }
    }

    private fun buildClient(engine: HttpClientEngine): HttpClient = HttpClient(engine) {
        install(ContentNegotiation) { json(this@WearApiClient.json) }
        install(HttpTimeout) {
            requestTimeoutMillis = 10_000
            connectTimeoutMillis = 8_000
        }
        defaultRequest {
            contentType(ContentType.Application.Json)
        }
        followRedirects = false
    }

    private val baseUrl: String get() = tokenStore.getServerUrl()

    @PublishedApi
    internal suspend fun authenticatedRequest(
        method: HttpMethod,
        path: String,
        body: Any? = null,
        retry: Boolean = true,
        idempotencyKey: String? = null,
    ): HttpResponse {
        val tokens = tokenStore.getTokens() ?: throw SessionExpiredException("Not authenticated")

        var response = client.request("$baseUrl$path") {
            this.method = method
            header("Authorization", "Bearer ${tokens.accessToken}")
            if (idempotencyKey != null) header("Idempotency-Key", idempotencyKey)
            if (body != null) setBody(body)
        }

        if (response.status == HttpStatusCode.Unauthorized && retry) {
            refreshToken()
            val newTokens = tokenStore.getTokens() ?: throw SessionExpiredException("Session expired")
            response = client.request("$baseUrl$path") {
                this.method = method
                header("Authorization", "Bearer ${newTokens.accessToken}")
                if (idempotencyKey != null) header("Idempotency-Key", idempotencyKey)
                if (body != null) setBody(body)
            }
        }

        if (!response.status.isSuccess()) {
            val errorBody = runCatching { response.bodyAsText() }.getOrDefault("")
            throw ApiException(response.status.value, errorBody)
        }
        return response
    }

    @PublishedApi
    internal suspend fun refreshToken() {
        val tokens = tokenStore.getTokens() ?: throw SessionExpiredException("No refresh token")
        val response = try {
            client.post("$baseUrl/api/auth/oauth2/token") {
                contentType(ContentType.Application.FormUrlEncoded)
                setBody("grant_type=refresh_token&refresh_token=${tokens.refreshToken}&client_id=convocados-mobile-app")
            }
        } catch (e: Exception) {
            throw ApiException(0, "Network error during refresh: ${e.message}")
        }
        if (!response.status.isSuccess()) {
            val code = response.status.value
            // 400 invalid_grant is the token endpoint's answer for an expired,
            // revoked or rotated-beyond-reuse refresh token; 401/403 are the
            // same outcome. None of them is a business rejection of the queued
            // action, so they are typed, not passed through as ApiException.
            if (code == 400 || code == 401 || code == 403) {
                tokenStore.clearTokens()
                throw SessionExpiredException("Refresh rejected ($code)")
            }
            throw ApiException(code, "Refresh failed ($code)")
        }
        val data: OAuthTokenResponse = response.body()
        tokenStore.setTokens(
            OAuthTokens(
                accessToken = data.accessToken,
                refreshToken = data.refreshToken ?: tokens.refreshToken,
                expiresAt = System.currentTimeMillis() + data.expiresIn * 1000,
            )
        )
    }

    /** Raw authenticated POST used by WebAuthn-compatible auth adapters. */
    internal suspend fun postAuthenticatedRaw(path: String, body: Any? = null): String =
        authenticatedRequest(HttpMethod.Post, path, body).bodyAsText()

    /** Raw unauthenticated POST used by auth flows that establish a new session. */
    internal suspend fun postUnauthenticatedRaw(path: String, body: Any? = null): String {
        val response = client.post("$baseUrl$path") {
            contentType(ContentType.Application.Json)
            if (body != null) setBody(body)
        }
        if (!response.status.isSuccess()) {
            throw ApiException(response.status.value, "Request failed (${response.status.value})")
        }
        return response.bodyAsText()
    }

    suspend inline fun <reified T> get(path: String): T =
        authenticatedRequest(HttpMethod.Get, path).body()

    suspend inline fun <reified T> patch(path: String, body: Any? = null): T =
        authenticatedRequest(HttpMethod.Patch, path, body).body()

    suspend fun post(path: String, body: Any? = null) {
        authenticatedRequest(HttpMethod.Post, path, body)
    }

    /** POST with a stable idempotency key so an offline replay cannot duplicate the write. */
    suspend fun postIdempotent(path: String, body: Any?, idempotencyKey: String) {
        authenticatedRequest(HttpMethod.Post, path, body, idempotencyKey = idempotencyKey)
    }

    suspend fun addPlayer(eventId: String, request: AddPlayerRequest, idempotencyKey: String) {
        postIdempotent("/api/events/$eventId/players", request, idempotencyKey)
    }

    suspend inline fun <reified T> postForResult(path: String, body: Any? = null): T =
        authenticatedRequest(HttpMethod.Post, path, body).body()

    /** Non-inline history boundary used by repositories and ViewModels. */
    suspend fun getGameHistory(path: String): GameHistory = get(path)

    /** Non-inline history boundary keeps score request calls mockable in unit tests. */
    suspend fun patchGameHistory(path: String, body: Any): GameHistory = patch(path, body)

    /** Create or retrieve the watch history for an event. */
    suspend fun createWatchGameHistory(eventId: String): WatchGameResponse =
        postForResult("/api/watch/events", mapOf("eventId" to eventId))

    suspend fun getTeams(eventId: String): TeamsResponse =
        get("/api/events/$eventId/teams")

    suspend fun fetchStakesPreview(eventId: String, request: StakesPreviewRequest): StakesPreviewResponse =
        postForResult("/api/events/$eventId/stakes-preview", request)

    /** Native app-open heartbeat (GH #1070) — idempotent per UTC day server-side. */
    suspend fun reportAppOpen() {
        authenticatedRequest(HttpMethod.Post, "/api/me/app-open", mapOf("platform" to "android", "appVersion" to BuildConfig.VERSION_NAME))
    }

    suspend fun getMvp(eventId: String, historyId: String): MvpResponse =
        get("/api/events/$eventId/history/$historyId/mvp")

    suspend fun getPostGameStatus(eventId: String): PostGameStatus =
        get("/api/events/$eventId/post-game-status")

    suspend fun castMvpVote(
        eventId: String,
        historyId: String,
        votedForPlayerId: String,
    ): MvpVoteResponse = postForResult(
        "/api/events/$eventId/history/$historyId/mvp-vote",
        mapOf("votedForPlayerId" to votedForPlayerId),
    )

    suspend fun updateTeams(eventId: String, request: UpdateTeamsRequest): TeamsResponse =
        patch("/api/events/$eventId/teams", request)

    /**
     * Start score tracking for an event: auto-creates today's game-history
     * record. Teams are optional — a solo organizer can begin scoring before
     * teams are set (history falls back to the event's default team names).
     * Idempotent — returns the existing record if one already exists for today.
     */
    suspend fun startWatchGame(eventId: String) {
        authenticatedRequest(HttpMethod.Post, "/api/watch/events", mapOf("eventId" to eventId))
    }

    /**
     * Sign in with Google on the watch: hand the Credential Manager ID token to
     * /api/auth/mobile-native, the same exchange the phone performs (#2270).
     */
    suspend fun exchangeGoogleToken(idToken: String): OAuthTokenResponse =
        postMobileNative(
            mapOf("action" to "google-id-token", "idToken" to idToken),
            "Google sign-in failed",
        )

    /**
     * Sign in with email/password. This is the wearer's second sign-in path, not
     * a dev shortcut: only the prefilled "Dev Login" button is gated on build
     * credentials, the form itself ships.
     */
    suspend fun signInWithEmail(email: String, password: String): OAuthTokenResponse =
        postMobileNative(
            mapOf("action" to "email-signin", "email" to email, "password" to password),
            "Sign-in failed",
        )

    /**
     * Fetch WebAuthn authentication options (+ the single-use challenge cookie)
     * for passkey sign-in (#2314): the first step of the same two-step bridge
     * the phone uses (#2311 PR-2). Returns null only when a successful response
     * cannot be parsed (missing options/cookie) — the "unavailable" fallback.
     * HTTP failures throw [ApiException] so the shared sign-in copy mapping can
     * tell a server error or rate limit from a rejected assertion.
     */
    suspend fun fetchPasskeySignInOptions(): PasskeySignInOptions? {
        val body = postMobileNativeResponse(
            mapOf("action" to "passkey-signin-options"),
            "Passkey sign-in failed",
        ).bodyAsText()
        return parsePasskeySignInOptions(body)
    }

    /**
     * Exchange a Credential Manager passkey assertion for app tokens (#2314):
     * the second bridge step, echoing the challenge cookie from
     * [fetchPasskeySignInOptions] verbatim. A rejected assertion surfaces as
     * [ApiException]; the caller maps it to wearer copy, never raw server text.
     */
    suspend fun exchangePasskeyAssertion(
        assertionJson: String,
        challengeCookie: String,
    ): OAuthTokenResponse = postMobileNativeText(
        buildPasskeySignInBody(assertionJson, challengeCookie),
        "Passkey sign-in failed",
    )

    /**
     * Native auth exchange — returns OAuth tokens directly, no session cookie
     * and no second round trip. Every failure is logged here, because the UI
     * only ever shows `Throwable.toSignInMessage()`.
     */
    private suspend fun postMobileNative(
        body: Map<String, String>,
        fallback: String,
    ): OAuthTokenResponse = postMobileNativeResponse(body, fallback).body()

    /** Raw-JSON variant for bodies whose values are not plain strings (the passkey assertion object). */
    private suspend fun postMobileNativeText(
        body: String,
        fallback: String,
    ): OAuthTokenResponse =
        postMobileNativeResponse(TextContent(body, ContentType.Application.Json), fallback).body()

    private suspend fun postMobileNativeResponse(
        body: Any,
        fallback: String,
    ): HttpResponse = try {
        val response = client.post("$baseUrl/api/auth/mobile-native") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        if (!response.status.isSuccess()) {
            val error = runCatching { response.body<MobileAuthError>() }.getOrNull()
            throw ApiException(
                response.status.value,
                error?.error ?: error?.message ?: "$fallback (${response.status.value})",
            )
        }
        response
    } catch (e: Exception) {
        Log.e(TAG, "Auth exchange failed: $fallback", e)
        throw e
    }

    private companion object {
        const val TAG = "WearApiClient"
    }
}

/** Error body from /api/auth/mobile-native; either field may carry the reason. */
@Serializable
private data class MobileAuthError(val error: String? = null, val message: String? = null)

/** Server passkey ceremony options + the challenge cookie to echo back (#2314, same bridge as phone #2311). */
data class PasskeySignInOptions(val requestJson: String, val challengeCookie: String)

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

class ApiException(val code: Int, message: String) : Exception(message)

/**
 * The refresh grant itself was rejected (#1343). A status code cannot identify
 * this: the token endpoint answers 400 `invalid_grant` for an expired, revoked
 * or rotated-beyond-reuse refresh token — the same shape as a business 400. So
 * the origin is typed here, and a reconnect after sign-out is never mistaken
 * for "server wins" and never wipes queued local data.
 */
class SessionExpiredException(message: String) : Exception(message)

/**
 * A failure worth queueing and replaying later (#1343): offline, a timeout, a
 * server hiccup, or an expired session. A 4xx we caused (bad input, forbidden,
 * conflict) and a deterministic local failure must surface instead.
 */
internal fun Throwable.isRetryableLater(): Boolean = when (this) {
    is SessionExpiredException -> true
    is ApiException -> code == 0 || code == 401 || code == 408 || code == 429 || code >= 500
    is java.io.IOException -> true
    else -> false
}

private val trustAllCerts = arrayOf<TrustManager>(object : X509TrustManager {
    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
    override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
})

private val trustAllSslContext: SSLContext by lazy {
    SSLContext.getInstance("TLS").apply {
        init(null, trustAllCerts, SecureRandom())
    }
}
