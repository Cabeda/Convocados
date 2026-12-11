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

    @Test fun `a live recurring game shows its served kickoff, not next occurrence`() {
        val kickoff = java.time.Instant.now().minusSeconds(20 * 60)
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Dark) {
                FeaturedGame(
                    UpNextGame(
                        id = "live", title = "Weekly Run", location = "Park",
                        dateTime = kickoff.toString(), timezone = "UTC",
                        maxPlayers = 10, playerCount = 5, isRecurring = true,
                        recurrenceRule = """{"freq":"weekly","interval":1}""",
                        status = "in_progress",
                    ),
                    onOpen = {},
                )
            }
        }
        val expected = dev.convocados.ui.screen.event.story.gameDateParts(
            kickoff.toEpochMilli(), "UTC", java.util.Locale.UK,
        )
        composeRule.onNodeWithTag("featured-kickoff").assertIsDisplayed()
        composeRule.onNodeWithText(expected.spoken).assertIsDisplayed()
        composeRule.onNodeWithText(expected.time).assertIsDisplayed()
    }

    @Test fun `an upcoming past recurring game advances to the next occurrence`() {
        val kickoff = java.time.Instant.now().minusSeconds(24 * 60 * 60)
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Dark) {
                FeaturedGame(
                    UpNextGame(
                        id = "upcoming", title = "Weekly Run", location = "Park",
                        dateTime = kickoff.toString(), timezone = "UTC",
                        maxPlayers = 10, playerCount = 5, isRecurring = true,
                        recurrenceRule = """{"freq":"weekly","interval":1}""",
                        status = "upcoming",
                    ),
                    onOpen = {},
                )
            }
        }
        val expected = dev.convocados.ui.screen.event.story.gameDateParts(
            kickoff.plusSeconds(7 * 24 * 60 * 60L).toEpochMilli(), "UTC", java.util.Locale.UK,
        )
        composeRule.onNodeWithText(expected.spoken).assertIsDisplayed()
    }
}
