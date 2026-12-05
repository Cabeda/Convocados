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
        // Each state flow must be the same instance on every read, or the
        // lifecycle-aware collector restarts on every recomposition.
        val seasons = MutableStateFlow<List<SeasonSummary>>(emptyList())
        val loading = MutableStateFlow(false)
        val error = MutableStateFlow<String?>(null)
        val manage = MutableStateFlow(canManage)
        val creating = MutableStateFlow(false)
        val createError = MutableStateFlow<String?>(null)
        val created = MutableStateFlow(false)
        every { vm.seasons } returns seasons
        every { vm.loading } returns loading
        every { vm.error } returns error
        every { vm.canManage } returns manage
        every { vm.creating } returns creating
        every { vm.createError } returns createError
        every { vm.created } returns created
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
