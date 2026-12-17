package dev.convocados.data.auth

import android.content.Context
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.security.GeneralSecurityException
import javax.inject.Inject
import javax.inject.Singleton

data class OAuthTokens(
    val accessToken: String,
    val refreshToken: String,
    val expiresAt: Long,
)

@Singleton
// androidx.security-crypto (EncryptedSharedPreferences/MasterKey) is deprecated
// with no drop-in replacement — Google now recommends DataStore plus your own
// Keystore-managed key, or equivalent. Migrating is a security-sensitive change
// (it re-homes stored OAuth tokens), so it is tracked separately rather than
// folded into this warning cleanup. Suppress only at the call sites below.
@Suppress("DEPRECATION")
class TokenStore @Inject constructor(@ApplicationContext context: Context) : OAuthTokenStorage {

    private val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()

    private val prefs = try {
        createEncryptedPrefs(context)
    } catch (e: Exception) {
        Log.e("TokenStore", "Failed to initialize EncryptedSharedPreferences, clearing and retrying", e)
        // Delete the corrupted preferences file and retry
        context.deleteSharedPreferences("convocados_tokens")
        createEncryptedPrefs(context)
    }

    private fun createEncryptedPrefs(context: Context) = EncryptedSharedPreferences.create(
        context,
        "convocados_tokens",
        masterKey,
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )

    private val _isAuthenticated = MutableStateFlow(getTokens() != null)
    val isAuthenticated: StateFlow<Boolean> = _isAuthenticated

    override fun getTokens(): OAuthTokens? {
        val access = prefs.getString("access_token", null) ?: return null
        val refresh = prefs.getString("refresh_token", null) ?: return null
        val expires = prefs.getLong("expires_at", 0)
        return OAuthTokens(access, refresh, expires)
    }

    override fun setTokens(tokens: OAuthTokens) {
        prefs.edit()
            .putString("access_token", tokens.accessToken)
            .putString("refresh_token", tokens.refreshToken)
            .putLong("expires_at", tokens.expiresAt)
            .apply()
        _isAuthenticated.value = true
    }

    override fun clearTokens() {
        prefs.edit().clear().apply()
        _isAuthenticated.value = false
    }

    /**
     * PKCE verifier for a browser sign-in in progress. It must survive the
     * browser round trip (and process death), so it lives beside the tokens but
     * is never sent until the code is exchanged at /api/auth/mobile-callback.
     */
    fun setPkceVerifier(verifier: String) {
        prefs.edit().putString("pkce_verifier", verifier).apply()
    }

    fun getPkceVerifier(): String? = prefs.getString("pkce_verifier", null)

    fun clearPkceVerifier() {
        prefs.edit().remove("pkce_verifier").apply()
    }

    fun isExpired(): Boolean {
        val tokens = getTokens() ?: return true
        return System.currentTimeMillis() >= tokens.expiresAt - 60_000
    }

    override fun getServerUrl(): String {
        return prefs.getString("server_url", null) ?: DEFAULT_SERVER_URL
    }

    fun setServerUrl(url: String) {
        prefs.edit().putString("server_url", url).apply()
    }

    companion object {
        const val DEFAULT_SERVER_URL = "https://convocados.cabeda.dev"
    }
}
