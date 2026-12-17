package dev.convocados.ui.screen.games

import androidx.compose.ui.test.assertDoesNotExist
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
@Config(qualifiers = "en-rGB")
class HomeStakeCardTest {
    @get:Rule val composeRule = createComposeRule()

    private fun stake(
        crew: HomeStakeCrew? = HomeStakeCrew(name = "Reds", place = 1, placeCount = 2),
        rpToNext: Int? = 2,
        nextTierName: String? = "Gold",
    ) = HomeStake(
        eventId = "ev-1",
        eventTitle = "Sunday Football",
        seasonId = "season-1",
        seasonName = "Summer League",
        rp = 3,
        tier = 1,
        tierName = "Silver",
        place = 1,
        crew = crew,
        rpToNext = rpToNext,
        nextTierName = nextTierName,
    )

    @Test
    fun `shows RP tier place Crew place and the gap to the next tier`() {
        var opened: String? = null
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                HomeStakeCard(stake = stake(), onClick = { opened = it })
            }
        }

        composeRule.onNodeWithText("Summer League", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("3 RP", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Silver", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Place 1", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Crew Reds", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("2 RP to Gold").assertIsDisplayed()

        composeRule.onNodeWithTag("home_stake_card").performClick()
        composeRule.runOnIdle { assertEquals("ev-1", opened) }
    }

    @Test
    fun `top tier and uncrewed viewer show no Crew line or next tier`() {
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                HomeStakeCard(stake = stake(crew = null, rpToNext = null, nextTierName = null), onClick = {})
            }
        }

        composeRule.onNodeWithText("Top tier").assertIsDisplayed()
        composeRule.onNodeWithText("Crew", substring = true).assertDoesNotExist()
    }
}
