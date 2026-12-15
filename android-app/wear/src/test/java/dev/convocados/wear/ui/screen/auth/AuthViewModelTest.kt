package dev.convocados.wear.ui.screen.auth

import dev.convocados.wear.data.api.OAuthTokenResponse
import dev.convocados.wear.data.api.WearApiClient
import dev.convocados.wear.data.auth.OAuthTokens
import dev.convocados.wear.data.auth.WearGoogleSignIn
import dev.convocados.wear.data.auth.WearGoogleSignInResult
import dev.convocados.wear.data.auth.WearPasskeySignIn
import dev.convocados.wear.data.auth.WearPasskeySignInResult
import dev.convocados.wear.data.auth.WearRestoreCredentialCoordinator
import dev.convocados.wear.data.auth.WearTokenStore
import io.mockk.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AuthViewModelTest {

    private val tokenStore = mockk<WearTokenStore>(relaxed = true)
    private val googleSignIn = mockk<WearGoogleSignIn>(relaxed = true)
    private val passkeySignIn = mockk<WearPasskeySignIn>(relaxed = true)
    private val apiClient = mockk<WearApiClient>(relaxed = true)
    private val restoreCredentialCoordinator = mockk<WearRestoreCredentialCoordinator>(relaxed = true)
    private val testDispatcher = StandardTestDispatcher()

    private lateinit var viewModel: AuthViewModel

    private val isAuthenticatedFlow = MutableStateFlow(false)

    @Before
    fun setup() {
        Dispatchers.setMain(testDispatcher)
        every { tokenStore.isAuthenticated } returns isAuthenticatedFlow
        every { tokenStore.getServerUrl() } returns "https://convocados.cabeda.dev"
        viewModel = AuthViewModel(tokenStore, googleSignIn, passkeySignIn, apiClient, restoreCredentialCoordinator)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun `initial state has empty email and password`() {
        val state = viewModel.uiState.value
        assertEquals("", state.email)
        assertEquals("", state.password)
        assertFalse(state.showEmailLogin)
        assertFalse(state.isSigningIn)
        assertNull(state.error)
    }

    @Test
    fun `onEmailChanged updates email in state`() {
        viewModel.onEmailChanged("test@example.com")
        assertEquals("test@example.com", viewModel.uiState.value.email)
    }

    @Test
    fun `onPasswordChanged updates password in state`() {
        viewModel.onPasswordChanged("secret123")
        assertEquals("secret123", viewModel.uiState.value.password)
    }

    @Test
    fun `toggleEmailLogin switches to email login mode`() {
        viewModel.toggleEmailLogin()
        assertTrue(viewModel.uiState.value.showEmailLogin)
    }

    @Test
    fun `toggleEmailLogin toggles back to Google login`() {
        viewModel.toggleEmailLogin()
        assertTrue(viewModel.uiState.value.showEmailLogin)
        viewModel.toggleEmailLogin()
        assertFalse(viewModel.uiState.value.showEmailLogin)
    }

    @Test
    fun `toggleEmailLogin clears error`() {
        viewModel.toggleEmailLogin()
        viewModel.toggleEmailLogin()
        assertNull(viewModel.uiState.value.error)
    }

    @Test
    fun `loginWithEmail shows error when email is blank`() {
        viewModel.onEmailChanged("")
        viewModel.onPasswordChanged("password")
        viewModel.loginWithEmail()
        assertEquals("Please enter email and password", viewModel.uiState.value.error)
    }

    @Test
    fun `loginWithEmail shows error when password is blank`() {
        viewModel.onEmailChanged("test@example.com")
        viewModel.onPasswordChanged("")
        viewModel.loginWithEmail()
        assertEquals("Please enter email and password", viewModel.uiState.value.error)
    }

    @Test
    fun `loginWithEmail calls apiClient signInWithEmail and stores tokens`() = runTest {
        val tokenResponse = OAuthTokenResponse(
            accessToken = "access123",
            refreshToken = "refresh456",
            expiresIn = 3600,
        )
        coEvery { apiClient.signInWithEmail("test@example.com", "password123") } returns tokenResponse

        viewModel.onEmailChanged("test@example.com")
        viewModel.onPasswordChanged("password123")
        viewModel.loginWithEmail()
        advanceUntilIdle()

        val slot = slot<OAuthTokens>()
        verify { tokenStore.setTokens(capture(slot)) }
        assertEquals("access123", slot.captured.accessToken)
        assertEquals("refresh456", slot.captured.refreshToken)
    }

    @Test
    fun `loginWithEmail shows error on failure`() = runTest {
        coEvery { apiClient.signInWithEmail(any(), any()) } throws java.io.IOException("Network error")

        viewModel.onEmailChanged("test@example.com")
        viewModel.onPasswordChanged("password123")
        viewModel.loginWithEmail()
        advanceUntilIdle()

        assertEquals(
            "No network. Check the watch's connection.",
            viewModel.uiState.value.error,
        )
        assertFalse(viewModel.uiState.value.isSigningIn)
    }

    // #2270: the server's text belongs in logcat, never on the watch face.
    @Test
    fun `loginWithEmail never shows the server's raw text`() = runTest {
        coEvery { apiClient.signInWithEmail(any(), any()) } throws
            dev.convocados.wear.data.api.ApiException(500, "Internal server error")

        viewModel.onEmailChanged("test@example.com")
        viewModel.onPasswordChanged("password123")
        viewModel.loginWithEmail()
        advanceUntilIdle()

        assertEquals("Convocados is having trouble. Try again.", viewModel.uiState.value.error)
    }

    @Test
    fun `loginWithEmail rejects a wrong password with its own copy`() = runTest {
        coEvery { apiClient.signInWithEmail(any(), any()) } throws
            dev.convocados.wear.data.api.ApiException(401, "{\"code\":\"INVALID_EMAIL_OR_PASSWORD\"}")

        viewModel.onEmailChanged("test@example.com")
        viewModel.onPasswordChanged("wrong")
        viewModel.loginWithEmail()
        advanceUntilIdle()

        assertEquals("Wrong email or password.", viewModel.uiState.value.error)
    }

    @Test
    fun `loginWithEmail sets isSigningIn during request`() = runTest {
        coEvery { apiClient.signInWithEmail(any(), any()) } coAnswers {
            assertTrue(viewModel.uiState.value.isSigningIn)
            OAuthTokenResponse("a", "r", 3600)
        }

        viewModel.onEmailChanged("test@example.com")
        viewModel.onPasswordChanged("password123")
        viewModel.loginWithEmail()
        advanceUntilIdle()
    }

    @Test
    fun `signOut clears tokens`() {
        viewModel.signOut()
        verify { tokenStore.clearTokens() }
    }

    // ── Sign in with Google via Credential Manager ──────────────────────────

    private val activity = mockk<android.app.Activity>(relaxed = true)

    @Test
    fun `signInWithGoogle success clears the error and stops the spinner`() = runTest {
        coEvery { googleSignIn.signIn(activity) } returns WearGoogleSignInResult.Success

        viewModel.signInWithGoogle(activity)
        advanceUntilIdle()

        assertNull(viewModel.uiState.value.error)
        assertFalse(viewModel.uiState.value.isSigningIn)
    }

    // Dismissing the Credential Manager sheet must not read as a failure.
    @Test
    fun `signInWithGoogle cancellation stays silent`() = runTest {
        coEvery { googleSignIn.signIn(activity) } returns WearGoogleSignInResult.Cancelled

        viewModel.signInWithGoogle(activity)
        advanceUntilIdle()

        assertNull(viewModel.uiState.value.error)
    }

    @Test
    fun `signInWithGoogle without a Google account points at email sign-in`() = runTest {
        coEvery { googleSignIn.signIn(activity) } returns WearGoogleSignInResult.NoCredential

        viewModel.signInWithGoogle(activity)
        advanceUntilIdle()

        assertEquals(
            "No Google account on this watch. Use email sign-in.",
            viewModel.uiState.value.error,
        )
    }

    @Test
    fun `signInWithGoogle failure without a reason stays generic`() = runTest {
        coEvery { googleSignIn.signIn(activity) } returns WearGoogleSignInResult.Error(null)

        viewModel.signInWithGoogle(activity)
        advanceUntilIdle()

        assertEquals("Sign-in failed. Try again.", viewModel.uiState.value.error)
    }

    // #2270: the wearer gets mapped copy from WearGoogleSignIn, not the
    // exception's own text.
    @Test
    fun `signInWithGoogle surfaces the mapped reason`() = runTest {
        coEvery { googleSignIn.signIn(activity) } returns
            WearGoogleSignInResult.Error("Google rejected the sign-in. Try again.")

        viewModel.signInWithGoogle(activity)
        advanceUntilIdle()

        assertEquals(
            "Google rejected the sign-in. Try again.",
            viewModel.uiState.value.error,
        )
        assertFalse(viewModel.uiState.value.isSigningIn)
    }

    // ── Sign in with a passkey via Credential Manager (#2314, sign-in only) ──

    @Test
    fun `signInWithPasskey success clears the error, stops the spinner and arms restore`() = runTest {
        coEvery { passkeySignIn.signIn(activity) } returns WearPasskeySignInResult.Success

        viewModel.signInWithPasskey(activity)
        advanceUntilIdle()

        assertNull(viewModel.uiState.value.error)
        assertFalse(viewModel.uiState.value.isSigningIn)
        coVerify { restoreCredentialCoordinator.ensureCreated() }
    }

    // Dismissing the Credential Manager sheet must not read as a failure.
    @Test
    fun `signInWithPasskey cancellation stays silent`() = runTest {
        coEvery { passkeySignIn.signIn(activity) } returns WearPasskeySignInResult.Cancelled

        viewModel.signInWithPasskey(activity)
        advanceUntilIdle()

        assertNull(viewModel.uiState.value.error)
        assertFalse(viewModel.uiState.value.isSigningIn)
    }

    @Test
    fun `signInWithPasskey without a passkey points at Google or email`() = runTest {
        coEvery { passkeySignIn.signIn(activity) } returns WearPasskeySignInResult.NoCredential

        viewModel.signInWithPasskey(activity)
        advanceUntilIdle()

        assertEquals(
            "No passkey on this watch. Use Google or email sign-in.",
            viewModel.uiState.value.error,
        )
        assertFalse(viewModel.uiState.value.isSigningIn)
    }

    @Test
    fun `signInWithPasskey failure without a reason stays generic`() = runTest {
        coEvery { passkeySignIn.signIn(activity) } returns WearPasskeySignInResult.Error(null)

        viewModel.signInWithPasskey(activity)
        advanceUntilIdle()

        assertEquals("Sign-in failed. Try again.", viewModel.uiState.value.error)
    }

    // The mapped reason comes from WearPasskeySignIn, never raw server text.
    @Test
    fun `signInWithPasskey surfaces the mapped reason`() = runTest {
        coEvery { passkeySignIn.signIn(activity) } returns
            WearPasskeySignInResult.Error("Passkey rejected the sign-in. Try again.")

        viewModel.signInWithPasskey(activity)
        advanceUntilIdle()

        assertEquals(
            "Passkey rejected the sign-in. Try again.",
            viewModel.uiState.value.error,
        )
        assertFalse(viewModel.uiState.value.isSigningIn)
        coVerify(exactly = 0) { restoreCredentialCoordinator.ensureCreated() }
    }

    @Test
    fun `trySilentSignIn does nothing when already authenticated`() = runTest {
        isAuthenticatedFlow.value = true

        viewModel.trySilentSignIn(activity)
        advanceUntilIdle()

        coVerify(exactly = 0) { googleSignIn.trySilentSignIn(any()) }
    }

    @Test
    fun `trySilentSignIn stops the spinner when it cannot resolve silently`() = runTest {
        coEvery { googleSignIn.trySilentSignIn(activity) } returns false

        viewModel.trySilentSignIn(activity)
        advanceUntilIdle()

        assertFalse(viewModel.uiState.value.isSigningIn)
    }
}