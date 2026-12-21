package dev.convocados.ui.fixture

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.HomeResponse
import dev.convocados.data.datastore.SettingsStore
import dev.convocados.data.repository.EventRepository
import dev.convocados.data.repository.UserRepository
import dev.convocados.designsystem.DesignSystemCatalog
import dev.convocados.ui.screen.attendance.AttendanceScreen
import dev.convocados.ui.screen.attendance.AttendanceViewModel
import dev.convocados.ui.screen.create.CreateEventScreen
import dev.convocados.ui.screen.create.CreateEventViewModel
import dev.convocados.ui.screen.event.EventDetailScreen
import dev.convocados.ui.screen.event.EventDetailViewModel
import dev.convocados.ui.screen.event.EventScreenState
import dev.convocados.ui.screen.games.GamesScreen
import dev.convocados.ui.screen.games.GamesViewModel
import dev.convocados.ui.screen.history.EventHistoryScreen
import dev.convocados.ui.screen.history.EventHistoryViewModel
import dev.convocados.ui.screen.history.HistoryDetailScreen
import dev.convocados.ui.screen.history.HistoryDetailViewModel
import dev.convocados.ui.screen.invite.InviteScreen
import dev.convocados.ui.screen.invite.InviteViewModel
import dev.convocados.ui.screen.log.EventLogScreen
import dev.convocados.ui.screen.map.MapPickerScreen
import dev.convocados.ui.screen.map.MapPickerViewModel
import dev.convocados.ui.screen.log.EventLogViewModel
import dev.convocados.ui.screen.login.LoginContent
import dev.convocados.ui.screen.login.LoginUiState
import dev.convocados.ui.screen.notifications.NotificationPrefsScreen
import dev.convocados.ui.screen.notifications.NotificationPrefsViewModel
import dev.convocados.ui.screen.payments.PayerCardViewModel
import dev.convocados.ui.screen.payments.PaymentsScreen
import dev.convocados.ui.screen.payments.PaymentsViewModel
import dev.convocados.ui.screen.profile.CredentialsUiState
import dev.convocados.ui.screen.profile.ProfilePhotoCropScreen
import dev.convocados.ui.screen.profile.ProfileScreen
import dev.convocados.ui.screen.profile.ProfileViewModel
import dev.convocados.ui.screen.publicgames.PublicGamesScreen
import dev.convocados.ui.screen.publicgames.PublicGamesViewModel
import dev.convocados.ui.screen.rankings.RankingsScreen
import dev.convocados.ui.screen.rankings.RankingsViewModel
import dev.convocados.ui.screen.seasons.SeasonDetailScreen
import dev.convocados.ui.screen.seasons.SeasonDetailViewModel
import dev.convocados.ui.screen.seasons.SeasonsListScreen
import dev.convocados.ui.screen.seasons.SeasonsListViewModel
import dev.convocados.ui.screen.settings.EventSettingsScreen
import dev.convocados.ui.screen.settings.EventSettingsViewModel
import dev.convocados.ui.screen.stats.StatsContent
import dev.convocados.ui.screen.user.UserProfileScreen
import dev.convocados.ui.screen.user.UserProfileViewModel
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.io.FileOutputStream

