package dev.convocados.ui.screen.stats

import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.EventStats
import dev.convocados.data.api.PlayerBadge
import dev.convocados.data.api.PlayerMilestone
import dev.convocados.data.api.PlayerProgress
import dev.convocados.data.api.PlayerProgressSeason
import dev.convocados.data.api.PlayerQuest
import dev.convocados.data.api.PlayerStats
import dev.convocados.data.api.QuestLine
import dev.convocados.data.api.StatsSummary
import dev.convocados.ui.theme.ConvocadosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class StatsContentTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `fixture stats render summary and navigate to an event`() {
        val stats = PlayerStats(
            summary = StatsSummary(totalGames = 18, totalWins = 11, totalDraws = 2, totalLosses = 5, winRate = 0.61, avgRating = 1240),
            events = listOf(EventStats(eventId = "event-1", eventTitle = "Tuesday Football", gamesPlayed = 8, rating = 1260, wins = 5, draws = 1, losses = 2)),
        )
        var clickedEvent: String? = null

        composeRule.setContent {
            ConvocadosTheme {
                StatsContent(
                    stats = stats,
                    loading = false,
                    error = null,
                    onRefresh = {},
                    onEventClick = { clickedEvent = it },
                )
            }
        }

        composeRule.onNodeWithText("Tuesday Football").performClick()

        assertEquals("event-1", clickedEvent)
    }

    @Test
    fun `progress fixture renders hero milestone quest and badges`() {
        composeRule.setContent {
            ConvocadosTheme {
                StatsContent(
                    stats = progressFixture(),
                    loading = false,
                    error = null,
                    onRefresh = {},
                    onEventClick = {},
                )
            }
        }

        composeRule.onNodeWithText("1240 Rank Points · Tuesday Football").assertExists()
        composeRule.onNodeWithText("🔥 4-game streak").assertExists()
        composeRule.onNodeWithText("Next up: 1 to go — five MVP awards").assertExists()
        composeRule.onNodeWithText("Play 3 this month").assertExists()
        composeRule.onNodeWithText("First Win").assertExists()
        composeRule.onRoot().captureRoboImage("src/test/screenshots/stats-progress.png")
    }

    private fun progressFixture() = PlayerStats(
        summary = StatsSummary(
            totalGames = 47, totalWins = 28, totalDraws = 9, totalLosses = 10,
            winRate = 0.6, avgRating = 1240, totalGoals = 12, totalAssists = 5, totalMvpAwards = 4,
        ),
        events = listOf(
            EventStats(eventId = "event-1", eventTitle = "Tuesday Football", gamesPlayed = 31, rating = 1260, wins = 19, draws = 4, losses = 8, goals = 9, assists = 3),
        ),
        progress = PlayerProgress(
            form = listOf("W", "W", "D", "W", "L"),
            formWins = 3,
            streak = 4,
            longestStreak = 9,
            bestMonthGoals = 4,
            badges = listOf(
                PlayerBadge(id = "firstWin", earned = true, value = 1, target = 1),
                PlayerBadge(id = "tenGames", earned = true, value = 10, target = 10),
                PlayerBadge(id = "everPresent", earned = true, value = 1, target = 1),
                PlayerBadge(id = "firstMvp", earned = true, value = 1, target = 1),
                PlayerBadge(id = "hatTrick", earned = false, value = 0, target = 1),
                PlayerBadge(id = "fiveMvps", earned = false, value = 4, target = 5),
                PlayerBadge(id = "fiftyGames", earned = false, value = 47, target = 50),
                PlayerBadge(id = "crew20", earned = false, value = 17, target = 20),
            ),
            quest = PlayerQuest(
                play = QuestLine(value = 2, target = 3),
                score = QuestLine(value = 0, target = 1),
                vote = QuestLine(value = 1, target = 1),
            ),
            milestone = PlayerMilestone(kind = "mvp5", remaining = 1, pct = 80),
            season = PlayerProgressSeason(
                eventId = "event-1", eventTitle = "Tuesday Football", rp = 1240,
                tierName = "Gold", nextTierName = "Platinum", toNextRp = 360, pct = 20,
                chaseName = "Marta R.", chaseGap = 55,
            ),
        ),
    )
}
