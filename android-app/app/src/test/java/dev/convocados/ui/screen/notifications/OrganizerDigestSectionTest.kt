package dev.convocados.ui.screen.notifications

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import dev.convocados.ui.theme.ConvocadosTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** ADR 0018 digest UI states: push-off lock, hint, time row, and HH:MM validation. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class OrganizerDigestSectionTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `digest switch is disabled while push is off and the time row is hidden`() {
        composeRule.setContent {
            ConvocadosTheme {
                OrganizerDigestSection(
                    digestMode = false, digestTime = "09:00", pushEnabled = false,
                    onToggle = {}, onSaveTime = {},
                )
            }
        }

        composeRule.onNodeWithTag("digest-mode-switch").assertIsNotEnabled()
        composeRule.onNodeWithText("Applies only to games you organize.", substring = true).assertIsDisplayed()
        composeRule.onNodeWithTag("digest-time-field").assertDoesNotExist()
    }

    @Test
    fun `digest switch is enabled with push on and reports both directions`() {
        var toggled: Boolean? = null
        var digestMode by mutableStateOf(true)
        composeRule.setContent {
            ConvocadosTheme {
                OrganizerDigestSection(
                    digestMode = digestMode, digestTime = "09:00", pushEnabled = true,
                    onToggle = { toggled = it; digestMode = it }, onSaveTime = {},
                )
            }
        }

        composeRule.onNodeWithTag("digest-mode-switch").assertIsEnabled()
        composeRule.onNodeWithTag("digest-time-field").assertIsDisplayed()

        // The Switch passes its *new* checked value to onToggle: an on switch
        // clicked reports off, and the time row disappears with the new state.
        composeRule.onNodeWithTag("digest-mode-switch").performClick()
        assertEquals(false, toggled)
        composeRule.onNodeWithTag("digest-time-field").assertDoesNotExist()

        // Reverse direction: the recomposed off switch reports on when clicked.
        toggled = null
        composeRule.onNodeWithTag("digest-mode-switch").performClick()
        assertEquals(true, toggled)
    }

    @Test
    fun `an invalid summary time disables save`() {
        composeRule.setContent {
            ConvocadosTheme {
                OrganizerDigestSection(
                    digestMode = true, digestTime = "25:00", pushEnabled = true,
                    onToggle = {}, onSaveTime = { throw AssertionError("invalid time must not be sent") },
                )
            }
        }

        composeRule.onNodeWithTag("digest-time-save").assertIsNotEnabled()
    }

    @Test
    fun `a valid summary time is passed through to the view model for normalising`() {
        var saved: String? = null
        composeRule.setContent {
            ConvocadosTheme {
                OrganizerDigestSection(
                    digestMode = true, digestTime = "9:5", pushEnabled = true,
                    onToggle = {}, onSaveTime = { saved = it },
                )
            }
        }

        composeRule.onNodeWithTag("digest-time-save").assertIsEnabled().performClick()
        // The ViewModel normalises the accepted entry to "09:05" before the PUT.
        assertEquals("9:5", saved)
    }
}
