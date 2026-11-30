package dev.convocados.ui.screen.event

import dev.convocados.data.api.TeamMember
import dev.convocados.ui.screen.event.story.PitchGeometry
import dev.convocados.ui.screen.event.story.PitchHalfInput
import dev.convocados.ui.screen.event.story.PitchMetrics
import dev.convocados.ui.screen.event.story.PitchRect
import dev.convocados.ui.screen.event.story.columnsFor
import dev.convocados.ui.screen.event.story.layoutPitch
import dev.convocados.ui.screen.event.story.linesOfSlots
import dev.convocados.ui.screen.event.story.spotLines
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The pitch is laid out by lines (web commit 90b7fdd1), so the rectangles it computes never intersect. The composable
 * draws every marker at exactly its rectangle, so these are statements about what is on the screen.
 */
class PitchLayoutTest {
    private val sports = listOf("football-5v5", "football-7v7", "football-11v11", "futsal", "basketball", "volleyball", "padel", "other")
    private val pool = listOf(
        "Ana Silva", "Bruno", "Marta Silva-Nogueira", "李小龍", "Rui ⚽ Costa", "Zé", "João Pedro Albuquerque Mendonça", "Inês Ribeiro",
        "Tomás Ventura", "Beatriz Lopes", "Nuno Matos", "Sara Pinto", "Vasco Rocha", "Xavier Teles", "Yara Uchoa", "Wilson Xu",
        "Eva Faria", "Hugo Inácio", "Carla Dias", "Diogo Eira", "Filipe Gomes", "Gabriela Henriques",
    )

    /** `per` people on each side, each on the slot of the same number (a slot past the formation is unplaced). */
    private fun halves(sport: String, formationIndex: Int, per: Int): List<PitchHalfInput> = (0..1).map { team ->
        val formation = formationsForSport(sport).let { it[formationIndex % it.size] }
        PitchHalfInput(
            teamIndex = team,
            label = "Team ${team + 1}",
            formation = formation,
            members = (0 until per).map { i -> TeamMember(id = "p$team-$i", name = pool[team * 11 + i], order = i, slot = i) },
        )
    }

    private fun geometry(screenDp: Float, sport: String, per: Int, formation: Int = 0, fontScale: Float = 1f, canEdit: Boolean = true, subline: Boolean = false) =
        // The page pads 16 dp each side of the pitch.
        layoutPitch(halves(sport, formation, per), pitchWidth = screenDp - 32f, fontScale = fontScale, canEdit = canEdit, hasSubline = subline)

    private fun assertNoOverlap(g: PitchGeometry, label: String) {
        val m = g.markers
        for (i in m.indices) for (j in i + 1 until m.size) {
            assertFalse("$label: ${m[i].spot.key}/t${m[i].teamIndex} overlaps ${m[j].spot.key}/t${m[j].teamIndex}: ${m[i].rect} vs ${m[j].rect}", m[i].rect.intersects(m[j].rect))
        }
        m.forEach { box ->
            g.headers.forEach { h -> assertFalse("$label: marker over a header", box.rect.intersects(h.rect)) }
            g.halfway?.let { assertFalse("$label: marker over the halfway line", box.rect.intersects(it)) }
            assertTrue("$label: marker inside its own half", g.halves[box.teamIndex].let { h -> box.rect.top >= h.top && box.rect.bottom <= h.bottom })
        }
        g.headers.forEach { a -> g.headers.forEach { b -> if (a !== b) assertFalse("$label: headers overlap", a.rect.intersects(b.rect)) } }
    }

    @Test fun `no two markers intersect at 320 and 390 dp, for every sport, formation and size of side`() {
        var checked = 0
        for (screen in listOf(320f, 390f)) for (sport in sports) for (per in 1..11) {
            for (formation in formationsForSport(sport).indices) {
                assertNoOverlap(geometry(screen, sport, per, formation), "$screen dp $sport #$formation $per per side")
                checked++
            }
        }
        assertTrue("walked the whole matrix", checked > 300)
    }

    @Test fun `still no overlap with the user's font size doubled, with ratings under the names, and read-only`() {
        for (screen in listOf(320f, 390f)) for (scale in listOf(1f, 1.3f, 2f)) for (subline in listOf(false, true)) for (canEdit in listOf(true, false)) {
            assertNoOverlap(geometry(screen, "football-11v11", 11, 0, scale, canEdit, subline), "$screen dp x$scale subline=$subline edit=$canEdit")
        }
    }

    @Test fun `every person is on the pitch exactly once, on their own team's half`() {
        for (sport in sports) for (per in 1..11) {
            val g = geometry(320f, sport, per)
            val names = g.markers.mapNotNull { it.spot.member?.name }
            assertEquals("$sport $per", names.size, names.toSet().size)
            assertEquals("$sport $per", per * 2, names.size)
            g.markers.forEach { box -> box.spot.member?.let { assertTrue(it.id.startsWith("p${box.teamIndex}-")) } }
        }
    }

