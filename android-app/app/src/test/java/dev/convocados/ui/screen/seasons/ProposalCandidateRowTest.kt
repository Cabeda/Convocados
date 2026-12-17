package dev.convocados.ui.screen.seasons

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import dev.convocados.data.api.CrewProposalCandidate
import dev.convocados.ui.theme.ConvocadosTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The proposal row shows a co-play count as a hint and never a rating. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class ProposalCandidateRowTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun render(candidate: CrewProposalCandidate) {
        composeRule.setContent {
            ConvocadosTheme {
                ProposalCandidateRow(candidate = candidate, selected = false, onCheckedChange = {})
            }
        }
    }

    @Test
    fun `a co-play count is shown as a games-together hint`() {
        render(CrewProposalCandidate(membershipId = "m1", userId = "u1", name = "Ana", coPlayCount = 3))
        composeRule.onNodeWithText("Ana").assertIsDisplayed()
        composeRule.onNodeWithText("3 games together").assertIsDisplayed()
    }

    @Test
    fun `zero and missing counts show no hint`() {
        render(CrewProposalCandidate(name = "Bruno", coPlayCount = 0))
        composeRule.onNodeWithText("Bruno").assertIsDisplayed()
        composeRule.onAllNodesWithText("games together", substring = true).assertCountEquals(0)
    }
}
