package dev.convocados.ui.screen.rankings

import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import dev.convocados.data.api.SeasonRankMovement
import dev.convocados.data.api.SeasonRankStanding
import dev.convocados.data.api.ViewerCrewStanding
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class SeasonRankRevealTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val rank = SeasonRankMovement(
        seasonId = "s1",
        seasonName = "Spring Season",
        counted = true,
        delta = 3.0,
        before = 9.0,
        after = 12.0,
        tierBefore = 1,
        tierAfter = 1,
        place = 2,
        placeBefore = 3,
        gamesThisSeason = 5,
        edges = listOf(0.0, 2.0, 5.0, 8.0, 15.0, 18.0),
    )

    private val standing = SeasonRankStanding(
        seasonId = "s1",
        seasonName = "Spring Season",
        rank = 12.0,
        tier = 3,
        place = 2,
        gamesThisSeason = 5,
        edges = listOf(0.0, 2.0, 5.0, 8.0, 15.0, 18.0),
        crew = ViewerCrewStanding(
            crewId = "c1",
            name = "Vermelhos",
            place = 1,
            placeCount = 2,
            points = 10.0,
            pointsDelta = 3.0,
        ),
    )

    @Test
    fun `shows the settled rank, delta and tier and fires the why callback`() {
        var clicked = false
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = rank,
                    standing = standing,
                    onWhyClick = { clicked = true },
                    onViewSeason = {},
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithText("RANK UPDATED").assertIsDisplayed()
        composeRule.onNodeWithText("12").assertIsDisplayed()
        composeRule.onNodeWithText("+3 RP").assertIsDisplayed()
        composeRule.onNodeWithText("Silver", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("How rank works").performClick()
        assertTrue(clicked)
    }

    @Test
    fun `fires the dismiss callback when the dismiss button is tapped`() {
        var dismissed = false
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = rank,
                    standing = null,
                    onWhyClick = {},
                    onViewSeason = {},
                    onDismiss = { dismissed = true },
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithContentDescription("Dismiss Rank").performClick()
        assertTrue(dismissed)
    }

    @Test
    fun `a counted game shows the Place it moved to and the exact RP it paid, never an unlock counter`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(rank = rank, standing = null, onWhyClick = {}, onViewSeason = {}, onDismiss = {}, animate = false)
            }
        }
        composeRule.onNodeWithTag("season_rank_place").assertIsDisplayed()
        composeRule.onNodeWithText("Place 3 → 2").assertIsDisplayed()
        composeRule.onNodeWithText("+3 RP").assertIsDisplayed()
        composeRule.onNodeWithText("Provisional").assertDoesNotExist()
    }

    @Test
    fun `a draw and a loss read plus one and plus zero`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(rank = rank.copy(delta = 0.0, before = 12.0, after = 12.0, placeBefore = 2), standing = null, onWhyClick = {}, onViewSeason = {}, onDismiss = {}, animate = false)
            }
        }
        composeRule.onNodeWithText("+0 RP").assertIsDisplayed()
        composeRule.onNodeWithText("Place 2").assertIsDisplayed()
    }

    @Test
    fun `a counted game with a share action shows Share result and fires it`() {
        var shared = false
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = rank, standing = null, onWhyClick = {}, onViewSeason = {}, onDismiss = {},
                    onShareResult = { shared = true }, animate = false,
                )
            }
        }
        composeRule.onNodeWithTag("season_rank_share").assertIsDisplayed()
        composeRule.onNodeWithTag("season_rank_share").performClick()
        assertTrue(shared)
    }

    @Test
    fun `the share button stays fully inside the card at phone width`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = rank, standing = null, onWhyClick = {}, onViewSeason = {}, onDismiss = {},
                    onShareResult = {}, animate = false,
                )
            }
        }
        val card = composeRule.onNodeWithTag("season_rank_reveal").getBoundsInRoot()
        val share = composeRule.onNodeWithTag("season_rank_share").getBoundsInRoot()
        assertTrue("share right ${share.right} beyond card right ${card.right}", share.right <= card.right)
        assertTrue("share bottom ${share.bottom} beyond card bottom ${card.bottom}", share.bottom <= card.bottom)
    }

    @Test
    fun `no share action means no share button`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(rank = rank, standing = null, onWhyClick = {}, onViewSeason = {}, onDismiss = {}, animate = false)
            }
        }
        composeRule.onNodeWithTag("season_rank_share").assertDoesNotExist()
    }

    @Test
    fun `a standing shows its Place`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(rank = null, standing = standing, onWhyClick = {}, onViewSeason = {}, onDismiss = {}, animate = false)
            }
        }
        composeRule.onNodeWithText("Place 2").assertIsDisplayed()
    }

    @Test
    fun `standing without a counted rank shows rank standing, no delta and the score cue`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = null,
                    standing = standing,
                    onWhyClick = {},
                    onViewSeason = {},
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithTag("season_rank_reveal").assertIsDisplayed()
        composeRule.onNodeWithText("RANK STANDING").assertIsDisplayed()
        composeRule.onNodeWithText("12").assertIsDisplayed()
        composeRule.onNodeWithText("+3 RP").assertDoesNotExist()
        composeRule.onNodeWithTag("season_rank_cue").assertIsDisplayed()
        composeRule.onNodeWithText("This game updates your Rank — enter the score first").assertIsDisplayed()
        composeRule.onNodeWithText("View season").assertIsDisplayed()
    }

    @Test
    fun `hides the tier bar at the top tier and shows a plain top tier label`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = null,
                    standing = standing.copy(tier = 5, rank = 20.0),
                    onWhyClick = {},
                    onViewSeason = {},
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithTag("season_rank_progress").assertDoesNotExist()
        composeRule.onNodeWithText("Top tier").assertIsDisplayed()
    }

    @Test
    fun `shows a tier bar while a tier is still ahead`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = null,
                    standing = standing,
                    onWhyClick = {},
                    onViewSeason = {},
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithTag("season_rank_progress").assertIsDisplayed()
        composeRule.onNodeWithText("3 RP to Diamond").assertIsDisplayed()
    }

    @Test
    fun `shows the crew place, points and game points delta chip`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = rank,
                    standing = standing,
                    onWhyClick = {},
                    onViewSeason = {},
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithTag("season_rank_crew").assertIsDisplayed()
        composeRule.onNodeWithText("Vermelhos", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("#1 of 2", substring = true, useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("10 pts", substring = true, useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("+3 pts", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w320dp-h800dp")
    fun `the crew delta chip stays on one line on a narrow fold cover screen`() {
        val narrow = standing.copy(
            crew = ViewerCrewStanding(
                crewId = "c1",
                name = "old bones",
                place = 3,
                placeCount = 3,
                points = 10.25,
                pointsDelta = 10.25,
            ),
        )
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = rank,
                    standing = narrow,
                    onWhyClick = {},
                    onViewSeason = {},
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithText("+10.25 pts", useUnmergedTree = true).assertIsDisplayed()
        val chip = composeRule.onNodeWithTag("season_rank_crew_delta").getBoundsInRoot()
        assertTrue("the delta chip was squeezed to ${chip.right - chip.left}", chip.right - chip.left >= 48.dp)
        assertTrue("the delta chip wrapped to ${chip.bottom - chip.top}", chip.bottom - chip.top <= 40.dp)

        val label = composeRule.onNodeWithText("Crew", useUnmergedTree = true).getBoundsInRoot()
        val name = composeRule.onNodeWithText("old bones", useUnmergedTree = true).getBoundsInRoot()
        val labelCenter = (label.top.value + label.bottom.value) / 2f
        val nameCenter = (name.top.value + name.bottom.value) / 2f
        assertTrue(
            "the crew label and name split across lines (label center $labelCenter, name center $nameCenter)",
            kotlin.math.abs(labelCenter - nameCenter) <= 8f,
        )
    }

    @Test
    fun `the crew identity and place groups stay centred on the same line at default width`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = rank,
                    standing = standing,
                    onWhyClick = {},
                    onViewSeason = {},
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        val identity = composeRule.onNodeWithTag("season_rank_crew_identity", useUnmergedTree = true).getBoundsInRoot()
        val placePoints = composeRule.onNodeWithTag("season_rank_crew_place_points", useUnmergedTree = true).getBoundsInRoot()
        val identityCenter = (identity.top.value + identity.bottom.value) / 2f
        val placePointsCenter = (placePoints.top.value + placePoints.bottom.value) / 2f
        assertTrue(
            "the crew identity and place groups are not centre-aligned (identity center $identityCenter, place center $placePointsCenter)",
            kotlin.math.abs(identityCenter - placePointsCenter) <= 1.5f,
        )
    }

    @Test
    fun `fires the view season callback`() {
        var viewed = false
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = null,
                    standing = standing,
                    onWhyClick = {},
                    onViewSeason = { viewed = true },
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithText("View season").performClick()
        assertTrue(viewed)
    }

    @Test
    fun `renders nothing when there is neither a counted rank nor a standing`() {
        composeRule.setContent {
            MaterialTheme {
                SeasonRankReveal(
                    rank = rank.copy(counted = false),
                    standing = null,
                    onWhyClick = {},
                    onViewSeason = {},
                    onDismiss = {},
                    animate = false,
                )
            }
        }
        composeRule.onNodeWithTag("season_rank_reveal").assertDoesNotExist()
    }
}
