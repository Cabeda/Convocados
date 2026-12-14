package dev.convocados.wear.ui.screen.score

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.wear.data.repository.ScorePlayer
import dev.convocados.wear.data.repository.ScoreRoster
import dev.convocados.wear.ui.fixture.WearFixtures
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ScorerPickerTest {

    @get:Rule
    val composeRule = createComposeRule()

    private val roster = ScoreRoster(
        teamOne = listOf(ScorePlayer("p1", "Alice"), ScorePlayer(null, "Bob")),
        teamTwo = listOf(ScorePlayer("p3", "Cara")),
    )

    private fun render(team: Team = Team.ONE, onPick: (Team, ScorePlayer?) -> Unit = { _, _ -> }) {
        val state = WearFixtures.liveScore.copy(
            teamOneName = "Northside",
            isGoalMode = true,
            goalRoster = roster,
            pickerTeam = team,
        )
        composeRule.setContent {
            ConvocadosWearTheme {
                ScoreFixtureContent(
                    state = state,
                    now = WearFixtures.now,
                    onPickScorer = onPick,
                )
            }
        }
        composeRule.waitForIdle()
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun `picker lists the tapped team players and no scorer`() {
        var picked: Pair<Team, ScorePlayer?>? = null
        render(Team.ONE) { team, scorer -> picked = team to scorer }

        composeRule.onNodeWithText("Who scored for Northside?").assertExists()
        composeRule.onNodeWithText("Alice").assertExists()
        composeRule.onNodeWithText("Bob").assertExists()
        composeRule.onNodeWithText("Cara").assertDoesNotExist()
        composeRule.onNodeWithText("No scorer").assertExists()

        composeRule.onNodeWithText("Alice").performClick()
        assertEquals(Team.ONE to ScorePlayer("p1", "Alice"), picked)
    }

    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun `tap no scorer records an unattributed goal`() {
        var called = false
        var picked: ScorePlayer? = ScorePlayer("sentinel", "sentinel")
        render(Team.TWO) { team, scorer ->
            called = true
            assertEquals(Team.TWO, team)
            picked = scorer
        }

        composeRule.onNodeWithText("Who scored for Riverside?").assertExists()
        composeRule.onNodeWithText("Cara").assertExists()
        composeRule.onNodeWithText("No scorer").performClick()

        assertEquals(true, called)
        assertNull(picked)
    }
}
