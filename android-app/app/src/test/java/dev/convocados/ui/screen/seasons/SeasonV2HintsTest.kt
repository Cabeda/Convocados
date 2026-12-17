package dev.convocados.ui.screen.seasons

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The two season-v2 text hints: admin balance readout and the proposer's co-play hint. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class SeasonV2HintsTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `balance shows strongest, weakest and spread plus the kept hint`() {
        composeRule.setContent {
            MaterialTheme {
                CrewSetupHints(CrewRatingSpread(1200, 1000, 200), 3)
            }
        }

        composeRule.onNodeWithText("Strongest 1200 · weakest 1000 · 200 apart").assertIsDisplayed()
        composeRule.onNodeWithText("3 kept from last Season").assertIsDisplayed()
    }

    @Test
    fun `setup hints disappear when there is nothing to report`() {
        composeRule.setContent {
            MaterialTheme { CrewSetupHints(null, null) }
        }

        composeRule.onAllNodesWithText("Strongest 1200 · weakest 1000 · 200 apart").assertCountEquals(0)
        composeRule.onAllNodesWithText("kept from last Season").assertCountEquals(0)
    }

    @Test
    fun `a candidate with co-play history shows the games-together hint`() {
        composeRule.setContent {
            MaterialTheme { ProposalCandidateLabel("Alice", 3) }
        }

        composeRule.onNodeWithText("Alice · 3 games together").assertIsDisplayed()
    }

    @Test
    fun `guests and zero counts render only the name, never a rating`() {
        composeRule.setContent {
            MaterialTheme {
                Column {
                    ProposalCandidateLabel("Bob", null)
                    ProposalCandidateLabel("Guest", 0)
                }
            }
        }

        composeRule.onNodeWithText("Bob").assertIsDisplayed()
        composeRule.onNodeWithText("Guest").assertIsDisplayed()
        composeRule.onAllNodesWithText("games together").assertCountEquals(0)
    }
}
