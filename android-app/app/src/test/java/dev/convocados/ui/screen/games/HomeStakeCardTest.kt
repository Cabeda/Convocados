package dev.convocados.ui.screen.games

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertExists
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import dev.convocados.data.api.HomeResponse
import dev.convocados.data.api.HomeStake
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Issue #2382: the Home stake card renders the viewer's Season standing. */
@OptIn(ExperimentalSharedTransitionApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "en-rGB-w400dp-h900dp")
class HomeStakeCardTest {
    @get:Rule val composeRule = createComposeRule()

    private val stake = HomeStake(
        eventId = "ev-1",
        eventTitle = "Sunday Football",
        rp = 12,
        tierName = "Gold",
        nextTierName = "Platinum",
        toNextRp = 3,
        pct = 60,
        crewPlace = 2,
    )

    @Test
    fun `renders RP, Tier, Crew place and RP to next Tier`() {
        render(stake)

        composeRule.onNodeWithTag("home_stake_card").assertExists()
        composeRule.onNodeWithTag("home_stake_rp").assertTextContains("12 RP")
        composeRule.onNodeWithTag("home_stake_tier").assertTextContains("Gold")
        composeRule.onNodeWithTag("home_stake_crew").assertTextContains("Crew #2")
        composeRule.onNodeWithTag("home_stake_to_next").assertTextContains("3 RP from Platinum")
    }

    @Test
    fun `hides the whole card when there is no stake`() {
        render(null)

        composeRule.onNodeWithTag("home_stake_card").assertDoesNotExist()
    }

    @Test
    fun `hides the next Tier chase at the top Tier`() {
        render(stake.copy(toNextRp = null, nextTierName = null, pct = 100))

        composeRule.onNodeWithTag("home_stake_card").assertExists()
        composeRule.onNodeWithTag("home_stake_rp").assertExists()
        composeRule.onNodeWithTag("home_stake_to_next").assertDoesNotExist()
    }

    @Test
    fun `hides the Crew place for an uncrewed viewer but keeps the RP line`() {
        render(stake.copy(crewPlace = null))

        composeRule.onNodeWithTag("home_stake_rp").assertTextContains("12 RP")
        composeRule.onNodeWithTag("home_stake_crew").assertDoesNotExist()
    }

    private fun render(stake: HomeStake?) {
        val viewModel = mockk<GamesViewModel>(relaxed = true)
        every { viewModel.ownedGames } returns MutableStateFlow(emptyList())
        every { viewModel.adminGames } returns MutableStateFlow(emptyList())
        every { viewModel.followedGames } returns MutableStateFlow(emptyList())
        every { viewModel.archivedOwned } returns MutableStateFlow(emptyList())
        every { viewModel.refreshing } returns MutableStateFlow(false)
        every { viewModel.suggestionsPanel } returns MutableStateFlow(emptyList())
        every { viewModel.recentlyViewed } returns MutableStateFlow(emptyList())
        every { viewModel.participatedEvents } returns MutableStateFlow(emptyList())
        every { viewModel.home } returns MutableStateFlow(HomeResponse(stake = stake))
        every { viewModel.invitations } returns MutableStateFlow(emptyList())
        every { viewModel.rosterAdds } returns MutableStateFlow(emptyList())
        every { viewModel.showAddGamesPrompt } returns MutableStateFlow(false)
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                SharedTransitionLayout {
                    val sharedTransitions = this
                    AnimatedVisibility(visible = true) {
                        GamesScreen(
                            onEventClick = {},
                            onPayments = {},
                            onCreateClick = {},
                            onQuickAdd = {},
                            onPublicClick = {},
                            viewModel = viewModel,
                            sharedTransitionScope = sharedTransitions,
                            animatedVisibilityScope = this,
                        )
                    }
                }
            }
        }
    }
}
