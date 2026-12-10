package dev.convocados.ui.screen.settings

import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performScrollTo
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.data.api.EventDetail
import dev.convocados.data.repository.EventRepository
import dev.convocados.data.repository.UserRepository
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.flowOf
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Before/after evidence for #2186: the same settings screen with the Season lock
 * absent (the previous behaviour) and present (disabled switch plus the reason).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class EventSettingsScreenshotTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun event(locked: Boolean) = EventDetail(
        id = "e1",
        title = "Monday Football",
        dateTime = "2026-01-01T10:00:00Z",
        maxPlayers = 10,
        sport = "football-5v5",
        eloEnabled = true,
        rankEnabled = true,
        balanced = true,
        showCompetitiveData = true,
        allowManualRating = true,
        mvpEnabled = true,
        durationMinutes = 90,
        competitionLocked = locked,
    )

    private fun snapshot(name: String, locked: Boolean) {
        val api = mockk<ConvocadosApi>(relaxed = true)
        coEvery { api.fetchEvent("e1") } returns event(locked)
        val userRepository = mockk<UserRepository>(relaxed = true)
        every { userRepository.userProfile } returns flowOf(null)
        val viewModel = EventSettingsViewModel(api, mockk<EventRepository>(relaxed = true), userRepository)

        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                EventSettingsScreen(
                    eventId = "e1",
                    onBack = {},
                    onRankings = {},
                    onPayments = {},
                    onLog = {},
                    onAttendance = {},
                    viewModel = viewModel,
                )
            }
        }
        composeRule.waitUntil(5_000) {
            composeRule.onAllNodesWithText("Monday Football").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithText("Competition").performScrollTo()
        composeRule.onRoot().captureRoboImage("src/test/screenshots/2186-lock/$name.png")
    }

    @Test
    fun before_the_lock_is_not_surfaced() = snapshot("before", locked = false)

    @Test
    fun after_the_lock_is_surfaced() = snapshot("after", locked = true)
}