/**
 * Renders every production destination with deterministic data across the review windows.
 * An anchor must be visible for every screen and theme; set CONVOCADOS_ANDROID_REVIEW_DIR
 * to also write review images outside the tracked goldens.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class ProductionRouteReviewTest {
    @get:Rule val composeRule = createComposeRule()

    @Test @Config(qualifiers = "en-rGB-w320dp-h760dp")
    fun compact() = captureRoutes("compact")

    @Test @Config(qualifiers = "en-rGB-w411dp-h891dp")
    fun phone() = captureRoutes("phone")

    @Test @Config(qualifiers = "en-rGB-w673dp-h841dp")
    fun foldableWindow() = captureRoutes("foldable-window")

    @Test @Config(qualifiers = "en-rGB-w840dp-h900dp")
    fun tablet() = captureRoutes("tablet")

    @Test @Config(qualifiers = "en-rGB-w891dp-h411dp")
    fun landscape() = captureRoutes("landscape")

    @Test @Config(qualifiers = "en-rGB-w1280dp-h800dp")
    fun desktopWindow() = captureRoutes("desktop-window")

    @Test
    fun catalogMatchesProductionScreens() {
        val screens = reviewDestinations()
        assertEquals(DesignSystemCatalog.androidScreens.map { it.name }, screens.map { it.name })
        val actual = File("src/main/java/dev/convocados/ui/screen").walkTopDown()
            .filter { it.isFile && it.name.endsWith("Screen.kt") }
            .map { it.path.replace('\\', '/') }
            .toSet()
        val registered = DesignSystemCatalog.androidScreens
            .map { it.source.removePrefix("android-app/app/") }
            .toSet()
        assertEquals(actual, registered)
    }

    private fun captureRoutes(window: String) {
        val output = System.getenv("CONVOCADOS_ANDROID_REVIEW_DIR")?.takeIf { it.isNotBlank() }
        val screens = reviewDestinations()
        val destination = mutableStateOf(screens.first())
        val theme = mutableStateOf(ThemeMode.Light)
        composeRule.setContent {
            ConvocadosTheme(themeMode = theme.value) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    val current = destination.value
                    key(current.name) { current.content() }
                }
            }
        }
        val missing = mutableListOf<String>()
        for (screen in screens) {
            for (mode in listOf(ThemeMode.Light, ThemeMode.Dark)) {
                composeRule.runOnIdle { destination.value = screen; theme.value = mode }
                val isReady = runCatching {
                    composeRule.waitUntil(timeoutMillis = 3_000) {
                        composeRule.onAllNodesWithText(screen.anchor, substring = true, ignoreCase = true)
                            .fetchSemanticsNodes().isNotEmpty()
                    }
                }
                if (isReady.isSuccess) {
                    if (output != null) {
                        val path = File(output, "$window/" + mode.name.lowercase() + "/" + screen.name + ".png")
                        path.parentFile?.mkdirs()
                        composeRule.onRoot().captureRoboImage(path.absolutePath)
                    }
                } else {
                    missing += listOf(window, mode.name, screen.name, screen.anchor).joinToString("/")
                }
            }
        }
        check(missing.isEmpty()) { "Review content unavailable: " + missing.joinToString() }
    }
}

private data class ReviewDestination(
    val name: String,
    val anchor: String,
    val content: @Composable () -> Unit,
)

@OptIn(ExperimentalSharedTransitionApi::class)
private fun reviewDestinations(): List<ReviewDestination> {
    val event = FixtureData.event.copy(dateTime = "2030-12-10T18:30:00Z")
    val eventId = event.id
    val user = FixtureData.user
    val data = ProductionReviewData(event)
    val api = data.api
    val settingsStore = mockk<SettingsStore>()
    every { settingsStore.notificationPermissionRequested } returns flowOf(false)
    val repository = mockk<UserRepository>()
    every { repository.userProfile } returns flowOf(user)

    val login = ReviewDestination("login", "Convocados") {
        LoginContent(LoginUiState(), {}, onSignIn = { _, _ -> }, onSignUp = { _, _, _ -> },
            onSendMagicLink = {}, onClearMessages = {}, getServerUrl = { "https://example.test" }, setServerUrl = {})
    }
    val home = mockk<GamesViewModel>(relaxed = true)
    every { home.ownedGames } returns MutableStateFlow(FixtureData.games)
    every { home.adminGames } returns MutableStateFlow(emptyList())
    every { home.followedGames } returns MutableStateFlow(emptyList())
    every { home.archivedOwned } returns MutableStateFlow(emptyList())
    every { home.refreshing } returns MutableStateFlow(false)
    every { home.suggestionsPanel } returns MutableStateFlow(emptyList())
    every { home.recentlyViewed } returns MutableStateFlow(emptyList())
    every { home.participatedEvents } returns MutableStateFlow(emptyList())
    every { home.home } returns MutableStateFlow(HomeResponse(discover = data.publicGames))
    every { home.invitations } returns MutableStateFlow(emptyList())
    every { home.rosterAdds } returns MutableStateFlow(emptyList())
    every { home.showAddGamesPrompt } returns MutableStateFlow(false)

    val detail = mockk<EventDetailViewModel>(relaxed = true)
    every { detail.state } returns MutableStateFlow(EventScreenState(loading = false, event = event))
    every { detail.event } returns MutableStateFlow(event)
    every { detail.user } returns MutableStateFlow(user)
    every { detail.hasSession } returns MutableStateFlow(true)
    every { detail.notificationPermissionRequested } returns MutableStateFlow(false)
    every { detail.eventPushDismissedAt } returns MutableStateFlow(0L)
    every { detail.seenRecaps } returns MutableStateFlow<Set<String>?>(null)
    every { detail.dismissedRankReveals } returns MutableStateFlow(emptySet<String>())
    val payer = mockk<PayerCardViewModel>(relaxed = true)
    every { payer.state } returns MutableStateFlow(null)
    every { payer.busy } returns MutableStateFlow(false)
    every { payer.error } returns MutableStateFlow(null)
    every { payer.announcement } returns MutableStateFlow(null)
    every { payer.assignGeneration } returns MutableStateFlow(0)

    val publicGames = PublicGamesViewModel(api)
    val profile = mockk<ProfileViewModel>(relaxed = true)
    every { profile.user } returns MutableStateFlow(user)
    every { profile.locale } returns flowOf("en")
    every { profile.themeMode } returns flowOf(ThemeMode.System)
    every { profile.dynamicColor } returns flowOf(false)
    every { profile.credentialsUi } returns MutableStateFlow(CredentialsUiState())

    val create = CreateEventViewModel(api)
    val quick = CreateEventViewModel(api)
    val settings = EventSettingsViewModel(api, mockk<EventRepository>(relaxed = true), repository)
    val notifications = NotificationPrefsViewModel(api, settingsStore)
    val attendance = AttendanceViewModel(api)
    val log = EventLogViewModel(api)
    val history = EventHistoryViewModel(api)
    val historyDetail = HistoryDetailViewModel(api)
    val invite = InviteViewModel(api)
    val payments = PaymentsViewModel(api)
    val rankings = RankingsViewModel(api)
    val seasons = SeasonsListViewModel(api)
    val season = SeasonDetailViewModel(api)
    val userProfile = UserProfileViewModel(api)
    return listOf(
        login,
        ReviewDestination("home", data.publicGames.first().title) {
            SharedTransitionLayout {
                val transition = this
                AnimatedVisibility(true) {
                    GamesScreen({}, {}, {}, {}, {}, viewModel = home, sharedTransitionScope = transition, animatedVisibilityScope = this)
                }
            }
        },
        ReviewDestination("public-games", data.publicGames.first().title) {
            SharedTransitionLayout {
                val transition = this
                AnimatedVisibility(true) { PublicGamesScreen({}, {}, publicGames, transition, this) }
            }
        },
        ReviewDestination("event-detail", event.title) {
            SharedTransitionLayout {
                val transition = this
                AnimatedVisibility(true) {
                    EventDetailScreen(eventId, onBack = {}, onSignIn = {}, onSettings = {}, onRankings = {},
                        onPayments = {}, onLog = {}, onAttendance = {}, onNotificationPrefs = {}, onUserClick = {},
                        viewModel = detail, payerViewModel = payer, sharedTransitionScope = transition, animatedVisibilityScope = this)
                }
            }
        },
        ReviewDestination("stats", "Overview") { StatsContent(FixtureData.stats, false, null, {}, {}) },
        ReviewDestination("profile", user.name) { ProfileScreen({}, {}, profile) },
        ReviewDestination("create-event", "Create a Game") { CreateEventScreen(onCreated = {}, onBack = {}, viewModel = create) },
        ReviewDestination("quick-create", "Create a Game") { CreateEventScreen(quick = true, onCreated = {}, onBack = {}, viewModel = quick) },
        ReviewDestination("event-settings", event.title) { EventSettingsScreen(eventId, {}, {}, {}, {}, {}, settings) },
        ReviewDestination("notification-preferences", "Email notifications") { NotificationPrefsScreen({}, true, true, notifications) },
        ReviewDestination("attendance", "Marta Silva") { AttendanceScreen(eventId, {}, attendance) },
        ReviewDestination("event-log", "Marta Silva") { EventLogScreen(eventId, {}, log) },
        ReviewDestination("event-history", "Lions") { EventHistoryScreen(eventId, {}, {}, history) },
        ReviewDestination("history-detail", "Lions") { HistoryDetailScreen(eventId, data.history.id, {}, historyDetail) },
        ReviewDestination("invite", event.title) { InviteScreen("review-invite", {}, {}, invite) },
        ReviewDestination("payments", "Event payments") { PaymentsScreen(eventId, {}, payments) },
        ReviewDestination("rankings", "Marta Silva") { RankingsScreen(eventId, {}, viewModel = rankings) },
        ReviewDestination("seasons", data.season.name) { SeasonsListScreen(eventId, {}, {}, seasons) },
        ReviewDestination("season-detail", data.season.name) { SeasonDetailScreen(eventId, data.season.id, {}, season) },
        ReviewDestination("user-profile", user.name) { UserProfileScreen(user.id, {}, {}, userProfile) },
        ReviewDestination("profile-photo-crop", "Profile photo") {
            val context = RuntimeEnvironment.getApplication()
            val image = File(context.cacheDir, "production-review-picked.png")
            FileOutputStream(image).use { out ->
                Bitmap.createBitmap(120, 80, Bitmap.Config.ARGB_8888)
                    .compress(Bitmap.CompressFormat.PNG, 100, out)
            }
            ProfilePhotoCropScreen(imageUri = Uri.fromFile(image), onCancel = {}, onConfirm = {})
        },
        ReviewDestination("map-picker", "Pick Location") {
            MapPickerScreen(
                initialLat = 38.7223,
                initialLng = -9.1393,
                centerOnUserStart = false,
                onLocationPicked = { _, _, _ -> },
                onBack = {},
                viewModel = mockk<MapPickerViewModel>(relaxed = true),
            )
        },
    )
}
