package dev.convocados.ui.navigation

import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.animation.SharedTransitionScope
import androidx.navigation.NavDestination
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffoldDefaults
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.SportsScore
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.navigation.NavController
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import dev.convocados.BuildConfig
import dev.convocados.R
import dev.convocados.ui.screen.login.LoginScreen
import dev.convocados.ui.screen.games.GamesScreen
import dev.convocados.ui.screen.stats.StatsScreen
import dev.convocados.ui.screen.profile.ProfileScreen
import dev.convocados.ui.screen.create.CreateEventScreen
import dev.convocados.ui.screen.event.EventDetailScreen
import dev.convocados.ui.screen.publicgames.PublicGamesScreen
import dev.convocados.ui.screen.settings.EventSettingsScreen
import dev.convocados.ui.screen.rankings.RankingsScreen
import dev.convocados.ui.screen.seasons.SeasonDetailScreen
import dev.convocados.ui.screen.seasons.SeasonsListScreen
import dev.convocados.ui.screen.payments.PaymentsScreen
import dev.convocados.ui.screen.attendance.AttendanceScreen
import dev.convocados.ui.screen.log.EventLogScreen
import dev.convocados.ui.screen.notifications.NotificationPrefsScreen
import dev.convocados.ui.screen.user.UserProfileScreen
import dev.convocados.ui.screen.history.HistoryDetailScreen
import dev.convocados.ui.screen.history.EventHistoryScreen
import dev.convocados.ui.screen.history.EventHistoryScreen
import dev.convocados.ui.screen.map.MapPickerScreen
import dev.convocados.ui.screen.invite.InviteScreen
import dev.convocados.util.openInCustomTab

data class BottomNavItem(val route: String, val label: String, val icon: @Composable () -> Unit)

/**
 * Back that always moves somewhere: pop when there is somewhere to pop to, else go to the fallback.
 * A signed-out event link is the graph root (#2182), where a plain `popBackStack()` returns false and
 * the header arrow would be a dead control — there, the fallback is Login (Games needs a session).
 */
fun backOrFallback(navController: NavController, fallbackRoute: String) {
    if (!navController.popBackStack()) {
        navController.navigate(fallbackRoute) { launchSingleTop = true }
    }
}

