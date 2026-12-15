package dev.convocados.ui.screen.games

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.HomeResponse
import dev.convocados.data.api.PublicEvent
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@OptIn(ExperimentalSharedTransitionApi::class)
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class HomeDiscoverLayoutTest {
    @get:Rule val composeRule = createComposeRule()

    @Test
    @Config(qualifiers = "en-rGB-w320dp-h760dp")
    fun `compact discover cards stack in one column and open the game`() {
        var opened: String? = null
        render(ThemeMode.Dark, onOpen = { opened = it })

        assertEquals(288f, widthDpOf("rematch"), 1f)
        assertTrue(topDpOf("sweat") > topDpOf("rematch"))
        composeRule.onNodeWithTag("game_summary_card_rematch").performClick()
        composeRule.runOnIdle { assertEquals("rematch", opened) }
    }

    @Test
    @Config(qualifiers = "en-rGB-w840dp-h900dp")
    fun `wide discover cards share the row at the token width`() {
        render(ThemeMode.Light)

        assertEquals(topDpOf("excuses"), topDpOf("rematch"), 1f)
        assertEquals(topDpOf("rematch"), topDpOf("sweat"), 1f)
        listOf("excuses", "rematch", "sweat").forEach { id ->
            assertEquals(264f, widthDpOf(id), 1f)
        }
    }

    @Test
    @Config(qualifiers = "en-rGB-w840dp-h900dp")
    fun `last discover row keeps the grid cell width and first column alignment`() {
        render(ThemeMode.Light, events = games + fourthGame)

        assertEquals(264f, widthDpOf("fourth"), 1f)
        assertEquals(leftDpOf("excuses"), leftDpOf("fourth"), 1f)
        assertTrue(topDpOf("fourth") > topDpOf("excuses"))
    }

    private fun render(
        mode: ThemeMode,
        events: List<PublicEvent> = games,
        onOpen: (String) -> Unit = {},
    ) {
        val viewModel = mockk<GamesViewModel>(relaxed = true)
        every { viewModel.ownedGames } returns MutableStateFlow(emptyList())
        every { viewModel.adminGames } returns MutableStateFlow(emptyList())
        every { viewModel.followedGames } returns MutableStateFlow(emptyList())
        every { viewModel.archivedOwned } returns MutableStateFlow(emptyList())
        every { viewModel.refreshing } returns MutableStateFlow(false)
        every { viewModel.suggestionsPanel } returns MutableStateFlow(emptyList())
        every { viewModel.recentlyViewed } returns MutableStateFlow(emptyList())
        every { viewModel.participatedEvents } returns MutableStateFlow(emptyList())
        every { viewModel.home } returns MutableStateFlow(HomeResponse(discover = events))
        every { viewModel.invitations } returns MutableStateFlow(emptyList())
        every { viewModel.rosterAdds } returns MutableStateFlow(emptyList())
        every { viewModel.showAddGamesPrompt } returns MutableStateFlow(false)
        composeRule.setContent {
            ConvocadosTheme(themeMode = mode) {
                SharedTransitionLayout {
                    val sharedTransitions = this
                    AnimatedVisibility(visible = true) {
                        GamesScreen(
                            onEventClick = onOpen,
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

    private fun nodeOf(id: String) =
        composeRule.onNodeWithTag("game_summary_card_$id", useUnmergedTree = true).fetchSemanticsNode()

    private fun widthDpOf(id: String): Float {
        val node = nodeOf(id)
        return node.boundsInRoot.width / node.layoutInfo.density.density
    }

    private fun leftDpOf(id: String): Float {
        val node = nodeOf(id)
        return node.boundsInRoot.left / node.layoutInfo.density.density
    }

    private fun topDpOf(id: String): Float {
        val node = nodeOf(id)
        return node.boundsInRoot.top / node.layoutInfo.density.density
    }

    private val longTitle = "The Rematch Nobody Asked For at the End of the Season"
    private val longVenue = "Campo Municipal da Constituição, entrada principal pela Rua de Faria Guimarães"
    private val fourthGame = PublicEvent(
        "fourth", "Night Game", "Court 2", sport = "football-5v5",
        dateTime = "2026-12-17T19:00:00Z", maxPlayers = 10, playerCount = 4, spotsLeft = 6,
    )
    private val games = listOf(
        PublicEvent("excuses", "Excuses & Exercise", "CA 20", sport = "football-5v5", dateTime = "2026-12-15T20:06:00Z", maxPlayers = 10, playerCount = 9, spotsLeft = 1),
        PublicEvent("rematch", longTitle, longVenue, sport = "football-7v7", dateTime = "2026-12-15T09:42:00Z", maxPlayers = 14, playerCount = 14, spotsLeft = 0),
        PublicEvent("sweat", "Sweat Now, Beer Later", sport = "football-7v7", dateTime = "2026-12-16T22:01:00Z", maxPlayers = 14, playerCount = 0, spotsLeft = 14),
    )
}
