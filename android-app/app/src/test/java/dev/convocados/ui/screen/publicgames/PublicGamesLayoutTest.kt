package dev.convocados.ui.screen.publicgames

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionLayout
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.PublicEvent
import dev.convocados.designsystem.MatchDayTokens
import dev.convocados.ui.screen.games.gameSummaryColumns
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import io.mockk.Runs
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.verify
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
class PublicGamesLayoutTest {
    @get:Rule val composeRule = createComposeRule()

    @Test
    fun `column contract uses the documented grid minimum`() {
        assertEquals(256, MatchDayTokens.CARD_GRID_MIN)
        assertEquals(1, gameSummaryColumns(288.dp))
        assertEquals(3, gameSummaryColumns(808.dp))
    }

    @Test
    @Config(qualifiers = "en-rGB-w320dp-h760dp")
    fun `compact cards show complete names and venues and still open full games`() {
        var opened: String? = null
        render(ThemeMode.Dark, { opened = it })
        capture("public-games-compact-dark")

        assertWholeText(longTitle)
        assertWholeText(longVenue)
        assertTrue(topOf("Full") > topOf(longTitle))
        assertEquals(288f, widthDpOf("rematch"), 1f)
        composeRule.onNodeWithText(longTitle).performClick()
        composeRule.runOnIdle { assertEquals("rematch", opened) }
    }

    @Test
    @Config(qualifiers = "en-rGB-w840dp-h900dp")
    fun `wide cards share a row`() {
        render(ThemeMode.Light)
        capture("public-games-tablet-light")

        assertEquals(topOf("Excuses & Exercise"), topOf(longTitle), 1f)
        assertEquals(topOf(longTitle), topOf("Sweat Now, Beer Later"), 1f)
        assertEquals(topOf("1 spot left"), topOf("Full"), 1f)
        assertEquals(topOf("Full"), topOf("14 spots left"), 1f)
        listOf("excuses", "rematch", "sweat").forEach { id ->
            assertEquals(264f, widthDpOf(id), 1f)
        }
        assertWholeText(longTitle)
        assertWholeText(longVenue)
    }

    @Test
    @Config(qualifiers = "en-rGB-w840dp-h900dp")
    fun `last row keeps the grid cell width and first column alignment`() {
        render(ThemeMode.Light, events = games + fourthGame)

        assertEquals(264f, widthDpOf("fourth"), 1f)
        assertEquals(leftDpOf("excuses"), leftDpOf("fourth"), 1f)
        assertTrue(topDpOf("fourth") > topDpOf("excuses"))
    }

    @Test
    @Config(qualifiers = "en-rGB-w840dp-h900dp")
    fun `load more button requests the next page`() {
        val viewModel = render(ThemeMode.Light, hasMore = true)

        composeRule.onNodeWithText("Load more").assertIsDisplayed().performClick()
        composeRule.runOnIdle { verify { viewModel.loadMore() } }
    }

    private fun render(
        mode: ThemeMode,
        onOpen: (String) -> Unit = {},
        events: List<PublicEvent> = games,
        hasMore: Boolean = false,
    ): PublicGamesViewModel {
        val viewModel = mockk<PublicGamesViewModel>()
        every { viewModel.events } returns MutableStateFlow(events)
        every { viewModel.loading } returns MutableStateFlow(false)
        every { viewModel.hasMore } returns MutableStateFlow(hasMore)
        every { viewModel.sportFilter } returns MutableStateFlow("all")
        every { viewModel.loadMore() } just Runs
        composeRule.setContent {
            ConvocadosTheme(themeMode = mode) {
                SharedTransitionLayout {
                    val sharedTransitions = this
                    AnimatedVisibility(visible = true) {
                        PublicGamesScreen(onOpen, {}, viewModel, sharedTransitions, this)
                    }
                }
            }
        }
        return viewModel
    }

    private fun assertWholeText(text: String) {
        val node = composeRule.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode()
        val layouts = mutableListOf<TextLayoutResult>()
        node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(layouts)
        val layout = layouts.single()
        assertFalse("Text overflowed: $text", layout.hasVisualOverflow)
        assertEquals(text.length, layout.getLineEnd(layout.lineCount - 1, visibleEnd = true))
    }

    private fun topOf(text: String) =
        composeRule.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.top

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

    private fun capture(name: String) {
        val directory = System.getenv("CONVOCADOS_ANDROID_REVIEW_DIR") ?: return
        composeRule.onRoot().captureRoboImage("$directory/$name.png")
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
