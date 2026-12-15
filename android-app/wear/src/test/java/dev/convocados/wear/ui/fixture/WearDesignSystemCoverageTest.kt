package dev.convocados.wear.ui.fixture

import dev.convocados.designsystem.DesignSystemCatalog
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** Keeps every Wear production screen registered for design-system review. */
class WearDesignSystemCoverageTest {
    @Test
    fun catalogMatchesProductionScreens() {
        val actual = File("src/main/java/dev/convocados/wear/ui/screen").walkTopDown()
            .filter { it.isFile && it.name.endsWith("Screen.kt") }
            .map { it.path.replace('\\', '/') }
            .toSet()
        val registered = DesignSystemCatalog.wearScreens
            .map { it.source.removePrefix("android-app/wear/") }
            .toSet()
        assertEquals(actual, registered)
        assertEquals(registered.size, DesignSystemCatalog.wearScreens.map { it.name }.toSet().size)
    }
}
