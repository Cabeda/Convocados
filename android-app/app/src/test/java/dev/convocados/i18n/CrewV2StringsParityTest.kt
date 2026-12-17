package dev.convocados.i18n

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/** Verifies the season-v2 Crew display keys exist in all 6 supported locales. */
class CrewV2StringsParityTest {
    private val keys = listOf(
        "crew_rounds",
        "crew_rounds_tooltip_v1",
        "crew_rounds_tooltip_v2",
        "crew_round_full",
        "crew_round_half",
        "crew_round_not_counted",
        "crew_balance_summary",
        "crew_recommendation_kept",
        "crew_games_together",
    )

    @Test
    fun `all locales have the season-v2 Crew keys`() {
        for (suffix in listOf("", "-pt", "-es", "-fr", "-de", "-it")) {
            val parsed = parseResources(readStringsFile(suffix))
            for (key in keys) {
                assertTrue("Missing key in values$suffix/strings.xml: $key", parsed.containsKey(key))
            }
        }
    }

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
