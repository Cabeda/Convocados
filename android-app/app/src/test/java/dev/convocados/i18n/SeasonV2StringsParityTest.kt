package dev.convocados.i18n

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/** Android parity for the season-v2 Crew labels, balance readout and co-play hint (web `src/lib/i18n`). */
class SeasonV2StringsParityTest {
    private val keys = listOf(
        "crew_score_full",
        "crew_score_half",
        "crew_score_not_counted",
        "crew_rounds_value",
        "crew_rounds_title",
        "crew_rounds_title_v2",
        "crew_rounds_title_v3",
        "crew_balance_summary",
        "crew_recommendation_kept",
        "games_together",
    )

    @Test
    fun `all locales have the season-v2 crew keys`() {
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
