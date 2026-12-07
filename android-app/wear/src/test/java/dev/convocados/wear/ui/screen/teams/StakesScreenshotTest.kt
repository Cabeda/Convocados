package dev.convocados.wear.ui.screen.teams

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.TransformingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberTransformingLazyColumnState
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.wear.ui.roundBezelClip
import dev.convocados.wear.ui.roundListContentPadding
import dev.convocados.wear.ui.theme.ConvocadosWearTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Round, square and small-round evidence for the wrist Stakes Preview. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class StakesScreenshotTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    @Config(qualifiers = "w390dp-h390dp-round")
    fun round() = shot("stakes_round")
    @Test
    @Config(qualifiers = "w390dp-h390dp-notround")
    fun square() = shot("stakes_square")
    @Test
    @Config(qualifiers = "w192dp-h192dp-round")
    fun smallRound() = shot("stakes_small_round")

    private fun shot(name: String) {
        composeRule.setContent {
            ConvocadosWearTheme {
                Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).roundBezelClip()) {
                    val state = rememberTransformingLazyColumnState()
                    ScreenScaffold(scrollState = state) { padding ->
                        TransformingLazyColumn(state = state, contentPadding = roundListContentPadding(padding)) {
                            item { Spacer(Modifier.height(40.dp)) }
                            item { StakesSection(stakesPreview(), 0, "Reds" to "Blues", {}) }
                        }
                    }
                }
            }
        }
        composeRule.waitForIdle()
        composeRule.onRoot().captureRoboImage("src/test/screenshots/stakes/$name.png")
    }
}
