package dev.convocados.ui.screen.event

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.SetScore
import dev.convocados.ui.screen.event.story.LiveSetsScore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class LiveSetsScoreTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `a set tap reports the whole list`() {
        val changes = mutableListOf<List<SetScore>>()
        composeRule.setContent {
            MaterialTheme { LiveSetsScore(listOf(SetScore(6, 4)), true, { changes.add(it) }) }
        }
        composeRule.onNodeWithTag("live-sets-0-one-increase").performClick()
        assertEquals(listOf(SetScore(7, 4)), changes.last())
        composeRule.onNodeWithTag("live-sets-0-two-increase").performClick()
        assertEquals(listOf(SetScore(7, 5)), changes.last())
    }

    @Test
    fun `decrement clamps at zero and a tiebreak toggles both sides`() {
        val changes = mutableListOf<List<SetScore>>()
        val sets = mutableStateOf(listOf(SetScore(0, 0)))
        composeRule.setContent {
            MaterialTheme { LiveSetsScore(sets.value, true, { sets.value = it; changes.add(it) }) }
        }
        composeRule.onNodeWithTag("live-sets-0-one-decrease").performClick()
        assertEquals(0, changes.last().single().teamOne)
        composeRule.onNodeWithTag("live-sets-0-tiebreak").performClick()
        assertEquals(0, changes.last().single().tiebreakTeamOne)
        assertEquals(0, changes.last().single().tiebreakTeamTwo)
        composeRule.onNodeWithTag("live-sets-0-tiebreak-one-increase").performClick()
        assertEquals(1, changes.last().single().tiebreakTeamOne)
        composeRule.onNodeWithTag("live-sets-0-tiebreak").performClick()
        assertEquals(null, changes.last().single().tiebreakTeamOne)
    }

    @Test
    fun `a read only viewer has no controls and the add button stops at five sets`() {
        val changes = mutableListOf<List<SetScore>>()
        composeRule.setContent {
            MaterialTheme { LiveSetsScore(listOf(SetScore(6, 4)), false, { changes.add(it) }) }
        }
        composeRule.onNodeWithTag("live-sets-0-one-increase").assertDoesNotExist()
        composeRule.onNodeWithTag("live-sets-add-set").assertDoesNotExist()
        composeRule.onNodeWithTag("live-sets-score").assertIsDisplayed()
        composeRule.setContent {
            MaterialTheme { LiveSetsScore(List(5) { SetScore(0, 0) }, true, { changes.add(it) }) }
        }
        composeRule.onNodeWithTag("live-sets-add-set").assertIsNotEnabled()
        assertTrue(changes.isEmpty())
    }
}
