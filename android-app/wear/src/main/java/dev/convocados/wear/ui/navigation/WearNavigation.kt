package dev.convocados.wear.ui.navigation

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.wear.compose.navigation.SwipeDismissableNavHost
import androidx.wear.compose.navigation.composable
import androidx.wear.compose.navigation.rememberSwipeDismissableNavController
import dev.convocados.wear.data.auth.WearGoogleSignIn
import dev.convocados.wear.data.auth.WearRestoreCredentialCoordinator
import dev.convocados.wear.data.auth.WearTokenStore
import dev.convocados.wear.data.local.QuickGameStore
import dev.convocados.wear.ui.ongoing.OngoingLaunch
import dev.convocados.wear.ui.ongoing.WearOngoingActivity
import dev.convocados.wear.ui.screen.auth.AuthScreen
import dev.convocados.wear.ui.screen.games.GamesScreen
import dev.convocados.wear.ui.screen.games.GamesViewModel
import dev.convocados.wear.ui.screen.history.HistoryScreen
import dev.convocados.wear.ui.screen.history.HistoryViewModel
import dev.convocados.wear.ui.screen.mvp.MvpVotingScreen
import dev.convocados.wear.ui.screen.mvp.MvpVotingViewModel
import dev.convocados.wear.ui.screen.quick.QuickScoreScreen
import dev.convocados.wear.ui.screen.quick.QuickScoreViewModel
import dev.convocados.wear.ui.screen.quick.QuickSetupScreen
import dev.convocados.wear.ui.screen.quick.SaveQuickGameScreen
import dev.convocados.wear.ui.screen.quick.SaveQuickGameViewModel
import dev.convocados.wear.ui.screen.recap.RecapScreen
import dev.convocados.wear.ui.screen.recap.RecapViewModel
import dev.convocados.wear.ui.screen.score.ScoreScreen
import dev.convocados.wear.ui.screen.score.ScoreViewModel
import dev.convocados.wear.ui.screen.settings.GameSettingsViewModel
import dev.convocados.wear.ui.screen.teams.AddPlayerScreen
import dev.convocados.wear.ui.screen.teams.AddPlayerViewModel
import dev.convocados.wear.ui.screen.teams.TeamsScreen
import dev.convocados.wear.ui.screen.teams.TeamsViewModel

import androidx.wear.compose.material3.AppScaffold
import kotlinx.coroutines.launch

