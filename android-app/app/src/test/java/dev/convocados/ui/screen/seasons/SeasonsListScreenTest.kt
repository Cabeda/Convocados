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
        canManage: Boolean = true,
        cadence: String = SeasonCadences.MANUAL,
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
        every { vm.cadence } returns MutableStateFlow(cadence)
        every { vm.savingCadence } returns MutableStateFlow(false)
        every { vm.cadenceError } returns MutableStateFlow<String?>(null)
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

    // ── ADR 0059: Season cadence picker (issue #2249) ──────────────────────

    @Test
    fun `a manager sees all four calendar choices`() {
        show(viewModel(canManage = true))
        composeRule.onNodeWithTag("cadence-picker").assertExists()
        for (choice in SeasonCadences.ALL) {
            composeRule.onNodeWithTag("cadence-$choice").assertExists()
        }
    }

    @Test
    fun `a non manager does not see the calendar picker`() {
        show(viewModel(canManage = false))
        composeRule.onAllNodesWithTag("cadence-picker").assertCountEquals(0)
    }

    @Test
    fun `a locked event shows no picker and no manual action`() {
        show(viewModel(canManage = true, locked = true))
        composeRule.onAllNodesWithTag("cadence-picker").assertCountEquals(0)
        composeRule.onAllNodesWithTag("start-new-season").assertCountEquals(0)
    }

    @Test
    fun `the manual action is hidden under a calendar`() {
        show(viewModel(canManage = true, cadence = SeasonCadences.QUARTERLY))
        composeRule.onAllNodesWithTag("start-new-season").assertCountEquals(0)
    }

    @Test
    fun `the manual action returns when the cadence is manual`() {
        show(viewModel(canManage = true, cadence = SeasonCadences.MANUAL))
        composeRule.onNodeWithTag("start-new-season").assertExists()
    }

    @Test
    fun `tapping a calendar chip saves that choice`() {
        val vm = viewModel(canManage = true)
        show(vm)
        composeRule.onNodeWithTag("cadence-quarterly").performClick()
        verify { vm.chooseCadence("e1", SeasonCadences.QUARTERLY) }
    }
}
