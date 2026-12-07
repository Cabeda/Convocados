package dev.convocados.ui.screen.create

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import dev.convocados.data.api.ConvocadosApi
import dev.convocados.ui.theme.ConvocadosTheme
import io.mockk.mockk
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * #1171 quick-add density: the optional cost lives under "More options" in
 * quick mode and is absent from the full density. The screen keeps one submit
 * path, so this is the only field the density adds.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "en-rUS-w360dp-h800dp")
class CreateEventQuickAddUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun show(quick: Boolean) {
        // Lint's ViewModelConstructorInComposable: build the view model outside
        // the composable, like the production `hiltViewModel()` default does.
        val viewModel = CreateEventViewModel(mockk<ConvocadosApi>(relaxed = true))
        composeRule.setContent {
            ConvocadosTheme {
                CreateEventScreen(
                    quick = quick,
                    onCreated = {},
                    onBack = {},
                    viewModel = viewModel,
                )
            }
        }
    }

    @Test
    fun `quick mode hides cost until expanded and blocks malformed input`() {
        show(quick = true)
        composeRule.onAllNodes(hasSetTextAction())[0].performTextInput("Friday football")

        composeRule.onAllNodesWithTag("quick_cost_total").assertCountEquals(0)
        composeRule.onNodeWithTag("create_more_options_toggle").performClick()
        composeRule.onNodeWithTag("quick_cost_total").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("quick_cost_total").performTextInput("1x50")
        composeRule.onNodeWithText("Create game").performScrollTo().assertIsNotEnabled()
        composeRule.onNodeWithText("Enter a valid amount, for example 12.50 or 12,50.").assertIsDisplayed()
        composeRule.onNodeWithTag("quick_cost_total").performScrollTo().performTextClearance()
        composeRule.onNodeWithText("Create game").performScrollTo().assertIsEnabled()
    }

    @Test
    fun `full mode never shows the quick cost field`() {
        show(quick = false)

        composeRule.onNodeWithTag("create_more_options_toggle").performClick()
        composeRule.onAllNodesWithTag("quick_cost_total").assertCountEquals(0)
    }
}
