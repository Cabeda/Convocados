package dev.convocados.ui.screen.seasons

import androidx.compose.ui.test.isToggleable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNode
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.CrewProposalCandidate
import dev.convocados.ui.theme.ConvocadosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The propose dialog's candidate row (#2259): co-play hint shown, raw rating never. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class CrewProposalCandidateRowTest {
    @get:Rule
    val composeRule = createComposeRule()

    private fun render(candidate: CrewProposalCandidate, onCheckedChange: (Boolean) -> Unit = {}) {
        composeRule.setContent {
            ConvocadosTheme {
                CrewProposalCandidateRow(candidate = candidate, checked = false, onCheckedChange = onCheckedChange)
            }
        }
    }

    @Test
    fun `shows the games-together hint and never the raw rating`() {
        render(
            CrewProposalCandidate(
                membershipId = "m1",
                userId = "u1",
                name = "Alice",
                coPlayCount = 4,
                rating = 1500,
            ),
        )
        composeRule.onNodeWithText("Alice · 4 games together").assertExists()
        composeRule.onNodeWithText("1500").assertDoesNotExist()
    }

    @Test
    fun `a candidate without co-play games shows just the name and stays selectable`() {
        val selections = mutableListOf<Boolean>()
        render(
            CrewProposalCandidate(membershipId = "m1", name = "Bob"),
            onCheckedChange = { selections.add(it) },
        )
        composeRule.onNodeWithText("Bob").assertExists()
        composeRule.onNode(isToggleable()).performClick()
        assertEquals(listOf(true), selections)
    }
}