@Composable
fun WearNavigation(
    tokenStore: WearTokenStore,
    googleSignIn: WearGoogleSignIn,
    restoreCredentialCoordinator: WearRestoreCredentialCoordinator,
    quickGameStore: QuickGameStore,
    launch: OngoingLaunch? = null,
    launchSeq: Int = 0,
) {
    val coroutineScope = rememberCoroutineScope()
    val context = LocalContext.current
    val navController = rememberSwipeDismissableNavController()
    val isAuthenticated by tokenStore.isAuthenticated.collectAsState()
    val activeQuickGame by quickGameStore.state.collectAsState()

    // Only the launch at first composition picks the start destination; later
    // intents (a re-tap of the chip while the app is alive) are navigated below.
    val initialLaunch = remember { launch }
    val startDestination = remember {
        startDestinationFor(isAuthenticated, initialLaunch)
    }

    LaunchedEffect(launchSeq) {
        val target = launch ?: return@LaunchedEffect
        if (!tokenStore.isAuthenticated.value) return@LaunchedEffect
        when {
            target.eventId != null -> {
                if (navController.currentDestination?.route != WearRoutes.SCORE) {
                    navController.navigate(WearRoutes.score(target.eventId)) { launchSingleTop = true }
                }
            }
            target.quickGame -> {
                if (navController.currentDestination?.route != WearRoutes.QUICK_SCORE) {
                    launchQuickGame(navController, "continue", null, null)
                }
            }
        }
    }

    AppScaffold {
        SwipeDismissableNavHost(
            navController = navController,
            startDestination = startDestination,
        ) {
            composable(WearRoutes.AUTH) {
                AuthScreen(
                    onAuthenticated = {
                        navController.navigate(WearRoutes.GAMES) {
                            popUpTo(WearRoutes.AUTH) { inclusive = true }
                        }
                    },
                    onQuickGame = {
                        navController.navigate(WearRoutes.QUICK_SETUP)
                    },
                )
            }

            composable(WearRoutes.GAMES) {
                val viewModel: GamesViewModel = hiltViewModel()
                GamesScreen(
                    viewModel = viewModel,
                    onGameSelected = { eventId ->
                        navController.navigate(WearRoutes.score(eventId))
                    },
                    onSignOut = {
                        coroutineScope.launch {
                            googleSignIn.signOut()
                            restoreCredentialCoordinator.clearCredentialState()
                        }
                        tokenStore.clearTokens()
                        navController.navigate(WearRoutes.AUTH) {
                            popUpTo(WearRoutes.GAMES) { inclusive = true }
                        }
                    },
                    onQuickGame = {
                        navController.navigate(WearRoutes.QUICK_SETUP)
                    },
                    onHistory = {
                        navController.navigate(WearRoutes.HISTORY)
                    },
                    continueQuickGame = activeQuickGame.isLive(System.currentTimeMillis()),
                    onContinueQuickGame = {
                        launchQuickGame(navController, "continue", null, null)
                    },
                    finishedQuickGame = activeQuickGame.isStarted && !activeQuickGame.isLive(System.currentTimeMillis()),
                    onViewFinishedQuickGame = {
                        launchQuickGame(navController, "continue", null, null)
                    },
                )
            }

            composable(WearRoutes.SCORE) { backStackEntry ->
                val eventId = backStackEntry.arguments?.getString("eventId") ?: return@composable
                val viewModel: ScoreViewModel = hiltViewModel()
                ScoreScreen(
                    eventId = eventId,
                    viewModel = viewModel,
                    onTeams = {
                        navController.navigate(WearRoutes.teams(eventId))
                    },
                    // Finish lands on the post-game recap (score + share), not
                    // straight back to Games. Swipe-dismissing the recap
                    // returns here, so scoring can still be corrected; the
                    // ongoing activity stays live until the recap's Done.
                    onFinish = {
                        navController.navigate(WearRoutes.recap(eventId))
                    },
                )
            }

            composable(WearRoutes.RECAP) { backStackEntry ->
                val eventId = backStackEntry.arguments?.getString("eventId") ?: return@composable
                val viewModel: RecapViewModel = hiltViewModel()
                RecapScreen(
                    viewModel = viewModel,
                    eventId = eventId,
                    onDone = {
                        WearOngoingActivity.stop(context)
                        finishRecap(navController)
                    },
                )
            }

            composable(WearRoutes.TEAMS) { backStackEntry ->
                val eventId = backStackEntry.arguments?.getString("eventId") ?: return@composable
                val viewModel: TeamsViewModel = hiltViewModel()
                val settingsViewModel: GameSettingsViewModel = hiltViewModel()
                TeamsScreen(
                    eventId = eventId,
                    viewModel = viewModel,
                    settingsViewModel = settingsViewModel,
                    onDone = { navController.popBackStack() },
                    onKickoff = { navController.popBackStack() },
                    onAddPlayer = {
                        navController.navigate(WearRoutes.addPlayer(eventId))
                    },
                )
            }

            composable(WearRoutes.ADD_PLAYER) { backStackEntry ->
                val eventId = backStackEntry.arguments?.getString("eventId") ?: return@composable
                val viewModel: AddPlayerViewModel = hiltViewModel()
                val settingsViewModel: GameSettingsViewModel = hiltViewModel()
                AddPlayerScreen(
                    eventId = eventId,
                    viewModel = viewModel,
                    settingsViewModel = settingsViewModel,
                    onDone = { navController.popBackStack() },
                )
            }

            composable(WearRoutes.QUICK_SETUP) {
                QuickSetupScreen(
                    activeGame = activeQuickGame.takeIf { it.isStarted },
                    onStart = { duration, alarmInterval, sport ->
                        launchQuickGame(navController, "new", duration, alarmInterval, sport)
                    },
                    onContinue = {
                        launchQuickGame(navController, "continue", null, null)
                    },
                    onRestart = {
                        launchQuickGame(navController, "restart", null, null)
                    },
                )
            }

            composable(WearRoutes.QUICK_SCORE) { backStackEntry ->
                val viewModel: QuickScoreViewModel = hiltViewModel()
                val mode = backStackEntry.savedStateHandle.get<String>("quickMode")
                val duration = backStackEntry.savedStateHandle.get<Int>("duration")
                val alarmInterval = backStackEntry.savedStateHandle.get<Int>("alarmInterval")
                val sport = backStackEntry.savedStateHandle.get<String>("sport")
                LaunchedEffect(mode) {
                    when (mode) {
                        "new" -> viewModel.startNew(duration ?: 60, alarmInterval ?: 10, sport ?: "standard")
                        "restart" -> viewModel.restart()
                        else -> viewModel.continueGame()
                    }
                }
                QuickScoreScreen(
                    viewModel = viewModel,
                    onEnd = {
                        viewModel.endGame()
                        WearOngoingActivity.stop(context)
                        navController.popBackStack()
                    },
                    onRestart = {
                        viewModel.restart()
                    },
                    onSave = {
                        navController.navigate(WearRoutes.SAVE_QUICK)
                    },
                )
            }

            composable(WearRoutes.SAVE_QUICK) {
                val viewModel: SaveQuickGameViewModel = hiltViewModel()
                SaveQuickGameScreen(
                    viewModel = viewModel,
                    onDone = {
                        if (viewModel.uiState.value.saved) {
                            WearOngoingActivity.stop(context)
                            finishQuickGame(navController)
                        } else {
                            navController.popBackStack()
                        }
                    },
                )
            }

            composable(WearRoutes.HISTORY) {
                val viewModel: HistoryViewModel = hiltViewModel()
                HistoryScreen(
                    viewModel = viewModel,
                    onHistorySelected = { eventId, historyId ->
                        navController.navigate(WearRoutes.mvp(eventId, historyId))
                    },
                )
            }

            composable(WearRoutes.MVP) { backStackEntry ->
                val eventId = backStackEntry.arguments?.getString("eventId") ?: return@composable
                val historyId = backStackEntry.arguments?.getString("historyId") ?: return@composable
                val viewModel: MvpVotingViewModel = hiltViewModel()
                MvpVotingScreen(
                    eventId = eventId,
                    historyId = historyId,
                    viewModel = viewModel,
                )
            }
        }
    }
}

