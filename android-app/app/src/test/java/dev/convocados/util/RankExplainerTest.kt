package dev.convocados.util

import org.junit.Assert.assertEquals
import org.junit.Test

class RankExplainerTest {

    @Test
    fun `how-it-works link carries only the season id`() {
        val url = buildRankExplainerUrl("https://app.convocados.dev/", "evt1", seasonId = "s1")
        assertEquals("https://app.convocados.dev/events/evt1/rank-explainer?seasonId=s1", url)
    }

    @Test
    fun `without a season the link is the bare explainer`() {
        assertEquals(
            "https://app.convocados.dev/events/evt1/rank-explainer",
            buildRankExplainerUrl("https://app.convocados.dev", "evt1"),
        )
        assertEquals(
            "https://app.convocados.dev/events/evt1/rank-explainer",
            buildRankExplainerUrl("https://app.convocados.dev", "evt1", seasonId = "  "),
        )
    }

    @Test
    fun `the season id is url-encoded`() {
        assertEquals(
            "https://app.convocados.dev/events/evt1/rank-explainer?seasonId=a+b%26c",
            buildRankExplainerUrl("https://app.convocados.dev", "evt1", seasonId = "a b&c"),
        )
    }

    @Test
    fun `numbers render like javascript, whole when whole`() {
        assertEquals("3", jsNumber(3.0))
        assertEquals("2.5", jsNumber(2.5))
    }
}
