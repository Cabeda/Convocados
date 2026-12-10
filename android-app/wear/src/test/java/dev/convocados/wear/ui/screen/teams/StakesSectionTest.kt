package dev.convocados.wear.ui.screen.teams

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import dev.convocados.wear.data.api.StakesPreview
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class StakesSectionTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `shows crews, the viewer's Rank and every player's points`() {
        render(stakesPreview())
        composeRule.onNodeWithText("What's at stake").assertIsDisplayed()
        composeRule.onNodeWithText("Autumn League").assertIsDisplayed()
        composeRule.onNodeWithTag("stakes-crew-c1").assertExists()
        composeRule.onNodeWithText("Reds 3 pts · #1 ▲1").assertExists()
        composeRule.onNodeWithText("Reds win").assertExists()
        composeRule.onNodeWithText("You +2 RP · 3 pts").assertExists()
        composeRule.onNodeWithText("Bob · Blues").assertExists()
        composeRule.onNodeWithText("+9").assertDoesNotExist()
        composeRule.onNodeWithTag("stakes-counted-c1").assertTextEquals("Alice")
        composeRule.onNodeWithTag("stakes-counted-c2").assertTextEquals("Bob")
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun `names the counting members on a square display too`() {
        render(stakesPreview())
        composeRule.onNodeWithTag("stakes-counted-c1").assertTextEquals("Alice")
        composeRule.onNodeWithTag("stakes-counted-c2").assertTextEquals("Bob")
    }
    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun `tapping a result reports its index`() {
        var selected: Int? = null
        render(stakesPreview()) { selected = it }
        composeRule.onNodeWithTag("stakes-outcome-next").performClick()
        assertEquals(1, selected)
    }
    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `a Season without a round left says so instead of projecting`() {
        render(stakesPreview(roundAvailable = false, roundsCounted = 8))
        composeRule.onNodeWithText("No round left · 8 played").assertIsDisplayed()
        composeRule.onNodeWithTag("stakes-crew-c1").assertDoesNotExist()
    }
    private fun render(data: StakesPreview, onScenario: (Int) -> Unit = {}) {
        composeRule.setContent {
            ConvocadosWearTheme {
                StakesSection(data = data, scenarioIndex = 0, teamNames = "Reds" to "Blues", onScenario = onScenario)
            }
        }
    }
}