@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
fun AppNavigation(
    isAuthenticated: Boolean,
    isReady: Boolean,
    serverUrl: String,
    deepLink: String? = null,
    processingAuth: Boolean = false,
) {
    val navController = rememberNavController()
    val context = LocalContext.current

    // Fixed for the life of this composition. Recomputing it when
    // isAuthenticated flipped rebuilt the NavHost graph and reset the back
    // stack, which wiped a deep link that had just been honored — an invite
    // opened while signed out died here after sign-in. Post-auth navigation is
    // owned by the effects below, not by replumbing the graph (ADR-0012).
    val startDestination = remember {
        DeepLink.startRoute(isAuthenticated, processingAuth, deepLink)
    }

    val initialOpenPayment = DeepLink.shouldAutoOpenPayment(deepLink ?: "")
    var pendingAutoOpenPayment by rememberSaveable(deepLink) { mutableStateOf(initialOpenPayment) }
    val initialOpenShare = DeepLink.shouldAutoOpenShare(deepLink ?: "")
    var pendingAutoOpenShare by rememberSaveable(deepLink) { mutableStateOf(initialOpenShare) }

    // Handle deep link navigation
    LaunchedEffect(deepLink, isAuthenticated) {
        if (deepLink == null) return@LaunchedEffect
        if (!isAuthenticated) {
            // A signed-out event link is the guest entry itself, not a login wall (#2182).
            val guestRoute = DeepLink.guestEventRoute(deepLink)
            if (guestRoute != null) {
                navController.navigate(guestRoute) { launchSingleTop = true }
                return@LaunchedEffect
            }
            // Keep the debug demo entry that existed before the guest path.
            if (!(dev.convocados.BuildConfig.DEBUG && deepLink.contains("/demo"))) return@LaunchedEffect
        }
        // Arriving from sign-in: replace the Login wall with Games first, so
        // Back from the deep-linked screen returns to the app, not sign-in.
        // This runs before the payment branch, which leaves the nav graph —
        // otherwise a signed-out payer stays on an authenticated Login (#1722).
        val onLogin = navController.currentBackStackEntry?.destination?.route == Route.Login.route
        val action = DeepLink.actionFor(deepLink, serverUrl, onLogin) ?: return@LaunchedEffect
        if (action.replacesLoginWall) {
            navController.navigate(Route.Games.route) {
                popUpTo(Route.Login.route) { inclusive = true }
                launchSingleTop = true
            }
        }
        when (action) {
            is DeepLinkAction.Navigate -> navController.navigate(action.route) { launchSingleTop = true }
            // Android has no payment editor; open the web card the push points at
            // rather than landing on a profile screen that cannot submit it (#1722).
            is DeepLinkAction.OpenWebPaymentDetails -> context.openInCustomTab(action.url)
        }
    }

    // Navigate to games when auth completes (after processingAuth flips to false)
    LaunchedEffect(isAuthenticated, processingAuth) {
        if (isAuthenticated && !processingAuth) {
            // A pending deep link owns the post-auth destination (ADR-0012);
            // sending Games here would race it, and the graph no longer resets
            // to rescue the link.
            if (DeepLink.deepLinkToRoute(deepLink ?: "") != null) return@LaunchedEffect
            val currentRoute = navController.currentBackStackEntry?.destination?.route
            if (currentRoute == Route.Login.route) {
                navController.navigate(Route.Games.route) {
                    popUpTo(Route.Login.route) { inclusive = true }
                }
            }
        }
    }

    val bottomItems = listOf(
        BottomNavItem(Route.Games.route, stringResource(R.string.games_tab)) {
            Icon(Icons.Default.SportsScore, contentDescription = stringResource(R.string.games_tab))
        },
        BottomNavItem(Route.Stats.route, stringResource(R.string.stats)) {
            Icon(Icons.Default.BarChart, contentDescription = stringResource(R.string.stats))
        },
        BottomNavItem(Route.Profile.route, stringResource(R.string.profile)) {
            Icon(Icons.Default.Person, contentDescription = stringResource(R.string.profile))
        },
    )

    val navBackStackEntry by navController.currentBackStackEntryAsState()
    // Explicit nullable type — `destination` comes from a Java getter, so the
    // inferred platform type makes K2's nullability analysis inconsistent.
    val currentDestination: NavDestination? = navBackStackEntry?.destination
    fun inDestination(route: String) =
        currentDestination?.hierarchy?.any { it.route == route } == true
    val showBottomBar = bottomItems.any { inDestination(it.route) }

    // Adaptive navigation: bottom bar on phones, navigation rail/drawer on larger
    // windows (tablets, foldables, landscape). NavigationSuiteScaffold also applies
    // the correct window insets automatically.
    NavigationSuiteScaffold(
        navigationSuiteItems = {
            if (showBottomBar) {
                bottomItems.forEach { item ->
                    val selected = inDestination(item.route)
                    item(
                        selected = selected,
                        onClick = {
                            navController.navigate(item.route) {
                                popUpTo(navController.graph.findStartDestination().id) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        },
                        icon = item.icon,
                        label = { Text(item.label) },
                    )
                }
            }
        },
        layoutType = if (showBottomBar) {
            NavigationSuiteScaffoldDefaults.calculateFromAdaptiveInfo(currentWindowAdaptiveInfoV2())
        } else {
            NavigationSuiteType.None
        },
    ) {
        SharedTransitionLayout {
            NavHost(
                navController = navController,
                startDestination = startDestination,
            ) {
                composable(Route.Login.route) {
                    // ADR-0012: post-login navigation is owned by the LaunchedEffect
                    // below. LoginScreen no longer needs the onLoginSuccess callback —
                    // signin happens in a Custom Tab, and the result (isAuthenticated flip)
                    // is what triggers the route change.
                    LoginScreen()
                }
                composable(Route.Games.route) {
                    AdaptiveGamesRoute(
                        onCompactEventClick = { eventId ->
                            val shouldOpenPayment = DeepLink.shouldAutoOpenPaymentForEvent(
                                pending = pendingAutoOpenPayment,
                                targetEventId = eventId,
                                deepLink = deepLink ?: "",
                            )
                            if (shouldOpenPayment) pendingAutoOpenPayment = false
                            val route = Route.EventDetail.create(eventId) +
                                if (shouldOpenPayment) "?action=pay" else ""
                            navController.navigate(route)
                        },
                        onPayments = { navController.navigate(Route.EventPayments.create(it)) },
                        onCreateClick = { navController.navigate(Route.CreateEvent.create()) },
                        onQuickAdd = { navController.navigate(Route.CreateEvent.create(quick = true)) },
                        onPublicClick = { navController.navigate(Route.PublicGames.route) },
                        onOpenSettings = { navController.navigate(Route.EventSettings.create(it)) },
                        initialSelectedEventId = DeepLink.eventId(deepLink ?: ""),
                        detailContent = { eventId, onClose ->
                            EventDetailScreen(
                                eventId = eventId,
                                autoOpenPay = DeepLink.shouldAutoOpenPaymentForEvent(
                                    pending = pendingAutoOpenPayment,
                                    targetEventId = eventId,
                                    deepLink = deepLink ?: "",
                                ),
                                onAutoOpenPaymentConsumed = { pendingAutoOpenPayment = false },
                                autoOpenShare = DeepLink.shouldAutoOpenShareForEvent(
                                    pending = pendingAutoOpenShare,
                                    targetEventId = eventId,
                                    deepLink = deepLink ?: "",
                                ),
                                onAutoOpenShareConsumed = { pendingAutoOpenShare = false },
                                onBack = onClose,
                                onSignIn = { navController.navigate(Route.Login.route) },
                                onPlanAnother = { navController.navigate(Route.CreateEvent.create()) },
                                onSettings = { navController.navigate(Route.EventSettings.create(eventId)) },
                                onRankings = { navController.navigate(Route.EventRankings.create(eventId)) },
                                onSeasons = { navController.navigate(Route.EventSeasons.create(eventId)) },
                                onSeasonDetail = { seasonId -> navController.navigate(Route.SeasonDetail.create(eventId, seasonId)) },
                                onPayments = { navController.navigate(Route.EventPayments.create(eventId)) },
                                onLog = { navController.navigate(Route.EventLog.create(eventId)) },
                                onAttendance = { navController.navigate(Route.EventAttendance.create(eventId)) },
                                onNotificationPrefs = { navController.navigate(Route.NotificationPrefs.route) },
                                onUserClick = { navController.navigate(Route.UserProfile.create(it)) },
                                onHistoryClick = { historyId -> navController.navigate(Route.HistoryDetail.create(eventId, historyId)) },
                                onAllHistory = { navController.navigate(Route.EventHistory.create(eventId)) },
                                onBackToGames = onClose,
                                sharedTransitionScope = this@SharedTransitionLayout,
                                animatedVisibilityScope = this@composable,
                            )
                        },
                        sharedTransitionScope = this@SharedTransitionLayout,
                        animatedVisibilityScope = this@composable,
                    )
                }
                composable(Route.Stats.route) {
                    StatsScreen(onEventClick = { navController.navigate(Route.EventDetail.create(it)) })
                }
                composable(Route.Profile.route) {
                    ProfileScreen(
                        onLogout = {
                            navController.navigate(Route.Login.route) {
                                popUpTo(0) { inclusive = true }
                            }
                        },
                        onNotificationPrefs = { navController.navigate(Route.NotificationPrefs.route) },
                    )
                }
                composable(
                    Route.CreateEvent.PATTERN,
                    arguments = listOf(navArgument("quick") { type = NavType.BoolType; defaultValue = false }),
                ) { backStackEntry ->
                    // The map picker returns its pin through this entry's
                    // savedStateHandle; without reading it back the chosen
                    // coordinates were silently dropped (#map-picker bug).
                    val pickedLat = backStackEntry.savedStateHandle.get<Double>("pickedLat")
                    val pickedLng = backStackEntry.savedStateHandle.get<Double>("pickedLng")
                    val pickedPlace = backStackEntry.savedStateHandle.get<String>("pickedPlace")
                    val quick = backStackEntry.arguments?.getBoolean("quick") ?: false
                    CreateEventScreen(
                        quick = quick,
                        onCreated = { id ->
                            // #1166: a quick game is unlisted, so the next step is
                            // sharing its link — mirror web's ?created=1 nudge.
                            val target = postCreateTarget(id, quick)
                            navController.navigate(target.route) {
                                popUpTo(target.popUpTo) { inclusive = target.inclusive }
                            }
                        },
                        onBack = { navController.popBackStack() },
                        onPickMap = { lat, lng -> navController.navigate(Route.MapPicker.create(lat, lng)) },
                        pickedLat = pickedLat,
                        pickedLng = pickedLng,
                        pickedPlaceName = pickedPlace,
                    )
                }
                composable(
                    Route.MapPicker().route,
                    arguments = listOf(
                        navArgument("lat") { type = NavType.StringType; nullable = true; defaultValue = null },
                        navArgument("lng") { type = NavType.StringType; nullable = true; defaultValue = null },
                    ),
                ) { entry ->
                    val startLat = entry.arguments?.getString("lat")?.toDoubleOrNull()
                    val startLng = entry.arguments?.getString("lng")?.toDoubleOrNull()
                    MapPickerScreen(
                        initialLat = startLat ?: 38.7223,
                        initialLng = startLng ?: -9.1393,
                        centerOnUserStart = startLat == null,
                        onLocationPicked = { lat, lng, name ->
                            navController.previousBackStackEntry?.savedStateHandle?.apply {
                                set("pickedLat", lat)
                                set("pickedLng", lng)
                                set("pickedPlace", name)
                            }
                            navController.popBackStack()
                        },
                        onBack = { navController.popBackStack() },
                    )
                }
                composable(
                    Route.EventDetail().route + "?action={action}",
                    arguments = listOf(
                        navArgument("eventId") { type = NavType.StringType },
                        navArgument("action") { type = NavType.StringType; defaultValue = "" },
                    ),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    var routeAutoOpenPay by rememberSaveable(eventId) {
                        mutableStateOf(entry.arguments?.getString("action") == "pay")
                    }
                    var routeAutoOpenShare by rememberSaveable(eventId) {
                        mutableStateOf(entry.arguments?.getString("action") == "share")
                    }
                    EventDetailScreen(
                        eventId = eventId,
                        autoOpenPay = routeAutoOpenPay,
                        onAutoOpenPaymentConsumed = {
                            routeAutoOpenPay = false
                            pendingAutoOpenPayment = false
                        },
                        autoOpenShare = routeAutoOpenShare,
                        onAutoOpenShareConsumed = { routeAutoOpenShare = false },
                        // At the graph root (a signed-out guest link) popBackStack() has nowhere to go:
                        // fall back to Login signed-out / Games signed-in instead of a dead arrow (#2182).
                        onBack = {
                            backOrFallback(
                                navController,
                                if (isAuthenticated) Route.Games.route else Route.Login.route,
                            )
                        },
                        onSignIn = { navController.navigate(Route.Login.route) },
                        onPlanAnother = { navController.navigate(Route.CreateEvent.create()) },
                        onSettings = { navController.navigate(Route.EventSettings.create(eventId)) },
                        onRankings = { navController.navigate(Route.EventRankings.create(eventId)) },
                        onSeasons = { navController.navigate(Route.EventSeasons.create(eventId)) },
                        onSeasonDetail = { seasonId -> navController.navigate(Route.SeasonDetail.create(eventId, seasonId)) },
                        onPayments = { navController.navigate(Route.EventPayments.create(eventId)) },
                        onLog = { navController.navigate(Route.EventLog.create(eventId)) },
                        onAttendance = { navController.navigate(Route.EventAttendance.create(eventId)) },
                        onNotificationPrefs = { navController.navigate(Route.NotificationPrefs.route) },
                        onUserClick = { navController.navigate(Route.UserProfile.create(it)) },
                        onHistoryClick = { historyId -> navController.navigate(Route.HistoryDetail.create(eventId, historyId)) },
                        onAllHistory = { navController.navigate(Route.EventHistory.create(eventId)) },
                        onBackToGames = {
                            if (!navController.popBackStack(Route.Games.route, inclusive = false)) {
                                navController.navigate(
                                    if (isAuthenticated) Route.Games.route else Route.Login.route,
                                ) { launchSingleTop = true }
                            }
                        },
                        sharedTransitionScope = this@SharedTransitionLayout,
                        animatedVisibilityScope = this@composable,
                    )
                }
                composable(
                    Route.EventSettings().route,
                    arguments = listOf(navArgument("eventId") { type = NavType.StringType }),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    EventSettingsScreen(
                        eventId = eventId,
                        onBack = { navController.popBackStack() },
                        onRankings = { navController.navigate(Route.EventRankings.create(eventId)) },
                        onPayments = { navController.navigate(Route.EventPayments.create(eventId)) },
                        onLog = { navController.navigate(Route.EventLog.create(eventId)) },
                        onAttendance = { navController.navigate(Route.EventAttendance.create(eventId)) },
                    )
                }
                composable(
                    Route.EventRankings().route,
                    arguments = listOf(navArgument("eventId") { type = NavType.StringType }),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    RankingsScreen(eventId = eventId, onBack = { navController.popBackStack() }, onUserClick = { navController.navigate(Route.UserProfile.create(it)) })
                }
                composable(
                    Route.EventSeasons().route,
                    arguments = listOf(navArgument("eventId") { type = NavType.StringType }),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    SeasonsListScreen(
                        eventId = eventId,
                        onBack = { navController.popBackStack() },
                        onSeasonClick = { navController.navigate(Route.SeasonDetail.create(eventId, it)) },
                    )
                }
                composable(
                    Route.SeasonDetail().route,
                    arguments = listOf(
                        navArgument("eventId") { type = NavType.StringType },
                        navArgument("seasonId") { type = NavType.StringType },
                    ),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    val seasonId = entry.arguments?.getString("seasonId") ?: return@composable
                    SeasonDetailScreen(eventId = eventId, seasonId = seasonId, onBack = { navController.popBackStack() })
                }
                composable(
                    Route.EventPayments().route,
                    arguments = listOf(navArgument("eventId") { type = NavType.StringType }),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    PaymentsScreen(eventId = eventId, onBack = { navController.popBackStack() })
                }
                composable(
                    Route.EventAttendance().route,
                    arguments = listOf(navArgument("eventId") { type = NavType.StringType }),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    AttendanceScreen(eventId = eventId, onBack = { navController.popBackStack() })
                }
                composable(
                    Route.EventLog().route,
                    arguments = listOf(navArgument("eventId") { type = NavType.StringType }),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    EventLogScreen(eventId = eventId, onBack = { navController.popBackStack() })
                }
                composable(Route.PublicGames.route) {
                    PublicGamesScreen(
                        onEventClick = { navController.navigate(Route.EventDetail.create(it)) },
                        onBack = { navController.popBackStack() },
                        sharedTransitionScope = this@SharedTransitionLayout,
                        animatedVisibilityScope = this@composable,
                    )
                }
                composable(Route.NotificationPrefs.route) {
                    NotificationPrefsScreen(
                        onBack = { navController.popBackStack() },
                        isAuthenticated = isAuthenticated,
                        isReady = isReady,
                    )
                }
                composable(
                    Route.UserProfile().route,
                    arguments = listOf(navArgument("userId") { type = NavType.StringType }),
                ) { entry ->
                    val userId = entry.arguments?.getString("userId") ?: return@composable
                    UserProfileScreen(
                        userId = userId,
                        onBack = { navController.popBackStack() },
                        onEventClick = { navController.navigate(Route.EventDetail.create(it)) },
                    )
                }
                composable(
                    Route.HistoryDetail().route,
                    arguments = listOf(
                        navArgument("eventId") { type = NavType.StringType },
                        navArgument("historyId") { type = NavType.StringType },
                    ),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    val historyId = entry.arguments?.getString("historyId") ?: return@composable
                    HistoryDetailScreen(
                        eventId = eventId,
                        historyId = historyId,
                        onBack = { navController.popBackStack() },
                    )
                }
                composable(
                    Route.EventHistory().route,
                    arguments = listOf(navArgument("eventId") { type = NavType.StringType }),
                ) { entry ->
                    val eventId = entry.arguments?.getString("eventId") ?: return@composable
                    EventHistoryScreen(
                        eventId = eventId,
                        onBack = { navController.popBackStack() },
                        onHistoryClick = { historyId -> navController.navigate(Route.HistoryDetail.create(eventId, historyId)) },
                    )
                }
                composable(
                    Route.Invite().route,
                    arguments = listOf(navArgument("token") { type = NavType.StringType }),
                ) { entry ->
                    val token = entry.arguments?.getString("token") ?: return@composable
                    InviteScreen(
                        token = token,
                        onBack = { navController.popBackStack() },
                        onViewGame = { id -> navController.navigate(Route.EventDetail.create(id)) },
                    )
                }
            }
        }
    }
}
