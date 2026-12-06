package dev.convocados.ui.screen.seasons

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import dev.convocados.data.api.SeasonSummary
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import io.mockk.every
import io.mockk.mockk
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

    private fun viewModel(canManage: Boolean): SeasonsListViewModel {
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
}
