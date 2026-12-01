package dev.convocados.i18n

import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The event page's overflow menu and its secondary actions must not show
 * English in a translated locale (#1713). The web source of truth is
 * `src/lib/i18n`; this pins the three keys #1691/#1698 copied over verbatim,
 * and guards the menu composables from hardcoding a label again.
 */
class EventMenuStringsParityTest {
    private val translatedKeys = mapOf(
        "add_to_calendar" to mapOf(
            "pt" to "Adicionar ao calendário",
            "es" to "Agregar al calendario",
            "fr" to "Ajouter au calendrier",
            "de" to "Zum Kalender hinzufügen",
            "it" to "Aggiungi al calendario",
        ),
        "move_up" to mapOf(
            "pt" to "Subir",
            "es" to "Subir",
            "fr" to "Monter",
            "de" to "Nach oben",
            "it" to "Sposta su",
        ),
        "move_down" to mapOf(
            "pt" to "Descer",
            "es" to "Bajar",
            "fr" to "Descendre",
            "de" to "Nach unten",
            "it" to "Sposta giù",
        ),
    )

    @Test
    fun `event menu keys are really translated in every non-English locale`() {
        for ((key, expected) in translatedKeys) {
            for ((locale, value) in expected) {
                val parsed = parseResources(readStringsFile("-$locale"))
                val actual = parsed[key]
                assertTrue("Missing key in values-$locale/strings.xml: $key", actual != null)
                assertTrue(
                    "values-$locale/strings.xml has an untranslated `$key`: '$actual' (expected '$value')",
                    actual == value,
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
                textLiteral.containsMatchIn(code) || contentDescriptionLiteral.containsMatchIn(code)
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
        assertTrue(contentDescriptionLiteral.containsMatchIn("contentDescription = \"More actions\""))
        assertFalse(textLiteral.containsMatchIn("Text(label)"))
        assertFalse(contentDescriptionLiteral.containsMatchIn("contentDescription = null"))
    }

    private val textLiteral = Regex("\\bText\\s*\\(\\s*\"")
    private val contentDescriptionLiteral = Regex("contentDescription\\s*=\\s*\"")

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
