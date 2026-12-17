package dev.convocados.data.api

import dev.convocados.data.auth.OAuthTokenStorage
import dev.convocados.data.auth.OAuthTokens
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelsTest {

    private val json = Json { ignoreUnknownKeys = true }

    private class FakeTokenStore(var stored: OAuthTokens? = null) : OAuthTokenStorage {
        override fun getTokens(): OAuthTokens? = stored
        override fun setTokens(tokens: OAuthTokens) { stored = tokens }
        override fun clearTokens() { stored = null }
        override fun getServerUrl(): String = "https://example.test"
    }

    @Test
    fun `decodes profile image on a linked player`() {
        val player = json.decodeFromString<Player>(
            """{"id":"p1","name":"Alice","order":0,"userId":"u1","image":"https://example.com/alice.jpg","createdAt":""}"""
        )
        assertEquals("https://example.com/alice.jpg", player.image)
    }

    @Test
    fun `defaults image to null when absent`() {
        val player = json.decodeFromString<Player>(
            """{"id":"p1","name":"Alice","order":0,"userId":"u1","createdAt":""}"""
        )
        assertNull(player.image)
    }

    @Test
    fun `decodes seasonRank movement on post-game status`() {
        val status = json.decodeFromString<PostGameStatus>(
            """
            {"gameEnded":true,"hasScore":true,"seasonRank":{
              "seasonId":"s1","seasonName":"Spring Season","counted":true,"delta":3,
              "before":6,"after":9,"tierBefore":1,"tierAfter":2,
              "provisional":false,"gamesThisSeason":5,"place":2,"placeBefore":3,
              "edges":[0,2,5,8,11,14]}}
            """.trimIndent()
        )
        val rank = status.seasonRank!!
        assertEquals("s1", rank.seasonId)
        assertEquals("Spring Season", rank.seasonName)
        assertEquals(true, rank.counted)
        assertEquals(3.0, rank.delta, 0.0)
        assertEquals(6.0, rank.before, 0.0)
        assertEquals(9.0, rank.after, 0.0)
        assertEquals(1, rank.tierBefore)
        assertEquals(2, rank.tierAfter)
        assertEquals(2, rank.place)
        assertEquals(3, rank.placeBefore)
        assertEquals(5, rank.gamesThisSeason)
        assertEquals(listOf(0.0, 2.0, 5.0, 8.0, 11.0, 14.0), rank.edges)
    }

    @Test
    fun `reads a seasonRank from an older server and defaults the new fields`() {
        // An older server still sends `provisional`; it is ignored, and Place is simply unknown.
        val status = json.decodeFromString<PostGameStatus>(
            """{"seasonRank":{"seasonId":"s1","counted":true,"provisional":true,"gamesThisSeason":2}}"""
        )
        val rank = status.seasonRank!!
        assertEquals(0, rank.place)
        assertNull(rank.placeBefore)
        assertEquals(0.0, rank.delta, 0.0)
        assertEquals(0.0, rank.after, 0.0)
        assertEquals(emptyList<Double>(), rank.edges)
    }

    @Test
    fun `decodes the season rank payload with Places, expected games and the decided-by criterion`() {
        val rank = json.decodeFromString<SeasonRankPayload>(
            """
            {"seasonId":"s1","players":[
               {"name":"Ana","hidden":6,"display":6,"tier":2,"tierName":"Gold","games":3,"provisional":false,"seeded":true,"place":1,"decidedBy":"rp"},
               {"name":"Bruno","hidden":3,"display":3,"tier":1,"tierName":"Silver","games":2,"place":2,"decidedBy":null}],
             "edges":[0,2,5,8,11,14],"expectedGames":5,"maxPoints":15,"anchor":0,
             "gamesCount":3,"enabled":true,"youName":"Ana"}
            """.trimIndent()
        )
        assertEquals(5, rank.expectedGames)
        assertEquals(15, rank.maxPoints)
        assertEquals(listOf(1, 2), rank.players.map { it.place })
        assertEquals("rp", rank.players[0].decidedBy)
        assertNull(rank.players[1].decidedBy)
        assertEquals("Gold", rank.players[0].tierName)
    }

    @Test
    fun `decodes the leaderboard players with stats and per-game results`() {
        val board = json.decodeFromString<LeaderboardPayload>(
            """
            {"players":[{"rank":1,"name":"Ana","crewName":null,"points":4,"played":2,"wins":1,"draws":1,"losses":0,
               "goalsFor":5,"goalsAgainst":3,"goalDifference":2,"decidedBy":"rp","goals":2,"assists":1,"mvp":1,
               "games":[{"gameId":"g1","dateTime":"2026-03-05T20:30:00.000Z","side":1,"ownScore":3,"opponentScore":1,
                         "result":"W","rp":3,"goals":2,"assists":0,"mvp":true},
                        {"gameId":"g2","dateTime":"2026-03-12T20:30:00.000Z","side":2,"ownScore":2,"opponentScore":2,
                         "result":"D","rp":1,"goals":0,"assists":1,"mvp":false}]}],
             "crews":[],"gamesCount":2,"hidden":false}
            """.trimIndent()
        )
        val ana = board.players.single()
        assertEquals(1, ana.rank)
        assertEquals(4.0, ana.points, 0.0)
        assertEquals(2, ana.goals)
        assertEquals(1, ana.mvp)
        assertEquals(listOf(3, 1), ana.games.map { it.rp })
        assertEquals(listOf("W", "D"), ana.games.map { it.result })
        assertEquals(true, ana.games[0].mvp)
        assertEquals(2, ana.games[1].side)
    }

    @Test
    fun `an older leaderboard without the new fields still decodes`() {
        val board = json.decodeFromString<LeaderboardPayload>(
            """{"players":[{"rank":1,"name":"Ana","points":3,"played":1,"wins":1}],"hidden":false}"""
        )
        val ana = board.players.single()
        assertEquals(0, ana.goals)
        assertNull(ana.decidedBy)
        assertEquals(emptyList<PlayerGameResult>(), ana.games)
    }

    @Test
    fun `defaults seasonRank to null when absent`() {
        val status = json.decodeFromString<PostGameStatus>("""{"gameEnded":true}""")
        assertNull(status.seasonRank)
    }

    @Test
    fun `decodes the stored formation of a team`() {
        val team = json.decodeFromString<TeamResult>(
            """{"id":"t1","name":"Whites","formation":"2-2-2","members":[]}"""
        )
        assertEquals("2-2-2", team.formation)
    }

    @Test
    fun `defaults a team formation to null when absent`() {
        val team = json.decodeFromString<TeamResult>("""{"id":"t1","name":"Whites","members":[]}""")
        assertNull(team.formation)
    }

    @Test
    fun `decodes the stored slot of a team member`() {
        val team = json.decodeFromString<TeamResult>(
            """{"id":"t1","name":"Whites","members":[{"id":"m1","name":"Ana","order":0,"slot":2}]}"""
        )
        assertEquals(2, team.members[0].slot)
    }

    @Test
    fun `defaults a team member slot to null when absent`() {
        val team = json.decodeFromString<TeamResult>(
            """{"id":"t1","name":"Whites","members":[{"id":"m1","name":"Ana","order":0}]}"""
        )
        assertNull(team.members[0].slot)
    }

    @Test
    fun `decodes rankStanding crew pointsDelta and result-card fields`() {
        val status = json.decodeFromString<PostGameStatus>(
            """
            {"scoreOne":3,"scoreTwo":1,"teamOneName":"Demo Team","teamTwoName":"Rivals",
             "viewerPaymentSettled":true,
             "rankStanding":{"seasonId":"s1","seasonName":"Spring","rank":1168,"tier":4,
               "place":1,"gamesThisSeason":5,"edges":[0,900,1300],
               "crew":{"crewId":"c1","name":"Vermelhos","place":1,"placeCount":2,
                       "points":10,"pointsDelta":3}}}
            """.trimIndent()
        )
        assertEquals(3, status.scoreOne)
        assertEquals(1, status.scoreTwo)
        assertEquals("Demo Team", status.teamOneName)
        assertEquals("Rivals", status.teamTwoName)
        assertEquals(true, status.viewerPaymentSettled)
        val standing = status.rankStanding!!
        assertEquals("s1", standing.seasonId)
        assertEquals(1168.0, standing.rank, 0.0)
        assertEquals(4, standing.tier)
        assertEquals(1, standing.place)
        val crew = standing.crew!!
        assertEquals("Vermelhos", crew.name)
        assertEquals(1, crew.place)
        assertEquals(2, crew.placeCount)
        assertEquals(10.0, crew.points, 0.0)
        assertEquals(3.0, crew.pointsDelta!!, 0.0)
    }

    @Test
    fun `defaults rankStanding viewerPaymentSettled and score fields when absent`() {
        val status = json.decodeFromString<PostGameStatus>("""{"gameEnded":true}""")
        assertNull(status.rankStanding)
        assertEquals(false, status.viewerPaymentSettled)
        assertNull(status.scoreOne)
        assertNull(status.scoreTwo)
        assertEquals("", status.teamOneName)
        assertEquals("", status.teamTwoName)
    }

    // ── ADR 0059: the season-cadence read and write ─────────────────────────

    @Test
    fun `decodes the cadence and locked shell from the seasons read`() {
        val data = json.decodeFromString<SeasonsResponse>(
            """{"seasons":[],"canManage":true,"seasonCadence":"quarterly","locked":false}"""
        )
        assertEquals("quarterly", data.seasonCadence)
        assertTrue(data.canManage)
        assertFalse(data.locked)
    }

    @Test
    fun `an older seasons read without cadence fields defaults to manual and unlocked`() {
        val data = json.decodeFromString<SeasonsResponse>("""{"seasons":[]}""")
        assertNull(data.seasonCadence)
        assertFalse(data.locked)
    }

    private fun cadenceApi(
        capture: (path: String?, method: HttpMethod?, body: String?) -> Unit,
    ): ConvocadosApi {
        val engine = MockEngine { request ->
            capture(request.url.encodedPath, request.method, (request.body as? TextContent)?.text)
            respond(
                content = """{"ok":true}""",
                status = HttpStatusCode.OK,
                headers = headersOf(HttpHeaders.ContentType, "application/json"),
            )
        }
        return ConvocadosApi(
            ApiClient(FakeTokenStore(OAuthTokens("a", "r", System.currentTimeMillis() + 3_600_000)), engine)
        )
    }

    @Test
    fun `Manual goes out as an explicit JSON null on PUT season-cadence`() = runTest {
        var path: String? = null
        var method: HttpMethod? = null
        var body: String? = null
        val api = cadenceApi { p, m, b -> path = p; method = m; body = b }

        val response = api.updateSeasonCadence("e1", null)

        assertTrue(response.ok)
        assertEquals("/api/events/e1/season-cadence", path)
        assertEquals(HttpMethod.Put, method)
        assertEquals("""{"cadence":null}""", body)
    }

    @Test
    fun `a calendar cadence goes out as its API value`() = runTest {
        var body: String? = null
        val api = cadenceApi { _, _, b -> body = b }

        api.updateSeasonCadence("e1", "portuguese-league")

        assertEquals("""{"cadence":"portuguese-league"}""", body)
    }
}
