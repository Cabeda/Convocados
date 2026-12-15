package dev.convocados.wear.ui.screen.auth

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import android.app.RemoteInput
import android.content.Intent
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Bundle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.wear.compose.material3.*
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.lazy.rememberTransformationSpec
import androidx.wear.compose.material3.lazy.transformedHeight
import androidx.wear.input.RemoteInputIntentHelper
import dev.convocados.wear.BuildConfig
import dev.convocados.wear.ui.roundListInset
import dev.convocados.wear.ui.WearListChip
import dev.convocados.wear.ui.squareHorizontalPadding
import dev.convocados.wear.ui.roundListContentPadding
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.R
import dev.convocados.wear.ui.theme.TextMuted

@Composable
fun AuthScreen(
    onAuthenticated: () -> Unit,
    onQuickGame: () -> Unit = {},
    viewModel: AuthViewModel = hiltViewModel(),
) {
    val isAuthenticated by viewModel.isAuthenticated.collectAsState()
    val uiState by viewModel.uiState.collectAsState()
    val columnState = rememberTransformingLazyColumnState()
    val transformationSpec = rememberTransformationSpec()
    val activity = LocalContext.current.findActivity()

    LaunchedEffect(isAuthenticated) {
        if (isAuthenticated) onAuthenticated()
    }

    // Credential Manager resolves a stored Google account through an Activity.
    // Best-effort: on failure the normal sign-in button is shown instead.
    LaunchedEffect(activity) {
        if (activity != null) viewModel.trySilentSignIn(activity)
    }

    // Dev-only: prefill credentials from .env.wear
    val devEmail = if (BuildConfig.DEBUG) BuildConfig.WEAR_DEV_EMAIL else ""
    val devPassword = if (BuildConfig.DEBUG) BuildConfig.WEAR_DEV_PASSWORD else ""
    val hasDevCreds = devEmail.isNotBlank() && devPassword.isNotBlank()

    Box(
        Modifier
            .fillMaxSize()
            .roundBezelClip(),
    ) {
        ScreenScaffold(scrollState = columnState) { contentPadding ->
            TransformingLazyColumn(
                state = columnState,
                contentPadding = roundListContentPadding(contentPadding),
                modifier = Modifier.fillMaxSize(),
            ) {
                item {
                    // ListHeader morphs with the scroll and reserves top bezel
                    // inset so the title is never clipped on round screens.
                    ListHeader(
                        modifier = Modifier
                            .fillMaxWidth()
                            .transformedHeight(this, transformationSpec)
                            .minimumVerticalContentPadding(ListHeaderDefaults.minimumTopListContentPadding),
                        transformation = SurfaceTransformation(transformationSpec),
                    ) {
                        Text(
                            text = stringResource(R.string.app_name),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                           }
    }

                if (uiState.showEmailLogin) {
                    // --- Email Login Form (using Wear OS RemoteInput) ---
                    item {
                        val emailLauncher = rememberLauncherForActivityResult(
                            ActivityResultContracts.StartActivityForResult()
                        ) { result ->
                            result.data?.let { data ->
                                val results = RemoteInput.getResultsFromIntent(data)
                                results?.getCharSequence("email")?.toString()?.let {
                                    viewModel.onEmailChanged(it)
                                }
                            }
                        }

                        val passwordLauncher = rememberLauncherForActivityResult(
                            ActivityResultContracts.StartActivityForResult()
                        ) { result ->
                            result.data?.let { data ->
                                val results = RemoteInput.getResultsFromIntent(data)
                                results?.getCharSequence("password")?.toString()?.let {
                                    viewModel.onPasswordChanged(it)
                                }
                            }
                        }

                        Column(
                            Modifier
                                .fillMaxWidth()
                                .roundListInset()
                                .squareHorizontalPadding(10.dp),
                        ) {
                            // Email input row: a WearListChip, not a Button —
                            // the typed address is unbounded user content and
                            // must stay fully readable to verify before signing
                            // in; a Button ellipsises it inside the pill. The
                            // parent Column insets (round/square), hence
                            // inset = false.
                            WearListChip(
                                onClick = {
                                    val remoteInput = RemoteInput.Builder("email")
                                        .setLabel("Email")
                                        .build()
                                    val intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
                                    RemoteInputIntentHelper.putRemoteInputsExtra(intent, listOf(remoteInput))
                                    intent.putExtra("android.text.InputType", android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS)
                                    emailLauncher.launch(intent)
                                },
                                inset = false,
                                label = {
                                    Text(
                                        text = uiState.email.ifBlank { "Email" },
                                        style = MaterialTheme.typography.labelMedium,
                                    )
                                },
                            )

                            Spacer(Modifier.height(6.dp))

                            // Password input button
                            Button(
                                onClick = {
                                    val remoteInput = RemoteInput.Builder("password")
                                        .setLabel("Password")
                                        .build()
                                    val intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
                                    RemoteInputIntentHelper.putRemoteInputsExtra(intent, listOf(remoteInput))
                                    intent.putExtra("android.text.InputType", android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD)
                                    passwordLauncher.launch(intent)
                                },
                                modifier = Modifier.fillMaxWidth(),
                                colors = ButtonDefaults.filledTonalButtonColors(),
                            ) {
                                Text(
                                    text = if (uiState.password.isBlank()) "Password" else "••••••••",
                                    style = MaterialTheme.typography.labelMedium,
                                )
                            }
                        }
                    }

                    item {
                        Button(
                            onClick = { viewModel.loginWithEmail() },
                            modifier = Modifier.fillMaxWidth().roundListInset().padding(top = 8.dp),
                            enabled = !uiState.isSigningIn
                        ) {
                            Text(stringResource(R.string.sign_in_email))
                        }
                    }

                    // Dev-only: one-tap login with pre-filled credentials
                    if (hasDevCreds) {
                        item {
                            Button(
                                onClick = {
                                    viewModel.onEmailChanged(devEmail)
                                    viewModel.onPasswordChanged(devPassword)
                                    viewModel.loginWithEmail()
                                },
                                modifier = Modifier.fillMaxWidth().roundListInset(),
                                colors = ButtonDefaults.filledTonalButtonColors(),
                            ) {
                                Text(text = "Dev Login")
                            }
                        }
                    }

                    item {
                        TextButton(
                            onClick = { viewModel.toggleEmailLogin() },
                            modifier = Modifier.fillMaxWidth().roundListInset(),
                        ) {
                            Text("Back to Google", style = MaterialTheme.typography.labelSmall)
                        }
                    }

                } else {
                    // --- Primary Google Login ---
                    item { Spacer(modifier = Modifier.height(8.dp)) }

                    item {
                        if (uiState.isSigningIn) {
                            CircularProgressIndicator(modifier = Modifier.size(24.dp))
                        } else {
                            Button(
                                onClick = { activity?.let { viewModel.signInWithGoogle(it) } },
                                modifier = Modifier.fillMaxWidth().roundListInset(),
                                enabled = activity != null,
                                label = { Text(stringResource(R.string.sign_in_google)) }
                            )
                        }
                    }

                    // Passkey sign-in (#2314): secondary to Google, like the
                    // phone's outlined button under its Google button. Hidden
                    // while any sign-in is in flight (the spinner above owns
                    // that state); sign-in only — passkeys are created on web.
                    if (!uiState.isSigningIn) {
                        item {
                            Button(
                                onClick = { activity?.let { viewModel.signInWithPasskey(it) } },
                                modifier = Modifier.fillMaxWidth().roundListInset(),
                                enabled = activity != null,
                                colors = ButtonDefaults.filledTonalButtonColors(),
                            ) {
                                Text(stringResource(R.string.sign_in_passkey))
                            }
                        }
                    }

                    item {
                        TextButton(
                            onClick = { viewModel.toggleEmailLogin() },
                            modifier = Modifier.fillMaxWidth().roundListInset()
                        ) {
                            Text("Use Email/Password", style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }

                uiState.error?.let { error ->
                    item {
                        Text(
                            text = error,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.error,
                            textAlign = TextAlign.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .roundListInset()
                                .squareHorizontalPadding(10.dp)
                        )
                    }
                }

                item {
                    Spacer(modifier = Modifier.height(8.dp))
                    Button(
                        onClick = onQuickGame,
                        // Bottom bezel inset so release builds (no backend
                        // selector below) don't clip this last item on round.
                        modifier = Modifier.fillMaxWidth().roundListInset().minimumVerticalContentPadding(
                            ButtonDefaults.minimumVerticalListContentPadding
                        ),
                        colors = ButtonDefaults.filledTonalButtonColors(),
                    ) {
                        Text(stringResource(R.string.quick_game))
                    }
                }

                // Dev-only: backend selector
                if (BuildConfig.DEBUG) {
                    item { BackendSelector(viewModel) }
                }
            }
    
 }
    }
}

/**
 * Lets the user toggle between the production backend and localhost.
 * Only shown in debug builds.
 */
@Composable
private fun BackendSelector(viewModel: AuthViewModel) {
    var expanded by remember { mutableStateOf(false) }
    var serverUrl by remember { mutableStateOf(viewModel.getServerUrl()) }
    val isLocal = serverUrl.contains("10.0.2.2") || serverUrl.contains("localhost")

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.padding(bottom = 16.dp),
    ) {
        Button(
            onClick = { expanded = !expanded },
            modifier = Modifier.fillMaxWidth().roundListInset(),
            colors = ButtonDefaults.filledTonalButtonColors(),
        ) {
            Text(
                text = stringResource(R.string.server_settings),
                style = MaterialTheme.typography.labelSmall,
            )
        }

        if (expanded) {
            Spacer(modifier = Modifier.height(8.dp))
            Button(
                onClick = {
                    val newUrl = if (isLocal) "https://convocados.cabeda.dev" else "http://10.0.2.2:4321"
                    serverUrl = newUrl
                    viewModel.setServerUrl(newUrl)
                },
                modifier = Modifier.fillMaxWidth().roundListInset(),
            ) {
                Text(
                    text = stringResource(if (isLocal) R.string.set_to_prod else R.string.set_to_local),
                    style = MaterialTheme.typography.labelSmall,
                )
            }
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = serverUrl,
                style = MaterialTheme.typography.labelSmall,
                color = TextMuted,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** Compose's LocalContext can be a wrapper; Credential Manager needs the Activity. */
private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
