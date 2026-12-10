package dev.convocados.ui.screen.event

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.data.api.UpNextGame
import dev.convocados.ui.screen.games.FeaturedGame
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
class FeaturedGameTest {
    @get:Rule val composeRule = createComposeRule()

    @Test fun `a full match can still open details for the bench flow`() {
        var opens = 0
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Dark) {
                FeaturedGame(
                    UpNextGame(
                        id = "test", title = "Friday five-a-side", location = "Campo da Constituição",
                        dateTime = "2026-03-10T18:30:00Z", timezone = "Europe/Madrid",
                        maxPlayers = 10, playerCount = 10,
                    ),
                    onOpen = { opens++ },
                )
            }
        }
        composeRule.onNodeWithText("19:30").assertIsDisplayed()
        composeRule.onNodeWithText("Full").assertIsDisplayed()
        composeRule.onNodeWithTag("featured-open").performClick()
        composeRule.runOnIdle { assertEquals(1, opens) }
    }
}
