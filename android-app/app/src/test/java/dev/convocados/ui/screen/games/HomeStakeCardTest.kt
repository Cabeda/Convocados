package dev.convocados.ui.screen.games

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.HomeStake
import dev.convocados.data.api.HomeStakeCrew
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "en-rGB-w320dp-h640dp")
class HomeStakeCardTest {
    @get:Rule val composeRule = createComposeRule()

    @Test fun `shows RP, Tier, RP to next Tier and Crew Place, and opens the event`() {
        var opens = 0
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Dark) {
                HomeStakeCard(
                    HomeStake(
                        eventId = "ev-1",
                        seasonId = "s1",
                        seasonName = "Spring",
                        rp = 6,
                        tierName = "Gold",
                        nextTierName = "Platinum",
                        toNextRp = 2,
                        crew = HomeStakeCrew(name = "Reds", place = 1, placeCount = 3),
                    ),
                    onClick = { opens++ },
                )
            }
        }
        composeRule.onNodeWithTag("home-stake-card").assertIsDisplayed()
        composeRule.onNodeWithText("What's at stake · Spring").assertIsDisplayed()
        composeRule.onNodeWithText("6 RP").assertIsDisplayed()
        composeRule.onNodeWithText("Gold").assertIsDisplayed()
        composeRule.onNodeWithText("2 RP to Platinum").assertIsDisplayed()
        composeRule.onNodeWithText("Reds · #1 of 3").assertIsDisplayed()
        composeRule.onNodeWithTag("home-stake-card").performClick()
        composeRule.runOnIdle { assertEquals(1, opens) }
    }

    @Test fun `at the top Tier with no Crew it reads Top tier and drops the Crew line`() {
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Dark) {
                HomeStakeCard(
                    HomeStake(
                        eventId = "ev-1",
                        seasonId = "s1",
                        seasonName = "Spring",
                        rp = 15,
                        tierName = "Master",
                        nextTierName = null,
                        toNextRp = null,
                        crew = null,
                    ),
                    onClick = {},
                )
            }
        }
        composeRule.onNodeWithText("15 RP").assertIsDisplayed()
        composeRule.onNodeWithText("Master").assertIsDisplayed()
        composeRule.onNodeWithText("Top tier").assertIsDisplayed()
        composeRule.onNodeWithText("Reds · #1 of 3").assertDoesNotExist()
    }
}