    @Test fun `the first team sits above the halfway line and the second below it, goalkeepers at their own end`() {
        val g = geometry(390f, "football-11v11", 11)
        val halfway = g.halfway!!
        g.markers.filter { it.teamIndex == 0 }.forEach { assertTrue(it.rect.bottom <= halfway.top) }
        g.markers.filter { it.teamIndex == 1 }.forEach { assertTrue(it.rect.top >= halfway.bottom) }
        // Slot 0 is the goalkeeper: the top end for the first team, the bottom end for the second.
        val keeper0 = g.markers.first { it.teamIndex == 0 && it.spot.slot == 0 }
        val keeper1 = g.markers.first { it.teamIndex == 1 && it.spot.slot == 0 }
        assertTrue(g.markers.filter { it.teamIndex == 0 }.all { keeper0.rect.top <= it.rect.top })
        assertTrue(g.markers.filter { it.teamIndex == 1 }.all { keeper1.rect.top >= it.rect.top })
    }

    @Test fun `a marker dropped above the halfway line lands on the first team, below it on the second`() {
        val g = geometry(390f, "football-5v5", 5)
        val halfway = g.halfway!!
        assertEquals(0, g.teamAt(halfway.centerY - 1f))
        assertEquals(1, g.teamAt(halfway.centerY + 1f))
    }

    @Test fun `the pitch grows with its content instead of squeezing it`() {
        val narrow = geometry(320f, "football-11v11", 11)
        val wide = geometry(600f, "football-11v11", 11)
        assertTrue("a narrow pitch wraps its lines, so it is taller: ${narrow.height} vs ${wide.height}", narrow.height > wide.height)
        assertTrue(narrow.markers.all { it.rect.width >= PitchMetrics.MARKER_MIN - 0.01f })
    }

    @Test fun `a marker is never narrower than the minimum or wider than the maximum`() {
        for (screen in listOf(320f, 390f, 700f)) for (sport in sports) for (per in 1..11) {
            geometry(screen, sport, per).markers.forEach {
                assertTrue("${it.rect.width}", it.rect.width >= PitchMetrics.MARKER_MIN - 0.01f && it.rect.width <= PitchMetrics.MARKER_MAX + 0.01f)
            }
        }
    }

    @Test fun `markers keep the touch target and grow with the font`() {
        val plain = geometry(390f, "football-5v5", 5, subline = false).markerHeight
        val rated = geometry(390f, "football-5v5", 5, subline = true).markerHeight
        val big = geometry(390f, "football-5v5", 5, fontScale = 2f, subline = true).markerHeight
        assertTrue(plain >= PitchMetrics.MARKER_MIN_HEIGHT)
        assertTrue(rated > plain)
        assertTrue(big > rated)
    }

    @Test fun `a person the formation has no room for joins the front line, and empty slots show only to someone who can fill them`() {
        val padel = formationsForSport("padel").first()
        val half = PitchHalfInput(0, "Team 1", padel, (0 until 4).map { TeamMember("p$it", "P$it", it, slot = it) })
        val lines = spotLines(half, canEdit = false)
        assertEquals(4, lines.flatten().size)
        assertTrue(lines.last().any { it.slot == null })
        val fewer = PitchHalfInput(0, "Team 1", formationsForSport("football-5v5").first(), listOf(TeamMember("a", "A", 0, slot = 0)))
        assertEquals(1, spotLines(fewer, canEdit = false).flatten().size)
        assertEquals(5, spotLines(fewer, canEdit = true).flatten().size)
    }

    @Test fun `a formation's slots group into the lines they were drawn in`() {
        for (sport in sports) for (f in formationsForSport(sport)) {
            assertEquals("$sport ${f.id}", f.slots.indices.toList(), linesOfSlots(f.slots).flatten())
        }
        assertEquals(listOf(1, 4, 4, 2), linesOfSlots(formationsForSport("football-11v11").first().slots).map { it.size })
    }

    @Test fun `a line that does not fit splits into balanced rows, never an orphan`() {
        assertEquals(1, columnsFor(1, 300f))
        assertEquals(4, columnsFor(4, 340f))
        assertEquals(3, columnsFor(5, 340f))
        assertEquals(5, columnsFor(5, 568f))
        assertEquals(3, columnsFor(5, 256f))
        assertEquals(2, columnsFor(4, 256f))
        assertEquals(2, columnsFor(5, 170f))
        assertEquals(1, columnsFor(3, 10f))
    }

    /**
     * The check can fail: the layout this replaces (every marker at a percentage of a half-width box) does overlap at
     * 320 dp with eleven a side, and `intersects` says so. A guard that cannot go red guards nothing.
     */
    @Test fun `the old percentage layout would have been caught`() {
        val half = PitchHalfInput(0, "Team 1", formationsForSport("football-11v11").first(), (0 until 11).map { TeamMember("p$it", "P$it", it, slot = it) })
        val boxWidth = (320f - 32f - 32f) / 2f
        val boxHeight = 260f
        val old = half.formation.slots.map { slot ->
            // The old token: centred on (depth, width) fractions, about 110 dp wide and 36 dp tall.
            PitchRect(slot.x * boxWidth - 55f, slot.y * boxHeight - 18f, 110f, 36f)
        }
        val anyOverlap = old.indices.any { i -> (i + 1 until old.size).any { j -> old[i].intersects(old[j]) } }
        assertTrue(anyOverlap)
        assertFalse(PitchRect(0f, 0f, 10f, 10f).intersects(PitchRect(10f, 0f, 10f, 10f)))
    }
}
