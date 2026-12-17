package dev.convocados.ui.screen.seasons

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertExists
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.SeasonSummary
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The manager-only calendar picker and the "start a season" entry point (ADR 0059). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class SeasonsListScreenTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun viewModel(
        canManage: Boolean = true,
        cadence: SeasonCadence = SeasonCadence.Manual,
        locked: Boolean = false,
        cadenceError: String? = null,
    ): SeasonsListViewModel {
        val vm = mockk<SeasonsListViewModel>(relaxed = true)
        // `returns` evaluates once, so every read sees the same flow instance;
        // a fresh one per read would restart the lifecycle-aware collector.
        every { vm.seasons } returns MutableStateFlow<List<SeasonSummary>>(emptyList())
        every { vm.loading } returns MutableStateFlow(false)
        every { vm.error } returns MutableStateFlow<String?>(null)
        every { vm.canManage } returns MutableStateFlow(canManage)
        every { vm.creating } returns MutableStateFlow(false)
        every { vm.createError } returns MutableStateFlow<String?>(null)
        every { vm.created } returns MutableStateFlow(false)
        every { vm.cadence } returns MutableStateFlow(cadence)
        every { vm.savingCadence } returns MutableStateFlow(false)
        every { vm.cadenceError } returns MutableStateFlow<String?>(cadenceError)
        every { vm.locked } returns MutableStateFlow(locked)
        return vm
    }

    private fun show(vm: SeasonsListViewModel) = composeRule.setContent {
        ConvocadosTheme(themeMode = ThemeMode.Light) {
            SeasonsListScreen("e1", onBack = {}, onSeasonClick = {}, viewModel = vm)
        }
    }

    @Test
    fun `only a manager sees the start new season action`() {
        show(viewModel(canManage = false))
        composeRule.onAllNodesWithTag("start-new-season").assertCountEquals(0)
    }

    @Test
    fun `a manager sees the start new season action`() {
        show(viewModel(canManage = true))
        composeRule.onNodeWithTag("start-new-season").assertExists()
    }

    @Test
    fun `only a manager sees the calendar picker`() {
        show(viewModel(canManage = false, cadence = SeasonCadence.Yearly))
        composeRule.onAllNodesWithTag("season-cadence-card").assertCountEquals(0)
    }

    @Test
    fun `a manager on a calendar does not see the manual create action`() {
        show(viewModel(canManage = true, cadence = SeasonCadence.Quarterly))
        composeRule.onNodeWithTag("season-cadence-card").assertExists()
        composeRule.onAllNodesWithTag("start-new-season").assertCountEquals(0)
    }

    @Test
    fun `tapping a cadence chip asks the ViewModel to pick it`() {
        val vm = viewModel(canManage = true)
        show(vm)

        composeRule.onNodeWithTag("season-cadence-Quarterly").performClick()

        verify { vm.chooseCadence("e1", SeasonCadence.Quarterly) }
    }

    @Test
    fun `a locked event shows the password shell instead of the picker`() {
        show(viewModel(canManage = true, locked = true))
        composeRule.onNodeWithText("This event is password-protected.").assertExists()
        composeRule.onNodeWithTag("season-cadence-card").assertDoesNotExist()
    }

    @Test
    fun `a refused cadence is shown and can be dismissed`() {
        val vm = viewModel(canManage = true, cadenceError = "Season registration needs competitive rankings.")
        show(vm)

        composeRule.onNodeWithText("Season registration needs competitive rankings.").assertExists()
        composeRule.onNodeWithText("Dismiss").performClick()

        verify { vm.clearCadenceError() }
    }
}
