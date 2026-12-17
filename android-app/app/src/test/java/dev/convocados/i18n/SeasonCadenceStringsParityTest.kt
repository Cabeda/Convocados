package dev.convocados.i18n

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR 0059: the season-calendar picker ships in all 6 supported locales, as
 * the web `src/lib/i18n` keys do. Mirrors the other *StringsParityTest classes.
 */
class SeasonCadenceStringsParityTest {
    private val cadenceKeys = listOf(
        "season_cadence_title",
        "season_cadence_description",
        "season_cadence_manual",
        "season_cadence_quarterly",
        "season_cadence_yearly",
        "season_cadence_league",
        "season_cadence_manual_hint",
        "season_cadence_quarterly_hint",
        "season_cadence_yearly_hint",
        "season_cadence_league_hint",
        "season_locked",
    )

    @Test
    fun `all locales have the season calendar keys`() {
        for (suffix in listOf("", "-pt", "-es", "-fr", "-de", "-it")) {
            val parsed = parseResources(readStringsFile(suffix))
            for (key in cadenceKeys) {
                assertTrue("Missing key in values$suffix/strings.xml: $key", parsed.containsKey(key))
                assertTrue("Empty key in values$suffix/strings.xml: $key", parsed[key]!!.isNotBlank())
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