/**
 * The start destination for a launch. A live-game or quick-game ongoing chip
 * deep-links straight into the running session instead of the games list, so
 * reopening the app resumes scoring.
 */
internal fun startDestinationFor(isAuthenticated: Boolean, launch: OngoingLaunch?): String =
    when {
        !isAuthenticated -> WearRoutes.AUTH
        launch?.eventId != null -> WearRoutes.score(launch.eventId)
        launch?.quickGame == true -> WearRoutes.QUICK_SCORE
        else -> WearRoutes.GAMES
    }

/** Return to Games after a successful quick-game save, removing the quick-game flow. */
internal fun finishQuickGame(navController: androidx.navigation.NavController) = popToGames(navController)

/**
 * Leave the recap for Games, removing the score and recap entries above it —
 * the game is closed, so there is nothing to swipe back to. A launch that
 * deep-linked straight into the score screen has no Games entry to pop to, so
 * it is created instead (the quick-game save's fallback, shared).
 */
internal fun finishRecap(navController: androidx.navigation.NavController) = popToGames(navController)

private fun popToGames(navController: androidx.navigation.NavController) {
    if (navController.popBackStack(WearRoutes.GAMES, false)) return

    navController.navigate(
        WearRoutes.GAMES,
        androidx.navigation.NavOptions.Builder()
            .setPopUpTo(WearRoutes.AUTH, true, false)
            .build(),
    )
}

/** Navigate to the quick score, tagging the entry with how to (re)start it. */
private fun launchQuickGame(
    navController: androidx.navigation.NavController,
    mode: String,
    duration: Int?,
    alarmInterval: Int?,
    sport: String? = null,
) {
    navController.navigate(WearRoutes.QUICK_SCORE) {
        popUpTo(WearRoutes.QUICK_SETUP) { inclusive = true }
    }
    val handle = navController.currentBackStackEntry?.savedStateHandle ?: return
    handle["quickMode"] = mode
    if (duration != null) handle["duration"] = duration
    if (alarmInterval != null) handle["alarmInterval"] = alarmInterval
    if (sport != null) handle["sport"] = sport
}
