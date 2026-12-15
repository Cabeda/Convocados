package dev.convocados.ui.screen.seasons

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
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

/** The manager-only "start a season" entry point. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class SeasonsListScreenTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun viewModel(
        canManage: Boolean,
        cadence: SeasonCadenceChoice = SeasonCadenceChoice.Manual,
        locked: Boolean = false,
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
        every { vm.seasonCadence } returns MutableStateFlow(cadence)
        every { vm.locked } returns MutableStateFlow(locked)
        every { vm.savingCadence } returns MutableStateFlow(false)
        every { vm.cadenceError } returns MutableStateFlow<String?>(null)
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
    fun `a manager sees all four calendar choices`() {
        show(viewModel(canManage = true))
        composeRule.onNodeWithTag("season-cadence-picker").assertExists()
        composeRule.onNodeWithTag("season-cadence-manual").assertExists()
        composeRule.onNodeWithTag("season-cadence-quarterly").assertExists()
        composeRule.onNodeWithTag("season-cadence-yearly").assertExists()
        composeRule.onNodeWithTag("season-cadence-portuguese-league").assertExists()
    }

    @Test
    fun `a non-manager sees neither the picker nor the start action`() {
        show(viewModel(canManage = false))
        composeRule.onAllNodesWithTag("season-cadence-picker").assertCountEquals(0)
        composeRule.onAllNodesWithTag("start-new-season").assertCountEquals(0)
    }

    @Test
    fun `a manager on a calendar does not see the manual start action`() {
        show(viewModel(canManage = true, cadence = SeasonCadenceChoice.Quarterly))
        composeRule.onNodeWithTag("season-cadence-picker").assertExists()
        composeRule.onAllNodesWithTag("start-new-season").assertCountEquals(0)
    }

    @Test
    fun `a locked event shows neither the picker nor the start action`() {
        show(viewModel(canManage = true, locked = true))
        composeRule.onAllNodesWithTag("season-cadence-picker").assertCountEquals(0)
        composeRule.onAllNodesWithTag("start-new-season").assertCountEquals(0)
    }

    @Test
    fun `tapping a calendar choice asks the view model to set it`() {
        val vm = viewModel(canManage = true)
        show(vm)
        composeRule.onNodeWithTag("season-cadence-quarterly").performClick()
        verify { vm.setSeasonCadence("e1", SeasonCadenceChoice.Quarterly) }
    }
}
