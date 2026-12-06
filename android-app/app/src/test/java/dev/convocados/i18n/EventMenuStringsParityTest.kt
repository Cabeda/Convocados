package dev.convocados.i18n

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The event page's overflow menu and its roster reorder actions must not show
 * (or announce) English in a translated locale (#1713). The keys asserted here
 * are the ones the UI actually passes to `stringResource`: the menu rows in
 * `EventMenuSheet.kt` / `EventHeaderBar.kt` and the reorder content descriptions
 * in `EventDetailScreen.kt`. A locale that falls back to the English default
 * fails the build, and the composables cannot hardcode a label again.
 */
class EventMenuStringsParityTest {
    private val localeSuffixes = listOf("-pt", "-es", "-fr", "-de", "-it")

    /** Every key a translated event menu or roster reorder control renders. */
    private val renderedKeys = listOf(
        "story_menu_calendar",
        "story_attendance",
        "story_activity_log",
        "story_payments_page_title",
        "story_more_actions",
        "move_up",
        "move_down",
    )

    @Test
    fun `rendered event menu and reorder keys are translated in every non-English locale`() {
        val english = parseResources(readStringsFile(""))
        for (key in renderedKeys) {
            val englishValue = english[key]
            assertTrue("Missing English key in values/strings.xml: $key", englishValue != null)
            for (locale in localeSuffixes) {
                val actual = parseResources(readStringsFile(locale))[key]
                assertTrue("Missing key in values$locale/strings.xml: $key", actual != null)
                assertTrue("Empty key in values$locale/strings.xml: $key", actual!!.isNotBlank())
                assertNotEquals(
                    "values$locale/strings.xml still falls back to English for `$key`: '$actual'",
                    englishValue,
                    actual,
                )
            }
        }
    }

    @Test
    fun `event menu composables pass no English string literal to the UI`() {
        val files = listOf(
            File("src/main/java/dev/convocados/ui/screen/event/story/EventMenuSheet.kt"),
            File("src/main/java/dev/convocados/ui/screen/event/story/EventHeaderBar.kt"),
        )
        assertTrue("menu composables not found from ${File(".").absolutePath}", files.all { it.isFile })
        val offenders = files.flatMap { file ->
            file.readLines().withIndex().filter { (_, line) ->
                val code = line.substringBefore("//")
                literalGuards.any { it.containsMatchIn(code) }
            }.map { "${file.name}:${it.index + 1}: ${it.value.trim()}" }
        }
        assertTrue(
            "Hardcoded English label in the event menu (use a string resource):\n" + offenders.joinToString("\n"),
            offenders.isEmpty(),
        )
    }

    @Test
    fun `the literal guard can fail`() {
        assertTrue(textLiteral.containsMatchIn("Text(\"More actions\")"))
        assertTrue(namedLabelLiteral.containsMatchIn("Text(text = \"Attendance\")"))
        assertTrue(namedLabelLiteral.containsMatchIn("MenuRow(label = \"More\")"))
        assertTrue(contentDescriptionLiteral.containsMatchIn("contentDescription = \"More actions\""))
        assertFalse(textLiteral.containsMatchIn("Text(label)"))
        assertFalse(namedLabelLiteral.containsMatchIn("label = stringResource(R.string.story_more_actions)"))
        assertFalse(contentDescriptionLiteral.containsMatchIn("contentDescription = null"))
    }

    private val textLiteral = Regex("\\bText\\s*\\(\\s*\"")
    private val namedLabelLiteral = Regex("\\b(text|label|title)\\s*=\\s*\"")
    private val contentDescriptionLiteral = Regex("contentDescription\\s*=\\s*\"")
    private val literalGuards = listOf(textLiteral, namedLabelLiteral, contentDescriptionLiteral)

    private fun readStringsFile(localeSuffix: String): String {
        val file = File("src/main/res/values$localeSuffix/strings.xml")
        check(file.isFile) { "strings.xml not found at ${file.absolutePath}" }
        return file.readText()
    }

    private fun parseResources(xml: String): Map<String, String> {
        val result = mutableMapOf<String, String>()
        val regex = Regex("""<string\s+name="([^"]+)"\s*>([^<]*)</string>""")
        for (match in regex.findAll(xml)) {
            result[match.groupValues[1]] = match.groupValues[2]
        }
        return result
    }
}
