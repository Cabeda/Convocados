package dev.convocados.wear.ui.screen.teams

import dev.convocados.wear.data.api.StakesPreviewResponse
import java.io.File
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * ADR 0058 removed the provisional Season Rank state: every member has an exact RP from game one.
 * Its copy must not linger in any Wear locale, and an older server that still sends `provisional`
 * must keep parsing (the field is ignored).
 */
class StakesNoProvisionalTest {

    @Test
    fun `no Wear locale still carries the provisional stakes copy`() {
        val resDir = File("src/main/res")
        check(resDir.isDirectory) { "res dir not found at ${resDir.absolutePath}" }
        val files = resDir.listFiles { f -> f.isDirectory && f.name.startsWith("values") }.orEmpty()
            .map { File(it, "strings.xml") }.filter { it.isFile }
        check(files.isNotEmpty()) { "no strings.xml found under ${resDir.absolutePath}" }
        for (f in files) {
            assertFalse("stakes_provisional still in ${f.parentFile.name}/strings.xml", f.readText().contains("name=\"stakes_provisional\""))
        }
    }

    @Test
    fun `an older server that still sends provisional parses and the viewer line is unchanged`() {
        val json = Json { ignoreUnknownKeys = true }
        val parsed = json.decodeFromString<StakesPreviewResponse>(
            """{"active":true,"preview":{"seasonName":"S","rankEnabled":true,"roundAvailable":true,"viewerName":"Ana",
               "scenarios":[{"outcome":"teamOne","players":[{"name":"Ana","side":"teamOne","contribution":3,"rpDelta":3,"provisional":true}],"crews":[]}]}}""",
        )
        val mine = viewerStake(parsed.preview!!, parsed.preview!!.scenarioAt(0))
        assertEquals(3, mine?.rpDelta)
        assertEquals(3, mine?.contribution)
    }
}
