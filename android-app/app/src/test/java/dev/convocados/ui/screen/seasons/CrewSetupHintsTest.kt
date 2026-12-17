package dev.convocados.ui.screen.seasons

import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import dev.convocados.ui.theme.ConvocadosTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The admin-only setup readout: spread and kept count appear only when the server/drafts say so. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class CrewSetupHintsTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun render(balance: CrewBalance?, kept: Int?) {
        composeRule.setContent {
            ConvocadosTheme { CrewSetupHints(balance, kept) }
        }
    }

    @Test
    fun `both hints render after a recommend with rated crews`() {
        render(CrewBalance(strongest = 1251, weakest = 1000, spread = 251), 3)
        composeRule.onNodeWithTag("crew-balance-summary").assertIsDisplayed()
        composeRule.onNodeWithTag("crew-recommendation-kept").assertIsDisplayed()
    }

    @Test
    fun `no rated crews hides the spread but keeps the kept count`() {
        render(null, 0)
        composeRule.onNodeWithTag("crew-balance-summary").assertDoesNotExist()
        composeRule.onNodeWithTag("crew-recommendation-kept").assertIsDisplayed()
    }

    @Test
    fun `no recommend or a save hides the kept count`() {
        render(CrewBalance(strongest = 1200, weakest = 1000, spread = 200), null)
        composeRule.onNodeWithTag("crew-balance-summary").assertIsDisplayed()
        composeRule.onNodeWithTag("crew-recommendation-kept").assertDoesNotExist()
    }
}
