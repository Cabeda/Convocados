package dev.convocados.ui.screen.event

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.Player
import dev.convocados.data.api.SetScore
import dev.convocados.ui.screen.event.story.AddCapsule
import dev.convocados.ui.screen.event.story.EventHeaderBar
import dev.convocados.ui.screen.event.story.EventHeaderUi
import dev.convocados.ui.screen.event.story.SignedOutEntry
import dev.convocados.ui.screen.event.story.JoinUi
import dev.convocados.ui.screen.event.story.LineupHeader
import dev.convocados.ui.screen.event.story.LiveScore
import dev.convocados.ui.screen.event.story.LiveSetsScore
import dev.convocados.ui.screen.event.story.matchScoreFromSets
import dev.convocados.ui.screen.event.story.NextGameHeader
import dev.convocados.ui.screen.event.story.NextGamePhase
import dev.convocados.ui.screen.event.story.NextGameUi
import dev.convocados.ui.screen.event.story.RemoveRule
import dev.convocados.ui.screen.event.story.RepeatLabel
import dev.convocados.ui.screen.event.story.RosterRows
import dev.convocados.ui.screen.event.story.RsvpRow
import dev.convocados.ui.screen.event.story.RsvpView
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The event page's story blocks, rendered on the JVM (Robolectric), so the rules the pure tests state are also seen
 * on the composables: what the header does NOT say, when "Next game" labels itself, who gets a remove button.
 * The screenshots are recorded with `./gradlew :app:recordRoborazziDebug`; a plain test run does not rewrite them.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class EventStoryUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val kickoff = Instant.parse("2026-03-10T19:30:00Z").toEpochMilli()
    private val minute = 60_000L

    private fun nextGame(phase: NextGamePhase = NextGamePhase.Open, showLabel: Boolean = false, price: Boolean = true) = NextGameUi(
        phase = phase, startMs = kickoff, endMs = kickoff + 60 * minute, displayStartMs = kickoff, timezone = "UTC",
        showLabel = showLabel, repeat = RepeatLabel.Weekly, durationMinutes = 60,
        priceEach = if (price) "€5" else null, priceTotal = null, askForPrice = false,
    )

    private fun themed(dark: Boolean = false, content: @androidx.compose.runtime.Composable () -> Unit) = composeRule.setContent {
        ConvocadosTheme(themeMode = if (dark) ThemeMode.Dark else ThemeMode.Light) { Surface { Column(Modifier.padding(16.dp)) { content() } } }
    }

    private fun player(id: String, name: String, userId: String? = null) = Player(id = id, name = name, order = 0, userId = userId)

    // ── header ─────────────────────────────────────────────────────────

    @Test fun `the header says the title and the place, and never when, how long or how much`() {
        themed {
            EventHeaderBar(
                ui = EventHeaderUi("Thursday five-a-side with a rather long name that has to wrap", "Campo da Luz, Lisboa", canEdit = true, showShare = true, showFollow = true, following = false),
                onBack = {}, onEdit = {}, onShare = {}, onFollow = {}, onMore = {}, onOpenPlace = {}, onAddPlace = {},
            )
        }
        composeRule.onNodeWithTag("header-title").assertIsDisplayed()
        composeRule.onNodeWithTag("header-place").assertIsDisplayed()
        composeRule.onNode(hasText("Campo da Luz")).assertIsDisplayed()
        composeRule.onNode(hasText("Lisboa")).assertIsDisplayed()
        composeRule.onNodeWithTag("next-game-time").assertDoesNotExist()
        composeRule.onNodeWithTag("price-pill").assertDoesNotExist()
        composeRule.onNodeWithTag("next-game-length").assertDoesNotExist()
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_header_light.png")
    }

    @Test fun `a person who cannot edit gets no pencil, a cancelled game no share or follow`() {
        themed {
            EventHeaderBar(
                ui = EventHeaderUi("Game", "", canEdit = false, showShare = false, showFollow = false, following = false),
                onBack = {}, onEdit = {}, onShare = {}, onFollow = {}, onMore = {}, onOpenPlace = {}, onAddPlace = {},
            )
        }
        composeRule.onNodeWithTag("header-edit").assertDoesNotExist()
        composeRule.onNodeWithTag("header-share").assertDoesNotExist()
        composeRule.onNodeWithTag("header-follow").assertDoesNotExist()
        composeRule.onNodeWithTag("header-place").assertDoesNotExist()
        composeRule.onNodeWithTag("header-more").assertIsDisplayed()
    }

    @Test fun `an organizer with no place yet is asked for one`() {
        var asked = false
        themed {
            EventHeaderBar(
                ui = EventHeaderUi("Game", "", canEdit = true, showShare = true, showFollow = true, following = true),
                onBack = {}, onEdit = {}, onShare = {}, onFollow = {}, onMore = {}, onOpenPlace = {}, onAddPlace = { asked = true },
            )
        }
        composeRule.onNodeWithTag("header-place").performClick()
        assertEquals(true, asked)
    }

    // ── next game ──────────────────────────────────────────────────────

    @Test fun `the Next game label is left out when no recap sits above it`() {
        themed { NextGameHeader(nextGame(showLabel = false), nowMs = kickoff - 3 * 60 * minute, onSetPrice = {}) }
        composeRule.onNodeWithTag("next-game-label").assertDoesNotExist()
    }

    @Test fun `the Next game label shows when a recap of the last game sits above it`() {
        themed { NextGameHeader(nextGame(showLabel = true), nowMs = kickoff - 3 * 60 * minute, onSetPrice = {}) }
        composeRule.onNodeWithTag("next-game-label").assertIsDisplayed()
    }

    @Test fun `inside the last day it counts down in one status line and lists weekly, length and price`() {
        themed { NextGameHeader(nextGame(), nowMs = kickoff - (3 * 60 + 12) * minute, onSetPrice = {}) }
        composeRule.onNodeWithTag("next-game-time").assertIsDisplayed()
        composeRule.onNodeWithTag("next-game-sub").assertIsDisplayed()
        composeRule.onNode(hasText("Starts in 3 h 12 min")).assertIsDisplayed()
        composeRule.onNodeWithTag("repeat-pill").assertIsDisplayed()
        composeRule.onNodeWithTag("next-game-length").assertIsDisplayed()
        composeRule.onNodeWithTag("price-pill").assertIsDisplayed()
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_next_game_light.png")
    }

    @Test fun `while it is live there is a Live now pill and no countdown`() {
        themed(dark = true) { NextGameHeader(nextGame(phase = NextGamePhase.Live), nowMs = kickoff + 5 * minute, onSetPrice = {}) }
        composeRule.onNodeWithTag("live-pill").assertIsDisplayed()
        composeRule.onNodeWithTag("next-game-sub").assertDoesNotExist()
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_next_game_live_dark.png")
    }

    @Test fun `a viewer who may not see the price gets no price pill`() {
        themed { NextGameHeader(nextGame(price = false), nowMs = kickoff - 3 * 60 * minute, onSetPrice = {}) }
        composeRule.onNodeWithTag("price-pill").assertDoesNotExist()
    }

    @Test fun `a cancelled game shows its date and no meta row`() {
        themed { NextGameHeader(nextGame(phase = NextGamePhase.Cancelled), nowMs = kickoff - 3 * 60 * minute, onSetPrice = {}) }
        composeRule.onNodeWithTag("date-tile").assertExists()
        composeRule.onNodeWithTag("game-meta").assertDoesNotExist()
        composeRule.onNodeWithTag("next-game-sub").assertDoesNotExist()
    }

    // ── rsvp ───────────────────────────────────────────────────────────

    private val join = JoinUi(label = "I'm in", note = null, enabled = true, highlightDebt = false)

    @Test fun `a viewer on the list reads their answer and can change it`() {
        var left = false
        themed { RsvpRow(RsvpView.In("Team 2"), join, busy = false, onJoin = {}, onLeave = { left = true }) }
        composeRule.onNode(hasText("You're in · Team 2")).assertIsDisplayed()
        composeRule.onNode(hasText("Change my answer")).performClick()
        composeRule.onNode(hasText("Can't make it")).performClick()
        assertEquals(true, left)
    }

    @Test fun `a full game offers the bench and says so`() {
        themed { RsvpRow(RsvpView.Choose(full = true), join, busy = false, onJoin = {}, onLeave = {}) }
        composeRule.onNode(hasText("Join the bench")).assertIsDisplayed()
        composeRule.onNodeWithTag("full-helper").assertIsDisplayed()
    }

    @Test fun `a signed-out viewer keeps a way to sign in and can add just their name`() {
        var added: String? = null
        var signedIn = false
        themed {
            NextGameHeader(nextGame(), nowMs = kickoff - 3 * 60 * minute, onSetPrice = {})
            SignedOutEntry(rosterOpen = true, busy = false, onSignIn = { signedIn = true }, onSubmit = { added = it })
        }
        // The quiet entry exists, the panel does not open until it is asked for.
        composeRule.onNodeWithTag("guest-sign-in").assertIsDisplayed()
        composeRule.onNodeWithTag("guest-add-just-name").assertIsDisplayed()
        composeRule.onNodeWithTag("guest-name-field").assertDoesNotExist()
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_guest_entry_before.png")

        composeRule.onNodeWithTag("guest-sign-in").performClick()
        assertTrue("The account holder must be able to leave the guest path for sign-in", signedIn)

        composeRule.onNodeWithTag("guest-add-just-name").performClick()
        composeRule.onNodeWithTag("guest-name-field").assertIsDisplayed()
        composeRule.onNodeWithTag("guest-name-field").performTextInput("Ana Lopes")
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_guest_entry_after.png")
        composeRule.onNodeWithTag("guest-add-me").performClick()

        assertEquals("Ana Lopes", added)
    }

    @Test fun `a closed roster still offers sign-in but not a guest add`() {
        themed {
            NextGameHeader(nextGame(), nowMs = kickoff - 3 * 60 * minute, onSetPrice = {})
            SignedOutEntry(rosterOpen = false, busy = false, onSignIn = {}, onSubmit = {})
        }
        composeRule.onNodeWithTag("guest-sign-in").assertIsDisplayed()
        composeRule.onNodeWithTag("guest-add-just-name").assertDoesNotExist()
    }

    @Test fun `after the guest add succeeds the entry is gone, so there is no second submit to make`() {
        var added by mutableStateOf(false)
        var posted: String? = null
        themed {
            NextGameHeader(nextGame(), nowMs = kickoff - 3 * 60 * minute, onSetPrice = {})
            SignedOutEntry(
                rosterOpen = !added,
                busy = false,
                onSignIn = {},
                onSubmit = { posted = it; added = true },
            )
        }
        composeRule.onNodeWithTag("guest-add-just-name").performClick()
        composeRule.onNodeWithTag("guest-name-field").performTextInput("Ana Lopes")
        composeRule.onNodeWithTag("guest-add-me").performClick()
        assertEquals("Ana Lopes", posted)
        // The name is on the list now: no open panel and no entry to tap again (the web's `anonName` behaviour).
        composeRule.onNodeWithTag("guest-add-panel").assertDoesNotExist()
        composeRule.onNodeWithTag("guest-add-just-name").assertDoesNotExist()
        // Leaving the guest path for sign-in is still offered.
        composeRule.onNodeWithTag("guest-sign-in").assertIsDisplayed()
    }

    @Test fun `the guest add cannot be submitted twice while the first one is in flight`() {
        var added: String? = null
        themed {
            NextGameHeader(nextGame(), nowMs = kickoff - 3 * 60 * minute, onSetPrice = {})
            SignedOutEntry(rosterOpen = true, busy = true, onSignIn = {}, onSubmit = { added = it })
        }
        composeRule.onNodeWithTag("guest-add-just-name").performClick()
        composeRule.onNodeWithTag("guest-name-field").performTextInput("Ana Lopes")
        composeRule.onNodeWithTag("guest-add-me").assertIsNotEnabled().performClick()
        assertNull("A tap while the add is in flight must not post a second name", added)
    }

    // ── roster ─────────────────────────────────────────────────────────

    @Test fun `the roster is a list of names with a remove button only where the rule allows it`() {
        val ana = player("a", "Ana", userId = "u1")
        val rui = player("b", "Rui")
        val me = player("c", "Me", userId = "me")
        themed {
            LineupHeader(count = 3, max = 16)
            RosterRows(
                players = listOf(ana, rui, me), viewerId = "me",
                removeRuleOf = { if (it.userId == "u1") RemoveRule.None else RemoveRule.ConfirmGuest },
                onRemove = {}, onProfile = {},
            )
            AddCapsule(spotsLeft = 13, onOpen = {})
        }
        composeRule.onNode(hasText("Ana")).assertIsDisplayed()
        composeRule.onNode(hasText("Rui")).assertIsDisplayed()
        composeRule.onNode(hasText("13 spots left")).assertIsDisplayed()
        composeRule.onNodeWithTag("lineup-count").assertExists()
        // Ana (an account, not the viewer's) cannot be removed by this viewer; Rui (a guest) and the viewer's own row can.
        assertEquals(2, composeRule.onAllNodesWithContentDescriptionCount("Remove"))
        composeRule.onRoot().captureRoboImage("src/test/screenshots/story_roster_light.png")
    }

    @Test fun `a full game says its next friend goes on the bench`() {
        themed { AddCapsule(spotsLeft = 0, onOpen = {}) }
        composeRule.onNode(hasText("Full, goes on the bench")).assertIsDisplayed()
    }

    private fun androidx.compose.ui.test.junit4.ComposeContentTestRule.onAllNodesWithContentDescriptionCount(text: String): Int =
        onAllNodes(androidx.compose.ui.test.hasContentDescription(text)).fetchSemanticsNodes().size

    @Test fun `a viewer who is not on the list can say they can't make it`() {
        var declined = 0
        themed { RsvpRow(RsvpView.Choose(full = false), join, busy = false, onJoin = {}, onLeave = {}, onDecline = { declined++ }) }
        composeRule.onNode(hasText("Can't make it")).performClick()
        assertEquals(1, declined)
    }

    @Test fun `once they said no the row says they are out, and offers I'm in`() {
        var joined = 0
        themed { RsvpRow(RsvpView.Out, join, busy = false, onJoin = { joined++ }, onLeave = {}) }
        composeRule.onNode(hasText("You're out")).assertIsDisplayed()
        composeRule.onNode(hasText("Change my answer")).performClick()
        composeRule.onNode(hasText("I'm in")).performClick()
        assertEquals(1, joined)
    }

    @Test fun `a busy row cannot be answered twice`() {
        themed { RsvpRow(RsvpView.Choose(full = false), join, busy = true, onJoin = {}, onLeave = {}) }
        composeRule.onNode(hasText("Can't make it")).assertIsNotEnabled()
    }

    // ── live score ─────────────────────────────────────────────────────

    @Test fun `a non-scorer sees the score but no controls`() {
        themed { LiveScore("Foxes", "Lions", 0, 0, canScore = false, onIncrement = {}, onCorrect = { _, _ -> }) }
        composeRule.onNodeWithTag("live-score-one").assertIsDisplayed()
        composeRule.onNodeWithTag("live-score-add-one").assertDoesNotExist()
    }

    @Test fun `a non-scorer sees the sets won and the set lines but no controls`() {
        themed { LiveSetsScore("Foxes", "Lions", listOf(SetScore(6, 4), SetScore(6, 6, 7, 5)), canScore = false, onSetsChange = {}) }
        composeRule.onNodeWithTag("live-score-one").assertTextEquals("2")
        composeRule.onNodeWithTag("live-score-two").assertTextEquals("0")
        composeRule.onNode(hasText("6-4 · 6-6 (7-5)")).assertIsDisplayed()
        composeRule.onNodeWithTag("live-score-set-add").assertDoesNotExist()
        composeRule.onNodeWithTag("live-score-set-0-one-inc").assertDoesNotExist()
    }

    @Test fun `a scorer's taps hand the whole next set list back`() {
        var sent: List<SetScore>? = null
        themed { LiveSetsScore("Foxes", "Lions", listOf(SetScore(5, 4)), canScore = true, onSetsChange = { sent = it }) }
        composeRule.onNodeWithTag("live-score-set-0-one-inc").performClick()
        assertEquals(listOf(SetScore(6, 4)), sent)
        composeRule.onNodeWithTag("live-score-set-0-one-dec").performClick()
        assertEquals(listOf(SetScore(4, 4)), sent)
        composeRule.onNodeWithTag("live-score-set-0-tb-toggle").performClick()
        assertEquals(listOf(SetScore(5, 4, 0, 0)), sent)
        composeRule.onNodeWithTag("live-score-set-add").performClick()
        assertEquals(listOf(SetScore(5, 4), SetScore(0, 0)), sent)
    }

    @Test fun `a decrement at love-all stays at zero`() {
        var sent: List<SetScore>? = null
        themed { LiveSetsScore("Foxes", "Lions", listOf(SetScore(0, 2)), canScore = true, onSetsChange = { sent = it }) }
        composeRule.onNodeWithTag("live-score-set-0-one-dec").performClick()
        assertEquals(listOf(SetScore(0, 2)), sent)
    }

    @Test fun `sets won follow the watch completion rule`() {
        assertEquals(1 to 0, matchScoreFromSets(listOf(SetScore(6, 4), SetScore(3, 2))))
        assertEquals(0 to 1, matchScoreFromSets(listOf(SetScore(6, 6, 5, 7))))
        assertEquals(0 to 0, matchScoreFromSets(listOf(SetScore(6, 6))))
        assertEquals(0 to 0, matchScoreFromSets(listOf(SetScore(6, 6, 6, 6))))
    }
}
