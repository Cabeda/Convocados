package dev.convocados.data.api

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Issue #2382: the Home payload carries the viewer's optional Season stake. */
class HomeStakeModelTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun `decodes the Season stake from the Home response`() {
        val home = json.decodeFromString<HomeResponse>(
            """
            {
              "upNext": [],
              "stake": {
                "eventId": "evt-1",
                "eventTitle": "Sunday Football",
                "rp": 12,
                "tierName": "Gold",
                "nextTierName": "Platinum",
                "toNextRp": 3,
                "pct": 60,
                "crewPlace": 2
              }
            }
            """.trimIndent(),
        )

        assertEquals(
            HomeStake(
                eventId = "evt-1",
                eventTitle = "Sunday Football",
                rp = 12,
                tierName = "Gold",
                nextTierName = "Platinum",
                toNextRp = 3,
                pct = 60,
                crewPlace = 2,
            ),
            home.stake,
        )
    }

    @Test
    fun `a missing or null stake decodes to null`() {
        assertNull(json.decodeFromString<HomeResponse>("""{"upNext":[]}""").stake)
        assertNull(json.decodeFromString<HomeResponse>("""{"stake":null}""").stake)
    }

    @Test
    fun `optional stake fields default to null for an uncrewed top-tier viewer`() {
        val stake = json.decodeFromString<HomeStake>(
            """{"eventId":"evt-1","eventTitle":"Game","rp":14}""",
        )
        assertNull(stake.crewPlace)
        assertNull(stake.toNextRp)
        assertNull(stake.nextTierName)
        assertNull(stake.tierName)
    }
}
