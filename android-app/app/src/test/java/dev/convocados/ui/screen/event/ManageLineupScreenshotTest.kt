package dev.convocados.ui.screen.event

import androidx.compose.material3.Surface
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import dev.convocados.data.api.Player
import dev.convocados.ui.screen.event.story.ManageLineupSheet
import dev.convocados.ui.theme.ConvocadosTheme
import dev.convocados.ui.theme.ThemeMode
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Goldens for the Manage lineup sheet: the drag grip on every row, and the Undo a removal leaves while the sheet stays
 * open. Record with `./gradlew :app:recordRoborazziDebug --tests "*ManageLineupScreenshotTest"`.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class ManageLineupScreenshotTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val players = listOf(
        Player("a", "Ana", 0, userId = "u1", position = "GK"),
        Player("b", "Beto", 1),
        Player("c", "Cris", 2),
    )

    private fun snapshot(name: String, removed: String? = null) {
        composeRule.setContent {
            ConvocadosTheme(themeMode = ThemeMode.Light) {
                Surface {
                    ManageLineupSheet(
                        players = players, maxPlayers = 2, viewerId = "u1", onMoveUp = {}, onMoveDown = {}, onSetPosition = { _, _ -> },
                        onRemove = {}, onDismiss = {}, removedName = removed,
                    )
                }
            }
        }
        composeRule.onNodeWithTag("manage-lineup").captureRoboImage("src/test/screenshots/manage-lineup/$name.png")
    }

    @Test fun manage_lineup() = snapshot("manage_lineup_light")

    @Test fun manage_lineup_after_a_removal() = snapshot("manage_lineup_undo_light", removed = "Duda")
}
