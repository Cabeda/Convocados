package dev.convocados.i18n

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies the season-v2 Crew labels, balance readout and co-play hint keys
 * (#2259) exist in all 6 supported locales, mirroring the web `src/lib/i18n` parity.
 */
class SeasonCrewStringsParityTest {
    private val crewKeys = listOf(
        "season_crew_rounds",
        "season_crew_rounds_title",
        "season_crew_rounds_title_v2",
        "season_crew_score_full",
        "season_crew_score_half",
        "season_crew_score_not_counted",
        "season_crew_balance_summary",
        "season_crew_recommendation_kept",
        "season_games_together",
        "season_crew_elo",
    )

    @Test
    fun `all locales have the season crew keys`() {
        for (suffix in listOf("", "-pt", "-es", "-fr", "-de", "-it")) {
            val parsed = parseResources(readStringsFile(suffix))
            for (key in crewKeys) {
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
